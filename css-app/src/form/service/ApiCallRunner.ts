// ── ApiCallRunner.ts ──────────────────────────────────────────────────────────
// Runtime executor for API calls configured in the form designer (ApiCallPanel).
//
// Responsibilities:
//   1. Filter calls whose triggerEvent matches the current lifecycle event.
//   2. Evaluate executeCondition — skip if falsy.
//   3. Interpolate ${fieldName} expressions in URL, body, headers, params.
//   4. Build fetch options (method, auth, body, headers, query params).
//   5. Execute the request (with optional timeout).
//   6. Map response JSON paths back into form field values via responseMaps.
//   7. Optionally store the raw response in a named variable (responseVar).
//
// All operations are async. Errors are caught per-call and logged — a failing
// API call does NOT abort the form lifecycle (matches UX expectation).
// ─────────────────────────────────────────────────────────────────────────────

// ── Types (mirrors IApiCall from css-dev/src/types/form.ts) ──────────────────

export type ApiCallMethod   = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type ApiCallAuthType = 'none' | 'bearer' | 'basic' | 'apikey'
export type ApiCallBodyType = 'none' | 'json' | 'form'

export interface ApiCallHeader { key: string; value: string }
export interface ApiCallParam  { key: string; value: string }

export interface ApiCallResponseMap {
  /** Dot-notation path into the response JSON, e.g. "data.user.name" */
  responsePath: string
  /** Target form field name */
  targetField: string
  /** DC table name to write to (blank = header / flat field) */
  targetDC: string
}

export interface IApiCall {
  id: string
  name: string
  caption: string
  url: string
  method: ApiCallMethod
  authType: ApiCallAuthType
  /** Bearer token text / basic "user:pass" / API key value. May contain ${expr}. */
  authValue: string
  /** For apikey auth: the header name, e.g. "X-API-Key" */
  authKeyHeader: string
  bodyType: ApiCallBodyType
  /** JSON template string — ${fieldName} tokens are interpolated */
  body: string
  headers: ApiCallHeader[]
  params: ApiCallParam[]
  /** appVars key to store the raw response (optional) */
  responseVar: string
  responseMaps: ApiCallResponseMap[]
  /** Expression (same syntax as form expressions) that must be truthy to execute */
  executeCondition: string
  /** ACTION_EVENT integer value that triggers this call */
  triggerEvent: number
  /** Fetch timeout in ms (0 = no timeout) */
  timeoutMs: number
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Resolve a dot-notation path inside a JSON object.
 *   resolvePath({ data: { user: { name: "Alice" } } }, "data.user.name")  → "Alice"
 *   resolvePath({ rows: [{ id: 1 }] }, "rows.0.id")  → 1
 */
function resolvePath(obj: any, path: string): any {
  if (!path || obj == null) return undefined
  return path.split('.').reduce((cur, key) => {
    if (cur == null) return undefined
    // Support numeric indices for arrays: "rows.0.id"
    if (Array.isArray(cur) && /^\d+$/.test(key)) return cur[parseInt(key, 10)]
    return cur[key]
  }, obj)
}

/**
 * Interpolate ${fieldName} tokens in a template string.
 * Field values are taken from `values` (unwrapped from option objects).
 * Returns the interpolated string.
 */
function interpolate(template: string, values: Record<string, any>): string {
  if (!template) return ''
  return template.replace(/\$\{([^}]+)\}/g, (_, expr) => {
    const key = expr.trim()
    const raw = values[key]
    if (raw === undefined || raw === null) return ''
    // Unwrap Select option objects → use label (display value)
    if (typeof raw === 'object' && !Array.isArray(raw) && 'label' in raw) {
      return String(raw.label ?? raw.value ?? '')
    }
    return String(raw)
  })
}

/**
 * Evaluate a simple boolean condition expression using the same eval approach
 * as FormService.evalExpr. Returns true if condition is empty (no condition =
 * always execute).
 */
function evalCondition(condition: string, values: Record<string, any>): boolean {
  if (!condition?.trim()) return true
  try {
    // Unwrap option objects for comparison
    const scope: Record<string, any> = {}
    for (const [k, v] of Object.entries(values)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        scope[k] = (v as any).label ?? (v as any).value ?? v
      } else {
        scope[k] = v
      }
    }
    const RESERVED = new Set([
      'value','name','length','arguments','eval','undefined','null','true','false',
      'this','return','typeof','instanceof','new','delete','in','of','void','throw',
      'catch','finally','class','super','import','export','default','static','yield',
      'async','await','debugger','with',
    ])
    const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
    const vals = keys.map(k => scope[k])
    // eslint-disable-next-line no-new-func
    const result = new Function(...keys, `"use strict"; try { return !!(${condition}) } catch(e) { return false }`)(...vals)
    return !!result
  } catch {
    return false
  }
}

/**
 * Build a flat values snapshot from FormService state.
 * Option objects are preserved so interpolate() can unwrap them.
 */
function buildSnapshot(
  formValues: Record<string, any>,
  appVars: Record<string, any>,
): Record<string, any> {
  return { ...appVars, ...formValues }
}

/**
 * Wrap a fetch call with an AbortController timeout.
 */
function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (!timeoutMs || timeoutMs <= 0) return fetch(url, options)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  )
}

// ── runApiCall ────────────────────────────────────────────────────────────────

/**
 * Executes a single IApiCall definition against the current form state.
 *
 * @param call      - The API call definition from schema.apiCalls
 * @param snapshot  - Flat merged {appVars, formValues} for interpolation
 * @param onFieldSet - Callback to write a field value back into the form
 * @param onVarSet   - Callback to write a variable into appVars
 */
async function runApiCall(
  call: IApiCall,
  snapshot: Record<string, any>,
  onFieldSet: (field: string, value: any) => void,
  onVarSet:   (varName: string, value: any) => void,
): Promise<void> {
  // 1. Evaluate condition
  if (!evalCondition(call.executeCondition, snapshot)) {
    console.debug(`[ApiCall] "${call.name}" skipped — condition false`)
    return
  }

  // 2. Build URL + query params
  let url = interpolate(call.url, snapshot)
  if (!url) {
    console.warn(`[ApiCall] "${call.name}" skipped — empty URL`)
    return
  }

  if (call.params?.length) {
    const qs = call.params
      .map(p => {
        const k = encodeURIComponent(interpolate(p.key, snapshot))
        const v = encodeURIComponent(interpolate(p.value, snapshot))
        return k && v ? `${k}=${v}` : null
      })
      .filter(Boolean)
      .join('&')
    if (qs) url = url.includes('?') ? `${url}&${qs}` : `${url}?${qs}`
  }

  // 3. Headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  for (const h of call.headers ?? []) {
    const k = interpolate(h.key, snapshot).trim()
    const v = interpolate(h.value, snapshot)
    if (k) headers[k] = v
  }

  // 4. Auth
  switch (call.authType) {
    case 'bearer': {
      const token = interpolate(call.authValue ?? '', snapshot)
      if (token) headers['Authorization'] = `Bearer ${token}`
      break
    }
    case 'basic': {
      const creds = interpolate(call.authValue ?? '', snapshot)
      if (creds) headers['Authorization'] = `Basic ${btoa(creds)}`
      break
    }
    case 'apikey': {
      const headerName = (call.authKeyHeader ?? 'X-API-Key').trim()
      const apiKey = interpolate(call.authValue ?? '', snapshot)
      if (headerName && apiKey) headers[headerName] = apiKey
      break
    }
    default:
      break
  }

  // 5. Body
  let body: BodyInit | undefined
  if (call.method !== 'GET' && call.method !== 'DELETE') {
    switch (call.bodyType) {
      case 'json': {
        const tpl = interpolate(call.body ?? '', snapshot)
        body = tpl || undefined
        break
      }
      case 'form': {
        const formData = new FormData()
        // body is expected to be JSON-like key:value lines or a JSON object string
        try {
          const parsed = JSON.parse(interpolate(call.body ?? '{}', snapshot))
          for (const [k, v] of Object.entries(parsed)) {
            formData.append(k, String(v ?? ''))
          }
        } catch {
          // fall back to raw string
        }
        delete headers['Content-Type'] // let browser set multipart boundary
        body = formData
        break
      }
      default:
        break
    }
  }

  // 6. Fetch
  const options: RequestInit = {
    method: call.method,
    headers,
    body,
  }

  let responseJson: any = null
  try {
    const response = await fetchWithTimeout(url, options, call.timeoutMs ?? 0)
    if (!response.ok) {
      console.warn(
        `[ApiCall] "${call.name}" HTTP ${response.status} ${response.statusText} — ${url}`,
      )
    }
    // Try to parse JSON regardless of status — some APIs return error details in body
    const text = await response.text()
    if (text) {
      try { responseJson = JSON.parse(text) } catch { responseJson = text }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      console.warn(`[ApiCall] "${call.name}" timed out after ${call.timeoutMs}ms`)
    } else {
      console.warn(`[ApiCall] "${call.name}" fetch error:`, err)
    }
    return
  }

  // 7. Store raw response in variable
  if (call.responseVar?.trim() && responseJson !== null) {
    onVarSet(call.responseVar.trim(), responseJson)
    console.debug(`[ApiCall] "${call.name}" → appVars.${call.responseVar} set`)
  }

  // 8. Map response paths → form fields
  for (const map of call.responseMaps ?? []) {
    if (!map.targetField) continue
    const value = resolvePath(responseJson, map.responsePath)
    if (value !== undefined) {
      onFieldSet(map.targetField, value)
      console.debug(
        `[ApiCall] "${call.name}" mapped ${map.responsePath} → ${map.targetField} =`,
        value,
      )
    }
  }
}

// ── runApiCallsForEvent ───────────────────────────────────────────────────────

/**
 * Public entry point — called from FormService at each lifecycle event.
 *
 * @param apiCalls   - Full list from schema.apiCalls (may be undefined on old schemas)
 * @param eventValue - ACTION_EVENT integer (e.g. ACTION_EVENT.OnFormInit = 0)
 * @param formValues - Current FormService.values
 * @param appVars    - Current FormService.appVars
 * @param onFieldSet - Callback: (fieldName, value) → FormService.setFieldValue(...)
 * @param onVarSet   - Callback: (varName, value) → appVars[varName] = value
 * @param targetField - For field-scoped events: the field that triggered the event.
 *   Injected into the condition scope as `$triggerField` so conditions like
 *   `$triggerField === 'accountname'` can target specific fields.
 */
export async function runApiCallsForEvent(
  apiCalls:    IApiCall[] | undefined,
  eventValue:  number,
  formValues:  Record<string, any>,
  appVars:     Record<string, any>,
  onFieldSet:  (field: string, value: any) => void,
  onVarSet:    (varName: string, value: any) => void,
  targetField?: string,
  rowData?:     Record<string, any>,
): Promise<void> {
  if (!apiCalls?.length) return

  const matching = apiCalls.filter(c => c.triggerEvent === eventValue)

  if (!matching.length) return

  // Inject $triggerField into the snapshot so executeCondition expressions can
  // discriminate by the field that fired the event, e.g.:
  //   $triggerField === 'accountname'
  // rowData (current grid row) merged last so ${natofpay} resolves to row value.
  const snapshot = {
    ...buildSnapshot(formValues, appVars),
    ...(rowData ?? {}),
    $triggerField: targetField ?? null,
  }

  // Run calls in parallel — they are independent of each other.
  // If order matters the designer should use separate events.
  await Promise.all(
    matching.map(call =>
      runApiCall(call, snapshot, onFieldSet, onVarSet).catch(err =>
        console.warn(`[ApiCall] "${call.name}" uncaught error:`, err),
      ),
    ),
  )
}