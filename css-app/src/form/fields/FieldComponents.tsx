// @refresh reset
// ── FieldComponents.tsx ───────────────────────────────────────────────────────
// Field component library for css-app.
import { timeText, timeHasSeconds } from './timeFormat'
import ReactDOM from 'react-dom'
// Mirrors BSS createFieldProps capabilities without Formily:
//   • All modeOfEntry variants from the full platform
//   • SQL-driven select/lookup with useFieldOptions hook
//   • Inline validation with error display (mirrors BSS validator logic)
//   • Pattern: editable / disabled / readPretty (read-only display)
//   • fillData option-object spreading (value returned as { value, label, ...cols })
//   • Numeric range validation (fieldWidth / fieldDecimal precision/scale)
//   • Date validation via dayjs
//   • Radio group, switch, QR stub, image stub

import React, { useState, useEffect, useRef, useCallback, useMemo, useContext } from 'react'
import { createPortal } from 'react-dom'
import { IField, IDocument, EXPR_BUILTINS as FS_EXPR_BUILTINS, optLabelCol, resolveFillColVal, localYmd } from '../service/FormService'
import { appService } from '../../services/AppService'
import { queryData, apiInstance, fieldSqlRef } from '../../api'
import { useFormState, FormServiceContext } from '../service/FormContext'
import toast from 'react-hot-toast'
import { isPasteDownKey, gridCellOf, pasteTargets, copyCellValue, applyFillFields } from '../layout/gridPaste'
import { ensureReadable } from '../layout/themeTokens'
import { RowEntryPopup, closeInlineDropdowns, isEmptyRowValue, topLayerZ, useIsMobileView, rowEntryColsOf } from '../layout/RowEntryPopup'
import FormPreview from '../FormPreview'
import jsQR from 'jsqr'

// ── Programmatic focus guard ─────────────────────────────────────────────────────
// Set true by HeaderDocumentView before programmatic el.focus() so CSSSelect
// onFocus knows not to open the dropdown when the field already has a value.
let _suppressSelectOpen = false
export function suppressSelectOpenOnce() {
  _suppressSelectOpen = true
  setTimeout(() => { _suppressSelectOpen = false }, 100)
}

// ── Theme helper ──────────────────────────────────────────────────────────────
function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  return cssVar || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}
function getSecondary() {
  return appService.profile?.theme?.light?.secondary || '#ca0c45'
}

// ── resolveThemeTokens ──────────────────────────────────────────────────────
// Lets a field's designer-configured style JSON (field.styles.control / .label)
// reference the live app theme instead of a hardcoded hex value, so it stays in
// sync if the app's branding colors change later.
//   { "color": "{theme.primary}" }    → resolves to appService.profile.theme.light.primary
//   { "color": "{theme.secondary}" }  → resolves to .secondary
// Any other string value (a literal hex/rgb/named color) passes through unchanged.
// Non-string values (numbers, etc.) also pass through unchanged.
function resolveThemeTokens(style?: React.CSSProperties): React.CSSProperties | undefined {
  if (!style) return style
  const tokenMap: Record<string, string> = {
    '{theme.primary}': getPrimary(),
    '{theme.secondary}': getSecondary(),
  }
  let resolved: React.CSSProperties | undefined
  for (const [key, value] of Object.entries(style)) {
    if (typeof value === 'string') {
      // Exact match: "{ theme.primary }" → color value
      // Embedded match: "3px solid {theme.primary}" → "3px solid #4f46e5"
      let replaced = value
      for (const [token, color] of Object.entries(tokenMap)) {
        if (replaced.includes(token)) replaced = replaced.split(token).join(color)
      }
      if (replaced !== value) {
        if (!resolved) resolved = { ...style }
        ;(resolved as any)[key] = replaced
      }
    }
  }
  return resolved ?? style
}

// ── Base styles ───────────────────────────────────────────────────────────────
// One control style for every field type (text, number, date, select trigger…), driven
// by the --pf-* tokens in index.css: the app's form font, a size held to 12.5–14px, a
// neutral slate border, 6px radius, and a focus ring instead of a jumping left border.
const BORDER_COLOR = '#cbd5e1'
const base = (): React.CSSProperties => ({
  width: '100%',
  padding: '6px 10px',
  borderTop:    `1px solid ${BORDER_COLOR}`,
  borderRight:  `1px solid ${BORDER_COLOR}`,
  borderBottom: `1px solid ${BORDER_COLOR}`,
  borderLeft:   `1px solid ${BORDER_COLOR}`,
  borderRadius: 6,
  fontSize: 'var(--pf-ctl-size, 13px)' as any,
  fontFamily: 'var(--pf-font)' as any,
  background: '#fff',
  color: '#0f172a',
  outline: 'none',
  boxSizing: 'border-box' as const,
  transition: 'border-color .15s, box-shadow .15s',
})

const borderlessSty: React.CSSProperties = {
  borderTop: 'none', borderRight: 'none', borderBottom: 'none', borderLeft: 'none',
  borderRadius: 0, background: 'transparent',
}

// --pf-ro-bg / --pf-ro-fg: read-only field background chosen in the user menu (utils/readonlyBg)
const readonlySty: React.CSSProperties = {
  background: 'var(--pf-ro-bg, #f1f5f9)', color: 'var(--pf-ro-fg, #334155)', cursor: 'default', fontWeight: 500,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const errorSty: React.CSSProperties = {
  borderTop:    '1px solid #dc2626',
  borderRight:  '1px solid #dc2626',
  borderBottom: '1px solid #dc2626',
  borderLeft:   '1px solid #dc2626',
  background:   '#fffafa',
}

function focusEl(el: HTMLElement, primary: string, hasError: boolean) {
  if (hasError) return
  // Preserve any custom borderRight set via field.styles.control
  const customRight = el.dataset.customBorderRight
  el.style.borderTop    = `1px solid ${primary}`
  el.style.borderBottom = `1px solid ${primary}`
  el.style.borderLeft   = `1px solid ${primary}`
  el.style.borderRight  = customRight ?? `1px solid ${primary}`
  el.style.boxShadow    = /^#[0-9a-f]{6}$/i.test(primary) ? `0 0 0 3px ${primary}26` : '0 0 0 3px rgba(37,99,235,.15)'
}

function blurEl(el: HTMLElement, hasError = false) {
  // Preserve any custom borderRight set via field.styles.control
  const customRight = el.dataset.customBorderRight
  el.style.borderTop    = hasError ? '1px solid #dc2626' : `1px solid ${BORDER_COLOR}`
  el.style.borderBottom = hasError ? '1px solid #dc2626' : `1px solid ${BORDER_COLOR}`
  el.style.borderLeft   = hasError ? '1px solid #dc2626' : `1px solid ${BORDER_COLOR}`
  el.style.borderRight  = customRight ?? (hasError ? '1px solid #dc2626' : `1px solid ${BORDER_COLOR}`)
  el.style.boxShadow    = ''
}

// ── Error message display ─────────────────────────────────────────────────────
function ErrorMsg({ msg }: { msg: string }) {
  return (
    <span style={{ fontSize: 11, color: '#dc2626', marginTop: 2, display: 'block' }}>
      {msg}
    </span>
  )
}

// ── Inline validation — mirrors BSS createFieldProps validators ───────────────
interface ValidationResult { valid: boolean; message: string }

function validateOnInput(field: IField, value: any): ValidationResult {
  if (value === null || value === undefined || value === '') return { valid: true, message: '' }

  if (field.fieldType === 'numeric') {
    const numStr = String(value)
    if (!/^-?\d+(\.\d+)?$/.test(numStr)) return { valid: false, message: 'Not a valid number' }

    // agNumLength is for AutoGenerate sequence length only — never use it for numeric range validation
    const precision = field.fieldWidth ?? 18
    const scale     = field.fieldDecimal ?? 0
    const [intPart, fracPart = ''] = numStr.split('.')
    const intDigits  = intPart.replace('-', '').length
    const fracDigits = fracPart.length

    if (fracDigits > scale)                               return { valid: false, message: `Max ${scale} decimal places` }
    if (intDigits > precision - scale)                    return { valid: false, message: `Number out of range` }
    if (intDigits + fracDigits > precision)               return { valid: false, message: `Number out of range` }
    if (field.allowPos === false && Number(value) < 0)    return { valid: false, message: `${field.caption} must be positive` }
  }

  if (field.fieldType === 'date' || field.fieldType === 'datetime') {
    // time-only fields store "HH:MM" — not a full date, skip date validation
    if ((field as any).dateMode === 'time') {
      if (value && !/^\d{2}:\d{2}(:\d{2})?$/.test(String(value)))
        return { valid: false, message: `Invalid time (${timeHasSeconds(field) ? 'HH:MM:SS' : 'HH:MM'})` }
    } else {
      const d = new Date(value)
      if (isNaN(d.getTime())) return { valid: false, message: 'Invalid date' }
    }
  }

  if (field.fieldType === 'character' && !field.isImage) {
    const max = field.fieldWidth ?? 50
    // Unwrap Select option objects { value, label, ... } → use .value string
    // Without this, "[object Object]".length = 15 triggers false "Max N characters"
    // for list/sql Select fields whose option is stored as an object.
    const rawStr = (value && typeof value === 'object' && 'value' in value)
      ? String(value.value ?? '')
      : typeof value === 'string' ? value : String(value ?? '')
    // Trim before length check — DB CHARACTER(n) pads with spaces
    const strVal = rawStr.trim()
    if (strVal.length > max) return { valid: false, message: `Max ${max} characters` }
  }

  return { valid: true, message: '' }
}

function validateOnBlur(field: IField, value: any, formValues?: Record<string, any>, appVars?: Record<string, any>): ValidationResult {
  if (field.allowEmpty === false && (value === null || value === undefined || value === '')) {
    const raw = field.caption || field.name
    const caption = (appVars && raw.includes('{'))
      ? raw.replace(/\{([^}]+)\}/g, (_: string, k: string) =>
          appVars[k] != null ? String(appVars[k]) : (formValues?.[k] != null ? String(formValues[k]) : `{${k}}`)
        )
      : raw
    return { valid: false, message: `${caption} is required` }
  }
  // Schema-defined validation expression: string → error message, true → valid
  if (field.validation) {
    try {
      // Merge formValues + current field value into one scope object
      // field value must be included so the expression can reference it by name
      const scope    = { ...(formValues ?? {}), [field.name]: value }
      const keys     = Object.keys(scope)
      const vals     = keys.map(k => scope[k])
      const fn       = new Function(...keys, `return (${field.validation})`)
      const result   = fn(...vals)
      if (result !== true) {
        const msg = typeof result === 'string' ? result : `${field.caption || field.name} validation failed`
        return { valid: false, message: msg }
      }
    } catch {
      // expression error — don't block user
    }
  }
  return { valid: true, message: '' }
}

// ── evalSchemaValidation — evaluate field.validation expression ──────────────
// Mirrors FormService.evalValidation. Returns error string or null if valid.
function evalSchemaValidation(expr: string, scope: Record<string, any>): string | null {
  try {
    const keys = Object.keys(scope)
    const vals = keys.map(k => scope[k])
    // eslint-disable-next-line no-new-func
    const fn     = new Function(...keys, `return (${expr})`)
    const result = fn(...vals)
    if (result === true) return null
    return typeof result === 'string' ? result : 'Validation failed'
  } catch {
    return null   // expression error — don't block
  }
}

// ── useFieldValidation hook ───────────────────────────────────────────────────
function useFieldValidation(field: IField, value?: any, formValues?: Record<string, any>) {
  const [error, setError]   = useState('')
  const [touched, setTouched] = useState(false)

  // Reset touched + error when a fresh form loads (newForm OR openForm).
  // formLoadCount bumps on both. Without this, fields keep their "touched"
  // state across record loads, so the previous record's validation state
  // (e.g. "X is required" from a failed Save attempt) leaks into the
  // newly opened record even when its values are fully populated.
  const ctx = useContext(FormServiceContext)
  const formLoadCount = ctx?.formLoadCount ?? 0
  const seenFormLoadCount = useRef(formLoadCount)
  useEffect(() => {
    if (seenFormLoadCount.current === formLoadCount) return
    seenFormLoadCount.current = formLoadCount
    setTouched(false)
    setError('')
  }, [formLoadCount])

  // Re-validate whenever the current value changes AND the field has been touched.
  // This clears stale errors when a scheme action sets a required field programmatically
  // after it was already blurred empty (e.g. voucher_type, invoice_date set by onInit).
  useEffect(() => {
    if (!touched) return
    const r = validateOnBlur(field, value, formValues, ctx?.appVars)
    if (r.message) { setError(r.message); return }
    if (field.validation) {
      const scope = { ...(formValues ?? {}), [field.name]: value }
      const schemaErr = evalSchemaValidation(field.validation as string, scope)
      if (schemaErr) { setError(schemaErr); return }
    }
    setError('')
  }, [value, touched]) // eslint-disable-line react-hooks/exhaustive-deps

  const onInput = useCallback((v: any) => {
    const r = validateOnInput(field, v)
    setError(r.valid ? '' : r.message)
  }, [field])

  const onBlur = useCallback((v: any) => {
    setTouched(true)
    // 1. Built-in rules (required, min, max, pattern…)
    const r = validateOnBlur(field, v, formValues, ctx?.appVars)
    if (r.message) { setError(r.message); return }
    const r2 = validateOnInput(field, v)
    if (!r2.valid) { setError(r2.message); return }
    // 2. Schema validation expression: e.g. "amount > 1500 ? true : 'Must be > 1500'"
    if (field.validation) {
      const scope = { ...(formValues ?? {}), [field.name]: v }
      const schemaErr = evalSchemaValidation(field.validation as string, scope)
      if (schemaErr) { setError(schemaErr); return }
    }
    setError('')
  }, [field, formValues])

  // Only surface errors after the user has interacted with the field
  return { error: touched ? error : '', onInput, onBlur }
}

// ── Option type — option objects from SQL lookups carry extra columns ─────────
export interface OptionType {
  label: string
  value: any
  [col: string]: any   // extra columns for fillData spreading
}

// ── useFieldOptions — async SQL-driven option loading ─────────────────────────
// Real IStatementObject shape (from server JSON):
//   sql.sql           → query string
//   sql.sourceField   → key column (uppercase, e.g. "COMPANYID")
//   sql.fields[]      → [keyCol, displayCol, ...] (uppercase)
//   selectMode        → 'sql' | 'list' | 'api' | 'variable'

// A field needs options when modeOfEntry is Select OR selectMode is sql with a real query
function fieldNeedsOptions(field: IField): boolean {
  if (field.radioGroupList?.length) return true
  if (field.listConfig?.listValue?.length) return true
  if (field.listValue?.trim()) return true                    // comma-sep string
  if (field.selectMode === 'sql' && !!field.sql?.sql) return true
  return false
}

// ── resolveParam — resolve a bind-param value from formValues ────────────────
// When a Select field stores a full option object { value: 1, label: 'Chennai',
// cityname: 'Chennai', statemasterid: 5, ... }, a SQL bind param like :city
// should resolve to the column that matches the param name, not always .value.
//
// Resolution order:
//   1. Option object with matching column → use that column value
//   2. Option object → fall back to .value (FK id)
//   3. Plain primitive + isReference field with loaded options → look up FK id
//   4. Plain primitive → use directly
/**
 * Does the SQL compare :param against a NAME column? e.g. "locname = :locid".
 * resolveParam sends the FK id for any param ending in "id" — wrong when the SQL
 * compares it to a text name column (aprde Previous Process: locname = :locid sent
 * 10000000005111, the fetch was then treated as unresolved and never ran → "No results").
 */
function sqlComparesToNameColumn(sql: string, paramName: string): boolean {
  if (!sql || !paramName) return false
  const p = paramName.replace(/[^\w]/g, '')
  const left  = new RegExp(`([\\w.]+)\\s*(?:=|<>|!=|\\bin\\s*\\()\\s*:${p}\\b`, 'gi')
  const right = new RegExp(`:${p}\\b\\s*(?:=|<>|!=)\\s*([\\w.]+)`, 'gi')
  const cols: string[] = []
  for (const m of sql.matchAll(left))  cols.push(m[1])
  for (const m of sql.matchAll(right)) cols.push(m[1])
  return cols.length > 0 && cols.every(c => /name$/i.test(c.split('.').pop() ?? ''))
}

/** resolveParam, but a *id param compared to a name column gets the option's label */
function resolveParamForSql(
  paramName: string, raw: any, sql: string,
  fieldOptionsLookup?: Record<string, any[]>, fieldSchemas?: IField[],
): any {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw &&
      paramName.toLowerCase().endsWith('id') && raw.label != null && sqlComparesToNameColumn(sql, paramName)) {
    return raw.label
  }
  return resolveParam(paramName, raw, fieldOptionsLookup, fieldSchemas)
}

function resolveParam(
  paramName: string,
  raw: any,
  fieldOptionsLookup?: Record<string, any[]>,   // FormService.fieldOptions
  fieldSchemas?: IField[],                        // all schema fields for isReference check
): any {
  if (raw === null || raw === undefined) return null

  // Option object — try to find a column that matches the param name
  if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    const key = paramName.toLowerCase()
    const keys = Object.keys(raw).map(k => k.toLowerCase())

    // 1. Exact match: :branchid → 'branchid' column, :company → 'company' column
    const exactIdx = keys.indexOf(key)
    if (exactIdx !== -1) return raw[Object.keys(raw)[exactIdx]]

    // 2. Prefix match: :company → prefer 'companyname' over 'companyid'/'companycode'
    //    Exception: if param name itself ends with 'id' (e.g. :branchid, :companyid),
    //    prefer the FK id value — these SQL params compare to bigint FK columns.
    const rawKeys = Object.keys(raw)
    const prefixKeys = rawKeys.filter(k =>
      k.toLowerCase().startsWith(key) && k !== 'value' && k !== 'label'
    )
    if (prefixKeys.length) {
      if (key.endsWith('id')) {
        // Param ends with 'id' → use the id/value column, not the name column
        const idKey = prefixKeys.find(k => k.toLowerCase().endsWith('id') || k.toLowerCase().endsWith('code'))
        return idKey ? raw[idKey] : (raw.value ?? raw[prefixKeys[0]])
      }
      // Prefer *name column (display name) over *id/*code columns
      // Only use prefix key if it ends with 'name' — otherwise fall to label
      // (avoids picking 'processmasterid' for :process param)
      const nameKey = prefixKeys.find(k => k.toLowerCase().endsWith('name'))
      if (nameKey) return raw[nameKey]
    }

    // 3. Param ends with 'id' → always return FK value, not label
    if (key.endsWith('id')) return raw.value

    // 4. Use label (display value) — correct for text-comparison SQL
    return raw.label ?? raw.value
  }

  // Plain primitive — only look up fieldOptions when raw is a numeric id.
  const isNumericRaw = typeof raw === 'number' ||
    (typeof raw === 'string' && /^\d+$/.test(String(raw)) && String(raw).length >= 6)

  // For *id params with a non-numeric string value (e.g. partyid="A2B YARN MILL"):
  // look up fieldOptions to find the FK numeric id
  const lp0 = paramName.toLowerCase()
  if (!isNumericRaw && typeof raw === 'string' && lp0.endsWith('id') && fieldOptionsLookup && fieldSchemas) {
    const opts: any[] = fieldOptionsLookup[paramName] ?? []
    if (opts.length) {
      const str = raw.toLowerCase().trim()
      const match = opts.find((o: any) =>
        String(o.label ?? '').toLowerCase() === str ||
        Object.values(o).some((col: any) => String(col ?? '').toLowerCase() === str)
      )
      if (match) return match.value ?? match[Object.keys(match)[0]]
    }
  }

  if (isNumericRaw && fieldOptionsLookup && fieldSchemas) {
    const sourceField = fieldSchemas.find(f => f.name === paramName)
    if (sourceField?.isReference) {
      const opts: any[] = fieldOptionsLookup[paramName] ?? []
      if (opts.length) {
        const str = String(raw).toLowerCase().trim()
        const match = opts.find((o: any) =>
          String(o.value ?? '').toLowerCase() === str ||
          String(o.label ?? '').toLowerCase() === str ||
          Object.values(o).some((col: any) => String(col ?? '').toLowerCase() === str)
        )
        if (match) return match.label ?? match.value
      }
    }
  }

  // For non-id params: if value is a number, return as string
  // so it doesn't get cast as ::numeric when compared to varchar columns.
  // :cstyleno = 1503 (number) → "1503" (string) → ::varchar → prodcode = '1503' ✓
  // :selrate  = 509  (number) → kept as number  → ::numeric → BETWEEN numeric ✓
  // Rule: params ending with 'id','rate','amt','qty','val','per','price' stay numeric
  const lp = paramName.toLowerCase()
  const isNumericParam = lp.endsWith('id') || lp.endsWith('rate') || lp.endsWith('amt') ||
    lp.endsWith('qty') || lp.endsWith('val') || lp.endsWith('per') || lp.endsWith('price') ||
    lp.endsWith('amount') || lp.endsWith('value') || lp.endsWith('total') || lp.endsWith('count')
  if (typeof raw === 'number' && !isNumericParam) return String(raw)

  return raw
}

// ── FK Options Debug Logger ──────────────────────────────────────────────────

export function useFieldOptions(
  field: IField,
  appName: string,
  formValues?: Record<string, any>,
  rowData?: Record<string, any>,
  appVars?: Record<string, any>,
  fieldSchemas?: IField[],
  skip?: boolean,   // skip network call when field is hidden
) {
  // Access FormService.fieldOptions so isReference string params can be resolved to FK ids
  const ctx = useContext(FormServiceContext)

  // ── Extract bind param names from SQL (e.g. :city → ['city']) ────────────
  // Deduplicate: :alie appearing 4× in a UNION query should only produce one param entry.
  // ── :param = required (null blocks fetch), :param* = optional (null allowed) ──
  const sqlStr0Raw = field.sql?.sql ?? ''
  // Strip * suffix from param names in SQL before sending to server
  const sqlStr0 = sqlStr0Raw.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1')
  // Extract all param names (with or without *)
  const _allParamMatches = sqlStr0Raw.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*?/g) ?? []
  // Optional params — those marked with * suffix in SQL (null allowed, fetch still fires)
  const optionalParamNames = new Set<string>(
    (_allParamMatches)
      .filter((m: string) => m.endsWith('*'))
      .map((m: string) => m.slice(1, -1))  // strip : and *
  )
  const paramNames0: string[] = sqlStr0
    ? [...new Set<string>((_allParamMatches).map((m: string) => m.replace(/^:|\*$/g, '')))]
    : []
  // Cross-grid list params: used as "IN ( :p )" and p is a field of a grid DC, not of this row,
  // the header or the app variables (e.g. dc4.styno … IN ( :styleno ), styleno in dc2).
  // They get ALL that grid's row values comma-joined (see computeGridColumnValues) and the
  // field behaves like a row-param field (never adopts the shared options cache).
  const _hasKey = (o: any, k: string) => !!o && Object.keys(o).some(x => x.toLowerCase() === k.toLowerCase())
  const _inListNames = new Set(String(sqlStr0 || '').match(/\bIN\s*\(\s*:([A-Za-z_][A-Za-z0-9_]*)\s*\)/gi)?.map(m => m.replace(/^IN\s*\(\s*:|\s*\)$/gi, '').toLowerCase()) ?? [])
  const crossGridParamNames: string[] = paramNames0.filter(pn =>
    _inListNames.has(pn.toLowerCase()) && !_hasKey(rowData, pn) && !_hasKey(formValues, pn) && !_hasKey(appVars, pn) &&
    (((ctx as any)?.schema?.documents ?? []) as any[]).some(d => (d.asGrid || d.asPopGrid) && (d.fields ?? []).some((f: any) => String(f.name).toLowerCase() === pn.toLowerCase())))
  // Row-param fields (e.g. tdssection depends on :natofpay, which differs per row)
  // must NOT seed from the global ctx.fieldOptions[field.name] cache — that cache
  // is shared across every row using this field name, so row 2 would incorrectly
  // start with row 1's resolved options (e.g. "194C") before its own row-specific
  // fetch (e.g. "194Q") completes. This caused useAutoSelect to fire on the wrong,
  // stale single-option result and then refuse to correct itself once the right
  // options arrived (since the value was already a "resolved" object by then).
  const hasRowParamsForPreload = (rowData != null && paramNames0.some(k => k in rowData)) || crossGridParamNames.length > 0
  // Seed initial options from FormService.fieldOptions if pre-loaded server-side —
  // only for fields whose options are the same regardless of which row asks for them.
  const preloadedOptions: OptionType[] = hasRowParamsForPreload ? [] : (ctx?.fieldOptions?.[field.name] ?? [])
  const [options, setOptions] = useState<OptionType[]>(preloadedOptions)
  // New record: options that depend on :params belong to the previous record (e.g. the styles
  // of the old IO) — forget them so nothing is auto-selected from them before they reload
  const newFormCountOpt = ctx?.newFormCount ?? 0
  const firstNewFormCount = useRef(newFormCountOpt)
  // Track current options length via ref so newFormCount effect can read it synchronously
  // without capturing stale closure values.
  const optionsLenRef = useRef(options.length)
  optionsLenRef.current = options.length
  const [loading, setLoading] = useState(false)
  const [forceReload, setForceReload] = useState(0)
  useEffect(() => {
    if (newFormCountOpt === firstNewFormCount.current) return
    // Reset option cache refs on New form — same as openRecordCount does for openForm.
    // Without this, static SQL fields keep adoptedPreloadRef=true and loadedForSnapshot
    // from the previous record, so the fetch effect returns early ("already loaded")
    // and the dropdown shows only the previous record's filtered options (e.g. "1 recently").
    adoptedPreloadRef.current = false
    loadedForSnapshotRef.current = '__NONE__'
    fetchStateRef.current = { fetching: false, snapshot: '' }
    if (paramNames0.length) {
      setOptions([])
    } else if (field.selectMode === 'sql' && sqlStr0 && !hasRowParamsForPreload) {
      // Static SQL field (no params): refs reset above won't trigger the fetch effect
      // because refs are not React state. Use optionsLenRef (always current) to check
      // if stale options exist from previous record (Load→New). If yes, clear and force
      // fetch re-run. If empty (menu new form), normal fetch flow handles it fine.
      if (optionsLenRef.current > 0) {
        setOptions([])
        // Delay forceReload so resolveHiddenAutoSelectFields() can complete first.
        // Company/branch fieldOptions must be ready before the SQL fetch runs,
        // otherwise :company param resolves to the raw string instead of the option
        // object and the SQL returns only 1 filtered row instead of the full list.
        const timer = setTimeout(() => {
          setForceReload(n => n + 1)
        }, 300)
        return () => clearTimeout(timer)
      }
    }
  }, [newFormCountOpt])  // eslint-disable-line react-hooks/exhaustive-deps
  const [liveLoadedTerm, setLiveLoadedTerm] = useState('')  // term that produced current options

  const sqlStr = field.sql?.sql ?? ''
  // List options by reference: the server reads this field's SQL from the saved form — the SQL is not sent
  const sqlRef = ctx?.schema?.name ? { formname: String(ctx.schema.name).trim(), fieldname: field.name } : {}

  // Server-side live search: when field.liveSearch is on for a SQL select, options
  // are fetched from the server per keystroke (ILIKE) instead of loaded all at once.
  const isLive = !!field.liveSearch && field.selectMode === 'sql' && !!sqlStr
  const searchColsFor: string[] = (field.sql?.searchFields?.length ? field.sql.searchFields : (field.sql?.fields ?? [])) as string[]
  // Holds the last resolved bind params so liveSearch() can reuse them.
  const liveParamsRef = useRef<{ params: Record<string, any>; paramTypes: Record<string, string> }>({ params: {}, paramTypes: {} })

  // Map raw DB rows → OptionType[] (value/label + all columns in lower+UPPER case).
  const mapRows = useCallback((rows: any[]): OptionType[] => {
    if (!rows.length) return []
    const fieldCols: string[] = (field.sql?.fields ?? []).map((c: string) => c.toLowerCase())
    const valueCol = field.sql?.sourceField
      ? field.sql.sourceField.toLowerCase()
      : (fieldCols[0] ?? Object.keys(rows[0])[0].toLowerCase())
    const displayCol = field.sql?.sourceField
      ? (fieldCols[1] ?? Object.keys(rows[0])[1]?.toLowerCase() ?? valueCol)
      : (fieldCols[0] ?? Object.keys(rows[0])[0].toLowerCase())
    const coerce = (v: any): any => {
      if (v === null || v === undefined || typeof v !== 'string' || v === '') return v
      if (v === 't' || v === 'true') return true
      if (v === 'f' || v === 'false') return false
      if (/^-?\d+$/.test(v)) return parseInt(v, 10)
      if (/^-?\d+\.\d+$/.test(v)) return parseFloat(v)
      return v
    }
    return rows.map(row => {
      const r: Record<string, any> = {}
      for (const k of Object.keys(row)) {
        const coerced = coerce(row[k])
        r[k.toLowerCase()] = coerced
        r[k.toUpperCase()] = coerced
      }
      return {
        value: r[valueCol] ?? r[valueCol.toUpperCase()],
        label: String(r[displayCol] ?? r[displayCol.toUpperCase()] ?? r[valueCol] ?? ''),
        ...r,
      }
    })
  }, [field.sql])

  // ── Extract bind param names from SQL (e.g. :city → ['city']) ────────────
  // (computed earlier as paramNames0, alongside sqlStr0, to gate the preload above)
  const paramNames = paramNames0

  // ── Merge param sources: rowData (current grid row) takes priority over
  // formValues (header fields). This allows grid SQL Select fields whose params
  // reference sibling row columns (e.g. :companyname, :statename) to resolve
  // correctly from the row rather than from the header.
  // appVars (e.g. username, login_company) are the lowest-priority param source —
  // they carry session variables that are not form fields (e.g. :username in vouchertype SQL).
  // A :param that is a field of ANOTHER grid DC (e.g. dc4.styno SQL "… IN ( :styleno )" with
  // styleno in dc2): send ALL that grid's row values, comma-joined, blanks / duplicates removed
  // ("CSS123,CSS124") — the server turns  IN ( :p )  into  = ANY(string_to_array(…, ',')).
  // Character fields send the display text, numeric fields the id (same rule as everywhere).
  // Not used when the value exists in this row or in the header.
  const computeGridColumnValues = (): Record<string, string> => {
    const out: Record<string, string> = {}
    const docs: any[] = (ctx as any)?.schema?.documents ?? []
    const allVals: Record<string, any> = { ...(formValues ?? {}), ...((ctx as any)?.values ?? {}) }
    for (const pn of crossGridParamNames) {
      const gdoc = docs.find(d => (d.asGrid || d.asPopGrid) && (d.fields ?? []).some((f: any) => String(f.name).toLowerCase() === pn.toLowerCase()))
      if (!gdoc) continue
      const rows = allVals[gdoc.tableName]
      if (!Array.isArray(rows)) continue
      const gf = (gdoc.fields ?? []).find((f: any) => String(f.name).toLowerCase() === pn.toLowerCase())
      const numeric = String(gf?.fieldType).toLowerCase() === 'numeric'
      const vals = rows.map(r => {
        const v = r?.[gf.name]
        if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) return numeric ? v.value : (v.label ?? v.value)
        return v
      }).filter(v => v !== null && v !== undefined && String(v).trim() !== '').map(v => String(v).trim())
      if (vals.length) out[pn] = [...new Set(vals)].join(',')   // none → unset, as before
    }
    return out
  }
  const gridColumnValues = computeGridColumnValues()
  // Re-render when the OTHER grid changes (e.g. a dc2 row added) — only if the joined value
  // actually changed, so unrelated edits cost nothing
  const [, setGridColTick] = useState(0)
  const gridColKeyRef = useRef(JSON.stringify(gridColumnValues))
  gridColKeyRef.current = JSON.stringify(gridColumnValues)
  const gridColParams = crossGridParamNames.join(',')
  useEffect(() => {
    const sub = (ctx as any)?.subscribe
    if (!gridColParams || typeof sub !== 'function') return
    return sub.call(ctx, () => {
      const next = JSON.stringify(computeGridColumnValues())
      if (next !== gridColKeyRef.current) setGridColTick(t => t + 1)
    })
  }, [gridColParams])  // eslint-disable-line react-hooks/exhaustive-deps
  const mergedValues = { ...(appVars ?? {}), ...(formValues ?? {}), ...gridColumnValues, ...(rowData ?? {}) }

  // ── Stable snapshot of current bind-param primitive values ───────────────
  // Each param's value is unwrapped from option objects so the dep string is
  // always a primitive: "city=5" not "city=[object Object]".
  // This is computed on every render (cheap) and used as an effect dep string.
  // Normalize param values: null/undefined/blank → '' so whitespace doesn't trigger re-fetch
  const normalizeParam = (v: any) => {
    if (v === null || v === undefined) return ''
    if (typeof v === 'string' && !v.trim()) return ''
    return String(resolveParam('', v) ?? v)
  }
  const fieldOptionsForSnapshot = ctx?.fieldOptions ?? {}

  // Helper: if param value is a raw numeric DB id, find a related resolved field option.
  // e.g. :company → mergedValues.company=10000000000003 (DB int) but
  //      mergedValues.company1={value:10000000000003,label:'Champion Soft Solutions'}
  // → use company1's resolved option to extract the company NAME for the SQL param.
  // Also falls back to fieldOptionsLookup (loaded options cache) when no sibling option
  // object exists yet — covers the openForm case where company/branch options are loaded
  // by GridSelectLoad into fieldOptions before the header SmartField has resolved them.
  const resolveWithRelated = (key: string, raw: any) => {
    // For params ending with 'id' (e.g. :branchid, :companyid) — these are FK comparisons
    // on bigint columns. Return the raw value directly; don't look for related option objects
    // (which would return a label string and cause "bigint = varchar" type mismatch).
    if (key.toLowerCase().endsWith('id')) return raw

    const isNumId = typeof raw === 'number' ||
      (typeof raw === 'string' && /^\d+$/.test(String(raw)) && String(raw).length >= 8)
    // Look for a related resolved field when:
    //   (a) raw is a numeric id (e.g. company = 10000000000003) — use the label instead
    //   (b) raw is null/undefined (new form) — company1 may already be selected via autoSelect
    if (!isNumId && raw !== null && raw !== undefined) return raw
    // 1. Check sibling option objects in mergedValues (e.g. company1 resolved by SmartField)
    for (const [fk, fv] of Object.entries(mergedValues)) {
      if (fk !== key && fk.toLowerCase().startsWith(key.toLowerCase()) &&
          fv && typeof fv === 'object' && !Array.isArray(fv) && 'value' in fv) {
        return fv   // use resolved option object from the related field
      }
    }
    // 2. Fall back to fieldOptionsLookup — e.g. company options loaded by GridSelectLoad
    //    during openForm. Match the raw FK id against loaded options so we can return
    //    the full option object (with companyname) instead of the unresolved numeric id.
    if (isNumId && raw !== null && raw !== undefined) {
      const opts: any[] = fieldOptionsForSnapshot[key] ?? []
      if (opts.length) {
        const str = String(raw).trim()
        const match = opts.find((o: any) =>
          String(o.value ?? '').trim() === str ||
          Object.values(o).some((v: any) => String(v ?? '').trim() === str)
        )
        if (match) return match  // return full option object so resolveParam extracts the name
      }
    }
    // 3. When fieldOptions is empty (cleared at openForm start) and raw is a numeric FK id,
    //    fall back to appVars for a pre-resolved text value of the same param.
    //    e.g. company=10000000000030 (raw FK) → appVars.login_company="CHAMPION SOFT SOLUTIONS"
    //    This covers ListView → row click where fieldOptions={} but appVars still has the
    //    session company name needed by branch/partyLedger/taxType SQL params.
    if (isNumId && appVars) {
      const lk = key.toLowerCase()
      for (const [ak, av] of Object.entries(appVars)) {
        if (av === null || av === undefined || av === '') continue
        const alk = ak.toLowerCase()
        if (alk === lk || alk === `login_${lk}` || alk === `${lk}name` || alk.startsWith(`${lk}_`)) {
          const isNumVal = typeof av === 'number' || /^\d{6,}$/.test(String(av))
          if (!isNumVal) return av
        }
      }
    }
    return raw
  }

  const bindParamSnapshot = paramNames
    .map(k => {
      const val = normalizeParam(resolveParamForSql(k, resolveWithRelated(k, mergedValues[k]), sqlStr, fieldOptionsForSnapshot, fieldSchemas))
      // Also encode whether the param field's options are loaded — this makes the snapshot
      // change when company options arrive even if the param value string stays the same.
      // e.g. company param = "Champion Soft Solutions" both before and after resolution,
      // but fieldOptions['company'] goes from [] to [options] — snapshot must reflect that.
      // A param is considered "loaded" if:
      //   (a) fieldOptions[paramName] has entries (global store), OR
      //   (b) the value itself is already a resolved option object {value, label, ...}
      //       — this happens for grid row fields selected by the user (e.g. natofpay)
      //       whose options are not stored globally but are already fully resolved.
      const srcField = fieldSchemas?.find(f => f.name === k)
      const paramVal = mergedValues[k]
      // If this param comes directly from appVars (application variable like comp_led_flag,
      // login_company, tds_control) — it is a session constant, never changes after login.
      // Treat it as already-stable: no _id suffix, no optionsLoaded counter.
      const isAppVar = appVars != null && k in appVars
      if (isAppVar) {
        // Use the appVar value directly (resolveWithRelated already handled it via step 3)
        return `${k}=${val ?? ''}`
      }
      const isAlreadyResolved = paramVal && typeof paramVal === 'object' && !Array.isArray(paramVal) && 'value' in paramVal
      const rawIsNumericId = !isAlreadyResolved && !k.toLowerCase().endsWith('id') && srcField?.isReference && (
        typeof paramVal === 'number' ||
        (typeof paramVal === 'string' && /^\d+$/.test(String(paramVal)) && String(paramVal).length >= 8)
      )
      // val may already be the resolved name (from resolveWithRelated → fieldOptionsLookup).
      // If so, treat as resolved — don't append _id flag or optionsLoaded counter.
      const valIsNumericId = rawIsNumericId &&
        (typeof val === 'number' || (/^\d+$/.test(String(val ?? '')) && String(val ?? '').length >= 8))
      // Only track optionsLoaded when raw value is still a numeric id needing resolution.
      // id-suffixed params (branchid, companyid) are already FK values — no resolution needed.
      const optionsLoaded = (srcField?.isReference && !isAlreadyResolved && valIsNumericId)
        ? ((fieldOptionsForSnapshot[k]?.length ?? 0) > 0 ? '1' : '0')
        : ''
      const rawIdFlag = valIsNumericId ? '_id' : ''
      return `${k}=${val}${optionsLoaded}${rawIdFlag}`
    })
    .join('&')

  // Stabilize the snapshot: only update the ref when the string actually changes.
  // This prevents double-fetches caused by new formValues object references on
  // every FormService.notify() call even when param values haven't changed.
  const snapshotRef = useRef<string>('')
  const stableSnapshot = snapshotRef.current === bindParamSnapshot
    ? snapshotRef.current
    : (() => { snapshotRef.current = bindParamSnapshot; return bindParamSnapshot })()



  // ── Sync pre-loaded options when FormService populates fieldOptions after mount ──
  // resolveHiddenAutoSelectFields is async — it may finish after the component mounts.
  // When ctx.fieldOptions[field.name] arrives (not yet in local state), adopt it
  // and skip the SQL fetch. Use a ref to track if we've already adopted pre-loaded options.
  const adoptedPreloadRef = useRef(false)
  // Tracks which stableSnapshot value options were successfully loaded for.
  // When this matches stableSnapshot and options exist, skip re-fetch.
  // If pre-loaded options exist on mount, mark as already loaded so the effect skips.
  const loadedForSnapshotRef = useRef<string>('__NONE__')
  // Tracks whether a fetch is currently IN-FLIGHT and which snapshot it is for.
  // Using a separate object so both the "is fetching" flag and "which snapshot"
  // are updated atomically, avoiding sentinel-value collisions with empty strings.
  const fetchStateRef = useRef<{ fetching: boolean; snapshot: string }>({ fetching: false, snapshot: '' })
  // Detect whether any SQL param comes from rowData (row-specific param).
  // Row-specific params mean options differ per row — never adopt from ctx cache.
  const hasRowParams = (rowData != null && paramNames.some(k => k in rowData)) || crossGridParamNames.length > 0

  const ctxFieldOptions = ctx?.fieldOptions?.[field.name]
  useEffect(() => {
    if (isLive) return   // live search: never adopt preloaded options — fetch on type only
    if (!ctxFieldOptions?.length) return
    if (adoptedPreloadRef.current) return
    // Skip adoption when a manual reload is in progress
    if (loadedForSnapshotRef.current === '__FORCE_RELOAD__') return
    // Skip adoption when forceReload > 0 — a Load→New re-fetch is in progress.
    // The cache may hold stale options from resolveHiddenAutoSelectFields re-populating
    // fieldOptions after _initNew cleared them. The SQL fetch will set the correct options.
    if (forceReload > 0) return
    // Row-param fields (e.g. tdssection depends on :natofpay, which differs per row)
    // must NEVER adopt the global ctx.fieldOptions cache — that cache holds whichever
    // row last resolved this field name, so row 2 could adopt row 1's options (e.g.
    // "194C" instead of row 2's correct "194Q"). useAutoSelect would then fire on
    // that wrong single-option result and lock it in as a "resolved" value before
    // row 2's own per-row fetch ever completes. Always wait for the real fetch.
    if (hasRowParams) return
    // Options arrived from FormService server-side resolution — adopt them
    adoptedPreloadRef.current = true
    loadedForSnapshotRef.current = stableSnapshot
    setOptions(ctxFieldOptions)
    setLoading(false)
  }, [ctxFieldOptions?.length, forceReload])  // eslint-disable-line react-hooks/exhaustive-deps

  const openRecordCount = (ctx as any)?.openRecordCount ?? 0
  // true while a saved record is being opened. The option fetch is skipped during
  // openForm, so the effect must re-run when it ends — otherwise a field whose params
  // did not change (grid "Previous Process") never loaded its list after Load.
  const isOpeningRecord = !!(ctx as any)?._isOpenForm

  // ── Reset cache refs on record navigation ────────────────────────────────────
  // When a new record is opened (openRecordCount changes), reset ALL cache refs
  // so SmartFields re-evaluate their options against the new record's values.
  // Previously only row-param fields were reset — non-row-param fields (branch,
  // partyLedger, taxType etc.) kept stale refs from the previous record, causing
  // useFieldOptions to return early ("already loaded for this snapshot") and never
  // re-resolve the new pendingSelectValues → fields showed "— Select —" in ListView.
  const prevOpenRecordRef = useRef(openRecordCount)
  useEffect(() => {
    if (prevOpenRecordRef.current === openRecordCount) return
    prevOpenRecordRef.current = openRecordCount
    adoptedPreloadRef.current = false
    loadedForSnapshotRef.current = '__NONE__'
    fetchStateRef.current = { fetching: false, snapshot: '' }
  }, [openRecordCount])

  // ── pendingKey — stable dep for live-search pending resolution ──────────────
  // ctx.pendingSelectValues changes when openForm populates it (async, after mount).
  // Including pendingKey as an effect dep causes the useFieldOptions effect to re-run
  // when the pending value arrives, triggering the openForm label-resolution fetch.
  // Without this, the effect only ran once on mount (before openForm set pendingValues)
  // and never fired the network call — so live-search fields stayed blank on record open.
  const pendingKey = isLive
    ? String(ctx?.pendingSelectValues?.[field.name] ?? '')
    : ''

  useEffect(() => {
    let _cancelled = false  // set to true on cleanup to cancel in-flight fetch
    if (skip) return   // hidden field — don't load options
    if (!fieldNeedsOptions(field)) return

    // If value is already a resolved option object (server pre-resolved FK),
    // skip SQL fetch — set single option for display, load all on dropdown open
    if (field.selectMode === 'sql' && !isLive && forceReload === 0) {
      const curVal = mergedValues[field.name]
      const isResolved = curVal && typeof curVal === 'object' && !Array.isArray(curVal) && 'value' in curVal
      if (isResolved && !ctx?.pendingSelectValues?.[field.name]) {
        const existingOpt = { value: (curVal as any).value, label: (curVal as any).label ?? (curVal as any).value, ...(curVal as any) }
        setOptions(markValueOnly([existingOpt]))
        loadedForSnapshotRef.current = stableSnapshot
        setLoading(false)
        return () => { _cancelled = true }
      }
      // During openForm — skip SQL fetch; let server resolution complete first
      if (ctx?._isOpenForm) {
        // No-param fields: always skip during open (will load on dropdown)
        if (paramNames.length === 0) return () => { _cancelled = true }
        // Grid row fields: skip if value is already resolved or empty (param fields resolve separately)
        if (rowData != null) return () => { _cancelled = true }
      }
    }

    // Debug: log which fields fire SQL fetch

    // Live search: do NOT load all options up front.
    // BUT on openForm (recid>0), if there's a pending value (existing record),
    // fetch just that record so the selected label resolves correctly.
    if (isLive) {
      // ── Always build and cache bind params for live-search fields ──────────
      // liveParamsRef is read by liveSearch() on every keystroke. Without this,
      // params like :nbuyername are never sent and the server-side search ignores
      // them (the SQL runs without the WHERE clause param, returning wrong results
      // or a DB error). Build here whenever stableSnapshot changes (same dep as
      // the non-live SQL branch) so the ref stays in sync with the form values.
      if (paramNames.length > 0) {
        const fieldOptionsLookupForLive = ctx?.fieldOptions ?? {}
        const liveParams: Record<string, any> = {}
        const liveParamTypes: Record<string, string> = {}
        for (const key of paramNames) {
          liveParams[key] = resolveParam(key, resolveWithRelated(key, mergedValues[key]), fieldOptionsLookupForLive, fieldSchemas)
          const srcField = fieldSchemas?.find(f => f.name === key)
          if (srcField) {
            liveParamTypes[key] = srcField.fieldType
          } else if (key.toLowerCase().endsWith('id') && key.toLowerCase() !== 'tsid') {
            liveParamTypes[key] = 'numeric'
          }
        }
        liveParamsRef.current = { params: liveParams, paramTypes: liveParamTypes }
      }

      const pending = ctx?.pendingSelectValues?.[field.name]
      // Resolve pending value when:
      //  (a) _isOpenForm is still true (normal openForm path), OR
      //  (b) pending value exists AND field has no resolved option yet AND params are now ready.
      //      This covers popup windows (e.g. Advance Payment opened from a linked form)
      //      where param-chain resolution completes AFTER the 800ms _isOpenForm timer expires
      //      — the _isOpenForm guard would cause the field to stay blank forever.
      const currentVal = ctx?.values?.[field.name]
      const isAlreadyResolved = currentVal && typeof currentVal === 'object' && 'value' in currentVal
      const hasPendingNow = pending !== undefined && pending !== null && pending !== ''
      const paramsNowReady = paramNames.length === 0 ||
        !paramNames.some(k => {
          if (optionalParamNames.has(k)) return false  // optional param — never blocks
          const v = liveParamsRef.current.params[k]
          return v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim())
        })
      const shouldResolve = hasPendingNow && !isAlreadyResolved &&
        (ctx?._isOpenForm || paramsNowReady)

      if (shouldResolve) {
        // Fetch by the stored value (FK id) so we can resolve label for display
        const pendingStr = String(pending).trim()
        if (pendingStr) {
          setLoading(true)
          // Use liveParamsRef (built above from resolved form values) so bind params
          // like :nbuyername are sent correctly. Fall back to a flat ctx.values snapshot
          // for no-param live-search fields (liveParamsRef.params will be {} in that case).
          // Without this, popup windows (e.g. Advance Payment opened from another form)
          // fail to resolve the displayed label because snap2 still contains raw FK ids
          // for unresolved Select fields whose params are not yet matched.
          // Rebuild params fresh from current mergedValues — liveParamsRef may be stale.
          // This ensures option objects (company={value,label}) are resolved to strings
          // and appVar booleans (comp_led_flag=null) are defaulted to false.
          const _freshFieldOpts = ctx?.fieldOptions ?? {}
          const _freshLiveP: Record<string, any> = {}
          const _freshLivePT: Record<string, string> = {}
          const _appVarKeySet = new Set(Object.keys(appVars ?? {}))
          for (const _k of paramNames) {
            _freshLiveP[_k] = resolveParamForSql(_k, resolveWithRelated(_k, mergedValues[_k]), sqlStr, _freshFieldOpts, fieldSchemas)
            // Default null appVar boolean params to false
            if ((_freshLiveP[_k] === null || _freshLiveP[_k] === undefined) && _appVarKeySet.has(_k)) {
              const _lk = _k.toLowerCase()
              if (_lk.endsWith('flag') || _lk === 'tds' || _lk.endsWith('_yn')) _freshLiveP[_k] = false
            }
            const _sf = fieldSchemas?.find(f => f.name === _k)
            if (_sf) _freshLivePT[_k] = _sf.fieldType
            else if (_k.toLowerCase().endsWith('id') && _k.toLowerCase() !== 'tsid') _freshLivePT[_k] = 'numeric'
          }
          const liveP = _freshLiveP
          const livePT = _freshLivePT
          const hasMissingLiveParam = paramNames.length > 0 &&
            paramNames.some(k => {
              const v = liveP[k]
              if (v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim())) {
                if (_appVarKeySet.has(k)) return false
                return true
              }
              return false
            })

          // If params are resolved, use them directly. Otherwise fall back to flat snapshot
          // (covers no-param fields and the edge case where params aren't ready yet).
          const baseParams: Record<string, any> = (!hasMissingLiveParam && paramNames.length > 0)
            ? liveP
            : (() => {
                // Fallback snapshot: use appVars as base, then overlay form values.
                // Resolve option objects to their display label (not FK .value) so
                // params like :company get 'CHAMPION SOFT SOLUTIONS' not a bigint.
                // Also replace null appVar booleans (e.g. comp_led_flag=null) with false.
                const snap2: Record<string, any> = {}
                for (const [ak, av] of Object.entries((ctx as any).appVars ?? {})) {
                  snap2[ak] = av === null && typeof av !== 'boolean' ? false : av
                }
                const fldOpts = (ctx as any).fieldOptions ?? {}
                const fldSchemas = (ctx as any).schema?.documents?.flatMap((d: any) => d.fields ?? []) ?? []
                for (const [k2, v2] of Object.entries((ctx as any).values ?? {})) {
                  snap2[k2] = resolveParam(k2, v2, fldOpts, fldSchemas)
                }
                return snap2
              })()
          const fetchParamTypes: Record<string, string> = (!hasMissingLiveParam && paramNames.length > 0)
            ? livePT
            : {}
          // If the SQL uses :search as a bind param (common pattern: WHERE col ILIKE :search),
          // inject '%' so the inner query returns all rows when we use search:'' wrapping.
          // Without this, :search resolves to null -> ILIKE NULL -> 0 rows -> no match.
          const hasSqlSearchParam = /:search\b/i.test(sqlStr)
          const fetchParams: Record<string, any> = hasSqlSearchParam
            ? { ...baseParams, search: '%' }
            : baseParams

          // Resolve the stored FK id / label back to a full option object so the
          // field displays its label on record open.
          //
          // Strategy: use the server-side live-search wrapping (search:'', searchCols)
          // which makes the server execute  SELECT * FROM (<inner>) __live LIMIT N
          // without any ILIKE filter. This bypasses any :search bind param that may
          // exist in the SQL itself (sending search:'' via liveExtra is different from
          // sending params.search — the server strips the inner :search param when it
          // wraps the subquery). We then match the returned rows by the stored FK value.
          //
          // Fallback: if the field SQL does NOT use server-side search cols (searchColsFor
          // is empty), fall back to a plain queryData with no search option so the inner
          // SQL runs as-is.
          const liveExtra = searchColsFor.length > 0
            ? { search: '', searchCols: searchColsFor, limit: 200, ...sqlRef }
            : sqlRef

          queryData(appName, sqlStr, fetchParams, fetchParamTypes, liveExtra)
            .then(res => {
              const rows = mapRows(res.data?.rows ?? [])
              const matched = rows.find((o: any) =>
                String(o.value ?? '').trim().toLowerCase() === pendingStr.toLowerCase() ||
                Object.values(o).some((v: any) => v !== null && v !== undefined && String(v).trim().toLowerCase() === pendingStr.toLowerCase())
              )
              if (matched && ctx) {
                setOptions(rows)
                setLiveLoadedTerm(pendingStr)
                const next = { ...ctx.pendingSelectValues }
                delete next[field.name]
                ctx.pendingSelectValues = next
                ctx.values = { ...ctx.values, [field.name]: matched }
                // storeFieldOptions calls notify() internally to trigger re-render
                ctx.storeFieldOptions(field.name, rows)
              } else if (!matched && rows.length === 0) {
                // No rows returned — the SQL may require :search to return results.
                // Re-try using the label/value as the search term so ILIKE matches it.
                const retrySearch = pendingStr
                queryData(appName, sqlStr, fetchParams, fetchParamTypes,
                  searchColsFor.length > 0
                    ? { search: retrySearch, searchCols: searchColsFor, limit: 200, ...sqlRef }
                    : sqlRef
                ).then(res2 => {
                  const rows2 = mapRows(res2.data?.rows ?? [])
                  const matched2 = rows2.find((o: any) =>
                    String(o.value ?? '').trim().toLowerCase() === pendingStr.toLowerCase() ||
                    Object.values(o).some((v: any) => v !== null && v !== undefined && String(v).trim().toLowerCase() === pendingStr.toLowerCase())
                  )
                  if (matched2 && ctx) {
                    setOptions(rows2)
                    setLiveLoadedTerm(pendingStr)
                    const next = { ...ctx.pendingSelectValues }
                    delete next[field.name]
                    ctx.pendingSelectValues = next
                    ctx.values = { ...ctx.values, [field.name]: matched2 }
                    ctx.storeFieldOptions(field.name, rows2)
                  }
                }).catch(() => {})
              }
            })
            .catch(() => {})
            .finally(() => setLoading(false))
        }
      } else {
        setLoading(false)
      }
      return
    }
    // Skip fetch if options already present (pre-loaded or adopted from FormService)
    // Skip fetch if we already loaded options for the current param snapshot.
    // loadedForSnapshotRef tracks which snapshot the options were loaded for —
    // set after successful fetch or adoption. Prevents re-fetch when autoSelect fires
    // onChange → setFieldValue → notify() → effect re-runs with same params.
    // Skip if already loaded OR already fetching for this exact param snapshot.
    // The "options.length > 0" check alone is insufficient — it misses the window
    // between effect firing and the async fetch resolving, causing duplicate fetches.
    if (loadedForSnapshotRef.current !== stableSnapshot && loadedForSnapshotRef.current !== '__NONE__' && loadedForSnapshotRef.current !== '__FORCE_RELOAD__') {
      adoptedPreloadRef.current = false
    }
    if (loadedForSnapshotRef.current === stableSnapshot && options.length > 0 && forceReload === 0) return
    if (fetchStateRef.current.fetching && fetchStateRef.current.snapshot === stableSnapshot) return

    const _currentVal = ctx?.values?.[field.name]
    const _isAlreadyResolvedOption =
      _currentVal !== null &&
      _currentVal !== undefined &&
      typeof _currentVal === 'object' &&
      !Array.isArray(_currentVal) &&
      'value' in (_currentVal as any) &&
      'label' in (_currentVal as any)
    if (_isAlreadyResolvedOption && options.length > 0 && loadedForSnapshotRef.current !== '__NONE__' && forceReload === 0) {
      loadedForSnapshotRef.current = stableSnapshot
      return
    }


    // If a script's loadDatasource() is still in-flight (or just completed within the same
    // event loop tick), adopt from fieldOptions cache to prevent a duplicate network call.
    // This covers the case where field.hidden=false triggers SmartField to mount and run
    // useFieldOptions while loadDatasource() already stored the result in fieldOptions.
    // If a script's loadDatasource() is in-flight for this field, wait for it to complete
    // and adopt its result — prevents duplicate fetch when field.hidden=false triggers
    // SmartField to mount before the script's await resolves.
    // Skip _loadDsInFlight adoption when forceReload > 0 — Load→New re-fetch must
    // bypass stale in-flight results from resolveHiddenAutoSelectFields.
    if (!hasRowParams && forceReload === 0 && (ctx as any)?._loadDsInFlight?.has(field.name)) {
      const existingPromise = (ctx as any)?._inflightPromises?.get(field.name)
      if (existingPromise) {
        setLoading(true)
        existingPromise.then((rows: any[]) => {
          if (_cancelled) return
          // Options stored by loadDatasource via storeFieldOptions — read from cache
          const cached = ctx?.fieldOptions?.[field.name]
          if (cached?.length) {
            adoptedPreloadRef.current = true
            loadedForSnapshotRef.current = stableSnapshot
            setOptions(cached)
          } else if (rows?.length) {
            setOptions(rows)
          }
          setLoading(false)
        }).catch(() => setLoading(false))
        fetchStateRef.current = { fetching: true, snapshot: stableSnapshot }
        return
      }
      // inFlight but no promise yet — options stored already, adopt from cache
      const cached = ctx?.fieldOptions?.[field.name]
      if (cached?.length) {
        adoptedPreloadRef.current = true
        loadedForSnapshotRef.current = stableSnapshot
        setOptions(cached)
        setLoading(false)
        return
      }
    }
    // If ctx has options cached (from any source: chain, script loadDatasource, preload), adopt immediately.
    // Applies both during openForm AND when a script has pre-populated the cache via
    // loadDatasource() before the field becomes visible — prevents duplicate network calls.
    // Row-param fields are excluded (hasRowParams check above) to avoid cross-row stale data.
    // Skip cache adoption when forceReload > 0 (e.g. Load→New triggered re-fetch) —
    // the cache may hold stale options from the previous record's script setOption() call.
    if (!hasRowParams && forceReload === 0) {
      const cached = ctx?.fieldOptions?.[field.name]
      if (cached?.length) {
        adoptedPreloadRef.current = true
        loadedForSnapshotRef.current = stableSnapshot
        setOptions(cached)
        return
      }
    } else if (ctx?._isOpenForm) {
      // During openForm, row-param fields can still adopt from ctx cache
      const cached = ctx?.fieldOptions?.[field.name]
      if (cached?.length) {
        adoptedPreloadRef.current = true
        loadedForSnapshotRef.current = stableSnapshot
        setOptions(cached)
        return
      }
    }

    // ── Static sources ────────────────────────────────────────────────────

    if (field.radioGroupList?.length) {
      setOptions(field.radioGroupList.map(v => ({ label: v, value: v })))
      return
    }

    if (field.listValue?.trim()) {
      setOptions(
        field.listValue.split(',').map(v => v.trim()).filter(Boolean).map(v => ({ label: v, value: v }))
      )
      return
    }

    if (field.listConfig?.listValue?.length) {
      setOptions(
        field.listConfig.listValue.map((item: any) =>
          typeof item === 'string'
            ? { label: item, value: item }
            : { label: item.label ?? item.value, value: item.value, ...item }
        )
      )
      return
    }

    // ── SQL-driven lookup ─────────────────────────────────────────────────
    if (field.selectMode === 'sql' && sqlStr) {
      setLoading(true)

      // Build params and paramTypes — resolve each bind param and determine its PG type
      // from the source field's fieldType so the server can cast correctly.
      const fieldOptionsLookup = ctx?.fieldOptions ?? {}
      const params: Record<string, any> = {}
      const paramTypes: Record<string, string> = {}
      for (const key of paramNames) {
        const srcField = fieldSchemas?.find(f => f.name === key)
        const rawVal = resolveWithRelated(key, mergedValues[key])

        // Select+isReference fields: resolve label vs FK value based on field type
        // If param field is Select+isReference, the stored value may be a FK option object
        // Use label for character SQL columns, value for numeric FK columns
        let resolvedVal = resolveParamForSql(key, rawVal, sqlStr, fieldOptionsLookup, fieldSchemas)

        // If resolved value is still an option object, extract based on fieldType
        if (resolvedVal && typeof resolvedVal === 'object' && 'value' in resolvedVal) {
          const ft = srcField?.fieldType ?? 'character'
          resolvedVal = ft === 'numeric' ? resolvedVal.value : (resolvedVal.label ?? resolvedVal.value)
        }

        // New/Load form: if raw value is a numeric FK string but param SQL expects label,
        // look up label from fieldOptions
        if (srcField?.modeOfEntry === 'Select' && srcField?.isReference && typeof resolvedVal === 'number') {
          const opts: any[] = fieldOptionsLookup[key] ?? []
          const match = opts.find((o: any) => Number(o.value) === resolvedVal)
          if (match) {
            const ft = srcField.fieldType ?? 'character'
            resolvedVal = ft === 'numeric' ? match.value : (match.label ?? match.value)
          }
        }

        params[key] = resolvedVal

        // Determine cast type from the source field's fieldType
        if (srcField) {
          paramTypes[key] = srcField.fieldType  // 'character', 'numeric', 'date', 'datetime', 'binary'
        } else if (key.toLowerCase().endsWith('id') && key.toLowerCase() !== 'tsid') {
          paramTypes[key] = 'numeric'
        }
      }

      // Skip fetch if any bind param is null, undefined, empty string, or whitespace.
      // Exception: boolean false is a valid param value (e.g. comp_led_flag=false means
      // "show all company ledgers"). Also, appVar params (in appVars but not in form fields)
      // that are null during initial load (Query-type vars resolve async) should not block —
      // treat them as their SQL default rather than blocking options entirely.
      const appVarKeys = new Set(Object.keys(appVars ?? {}))
      // Skip fetch if snapshot contains any _id suffix — means a param is still FK numeric
      // stableSnapshot uses _id suffix for unresolved option object params
      // Also check params directly for unresolved Select+isReference character fields
      const hasUnresolved = /_id(&|$)/.test(stableSnapshot) ||
        paramNames.some(k => {
          const v = params[k]
          if (v === null || v === undefined) return false
          const srcF = fieldSchemas?.find(f => f.name === k)
          if (!srcF || srcF.modeOfEntry !== 'Select' || !srcF.isReference) return false
          // Numeric value for any Select+isReference field means not yet resolved to label/id
          const isNumericVal = typeof v === 'number' ||
            (typeof v === 'string' && /^\d{8,}$/.test(v))
          if (!isNumericVal) return false
          // For character fields — must have label (text) not numeric FK
          if (srcF.fieldType === 'character') return true
          // For numeric FK fields — numeric is correct, only skip if options not loaded yet
          // and field needs label resolution (isReference + character param type in SQL)
          return false
        })
      // (clear the spinner — the effect re-runs when the param resolves)
      if (hasUnresolved) { setLoading(false); return () => { _cancelled = true } }

      const isMissing = (k: string, v: any) => {
        if (typeof v === 'boolean') return false      // false is valid
        if (v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim())) {
          // Allow null appVars through — the SQL handles null params gracefully
          if (appVarKeys.has(k)) return false
          // Optional param (:param*) — null is allowed, don't block fetch
          if (optionalParamNames.has(k)) return false
          return true
        }
        return false
      }
      // Also treat a resolved numeric FK id as "missing" for isReference params —
      // it means the param field's options haven't loaded yet so we can't resolve
      // the FK to a label text. Sending a numeric id to a character varying column
      // causes "operator does not exist: character varying = numeric" DB error.
      // Exception: params ending with 'id' are FK integer comparisons — keep numeric.
      const isUnresolvedNumericRef = (k: string, v: any) => {
        if (k.toLowerCase().endsWith('id')) return false
        const isNum = typeof v === 'number' ||
          (typeof v === 'string' && /^\d{6,}$/.test(String(v).trim()))
        if (!isNum) return false
        const srcField = fieldSchemas?.find(f => f.name === k)
        return !!(srcField?.isReference)
      }
      // For numeric params that are null/undefined, default to 0 rather than blocking.
      // e.g. :recid used in "WHERE :recid > 0 OR ..." — on a new form recid is null
      // but the SQL handles 0 correctly (0 > 0 = false, falls to other OR conditions).
      // This avoids options never loading for default-added rows on new forms.
      const resolvedParams = { ...params }
      for (const k of paramNames) {
        const pv = resolvedParams[k]
        if ((pv === null || pv === undefined) && !appVarKeys.has(k)) {
          const srcField = fieldSchemas?.find(f => f.name === k)
          const isNumericParam = srcField
            ? srcField.fieldType === 'numeric'
            : (k.toLowerCase() === 'recid' ||
               k.toLowerCase().endsWith('id') ||
               k.toLowerCase().endsWith('qty') ||
               k.toLowerCase().endsWith('amt'))
          if (isNumericParam) resolvedParams[k] = 0
        }
      }

      const hasMissingParam = paramNames.some(k => {
        const pv = resolvedParams[k]
        if (isMissing(k, pv)) return true
        if (isUnresolvedNumericRef(k, pv)) return true
        if (pv && typeof pv === 'object' && !Array.isArray(pv)) return true
        return false
      })
      if (hasMissingParam) {
        setOptions([])
        setLoading(false)
        return
      }

      const isUnresolvedRef = (paramName: string) => {
        // Params ending with 'id' (e.g. :branchid, :companyid) are FK integer comparisons.
        // They are already the correct value — never treat as unresolved.
        if (paramName.toLowerCase().endsWith('id')) return false

        const paramVal = mergedValues[paramName]
        // Already resolved to option object → not unresolved
        if (paramVal && typeof paramVal === 'object' && !Array.isArray(paramVal) && 'value' in paramVal) return false
        // Raw numeric id — only treat as unresolved if it looks like a CSS Platform FK
        // (bigint >= 10 digits like 10000000025665). Small numbers like mrprate=599 are
        // real values, not FK references that need resolving.
        const srcField = fieldSchemas?.find(f => f.name === paramName)
        const isNumericId = srcField?.isReference && (
          typeof paramVal === 'number' ||
          (typeof paramVal === 'string' && /^\d+$/.test(paramVal) && paramVal.length >= 8)
        )
        if (isNumericId) {
          // Check if resolveWithRelated + resolveParam already produced a valid non-numeric
          // resolved value for this param (e.g. company "10000000000030" → "CHAMPION SOFT SOLUTIONS"
          // via fieldOptionsLookup). If so, the param IS resolved — don't block the fetch.
          const resolvedVal = params[paramName]
          const resolvedIsNumericId =
            typeof resolvedVal === 'number' ||
            (typeof resolvedVal === 'string' && /^\d+$/.test(String(resolvedVal)) && String(resolvedVal).length >= 8)
          if (!resolvedIsNumericId && resolvedVal !== null && resolvedVal !== undefined && resolvedVal !== '') return false
          // If the field's options are in fieldOptionsLookup, the ID can be resolved — not unresolved.
          const opts: any[] = fieldOptionsLookup[paramName] ?? []
          if (opts.length > 0) {
            const str = String(paramVal).trim()
            if (opts.some((o: any) =>
              String(o.value ?? '').trim() === str ||
              Object.values(o).some((v: any) => String(v ?? '').trim() === str)
            )) return false
          }
          return true
        }
        // A related field (e.g. company1 for :company) has already resolved to an option object.
        const hasRelatedResolved = Object.entries(mergedValues).some(([fk, fv]) =>
          fk !== paramName &&
          fk.toLowerCase().startsWith(paramName.toLowerCase()) &&
          fv && typeof fv === 'object' && !Array.isArray(fv) && 'value' in fv
        )
        if (hasRelatedResolved) return false
        // Null/undefined: param value missing — check if source field options have loaded
        if (paramVal === null || paramVal === undefined || paramVal === '') {
          const srcField = fieldSchemas?.find(f => f.name === paramName)
          if (!srcField?.isReference) return false
          const srcOptions = fieldOptionsLookup[paramName] ?? []
          return srcOptions.length === 0
        }
        // Non-null, non-numeric string ('Champion Soft Solutions' from appVars):
        // already a valid SQL text value — options don't need to load to use it.
        return false
      }
      const hasUnresolvedRef = paramNames.some(k => {
        if (optionalParamNames.has(k)) return false  // optional param — never blocks
        const r = isUnresolvedRef(k)
        return r
      })
      // hasUnresolvedRef means a param is a raw FK id whose options haven't loaded yet.
      // EXCEPTION: when the user explicitly opened the dropdown (forceReload > 0 via
      // onReload), we must fetch anyway using whatever param values we have — the SQL
      // already handles label lookup (e.g. company name in WHERE clause via joined table).
      // Also skip the unresolved block for row-param fields where GridSelectLoad already
      // resolved params to labels (company=10000000003 still works because the SQL
      // joins company table by id, not by name).
      const isForceReload = loadedForSnapshotRef.current === '__FORCE_RELOAD__'
      if (hasUnresolvedRef && !isForceReload && !hasRowParams) {
        setOptions([])
        setLoading(false)
        return
      }



      // Final check: read fieldOptions synchronously right before sending the request.
      // resolveHiddenAutoSelectFields may have completed between effect-schedule and here.
      // For param-dependent fields (e.g. branch depends on company): only adopt preloaded
      // options when they were stored for the SAME snapshot (same params). Stale options
      // from a different company would silently show wrong branches.
      const latestPreloaded = ctx?.fieldOptions?.[field.name]
      const preloadedSnapshot = ctx?.fieldOptionSnapshots?.[field.name]
      // Check if preloaded matches current field value (for _initialValueFields)
      const preloadMatchesCurrent = (() => {
        if (!latestPreloaded?.length) return false
        const curVal = ctx?.values?.[field.name]
        if (!curVal) return false
        const curStr = String(
          (curVal && typeof curVal === 'object' && 'value' in curVal)
            ? (curVal as any).value
            : curVal
        ).toLowerCase().trim()
        return latestPreloaded.some((o: any) =>
          String(o.value ?? '').toLowerCase().trim() === curStr ||
          String(o.label ?? '').toLowerCase().trim() === curStr
        )
      })()
      const preloadIsValid = !!latestPreloaded?.length && (
        paramNames.length === 0 ||             // no params → always valid
        preloadedSnapshot === stableSnapshot || // same params → valid
        preloadMatchesCurrent                  // server-resolved option matches current value
      )
      if (preloadIsValid) {
        adoptedPreloadRef.current = true
        loadedForSnapshotRef.current = stableSnapshot
        setOptions(latestPreloaded!)
        setLoading(false)
        return
      }

      // Reset adoptedPreloadRef so the fetch result is not discarded.
      // It may be true from a previous load (preloaded or fetched) — if we're
      // fetching fresh now (params changed), the new result must be applied.
      adoptedPreloadRef.current = false
      liveParamsRef.current = { params, paramTypes }
      const liveExtra = isLive ? { search: '', searchCols: searchColsFor, limit: 50 } : undefined

      // Use ctx.fetchFieldOptions during openForm — applies FormService-level dedup
      // that survives component remounts (unlike per-instance refs).
      // Falls back to direct queryData for live search or when ctx unavailable.
      // For row-param fields: always use direct queryData (no FormService-level cache)
      // because each row may have different param values (e.g. :alie differs per row).
      // Using ctx.fetchFieldOptions would return a cached result from another row's fetch.
      const _useCtxFetch = ctx && !isLive && !hasRowParams
      // Skip during openForm to avoid duplicate calls before server FK resolution completes.
      // Do NOT mark the snapshot as "fetching" here: nothing is fetched, and the guard
      // above would then skip the real fetch after openForm (same params) — the field
      // stayed on "Loading…" forever on a loaded record (aprde Req No, Previous Process).
      if (ctx?._isOpenForm && _useCtxFetch) {
        setLoading(false)
        return () => { _cancelled = true }
      }
      fetchStateRef.current = { fetching: true, snapshot: stableSnapshot }
      // _cancelled declared at effect scope above
      // forceReload (dropdown opened) — clear in-flight so fresh fetch fires
      if (forceReload > 0 && (ctx as any)?._loadDsInFlight?.has(field.name)) {
        ;(ctx as any)._loadDsInFlight.delete(field.name)
        ;(ctx as any)._inflightPromises?.delete(field.name)
        loadedForSnapshotRef.current = '__FORCE_RELOAD__'
      }
      const doFetch = _useCtxFetch
        ? ctx.fetchFieldOptions(field.name, sqlStr, resolvedParams, paramTypes)
            .then((rows: any[]) => ({ data: { rows } }))
        : queryData(appName, sqlStr, resolvedParams, paramTypes, { ...(liveExtra ?? {}), ...sqlRef, fieldname: field.name })

      doFetch
        .then(res => {
          if (_cancelled) return  // component unmounted before fetch resolved
          // Discard fetch result if pre-loaded options arrived while the request was in-flight
          // EXCEPTION: row-param fields (hasRowParams) must never be discarded —
          // the preloaded options may be from a different row with different params
          if (adoptedPreloadRef.current && !hasRowParams) return
          fetchStateRef.current = { fetching: false, snapshot: '' }
          loadedForSnapshotRef.current = stableSnapshot
          const rows: any[] = (res as any).data?.rows ?? []
          if (!rows.length) { setOptions([]); return }

          const newOptions = mapRows(rows)
          setOptions(newOptions)
          // Store options in FormService and notify() so blocked/remounted components re-render
          // Only store globally for non-row-param fields (row params differ per row)
          if (ctx && !hasRowParams && !isLive) {
            ctx.storeFieldOptions(field.name, newOptions, stableSnapshot)
          }
          // Auto-resolve FK value to option object on existing record load
          // e.g. pono=10000000001059 → { value:..., label:'CSS/YPO/26-27/0001' }
          if (!ctx?.isNew && newOptions.length > 0) {
            const curVal = (ctx as any)?.values?.[field.name]
            const isRawFK = curVal !== null && curVal !== undefined && curVal !== '' &&
              (typeof curVal === 'number' || (typeof curVal === 'string' && /^\d{8,}$/.test(String(curVal))))
            if (isRawFK) {
              const match = newOptions.find((o: any) => String(o.value) === String(curVal))
              if (match) ctx?.setFieldValue(field.name, match)
            }
          }
        })
        .catch(() => {
          if (_cancelled) return
          fetchStateRef.current = { fetching: false, snapshot: '' }
          setOptions([])
        })
        .finally(() => { if (!_cancelled) setLoading(false) })
    }
    return () => {
      _cancelled = true  // cancel pending fetch on unmount/re-run
      // This fetch's result will now be discarded — release the "fetching" mark so the
      // re-run (same params) fetches again instead of skipping and spinning forever.
      if (fetchStateRef.current.fetching && fetchStateRef.current.snapshot === stableSnapshot) {
        fetchStateRef.current = { fetching: false, snapshot: '' }
      }
    }
  // stableSnapshot only changes when param values actually change (not on every render)
  // pendingKey re-triggers when openForm populates pendingSelectValues for live-search fields
  // openRecordCount re-triggers when a new record is opened (e.g. ListView row click) so
  // stale cache refs (reset in the openRecordCount effect above) cause a fresh fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sqlStr, appName, field.selectMode, stableSnapshot, forceReload, pendingKey, openRecordCount, isOpeningRecord])

  // reload() — clears cache refs and triggers a fresh SQL fetch
  const reload = useCallback(() => {
    loadedForSnapshotRef.current = '__FORCE_RELOAD__'
    fetchStateRef.current = { fetching: false, snapshot: '' }
    adoptedPreloadRef.current = false  // ← allow fetch result to be used (was true from initial load)
    // Clear all caches for this field so a fresh network request fires
    if (ctx?.fieldOptions && field.name in ctx.fieldOptions) {
      delete ctx.fieldOptions[field.name]
    }
    if (ctx?.fieldOptionSnapshots && field.name in ctx.fieldOptionSnapshots) {
      delete ctx.fieldOptionSnapshots[field.name]
    }
    // Remove from in-flight dedup sets so fetchFieldOptions fires a fresh request
    ctx?._loadDsInFlight?.delete(field.name)
    ctx?._inflightPromises?.delete(field.name)
    setForceReload(n => n + 1)
  }, [ctx, field.name])

  // Load → New: a list that only holds the loaded record's value (see markValueOnly) is not
  // a real option list. On New, fetch the real one — otherwise the dropdown that opens on New
  // showed just the old value (Order Type: only "EXPORT ORDER") and single-option fields
  // (Season) never got their list back to auto-select from.
  const valueOnlyNowRef = useRef(false)
  valueOnlyNowRef.current = isValueOnly(options)
  const newFormSeenRef = useRef(newFormCountOpt)
  useEffect(() => {
    if (newFormSeenRef.current === newFormCountOpt) return
    newFormSeenRef.current = newFormCountOpt
    if (!valueOnlyNowRef.current || isLive) return
    // after the New reset (and resolveHiddenAutoSelectFields) has run
    const t = setTimeout(() => reload(), 350)
    return () => clearTimeout(t)
  }, [newFormCountOpt])  // eslint-disable-line react-hooks/exhaustive-deps

  // liveSearch(term) — server-side search for live-search fields (debounced by caller).
  const liveSearch = useCallback(async (term: string) => {
    if (!isLive) return
    setOptions([])         // clear stale results before fetch
    setLiveLoadedTerm('')  // mark options as invalid until fetch completes
    // Clear ctx.fieldOptions so scriptOptions doesn't serve stale cached results
    if (ctx?.fieldOptions && field.name in ctx.fieldOptions) {
      const next = { ...ctx.fieldOptions }
      delete next[field.name]
      ctx.fieldOptions = next
    }
    setLoading(true)
    try {
      const { params, paramTypes } = liveParamsRef.current
      const res = await queryData(appName, sqlStr, params, paramTypes, { search: term, searchCols: searchColsFor, limit: 50, ...sqlRef })
      setOptions(mapRows(res.data?.rows ?? []))
      setLiveLoadedTerm(term)  // mark options as valid for this term
    } catch { /* keep empty on error */ }
    finally { setLoading(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, appName, sqlStr, mapRows])

  // crossGrid: the options depend on another grid's rows → never share them via ctx.fieldOptions
  return { options, loading, reload, liveSearch, isLive, liveLoadedTerm, crossGrid: crossGridParamNames.length > 0 }
}

// ── Value-only option lists ───────────────────────────────────────────────────
// When a record is opened, a SQL select whose value is already resolved shows a list
// holding ONLY that value (the full list loads when the dropdown opens). Such a list is
// marked so it is never mistaken for the real options (auto-select, New).
const VALUE_ONLY = Symbol('cssValueOnlyOptions')
function markValueOnly<T extends object>(arr: T[]): T[] { (arr as any)[VALUE_ONLY] = true; return arr }
function isValueOnly(arr: unknown): boolean { return !!(arr && (arr as any)[VALUE_ONLY]) }

// ── useAutoSelect — auto-pick the first option when field.autoSelect=true ─────
// Fires onChange once when options resolve and no value is set yet.
/** true when the field's SQL uses a :param that is a (non-grid) form field whose value is empty */
function headerParamEmpty(field: IField, ctx: any): boolean {
  const sql = String((field as any)?.sql?.sql ?? '')
  if (!sql || !ctx) return false
  // :param* = optional — an empty header value is allowed, it does not block the auto-pick
  const names = [...new Set((sql.match(/(?<!:):([A-Za-z_]\w*)(?!\w|\*)/g) ?? []).map(x => x.slice(1).toLowerCase()))]
  if (!names.length) return false
  const headerFields = new Set<string>(((ctx.schema?.documents ?? []) as any[])
    .filter(d => !d.asGrid && !d.asPopGrid).flatMap(d => (d.fields ?? []).map((f: any) => String(f.name).toLowerCase())))
  const vals: Record<string, any> = ctx.values ?? {}
  return names.some(n => {
    if (!headerFields.has(n)) return false                     // row field / app variable: not checked here
    const k = Object.keys(vals).find(x => x.toLowerCase() === n)
    const v = k === undefined ? undefined : vals[k]
    return v === null || v === undefined || v === '' || (typeof v === 'object' && !Array.isArray(v) && 'value' in v && (v.value === null || v.value === ''))
  })
}

export function useAutoSelect(
  field: IField,
  options: OptionType[],
  value: any,
  onChange: (name: string, value: any) => void,
  rowKey?: string | number,   // grid row key — forces re-run when a new row is added
) {
  // Keep a ref to the latest value so the effect closure always sees the current
  // value, not a stale snapshot from when the effect was last scheduled.
  // Without this, if the user manually selects a value and options.length changes
  // (e.g. after notify() re-render), the stale closure still sees value=null
  // and fires onChange a second time — double-firing OnFieldValueChange.
  const valueRef = useRef(value)
  valueRef.current = value

  // newFormCount increments each time newForm() is called — this forces the
  // effect to re-run even when options.length hasn't changed (options were
  // already cached from the previous record), which is the case when the user
  // clicks New and the same single-option SQL field needs to re-auto-select.
  const ctx = useContext(FormServiceContext)
  const newFormCount = ctx?.newFormCount ?? 0
  // Re-run when the first option's value changes, not only when the count
  // changes — covers options arriving/replacing with the same length.
  const firstVal = options.length ? String((options[0] as any)?.value ?? '') : ''
  // Values of the header fields this list's SQL depends on. The pick below is skipped while
  // one of them is still empty (headerParamEmpty); without re-running when it fills in, a
  // list that arrived a moment BEFORE its parameter was set was never auto-picked — e.g.
  // Accessories Opening Stock: Styleno (← :iono1, set by expression to GENERAL) stayed
  // "— Select —" with exactly one option. Depending on load timing, so it came and went.
  const headerParamSig = (() => {
    const sql = String((field as any)?.sql?.sql ?? '')
    if (!sql || !ctx) return ''
    const names = [...new Set((sql.match(/(?<!:):([A-Za-z_]\w*)/g) ?? []).map(x => x.slice(1).toLowerCase()))]
    const vals: Record<string, any> = (ctx as any).values ?? {}
    return names.map(n => {
      const k = Object.keys(vals).find(x => x.toLowerCase() === n)
      const v = k === undefined ? undefined : vals[k]
      return v && typeof v === 'object' && !Array.isArray(v) ? String(v.value ?? '') : String(v ?? '')
    }).join('|')
  })()

  useEffect(() => {
    if (!field.autoSelect) return
    // Load → New: a loaded record shrinks each SQL select's list to just its own value.
    // That one-option list is not "exactly one choice" — auto-picking from it carried the
    // PREVIOUS record's value into the new one (Order Entry: Merch Manager, Port of
    // Loading, Pay Term, Style No …). Only a real fetched list is auto-picked from.
    if (isValueOnly(options)) return
    // Suppress autoSelect during openForm — value resolution is handled by
    // GridSelectLoad (matches existing DB value). autoSelect only fires for:
    //   1. New records (newFormCount increments)
    //   2. After load, when user changes a param field (stableSnapshot changes)
    //   3. Adding new grid rows (rowKey changes)
    // NOT during initial record load (_isOpenForm = true)
    if (ctx?._isOpenForm) return
    // Only auto-select when exactly 1 option — if more options exist, user must choose
    if (options.length !== 1) return
    // The list depends on a header field that is empty (styleno ← :iono after New) → that one
    // option is from another record, not a real choice: don't pick it
    if (headerParamEmpty(field, ctx)) return
    // Auto-select when field has no value yet (null/undefined/'')
    // or has a raw unresolved primitive (not a full option object)
    const current = valueRef.current
    // Already a resolved option object → do not override
    if (current && typeof current === 'object' && 'value' in current) return
    const primitive = (current === null || current === undefined) ? '' : String(current)
    if (primitive !== '' && options.some(o => String((o as any).value) === primitive)) return
    onChange(field.name, options[0])
  // valueOnly: re-run when the record's value-only list is replaced by the real list —
  // both can be one identical option (Season "SS26"), so length/firstVal do not change
  }, [options.length, firstVal, field.autoSelect, field.name, newFormCount, rowKey, isValueOnly(options), headerParamSig])
}

// ── useFieldEvents ───────────────────────────────────────────────────────────
// Returns event firing handlers for field-level events.
// Components call these alongside their own focus/blur/change styling handlers.
export function useFieldEvents(field: IField, rowIdx?: number) {
  const ctx = useContext(FormServiceContext)
  return {
    fireOnFocus:           () => { ctx?.fireFieldEvent(field.name, 'enter', rowIdx) },
    fireOnExit:            () => { ctx?.fireFieldEvent(field.name, 'exit', rowIdx) },
    fireOnValueChange:     (oldValue?: any) => { ctx?.fireFieldEvent(field.name, 'valueChange', rowIdx, oldValue) },
    fireOnUserValueChange: (oldValue?: any) => { ctx?.fireFieldEvent(field.name, 'userValueChange', rowIdx, oldValue) },
    fireOnClick:           () => { ctx?.fireFieldEvent(field.name, 'click', rowIdx) },
    fireOnAction:          () => { ctx?.fireFieldEvent(field.name, 'action', rowIdx) },
    fireOnInit:            () => { ctx?.fireFieldEvent(field.name, 'init', rowIdx) },
    fireScanSuccess:       (code: string) => {
      if (ctx) { (ctx as any).appVars._qrStatus = true; (ctx as any).appVars._qrCode = code }
      ctx?.fireFieldEvent(field.name, 'scanSuccess', rowIdx)
    },
    fireScanFail:          (_reason?: string) => {
      if (ctx) { (ctx as any).appVars._qrStatus = false; (ctx as any).appVars._qrCode = '' }
      ctx?.fireFieldEvent(field.name, 'scanFail', rowIdx)
    },
  }
}

// ── Common FieldProps ─────────────────────────────────────────────────────────
export interface FieldProps {
  field:     IField
  value:     any
  onChange:  (name: string, value: any) => void
  disabled?: boolean
  readOnly?: boolean
  onFocusEvent?: () => void   // fires field.events.onFocus
  onBlurEvent?:  () => void   // fires field.events.onExit
  appName?:  string
  formValues?: Record<string, any>
  rowData?:    Record<string, any>   // current grid row (for sub-grid key linking)
  parentDoc?:  IDocument             // parent grid document
  rowIdx?:     number                // index of rowData in parentDoc's grid rows
  borderless?: boolean               // true inside grid cells — no border
  controlStyles?: React.CSSProperties // from field.styles.control
  validationError?: string           // schema validation expression error from SmartField
  /**
   * The grid row that owns this field is read-only (Row Validation / a row
   * override). A sub-button field deliberately keeps `disabled` and `readOnly`
   * false so the button stays clickable, so that pair cannot carry this — and
   * without it the sub grid opened from a locked row came up fully editable.
   * The sub grid still opens; it opens for viewing.
   */
  subReadonly?: boolean
}

// ── ReadPretty display — shows value without an input ────────────────────────
function ReadPretty({ field, value, options,controlStyle }: {
  field: IField; value: any; options?: OptionType[], controlStyle?:React.CSSProperties
}) {
  let display = value ?? '—'

  if (options?.length) {
    const opt = options.find(o => String(o.value) === String(value))
    if (opt) display = opt.label
  }

  if (field.fieldType === 'numeric' && value != null && value !== '' && value !== '—') {
    const n = Number(value)
    if (!isNaN(n)) {
      const dec = field.fieldDecimal ?? 0
      if ((field as any).applyComma !== false) {
        // applyComma defaults to true — format with thousand-separator commas e.g. 1,23,456.89
        display = n.toLocaleString('en-IN', {
          minimumFractionDigits: dec,
          maximumFractionDigits: dec,
          useGrouping: true,
        })
      } else {
        // applyComma explicitly false — plain fixed-decimal, no thousand separator
        display = n.toFixed(dec)
      }
    }
  }

  if (field.fieldType === 'binary') {
    const isTrue = value === true || value === 1 || value === 'Y' || value === 'T'
    // Use designer-defined captions if available (trueCaption/falseCaption from schema),
    // otherwise fall back to Unicode tick/cross symbols.
    const tc = (field as any).trueCaption
    const fc = (field as any).falseCaption
    display = isTrue
      ? (tc && tc !== '' ? String(tc) : '✓')
      : (fc && fc !== '' ? String(fc) : '✗')
  }

  if ((field.fieldType === 'date' || field.fieldType === 'datetime') && value) {
    try {
      const d = new Date(value)
      if (field.dateMode === 'time') {
        display = timeText(value, timeHasSeconds(field))
      } else if (!isNaN(d.getTime())) {
        {
          // Format as DD-MM-YYYY (consistent with DateInput browser rendering)
          const dd = String(d.getDate()).padStart(2, '0')
          const mm = String(d.getMonth() + 1).padStart(2, '0')
          const yyyy = d.getFullYear()
          const hh = String(d.getHours()).padStart(2, '0')
          const mi = String(d.getMinutes()).padStart(2, '0')
          display = field.dateMode === 'datetime'
            ? `${dd}-${mm}-${yyyy} ${hh}:${mi}`
            : `${dd}-${mm}-${yyyy}`
        }
      }
    } catch {}
  }

  const isRO =   field.readonly
  const sty  = { ...base(), ...(isRO ? readonlySty : {}), ...(controlStyle ?? {}) }

  const displayStr = typeof display === 'object' ? (display as any).label : String(display)
  return (
    <span
    title={displayStr && displayStr !== '—' ? displayStr : undefined}
    style={{
      display: 'block', padding: '7px 10px',
      fontSize: 13, color: '#1a2a3a',
      fontFamily: 'Outfit, sans-serif',
      borderBottom: '1px solid #e5e7eb',
      minHeight: 32,
      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      textAlign: field.fieldType === 'numeric' ? 'right' : 'left',
     ...sty
    }}
    >
      {displayStr}
    </span>
  )
}

// ── TextInput ─────────────────────────────────────────────────────────────────
// Text-case transform for Input + Text fields (designer "Text Case" prop).
function applyTextCase(s: string, mode?: string): string {
 if (!s || !mode) return s
  switch (mode) {
    case 'upper': return s.toUpperCase()
    case 'lower': return s.toLowerCase()
    case 'title': return s.toLowerCase().replace(/(^|\s)(\S)/g, (_m, p, c) => p + c.toUpperCase())
    default:      return s
  }
}

export function TextInput({ field, value, onChange, disabled, readOnly, borderless, controlStyles, onFocusEvent, onBlurEvent, validationError }: FieldProps) {
  const primary = getPrimary()
  const { error: localError, onInput, onBlur } = useFieldValidation(field, value)
  const error = validationError || localError
  const v = value ?? ''
  const isRO = readOnly || disabled // field.readonly handled via disabled by SmartField
  const sty  = { ...base(), ...(error ? errorSty : {}), ...(borderless ? borderlessSty : {}), ...(isRO ? readonlySty : {}), ...(controlStyles ?? {}) }
  const customBorderRight = controlStyles?.borderRight ? String(controlStyles.borderRight) : undefined
if (field.multiLine) {
    return (
      <>
        <textarea
          value={v} disabled={disabled} readOnly={isRO}
          placeholder=""
          rows={3}
          data-custom-border-right={customBorderRight}
          style={{ ...sty, resize: 'vertical', lineHeight: 1.5 }}
          onChange={e => { const tv = applyTextCase(e.target.value, field.textCase); onInput(tv); onChange(field.name, tv) }}
          onBlur={e => { blurEl(e.currentTarget, !!error); onBlur(e.target.value); onBlurEvent?.() }}
          onFocus={e => { focusEl(e.currentTarget, primary, !!error); onFocusEvent?.() }}
        />
        {error && !borderless && <ErrorMsg msg={error} />}
      </>
    )
  }

  return (
    <>
      <input
        type={field.isPassword ? 'password' : 'text'}
        value={v} disabled={disabled} readOnly={isRO}
        placeholder=""
        data-custom-border-right={customBorderRight}
        style={sty}
        title={isRO && v ? String(v) : undefined}
        onChange={e => { const tv = field.isPassword ? e.target.value : applyTextCase(e.target.value, field.textCase); onInput(tv); onChange(field.name, tv) }}
        onBlur={e => { blurEl(e.currentTarget, !!error); onBlur(e.target.value); onBlurEvent?.() }}
        onFocus={e => { focusEl(e.currentTarget, primary, !!error); onFocusEvent?.() }}
      />
      {error && !borderless && <ErrorMsg msg={error} />}
    </>
  )
}

// ── NumberInput ───────────────────────────────────────────────────────────────
export function NumberInput({ field, value, onChange, disabled, readOnly, borderless, controlStyles, onFocusEvent, onBlurEvent, validationError }: FieldProps) {
  const primary = getPrimary()
  const dec = field.fieldDecimal ?? 0
  const round = (n: number) => parseFloat(n.toFixed(dec))

  const [local, setLocal] = useState(value ?? '')
  const { error: localError, onInput, onBlur } = useFieldValidation(field, value)
  const error = validationError || localError

  useEffect(() => setLocal(value ?? ''), [value])

  const isRO = readOnly || disabled // field.readonly handled via disabled by SmartField
  const baseSty = { ...base(), ...(error ? errorSty : {}), textAlign: 'right' as const, ...(borderless ? borderlessSty : {}), ...(isRO ? readonlySty : {}), ...(controlStyles ?? {}) }
  const sty = isRO ? baseSty : { ...baseSty, appearance: 'textfield' as any, MozAppearance: 'textfield' as any }

  // Readonly: show formatted value, not raw input
  if (isRO) {
    const n = Number(value)
    const display = value == null || value === '' ? '—'
      : isNaN(n) ? String(value)
      : n.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })
    return (
      <span style={{ ...sty, display: 'block', cursor: 'default', userSelect: 'text', ...(controlStyles?.borderRight ? { borderRight: controlStyles.borderRight } : {}) }}>
        {display}
      </span>
    )
  }

  return (
    <>
      <style>{`
      input[type=number]::-webkit-inner-spin-button,
      input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
      input[type=number] { -moz-appearance: textfield; }
    `}</style>
      <input
        type="number" value={local} disabled={disabled}
        title={isRO && local !== '' ? String(local) : undefined}
        placeholder=""
        step={dec > 0 ? Math.pow(10, -dec) : 1}
        style={sty}
        onChange={e => {
          setLocal(e.target.value)
          onInput(e.target.value)
          onChange(field.name, e.target.value === '' ? null : Number(e.target.value))
        }}
        onBlur={e => {
          blurEl(e.currentTarget, !!error)
          const n = Number(e.target.value)
          if (!isNaN(n) && e.target.value !== '') {
            const rounded = round(n)
            setLocal(rounded)
            // only a real change goes to the form: a plain tab-through must not mark the field
            // user-modified (that froze isCalculated:false fields such as rate)
            if (rounded !== (value === '' || value == null ? null : Number(value))) onChange(field.name, rounded)
          }
          onBlur(e.target.value)
          onBlurEvent?.()
        }}
        onFocus={e => { e.target.select(); focusEl(e.currentTarget, primary, !!error); onFocusEvent?.() }}
      />
      {error && !borderless && <ErrorMsg msg={error} />}
    </>
  )
}

// ── DateInput ─────────────────────────────────────────────────────────────────
export function DateInput({ field, value, onChange, disabled, readOnly, borderless, controlStyles, onFocusEvent, onBlurEvent, validationError }: FieldProps) {
  const primary = getPrimary()
  const { error: localError, onInput, onBlur } = useFieldValidation(field, value)
  const error = validationError || localError
  const type = field.dateMode === 'time' ? 'time'
    : field.dateMode === 'datetime' ? 'datetime-local' : 'date'

  let displayVal = ''
  if (value) {
    try {
      if (type === 'time') {
        // "14:30", "14:30:00", or an ISO timestamp → HH:MM / HH:MM:SS (Field → Time Format)
        displayVal = timeText(value, timeHasSeconds(field))
      } else {
        const s = String(value)
        const pad = (n: number) => String(n).padStart(2, '0')
        // A pure "YYYY-MM-DD" has no timezone, so use it verbatim. Anything with a
        // time/Z component is an instant (often a UTC timestamp from the server,
        // e.g. 2026-04-30T18:30:00Z = IST midnight May 1): show its LOCAL date,
        // matching the ListView. Never use toISOString() (that gives the UTC day).
        if (type === 'date') {
          if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
            displayVal = s
          } else {
            const d = new Date(s)
            if (!isNaN(d.getTime())) {
              displayVal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
            }
          }
        } else {
          const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
          if (m && !/z/i.test(s)) {
            // Local wall-clock string with no UTC marker — use as-is.
            displayVal = `${m[1]}T${m[2]}`
          } else {
            const d = new Date(s)
            if (!isNaN(d.getTime())) {
              displayVal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
            }
          }
        }
      }
    } catch {}
  }

  const isRO = readOnly || disabled // field.readonly handled via disabled by SmartField
  const dateSty: React.CSSProperties = (type === 'date' || type === 'datetime-local')
    ? { padding: '0 6px', height: 'var(--css-field-height, 32px)', boxSizing: 'border-box' as const } : {}
  const sty  = { ...base(), ...(isRO ? readonlySty : {}), ...(error ? errorSty : {}), ...(borderless ? borderlessSty : {}), ...dateSty, ...(controlStyles ?? {}), ...(isRO ? { background: 'var(--pf-ro-bg, #f1f5f9)', opacity: 1, color: 'var(--pf-ro-fg, #334155)', WebkitTextFillColor: 'var(--pf-ro-fg, #334155)' } : {}) }   // same as every read-only field

  return (
    <>
      <input
        type={type} value={displayVal} disabled={disabled} readOnly={isRO}
        // HH:MM:SS → the browser's time picker asks for seconds too
        step={type === 'time' ? (timeHasSeconds(field) ? 1 : 60) : undefined}
        title={isRO && displayVal ? String(displayVal) : undefined}
        style={sty}
        onChange={e => { onInput(e.target.value); onChange(field.name, e.target.value || null) }}
        onBlur={e => { blurEl(e.currentTarget, !!error); onBlur(e.target.value); onBlurEvent?.() }}
        onFocus={e => { focusEl(e.currentTarget, primary, !!error); onFocusEvent?.() }}
      />
      {error && !borderless && <ErrorMsg msg={error} />}
    </>
  )
}

// ── SwitchInput ───────────────────────────────────────────────────────────────
export function SwitchInput({ field, value, onChange, disabled }: FieldProps) {
  const primary = getPrimary()
  const checked = value === true || value === 1 || value === 'true' || value === 'Y' || value === 'T'
  const [focused, setFocused] = useState(false)
  const toggle = () => { if (!disabled) onChange(field.name, !checked) }
  return (
    <div
      role="switch"
      aria-checked={checked}
      tabIndex={disabled ? -1 : 0}
      onClick={toggle}
      onKeyDown={e => {
        if (disabled) return
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle() }
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      title={field.caption}
      style={{
        width: 40, height: 22, borderRadius: 11,
        cursor: disabled ? 'not-allowed' : 'pointer',
        background: checked ? primary : '#d1d5db',
        position: 'relative', transition: 'background .2s, box-shadow .15s',
        flexShrink: 0, opacity: disabled ? 0.5 : 1,
        outline: 'none',
        boxShadow: focused ? `0 0 0 3px ${primary}40` : 'none',
      }}
    >
      <div style={{
        position: 'absolute', top: 2, left: checked ? 19 : 2,
        width: 18, height: 18, borderRadius: '50%', background: '#fff',
        boxShadow: '0 1px 3px rgba(0,0,0,.25)', transition: 'left .2s',
      }} />
    </div>
  )
}

// ── RadioGroup ────────────────────────────────────────────────────────────────
export function RadioGroupInput({ field, value, onChange, disabled, options = [] }: FieldProps & { options?: OptionType[] }) {
  const primary = getPrimary()
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
      {options.map(opt => (
        <label key={String(opt.value)} style={{
          display: 'flex', alignItems: 'center', gap: 5,
          fontSize: 13, cursor: disabled ? 'not-allowed' : 'pointer',
          color: '#374151', userSelect: 'none',
        }}>
          <input
            type="radio" name={field.name}
            value={String(opt.value)}
            checked={String(value) === String(opt.value)}
            disabled={disabled}
            onChange={() => onChange(field.name, opt.value)}
            style={{ accentColor: primary }}
          />
          {opt.label}
        </label>
      ))}
    </div>
  )
}


// ── evalDCExpr ────────────────────────────────────────────────────────────────
// Evaluates a pop-grid DC expression (popOpenControl / popOkControl / popFooter)
// against a merged scope of:
//   - formValues   : header form field values
//   - rowData      : parent grid row fields (for popOpenControl/popOkControl)
//   - rowAggregates: pop-grid row aggregates (rows, rowCount, total<Field>, for popOkControl/popFooter)
// Option-object values (Select fields) are unwrapped to their primitive .value.
// Returns the raw evaluation result — callers interpret true/string for control
// expressions, or cast to string for display expressions (popFooter).
function rewriteDCExpr(expr: string): string {
  // Rewrites Oracle-style if(cond, trueVal, falseVal) -> JS ternary ((cond) ? (trueVal) : (falseVal))
  // Handles nested parens and quoted strings correctly.
  const result: string[] = []
  let i = 0
  while (i < expr.length) {
    // Detect 'if(' keyword (word boundary before, not inside identifier)
    if (
      expr[i] === 'i' && expr[i+1] === 'f' && expr[i+2] === '(' &&
      (i === 0 || !/[a-zA-Z0-9_$]/.test(expr[i-1]))
    ) {
      i += 3  // skip "if("
      // Parse 3 comma-separated args, respecting nested parens + strings
      const args: string[] = []
      let cur = '', depth = 1, inStr = false, strChar = ''
      while (i < expr.length && !(depth === 0)) {
        const ch = expr[i]
        if (inStr) {
          cur += ch
          if (ch === strChar && expr[i-1] !== '\\') inStr = false
        } else if (ch === '"' || ch === "'") {
          inStr = true; strChar = ch; cur += ch
        } else if (ch === '(') {
          depth++; cur += ch
        } else if (ch === ')') {
          depth--
          if (depth === 0) { args.push(cur.trim()) }
          else cur += ch
        } else if (ch === ',' && depth === 1) {
          args.push(cur.trim()); cur = ''
        } else {
          cur += ch
        }
        i++
      }
      if (args.length === 3) {
        result.push(`((${args[0]}) ? (${args[1]}) : (${args[2]}))`)
      } else {
        // Malformed — emit as-is (will likely throw, surfacing the error)
        result.push(`if(${args.join(',')})`)
      }
    } else {
      result.push(expr[i])
      i++
    }
  }
  return result.join('')
}

function evalDCExpr(
  expr: string,
  formValues: Record<string, any> = {},
  rowData: Record<string, any> = {},
  popRows: any[] = [],
): any {
  if (!expr?.trim()) return true
  try {
    // What an expression reads under a plain field name.
    //
    // A reference field (isReference, a SQL-backed Select) holds {value, label}:
    // value is the foreign key, label is the text on screen. Unwrapping to value
    // alone meant "destcountry == 'GERMANY'" compared a countrymasterid against
    // a country name and was never true, while a static list field like combosub
    // — which has no id behind it — worked. The designer writes what the screen
    // shows, so the label is what the plain name reads, and the id stays
    // available as "_destcountry". This is the same shape grid event scopes use.
    //
    // A binary field stored the Oracle way ('T' / 'F' / 'Y' / 'N') reads as a
    // real boolean, so "appr == false" behaves as written.
    const exprVal = (v: any) => {
      if (v === null || v === undefined) return ''
      if (typeof v === 'object' && !Array.isArray(v) && 'value' in v)
        return (v as any).label ?? (v as any).value ?? ''
      if (v === 'T' || v === 't' || v === 'Y' || v === 'y') return true
      if (v === 'F' || v === 'f' || v === 'N' || v === 'n') return false
      return v
    }
    const put = (src: Record<string, any>) => {
      for (const k of Object.keys(src)) {
        scope[k] = exprVal(src[k])
        const raw = src[k]
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw)
          scope[`_${k}`] = (raw as any).value      // the id, for expressions that want it
      }
    }
    const scope: Record<string, any> = {}
    // formValues (lowest priority), then parent rowData (overrides)
    put(formValues)
    put(rowData)
    // Pop-grid aggregates: rows, rowCount, column totals.
    // Each column exposed as both plain name (e.g. ccvalue) and total<n> (e.g. totalCcvalue).
    // Plain name only added if not already claimed by formValues/rowData.
    scope['rows']     = popRows
    scope['rowCount'] = popRows.length
    // Build column aggregates from popRows.
    // When rows is empty, also scan the DC field schema (if available via popRows._fields)
    // so that column names referenced in popOkControl/popFooter expressions (e.g. "per")
    // still resolve to 0 instead of throwing ReferenceError.
    const popRowKeys: string[] = popRows.length > 0
      ? Object.keys(popRows[0])
      : ((popRows as any)._fields ?? []).map((f: any) => f.name).filter(Boolean)
    for (const key of popRowKeys) {
      const colTotal = Math.round(popRows.reduce((s: number, r: any) => s + (Number(r[key]) || 0), 0) * 1e6) / 1e6
      const capKey = key.charAt(0).toUpperCase() + key.slice(1)
      // Expose as: totalCcvalue, totCcvalue, ccvalue — default 0 when no rows
      scope[`total${capKey}`] = colTotal   // totalCcvalue
      scope[`tot${capKey}`]   = colTotal   // totCcvalue  ← matches expressions like "tot<Field>"
      if (!(key in scope)) scope[key] = colTotal  // ccvalue (plain, if not already a form field)
    }
    // ── delimiter(field, quote?, separator?) ─────────────────────────────────
    // Joins a pop-grid column's display labels into a delimited string.
    // e.g. delimiter('gcombo')         => 'RED','BLUE','WHITE'
    //      delimiter('gcombo', '')     => RED,BLUE,WHITE
    //      delimiter('gcombo', "'", ';') => 'RED';'BLUE';'WHITE'
    // delimiter(field, quote?, sep?) — joins a pop-grid column into a delimited string
    // Usage: delimiter('gcombo')          => 'RED','BLUE','WHITE'
    //        delimiter(gcombo)            => same — unquoted works too (see below)
    // When unquoted: `gcombo` resolves to its scope aggregate value (0 for numeric,
    // or the label string for isReference fields). We match back to the field name
    // by scanning scope keys whose aggregate equals the passed value, or by scanning
    // popRows columns — ensuring both delimiter('gcombo') and delimiter(gcombo) work.
    // round helper for float-safe comparisons in popOkControl expressions
    scope['round'] = (v: number, d = 3) => Math.round(v * Math.pow(10, d)) / Math.pow(10, d)
    scope['delimiter'] = (field: any, quote = "'", sep = ',') => {
      let fieldName: string
      if (typeof field === 'string') {
        // delimiter('gcombo') — explicit string
        fieldName = field
      } else {
        // delimiter(gcombo) — gcombo resolved to its scope aggregate value.
        // For numeric columns: aggregate = sum of values (unique per column) → match by value.
        // For text/isReference columns: aggregate = 0 (NaN→0) — multiple columns can share 0,
        // so value-match is ambiguous. Instead, scan the original expression for a bare
        // identifier that exists in popRows columns and whose scope value === field.
        const popKeys = popRows.length > 0 ? new Set(Object.keys(popRows[0])) : new Set<string>()
        // Try value match first (works reliably for numeric columns with unique sums)
        const valueMatch = Object.entries(scope).find(([k, v]) => v === field && popKeys.has(k) && k !== 'rows' && k !== 'rowCount')
        if (valueMatch && (typeof field !== 'number' || field !== 0)) {
          fieldName = valueMatch[0]
        } else {
          // Fallback: scan the expression text for a bare identifier present in popRows
          // This handles text columns where all aggregates = 0 (ambiguous value match).
          const exprTokens = (expr.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g) ?? [])
          const exprPopKey = exprTokens.find(t => popKeys.has(t) && t !== 'delimiter')
          fieldName = exprPopKey ?? (valueMatch ? valueMatch[0] : String(field))
        }
      }
      return popRows
        .map((r: any) => {
          const v = r[fieldName]
          // Select fields store option objects with .label — use label for display
          const display = (v && typeof v === 'object' && 'label' in v)
            ? String(v.label ?? v.value ?? '')
            : String(v ?? '')
          return `${quote}${display}${quote}`
        })
        .join(sep)
    }

    // Rewrite Oracle if(cond,a,b) -> JS ternary before eval
    const rewritten = rewriteDCExpr(expr)
    const RESERVED = new Set(['if','else','return','true','false','null','undefined','new','delete','typeof','instanceof','in','of','void'])
    const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
    const vals = keys.map(k => scope[k])
    // eslint-disable-next-line no-new-func
    return new Function(...keys, `"use strict"; return (${rewritten})`)(...vals)
  } catch (e) {
    console.warn('[evalDCExpr] error:', expr, e)
    return 'Expression error'
  }
}

// ── SubGridDialog shared helpers (mirrors GridDocumentView) ──────────────────

// colWith = grid column span (1–12 from css-dev Size field)
// Map: 1→60, 2→90, 3→120, 4→160, 6→220, 12→400
const sgColWidthPx = (colWith?: number) => {
  if (!colWith) return 140
  if (colWith > 50) return Math.min(800, Math.max(60, colWith))  // direct px if large value
  return Math.min(400, Math.max(60, colWith * 30 + 30))           // span-based: 1→60, 3→120, 6→210
}

/** Sub-grid popup column resize: the column's right border is the handle (as in the main grid) —
 *  a 7px hit zone centred on the edge; the line thickens on hover / drag. */
function SgResizeHandle({ onStart }: { onStart: (clientX: number, th: HTMLElement | null) => void }) {
  const [active, setActive] = useState(false)
  return (
    <div
      style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 7, marginRight: -3, cursor: 'col-resize', zIndex: 3, display: 'flex', justifyContent: 'center' }}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onMouseDown={e => {
        e.preventDefault(); e.stopPropagation()
        setActive(true)
        onStart(e.clientX, (e.currentTarget as HTMLElement).closest('th'))
        const onUp = () => { setActive(false); window.removeEventListener('mouseup', onUp) }
        window.addEventListener('mouseup', onUp)
      }}
    >
      <div style={{ width: active ? 2 : 1, height: '100%', background: active ? '#fff' : 'rgba(255,255,255,0.45)', transition: 'background-color 0.1s, width 0.1s' }} />
    </div>
  )
}

const makeSgTh = (primary: string): React.CSSProperties => ({
  padding: '6px 8px', textAlign: 'left', fontSize: 11, fontWeight: 700,
  color: '#fff', textTransform: 'uppercase' as const, letterSpacing: '0.04em',
  borderTop: `2px solid rgba(255,255,255,0.3)`,
  borderBottom: `2px solid rgba(255,255,255,0.4)`,
  borderRight: `1px solid rgba(255,255,255,0.2)`,
  background: primary,
  whiteSpace: 'nowrap' as const, userSelect: 'none' as const,
})

const SG_ONCE_EXPR = /\b(randomNo|uuid|now|today)\s*\(/
const SG_EXPR_BUILTINS: Record<string, any> = {
  // All FormService builtins (toNum, iif, …) — popgrid expressions like
  // dc4.sprodqty = toNum(sordqty)… threw "toNum is not defined" → null.
  // Local definitions below keep precedence.
  ...FS_EXPR_BUILTINS,
  randomNo(length = 15): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
  },
  now():   string { return new Date().toISOString() },
  today(): string { return localYmd() },
  year():  number { return new Date().getFullYear() },
  upper(s: string): string { return String(s ?? '').toUpperCase() },
  lower(s: string): string { return String(s ?? '').toLowerCase() },
  concat(...args: any[]): string {
    return args.map((a: any) => {
      if (a === null || a === undefined) return ''
      if (typeof a === 'object' && !Array.isArray(a) && 'label' in a) return String((a as any).label ?? (a as any).value ?? '')
      return String(a)
    }).join('')
  },
  roundTo(value: any, decimals = 2): number {
    const n = Number(value)
    if (isNaN(n)) return 0
    const factor = Math.pow(10, decimals)
    return Math.round((n + Number.EPSILON) * factor) / factor
  },
  padStart(val: any, len: number, pad = '0'): string { return String(val ?? '').padStart(len, pad) },
}

function sgEvalRowExpr(expression: string, row: Record<string, any>, allRows?: any[]): any {
  if (!expression) return null
  try {
    const rowValues: Record<string, any> = {}
    for (const k of Object.keys(row)) {
      const v = row[k]
      if (v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v) && 'label' in v) {
        const lbl = v.label ?? v.value ?? ''
        const id  = v.value
        rowValues[k]            = (lbl === null || lbl === undefined || lbl === '') ? 0 : (isNaN(Number(lbl)) ? lbl : Number(lbl))
        rowValues[`${k}_value`] = (id  === null || id  === undefined || id  === '') ? 0 : (isNaN(Number(id))  ? id  : Number(id))
      } else {
        const flat = v
        rowValues[k] = (flat === null || flat === undefined || flat === '') ? 0
          // a binary (switch) value stays true/false — Number(true) = 1 broke `smp === true`
          // (mpcnt stayed 0, so the Subparts OK check "cons === 100 && mpcnt" always failed)
          : typeof flat === 'boolean' ? flat
          : (typeof flat === 'string' && /^-?0\d/.test(flat.trim())) ? flat   // "00123" is a code, not 123
          : (isNaN(Number(flat)) ? flat : Number(flat))
      }
    }
    // getRowValue(fieldName, rowIndex) — reads another popgrid row's field value
    // Used in popgrid expressions: getRowValue('kdia', $rowIndex - 1)
    const getRowValue = (fieldName: string, idx: number): any => {
      if (!allRows || idx < 0 || idx >= allRows.length) return 0
      const r = allRows[idx]
      if (!r) return 0
      const v = r[fieldName]
      if (v === null || v === undefined || v === '') return 0
      if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        const num = Number(v.value)
        return isNaN(num) ? (v.label ?? v.value ?? 0) : num
      }
      const num = Number(v)
      return isNaN(num) ? v : num
    }
    // getSubRowValue(fieldName, parentRowIndex, childRowIndex)
    // Cross-dc popgrid function: read a field from a specific parent dc row
    // and a specific child (popgrid) row index.
    // parentRowIndex  = dc2 row index (which parent grid row)
    // childRowIndex   = dc3 popgrid row index within that parent
    // Example: getSubRowValue('kdia', 0, $rowIndex - 1)
    //   → reads kdia from parent row 0's popgrid, child row ($rowIndex-1)
    // Note: svc is not in scope here — access via allRows (already filtered for current parent).
    // For same-parent cross-row: use getSubRowValue('kdia', -1, $rowIndex - 1)
    //   where parentRowIndex = -1 means "current parent" (use allRows directly).
    const getSubRowValue = (fieldName: string, parentRowIndex: number, childRowIndex: number): any => {
      // parentRowIndex = -1 → use allRows (current parent's rows, already filtered)
      let targetRows: any[] = allRows ?? []
      if (parentRowIndex >= 0) {
        // Access a different parent's rows from svc via closure — not available here.
        // Use allRows which is already the correct filtered set for the current parent.
        // For cross-parent access, parentRowIndex is ignored (use -1 convention).
        targetRows = allRows ?? []
      }
      if (childRowIndex < 0 || childRowIndex >= targetRows.length) return 0
      const r = targetRows[childRowIndex]
      if (!r) return 0
      const v = r[fieldName]
      if (v === null || v === undefined || v === '') return 0
      if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        const num = Number(v.value)
        return isNaN(num) ? (v.label ?? v.value ?? 0) : num
      }
      const num = Number(v)
      return isNaN(num) ? v : num
    }
    const merged: Record<string, any> = { ...SG_EXPR_BUILTINS, getRowValue, getSubRowValue, ...rowValues }
    const keys = Object.keys(merged)
    const vals = keys.map(k => merged[k])
    // eslint-disable-next-line no-new-func
    return new Function(...keys, `"use strict"; return (${expression})`)(...vals)
  } catch { return null }
}

// Unwrap {value, label} objects → label string for expression scope
function sgUnwrapScope(scope: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(scope)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
      out[k] = (v as any).label ?? (v as any).value ?? ''
      out['_' + k] = (v as any).value ?? ''
      // <field>_value → FK id (e.g. parent dc2 stylecat → stylecat_value for dc3.stylecatid).
      // sgEvalRowExpr only builds <k>_value from option objects, but this function has
      // already flattened parent-row objects to labels, so stylecat_value was undefined.
      const _id = (v as any).value
      out[k + '_value'] = (_id === null || _id === undefined || _id === '') ? 0 : (isNaN(Number(_id)) ? _id : Number(_id))
    } else {
      out[k] = v
    }
  }
  return out
}

// A new sub-grid row (default row or "+ Add Row") gets its expression values (combo = color)
// in one setGridRows without a changed field, so no OnFieldValueChange ran for them — fire it
// for each expression field that came out with a value. rowIdx = the row's index within its
// parent's rows, as the sub grid's own cell edits pass it.
function sgFireNewRowExprEvents(svc: any, doc: any, row: any, rowIdx: number) {
  for (const f of (doc?.fields ?? []) as any[]) {
    if (f.exprMode !== 'expr' || !String(f.expression ?? '').trim()) continue
    const v = row?.[f.name]
    if (v === null || v === undefined || v === '' || v === (f.defaultValue ?? null)) continue
    void svc.fireFieldEvent?.(f.name, 'valueChange', rowIdx)
  }
}

function sgApplyRowExpressions(
  row: Record<string, any>, fields: IField[],
  formValues: Record<string, any> = {},
  isNewRow = false,
  userModifiedKeys: Set<string> = new Set(),
  rowIdx: number = 0,
  allRows?: any[],   // all grid rows — for getRowValue($rowIndex - 1) expressions
  dcName?: string,   // dc name — for building self-proxy (e.g. dc6) with filtered rows
): Record<string, any> {
  const exprFields = fields.filter(f => f.exprMode === 'expr' && f.expression)
  if (!exprFields.length) return row
  let updated = { ...row }

  // Build a self-proxy for sumWhere/sumWhereTill using filtered allRows (not svc.values)
  // so popgrid expressions like dc6.sumWhereTill see only this parent's rows
  // updatedRef: mutable reference to current updated values — selfProxy reads this
  // so sumWhereTill sees the latest ycon/etc even as passes progress
  const updatedRef = { current: {} as Record<string, any> }
  const selfProxy = dcName && allRows ? (() => {
    const unwrapRow = (r: any, overrides?: Record<string,any>) => {
      const out: any = {}
      for (const k of Object.keys(r)) {
        const v = overrides?.[k] !== undefined ? overrides[k] : r[k]
        out[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
          ? (v.label ?? v.value ?? v) : v
      }
      return out
    }
    return {
      sumWhere(matchKey: string, matchValue: any, valueKey: string): number {
        let sum = 0
        for (let ri = 0; ri < allRows.length; ri++) {
          const overrides = ri === rowIdx ? updatedRef.current : undefined
          const flat = unwrapRow(allRows[ri], overrides)
          const cellVal = flat[matchKey]
          const mvStr = String(matchValue ?? '').toLowerCase()
          const matched = String(cellVal ?? '').toLowerCase() === mvStr
          if (matched) {
            const num = Number(flat[valueKey])
            if (!isNaN(num)) sum += num
          }
        }
        return sum
      },
      sumWhereTill(
        valueKey: string,
        where: (row: any, i: number) => boolean,
        till: (row: any, i: number) => boolean,
        maxCount = Infinity,
        maxSum = Infinity,
        reverse = false,
      ): number {
        const rows2 = reverse ? [...allRows].reverse() : allRows
        let sum = 0, count = 0
        for (let i = 0; i < rows2.length; i++) {
          const origIdx = reverse ? allRows.length - 1 - i : i
          const overrides = origIdx === rowIdx ? updatedRef.current : undefined
          const flat = unwrapRow(rows2[i], overrides)
          const tillResult = till(flat, i)
          const whereResult = !tillResult && where(flat, i)
          if (tillResult || sum >= maxSum || count >= maxCount) break
          if (whereResult) {
            const num = Number(flat[valueKey])
            if (!isNaN(num)) { sum += num; count++ }
          }
        }
        return sum
      },
      getRow: (i: number) => allRows ? unwrapRow(allRows[i] ?? {}) : {},
      count: allRows?.length ?? 0,
    }
  })() : undefined
  // Multi-pass so chained exprs resolve: lgrnqty→lbalqty→gqty→qlqty
  for (let pass = 0; pass < 4; pass++) {
    updatedRef.current = { ...updated }  // sync ref so selfProxy sees latest values
    let changed = false
    for (const f of exprFields) {
      const isOnce = SG_ONCE_EXPR.test(f.expression!)
      if (isOnce && !isNewRow) continue
      // isCalculated=false: user-overridable default
      // Exception: sumWhere/sumWhereTill aggregates must always recalc (stale saved values)
      const isSumExpr = /sumWhere/i.test(f.expression!)
      if (f.isCalculated === false && !isSumExpr) {
        if (userModifiedKeys.has(f.name)) continue  // user edited this field → preserve
        // On load (no user edits in progress): preserve saved non-zero values
        // On edit (userModifiedKeys non-empty): always recalc so dependencies update
        if (userModifiedKeys.size === 0 && !isNewRow) {
          const cur = updated[f.name]
          const hasVal = cur !== null && cur !== undefined && cur !== '' && cur !== 0
          if (hasVal) continue
        }
      }
      // $rowIndex in scope for sumWhereTill / getRowValue expressions
      // dcName proxy (e.g. dc6) uses filtered allRows so sumWhereTill sees only this parent's rows
      const dcScope: Record<string, any> = selfProxy && dcName ? { [dcName]: selfProxy } : {}
      let result = sgEvalRowExpr(f.expression!, sgUnwrapScope({ ...dcScope, ...formValues, ...updated, $rowIndex: rowIdx }), allRows)
      // a division by an empty / 0 cell gives 0, not NaN
      if (f.fieldType === 'numeric' && typeof result === 'number' && !Number.isFinite(result)) result = 0
      if (result !== null && result !== undefined) {
        const rounded = (f.fieldType === 'numeric' && typeof result === 'number')
          ? parseFloat(result.toFixed(f.fieldDecimal ?? 2))
          : result
        // If field is a Select/Reference field, wrap plain string result as label-only object
        // so SmartField can display it correctly without a value match
        const isSelectLike = f.modeOfEntry === 'Select' || f.isReference ||
          (f.selectMode === 'sql' && f.sql?.sql?.trim())
        // A Select field's expression gives its LABEL (e.g. dcparty → 'VICTUS DYEING'): use the real
        // option (its id as value) when the options are loaded — a {value: label} object saved the
        // label into the id column (null / not-null error on save)
        let _realOpt = (typeof rounded === 'string' && isSelectLike) ? sgFindOption(f.name, rounded) : undefined
        // Options not loaded yet: an expression that is just another field (stkdesc = stdesc, the
        // parent row's Style Desc) copies that field's option object — its id, not only its label.
        // A {value: 'SHORT'} object saved 'SHORT' into the bigint column → null → not-null error.
        if (!_realOpt && isSelectLike && typeof rounded === 'string' && /^\s*[A-Za-z_]\w*\s*$/.test(f.expression!)) {
          const src = ({ ...formValues, ...updated } as any)[f.expression!.trim()]
          if (src && typeof src === 'object' && !Array.isArray(src) && 'value' in src &&
              String(src.label ?? '') === rounded && String(src.value ?? '') !== rounded) _realOpt = src
        }
        const finalVal = _realOpt ?? ((
          typeof rounded === 'string' && isSelectLike &&
          typeof (updated[f.name] ?? null) !== 'object'
        ) ? { value: rounded, label: rounded } : rounded)
        // Compare: extract label from existing value for stable comparison
        const _existing = updated[f.name]
        const _existingLabel = (_existing && typeof _existing === 'object' && 'label' in _existing)
          ? (_existing as any).label : _existing
        const _finalLabel = (finalVal && typeof finalVal === 'object' && 'label' in finalVal)
          ? (finalVal as any).label : finalVal
        const _isChanged = _existingLabel !== _finalLabel ||
          (!!_realOpt && !(_existing && typeof _existing === 'object' && String((_existing as any).value) === String(_realOpt.value)))
        if (_isChanged) {
          updated = { ...updated, [f.name]: finalVal }
          changed = true
        }
      }
    }
    if (!changed) break
  }
  return updated
}

// Options of the open sub-grid's Select fields (FormService.fieldOptions) — read by sgApplyRowExpressions
let _sgOptsGetter: (() => Record<string, any[]>) | null = null
/** The loaded option of a Select field whose label (or value) is `text` */
function sgFindOption(fieldName: string, text: any): any | undefined {
  const opts: any[] = _sgOptsGetter?.()?.[fieldName] ?? []
  if (!opts.length || text === null || text === undefined || text === '') return undefined
  const t = String(text).trim(), tl = t.toLowerCase()
  return opts.find((o: any) => String(o.label ?? '').trim().toLowerCase() === tl) ?? opts.find((o: any) => String(o.value ?? '').trim() === t)
}
/** {value: X, label: X} made from a label — not a real option yet (value is not an option value) */
const sgIsSynthetic = (v: any, opts: any[]) => !!v && typeof v === 'object' && 'value' in v &&
  String(v.value ?? '') === String(v.label ?? '') && !opts.some((o: any) => String(o.value) === String(v.value))

// Full no-param option list loaded per FormService → its size. Opening a record seeds fieldOptions with
// only the values its rows use (Order Registration Size pop grid: S/M/L/XL), so "has options" is not
// "has the list": after the Size Template changed to 36 - 48 the refilled sizes had no option and the
// Sizes dropdown stayed empty. The cache counts as full only while it holds that many options.
const _sgFullOptions = new WeakMap<object, Map<string, number>>()
function sgFullOptions(svc: object): Map<string, number> {
  let m = _sgFullOptions.get(svc)
  if (!m) { m = new Map(); _sgFullOptions.set(svc, m) }
  return m
}

// Pre-loads no-param SQL Select options for pop-grid fields (mirrors useGridSelectOptions)
function useSubGridSelectOptions(doc: IDocument, appName: string) {
  const ctx = useContext(FormServiceContext)
  if (ctx) _sgOptsGetter = () => (ctx as any).fieldOptions ?? {}
  // Rows whose Select value is still a label (expression result / synthetic {value: label}) while the
  // field's options are already loaded → the real option. Runs whenever those values change.
  const selFields = doc.fields.filter(f => (f.modeOfEntry === 'Select' || f.selectMode === 'sql') && f.sql?.sql?.trim())
  const rowsNow: any[] = (ctx?.values?.[doc.tableName] as any[]) ?? []
  const pendingKey = rowsNow.map(r => selFields.map(f => { const v = r?.[f.name]; return v && typeof v === 'object' ? `${v.value}|${v.label}` : String(v ?? '') }).join('~')).join('#')
  useEffect(() => {
    if (!ctx || !rowsNow.length) return
    let any = false
    const next = rowsNow.map(r => {
      let row = r
      for (const f of selFields) {
        const opts: any[] = (ctx as any).fieldOptions?.[f.name] ?? []
        if (!opts.length) continue
        const v = row?.[f.name]
        const isPlain = v !== null && v !== undefined && v !== '' && typeof v !== 'object'
        if (!isPlain && !sgIsSynthetic(v, opts)) continue
        const m = sgFindOption(f.name, isPlain ? v : v.label)
        if (m && !(v && typeof v === 'object' && String(v.value) === String(m.value))) { row = { ...row, [f.name]: m }; any = true }
      }
      return row
    })
    if (any) { ;(ctx as any).values = { ...(ctx as any).values, [doc.tableName]: next }; ctx.refresh() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey])
  useEffect(() => {
    if (!ctx) return
    const fields = doc.fields.filter(f => {
      if (f.modeOfEntry !== 'Select' && f.selectMode !== 'sql') return false
      if (!f.sql?.sql?.trim()) return false
      const full = sgFullOptions(ctx).get(f.name)
      if (full && (ctx.fieldOptions[f.name] ?? []).length >= full) return false
      const params = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
      return params.length === 0
    })
    if (!fields.length) return
    fields.forEach(async f => {
      if (ctx._loadDsInFlight) ctx._loadDsInFlight.add(f.name)
      try {
        const res = await queryData(appName, f.sql!.sql, {}, undefined, fieldSqlRef(ctx?.schema?.name, f))
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        if (!rows.length) return
        const cols = Object.keys(rows[0])
        const srcField = (f.sql!.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
        const labelCol = optLabelCol(f, cols, valueCol)
        const opts = rows.map((row: any) => {
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const c of cols) opt[c] = row[c]
          return opt
        })
        // Store options (keep already-resolved option objects the full list does not contain)
        const extra = (ctx.fieldOptions[f.name] ?? []).filter((e: any) => !opts.some((o: any) => String(o.value) === String(e?.value)))
        ctx.fieldOptions = { ...ctx.fieldOptions, [f.name]: [...opts, ...extra] }
        sgFullOptions(ctx).set(f.name, opts.length)
        const gridRows: any[] = ctx.values[doc.tableName] ?? []
        if (gridRows.length > 0) {
          const srcFieldLower = (f.sql!.sourceField ?? '').toLowerCase()
          let anyChanged = false
          const updated = gridRows.map((row: any) => {
            let rawVal = row[f.name]
            // Already a real option object — skip ({value: label} from an expression is not: match its label)
            if (rawVal && typeof rawVal === 'object' && 'value' in rawVal) {
              if (!sgIsSynthetic(rawVal, opts)) return row
              rawVal = rawVal.label
            }
            // Null/empty — skip
            if (rawVal == null || rawVal === '') return row
            const target = String(rawVal).trim()
            // Match by value (numeric FK id as string), by sourceField column, or any column
            const matched = opts.find((o: any) =>
              String(o.value ?? '').trim() === target ||
              String(o[srcFieldLower] ?? '').trim() === target ||
              Object.values(o).some((v: any) =>
                v !== null && v !== undefined && String(v).trim() === target
              )
            )
            if (!matched) return row
            anyChanged = true
            return { ...row, [f.name]: matched }
          })
          if (anyChanged) {
            // Patch values directly — bypasses setGridRows which calls
            // sgApplyRowExpressions and recalculates subkeydc2 / other expr fields.
            ;(ctx as any).values = { ...(ctx as any).values, [doc.tableName]: updated }
            ctx.refresh()
          } else {
            ctx.refresh()
          }
        } else {
          ctx.refresh()
        }
      } catch (e) { console.warn('[SubGridSelectOptions] failed', f.name, e) }
      finally {
        if (ctx._loadDsInFlight) ctx._loadDsInFlight.delete(f.name)
      }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.name, appName])
}

// ── SubGridDialog — modal overlay rendering a pop-grid document ───────────────
// Mirrors Oracle SubGridDialog / BSS SubGridDialog.
// Shows the asPopGrid document (by dcName) in an overlay so the user can
// pick / manage rows. Closes on backdrop click or the × button.
// Open sub-grid dialogs, innermost last — keyboard shortcuts go to the topmost one only
const _openSubGrids: number[] = []
let _subGridSeq = 0
/** Done shortcut: Alt+O or Ctrl+Enter (⌘+Enter on Mac) */
/** Sub-grid read-only cell: a date value as DD/MM/YYYY (datetime: + HH:MM, time: HH:MM), local time — same as the grid */
function subGridDateText(raw: any, f: any): string {
  try {
    if (f?.dateMode === 'time') return timeText(raw, timeHasSeconds(f))
    const d = raw instanceof Date ? raw : new Date(raw)
    if (isNaN(d.getTime())) return String(raw)
    const p2 = (n: number) => String(n).padStart(2, '0')
    const dt = `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`
    return f?.dateMode === 'datetime' ? `${dt} ${p2(d.getHours())}:${p2(d.getMinutes())}` : dt
  } catch { return String(raw) }
}

const isDoneKey = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; key: string }) =>
  (e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'o') || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')

function SubGridDialog({ open, onClose, onDone, onSetback, onRefresh, onClear, onSnapshot, dcName, rowData, parentDoc, rowIdx: parentRowIdx, readonly }: {
  open: boolean; onClose: () => void; dcName: string
  /** the parent row is locked (Row Validation) — open the sub grid for viewing */
  readonly?: boolean
  onSetback?: (updates: Record<string, any>, rowIdx: number) => void
  onRefresh?: () => void
  onClear?:   () => void
  onSnapshot?: (rows: any[]) => void  // called with row snapshot when dialog opens
  onDone?: () => void                 // called on successful Done (no snapshot restore)
  rowData?:    Record<string, any>
  parentDoc?:  IDocument
  rowIdx?:     number
}) {
  const svc     = useFormState()
  const ctx     = useContext(FormServiceContext)
  const doc     = svc.schema.documents.find(d => d.name === dcName) as IDocument | undefined
  const primary = getPrimary()


  // Active row tracks which row has editable fields (inactive rows show readonly display)
  const [activeRow, setActiveRow] = useState<number | null>(null)
  // Row Entry (css-dev DC property) — 'popup': Add / Edit open the row as a form popup, the grid only
  // displays; 'both': inline editing stays and Add / Edit use the popup too. ri = this parent's row index.
  // Mobile view (< 768px): always 'popup' — tap a row to edit it, no inline cell editing.
  const sgMobile = useIsMobileView()
  const sgRowEntry = sgMobile ? 'popup' : String((doc as any)?.rowEntry || 'grid')
  const sgUsePopup = sgRowEntry === 'popup' || sgRowEntry === 'both'
  const sgPopupOnly = sgRowEntry === 'popup'
  // above whatever window is open when it opens (a popup form window, the Row Entry popup …)
  const sgZ = useMemo(() => (open ? topLayerZ(1000) : 1000), [open])
  // view = the row may not be edited (form / DC / pop grid / row read-only) → read-only popup
  const [sgRowForm, setSgRowForm] = useState<{ ri: number; isNew: boolean; snap: any | null; view: boolean } | null>(null)
  const [sgRowFormErr, setSgRowFormErr] = useState<Record<string, string>>({})
  // Row right-click → Insert Row Above / Below, Delete Row (same rules as + Add Row / ✕)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; ri: number } | null>(null)
  useEffect(() => {
    if (!rowMenu) return
    const close = () => setRowMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', onKey, true) }
  }, [rowMenu])
  // popOkControl error shown inline above the Done button
  const [okError, setOkError]     = useState<string>('')
  // Ref to the dialog content box — used to focus the first input on open
  const dialogRef = useRef<HTMLDivElement>(null)
  const doneBtnRef = useRef<HTMLButtonElement>(null)
  const handleDoneRef = useRef<(() => void) | null>(null)
  // Register as the topmost dialog while open; a window listener catches the Done shortcut
  // when the keyboard focus is outside the dialog (e.g. still on the button that opened it)
  const dlgIdRef = useRef(0)
  // Read-only form or read-only DC → no Done shortcut (the dialog is only for viewing)
  const readonlyRef = useRef(false)
  readonlyRef.current = !!(svc.readonly || (doc as any)?.readonly || readonly)
  useEffect(() => {
    if (!open) return
    const id = ++_subGridSeq; dlgIdRef.current = id; _openSubGrids.push(id)
    const onKey = (e: KeyboardEvent) => {
      if (_openSubGrids[_openSubGrids.length - 1] !== id || !isDoneKey(e)) return
      if (readonlyRef.current) return
      e.preventDefault(); e.stopPropagation()
      handleDoneRef.current?.()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      const i = _openSubGrids.indexOf(id); if (i >= 0) _openSubGrids.splice(i, 1)
    }
  }, [open])
  // Snapshot of pop-grid rows taken when dialog opens — restored on X cancel
  const rowsSnapshotRef = useRef<any[] | null>(null)
  // Always-current rowData ref — avoids stale closure in setCell/addRow useCallbacks
  const rowDataRef = useRef<Record<string, any> | undefined>(rowData)

  // ── exprMode:'sql' fields of THIS pop-grid (e.g. fprmd dc8 adcqty, amdcqty…) ──
  // Normal grids run these in GridDocumentView.setCell; the pop-grid dialog never did,
  // so the SQL ran only as the cell's option loader and the value stayed empty.
  // Params come from the row → the parent row that opened the dialog → header values.
  // Chains (field B uses field A) are resolved in up to 5 passes.
  const sqlExprRunRef = useRef(0)
  const runSqlExprFields = async (targetRows: any[], onlyIfEmpty = false) => {
    if (!doc) return
    const sqlFields = (doc.fields as any[]).filter(f => f.exprMode === 'sql' && f.sql?.sql?.trim())
    if (!sqlFields.length || !targetRows.length) return
    const runId = ++sqlExprRunRef.current
    // A param's field: this grid first, then the grid that opened it, then the rest of the form
    const docsAll: any[] = (svc as any).schema?.documents ?? []
    const ordered = [doc, ...(parentDoc ? [parentDoc] : []), ...docsAll.filter((d: any) => d !== doc && d !== parentDoc)]
    const fieldOf = (p: string) => {
      for (const d of ordered) {
        const f = (d?.fields ?? []).find((x: any) => String(x.name).toLowerCase() === p)
        if (f) return f
      }
      return undefined
    }
    const typeOf = (p: string) => {
      const t = String(fieldOf(p)?.fieldType ?? '').toLowerCase()
      return t === 'numeric' ? 'numeric' : t === 'date' ? 'date' : 'character'
    }
    // Same rule as the main grid (resolveBindParam): a list field sends its TEXT when the
    // field is character (…proname = :mprocess) and its ID when it is numeric (… = :mprocessid)
    const bindValue = (p: string, v: any) => {
      if (!(v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)) return v
      return typeOf(p) === 'character' && v.label !== undefined ? v.label : v.value
    }
    const pick = (obj: any, p: string) => {
      if (!obj) return undefined
      if (p in obj) return obj[p]
      const k = Object.keys(obj).find(x => x.toLowerCase() === p)
      return k === undefined ? undefined : obj[k]
    }
    const parent = rowDataRef.current ?? {}
    const tbl = doc.tableName
    const idKey = `${tbl}id`, linkKey = `subno${doc.name}`
    const startRows: any[] = (svc.values[tbl] as any[]) ?? []
    const patches: { row: any; idx: number; upd: Record<string, any> }[] = []
    for (const row of targetRows) {
      const upd: Record<string, any> = {}
      for (let pass = 0; pass < 5; pass++) {
        let changed = false
        for (const sf of sqlFields) {
          if (sf.name in upd) continue
          const cur = row[sf.name]
          if (onlyIfEmpty && cur !== null && cur !== undefined && cur !== '' && cur !== 0) continue
          const names = [...new Set<string>((sf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((x: string) => x.slice(1).toLowerCase()))]
          // wait for SQL fields of this row that this one depends on
          if (pass < 4 && names.some(n => sqlFields.some(o => o.name.toLowerCase() === n && !(o.name in upd) && o.name !== sf.name))) continue
          const params: Record<string, any> = {}, types: Record<string, string> = {}
          const rowNow = { ...row, ...upd }
          for (const n of names) {
            let v = pick(rowNow, n)
            if (v === undefined || v === null || v === '') v = pick(parent, n)
            if (v === undefined || v === null || v === '') v = pick((svc as any).values, n)
            v = bindValue(n, v)
            params[n] = v === undefined || v === '' ? null : v
            types[n] = typeOf(n)
          }
          try {
            const res: any = await queryData((svc as any).appName, sf.sql.sql, params, types, fieldSqlRef((svc as any).schema?.name, sf))
            const r0 = (res?.data?.rows ?? [])[0]
            upd[sf.name] = r0 ? (Object.values(r0)[0] ?? null) : null
          } catch { upd[sf.name] = null }
          changed = true
        }
        if (!changed) break
      }
      if (Object.keys(upd).length) patches.push({ row, idx: startRows.indexOf(row), upd })
    }
    if (runId !== sqlExprRunRef.current || !patches.length) return     // a newer run superseded this one
    // Apply to the CURRENT rows: same object if still there, else same position + same link/id
    const next = [...((svc.values[tbl] as any[]) ?? [])]
    let any = false
    for (const p of patches) {
      let i = next.indexOf(p.row)
      if (i < 0 && p.idx >= 0 && next[p.idx] &&
          next[p.idx][linkKey] === p.row[linkKey] && (next[p.idx][idKey] ?? 0) === (p.row[idKey] ?? 0)) i = p.idx
      if (i < 0) continue
      next[i] = { ...next[i], ...p.upd }
      any = true
    }
    if (any) svc.setGridRows(tbl, next, undefined, undefined, true)
  }
  useEffect(() => { rowDataRef.current = rowData }, [rowData])

  // ── Drag to move ──────────────────────────────────────────────────────────
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null)
  const dragStart = useRef<{ mx: number; my: number; x: number; y: number } | null>(null)

  // ── Column resize ─────────────────────────────────────────────────────────
  const [sgColWidths, setSgColWidths] = useState<Record<string, number>>({})
  const getSgColWidth = (f: IField): number => sgColWidths[f.name] ?? sgColWidthPx(f.colWith)
  const onSgColResizeStart = (fieldName: string, startX: number, startW: number, th?: HTMLElement | null) => {
    // first drag: the widths shown (the 100% table spreads spare width over the columns) become the
    // column widths, and from then on the table is exactly their sum — so narrowing really narrows
    if (th && !Object.keys(sgColWidths).length) {
      const shown: Record<string, number> = {}
      th.parentElement?.querySelectorAll<HTMLElement>('th[data-sgcol]').forEach(h => { shown[h.dataset.sgcol!] = Math.round(h.getBoundingClientRect().width) })
      if (shown[fieldName]) { startW = shown[fieldName]; setSgColWidths(shown) }
    }
    const onMove = (e: MouseEvent) => {
      const newW = Math.max(50, startW + (e.clientX - startX))
      setSgColWidths(prev => ({ ...prev, [fieldName]: newW }))
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'col-resize'
  }

  // ── Window resize — clamp dragPos so dialog stays on screen ───────────────
  useEffect(() => {
    const onWinResize = () => {
      if (!dragPos) return
      const rect = dialogRef.current?.getBoundingClientRect()
      if (!rect) return
      setDragPos(prev => {
        if (!prev) return prev
        const maxX = window.innerWidth  - Math.max(rect.width,  400)
        const maxY = window.innerHeight - Math.max(rect.height, 200)
        return {
          x: Math.max(0, Math.min(prev.x, maxX)),
          y: Math.max(0, Math.min(prev.y, maxY)),
        }
      })
    }
    window.addEventListener('resize', onWinResize)
    return () => window.removeEventListener('resize', onWinResize)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragPos])

  const handleDragMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const rect = dialogRef.current?.getBoundingClientRect()
    if (!rect) return
    dragStart.current = { mx: e.clientX, my: e.clientY, x: rect.left, y: rect.top }
    const onMove = (ev: MouseEvent) => {
      if (!dragStart.current) return
      setDragPos({
        x: dragStart.current.x + ev.clientX - dragStart.current.mx,
        y: dragStart.current.y + ev.clientY - dragStart.current.my,
      })
    }
    const onUp = () => {
      dragStart.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useSubGridSelectOptions(doc!, svc.appName)

  // Register closePopup handler on svc so action commands can close this dialog
  useEffect(() => {
    if (open) {
      ;(svc as any)._closePopupFn = () => { onClose() }
    } else {
      ;(svc as any)._closePopupFn = null
    }
    return () => { ;(svc as any)._closePopupFn = null }
  }, [open, onClose, svc])

  // Auto-focus first field of first row when dialog opens
  useEffect(() => {
    if (!open) return
    // Snapshot current rows so X-cancel can restore them
    const snap = JSON.parse(JSON.stringify(svc.values[doc?.tableName ?? ''] ?? []))
    rowsSnapshotRef.current = snap
    onSnapshot?.(snap)

    // Auto-add one row when: allowEmpty=false, allowNewRow=true, and no rows exist for this parent
    if (doc && !doc.allowEmpty && doc.allowNewRow) {
      const tbl = doc.tableName
      const subNoFld = `subno${doc.name}`
      const parentKeyFld = parentDoc?.name ? `subkey${parentDoc.name}` : ''
      const parentKey = rowData && parentKeyFld ? rowData[parentKeyFld] : null
      const allRows: any[] = svc.values[tbl] ?? []
      const existingRows = parentKey != null
        ? allRows.filter((r: any) => r[subNoFld] === parentKey)
        : allRows
      if (existingRows.length === 0) {
        const newRow: any = { [`${tbl}id`]: 0 }
        for (const f of doc.fields) newRow[f.name] = f.defaultValue ?? null
        if (parentKey != null) newRow[subNoFld] = parentKey
        // Include parent dc row (rowData) in expression scope so dc3 exprs
        // like "stylecat" or "gardesc" can read dc2 fields
        const parentScope = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }
        const initialised = sgApplyRowExpressions(newRow, doc.fields, { ...parentScope, ...svc.rowPositionVars(dcName, newRow, ((svc.values[doc.tableName] as any[]) ?? []).indexOf(newRow)) }, true, new Set(), 0, undefined, dcName)
        svc.setGridRows(tbl, [...allRows, initialised])
        // The default row is an added row like "+ Add Row": fire OnRowAdd (action event 18)
        // and the DC's onRowAdd event for it too — they never ran for this row before
        // (Order Registration: action gridgriddc3 on dc3 did not fire on the first row).
        svc.setActiveRowIndex(doc.name, 0)
        svc.runSchemeActions(18, doc.name)                      // OnRowAdd
        ;(svc as any).fireDCEvent?.(doc.name, 'onRowAdd')
        sgFireNewRowExprEvents(svc, doc, initialised, 0)        // OnFieldValueChange of expr-filled cells
      }
    }

    // Fill cells (modeOfEntry:Fill) of THIS parent's rows that are still empty — e.g. Main Part
    // (smp ← subpart.MPS) of a row added while the parent's Main Parts was off, so the Parts
    // lookup had no options then. Re-opening the dialog after switching it on fills them.
    if (doc && (doc.fields as any[]).some(f => f.modeOfEntry === 'Fill' && f.fillSource && f.fillTarget)) {
      const tbl = doc.tableName
      const subNoFld = `subno${doc.name}`
      const parentKeyFld = parentDoc?.name ? `subkey${parentDoc.name}` : ''
      const parentKey = rowData && parentKeyFld ? rowData[parentKeyFld] : null
      ;((svc.values[tbl] as any[]) ?? []).forEach((r: any, i: number) => {
        if (parentKey != null && r?.[subNoFld] !== parentKey) return
        void (svc as any)._applyRowFillFields?.(doc.name, tbl, i)
      })
    }

    // Select cells copied from a parent field by a bare expression (stkdesc = stdesc) that hold
    // only the label ({value:'SHORT', label:'SHORT'}) get the parent's option, i.e. its id —
    // otherwise Save sends 'SHORT' to the bigint column (not-null error on cutsub.stkdesc).
    if (doc && rowData) {
      const tbl = doc.tableName
      const subNoFld = `subno${doc.name}`
      const parentKey = parentDoc?.name ? rowData[`subkey${parentDoc.name}`] : null
      const copyFields = (doc.fields as any[]).filter(f => f.exprMode === 'expr' &&
        /^\s*[A-Za-z_]\w*\s*$/.test(f.expression ?? '') &&
        (f.modeOfEntry === 'Select' || f.isReference || (f.selectMode === 'sql' && f.sql?.sql?.trim())))
      if (copyFields.length) {
        const all: any[] = (svc.values[tbl] as any[]) ?? []
        let changed = false
        const next = all.map((r: any) => {
          if (parentKey != null && r?.[subNoFld] !== parentKey) return r
          let out = r
          for (const f of copyFields) {
            const cur = r?.[f.name]
            const src = rowData[String(f.expression).trim()]
            if (!(cur && typeof cur === 'object' && 'value' in cur && String(cur.value) === String(cur.label ?? ''))) continue
            if (!(src && typeof src === 'object' && 'value' in src && String(src.label ?? '') === String(cur.label ?? '') && String(src.value) !== String(cur.value))) continue
            out = { ...out, [f.name]: src }; changed = true
          }
          return out
        })
        if (changed) svc.setGridRows(tbl, next, undefined, undefined, true)
      }
    }

    setActiveRow(0)
    svc.setActiveRowIndex(dcName, 0)
    // Focus the first editable visible cell of the first data row.
    // Skip: disabled, readonly, hidden (display:none / visibility:hidden / type=hidden),
    //        tabindex="-1", and cells whose parent td is hidden.
    // Double rAF: first rAF waits for dialog to render, second for inputs to mount.
    let frame2: number
    const frame = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        const tbody = dialogRef.current?.querySelector<HTMLElement>('tbody')
        if (!tbody) return
        const firstTr = tbody.querySelector<HTMLElement>('tr:first-child')
        if (!firstTr) return
        // Iterate td by td (column order) so COMBO (select) in col 1 wins over
        // AAA (input) in col 2 — querySelectorAll type-order would put all inputs first.
        const isVisible = (el: HTMLElement, root: HTMLElement): boolean => {
          let node: HTMLElement | null = el
          while (node && node !== root) {
            const st = getComputedStyle(node)
            if (st.display === 'none' || st.visibility === 'hidden' || node.hidden) return false
            node = node.parentElement
          }
          return true
        }
        let firstEditable: HTMLElement | undefined
        for (const td of Array.from(firstTr.querySelectorAll<HTMLElement>('td'))) {
          const el = td.querySelector<HTMLElement>(
            'input:not([disabled]):not([tabindex="-1"]):not([type="hidden"]):not([readonly]), ' +
            'select:not([disabled]):not([tabindex="-1"]), ' +
            '[tabindex="0"]:not(.sgrid-del-btn):not([disabled])'
          )
          if (!el) continue
          if (el.tagName === 'INPUT' && (el as HTMLInputElement).readOnly) continue
          if (!isVisible(el, firstTr)) continue
          firstEditable = el
          break
        }
        firstEditable?.focus()
        if (firstEditable?.tagName === 'INPUT') {
          (firstEditable as HTMLInputElement).select()
        }
      })
    })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(frame2) }
  }, [open])

  // ── Register _fillHandlers for this pop-grid DC ───────────────────────────
  // asPopGrid DCs (dc4) never render as standalone GridDocumentView, so their
  // _fillHandlers are never registered. We register here so that popevents
  // like dc4.fillData('fillview1', false) work from the parent grid.
  useEffect(() => {
    if (!open || !doc) return
    const dcFills = [
      ...((svc.schema as any).fillData    ?? []),
      ...((svc.schema as any).dcFillData  ?? []),
      ...((svc.schema as any).dcfillData  ?? []),
    ].filter((f: any) => f.tarDCName === doc.name)
    // Deduplicate by name
    const _seen = new Set<string>()
    const uniqueDcFills = _seen && dcFills.filter((f: any) => { if (_seen.has(f.name)) return false; _seen.add(f.name); return true })
    if (!uniqueDcFills.length) return

    ;(svc as any)._fillHandlers[doc.name] = async (
      fillName: string,
      confirm: boolean = true,
      extraParams?: Record<string, any>
    ) => {
      const fill = uniqueDcFills.find((f: any) => f.name === fillName)
      if (!fill) { console.warn('[SubGridDialog fillData] not found:', fillName); return }
      // Pop-grid table holds rows for EVERY parent row. Only this parent's rows
      // count as "existing" — otherwise dc2 row 2 saw row 1's dc3 rows and the
      // confirm=false (init-only) fill silently skipped.
      const _subNoFldE   = `subno${doc.name}`
      const _pKeyFldE    = parentDoc?.name ? `subkey${parentDoc.name}` : ''
      const _pKeyE       = rowDataRef.current && _pKeyFldE ? (rowDataRef.current as any)[_pKeyFldE] : null
      const _allExisting = (svc.values[doc.tableName] as any[]) ?? []
      const existing = (_pKeyE != null && _pKeyE !== '')
        ? _allExisting.filter((r: any) => r?.[_subNoFldE] === _pKeyE)
        : _allExisting
      // If rows already exist:
      // - confirm=true  → ask user (refill or cancel)
      // - confirm=false → skip fill silently (user has already edited data)
      if (existing.length > 0) {
        if (!confirm) return  // onClick with false = init-only, skip if rows exist
        if (fill.fillAction === 'refill') {
          const ok = window.confirm(`Clear ${existing.length} existing row(s) and refill?`)
          if (!ok) return
        }
      }
      // Resolve only the named params referenced in the SQL (:paramName)
      // Extract scalar values from reference objects {value, label, ...}
      const sql = fill.sql?.sql ?? ''
      const paramNames = (sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
      const params: Record<string, any> = {}
      const rawValues: Record<string, any> = { ...(svc.values as any), ...(rowDataRef.current ?? {}) }
      // Build a lookup of field schemas across all DC docs for param resolution
      const allFields = (svc.schema.documents ?? []).flatMap((d: any) => d.fields ?? [])
      // Build grid values map — collect comma-joined values from asGrid DCs for IN params
      const gridDocs = (svc.schema.documents ?? []).filter((d: any) => d.asGrid)
      const gridValMap: Record<string, string> = {}
      for (const gDoc of gridDocs) {
        const gridRows: any[] = (svc.values[gDoc.tableName] as any[]) ?? []
        if (!gridRows.length) continue
        for (const gField of (gDoc.fields ?? [])) {
          const fname = gField.name
          const vals = gridRows.map((r: any) => {
            const v = r[fname]
            if (v == null) return null
            if (typeof v === 'object' && 'value' in v) return v.label ?? v.value
            return v
          }).filter((v: any) => v != null && v !== '')
          if (vals.length) gridValMap[fname] = vals.join(',')
        }
      }
      const _parentRowP: Record<string, any> = (rowDataRef.current ?? {}) as any
      for (const key of paramNames) {
        // Parent row (the dc2 row that opened this pop-grid) wins: :stno must be THIS
        // row's style, not "UDHAYE1,UDHAYE1" joined from every dc2 row.
        const _pv = _parentRowP[key]
        const _parentHas = _pv !== null && _pv !== undefined && _pv !== '' &&
          !(typeof _pv === 'object' && !Array.isArray(_pv) && 'value' in _pv &&
            (_pv.value === null || _pv.value === undefined || _pv.value === ''))
        // Check grid values next (for IN clause params like :stkprocess from dc3)
        if (!_parentHas && key in gridValMap) { params[key] = gridValMap[key]; continue }
        const raw = rawValues[key]
        if (raw == null) { params[key] = null; continue }
        if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
          const fieldSchema = allFields.find((f: any) => f.name === key)
          const srcField = fieldSchema?.sql?.sourceField?.toLowerCase()
          params[key] = (srcField && srcField !== key.toLowerCase()) ? raw.label : raw.value
        } else {
          params[key] = raw
        }
      }
      if (extraParams) Object.assign(params, extraParams)
      if ((window as any).__CSS_DEBUG_POP__) {
        console.log('[SubGridDialog fillData]', doc.name, fillName, { parentKey: _pKeyE, existingForParent: existing.length, allRows: _allExisting.length, params })
      }
      // Fetch data using queryData (uses correct /api/app-users/:app/query endpoint)
      const res = await queryData(svc.appName, sql, params)
      const srcRows: any[] = (res as any).data?.rows ?? []
      // Map columns using dataMap
      const dataMap: any[] = fill.dataMap ?? []
      const subNoFld = `subno${doc.name}`
      const parentKeyFld = parentDoc?.name ? `subkey${parentDoc.name}` : ''
      const parentKey = rowData && parentKeyFld ? rowData[parentKeyFld] : null
      const newRows = srcRows.map((r: any) => {
        // Normalize keys to lowercase
        const nr: any = {}
        for (const [k, v] of Object.entries(r)) nr[k.toLowerCase()] = v

        // Start with field defaults + expressions (same as addRow)
        const base: any = { [`${doc!.tableName}id`]: 0 }
        for (const f of doc!.fields) base[f.name] = f.defaultValue ?? null
        // Include parent dc row (rowData) in expression scope
        const parentScope = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }
        const initialised = sgApplyRowExpressions(base, doc!.fields, { ...parentScope, ...svc.rowPositionVars(dcName, base, ((svc.values[doc!.tableName] as any[]) ?? []).indexOf(base)) }, true, new Set(), 0, undefined, dcName)
        // Apply autoSelect for fields with exactly 1 option
        for (const f of doc!.fields) {
          if (!f.autoSelect) continue
          if (initialised[f.name] !== null && initialised[f.name] !== undefined && initialised[f.name] !== '') continue
          const opts: any[] = (svc as any).fieldOptions?.[f.name] ?? []
          if (opts.length === 1) initialised[f.name] = opts[0]
        }

        // Apply dataMap over the defaults
        const row: any = { ...initialised }
        for (const m of dataMap) {
          if (m.srcField && m.tarField) {
            row[m.tarField.toLowerCase()] = nr[m.srcField.toLowerCase()] ?? null
          }
        }
        // Also copy fill source fields not in dataMap
        for (const [k, v] of Object.entries(nr)) {
          if (!(k in row)) row[k] = v
        }
        if (parentKey != null) row[subNoFld] = parentKey
        // Re-run expressions now that fill values (e.g. per) are applied
        // isNewRow=false so isCalculated=false fields with hasVal are skipped
        const reEvaled = sgApplyRowExpressions(row, doc!.fields, { ...parentScope, ...svc.rowPositionVars(dcName, row, ((svc.values[doc!.tableName] as any[]) ?? []).indexOf(row)) }, false, new Set(), 0, undefined, dcName)
        return reEvaled
      })
      // Second pass: re-eval sumWhere/sumWhereTill fields now that all rows exist
      // (first pass had allRows=undefined so dc6.sumWhereTill returned null)
      const hasSumExprFields = doc!.fields.some(f =>
        f.exprMode === 'expr' && f.expression && /sumWhere/i.test(f.expression)
      )
      const finalRows = hasSumExprFields
        ? newRows.map((row: any, ri: number) => {
            const parentScope2 = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }
            // Filter allRows to same parent so sumWhereTill only sees sibling rows
            const siblingRows = parentKey != null
              ? newRows.filter((r: any) => r[subNoFld] === parentKey)
              : newRows
            const siblingIdx = siblingRows.indexOf(row)
            const rowIdxForExpr = siblingIdx >= 0 ? siblingIdx : ri
            const result = sgApplyRowExpressions(row, doc!.fields, { ...parentScope2, ...svc.rowPositionVars(dcName, row, ((svc.values[doc!.tableName] as any[]) ?? []).indexOf(row)) }, false, new Set(), rowIdxForExpr, siblingRows, dcName)
            return result
          })
        : newRows
      // Replace rows: keep rows for other parents, add new rows for this parent
      const prevRows: any[] = svc.values[doc.tableName] as any[] ?? []
      const kept = parentKey != null ? prevRows.filter((r: any) => r[subNoFld] !== parentKey) : []
      let combined = [...kept, ...finalRows]
      // rowNo / rowIndex / parentRowNo / row<dc> need the rows' real positions, which exist only
      // now (every new row was evaluated before any of them was in the table → all "row 1")
      const POS_RE = /\b(rowNo|rowIndex|runningRowNo|parentRowNo|parentRowIndex|row[a-z]+\d+)\b/
      if (doc!.fields.some(f => f.exprMode === 'expr' && f.expression && POS_RE.test(f.expression))) {
        const scopeP = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }
        combined = combined.map((row: any, gi: number) => gi < kept.length ? row
          : sgApplyRowExpressions(row, doc!.fields, { ...scopeP, ...svc.rowPositionVars(dcName, row, gi, combined) }, false, new Set(), 0, undefined, dcName))
      }
      svc.setGridRows(doc.tableName, combined, undefined, undefined, true)
      void runSqlExprFields(((svc.values[doc.tableName] as any[]) ?? []).slice(kept.length))
    }
    return () => { delete (svc as any)._fillHandlers[doc.name] }
  }, [open, doc?.name])


    if (!open || !doc) return null

  // ── Subkey / subno linking ─────────────────────────────────────────────────
  // parentDoc = dc2 (the grid dc that owns the sub-button field)
  // rowData   = current row of dc2 (contains subkeydc2)
  // subKey    = rowData['subkeydc2']  (unique key for this grid row)
  // subNoField = 'subnodc4'           (FK field on pop-grid rows linking back)
  const parentDcName = parentDoc?.name ?? ''
  const subKeyField  = parentDcName ? `subkey${parentDcName}` : ''
  const subKey       = rowData && subKeyField ? rowData[subKeyField] : null
  const subNoField   = `subno${dcName}`

  // All pop-grid rows in state
  const allPopRows: any[] = svc.values[doc.tableName] ?? []
  // Only show rows belonging to this parent grid row
  if ((window as any).__CSS_DEBUG_POP__) {
    console.log('[SubGridDialog render]', dcName, { subKeyField, subKey, subNoField,
      allRows: allPopRows.length, links: allPopRows.map((r: any) => r?.[subNoField] ?? '∅') })
  }
  const rows: any[] = subKey != null && subKey !== ''
    ? allPopRows.filter(r => r[subNoField] === subKey)
    : allPopRows
  // Attach DC field names so evalDCExpr can build a zero-aggregate scope
  // even when rows is empty (prevents ReferenceError in popOkControl expressions).
  ;(rows as any)._fields = doc.fields ?? []

  // `readonly` comes from the parent row: Row Validation locked the row that
  // owns the sub button, so everything the dialog offers — Add Row, the delete
  // column, every cell, Done — follows the one gate below.
  const isDisabled = svc.readonly || doc.readonly || !!readonly

  // ── Field order: group items order, excluding PK and system fields ─────────
  const pkFieldName    = `${doc.tableName}id`
  const ownSubKeyName  = `subkey${dcName}`
  const ownSubKeyField = doc.fields.find((f: any) => f.name === ownSubKeyName)
  const hideOwnSubKey  = !ownSubKeyField || ownSubKeyField.hidden !== false
  const systemFieldNames = new Set([
    'recid', pkFieldName, subNoField,
    ...(hideOwnSubKey ? [ownSubKeyName] : []),
  ])
  const visibleFields = (() => {
    const fieldMap = new Map(doc.fields.map(f => [f.key, f]))
    const nameMap  = new Map(doc.fields.map(f => [f.name, f]))
    if (doc.groups && doc.groups.length > 0) {
      const ordered: IField[] = []
      for (const group of doc.groups) {
        for (const item of (group.items || [])) {
          const f = fieldMap.get(String(item.id)) ?? nameMap.get(item.name)
          if (f && !f.hidden && !systemFieldNames.has(f.name)) ordered.push(f)
        }
      }
      if (ordered.length > 0) return ordered
    }
    return doc.fields.filter(f => !(ctx?.fieldOverrides?.[f.name]?.hidden ?? f.hidden ?? false) && !systemFieldNames.has(f.name))
  })()

  const setCell = useCallback((rowIdx: number, fieldName: string, val: any, isFinal = true) => {
    const targetRow = rows[rowIdx]
    const absIdx = allPopRows.findIndex(r => r === targetRow)
    if (absIdx < 0) return
    // The 600ms final commit repeats the quick commit's value: its OnFieldValueChange already fired
    const storedVal = ((svc.values[doc.tableName] as any[]) ?? [])[absIdx]?.[fieldName]
    const alreadyCommitted = isFinal && (storedVal === val ||
      (storedVal != null && val != null && typeof storedVal === 'object' && typeof val === 'object' &&
        JSON.stringify(storedVal) === JSON.stringify(val)))

    // Track user modification for isCalculated=false logic
    if (!(svc as any)._isOpenForm) {
      const rowKey = `${doc.tableName}.${absIdx}.${fieldName}`
      ;(svc as any).userModifiedFields?.add(rowKey)
    }

    const hasSumWhere = doc.fields.some(f =>
      f.exprMode === 'expr' && f.expression && /sumWhere/i.test(f.expression)
    )
    const parentScope = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }

    // Build next first (all popRows with the changed value applied),
    // then derive nextRows (filtered for this parent) so getRowValue reads
    // already-updated rows rather than the stale `rows` render snapshot.
    let next: any[]

    const buildApplyRow = (currentNext: any[]) => {
      // nextRows = filtered view of currentNext for this parent
      const nextRows = subKey != null && subKey !== ''
        ? currentNext.filter(r => r[subNoField] === subKey)
        : currentNext

      return (r: any, i: number, modKeys: Set<string>, filteredIdx: number) => {
        let updated = { ...r }
        if (i === absIdx) {
          updated = { ...updated, [fieldName]: val }
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            doc.fields.filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName && f.fillTarget)
              .forEach(ff => {
                const colVal = resolveFillColVal(val as any, ff.fillTarget!)
                if (colVal !== undefined) updated = { ...updated, [ff.name]: colVal }
              })
          } else if (val === null || val === undefined) {
            doc.fields.filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName)
              .forEach(ff => { updated = { ...updated, [ff.name]: null } })
          }
        }
        // Pass nextRows (includes updated row 0 kdia=25) so getRowValue reads fresh values
        return sgApplyRowExpressions(updated, doc.fields, { ...parentScope, ...svc.rowPositionVars(dcName, updated, i) }, false, modKeys, filteredIdx, nextRows, dcName)
      }
    }

    if (hasSumWhere) {
      next = [...allPopRows]
      // First pass: apply the changed value
      next[absIdx] = { ...next[absIdx], [fieldName]: val }
      // Sequential re-eval so sumWhereTill and getRowValue see updated rows.
      // Only rows of THIS parent: parentScope is the open parent row — evaluating other
      // parents' rows with it copied e.g. dc2 row 2's color/styleno into row 1's combos.
      for (let i = 0; i < next.length; i++) {
        if (i !== absIdx && !rows.includes(allPopRows[i])) continue
        const rowKey = `${doc.tableName}.${i}.`
        const modKeys = new Set<string>(
          [...((svc as any).userModifiedFields ?? new Set<string>())]
            .filter((k: string) => k.startsWith(rowKey))
            .map((k: string) => k.slice(rowKey.length))
        )
        const filteredIdx = rows.findIndex(r => r === allPopRows[i])
        const applyRow = buildApplyRow(next)
        next[i] = applyRow(next[i], i, modKeys, filteredIdx >= 0 ? filteredIdx : i)
      }
    } else {
      // Apply changed value first so sibling rows see updated kdia/fdia via getSubRowValue
      const partialNext = allPopRows.map((r, i) =>
        i === absIdx ? { ...r, [fieldName]: val } : r
      )
      const rowKey = `${doc.tableName}.${absIdx}.`
      const modKeys = new Set<string>(
        [...((svc as any).userModifiedFields ?? new Set<string>())]
          .filter((k: string) => k.startsWith(rowKey))
          .map((k: string) => k.slice(rowKey.length))
      )
      const applyRow = buildApplyRow(partialNext)
      // Re-eval ALL rows only when value is final (onBlur) so that intermediate
      // keystrokes (e.g. typing "3" before "35") don't cascade to sibling rows.
      next = partialNext.map((r, i) => {
        const fIdx = rows.findIndex(row => row === allPopRows[i])
        const visibleIdx = fIdx >= 0 ? fIdx : i
        if (i === absIdx) return applyRow(r, i, modKeys, rowIdx)
        if (!isFinal) return r   // typing in progress — skip sibling re-eval
        if (fIdx < 0) return r   // row of ANOTHER parent — never evaluate it with this parent's scope
        const sibRowKey = `${doc.tableName}.${i}.`
        const sibModKeys = new Set<string>(
          [...((svc as any).userModifiedFields ?? new Set<string>())]
            .filter((k: string) => k.startsWith(sibRowKey))
            .map((k: string) => k.slice(sibRowKey.length))
        )
        return buildApplyRow(partialNext)(r, i, sibModKeys, visibleIdx)
      })
    }

    svc.setGridRows(doc.tableName, next, fieldName, rowIdx, true, alreadyCommitted)  // skipExprEval: already evaluated in sgApplyRowExpressions
    // SQL-expression fields of the edited row (a param may have changed)
    if (isFinal) {
      const edited = ((svc.values[doc.tableName] as any[]) ?? [])[absIdx]
      // the edited field, or a Fill field it feeds (outcolor → outcolorid), is a :param
      const affected = [fieldName, ...(doc.fields as any[]).filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName).map(f => f.name)]
      if (edited && (doc.fields as any[]).some(f => f.exprMode === 'sql' && f.sql?.sql?.trim() &&
          affected.some(n => new RegExp(`:${n}\\b`, 'i').test(f.sql.sql)))) void runSqlExprFields([edited])
    }
    svc.runSchemeActions(17, doc.name)                      // OnRowChange
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
    // Setback (dimvalue = ccvalue sum) handled by reactive useEffect above
  }, [rows, allPopRows, svc, doc])

  // ── Alt+P: paste the focused cell's value into the same column of this sub-grid's other rows ──
  // (only the rows of the same Group Key value when the DC has groupKeyField; read-only rows skipped)
  const pasteSubColumn = (srcRi: number, fieldName: string) => {
    const all: any[] = (svc.values[doc.tableName] as any[]) ?? []
    const mine = subKey != null && subKey !== '' ? all.filter(r => r[subNoField] === subKey) : all
    const srcRow = mine[srcRi]
    if (!srcRow) return
    const groupKey = String((doc as any).groupKeyField ?? '').trim()
    const local = pasteTargets(mine, srcRi, groupKey, i => isDisabled || !!svc.rowOverrides?.[doc.name]?.[i]?.readonly)
    if (!local.length) { toast(groupKey ? 'No other rows in this group' : 'No other rows', { icon: 'ℹ️' }); return }
    const val = srcRow[fieldName]
    const abs = new Set(local.map(i => all.indexOf(mine[i])).filter(i => i >= 0))
    if (!(svc as any)._isOpenForm) abs.forEach(i => (svc as any).userModifiedFields?.add(`${doc.tableName}.${i}.${fieldName}`))
    const next = all.map((r, i) => abs.has(i) ? applyFillFields({ ...r, [fieldName]: copyCellValue(val) }, doc.fields as any[], fieldName, val) : r)
    svc.setGridRows(doc.tableName, next, fieldName)   // no row index → the expressions of ALL changed pop-grid rows are evaluated here
    // SQL-calculated fields that take this field as a :param
    const affected = [fieldName, ...(doc.fields as any[]).filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName).map(f => f.name)]
    if ((doc.fields as any[]).some(f => f.exprMode === 'sql' && f.sql?.sql?.trim() && affected.some(n => new RegExp(`:${n}\\b`, 'i').test(f.sql.sql)))) {
      const fresh: any[] = (svc.values[doc.tableName] as any[]) ?? []
      void runSqlExprFields([...abs].map(i => fresh[i]).filter(Boolean))
    }
    svc.runSchemeActions(17, doc.name)                      // OnRowChange
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
    const fl = (doc.fields as any[]).find(f => f.name === fieldName)
    toast.success(`${fl?.caption || fieldName}: pasted to ${abs.size} row${abs.size === 1 ? '' : 's'}${groupKey ? ' of this group' : ''}`)
  }

  // at: insert at that row of THIS parent's rows (row right-click → Insert Row Above / Below);
  // omitted (or an onClick event) = append. The pop table holds every parent's rows, so the
  // position is translated to the row's place in the whole table.
  const addRow = (at?: unknown, popup?: boolean) => {
    const localAt = typeof at === 'number' && at >= 0 && at < rows.length ? at : -1
    const absAt = localAt >= 0 ? allPopRows.indexOf(rows[localAt]) : -1
    const newRow: any = { [`${doc.tableName}id`]: 0 }
    for (const f of doc.fields) newRow[f.name] = f.defaultValue ?? null
    if (subKey != null && subKey !== '') newRow[subNoField] = subKey
    // Include parent dc row (rowData) in expression scope so dc3 exprs
    // like "stylecat" can reference dc2 fields (e.g. stylecatid, gardesc)
    const parentScope = { ...(svc.appVars ?? {}), ...svc.values, ...(rowDataRef.current ?? {}) }
    const initialised = sgApplyRowExpressions(newRow, doc.fields, { ...parentScope, ...svc.rowPositionVars(dcName, newRow, ((svc.values[doc.tableName] as any[]) ?? []).indexOf(newRow)) }, true, new Set(), 0, undefined, dcName)
    const newAllPopRows = absAt >= 0
      ? [...allPopRows.slice(0, absAt), initialised, ...allPopRows.slice(absAt)]
      : [...allPopRows, initialised]
    if (absAt >= 0) (svc as any)._shiftRowStateOnInsert?.(doc.name, doc.tableName, absAt)
    svc.setGridRows(doc.tableName, newAllPopRows)
    const _newRowIdx = absAt >= 0 ? absAt : newAllPopRows.length - 1
    void runSqlExprFields([((svc.values[doc.tableName] as any[]) ?? [])[_newRowIdx]].filter(Boolean))
    const localIdx = localAt >= 0 ? localAt : rows.length
    setActiveRow(localIdx)    // auto-activate the new row
    svc.setActiveRowIndex(doc.name, localIdx)
    svc.runSchemeActions(18, doc.name)                      // OnRowAdd
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowAdd')
    sgFireNewRowExprEvents(svc, doc, initialised, localIdx) // OnFieldValueChange of expr-filled cells
    // Apply Fill fields for the new row (modeOfEntry=Fill fillSource→fillTarget)
    // e.g. combo expr=color → chkfild/test1 fillSource=combo fillTarget=CHK
    void (svc as any)._applyRowFillFields?.(doc.name, doc.tableName, _newRowIdx)
    // Row Entry popup: the new row opens as a form (Tab out of the last cell passes false)
    if (popup ?? sgUsePopup) { closeInlineDropdowns(); setSgRowFormErr({}); setSgRowForm({ ri: localIdx, isNew: true, snap: null, view: false }) }
  }

  // ── Row Entry popup (shared RowEntryPopup; same SmartField + setCell as the inline row) ──
  const openSgRowForm = (ri: number) => {
    if (!rows[ri]) return
    closeInlineDropdowns()
    const view = isDisabled || !!svc.rowOverrides?.[doc.name]?.[ri]?.readonly
    if (!view) { setActiveRow(ri); svc.setActiveRowIndex(doc.name, ri) }
    setSgRowFormErr({})
    setSgRowForm({ ri, isNew: false, snap: view ? null : { ...rows[ri] }, view })
  }
  const cancelSgRowForm = () => {
    if (!sgRowForm) return
    const { ri, isNew, snap } = sgRowForm
    setSgRowForm(null); setSgRowFormErr({})
    const cur = rows[ri]
    if (!cur) return
    if (isNew) {
      // the new row never existed — removed without OnRowDelete
      svc.setGridRows(doc.tableName, allPopRows.filter(r => r !== cur))
      setActiveRow(prev => prev === ri ? null : prev !== null && prev > ri ? prev - 1 : prev)
    } else if (snap) {
      svc.setGridRows(doc.tableName, allPopRows.map(r => r === cur ? snap : r))   // back as it was
    }
  }
  const okSgRowForm = (thenAdd = false) => {
    if (!sgRowForm) return
    const ri = sgRowForm.ri
    ;(document.activeElement as HTMLElement | null)?.blur()   // a cell's pending commit goes in first
    setTimeout(() => {
      const all: any[] = (svc.values[doc.tableName] as any[]) ?? []
      const mine = subKey != null && subKey !== '' ? all.filter(r => r[subNoField] === subKey) : all
      const row = mine[ri] ?? {}
      const errs: Record<string, string> = {}
      for (const f of visibleFields) if ((f as any).allowEmpty === false && isEmptyRowValue(row[f.name])) errs[f.name] = `${String(f.caption || f.name).replace(/~/g, ' ')} is required`
      if (Object.keys(errs).length) { setSgRowFormErr(errs); toast.error(Object.values(errs)[0]); return }
      setSgRowForm(null); setSgRowFormErr({})
      svc.runSchemeActions(17, doc.name)                      // OnRowChange — the row is complete
      ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
      if (thenAdd) setTimeout(() => addRow(undefined, true), 0)
    }, 650)   // after the 600ms "final" setCell of the last typed value
  }
  /** the pop-grid row up (-1) / down (+1) from the popup's row, or null — a read-only row opens read-only */
  const sgRowFormStep = (dir: 1 | -1): number | null => {
    if (!sgRowForm) return null
    const i = sgRowForm.ri + dir
    return i >= 0 && i < rows.length ? i : null
  }
  /** Previous / Next: the current row is checked and completed like OK, then the other row opens.
   *  Next on the last row adds a new row when the grid allows new rows. */
  const goSgRowForm = (dir: 1 | -1) => {
    if (!sgRowForm) return
    const ri = sgRowForm.ri
    // a read-only row was only viewed: nothing to check or complete
    if (sgRowForm.view) { const t = sgRowFormStep(dir); if (t !== null) openSgRowForm(t); return }
    ;(document.activeElement as HTMLElement | null)?.blur()
    setTimeout(() => {
      const all: any[] = (svc.values[doc.tableName] as any[]) ?? []
      const mine = subKey != null && subKey !== '' ? all.filter(r => r[subNoField] === subKey) : all
      const row = mine[ri] ?? {}
      const errs: Record<string, string> = {}
      for (const f of visibleFields) if ((f as any).allowEmpty === false && isEmptyRowValue(row[f.name])) errs[f.name] = `${String(f.caption || f.name).replace(/~/g, ' ')} is required`
      if (Object.keys(errs).length) { setSgRowFormErr(errs); toast.error(Object.values(errs)[0]); return }
      svc.runSchemeActions(17, doc.name)                    // OnRowChange — the row is complete
      ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
      const target = sgRowFormStep(dir)
      if (target !== null) openSgRowForm(target)
      else if (dir === 1 && doc.allowNewRow && !isDisabled) { setSgRowForm(null); setSgRowFormErr({}); setTimeout(() => addRow(undefined, true), 0) }
    }, 650)   // after the 600ms "final" setCell of the last typed value
  }

  const deleteRow = (idx: number) => {
    svc.runSchemeActions(16, doc.name)                      // OnRowDelete
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowDelete')
    const targetRow = rows[idx]
    const absIdx = allPopRows.findIndex(r => r === targetRow)
    if (absIdx >= 0) {
      const afterDelete = allPopRows.filter((_, i) => i !== absIdx)
      svc.setGridRows(doc.tableName, afterDelete)
    }
    setActiveRow(prev => prev === idx ? null : prev !== null && prev > idx ? prev - 1 : prev)
  }

  // Resolve {fieldName} placeholders in caption using parent rowData values.
  // Option-object Select fields use .label for human-readable display.
  // e.g. "Dimensions For {dimfor} - {accountname}"
  //   rowData.dimfor       = 'D1'                          → 'D1'
  //   rowData.accountname  = { value: 5, label: 'Cash' }   → 'Cash'
  const resolvedCaption = (doc.caption || doc.name).replace(
    /\{([^}]+)\}/g,
    (_: string, key: string) => {
      const v = rowData?.[key.trim()]
      if (v === null || v === undefined) return ''
      if (typeof v === 'object' && !Array.isArray(v) && 'label' in v) return String(v.label ?? v.value ?? '')
      return String(v)
    }
  )

  return (
    <div data-subgrid-dialog={dcName}
      // The dialog is a portal inside the parent grid's row: React bubbles its events up to that
      // <tr> — a right-click on the backdrop opened the parent row's menu (Delete Row 1), a
      // double-click its Row Entry popup. Keep them inside; the backdrop itself shows no menu.
      onContextMenu={e => { e.stopPropagation(); if (e.target === e.currentTarget) e.preventDefault() }}
      onDoubleClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation()
        // Alt+O or Ctrl+Enter → Done (this dialog; a nested one handles its own keys first)
        if (isDoneKey(e) && !readonlyRef.current) { e.preventDefault(); handleDoneRef.current?.() }
        // Alt+P in a cell → paste its value into the same column of the other rows (Group Key: that group only)
        if (isPasteDownKey(e) && !readonlyRef.current) {
          const cell = gridCellOf(e.target as Element)
          if (cell) {
            e.preventDefault()
            ;(document.activeElement as HTMLElement | null)?.blur()
            const host = e.currentTarget as HTMLElement
            setTimeout(() => {
              // the cell's pending "final" commit (600ms after typing) was built before the paste —
              // it would write the old rows back over the pasted ones: drop it (the typed value is already in)
              clearTimeout((window as any).__setCellFinal)
              pasteSubColumn(cell.ri, cell.field)
              requestAnimationFrame(() => host.querySelector<HTMLElement>(`tr[data-rowindex="${cell.ri}"] td[data-field="${cell.field}"]`)
                ?.querySelector<HTMLElement>('input, select, [tabindex="0"]')?.focus())
            }, 60)
          }
        }
      }}
      style={{
        position: 'fixed', inset: 0, zIndex: sgZ,
        background: 'rgba(0,0,0,.5)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      {rowMenu && createPortal((() => {
        const ro = isDisabled || !!svc.rowOverrides?.[doc.name]?.[rowMenu.ri]?.readonly
        const items: { label: string; icon: string; on: () => void; enabled: boolean; danger?: boolean }[] = [
          ...(sgUsePopup ? [{ label: ro ? 'View Row' : 'Edit Row', icon: '✎', enabled: true, on: () => openSgRowForm(rowMenu.ri) }] : []),
          { label: 'Insert Row Above', icon: '↥', enabled: !!doc.allowNewRow && !isDisabled, on: () => addRow(rowMenu.ri) },
          { label: 'Insert Row Below', icon: '↧', enabled: !!doc.allowNewRow && !isDisabled, on: () => addRow(rowMenu.ri + 1 < rows.length ? rowMenu.ri + 1 : undefined) },
          { label: `Delete Row ${rowMenu.ri + 1}`, icon: '✕', enabled: !!doc.allowDelRow && !ro, danger: true, on: () => deleteRow(rowMenu.ri) },
        ]
        const W = 200
        const left = Math.max(8, Math.min(rowMenu.x, window.innerWidth - W - 8))
        const top = Math.max(8, Math.min(rowMenu.y, window.innerHeight - (items.length * 34 + 16)))
        return (
          <div role="menu" aria-label={`Row ${rowMenu.ri + 1}`} onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}
            style={{ position: 'fixed', left, top, width: W, zIndex: 10000, background: '#fff', border: '1px solid #e2e8f0',
              borderRadius: 8, boxShadow: '0 10px 28px rgba(15,23,42,.16)', padding: 4, fontFamily: 'var(--pf-font)' }}>
            {items.map(it => (
              <button key={it.label} role="menuitem" disabled={!it.enabled}
                onClick={() => { if (!it.enabled) return; setRowMenu(null); it.on() }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none',
                  background: 'transparent', borderRadius: 6, cursor: it.enabled ? 'pointer' : 'not-allowed', fontSize: 13,
                  color: !it.enabled ? '#cbd5e1' : it.danger ? '#dc2626' : '#0f172a' }}
                onMouseEnter={e => { if (it.enabled) e.currentTarget.style.background = it.danger ? '#fef2f2' : '#f1f5f9' }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
                <span style={{ width: 14, textAlign: 'center' }}>{it.icon}</span>{it.label}
              </button>
            ))}
          </div>
        )
      })(), document.body)}
      {sgRowForm && rows[sgRowForm.ri] && (() => {
        const ri = sgRowForm.ri
        const row = rows[ri]
        const rowOverride = svc.rowOverrides?.[doc.name]?.[ri]
        return (
          <RowEntryPopup
            title={`${resolvedCaption} — ${sgRowForm.isNew ? 'New Row' : `Row ${ri + 1}`}`}
            fields={visibleFields as any}
            captionOf={(f: any) => String(f.caption || f.name).replace(/~/g, ' ')}
            cols={rowEntryColsOf(doc, sgMobile)}
            width={Math.max(360, Number((doc as any).rowEntryWidth) || 720)}
            storeKey={`css-rowform:${svc.schema?.name ?? ''}:${doc.name}`}
            primary={primary}
            errors={sgRowFormErr}
            isNew={sgRowForm.isNew}
            canAddMore={!!doc.allowNewRow}
            zIndex={1300}
            focusKey={`${ri}:${sgRowForm.isNew}`}
            nav={(() => {
              const prev = sgRowFormStep(-1), next = sgRowFormStep(1)
              const canNew = !!doc.allowNewRow && !isDisabled && !sgRowForm.view
              return { pos: ri + 1, total: rows.length, canPrev: prev !== null, canNext: next !== null || canNew,
                nextIsNew: next === null && canNew, onPrev: () => goSgRowForm(-1), onNext: () => goSgRowForm(1) }
            })()}
            readOnly={sgRowForm.view}
            onCancel={cancelSgRowForm}
            onOk={okSgRowForm}
            renderField={(fld: any) => {
              const f = fld as IField
              const locked = sgRowForm.view || !!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)
              return (
                <SmartField
                  field={f}
                  value={f.fieldType === 'numeric' && row[f.name] != null && typeof row[f.name] !== 'object'
                    ? parseFloat(Number(row[f.name]).toFixed(f.fieldDecimal ?? 2)) : row[f.name]}
                  onChange={(name, val) => {
                    // same as the inline row: a quick commit while typing, the final one 600ms later
                    setCell(ri, name, val, false)
                    clearTimeout((window as any).__setCellFinal)
                    ;(window as any).__setCellFinal = setTimeout(() => { setCell(ri, name, val, true) }, 600)
                    if (sgRowFormErr[name]) setSgRowFormErr(p => { const { [name]: _x, ...rest } = p; return rest })
                  }}
                  disabled={!(f as any).allowSubButton && (isDisabled || locked)}
                  readOnly={(f as any).allowSubButton ? false : locked}
                  subReadonly={sgRowForm.view}   // read-only popup → its nested pop grid opens read-only
                  appName={svc.appName}
                  formValues={svc.values}
                  appVars={svc.appVars}
                  rowData={{ ...(rowData ?? {}), ...row }}
                  parentDoc={doc}
                  rowIdx={ri}
                />
              )
            }}
          />
        )
      })()}
      <div ref={dialogRef} style={{
        background: '#fff', borderRadius: 8,
        width: (doc as any)?.width && (doc as any).width > 50 ? Math.min((doc as any).width, window.innerWidth - 16) : '82vw',
        maxWidth: 'calc(100vw - 16px)', minWidth: 400,
        height: (doc as any)?.height && (doc as any).height > 50 ? Math.min((doc as any).height + 120, window.innerHeight - 16) : undefined,
        maxHeight: 'calc(100vh - 16px)', minHeight: 200,
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 32px 80px rgba(0,0,0,.3)', overflow: 'hidden',
        animation: dragPos ? 'none' : 'cssSubGridIn .15s ease',
        position: dragPos ? 'fixed' : 'relative',
        left: dragPos ? dragPos.x : undefined,
        top: dragPos ? dragPos.y : undefined,
        resize: 'both',
        // Apply DC-level styles from designer (e.g. width, background)
        ...(() => {
          try {
            const s = doc?.styles
            if (!s) return {}
            return typeof s === 'string' ? JSON.parse(s) : s
          } catch { return {} }
        })(),
      }}>

        {/* ── Title bar — drag handle ── */}
        <div
          onMouseDown={handleDragMouseDown}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 16px', background: primary, flexShrink: 0,
            cursor: 'move', userSelect: 'none',
          }}
        >
          <span style={{ fontWeight: 700, fontSize: 14, color: '#fff', letterSpacing: '.02em' }}>
            {resolvedCaption}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {!isDisabled && doc.allowNewRow && (
              <button onClick={addRow} style={{
                padding: '4px 14px', borderRadius: 5,
                border: '1px solid rgba(255,255,255,.5)',
                background: 'rgba(255,255,255,.15)', color: '#fff',
                fontSize: 12, fontWeight: 600, cursor: 'pointer',
              }}>+ Add Row</button>
            )}

            <button onClick={onClose} style={{
              background: '#e53e3e', border: 'none', borderRadius: 4,
              width: 28, height: 28, cursor: 'pointer', color: '#fff',
              fontSize: 16, fontWeight: 700, display: 'flex',
              alignItems: 'center', justifyContent: 'center', lineHeight: 1,
            }}
              onMouseEnter={e => e.currentTarget.style.background = '#c53030'}
              onMouseLeave={e => e.currentTarget.style.background = '#e53e3e'}
            >✕</button>
          </div>
        </div>

        {/* ── Table (mirrors GridDocumentView table) ── */}
        <div style={{ flex: 1, overflowY: 'auto', overflowX: 'auto', maxHeight: (doc as any)?.height && (doc as any).height > 50 ? (doc as any).height : undefined }}>
          {/* fixed layout + colgroup (like the main grid) so a dragged column width is the width shown */}
          <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed',
            ...(() => {
              const sum = [sgColWidths.__sno ?? 36, ...visibleFields.map(f => getSgColWidth(f)), !isDisabled && doc.allowDelRow ? (sgColWidths.__del ?? 36) : 0].reduce((a, b) => a + b, 0)
              return Object.keys(sgColWidths).length ? { width: sum, minWidth: sum } : { width: '100%', minWidth: sum }
            })() }}>
            <colgroup>
              <col style={{ width: sgColWidths.__sno ?? 36 }} />
              {visibleFields.map(f => <col key={f.name} style={{ width: getSgColWidth(f) }} />)}
              {!isDisabled && doc.allowDelRow && <col style={{ width: sgColWidths.__del ?? 36 }} />}
            </colgroup>
            <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
              <tr>
                <th data-sgcol="__sno" style={{ ...makeSgTh(primary), width: 36, minWidth: 36, textAlign: 'center' }}>S No</th>
                {visibleFields.map(f => {
                  const cw = getSgColWidth(f)
                  return (
                  <th key={f.name} data-sgcol={f.name} style={{
                    ...makeSgTh(primary),
                    width: cw, minWidth: cw,
                    textAlign: f.fieldType === 'numeric' ? 'right' : 'left',
                    position: 'relative',
                  }}>
                    {ctx?.fieldOverrides?.[f.name]?.caption ?? f.caption ?? f.name}
                    {!f.allowEmpty && <span style={{ color: '#fde68a', marginLeft: 2 }}>*</span>}
                    <SgResizeHandle onStart={(x, th) => onSgColResizeStart(f.name, x, cw, th)} />
                  </th>
                  )
                })}
                {!isDisabled && doc.allowDelRow && (
                  <th data-sgcol="__del" style={{ ...makeSgTh(primary), width: 36, minWidth: 36, textAlign: 'center' }} />
                )}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={visibleFields.length + 2}
                    style={{ padding: '20px', textAlign: 'center',
                      color: '#6b7280', fontStyle: 'italic', fontSize: 12 }}>
                    No rows — click + Add Row
                  </td>
                </tr>
              ) : rows.map((row, ri) => {
                const rowOverride = svc.rowOverrides?.[doc.name]?.[ri]
                const rowReadonly = isDisabled || (rowOverride?.readonly ?? false)
                const rowStyle    = rowOverride?.style ?? {}
                return (
                  <tr key={ri} data-rowindex={ri}
                    onClick={e => {
                      if (!rowReadonly) { setActiveRow(ri); svc.setActiveRowIndex(doc.name, ri) }
                      // mobile view: a tap opens the row in the Row Entry popup (read-only row → read-only view)
                      if (sgMobile && !(e.target as HTMLElement).closest?.('button, a, input, select, textarea')) openSgRowForm(ri)
                    }}
                    onDoubleClick={() => { if (sgUsePopup) openSgRowForm(ri) }}   // a read-only row opens read-only
                    onContextMenu={e => {
                      // nothing this grid allows → keep the browser's own menu (Row Entry popup → View Row)
                      if ((isDisabled && !sgUsePopup) || (!doc.allowNewRow && !doc.allowDelRow && !sgUsePopup)) return
                      e.preventDefault(); e.stopPropagation()
                      setRowMenu({ x: e.clientX, y: e.clientY, ri })
                    }}
                    onKeyDown={e => {
                      if (e.key !== 'Tab' || e.shiftKey || rowReadonly || activeRow !== ri) return
                      const focusable = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
                        'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.sgrid-del-btn)'
                      ))
                      const last = focusable[focusable.length - 1]
                      if (last && (last === document.activeElement || last.contains(document.activeElement))) {
                        e.preventDefault()
                        const nextRi = ri + 1
                        if (nextRi < rows.length) {
                          // Move to next row and focus its first input
                          setActiveRow(nextRi)
                          svc.setActiveRowIndex(doc.name, nextRi)
                          // Double rAF: first renders next row as active (with inputs), second focuses
                          const tbody = (e.currentTarget as HTMLElement).parentElement
                          requestAnimationFrame(() => requestAnimationFrame(() => {
                            const nextTr = tbody?.querySelectorAll<HTMLElement>('tr')[nextRi]
                            const firstInput = nextTr?.querySelector<HTMLElement>(
                              'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.sgrid-del-btn)'
                            )
                            firstInput?.focus()
                            if (firstInput?.tagName === 'INPUT') (firstInput as HTMLInputElement).select()
                          }))
                        } else if (doc.allowNewRow) {
                          addRow(undefined, false)   // Tab keeps typing in the grid (no popup)
                        } else {
                          // Last row, no new row allowed — focus Done button
                          requestAnimationFrame(() => doneBtnRef.current?.focus())
                        }
                      }
                    }}
                    style={{
                      background: ri % 2 === 0 ? 'transparent' : 'rgba(255,255,255,.02)',
                      borderBottom: '1px solid #e5e7eb',
                      cursor: rowReadonly ? 'default' : 'pointer',
                      outline: activeRow === ri ? `2px solid ${primary}20` : 'none',
                      outlineOffset: -1,
                      ...rowStyle,
                    }}
                  >
                    <td style={{ padding: '2px 8px', textAlign: 'center', fontSize: 11,
                      color: '#6b7280', fontFamily: 'var(--mono)',
                      width: 12, minWidth: 12, borderRight: '1px solid #e5e7eb' }}>
                      {sgUsePopup
                        ? <button type="button" title={rowReadonly ? 'View row — read only (double-click the row)' : 'Edit row (double-click the row)'}
                            aria-label={rowReadonly ? `View row ${ri + 1} (read only)` : `Edit row ${ri + 1}`}
                            onClick={e => { e.stopPropagation(); openSgRowForm(ri) }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, border: 'none', background: 'transparent', cursor: 'pointer',
                              padding: 0, font: 'inherit', color: 'inherit', whiteSpace: 'nowrap' }}>
                            {ri + 1}<span style={{ color: primary, fontSize: 11 }}>✎</span>
                          </button>
                        : ri + 1}
                    </td>

                    {visibleFields.map(f => (
                      <td key={f.name} data-field={f.name} style={{ padding: '2px 4px', borderRight: '1px solid #e5e7eb', overflow: (f as any).allowSubButton ? 'visible' : 'hidden' }}>
                        {/* sub-button fields (e.g. fplan dc5 "Yarn Dye / LF" → dc7) always keep their ▦ icon —
                            same rule as the main grid, so a read-only form can still open the nested grid */}
                        {!(f as any).allowSubButton && (rowReadonly || activeRow !== ri || sgPopupOnly) ? (
                          // ── Readonly display (inactive row) ──────────────
                          <FieldHint field={f} rowData={row} formValues={(svc as any).values} appVars={(svc as any).appVars}>
                          <span
                            title={(() => { const rv = row[f.name]; return rv != null && rv !== '' ? ((f.fieldType === 'date' || f.fieldType === 'datetime') ? subGridDateText(rv, f) : typeof rv === 'object' && 'label' in rv ? String((rv as any).label ?? '') : String(rv)) : undefined })()}
                            style={{
                              padding: '4px 8px', fontSize: 12, display: 'block',
                              width: '100%', boxSizing: 'border-box' as any,
                              color: (f.readonly || rowReadonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)) ? 'var(--pf-ro-fg, #374151)' : '#111',
                              fontWeight: (f.readonly || rowReadonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)) ? 500 : 400,
                              background: (f.readonly || rowReadonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)) ? 'var(--pf-ro-bg, #e8edf5)' : 'transparent',
                              textAlign: f.fieldType === 'numeric' ? 'right' : 'left',
                              minHeight: 28, lineHeight: '20px',
                              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            }}>
                            {(() => {
                              const raw = row[f.name]
                              if (f.fieldType === 'numeric' && raw != null && typeof raw !== 'object') {   // a numeric Select (FK id) shows its label below
                                const _n = Number(raw), _dec = f.fieldDecimal ?? 2
                                return (f as any).applyComma !== false
                                  ? _n.toLocaleString('en-IN', { minimumFractionDigits: _dec, maximumFractionDigits: _dec, useGrouping: true })
                                  : _n.toFixed(_dec)
                              }
                              if (f.fieldType === 'binary')
                                return raw === true || raw === 1 || raw === 'true' || raw === 'T' || raw === 'Y' ? '✓' : '✗'
                              // date / datetime / time: DD/MM/YYYY like the grid (not the ISO "2026-10-10T18:30:00.000Z")
                              if ((f.fieldType === 'date' || f.fieldType === 'datetime') && raw != null && raw !== '') return subGridDateText(raw, f)
                              if (raw != null && raw !== '') {
                                if (typeof raw === 'object' && 'label' in raw) return raw.label ?? raw.value ?? ''
                                const opts = ctx?.fieldOptions?.[f.name] ?? []
                                // For expr fields with no sql (plain text result) → show raw string
                                if (f.exprMode === 'expr' && !f.sql?.sql?.trim() && !(f.selectMode === 'list' && (f.listValue?.trim() || f.listConfig?.listValue?.length))) return String(raw)
                                const match = opts.find((o: any) => String(o.value) === String(raw) || String(o.label) === String(raw))
                                if (match) return match.label
                              }
                              return raw != null && raw !== '' ? String(raw) : ''
                            })()}
                          </span>
                          </FieldHint>
                        ) : (
                          // ── Editable SmartField (active row) ────────────
                          <SmartField
                            field={f}
                            value={
                              f.fieldType === 'numeric' && row[f.name] != null && typeof row[f.name] !== 'object'   // numeric Select keeps its option object
                                ? parseFloat(Number(row[f.name]).toFixed(f.fieldDecimal ?? 2))
                                : row[f.name]
                            }
                            onChange={(name, val) => {
                              // read-only form / row: a sub-button field only opens its grid, its value stays
                              if ((f as any).allowSubButton && rowReadonly) return
                              // isFinal=false during typing — skips sibling row re-eval.
                              // isFinal=true fires after 600ms idle so sibling rows update
                              // once with the final value (e.g. "35" not intermediate "3").
                              setCell(ri, name, val, false)
                              clearTimeout((window as any).__setCellFinal)
                              ;(window as any).__setCellFinal = setTimeout(() => {
                                setCell(ri, name, val, true)
                              }, 600)
                            }}
                            disabled={!(f as any).allowSubButton && (isDisabled || !!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false))}
                            readOnly={(f as any).allowSubButton ? false : (!!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false))}
                            // carries down a level: a sub grid opened from a locked
                            // row of THIS dialog is read-only too
                            subReadonly={rowReadonly}
                            appName={svc.appName}
                            formValues={svc.values}
                            appVars={svc.appVars}
                            rowData={{
                              // Parent grid row (dc2) provides params like dimfor, alie
                              // that come from the row which opened this pop-grid dialog.
                              // Pop-grid row (dc5) overrides on top for any dc5-specific params.
                              ...(rowData ?? {}),
                              ...row,
                            }}
                            parentDoc={doc}
                            borderless
                            rowIdx={ri}

                          />
                        )}
                      </td>
                    ))}

                    {!isDisabled && doc.allowDelRow && (
                      <td style={{ padding: '2px 4px', textAlign: 'center' }}>
                        <button
                          className="sgrid-del-btn"
                          onClick={() => deleteRow(ri)}
                          tabIndex={-1}
                          style={{ background: 'none', border: 'none', cursor: 'pointer',
                            color: '#6b7280', fontSize: 14, lineHeight: 1 }}
                          onMouseEnter={e => (e.currentTarget as HTMLElement).style.color = '#b91c1c'}
                          onMouseLeave={e => (e.currentTarget as HTMLElement).style.color = '#6b7280'}
                        >✕</button>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>

            {/* ── Footer totals ── */}
            {(doc.showTotal || visibleFields.some(f => f.displayTotal)) && rows.length > 0 && (
              <SubGridFooter
                fields={visibleFields}
                rows={rows}
                showDeleteCol={!isDisabled && !!doc.allowDelRow}
                colWidths={sgColWidths}
              />
            )}
          </table>
        </div>

        {/* ── Done / footer bar ── */}
        {(() => {
          // doc is cast to `any` so runtime JSON keys from css-dev are read directly.
          const docAny = doc as any

          // Build footerTotals: sum of each pop-grid column for popOkControl scope
          const footerTotals: Record<string, number> = {}
          if (rows.length > 0) {
            for (const key of Object.keys(rows[0])) {
              footerTotals[key] = rows.reduce((s: number, r: any) => s + (Number(r[key]) || 0), 0)
            }
          }

          // Expose handleDone via ref so Alt+O shortcut can trigger it
          const handleDone = () => {
            try {
              // 1. Validate each row's required fields
              for (let ri = 0; ri < rows.length; ri++) {
                const row = rows[ri]
                for (const f of visibleFields) {
                  if (f.allowEmpty) continue
                  const val = row[f.name]
                  const isEmpty =
                    val === null || val === undefined || val === '' ||
                    (f.fieldType === 'numeric' && Number(val) === 0) ||
                    (f.modeOfEntry === 'Select' && !val)
                  if (isEmpty) {
                    setOkError(`${f.caption || f.name} is required in row ${ri + 1}`)
                    return
                  }
                }
              }

              // 2. Evaluate popOkControl — only when there are rows to validate.
              // If the grid is empty (rows.length === 0) the expression often
              // references row-level fields (e.g. "per") that are undefined with
              // no row context, causing ReferenceError. An empty popgrid has
              // nothing to validate, so skip the check entirely.
              const okExpr: string | undefined = docAny.popOkControl
              if (okExpr?.trim() && rows.length > 0) {
                const result = evalDCExpr(okExpr, svc.values, { ...(rowData ?? {}), ...footerTotals }, rows)
                if (result !== true && result !== 1) {
                  setOkError(typeof result === 'string' && result.trim() ? result : 'Validation failed')
                  return
                }
              }

              // 3. popFooter setback — delegate to CSSSelect via onSetback callback.
              // Do NOT call svc.setGridRows for the parent table here: doing so from
              // inside SubGridDialog wipes dc5 rows from FormService state.
              const footerExpr: string = (docAny.popFooter ?? '').trim()
              if (footerExpr && onSetback && parentRowIdx != null) {
                const updates: Record<string, any> = {}
                // Split by ',' but only at depth=0 (ignore commas inside parentheses/quotes)
                const splitFooterPairs = (expr: string): string[] => {
                  const parts: string[] = []; let cur = '', depth = 0, inStr = false, strCh = ''
                  for (let i = 0; i < expr.length; i++) {
                    const ch = expr[i]
                    if (inStr) { cur += ch; if (ch === strCh && expr[i-1] !== '\\') inStr = false }
                    else if (ch === '"' || ch === "'") { inStr = true; strCh = ch; cur += ch }
                    else if (ch === '(') { depth++; cur += ch }
                    else if (ch === ')') { depth--; cur += ch }
                    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = '' }
                    else cur += ch
                  }
                  if (cur.trim()) parts.push(cur.trim())
                  return parts
                }
                for (const pair of splitFooterPairs(footerExpr)) {
                  const eqIdx = pair.indexOf('=')
                  if (eqIdx < 0) continue
                  const target = pair.slice(0, eqIdx).trim()
                  const source = pair.slice(eqIdx + 1).trim()
                  if (!target || !source) continue
                  // First try direct key lookup (e.g. combopqty → footerTotals.combopqty)
                  // If not found, evaluate as expression (e.g. delimiter(gcombo))
                  let val: any = footerTotals[source]
                  if (val === undefined) {
                    try {
                      val = evalDCExpr(source, svc.values, { ...(rowData ?? {}), ...footerTotals }, rows)
                    } catch { val = undefined }
                  }
                  if (val !== undefined) updates[target] = val
                }
                if (Object.keys(updates).length > 0) onSetback(updates, parentRowIdx)
              }

              setOkError('')
              // Use onDone (not onClose) so snapshot is NOT restored
              if (onDone) onDone(); else onClose()
            } catch (err: any) {
              setOkError(err?.message ?? 'Validation failed')
            }
          }
          handleDoneRef.current = handleDone  // assign after definition so Alt+O can call it
          return (
            <div style={{ flexShrink: 0 }}>
              {okError && (
                <div style={{
                  padding: '6px 16px', background: '#fff3cd',
                  borderTop: '1px solid #f59e0b',
                  fontSize: 11, color: '#92400e', fontWeight: 600,
                }}>
                  ⚠ {okError}
                </div>
              )}
              <div style={{
                padding: '10px 16px', borderTop: '1px solid #e5e7eb',
                background: '#f9fafb', display: 'flex',
                justifyContent: 'space-between', alignItems: 'center',
              }}>
                <span style={{ fontSize: 12, color: '#9ca3af' }}>
                  {rows.length} row{rows.length !== 1 ? 's' : ''}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  {onRefresh && (
                    <button onClick={onRefresh} style={{
                      padding: '7px 16px', borderRadius: 6, border: '1px solid #d1d5db',
                      background: '#fff', color: '#374151', fontSize: 13,
                      fontWeight: 600, cursor: 'pointer',
                    }}
                      onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
                      onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                    >↺ Refresh</button>
                  )}
                  {onClear && (
                    <button onClick={onClear} style={{
                      padding: '7px 16px', borderRadius: 6, border: '1px solid #fca5a5',
                      background: '#fff', color: '#dc2626', fontSize: 13,
                      fontWeight: 600, cursor: 'pointer',
                    }}
                      onMouseEnter={e => e.currentTarget.style.background = '#fef2f2'}
                      onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                    >✕ Clear</button>
                  )}
                  {onDone && <button ref={doneBtnRef} onClick={handleDone} title={isDisabled ? 'Done' : 'Done — Alt+O or Ctrl+Enter'} style={{
                    padding: '7px 28px', borderRadius: 6, border: 'none',
                    background: primary, color: '#fff', fontSize: 13,
                    fontWeight: 700, cursor: 'pointer', letterSpacing: '.02em',
                  }}
                    onMouseEnter={e => e.currentTarget.style.opacity = '0.9'}
                    onMouseLeave={e => e.currentTarget.style.opacity = '1'}
                  >Done{!isDisabled && <span style={{ fontSize: 10, fontWeight: 500, opacity: .75, marginLeft: 4 }}>Alt+O</span>}</button>}
                </div>
              </div>
            </div>
          )
        })()}
      </div>
      <style>{`@keyframes cssSubGridIn { from { opacity:0; transform:scale(.95) translateY(-10px) } to { opacity:1; transform:scale(1) translateY(0) } }`}</style>
    </div>
  )
}

// ── SubGridFooter — mirrors GridFooter in GridDocumentView ────────────────────
function SubGridFooter({ fields, rows, showDeleteCol, colWidths }: {
  fields: IField[]; rows: any[]; showDeleteCol?: boolean; colWidths?: Record<string,number>
}) {
  const primary = getPrimary()
  const getW = (f: IField): number => colWidths?.[f.name] ?? sgColWidthPx(f.colWith)
  const hasTotals = fields.some(f => f.displayTotal || f.grandTotal)
  if (!hasTotals) return null
  return (
    <tfoot>
      <tr style={{ background: '#f0f4ff', borderTop: `2px solid ${primary}33` }}>
        <td style={{ width: 36, minWidth: 36, padding: '4px 8px', fontSize: 11,
          fontWeight: 700, color: primary, textAlign: 'center',
          borderTop: `2px solid ${primary}33` }}>Σ</td>
        {fields.map(f => {
          const showTotal = f.displayTotal || f.grandTotal
          if (!showTotal || f.fieldType !== 'numeric') {
            return <td key={f.name} style={{ width: getW(f),
              padding: '4px 8px', borderTop: `2px solid ${primary}33` }} />
          }
          const total    = rows.reduce((s, r) => s + (Number(r[f.name]) || 0), 0)
          const decimals = f.fieldDecimal ?? 2
          return (
            <td key={f.name} style={{
              width: getW(f), padding: '4px 8px',
              textAlign: 'right', fontSize: 12, fontWeight: 700,
              color: primary, fontFamily: 'var(--mono)',
              borderTop: `2px solid ${primary}33`,
            }}>
              {(f as any).applyComma !== false
                ? total.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true })
                : total.toFixed(decimals)}
            </td>
          )
        })}
        {showDeleteCol && <td style={{ width: 36, minWidth: 36, borderTop: `2px solid ${primary}33` }} />}
      </tr>
    </tfoot>
  )
}

// ── CSSSelect — unified multi-column virtualized select ──────────────────────
// Replaces both SelectInput and SearchableSelect.
// • Single-column static list  → plain styled <select>
// • SQL multi-column reference → virtualized dropdown with:
//     - resizable columns, sticky header, keyboard nav (↑↓ Enter)
//     - search bar filtering across displayField + searchFields
//     - Add / Edit / Reload footer buttons (when sourceFieldTSID is set)
//     - corner drag resize for popup height/width

const MIN_COL_W   = 60
const DEF_LBL_W   = 260
const DEF_COL_W   = 140
const ROW_H       = 32
const HDR_H       = 32
const FOOTER_H    = 32
const LIST_H_INIT = 240

// ── parseDisplayCaptions — "statename~State Name,statecode~State Code" → Map
function parseDisplayCaptions(raw: string): Map<string, string> {
  const m = new Map<string, string>()
  if (!raw) return m
  raw.split(',').forEach(part => {
    const [k, v] = part.split('~')
    if (k && v) m.set(k.trim().toUpperCase(), v.trim())
  })
  return m
}

// ── ResizeHandle — column divider drag
function ResizeHandle({ col, onResize }: { col: string; onResize: (col: string, d: number) => void }) {
  const startX = useRef(0)
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    startX.current = e.clientX
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: MouseEvent) => { onResize(col, ev.clientX - startX.current); startX.current = ev.clientX }
    const onUp = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  return (
    <div onMouseDown={onMouseDown} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 8, cursor: 'col-resize', zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ width: 2, height: '55%', background: '#d0d5dd', borderRadius: 1 }} />
    </div>
  )
}

export function CSSSelect({ field, value, onChange, disabled, readOnly, subReadonly, options = [], loading, onReload, rowData, parentDoc, rowIdx, onFocusEvent, onBlurEvent, validationError, onLiveSearch, liveSearch: liveSearchOn, liveLoadedTerm, controlStyles }: FieldProps & {
  options?: OptionType[]; loading?: boolean; onReload?: () => void
  onLiveSearch?: (term: string) => void; liveSearch?: boolean; liveLoadedTerm?: string
}) {
  const primary   = getPrimary()
  const { error: localError, onBlur } = useFieldValidation(field, value)
  const error = validationError || localError
  // isRO: readOnly = form-level read-pretty (passed from SmartField)
  //       disabled = SmartField's effectiveReadonly (schema + script override + dc override)
  // Do NOT re-read field.readonly here — SmartField already bakes it into disabled,
  // and reading it directly would bypass script overrides (e.g. branch.readonly = false
  // on a field that has schema readonly=true would still show as readonly).
  //       subReadonly = the grid row that owns this field is locked. A field
  //       carrying a sub button is handed disabled=false / readOnly=false on
  //       purpose, so the button stays usable — which left the SELECT ITSELF
  //       editable on a locked row. subReadonly closes the control while the
  //       sub button, rendered outside this flag, still opens for viewing.
  const isRO = readOnly || disabled || !!subReadonly

  // Auto-select is handled by SmartField (the only caller of CSSSelect) via
  // handleProgrammaticChange — removed the duplicate call here that used to race
  // against it with the raw onChange prop (a user-driven change path), which could
  // cause inconsistent state when both fired in the same commit for fields with
  // exactly one autoSelect option (e.g. tdssection after natofpay resolves).

  // ── Sub-button (pop grid) ─────────────────────────────────────────────────
  const allowSubButton = !!(field as any).allowSubButton
  const popDCName      = (field as any).popDCName || ''
  // Safe context access — CSSSelect may render outside FormServiceProvider
  const _formSvc       = useContext(FormServiceContext)
  const _isFormRO = isRO || !!(_formSvc as any)?.readonly
  // What the SUB GRID should obey. A read-only parent row must carry into the
  // dialog it opens, otherwise Row Validation locks the row but not its detail.
  const _subRO = _isFormRO || !!subReadonly
  const popDoc         = _formSvc?.schema?.documents?.find(d => d.name === popDCName) as any
  const autoOpen       = !!popDoc?.asAutoOpen

  // ── Determine if we use the multi-column popup ───────────────────────────
  const displayFields: string[] = (field.sql?.displayField ?? []).map((c: string) => c.toUpperCase())
  const searchFields:  string[] = (field.sql?.searchFields ?? []).map((c: string) => c.toUpperCase())
  const captionMap = parseDisplayCaptions(field.sql?.dispalyCaption ?? '')
  const isMultiCol  = true
  const isMultiColtr = displayFields.length > 1 && field.selectMode === 'sql'

  // ── State ────────────────────────────────────────────────────────────────
  const [open, setOpen]           = useState(false)
  const [search, setSearch]       = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {}
    const dc = (field.sql?.displayField ?? []).map((c: string) => c.toUpperCase())
    if (dc.length) dc.forEach((c: string) => { init[c] = DEF_COL_W })
    else init['label'] = DEF_LBL_W
    return init
  })
  const [popW, setPopW]           = useState(() => field.sql?.popUpwidth ? Math.max(field.sql.popUpwidth, 280) : 0)
  const [popH, setPopH]           = useState(LIST_H_INIT)
  const [openSub, setOpenSub]     = useState(false)
  const [popOpenError, setPopOpenError] = useState<string>('')
  const [dropPos, setDropPos]     = useState<{ top: number; left: number; width: number; showAbove?: boolean } | null>(null)
  const [focused, setFocused]     = useState(false)
  const [linkedDialog, setLinkedDialog] = useState<{ tsId: string; recId?: any } | null>(null)
  const [linkedPage,   setLinkedPage]   = useState<any>(null)
  const [linkedLoading,setLinkedLoading]= useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef     = useRef<HTMLInputElement>(null)

  // Focus search input when dropdown opens — using useEffect instead of autoFocus
  // to avoid browser native autoFocus stealing focus from other form elements
  useEffect(() => {
    if (open && field.allowSearch !== false) {
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [open])
  const listRef      = useRef<HTMLDivElement>(null)
  const portalRef    = useRef<HTMLDivElement>(null)

  // ── popOpenControl validation ─────────────────────────────────────────────
  // Reads the open-validation expression from popDoc.
  // popDoc is cast as `any` so runtime JSON keys (saved by css-dev) are read
  // directly regardless of whether TypeScript's IDocument was updated yet.
  // Evaluates against: parent grid rowData fields + form values.
  // true → open; string → show as error banner, block open.
  const subBtnRef = useRef<HTMLDivElement>(null)
  const popRowsSnapshotRef = useRef<any[] | null>(null)
  // _popEventParentRow is a single global on FormService. Remember what it was
  // before this dialog opened and put it back on close/Done — otherwise the dc7
  // (dc5-row) context stayed behind and later dc5 re-evaluations used dc2 row 2's
  // finfab for dc2 row 1's dc5 rows (kgs 250 → 350).
  const prevParentRowRef = useRef<Record<string, any> | null>(null)
  const restoreParentRow = useCallback(() => {
    if (_formSvc && prevParentRowRef.current !== null) {
      ;(_formSvc as any)._popEventParentRow = prevParentRowRef.current
      prevParentRowRef.current = null
    }
  }, [_formSvc])

  // Load linked form when dialog opens
  useEffect(() => {
    if (!linkedDialog) { setLinkedPage(null); return }
    setLinkedLoading(true)
    appService.loadPage(linkedDialog.tsId, 'screen')
      .then((p: any) => setLinkedPage(p))
      .catch(() => setLinkedPage(null))
      .finally(() => setLinkedLoading(false))
  }, [linkedDialog?.tsId])

  const handleOpenSub = useCallback(() => {
    // Store parent row so nested pop-grid expr fields can reference parent values
    if (_formSvc && rowData) {
      if (prevParentRowRef.current === null) {
        prevParentRowRef.current = { ...(((_formSvc as any)._popEventParentRow) ?? {}) }
      }
      const parentRowFlat: Record<string, any> = {}
      for (const [k, v] of Object.entries(rowData)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
          parentRowFlat[k]       = (v as any).label ?? (v as any).value
          parentRowFlat[`_${k}`] = (v as any).value
        } else {
          parentRowFlat[k] = v
        }
      }
      ;(_formSvc as any)._popEventParentRow = parentRowFlat
    }

    // 1. popOpenControl validation
    const openExpr: string | undefined = popDoc?.popOpenControl
    if (openExpr?.trim()) {
      const result = evalDCExpr(openExpr, _formSvc?.values ?? {}, rowData ?? {})
      if (result !== true && result !== 1) {
        setPopOpenError(typeof result === 'string' && result.trim() ? result : 'Validation failed')
        return
      }
    }
    setPopOpenError('')

    // Fire popevents.onClick always on explicit click (user intent)
    // autoFill fires only when no rows exist (init-only)
    if (_formSvc && field && (field as any).popevents?.onClick) {
      setTimeout(() => {
        ;(_formSvc as any).firePopEvent?.(field.name, 'onClick', rowIdx)
      }, 80)
    }

    setOpenSub(true)
  }, [popDoc, rowData, _formSvc, field, rowIdx])

  // ── asAutoOpen — open SubGridDialog when user explicitly activates a row ────
  // Reacts to FormService._autoOpenSignal (set via triggerAutoOpen + notify()).
  // ── asAutoOpen — runs after every render, gated by seq ref ─────────────────
  // No deps array = runs after every render. Each notify() causes a re-render.
  // _lastAutoOpenSeq ref prevents the same signal from firing twice.
  const _lastAutoOpenSeq = useRef(-1)
  useEffect(() => {
    if (!autoOpen || !popDCName || !_formSvc || rowIdx === undefined) return
    const signal = (_formSvc as any)._autoOpenSignal
    if (!signal || signal.seq <= _lastAutoOpenSeq.current) return
    const parentDcName = _formSvc.schema?.documents?.find((d: any) =>
      d.fields?.some((f: any) => f.popDCName === popDCName)
    )?.name
    if (signal.dcName !== parentDcName || signal.rowIdx !== rowIdx) return
    const popDocSchema = _formSvc.schema?.documents?.find((d: any) => d.name === popDCName)
    const popTbl: string | undefined = (popDocSchema as any)?.tableName
    if (!popTbl) return
    // popOpenControl — retry on every render until it passes
    const openExpr: string | undefined = (popDocSchema as any)?.popOpenControl
    if (openExpr?.trim()) {
      const result = evalDCExpr(openExpr, _formSvc.values ?? {}, rowData ?? {})
      if (result !== true && result !== 1) return  // not ready — retry next render
    }
    const subNoField = `subno${popDCName}`
    const subKeyField = parentDcName ? `subkey${parentDcName}` : undefined
    const subKeyValue = subKeyField ? rowData?.[subKeyField] : undefined
    const popRows: any[] = _formSvc.values[popTbl] ?? []
    const hasRows = subKeyValue != null
      ? popRows.some((r: any) => r[subNoField] === subKeyValue)
      : popRows.length > 0
    _lastAutoOpenSeq.current = signal.seq  // consume
    if (!hasRows) {
      setOpenSub(true)
      // Delay autoFill so SubGridDialog mounts first and registers _fillHandlers
      setTimeout(() => {
        ;(_formSvc as any).firePopEvent?.(field.name, 'autoFill', rowIdx)
      }, 80)
    }
  })  // intentionally no deps — runs every render, seq ref prevents double-fire

  // ── popFooter setback — runs in CSSSelect context (not SubGridDialog) ─────
  // Called by SubGridDialog.handleDone with field→value updates for the parent row.
  // Updating the parent table here (not inside SubGridDialog) prevents
  // svc.setGridRows from wiping dc5 rows out of FormService state.
  // ── handleClose — called by ✕ button (cancel, no Done) ──────────────────
  // Restores pop-grid rows to the snapshot taken when dialog opened,
  // discarding any changes (including failed Done validations).
  const handleClose = useCallback(() => {
    if (_formSvc && popDCName) {
      const popDocSchema = _formSvc.schema?.documents?.find((d: any) => d.name === popDCName)
      const popTbl: string | undefined = (popDocSchema as any)?.tableName
      if (popTbl) {
        // Restore to snapshot captured on open — rolls back any edits or failed Done attempts
        const snapshot = popRowsSnapshotRef.current
        if (snapshot !== null) {
          _formSvc.setGridRows(popTbl, snapshot)
        }
      }
    }
    restoreParentRow()
    setOpenSub(false)
    // Fire OnFieldExit now that the sub-dialog has closed — it was suppressed
    // while openSub was true to prevent premature firing when focus left the
    // trigger div to enter the dialog (which renders outside containerRef via portal).
    setTimeout(() => { onBlurEvent?.() }, 0)
    // Focus the sub-button (not the trigger) so Tab order continues from here
    // without triggering the dropdown open via trigger's onFocus handler
    setTimeout(() => {
      const btn = subBtnRef.current
      if (btn) { btn.focus({ preventScroll: true }) }
    }, 30)
  }, [_formSvc, popDCName, parentDoc, rowData, onBlurEvent, restoreParentRow])

  const handleSetback = useCallback((updates: Record<string, any>, pIdx: number) => {
    if (!_formSvc || !parentDoc) return
    const tname = parentDoc.tableName
    const parentRows: any[] = [...(_formSvc.values[tname] ?? [])]
    if (pIdx < 0 || pIdx >= parentRows.length) return
    parentRows[pIdx] = { ...parentRows[pIdx], ...updates }
    _formSvc.setGridRows(tname, parentRows)
  }, [_formSvc, parentDoc])

  // ── Columns ──────────────────────────────────────────────────────────────
  const allCols = useMemo(() => {
    if (!displayFields.length || !options.length) return []
    const rowKeys = Object.keys(options[0]).map(k => k.toUpperCase())
    return displayFields.filter(c => rowKeys.includes(c))
  }, [displayFields.join(','), options.length])

  // Effective columns: use allCols if multi-col, else just ['label']
  const cols = isMultiCol && allCols.length ? allCols : ['label']

  useEffect(() => {
    setColWidths(prev => {
      const next: Record<string, number> = {}
      cols.forEach(c => { next[c] = prev[c] ?? (c === 'label' ? DEF_LBL_W : DEF_COL_W) })
      return next
    })
  }, [cols.join(',')])

  const GAP = 4
  const PAD = 8
  const totalW = useMemo(() =>
    cols.reduce((s, c) => s + (colWidths[c] ?? (c === 'label' ? DEF_LBL_W : DEF_COL_W)), 0) + GAP * (cols.length - 1) + PAD * 2
  , [cols, colWidths])

  const effW = popW > 0 ? popW : Math.max(totalW, cols.length === 1 ? 360 : 300)

  // ── Resolved display label for the trigger ───────────────────────────────
  const storedPrimitive = (value && typeof value === 'object' && 'value' in value) ? value.value : value
  const selectedOpt     = options.find(o => String(o.value) === String(storedPrimitive ?? ''))

  const displayLabel = (() => {
    if (!selectedOpt) {
      // Fill Grid stores {value: FK, label} before this row's SQL options finish
      // loading (e.g. taxpar needs :taxtype). The non-active row span shows
      // value.label, but the active-row select showed "— Select —" until the row
      // was re-mounted. Fall back to the stored label so both render the same.
      // __invalid__ sentinel (fill value not in list) is still shown as empty.
      if (value && typeof value === 'object' && !Array.isArray(value) &&
          !(value as any).__invalid__ && (value as any).value != null &&
          (value as any).label != null && String((value as any).label).trim() !== '') {
        if ((window as any).__CSS_DEBUG_SELECT__) {
          console.log('[CSSSelect] label fallback', field.name, { value, optionsCount: options.length, loading, rowIdx })
        }
        return String((value as any).label)
      }
      // Non-reference Select storing plain text (grid "Previous Process" = 'ACC PURCHASE'):
      // show the saved text even before/without the option list (it showed "— Select —").
      if (!field.isReference && (typeof value === 'string' || typeof value === 'number') && String(value).trim() !== '') {
        return String(value)
      }
      return ''
    }
    // Show all displayField columns joined by ' | '
    if (isMultiCol && allCols.length) {
      return selectedOpt.label ?? ''
      // return allCols.map(c => selectedOpt[c.toLowerCase()] ?? selectedOpt[c] ?? '').filter(Boolean).join(' | ')
    }
    return selectedOpt.label ?? ''
  })()


  // ── Filtered rows ────────────────────────────────────────────────────────
  const searchCols = useMemo(() => {
    const base = new Set(cols)
    searchFields.forEach(f => base.add(f))
    return Array.from(base)
  }, [cols.join(','), searchFields.join(',')])

  // For live search: track loading state to hide stale results during fetch
  const prevLiveSearchRef = useRef('')
  const filteredRows = useMemo(() => {
    if (liveSearchOn) {
      const min = Math.max(1, Number((field.sql as any)?.minSearchChars) || 3)
      const term = search.trim()
      if (term.length < min) return []
      // Show options only when they match the current search term
      if (liveLoadedTerm !== term) return []
      return options
    }
    const q = search.trim().toLowerCase()
    const rows = options.filter(row => {
      if (!q) return true
      return searchCols.some(c => String(row[c.toLowerCase()] ?? row[c] ?? '').toLowerCase().includes(q))
    })
    if (!q) return rows
    return [...rows].sort((a, b) => {
      const av = String(a.label ?? '').toLowerCase()
      const bv = String(b.label ?? '').toLowerCase()
      if (av.startsWith(q)) return -1
      if (bv.startsWith(q)) return 1
      return av.localeCompare(bv)
    })
  }, [options, search, searchCols.join(','), liveSearchOn, liveLoadedTerm])

  // Live search: fetch matching options from the server, debounced, but only once
  // the user has typed at least the minimum number of characters (default 3).
  const minLiveChars = Math.max(1, Number((field.sql as any)?.minSearchChars) || 3)
  useEffect(() => {
    if (!liveSearchOn || !open) return
    const term = search.trim()
    if (term.length < minLiveChars) {
      prevLiveSearchRef.current = ''
      return
    }
    if (!onLiveSearch) return
    const t = setTimeout(() => {
      prevLiveSearchRef.current = term
      onLiveSearch(term)
    }, 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, liveSearchOn, open])
  const liveTooShort = !!liveSearchOn && search.trim().length < minLiveChars

  // Sync activeIdx with selected value when rows/value change
  useEffect(() => {
    const idx = storedPrimitive != null
      ? filteredRows.findIndex(r => String(r.value) === String(storedPrimitive))
      : -1
    const next = idx >= 0 ? idx : 0
    setActiveIdx(next)
    // Scroll virtual list to selected item
    if (listRef.current && next >= 0) {
      const el = listRef.current.children[next] as HTMLElement | undefined
      el?.scrollIntoView({ block: 'nearest' })
    }
  }, [filteredRows.length, storedPrimitive])

  // When the dropdown opens, scroll the currently-selected option into view.
  useEffect(() => {
    if (!open) return
    const id = requestAnimationFrame(() => {
      const list = listRef.current
      if (!list) return
      const idx = storedPrimitive != null
        ? filteredRows.findIndex(r => String(r.value) === String(storedPrimitive))
        : -1
      const el = list.children[idx >= 0 ? idx : 0] as HTMLElement | undefined
      el?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // ── Update portal width when effW changes (options loaded, col widths settled) ──
  useEffect(() => {
    if (open && dropPos) setDropPos(p => p ? { ...p, width: Math.max(effW, p.width) } : p)
  }, [effW])

  // ── Auto-reload when dropdown opens with no options (row-param race condition) ──
  // Grid Select fields whose SQL uses row params (e.g. dim1 depends on :alie from
  // the same row) can open with an empty option list when the Fill that sets the
  // param (alie ← accountname) fires just before the dropdown is clicked, but after
  // the last fetch ran with the param missing → options were cleared. The Reload
  // button already fixes this manually; this effect fires it automatically on open.
  const sqlParamNamesForReload: string[] = (field.sql?.sql ?? '')
    .match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)?.map((m: string) => m.slice(1)) ?? []
  const hasRowParamsForReload = rowData != null && sqlParamNamesForReload.some(k => k in rowData)
  useEffect(() => {
    if (!open) return
    if (!hasRowParamsForReload) return
    if (options.length > 0) return   // already loaded — no reload needed
    if (!onReload) return
    // Small delay so the dropdown renders (shows "Loading…") before the fetch fires
    const t = setTimeout(() => { onReload() }, 80)
    return () => clearTimeout(t)
  }, [open, hasRowParamsForReload, options.length, onReload])

  // ── Close on outside click ───────────────────────────────────────────────
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      const inContainer = containerRef.current?.contains(e.target as Node)
      const inPortal    = portalRef.current?.contains(e.target as Node)
      if (!inContainer && !inPortal) { setOpen(false); setSearch('') }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  // ── Close when parent tab is hidden (display:none by tab switcher) ─────────
  useEffect(() => {
    if (!open) return
    const el = containerRef.current
    if (!el) return
    // IntersectionObserver fires when element becomes invisible (tab hidden via display:none)
    const obs = new IntersectionObserver(
      ([entry]) => { if (!entry.isIntersecting) { setOpen(false); setSearch('') } },
      { threshold: 0 }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [open])

  const selectAndClose = (row: OptionType) => {
    onChange(field.name, row)
    // Trim value for onBlur validation — DB CHARACTER(n) cols pad with spaces
    const blurVal = typeof row.value === 'string' ? row.value.trim() : row.value
    onBlur(blurVal)

    setOpen(false); setSearch('')
    // Return focus to trigger div so Tab moves to the next field in order
    setTimeout(() => {
      containerRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
    }, 0)
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────
  const calcDropPos = (actualDropHeight?: number) => {
    if (!containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    // Use actual rendered height if provided, else estimate conservatively
    const dropHeight = actualDropHeight ?? Math.min(300, spaceAbove, 300)
    const showAbove = spaceBelow < (actualDropHeight ?? 220) && spaceAbove > spaceBelow
    // never wider than the screen (a designer popup width ran off a phone's right edge)
    const dropWidth = Math.min(Math.max(effW, rect.width), window.innerWidth - 16)
    const clampedLeft = Math.min(rect.left, window.innerWidth - dropWidth - 8)
    setDropPos({
      top: showAbove ? Math.max(4, rect.top - (actualDropHeight ?? Math.min(dropHeight, spaceAbove - 4)) - 4) : rect.bottom + 4,
      left: Math.max(0, clampedLeft),
      width: dropWidth,
      showAbove,
    })
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Tab always closes the dropdown and returns focus to the trigger div,
    // then lets the browser naturally move to the next field.
    if (e.key === 'Tab') {
      if (open) {
        e.preventDefault()
        setOpen(false)
        setSearch('')
        containerRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
        return
      }
      // Tab from trigger → move to sub button if present, instead of skipping it
      if (!e.shiftKey && allowSubButton && subBtnRef.current) {
        e.preventDefault()
        e.stopPropagation()
        subBtnRef.current.focus()
        return
      }
      return
    }
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault()
        calcDropPos()
        if (liveSearchOn && selectedOpt) setSearch(selectedOpt.label ?? '')
        setOpen(true)
      }
      return
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => { const n = Math.min(i + 1, filteredRows.length - 1); scrollToRow(n); return n }) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => { const n = Math.max(i - 1, 0); scrollToRow(n); return n }) }
    else if (e.key === 'Enter') { e.preventDefault(); const sel = filteredRows[activeIdx]; if (sel) selectAndClose(sel) }
    else if (e.key === 'Escape') { setOpen(false); setSearch(''); containerRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus() }
  }

  const scrollToRow = (idx: number) => {
    if (!listRef.current) return
    const el = listRef.current.children[idx] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }

  // ── Column resize ────────────────────────────────────────────────────────
  const handleColResize = useCallback((col: string, delta: number) => {
    setColWidths(prev => ({ ...prev, [col]: Math.max(MIN_COL_W, (prev[col] ?? DEF_COL_W) + delta) }))
  }, [])

  // ── Popup corner resize ──────────────────────────────────────────────────
  const onCornerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    const sx = e.clientX, sy = e.clientY, sw = effW, sh = popH
    document.body.style.cursor = 'se-resize'; document.body.style.userSelect = 'none'
    const onMove = (ev: MouseEvent) => { setPopW(Math.max(280, sw + ev.clientX - sx)); setPopH(Math.max(100, sh + ev.clientY - sy)) }
    const onUp = () => { document.body.style.cursor = ''; document.body.style.userSelect = ''; document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
  }

  // ── Column header label ───────────────────────────────────────────────────
  const colLabel = (col: string) => {
    if (col === 'label') {
      const first = searchFields[0] ?? displayFields[0] ?? 'Name'
      return captionMap.get(first.toUpperCase()) ?? first
    }
    return captionMap.get(col.toUpperCase()) ?? col
  }

  // ── Simple <select> for static list fields ───────────────────────────────
  if (!isMultiCol) {
    const hasClear = field.allowClear && storedPrimitive != null && !isRO && storedPrimitive
    const sty = { ...base(), ...(isRO ? readonlySty : {}), ...(error ? errorSty : {}), appearance: 'none' as const, paddingRight: hasClear ? 48 : 28, ...(controlStyles ?? {}) }
    return (
      <div style={{ display: 'flex', width: '100%', alignItems: 'stretch', position: 'relative', minWidth: 0 }}>
      <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
        <select
          value={storedPrimitive !== null && storedPrimitive !== undefined ? String(storedPrimitive) : ''}
          disabled={isRO}
          style={{ ...sty, cursor: isRO ? 'default' : 'pointer', width: '100%' }}
          onChange={e => {
            const opt = options.find(o => String(o.value) === e.target.value)
            onChange(field.name, opt ?? (e.target.value || null))
          }}
          onBlur={e => { blurEl(e.currentTarget, !!error); onBlur(e.target.value); onBlurEvent?.() }}
          onFocus={e => {
              focusEl(e.currentTarget, primary, !!error)
              onFocusEvent?.()
              if (!storedPrimitive) {
                try { e.currentTarget.showPicker() } catch (_) { }
              }
            }}
          onKeyDown={e => {
            if (!allowSubButton) return
            // Tab from select → move focus to sub button instead of leaving field
            if (e.key === 'Tab' && !e.shiftKey) {
              e.preventDefault()
              e.stopPropagation()
              subBtnRef.current?.focus()
            }
          }}
        >
          <option value="">{loading ? 'Loading…' : '— Select —'}</option>
          {options.map(o => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
        </select>
        {hasClear && (
          <span
            onClick={() => { onChange(field.name, null); onBlur(null) }}
            style={{ position: 'absolute', right: 24, top: '50%', transform: 'translateY(-50%)', color: '#9ca3af', fontSize: 14, cursor: 'pointer', lineHeight: 1, zIndex: 1 }}
            onMouseEnter={e => e.currentTarget.style.color = '#374151'}
            onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
          >×</span>
        )}
        <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 10, color: '#9ca3af' }}>▼</span>
        {error && !parentDoc?.asGrid && <ErrorMsg msg={error} />}
      </div>

      {allowSubButton && (
        <div
          ref={subBtnRef}
          tabIndex={0}
          onMouseDown={e => e.preventDefault()}
          onClick={handleOpenSub}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleOpenSub() } }}
          title="Open sub-grid"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer', flexShrink: 0,
            width: 32, alignSelf: 'stretch',
            border: '1px solid #d0d8e4', borderLeft: 'none', borderRadius: '0 4px 4px 0',
            background: '#f5f7fa', color: '#6b7280', transition: 'all .15s',
          }}
          onMouseEnter={e => { e.currentTarget.style.background = `${getPrimary()}12`; e.currentTarget.style.color = getPrimary(); e.currentTarget.style.borderColor = getPrimary() }}
          onMouseLeave={e => { e.currentTarget.style.background = '#f5f7fa'; e.currentTarget.style.color = '#6b7280'; e.currentTarget.style.borderColor = '#d0d8e4' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
            <rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
          </svg>
        </div>
      )}
      {popOpenError && (
        <div style={{
          position: 'absolute', bottom: '100%', left: 0, right: 0, marginBottom: 4,
          background: '#fff3cd', border: '1px solid #f59e0b', borderRadius: 4,
          padding: '4px 10px', fontSize: 11, color: '#92400e',
          fontWeight: 600, zIndex: 10, whiteSpace: 'nowrap',
          boxShadow: '0 2px 8px rgba(0,0,0,.12)',
        }}>
          ⚠ {popOpenError}
        </div>
      )}
      {openSub && allowSubButton && popDCName && (
        <SubGridDialog open={openSub} onClose={handleClose} readonly={_subRO}
          onDone={_subRO ? undefined : () => { restoreParentRow(); setOpenSub(false); setTimeout(() => { onBlurEvent?.() }, 0) }}
          dcName={popDCName} rowData={rowData} parentDoc={parentDoc} rowIdx={rowIdx}
          onSnapshot={(rows) => { popRowsSnapshotRef.current = rows }}
          onSetback={_subRO ? undefined : handleSetback}
          onRefresh={!_subRO && _formSvc && field ? () => (_formSvc as any).firePopEvent?.(field.name, 'onRefresh', rowIdx) : undefined}
          onClear={!_subRO && _formSvc && parentDoc && popDCName ? () => {
            const popDocSchema = _formSvc.schema?.documents?.find((d: any) => d.name === popDCName)
            const popTbl = (popDocSchema as any)?.tableName
            if (!popTbl) return
            const parentDcName = _formSvc.schema?.documents?.find((d: any) =>
              d.fields?.some((f: any) => f.popDCName === popDCName))?.name
            const subNoField = `subno${popDCName}`
            const subKeyField = parentDcName ? `subkey${parentDcName}` : undefined
            const subKeyValue = subKeyField ? rowData?.[subKeyField] : undefined
            const popRows: any[] = _formSvc.values[popTbl] ?? []
            const filtered = subKeyValue != null
              ? popRows.filter((r: any) => r[subNoField] !== subKeyValue)
              : []
            _formSvc.setGridRows(popTbl, filtered)
          } : undefined}
        />
      )}
      </div>
    )
  }

  // ── Multi-column virtualized popup ───────────────────────────────────────
  return (
    <div style={{ display: 'flex', width: '100%', alignItems: 'stretch', position: 'relative', minWidth: 0 }}>
    <div ref={containerRef} style={{ position: 'relative', flex: 1, minWidth: 0 }}>

      {/* ── Trigger ── */}
      <div
        tabIndex={isRO ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}   // a grid row's arrow keys leave an open list alone (GridDocumentView)
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (isRO) return
          if (!open && !focused) {
            calcDropPos()
            // For live search: pre-seed search with selected label so results load on reopen
            if (liveSearchOn && selectedOpt) {
              setSearch(selectedOpt.label ?? '')
            }
            // If only 1 option (pre-populated from server FK resolve) — trigger full fetch
            if (options.length <= 1 && !liveSearchOn) {
              onReload?.()
            }
            setOpen(o => !o)
          }
        }}
        data-hasvalue={storedPrimitive != null && storedPrimitive !== '' ? 'true' : 'false'}
        onMouseEnter={e => {
          // Use canvas to measure actual text width vs available space
          const outerSpan = e.currentTarget.querySelector<HTMLElement>('span')
          if (!outerSpan || !displayLabel) { e.currentTarget.removeAttribute('title'); return }
          const style = window.getComputedStyle(outerSpan)
          const canvas = document.createElement('canvas')
          const ctx2 = canvas.getContext('2d')
          if (ctx2) {
            ctx2.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
            const textW = ctx2.measureText(displayLabel).width
            if (textW > outerSpan.clientWidth) {
              e.currentTarget.title = displayLabel
            } else {
              e.currentTarget.removeAttribute('title')
            }
          }
        }}
        onMouseLeave={e => e.currentTarget.removeAttribute('title')}
        style={{
          ...base(), ...(isRO ? readonlySty : {}), ...(error ? errorSty : {}),
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          cursor: isRO ? 'default' : 'pointer', userSelect: 'none',
          width: '100%', minWidth: 0,
          // same height as text/date inputs (34px; grid cells set --pf-select-h smaller)
          minHeight: 'var(--pf-select-h, var(--css-field-height, 34px))' as any,
          ...(controlStyles ?? {}),
        }}
        onFocus={e => {
            if (!isRO) {
              // _suppressSelectOpen is set by HeaderDocumentView before programmatic .focus()
              // When true: focus the field (border highlight) but never open dropdown.
              // When false (user click/tab): open only if field is empty.
              const hasValue = displayLabel || (value !== null && value !== undefined && value !== '')
              if (!_suppressSelectOpen && !hasValue && !open && !openSub) {
                setFocused(true)
                calcDropPos()
                // Same as opening by click: a 0/1-option list is the previous record's
                // value (e.g. right after New) — fetch the full list instead of showing it
                if (options.length <= 1 && !liveSearchOn) onReload?.()
                setOpen(o => !o)
              }
              focusEl(e.currentTarget as any, primary, !!error)
              onFocusEvent?.()
            }
          }}
        onBlur={e => {
            if (!containerRef.current?.contains(e.relatedTarget as Node)) {
              setFocused(false); blurEl(e.currentTarget, !!error); onBlur(storedPrimitive)
              // Only fire OnFieldExit when the field is truly leaving focus — NOT when
              // the dropdown or sub-dialog is opening (both render outside containerRef
              // via portals, so relatedTarget is null even though user is still "in" the field).
              if (!open && !openSub) {
                onBlurEvent?.()
              }
            }
          }}
      >
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--pf-ctl-size, 13px)' as any }}>
          {displayLabel
            ? <span style={{ color: '#0f172a', fontWeight: controlStyles?.fontWeight, ...(controlStyles?.color ? { color: controlStyles.color } : {}) }}>{ displayLabel}</span>
            : <span style={{ color: '#9ca3af' }}>{loading ? 'Loading…' : '— Select —'}</span>
          }
        </span>
        {field.allowClear && storedPrimitive != null && storedPrimitive && !isRO && (
          <span
            onClick={e => { e.stopPropagation(); onChange(field.name, null); onBlur(null) }}
            style={{ color: '#9ca3af', fontSize: 14, padding: '0 4px', lineHeight: 1, cursor: 'pointer' }}
            onMouseEnter={e => e.currentTarget.style.color = '#374151'}
            onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
          >×</span>
        )}
        <span style={{ fontSize: 10, color: '#9ca3af', marginLeft: 2 }}>{open ? '▲' : '▼'}</span>
      </div>

      {/* ── Popup (portal) ── */}
      {open && !isRO && dropPos && createPortal(
        <div ref={el => {
          (portalRef as any).current = el
          if (el && containerRef.current) {
            // Measure actual rendered height and reposition only if top would change.
            // Guard against infinite loop: calcDropPos → setDropPos → re-render → ref → loop.
            const h = el.getBoundingClientRect().height
            if (h > 0) {
              const rect = containerRef.current.getBoundingClientRect()
              const spaceBelow = window.innerHeight - rect.bottom
              const showAbove = spaceBelow < h && rect.top > spaceBelow
              const newTop = showAbove
                ? Math.max(4, rect.top - h - 4)
                : rect.bottom + 4
              setDropPos(prev => {
                if (!prev || Math.abs(prev.top - newTop) < 1) return prev  // no change → no re-render
                return { ...prev, top: newTop, showAbove }
              })
            }
          }
        }} style={{
          position: 'fixed', top: dropPos.top, left: dropPos.left, zIndex: 9999,
          width: dropPos.width, background: '#fff',
          border: '1px solid #d0d8e4', borderRadius: 6,
          boxShadow: '0 8px 24px rgba(0,0,0,.14)',
          overflow: 'hidden',
          animation: 'cssSelIn .1s ease',
        }}>

          {/* Search bar — hidden when the field's Allow Search prop is off */}
          {field.allowSearch !== false && (
            <div style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb', background: '#fafafa' }}>
              <input
                ref={inputRef}
                tabIndex={-1}
                value={search}
                onChange={e => { setSearch(e.target.value); setActiveIdx(0) }}
                onKeyDown={handleKeyDown}
                placeholder="Search…"
                style={{ ...base(), padding: '5px 10px', fontSize: 12, borderRadius: 4 }}
              />
            </div>
          )}

          {/* Scrollable header + rows container — single horizontal scroll wrapper */}
          <div style={{ overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'thin' }}>
            <div style={{ width: Math.max(effW, totalW), minWidth: Math.max(effW, totalW) }}>

              {/* Sticky header */}
              {isMultiColtr && (
              <div style={{
                display: 'flex', alignItems: 'center', gap: GAP,
                padding: `0 ${PAD}px`, height: HDR_H,
                background: '#f7f8fa', borderBottom: '1px solid #e5e5e5',
                boxSizing: 'border-box', width: '100%',
              }}>
                {cols.map(col => (
                  <div key={col} style={{
                    position: 'relative', flexShrink: 0,
                    width: cols.length === 1
                      ? Math.max(effW - PAD * 2, colWidths[col] ?? DEF_LBL_W)
                      : (colWidths[col] ?? (col === 'label' ? DEF_LBL_W : DEF_COL_W)),
                    minWidth: cols.length === 1
                      ? Math.max(effW - PAD * 2, colWidths[col] ?? DEF_LBL_W)
                      : (colWidths[col] ?? (col === 'label' ? DEF_LBL_W : DEF_COL_W)),
                    fontWeight: 600, fontSize: 11, color: '#777',
                    letterSpacing: '0.04em', paddingRight: 12,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {colLabel(col)}
                    <ResizeHandle col={col} onResize={handleColResize} />
                  </div>
                ))}
              </div>
              )}

              {/* Rows */}
              <div ref={listRef} style={{ overflowY: 'auto', overflowX: 'hidden', maxHeight: popH, width: '100%' }}>
                {loading ? (
                  <div style={{ padding: '16px 12px', fontSize: 12, color: '#9ca3af', textAlign: 'center' }}>Loading…</div>
                ) : liveTooShort ? (
                  <div style={{ padding: '16px 12px', fontSize: 12, color: '#9ca3af', textAlign: 'center' }}>Type {minLiveChars} or more characters to search…</div>
                ) : filteredRows.length === 0 ? (
                  <div style={{ padding: '16px 12px', fontSize: 12, color: '#9ca3af', textAlign: 'center' }}>No results</div>
                ) : filteredRows.map((row, idx) => (
                  <div
                    key={String(row.value)}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onMouseDown={e => { e.preventDefault(); selectAndClose(row) }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: GAP,
                      padding: `0 ${PAD}px`, height: ROW_H,
                      boxSizing: 'border-box',
                      borderBottom: '1px solid #f3f4f6',
                      borderLeft: idx === activeIdx ? `2px solid ${primary}` : '2px solid transparent',
                      background: idx === activeIdx ? `${primary}12` : String(row.value) === String(storedPrimitive ?? '') ? `${primary}08` : 'transparent',
                      cursor: 'pointer',
                      width: '100%',
                    }}
                  >
                    {cols.map(col => {
                      const rawVal = row[col.toLowerCase()] ?? row[col] ?? ''
                      const cellW = cols.length === 1
                        ? Math.max(effW - PAD * 2, colWidths[col] ?? DEF_LBL_W)
                        : (colWidths[col] ?? (col === 'label' ? DEF_LBL_W : DEF_COL_W))
                      return (
                        <span key={col} style={{
                          flexShrink: 0,
                          width: cellW,
                          minWidth: cellW,
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          fontSize: 13,
                          color: col === cols[0] ? '#111' : '#555',
                        }}>
                          {String(rawVal)}
                        </span>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Footer toolbar */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            height: FOOTER_H, padding: '0 10px', borderTop: '1px solid #e5e7eb',
            background: '#f8fafc',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              {onReload && (
                <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => onReload()}
                  title="Reload options"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px',
                    border: '1px solid #e2e8f0', borderRadius: 5, cursor: 'pointer', fontSize: 11,
                    fontWeight: 500, color: '#64748b', background: '#fff', transition: 'all .15s',
                    letterSpacing: '.01em' }}
                  onMouseEnter={e => { const b = e.currentTarget; b.style.color = primary; b.style.borderColor = primary; b.style.background = `${primary}08` }}
                  onMouseLeave={e => { const b = e.currentTarget; b.style.color = '#64748b'; b.style.borderColor = '#e2e8f0'; b.style.background = '#fff' }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
                    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
                  </svg>
                  Reload
                </button>
              )}
              {(() => {
                const tsId: string | undefined = (field.sql as any)?.sourceFieldTSID
                if (!tsId) return null
                const selId = value && typeof value === 'object' && 'value' in value ? (value as any).value : value
                const hasVal = selId != null && selId !== ''
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginLeft: onReload ? 4 : 0,
                    paddingLeft: onReload ? 6 : 0, borderLeft: onReload ? '1px solid #e2e8f0' : 'none' }}>
                    {hasVal && (
                      <button type="button" title="Edit selected" onMouseDown={e => e.preventDefault()}
                        onClick={() => { setOpen(false); setLinkedDialog({ tsId, recId: selId }) }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px',
                          border: '1px solid #dbeafe', borderRadius: 5, cursor: 'pointer', fontSize: 11,
                          fontWeight: 500, color: '#3b82f6', background: '#eff6ff', transition: 'all .15s' }}
                        onMouseEnter={e => { const b = e.currentTarget; b.style.background = '#dbeafe'; b.style.borderColor = '#93c5fd' }}
                        onMouseLeave={e => { const b = e.currentTarget; b.style.background = '#eff6ff'; b.style.borderColor = '#dbeafe' }}
                      >
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                        Edit
                      </button>
                    )}
                    <button type="button" title="Add new" onMouseDown={e => e.preventDefault()}
                      onClick={() => { setOpen(false); setLinkedDialog({ tsId }) }}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px',
                        border: '1px solid #bbf7d0', borderRadius: 5, cursor: 'pointer', fontSize: 11,
                        fontWeight: 500, color: '#16a34a', background: '#f0fdf4', transition: 'all .15s' }}
                      onMouseEnter={e => { const b = e.currentTarget; b.style.background = '#dcfce7'; b.style.borderColor = '#86efac' }}
                      onMouseLeave={e => { const b = e.currentTarget; b.style.background = '#f0fdf4'; b.style.borderColor = '#bbf7d0' }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                      </svg>
                      Add
                    </button>
                  </div>
                )
              })()}
            </div>
            <span style={{ fontSize: 11, color: '#94a3b8', letterSpacing: '.02em' }}>
              {search.trim() && <><span style={{ color: primary, fontWeight: 600 }}>{filteredRows.length}</span><span style={{ margin: '0 2px', color: '#cbd5e1' }}>/</span></>}
              <span style={{ fontWeight: 600, color: '#64748b' }}>{options.length}</span>
              <span style={{ marginLeft: 3, color: '#cbd5e1' }}>records</span>
            </span>
          </div>

          {/* Corner resize grip */}
          <div
            onMouseDown={onCornerMouseDown}
            style={{ position: 'absolute', right: 0, bottom: 0, width: 20, height: FOOTER_H, cursor: 'se-resize', zIndex: 20, display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end', padding: 4 }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              <line x1="9" y1="1" x2="1" y2="9" stroke="#bbb" strokeWidth="1.5" strokeLinecap="round" />
              <line x1="9" y1="4" x2="4" y2="9" stroke="#bbb" strokeWidth="1.5" strokeLinecap="round" />
              <line x1="9" y1="7" x2="7" y2="9" stroke="#bbb" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>
        </div>, document.body
      )}

      {error  && !parentDoc?.asGrid && <ErrorMsg msg={error} />}
      <style>{`@keyframes cssSelIn { from { opacity:0; transform:translateY(-4px) } to { opacity:1; transform:translateY(0) } }`}</style>
    </div>

    {/* ── Sub-button (Grid3x3 icon) — shown only when allowSubButton=true ── */}
    {allowSubButton && (
      <div
        ref={subBtnRef}
        tabIndex={0}
        onMouseDown={e => e.preventDefault()}
        onClick={handleOpenSub}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleOpenSub() } }}
        title="Open sub-grid"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer', flexShrink: 0,
          width: 32, alignSelf: 'stretch',
          border: '1px solid #d0d8e4', borderLeft: 'none', borderRadius: '0 4px 4px 0',
          background: '#f5f7fa', color: '#6b7280', transition: 'all .15s',
        }}
        onMouseEnter={e => { e.currentTarget.style.background = `${getPrimary()}12`; e.currentTarget.style.color = getPrimary(); e.currentTarget.style.borderColor = getPrimary() }}
        onMouseLeave={e => { e.currentTarget.style.background = '#f5f7fa'; e.currentTarget.style.color = '#6b7280'; e.currentTarget.style.borderColor = '#d0d8e4' }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
          <rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
        </svg>
      </div>
    )}
    {popOpenError && (
      <div style={{
        position: 'absolute', bottom: '100%', left: 0, right: 0, marginBottom: 4,
        background: '#fff3cd', border: '1px solid #f59e0b', borderRadius: 4,
        padding: '4px 10px', fontSize: 11, color: '#92400e',
        fontWeight: 600, zIndex: 10, whiteSpace: 'nowrap',
        boxShadow: '0 2px 8px rgba(0,0,0,.12)',
      }}>
        ⚠ {popOpenError}
      </div>
    )}

    {/* ── SubGridDialog modal ── */}
    {openSub && allowSubButton && popDCName && (
      <SubGridDialog
        open={openSub}
        onClose={handleClose}
        readonly={_subRO}
        onDone={_subRO ? undefined : () => { restoreParentRow(); setOpenSub(false); setTimeout(() => { onBlurEvent?.() }, 0) }}
        dcName={popDCName}
        rowData={rowData}
        parentDoc={parentDoc}
        rowIdx={rowIdx}
        onSnapshot={(rows) => { popRowsSnapshotRef.current = rows }}
        onSetback={_subRO ? undefined : handleSetback}
        onRefresh={!_subRO && _formSvc && field ? () => (_formSvc as any).firePopEvent?.(field.name, 'onRefresh', rowIdx) : undefined}
        onClear={!_subRO && _formSvc && parentDoc && popDCName ? () => {
          const popDocSchema = _formSvc.schema?.documents?.find((d: any) => d.name === popDCName)
          const popTbl = (popDocSchema as any)?.tableName
          if (!popTbl) return
          const parentDcName = _formSvc.schema?.documents?.find((d: any) =>
            d.fields?.some((f: any) => f.popDCName === popDCName))?.name
          const subNoField = `subno${popDCName}`
          const subKeyField = parentDcName ? `subkey${parentDcName}` : undefined
          const subKeyValue = subKeyField ? rowData?.[subKeyField] : undefined
          const popRows: any[] = _formSvc.values[popTbl] ?? []
          const filtered = subKeyValue != null
            ? popRows.filter((r: any) => r[subNoField] !== subKeyValue)
            : []
          _formSvc.setGridRows(popTbl, filtered)
        } : undefined}
      />
    )}

    {/* ── Linked form dialog (Add/Edit via sourceFieldTSID) ── */}
    {linkedDialog && createPortal(
      <div onKeyDown={e => e.stopPropagation()}
        style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,.5)',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#fff', borderRadius: 8, width: '90vw', maxWidth: 1100,
          height: '88vh', display: 'flex', flexDirection: 'column',
          boxShadow: '0 32px 80px rgba(0,0,0,.3)', overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 16px', background: primary, flexShrink: 0 }}>
            <span style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>
              {linkedLoading ? 'Loading…' : linkedPage?.caption || linkedDialog.tsId}
            </span>
            <button onClick={() => { setLinkedDialog(null); setLinkedPage(null) }}
              style={{ background: '#e53e3e', border: 'none', borderRadius: 4, width: 28, height: 28,
                cursor: 'pointer', color: '#fff', fontSize: 16, fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              onMouseEnter={e => e.currentTarget.style.background = '#c53030'}
              onMouseLeave={e => e.currentTarget.style.background = '#e53e3e'}
            >✕</button>
          </div>
          <div style={{ flex: 1, overflow: 'auto' }}>
            {linkedLoading && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                height: '100%', color: '#6b7280', fontSize: 13 }}>Loading…</div>
            )}
            {!linkedLoading && linkedPage && (
              <FormPreview page={linkedPage} openRecId={linkedDialog.recId} />
            )}
          </div>
        </div>
      </div>,
      document.body
    )}
    </div>
  )
}

// Keep old names as aliases for any remaining call sites
export const SelectInput = CSSSelect
export const SearchableSelect = CSSSelect


// ── AutoGenerateInput ─────────────────────────────────────────────────────────
// Wrapped in memo — only re-renders when value, disabled, appName, or the
// specific sourceColumn/seqColumn formValues entries actually change.
// formValues is a new object ref on every notify(), so without this the component
// re-renders on every keystroke anywhere in the form.
export const AutoGenerateInput = React.memo(function AutoGenerateInput(
  { field, value, disabled, appName, formValues, onChange, controlStyles, rowData }: FieldProps
) {
  const primary  = getPrimary()
  const [loading, setLoading] = useState(false)
  const svc = useContext(FormServiceContext)
  const svcRef = useRef(svc)
  svcRef.current = svc

  // Refs so refresh() always reads the latest values/callback without re-renders
  const formValuesRef = useRef(formValues)
  formValuesRef.current = formValues
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const refresh = async () => {
    if (!appName) return
    setLoading(true)
    try {
      // Header field on a live form: regenerate through the SAME path the
      // automatic numbering uses (FormService.resolveAutoGenerateFields →
      // getAutoGenerateValue), which also refreshes the {name}prefix /
      // {name}sequence companion fields. The hand-rolled query below used to
      // diverge from it — e.g. Expression mode built "<docidprefix><sep><n>"
      // although docidprefix already ends with the separator, giving
      // "HO/IND/26 - 27//00018" — and it read formValues through a memoised
      // ref that is stale for the companion fields.
      const s = svcRef.current
      if (s && !rowData && typeof (s as any).resolveAutoGenerateFields === 'function') {
        await (s as any).resolveAutoGenerateFields([field.name])
        return
      }
      const fv  = formValuesRef.current
      const sep = field.agSeparator ?? ''
      const agType = field.agSourceType || 'Field'
      const tbl    = field.tableName.toUpperCase()
      const col    = field.name.toUpperCase()
      const pfxCol = (field.name + 'prefix').toUpperCase()
      const seqCol = (field.name + 'sequence').toUpperCase()

      let colPrefix: string | null = null
      let whereClause = ''

      if (agType === 'Expression' || agType === 'SQL') {
        const pfxVal = fv?.[field.name + 'prefix']
        const seqVal = fv?.[field.name + 'sequence']
        colPrefix = pfxVal ? String(pfxVal) : null
        // {name}prefix is stored WITH the trailing separator — strip it, the
        // separator is added back once below (else "PFX//00001").
        if (colPrefix && sep && colPrefix.endsWith(sep)) colPrefix = colPrefix.slice(0, -sep.length)
        if (!colPrefix) return
        whereClause = seqVal
          ? `WHERE ${seqCol} = '${String(seqVal).replace(/'/g, "''")}'`
          : `WHERE ${col} LIKE '${colPrefix.replace(/'/g, "''")}${sep}%'`
      } else {
        // Field mode:
        // sourceColumn = prefix display value (LENGTH used for SUBSTR offset)
        // seqColumn    = WHERE column AND its current value = WHERE value
        const sourceVal = field.sourceColumn ? fv?.[field.sourceColumn] : null
        const seqVal    = field.seqColumn    ? fv?.[field.seqColumn]    : null
        colPrefix = field.sourceColumn
          ? (sourceVal !== null && sourceVal !== undefined && sourceVal !== '' ? String(sourceVal) : null)
          : (field.prefix ?? null)
        if (!colPrefix) return
        // WHERE value = seqColumn current value (e.g. 'CSS/HO/26-27/PUR/09/')
        const filterPrefix = field.seqColumn
          ? (seqVal !== null && seqVal !== undefined && seqVal !== '' ? String(seqVal) : null)
          : colPrefix
        whereClause = field.seqColumn && filterPrefix
          ? `WHERE ${field.seqColumn.toUpperCase()} = '${filterPrefix.replace(/'/g, "''")}'`
          : `WHERE ${col} LIKE '${colPrefix.replace(/'/g, "''")}${sep}%'`
      }

      // Field mode: LENGTH(sourceColumn) — Expression/SQL mode: LENGTH(docidprefix)
      const prefixLenExpr = (agType === 'Expression' || agType === 'SQL')
        ? `LENGTH(${pfxCol})`
        : field.sourceColumn
          ? `LENGTH(${field.sourceColumn.toUpperCase()})`
          : `${String(colPrefix).length}`
      const sql = `SELECT COALESCE(MAX(CAST(SUBSTR(${col}, ${prefixLenExpr} + 1) AS INTEGER)), 0) + 1 AS MAXNO FROM ${tbl} ${whereClause}`.trim()
      const res  = await queryData(appName, sql, {})
      const rows: any[] = res.data?.rows ?? res.data?.data ?? []
      const next = rows.length ? Number(rows[0]['MAXNO'] ?? rows[0]['maxno'] ?? 1) : 1
      const generated = `${colPrefix}${sep}${String(next).padStart(field.agNumLength ?? 0, '0')}`
      onChangeRef.current(field.name, generated)
    } finally {
      setLoading(false)
    }
  }
  const display = value ?? ''
  const isReady = !!display
  // Hide regenerate button for loaded records: value exists AND recid > 0 means saved record
  const recid = Number(formValues?.recid ?? 0)
  const isLoadedRecord = isReady && recid > 0
  // Pretty Style (designer): plain text like other pretty fields — no border / background
  const pretty = !!(field as any).prettyStyle

  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {/* tabIndex -1: the system makes this value, so Tab / Enter go past it */}
      <input
        type="text"
        value={display}
        readOnly
        tabIndex={-1}
        disabled={disabled}
        placeholder={isReady ? undefined : '(auto)'}
        style={{
          ...base(),
          flex: 1,
          color: isReady ? '#1a2a3a' : '#9ca3af',
          fontStyle: isReady ? 'normal' : 'italic',
          cursor: 'default',
          background: 'var(--pf-ro-bg, #f5f7fa)',
          ...(pretty ? { borderTop: 'none', borderRight: 'none', borderBottom: 'none', borderLeft: 'none', background: 'transparent', padding: '4px 0', boxShadow: 'none', fontWeight: 600 } : {}),
          ...(controlStyles ?? {}),
        }}
      />
      {!isLoadedRecord && <button
        type="button"
        tabIndex={-1}
        onClick={refresh}
        disabled={disabled || loading}
        title="Regenerate sequence"
        style={{
          padding: '0 10px', border: '1px solid #d0d8e4', borderRadius: 4,
          background: loading ? '#f5f7fa' : '#fff',
          cursor: disabled || loading ? 'not-allowed' : 'pointer',
          color: primary, fontSize: 14, flexShrink: 0,
          alignSelf: 'stretch',
          transition: 'background .15s',
        }}
        onMouseEnter={e => { if (!disabled && !loading) e.currentTarget.style.background = `${primary}12` }}
        onMouseLeave={e => { e.currentTarget.style.background = loading ? '#f5f7fa' : '#fff' }}
      >
        {loading
          ? <span style={{ display: 'inline-block', width: 12, height: 12, border: `2px solid ${primary}44`, borderTopColor: primary, borderRadius: '50%', animation: 'cssSpinAG .6s linear infinite' }} />
          : '↻'}
      </button>}
      <style>{`@keyframes cssSpinAG { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}, (prev, next) => {
  // Custom comparator: skip re-render if only unrelated formValues keys changed
  if (prev.value !== next.value) return false
  if (prev.disabled !== next.disabled) return false
  if (prev.appName !== next.appName) return false
  // Compare field by stable properties — field object is recreated on every
  // parent render so reference equality (prev.field !== next.field) always
  // returns false, defeating memo entirely.
  if (prev.field.name !== next.field.name) return false
  if (prev.field.sourceColumn !== next.field.sourceColumn) return false
  if (prev.field.seqColumn !== next.field.seqColumn) return false
  if (prev.field.prefix !== next.field.prefix) return false
  // Only re-render if the specific columns this field depends on changed
  const srcCol = next.field.sourceColumn
  const seqCol = next.field.seqColumn
  if (srcCol && prev.formValues?.[srcCol] !== next.formValues?.[srcCol]) return false
  if (seqCol && prev.formValues?.[seqCol] !== next.formValues?.[seqCol]) return false
  return true  // props are equivalent — skip re-render
})

// ── QRReaderInput — inline camera QR scanner (no popup) ─────────────────────

export function QRReaderInput({ field, value, onChange, disabled }: FieldProps) {
  const primary = getPrimary()
  const [scanning, setScanning] = useState(false)
  const [camErr,   setCamErr]   = useState('')
  const [lastScan, setLastScan] = useState<string>('')
  const [scanStatus, setScanStatus] = useState<'success' | 'fail' | null>(null)
  const videoRef    = useRef<HTMLVideoElement>(null)
  const canvasRef   = useRef<HTMLCanvasElement>(null)
  const streamRef   = useRef<MediaStream | null>(null)
  const rafRef      = useRef<number>(0)
  const scanningRef = useRef(false)
  const lastCodeRef = useRef<string>('')
  const cooldownRef = useRef<number>(0)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const qrAlwaysOnRef = useRef(!!field.qrAlwaysOn)
  qrAlwaysOnRef.current = !!field.qrAlwaysOn
  const { fireScanSuccess, fireScanFail } = useFieldEvents(field)

  // Listen for qrStatus() calls from action scripts
  useEffect(() => {
    const handler = (e: Event) => {
      const { fieldName, status } = (e as CustomEvent).detail
      if (fieldName !== field.name) return
      if (status) {
        setScanStatus('success')
        beepSuccess()
      } else {
        setScanStatus('fail')
        setLastScan('')        // clear green tick on fail
        // Don't reset lastCodeRef — keeps same code blocked so it doesn't re-scan
        beepFail()
      }
      setTimeout(() => setScanStatus(null), 1500)
    }
    window.addEventListener('css:qrStatus', handler)
    return () => window.removeEventListener('css:qrStatus', handler)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.name])

  // Success beep — high double-chirp
  const beepSuccess = () => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
      const play = (freq: number, start: number, dur: number) => {
        const osc = ctx.createOscillator(); const gain = ctx.createGain()
        osc.connect(gain); gain.connect(ctx.destination)
        osc.frequency.value = freq; osc.type = 'square'
        gain.gain.setValueAtTime(0.3, ctx.currentTime + start)
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur)
        osc.start(ctx.currentTime + start); osc.stop(ctx.currentTime + start + dur)
      }
      play(1800, 0, 0.08); play(2200, 0.1, 0.08)
      setTimeout(() => ctx.close(), 400)
    } catch { /* audio not available */ }
  }

  // Fail beep — low descending tone
  const beepFail = () => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
      const osc = ctx.createOscillator(); const gain = ctx.createGain()
      osc.connect(gain); gain.connect(ctx.destination)
      osc.frequency.setValueAtTime(600, ctx.currentTime)
      osc.frequency.exponentialRampToValueAtTime(200, ctx.currentTime + 0.3)
      osc.type = 'sawtooth'
      gain.gain.setValueAtTime(0.3, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3)
      osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.3)
      setTimeout(() => ctx.close(), 500)
    } catch { /* audio not available */ }
  }

  const stopCam = () => {
    cancelAnimationFrame(rafRef.current)
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    scanningRef.current = false
    setScanning(false)
    setCamErr('')
  }

  const startScan = async () => {
    if (scanningRef.current) return   // already running — ignore
    setCamErr('')
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }
      })
      streamRef.current = s
      scanningRef.current = true
      setScanning(true)
      setTimeout(() => {
        const v = videoRef.current
        if (!v) return
        v.srcObject = s
        v.onloadedmetadata = () => {
          v.play().then(() => {
            const tick = () => {
              if (!streamRef.current) return
              if (v.readyState >= v.HAVE_ENOUGH_DATA && v.videoWidth > 0) {
                const c = canvasRef.current!
                c.width = v.videoWidth; c.height = v.videoHeight
                const ctx = c.getContext('2d', { willReadFrequently: true })!
                ctx.drawImage(v, 0, 0)
                const img  = ctx.getImageData(0, 0, c.width, c.height)
                const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
                if (code?.data) {
                  const now = Date.now()
                  // Only fire if different code OR same code after 2s cooldown
                  if (code.data !== lastCodeRef.current) {
                    lastCodeRef.current = code.data
                    cooldownRef.current = now
                    beepSuccess()
                    onChangeRef.current(field.name, code.data)
                    setLastScan(code.data)
                    fireScanSuccess(code.data)
                    // Stop camera after scan only if not always-on
                    if (!qrAlwaysOnRef.current) {
                      stopCam()
                      return
                    }
                  }
                }
              }
              rafRef.current = requestAnimationFrame(tick)
            }
            rafRef.current = requestAnimationFrame(tick)
          }).catch(() => {})
        }
      }, 50)
    } catch (e: any) {
      scanningRef.current = false
      const errMsg = e?.name === 'NotAllowedError' ? 'Camera permission denied' :
        e?.name === 'NotFoundError' ? 'No camera' : 'Camera error'
      setCamErr(errMsg)
      beepFail()
      fireScanFail(errMsg)
    }
  }

  const handleToggle = () => {
    if (scanningRef.current) stopCam()
    else startScan()
  }

  useEffect(() => {
    return () => { cancelAnimationFrame(rafRef.current); streamRef.current?.getTracks().forEach(t => t.stop()) }
  }, [])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          type="text" value={value ?? ''} disabled={disabled}
          style={{
            ...base(), flex: 1,
            borderColor: scanStatus === 'success' ? '#22c55e'
              : scanStatus === 'fail' ? '#ef4444' : undefined,
            boxShadow: scanStatus === 'success' ? '0 0 0 2px rgba(34,197,94,.25)'
              : scanStatus === 'fail' ? '0 0 0 2px rgba(239,68,68,.25)' : undefined,
            transition: 'border-color .15s, box-shadow .15s',
          }}
          onChange={e => onChange(field.name, e.target.value)}
        />
        <button
          disabled={disabled}
          onClick={handleToggle}
          title={scanning ? 'Stop scanning' : 'Scan QR code'}
          style={{
            padding: '4px 10px', borderRadius: 4, cursor: disabled ? 'not-allowed' : 'pointer',
            border: `1px solid ${scanning ? '#ef4444' : primary}`,
            background: scanning ? '#fef2f2' : '#fff',
            color: scanning ? '#ef4444' : primary,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            transition: 'all .15s',
          }}
        >
          {scanning
            ? <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>
            : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <rect x="3" y="3" width="7" height="7" rx="1"/>
                <rect x="14" y="3" width="7" height="7" rx="1"/>
                <rect x="3" y="14" width="7" height="7" rx="1"/>
                <rect x="14" y="14" width="3" height="3" rx="0.5"/>
                <rect x="18" y="14" width="3" height="3" rx="0.5"/>
                <rect x="14" y="18" width="3" height="3" rx="0.5"/>
                <rect x="18" y="18" width="3" height="3" rx="0.5"/>
              </svg>
          }
        </button>
      </div>
      {scanning && (
        <div style={{ position: 'relative', borderRadius: 6, overflow: 'hidden', background: '#000', lineHeight: 0 }}>
          <video ref={videoRef} autoPlay muted playsInline
            style={{ width: '100%', maxHeight: 200, objectFit: 'cover', display: 'block' }} />
          {/* Status flash overlay */}
          {scanStatus && (
            <div style={{
              position: 'absolute', inset: 0, pointerEvents: 'none',
              background: scanStatus === 'success' ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)',
              transition: 'background .15s',
            }} />
          )}
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            pointerEvents: 'none',
          }}>
            <div style={{
              width: 140, height: 140, position: 'relative',
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.4)', borderRadius: 4,
            }}>
              {(['tl','tr','bl','br'] as const).map(c => {
                const cornerColor = scanStatus === 'success' ? '#22c55e'
                  : scanStatus === 'fail' ? '#ef4444' : primary
                return (
                  <div key={c} style={{
                    position: 'absolute',
                    top:    c[0]==='t' ? 0 : undefined, bottom: c[0]==='b' ? 0 : undefined,
                    left:   c[1]==='l' ? 0 : undefined, right:  c[1]==='r' ? 0 : undefined,
                    width: 20, height: 20,
                    borderTop:    c[0]==='t' ? `3px solid ${cornerColor}` : undefined,
                    borderBottom: c[0]==='b' ? `3px solid ${cornerColor}` : undefined,
                    borderLeft:   c[1]==='l' ? `3px solid ${cornerColor}` : undefined,
                    borderRight:  c[1]==='r' ? `3px solid ${cornerColor}` : undefined,
                    transition: 'border-color .15s',
                  }} />
                )
              })}
              <div style={{
                position: 'absolute', left: 4, right: 4, height: 2, top: 0,
                background: `linear-gradient(to right, transparent, ${primary}, transparent)`,
                animation: 'qrLine 1.8s ease-in-out infinite',
              }} />
            </div>
          </div>
        </div>
      )}
      {camErr && <div style={{ fontSize: 11, color: '#dc2626' }}>⚠ {camErr}</div>}
      {lastScan && !scanning && (
        <div style={{ fontSize: 11, color: '#22c55e', display: 'flex', alignItems: 'center', gap: 4 }}>
          ✓ {lastScan}
        </div>
      )}
      {scanStatus === 'fail' && (
        <div style={{ fontSize: 11, color: '#ef4444', display: 'flex', alignItems: 'center', gap: 4 }}>
          ✗ Not found
        </div>
      )}
      <canvas ref={canvasRef} style={{ display: 'none' }} />
      <style>{`@keyframes qrLine { 0%,100%{top:4px} 50%{top:calc(100% - 6px)} }`}</style>
    </div>
  )
}

// ── ImageInput — stub ─────────────────────────────────────────────────────────
export function ImageInputc({ field, value, onChange, disabled }: FieldProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const src = value && typeof value === 'string' ? value : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {src && (
        <div style={{width:'3cm',height:'3.5cm',position:'relative',display:'inline-block' }}>
        <img src={src} alt={field.caption}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'scale-down',
            border: '1px solid #e5e7eb', borderRadius: 4 }} />
            </div>
      )}
      
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          style={{ padding: '5px 12px', border: '1px solid #d0d8e4', borderRadius: 4,
            background: '#f9fafb', cursor: disabled ? 'not-allowed' : 'pointer', fontSize: 12 }}
        >
          {src ? '🔄 Replace' : '📁 Upload'}
        </button>
        {src && field.allowClear && (
          <button
            onClick={() => onChange(field.name, null)}
            style={{ padding: '5px 12px', border: '1px solid #fca5a5', borderRadius: 4,
              background: '#fef2f2', color: '#dc2626', cursor: 'pointer', fontSize: 12 }}
          >
            ✕ Clear
          </button>
        )}
        <input
          ref={inputRef} type="file" accept="image/*"
          capture={field.camera ? ((field as any).cameraFacing === 'front' ? 'user' : 'environment') : undefined}
          style={{ display: 'none' }}
          onChange={e => {
            const file = e.target.files?.[0]
            if (!file) return
            const reader = new FileReader()
            reader.onload = ev => onChange(field.name, ev.target?.result ?? null)
            reader.readAsDataURL(file)
          }}
        />
      </div>
    </div>
  )
}

// ── ImageInput — gallery upload + camera capture modal ────────────────────────
export function ImageInput2({ field, value, onChange, disabled, readOnly }: FieldProps) {
  const primary = getPrimary()
  const isRO    = readOnly || disabled || field.readonly

  const [modalOpen, setModalOpen]   = useState(false)
  const [activeTab, setActiveTab]   = useState<'upload' | 'camera'>(
    field.imgUpload ? 'upload' : 'camera'
  )
  const [preview, setPreview]       = useState(false)

  // ── Camera state ────────────────────────────────────────────────────────
  const [stream, setStream]         = useState<MediaStream | null>(null)
  const [camError, setCamError]     = useState('')
  const [snapShot, setSnapShot]     = useState<string | null>(null)
  const videoRef  = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // ── Gallery state ───────────────────────────────────────────────────────
  const [galleryImg, setGalleryImg] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const openModal = () => {
    setSnapShot(null)
    setGalleryImg(null)
    setModalOpen(true)
    if (activeTab === 'camera') startCamera()
  }

  const closeModal = () => {
    stopCamera()
    setSnapShot(null)
    setGalleryImg(null)
    setModalOpen(false)
  }

  // ── Camera helpers ──────────────────────────────────────────────────────
  const cameraFacing = (field as any).cameraFacing ?? 'back'
  const [currentFacing, setCurrentFacing] = useState<'front' | 'back'>(
    cameraFacing === 'front' ? 'front' : 'back'
  )

  const startCamera = useCallback(async (facing?: 'front' | 'back') => {
    setCamError('')
    const f = facing ?? currentFacing
    const facingMode = f === 'front' ? 'user' : 'environment'
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode } }, audio: false
      })
      setStream(s)
      if (videoRef.current) {
        videoRef.current.srcObject = s
        videoRef.current.play()
      }
    } catch (err: any) {
      const msg =
        err?.name === 'NotAllowedError' ? 'Camera permission denied' :
        err?.name === 'NotFoundError'   ? 'No camera found' :
        err?.message ?? 'Camera unavailable'
      setCamError(msg)
    }
  }, [currentFacing])

  const switchCamera = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop())
    setStream(null)
    const next: 'front' | 'back' = currentFacing === 'back' ? 'front' : 'back'
    setCurrentFacing(next)
    startCamera(next)
  }, [currentFacing, stream, startCamera])

  const stopCamera = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop())
    setStream(null)
  }, [stream])

  // Attach stream to video element once both are ready
  useEffect(() => {
    if (stream && videoRef.current) {
      videoRef.current.srcObject = stream
      videoRef.current.play().catch(() => {})
    }
  }, [stream, modalOpen])

  const capturePhoto = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return
    const v = videoRef.current
    canvasRef.current.width  = v.videoWidth
    canvasRef.current.height = v.videoHeight
    canvasRef.current.getContext('2d')?.drawImage(v, 0, 0)
    setSnapShot(canvasRef.current.toDataURL('image/jpeg', 0.85))
    stopCamera()
  }, [stopCamera])

  const retake = () => {
    setSnapShot(null)
    startCamera()
  }

  // ── Gallery file read ────────────────────────────────────────────────────
  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => setGalleryImg(ev.target?.result as string ?? null)
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0]
    if (!file || !file.type.startsWith('image/')) return
    const reader = new FileReader()
    reader.onload = ev => setGalleryImg(ev.target?.result as string ?? null)
    reader.readAsDataURL(file)
  }

  // ── Save chosen image ────────────────────────────────────────────────────
  const handleSave = () => {
    const chosen = activeTab === 'camera' ? snapShot : galleryImg
    if (!chosen) return
    onChange(field.name, chosen)
    closeModal()
  }

  const handleTabSwitch = (tab: 'upload' | 'camera') => {
    if (tab === activeTab) return
    if (activeTab === 'camera') stopCamera()
    setSnapShot(null)
    setGalleryImg(null)
    setActiveTab(tab)
    if (tab === 'camera') startCamera()
  }

  const hasBoth  = field.camera && field.imgUpload
  const canSave  = activeTab === 'camera' ? !!snapShot : !!galleryImg
  const hasClear = field.allowClear && value && !isRO

  // ── Shared button base ──────────────────────────────────────────────────
  const btn = (extra: React.CSSProperties = {}): React.CSSProperties => ({
    padding: '5px 14px', border: `1px solid ${BORDER_COLOR}`, borderRadius: 4,
    fontSize: 12, cursor: 'pointer', background: '#fff', color: '#374151',
    fontFamily: 'Outfit, sans-serif', transition: 'background .15s', ...extra,
  })

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>

        {/* ── Thumbnail ── */}
        {value && (
          <div style={{
            width: 96, height: 112, position: 'relative',
            border: `1px solid ${BORDER_COLOR}`, borderRadius: 4, overflow: 'hidden',
            background: '#f5f7fa',
          }}>
            <img
              src={value}
              alt={field.caption}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
            {/* Eye overlay */}
            <div
              onClick={() => setPreview(true)}
              style={{
                position: 'absolute', inset: 0, background: 'rgba(0,0,0,0)',
                cursor: 'pointer', display: 'flex', alignItems: 'center',
                justifyContent: 'center', transition: 'background .15s',
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(0,0,0,0.25)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(0,0,0,0)')}
            >
              {/* eye icon */}
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
                stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                style={{ opacity: 0, transition: 'opacity .15s', pointerEvents: 'none' }}
                className="eye-icon">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </div>
          </div>
        )}

        {/* ── Action buttons ── */}
        {!isRO && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {(field.imgUpload || field.camera) && (
              <button
                onClick={openModal}
                style={btn({ background: primary, color: '#fff', border: `1px solid ${primary}` })}
                onMouseEnter={e => e.currentTarget.style.opacity = '0.88'}
                onMouseLeave={e => e.currentTarget.style.opacity = '1'}
              >
                {value ? '🔄 Replace' : field.imgUpload && field.camera ? '📷 Add Image'
                  : field.camera ? '📷 Camera' : '📁 Upload'}
              </button>
            )}
            {hasClear && (
              <button
                onClick={() => onChange(field.name, null)}
                style={btn({ border: '1px solid #fca5a5', color: '#dc2626', background: '#fef2f2' })}
              >✕ Clear</button>
            )}
          </div>
        )}
      </div>

      {/* ── Preview modal ── */}
      {preview && value && createPortal(
        <div
          onClick={() => setPreview(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            background: 'rgba(0,0,0,.7)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <img
            src={value}
            onClick={e => e.stopPropagation()}
            style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 6,
              boxShadow: '0 8px 40px rgba(0,0,0,.5)' }}
            alt={field.caption}
          />
        </div>,
        document.body
      )}

      {/* ── Attachment modal ── */}
      {modalOpen && createPortal(
        <div
          onClick={e => e.target === e.currentTarget && closeModal()}
          style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            background: 'rgba(0,0,0,.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div style={{
            background: '#fff', borderRadius: 8, width: 640,
            maxWidth: '96vw', display: 'flex', flexDirection: 'column',
            boxShadow: '0 24px 64px rgba(0,0,0,.35)',
            animation: 'imgModalIn .15s ease',
            overflow: 'hidden',
          }}>

            {/* ── Title bar ── */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '10px 16px', background: primary, flexShrink: 0,
            }}>
              <span style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>
                {field.caption || 'Image'}
              </span>
              <button onClick={closeModal} style={{
                background: '#e53e3e', border: 'none', borderRadius: 4,
                width: 28, height: 28, cursor: 'pointer', color: '#fff',
                fontSize: 16, fontWeight: 700, display: 'flex',
                alignItems: 'center', justifyContent: 'center',
              }}>✕</button>
            </div>

            {/* ── Tabs ── */}
            {hasBoth && (
              <div style={{
                display: 'flex', borderBottom: `1px solid ${BORDER_COLOR}`,
                padding: '0 16px', background: '#fafafa', flexShrink: 0,
              }}>
                {(['upload', 'camera'] as const).map(tab => (
                  <button
                    key={tab}
                    onClick={() => handleTabSwitch(tab)}
                    style={{
                      padding: '10px 18px', border: 'none', borderRadius: 0,
                      cursor: 'pointer', fontSize: 13, fontWeight: 600,
                      fontFamily: 'Outfit, sans-serif',
                      background: 'transparent',
                      color: activeTab === tab ? primary : '#6b7280',
                      borderBottom: activeTab === tab ? `2px solid ${primary}` : '2px solid transparent',
                      transition: 'all .15s', marginBottom: -1,
                    }}
                  >
                    {tab === 'upload' ? '📁 Gallery' : '📷 Camera'}
                  </button>
                ))}
              </div>
            )}

            {/* ── Tab content ── */}
            <div style={{ flex: 1, minHeight: 380, display: 'flex',
              flexDirection: 'column', overflow: 'hidden' }}>

              {/* Upload tab */}
              {activeTab === 'upload' && (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column',
                  alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                  {galleryImg ? (
                    <div style={{ position: 'relative', width: '100%', height: 340,
                      display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <img src={galleryImg} alt="preview"
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
                      <button
                        onClick={() => setGalleryImg(null)}
                        style={{ position: 'absolute', top: 8, right: 8,
                          background: '#fff', border: 'none', borderRadius: '50%',
                          width: 28, height: 28, cursor: 'pointer',
                          boxShadow: '0 1px 4px rgba(0,0,0,.2)',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          color: '#dc2626', fontSize: 14,
                        }}>✕</button>
                    </div>
                  ) : (
                    <div
                      onDrop={onDrop}
                      onDragOver={e => e.preventDefault()}
                      onClick={() => fileRef.current?.click()}
                      style={{
                        width: '100%', height: 300,
                        border: `2px dashed ${BORDER_COLOR}`, borderRadius: 6,
                        display: 'flex', flexDirection: 'column', alignItems: 'center',
                        justifyContent: 'center', cursor: 'pointer', gap: 10,
                        transition: 'border-color .15s',
                      }}
                      onMouseEnter={e => e.currentTarget.style.borderColor = primary}
                      onMouseLeave={e => e.currentTarget.style.borderColor = BORDER_COLOR}
                    >
                      <svg width="48" height="48" viewBox="0 0 24 24" fill="none"
                        stroke={BORDER_COLOR} strokeWidth="1.5" strokeLinecap="round">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                        <circle cx="8.5" cy="8.5" r="1.5"/>
                        <polyline points="21 15 16 10 5 21"/>
                      </svg>
                      <span style={{ fontSize: 13, color: '#9ca3af' }}>
                        Drag & drop an image or <span style={{ color: primary }}>click to browse</span>
                      </span>
                      <input ref={fileRef} type="file" accept="image/*"
                        style={{ display: 'none' }} onChange={onFileChange} />
                    </div>
                  )}
                </div>
              )}

              {/* Camera tab */}
              {activeTab === 'camera' && (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column',
                  alignItems: 'center', justifyContent: 'center', padding: 16, gap: 12 }}>
                  {camError ? (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center',
                      gap: 10, color: '#dc2626' }}>
                      <svg width="48" height="48" viewBox="0 0 24 24" fill="none"
                        stroke="#dc2626" strokeWidth="1.5" strokeLinecap="round">
                        <path d="M23 7l-7 5 7 5V7z"/>
                        <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
                        <line x1="1" y1="1" x2="23" y2="23" stroke="#dc2626" strokeWidth="2"/>
                      </svg>
                      <span style={{ fontSize: 13 }}>{camError}</span>
                      <button onClick={() => startCamera()} style={btn({ color: primary })}>Retry</button>
                    </div>
                  ) : snapShot ? (
                    <div style={{ position: 'relative', width: '100%', height: 340,
                      display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <img src={snapShot} alt="captured"
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
                    </div>
                  ) : (
                    <div style={{ position: 'relative', width: '100%', height: 340,
                      background: '#000', borderRadius: 6, overflow: 'hidden',
                      display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <video ref={videoRef} autoPlay playsInline muted
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      {!stream && (
                        <div style={{ position: 'absolute', color: '#9ca3af', fontSize: 13 }}>
                          Starting camera…
                        </div>
                      )}
                    </div>
                  )}

                  {/* Camera action buttons */}
                  <div style={{ display: 'flex', gap: 8 }}>
                    {!snapShot && !camError && stream && (
                      <button
                        onClick={capturePhoto}
                        style={btn({ background: primary, color: '#fff', border: `1px solid ${primary}` })}
                      >📷 Capture</button>
                    )}
                    {!snapShot && !camError && stream && cameraFacing === 'both' && (
                      <button
                        onClick={switchCamera}
                        style={btn()}
                        title={currentFacing === 'back' ? 'Switch to Front Camera' : 'Switch to Back Camera'}
                      >{currentFacing === 'back' ? '🤳 Front' : '📷 Back'}</button>
                    )}
                    {snapShot && (
                      <button onClick={retake} style={btn()}>↺ Retake</button>
                    )}
                  </div>
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                </div>
              )}
            </div>

            {/* ── Footer ── */}
            <div style={{
              padding: '10px 16px', borderTop: `1px solid ${BORDER_COLOR}`,
              background: '#f9fafb', display: 'flex', justifyContent: 'flex-end',
              gap: 8, flexShrink: 0,
            }}>
              <button onClick={closeModal} style={btn()}>Cancel</button>
              <button
                onClick={handleSave}
                disabled={!canSave}
                style={btn({
                  background: canSave ? primary : '#d1d5db',
                  color: '#fff',
                  border: `1px solid ${canSave ? primary : '#d1d5db'}`,
                  cursor: canSave ? 'pointer' : 'not-allowed',
                  opacity: canSave ? 1 : 0.7,
                })}
              >Save</button>
            </div>
          </div>
          <style>{`
            @keyframes imgModalIn { from { opacity:0; transform:scale(.95) translateY(-8px) } to { opacity:1; transform:scale(1) translateY(0) } }
          `}</style>
        </div>,
        document.body
      )}
    </>
  )
}

// ── ImageInput — matches BSS layout: thumbnail + icon buttons below ────────────
// ── ImageRegister — capture face photo and save as field value ────────────────
function ImageRegister({ field, value, onChange, disabled, readOnly }: FieldProps) {
  const primary = getPrimary()
  const isRO    = readOnly || disabled || field.readonly
  const [open, setOpen]         = useState(false)
  const [stream, setStream]     = useState<MediaStream | null>(null)
  const [snap, setSnap]         = useState<string | null>(null)
  const [camErr, setCamErr]     = useState('')
  const [saving, setSaving]     = useState(false)
  const videoRef  = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const startCam = useCallback(async () => {
    setCamErr('')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } })
      setStream(s)
      if (videoRef.current) { videoRef.current.srcObject = s; videoRef.current.play() }
    } catch (e: any) { setCamErr(e?.message ?? 'Camera error') }
  }, [])

  const stopCam = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop()); setStream(null)
  }, [stream])

  const openModal = () => { setSnap(null); setOpen(true); setTimeout(startCam, 100) }
  const closeModal = () => { stopCam(); setSnap(null); setOpen(false) }

  const capture = () => {
    const v = videoRef.current; const c = canvasRef.current
    if (!v || !c) return
    c.width = v.videoWidth; c.height = v.videoHeight
    c.getContext('2d')?.drawImage(v, 0, 0)
    setSnap(c.toDataURL('image/jpeg', 0.85))
    stopCam()
  }

  const save = () => {
    if (!snap) return
    // Store with _pending_ prefix — FormService uploads after save when recid is known
    onChange(field.name, `_pending_:${snap}`)
    setSaving(false)
    closeModal()
  }

  // Resolve display image — server path, base64, or pending base64
  const resolveImgSrc = (v: any): string | null => {
    if (!v || typeof v !== 'string') return null
    if (v.startsWith('_pending_:')) return v.slice(10)  // strip prefix for preview
    if (v.startsWith('data:')) return v
    if (v.startsWith('/')) {
      const base = (apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')
      return base + v
    }
    return v
  }
  const imgSrc = resolveImgSrc(value as string)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {imgSrc && (
        <div style={{ position: 'relative', width: 80 }}>
          <img src={imgSrc} alt="Registered"
            style={{ width: 80, height: 80, objectFit: 'cover', borderRadius: 40,
              border: `2px solid ${value?.startsWith('_pending_:') ? '#f59e0b' : '#22c55e'}`,
              cursor: 'pointer' }}
            onClick={() => !isRO && openModal()} />
          {value?.startsWith('_pending_:') && (
            <div style={{ position: 'absolute', bottom: -4, left: 0, right: 0, textAlign: 'center',
              fontSize: 9, color: '#f59e0b', fontWeight: 700, background: '#fff',
              borderRadius: 4, lineHeight: 1.4 }}>SAVE FORM</div>
          )}
        </div>
      )}
      {!isRO && (
        <button onClick={openModal}
          style={{ padding: '5px 12px', borderRadius: 6, border: `1px solid ${primary}`,
            background: '#fff', color: primary, fontSize: 12, fontWeight: 600, cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 5, width: 'fit-content' }}>
          📸 {value ? 'Re-Register' : 'Register Image'}
        </button>
      )}
      {open && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#fff', borderRadius: 10, width: 420, overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0,0,0,.4)' }}>
            <div style={{ padding: '10px 16px', background: primary, color: '#fff',
              fontWeight: 700, fontSize: 14, display: 'flex', justifyContent: 'space-between' }}>
              <span>📸 Register Image — {field.caption}</span>
              <button onClick={closeModal} style={{ background: 'none', border: 'none',
                color: '#fff', fontSize: 18, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {!snap ? (
                <>
                  {camErr ? (
                    <div style={{ color: '#dc2626', fontSize: 13, padding: 12,
                      background: '#fef2f2', borderRadius: 6 }}>⚠ {camErr}</div>
                  ) : (
                    <video ref={videoRef} autoPlay muted playsInline
                      style={{ width: '100%', borderRadius: 6, background: '#000' }} />
                  )}
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                  <button onClick={capture} disabled={!!camErr}
                    style={{ padding: '8px 16px', borderRadius: 6, border: 'none',
                      background: primary, color: '#fff', fontWeight: 700, cursor: 'pointer',
                      fontSize: 14, opacity: camErr ? 0.5 : 1 }}>
                    📷 Capture
                  </button>
                </>
              ) : (
                <>
                  <img src={snap} style={{ width: '100%', borderRadius: 6 }} alt="Preview" />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => { setSnap(null); startCam() }}
                      style={{ flex: 1, padding: '8px', borderRadius: 6,
                        border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>
                      🔄 Retake
                    </button>
                    <button onClick={save} disabled={saving}
                      style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none',
                        background: '#22c55e', color: '#fff', fontWeight: 700,
                        cursor: saving ? 'wait' : 'pointer', opacity: saving ? 0.7 : 1 }}>
                      {saving ? 'Saving...' : '✓ Save'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>, document.body
      )}
    </div>
  )
}

// ── ImageVerify — capture face, compare against stored value ──────────────────
function ImageVerify({ field, value, onChange, disabled, readOnly, appName, formValues }: FieldProps) {
  const isRO    = readOnly || disabled || field.readonly
  const [open, setOpen]         = useState(false)
  const [stream, setStream]     = useState<MediaStream | null>(null)
  const [snap, setSnap]         = useState<string | null>(null)
  const [camErr, setCamErr]     = useState('')
  const [result, setResult]     = useState<'pass' | 'fail' | null>(null)
  const [checking, setChecking] = useState(false)
  const videoRef  = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // Resolve the registered image path to compare against
  const getRegisteredImgSrc = (): string | null => {
    const recid = formValues?.recid ?? formValues?.id
    if (!recid) return null
    const app = appName ?? ''
    const base = (apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')
    return `${base}/api/app-users/${app}/registerimage/${recid}`
  }

  const startCam = useCallback(async () => {
    setCamErr('')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } })
      setStream(s)
      if (videoRef.current) { videoRef.current.srcObject = s; videoRef.current.play() }
    } catch (e: any) { setCamErr(e?.message ?? 'Camera error') }
  }, [])

  const stopCam = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop()); setStream(null)
  }, [stream])

  const openModal = () => {
    setSnap(null); setResult(null); setOpen(true); setTimeout(startCam, 100)
  }
  const closeModal = () => { stopCam(); setSnap(null); setResult(null); setOpen(false) }

  const capture = async () => {
    const v = videoRef.current; const c = canvasRef.current
    if (!v || !c) return
    c.width = v.videoWidth; c.height = v.videoHeight
    c.getContext('2d')?.drawImage(v, 0, 0)
    const capturedImg = c.toDataURL('image/jpeg', 0.85)
    setSnap(capturedImg)
    stopCam()

    // Load registered image from server path for comparison
    const registeredSrc = getRegisteredImgSrc()
    if (!registeredSrc) { setResult('fail'); return }
    setChecking(true)
    try {
      const similarity = await compareImages(registeredSrc, capturedImg)
      setResult(similarity > 0.65 ? 'pass' : 'fail')
      if (similarity > 0.65) {
        onChange(field.name, `verified:${new Date().toISOString()}`)
      }
    } catch { setResult('fail') }
    setChecking(false)
  }

  const imgSrc = getRegisteredImgSrc()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {imgSrc && (
        <img src={imgSrc} alt="Registered"
          style={{ width: 80, height: 80, objectFit: 'cover', borderRadius: 40,
            border: '2px solid #6366f1' }} />
      )}
      {value?.startsWith?.('verified:') && (
        <div style={{ fontSize: 11, color: '#22c55e', fontWeight: 600 }}>
          ✓ Verified {new Date(value.split('verified:')[1]).toLocaleString()}
        </div>
      )}
      {!isRO && (
        <button onClick={openModal}
          style={{ padding: '5px 12px', borderRadius: 6, border: `1px solid #6366f1`,
            background: '#fff', color: '#6366f1', fontSize: 12, fontWeight: 600,
            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5,
            width: 'fit-content' }}>
          👁 Verify Identity
        </button>
      )}
      {open && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#fff', borderRadius: 10, width: 440, overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0,0,0,.4)' }}>
            <div style={{ padding: '10px 16px', background: '#6366f1', color: '#fff',
              fontWeight: 700, fontSize: 14, display: 'flex', justifyContent: 'space-between' }}>
              <span>👁 Verify — {field.caption}</span>
              <button onClick={closeModal} style={{ background: 'none', border: 'none',
                color: '#fff', fontSize: 18, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* Reference image */}
              {imgSrc && (
                <div style={{ display: 'flex', gap: 12, alignItems: 'center',
                  padding: '8px 12px', background: '#f8fafc', borderRadius: 6 }}>
                  <img src={imgSrc} style={{ width: 64, height: 64, objectFit: 'cover',
                    borderRadius: 32, border: '2px solid #6366f1' }} alt="Ref" />
                  <div style={{ fontSize: 13, color: '#374151' }}>
                    <div style={{ fontWeight: 600 }}>Registered Image</div>
                    <div style={{ color: '#6b7280', fontSize: 12 }}>Will compare against camera</div>
                  </div>
                </div>
              )}
              {!snap ? (
                <>
                  {camErr ? (
                    <div style={{ color: '#dc2626', fontSize: 13, padding: 12,
                      background: '#fef2f2', borderRadius: 6 }}>⚠ {camErr}</div>
                  ) : (
                    <video ref={videoRef} autoPlay muted playsInline
                      style={{ width: '100%', borderRadius: 6, background: '#000' }} />
                  )}
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                  <button onClick={capture} disabled={!!camErr}
                    style={{ padding: '8px 16px', borderRadius: 6, border: 'none',
                      background: '#6366f1', color: '#fff', fontWeight: 700,
                      cursor: 'pointer', fontSize: 14, opacity: camErr ? 0.5 : 1 }}>
                    👁 Capture & Verify
                  </button>
                </>
              ) : (
                <>
                  <img src={snap} style={{ width: '100%', borderRadius: 6 }} alt="Captured" />
                  {checking && (
                    <div style={{ textAlign: 'center', color: '#6366f1', fontSize: 14,
                      fontWeight: 600 }}>🔍 Verifying...</div>
                  )}
                  {result && !checking && (
                    <div style={{
                      padding: '12px 16px', borderRadius: 8, textAlign: 'center',
                      background: result === 'pass' ? '#f0fdf4' : '#fef2f2',
                      border: `2px solid ${result === 'pass' ? '#22c55e' : '#ef4444'}`,
                    }}>
                      <div style={{ fontSize: 24 }}>{result === 'pass' ? '✅' : '❌'}</div>
                      <div style={{ fontWeight: 700, fontSize: 15,
                        color: result === 'pass' ? '#15803d' : '#dc2626' }}>
                        {result === 'pass' ? 'Verification Passed' : 'Verification Failed'}
                      </div>
                    </div>
                  )}
                  {result && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button onClick={() => { setSnap(null); setResult(null); startCam() }}
                        style={{ flex: 1, padding: '8px', borderRadius: 6,
                          border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>
                        🔄 Retry
                      </button>
                      <button onClick={closeModal}
                        style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none',
                          background: result === 'pass' ? '#22c55e' : '#6366f1',
                          color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                        {result === 'pass' ? '✓ Done' : '✕ Close'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>, document.body
      )}
    </div>
  )
}

// ── compareImages — pixel-based image similarity (0–1) ────────────────────────
async function compareImages(img1Src: string, img2Src: string): Promise<number> {
  const loadImg = (src: string): Promise<HTMLImageElement> =>
    new Promise((res, rej) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => res(img)
      img.onerror = rej
      img.src = src
    })
  const [i1, i2] = await Promise.all([loadImg(img1Src), loadImg(img2Src)])
  const SIZE = 64
  const c = document.createElement('canvas')
  c.width = SIZE; c.height = SIZE
  const ctx = c.getContext('2d')!
  ctx.drawImage(i1, 0, 0, SIZE, SIZE)
  const d1 = ctx.getImageData(0, 0, SIZE, SIZE).data
  ctx.clearRect(0, 0, SIZE, SIZE)
  ctx.drawImage(i2, 0, 0, SIZE, SIZE)
  const d2 = ctx.getImageData(0, 0, SIZE, SIZE).data
  let diff = 0
  for (let i = 0; i < d1.length; i += 4) {
    diff += Math.abs(d1[i] - d2[i]) + Math.abs(d1[i+1] - d2[i+1]) + Math.abs(d1[i+2] - d2[i+2])
  }
  const maxDiff = SIZE * SIZE * 3 * 255
  return 1 - diff / maxDiff
}


// ── ImagePreviewModal — full-screen image preview via portal ──────────────────
function ImagePreviewModal({ src, onClose }: { src: string; onClose: () => void }) {
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  // Clicks inside the modal must not reach the React parent of the portal (a thumbnail / cell
  // whose onClick opens the preview again) — stop them here.
  const modal = (
    <div onClick={e => { e.stopPropagation(); onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 2147483647, background: 'rgba(0,0,0,.85)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
      <div onClick={e => e.stopPropagation()} style={{ position: 'relative', maxWidth: '90vw', maxHeight: '90vh' }}>
        <img src={src} alt="" style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain',
          borderRadius: 8, boxShadow: '0 25px 80px rgba(0,0,0,.6)' }} />
        <button onClick={e => { e.stopPropagation(); onClose() }}
          style={{ position: 'absolute', top: -14, right: -14, width: 30, height: 30, borderRadius: '50%',
            background: '#fff', border: 'none', cursor: 'pointer', fontSize: 16, fontWeight: 700,
            display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 2px 8px rgba(0,0,0,.3)' }}>✕</button>
      </div>
    </div>
  )
  // Render into document.body to escape all stacking contexts
  return ReactDOM.createPortal(modal, document.body)
}

export function ImageInput({ field, value, onChange, disabled, readOnly }: FieldProps) {
  const primary = getPrimary()
  const isRO    = readOnly || disabled || field.readonly

  // Route to specialized mode components
  if (field.imageMode === 'register') {
    return <ImageRegister field={field} value={value} onChange={onChange} disabled={disabled} readOnly={readOnly} />
  }
  if (field.imageMode === 'verify') {
    return <ImageVerify field={field} value={value} onChange={onChange} disabled={disabled} readOnly={readOnly} />
  }

  // When the DB value is a server path (e.g. "/Finance/screen/comp/image/353/compimg.jpg"),
  // prefix it with the API base URL so the browser can load it.
  // Base64 data-URLs are used as-is.
  const resolveImgSrc = (v: any): string | null => {
    if (!v || typeof v !== 'string') return null
    if (v.startsWith('data:')) return v    // base64 — use as-is
    if (v.startsWith('/')) {
      // DB stores full API path: "/api/app-users/Finance/screen/comp/image/353/compimg.jpg"
      // Prepend the axios baseURL so the request goes to the correct backend host.
      const base = (apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')
      return `${base}${v}`
    }
    return v
  }
  // Strip _pending_: prefix for display (base64 preview before upload)
  const displayValue = typeof value === 'string' && value.startsWith('_pending_:')
    ? value.slice(10) : value
  const imgSrc = resolveImgSrc(displayValue)

  const [modalOpen, setModalOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'upload' | 'camera'>(
    field.imgUpload ? 'upload' : 'camera'
  )
  const [preview, setPreview]     = useState(false)

  // ── Camera state ──────────────────────────────────────────────────────
  const [stream, setStream]       = useState<MediaStream | null>(null)
  const [camError, setCamError]   = useState('')
  const [snapShot, setSnapShot]   = useState<string | null>(null)
  const videoRef  = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // ── Gallery state ─────────────────────────────────────────────────────
  const [galleryImg, setGalleryImg] = useState<string | null>(null)
  const [imgPreviewOpen, setImgPreviewOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const openModal = (tab: 'upload' | 'camera') => {
    setSnapShot(null)
    setGalleryImg(null)
    setActiveTab(tab)
    setModalOpen(true)
    if (tab === 'camera') startCamera()
  }

  const closeModal = () => {
    stopCamera()
    setSnapShot(null)
    setGalleryImg(null)
    setModalOpen(false)
  }

  // ── Camera helpers ────────────────────────────────────────────────────
  const _cameraFacing = (field as any).cameraFacing ?? 'back'
  const [currentFacing, setCurrentFacing] = useState<'front' | 'back'>(
    _cameraFacing === 'front' ? 'front' : 'back'
  )

  const startCamera = useCallback(async (facing?: 'front' | 'back') => {
    setCamError('')
    const f = facing ?? currentFacing
    const facingMode = f === 'front' ? 'user' : 'environment'
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode } }, audio: false,
      })
      setStream(s)
    } catch (err: any) {
      const msg =
        err?.name === 'NotAllowedError' ? 'Camera permission denied' :
        err?.name === 'NotFoundError'   ? 'No camera found' :
        err?.message ?? 'Camera unavailable'
      setCamError(msg)
    }
  }, [currentFacing])

  const stopCamera = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop())
    setStream(null)
  }, [stream])

  const switchCamera = useCallback(() => {
    stream?.getTracks().forEach(t => t.stop())
    setStream(null)
    const next: 'front' | 'back' = currentFacing === 'back' ? 'front' : 'back'
    setCurrentFacing(next)
    startCamera(next)
  }, [currentFacing, stream, startCamera])

  useEffect(() => {
    if (stream && videoRef.current) {
      videoRef.current.srcObject = stream
      videoRef.current.play().catch(() => {})
    }
  }, [stream, modalOpen])

  const capturePhoto = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return
    const v = videoRef.current
    canvasRef.current.width  = v.videoWidth
    canvasRef.current.height = v.videoHeight
    canvasRef.current.getContext('2d')?.drawImage(v, 0, 0)
    setSnapShot(canvasRef.current.toDataURL('image/jpeg', 0.85))
    stopCamera()
  }, [stopCamera])

  const retake = () => { setSnapShot(null); startCamera() }

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => setGalleryImg(ev.target?.result as string ?? null)
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0]
    if (!file || !file.type.startsWith('image/')) return
    const reader = new FileReader()
    reader.onload = ev => setGalleryImg(ev.target?.result as string ?? null)
    reader.readAsDataURL(file)
  }

  const handleSave = () => {
    const chosen = activeTab === 'camera' ? snapShot : galleryImg
    if (!chosen) return
    // Use _pending_: prefix so FormService uploads to server on save
    onChange(field.name, '_pending_:' + chosen)
    closeModal()
  }

  const canSave = activeTab === 'camera' ? !!snapShot : !!galleryImg

  // ── Icon button helper ────────────────────────────────────────────────
  const IconBtn = ({
    onClick, bg, hoverBg, title, children,
  }: {
    onClick: () => void; bg: string; hoverBg: string
    title: string; children: React.ReactNode
  }) => (
    <button
      onClick={onClick}
      title={title}
      style={{
        width: 28, height: 28, borderRadius: '50%',
        border: 'none', cursor: 'pointer',
        background: bg,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        flexShrink: 0, transition: 'background .15s',
      }}
      onMouseEnter={e => e.currentTarget.style.background = hoverBg}
      onMouseLeave={e => e.currentTarget.style.background = bg}
    >
      {children}
    </button>
  )

  return (
    <>
      {/* ── Thumbnail box ── */}
      {/* One preview, rendered OUTSIDE the thumbnail: React events bubble through a portal to
          its React parent, so a modal inside the thumbnail re-opened on every close click, and
          the image click also opened a second preview (the thumbnail's own) under it. */}
      {imgPreviewOpen && imgSrc && <ImagePreviewModal src={imgSrc} onClose={() => setImgPreviewOpen(false)} />}
      <div
        onClick={() => imgSrc && setImgPreviewOpen(true)}
        style={{
          width: '100%',
          aspectRatio: '3 / 3.5',
          maxHeight: window.innerWidth <= 900 ? 180 : undefined,
          border: `1px solid ${BORDER_COLOR}`,
          borderRadius: 4,
          background: '#f5f7fa',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: value ? 'pointer' : 'default',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={field.caption}
            style={{ width: '100%', height: '100%', objectFit: 'contain', cursor: 'zoom-in' }}
          />
        ) : (
          // Placeholder icon — image frame
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none"
            stroke="#c4cdd8" strokeWidth="1.5" strokeLinecap="round">
            <rect x="3" y="3" width="18" height="18" rx="2"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
        )}
      </div>

      {/* ── Icon buttons below thumbnail ── */}
      {!isRO && (
        <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-start' }}>

          {/* Clear — red */}
          {value && (
            <IconBtn
              onClick={() => onChange(field.name, null)}
              bg="#ef4444" hoverBg="#dc2626"
              title="Clear image"
            >
              {/* × */}
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none"
                stroke="#fff" strokeWidth="2.5" strokeLinecap="round">
                <line x1="3" y1="3" x2="11" y2="11"/>
                <line x1="11" y1="3" x2="3" y2="11"/>
              </svg>
            </IconBtn>
          )}

          {/* Upload — primary */}
          {field.imgUpload && (
            <IconBtn
              onClick={() => openModal('upload')}
              bg={primary} hoverBg={primary + 'cc'}
              title="Upload from gallery"
            >
              {/* image+ icon */}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                stroke="#fff" strokeWidth="2.5" strokeLinecap="round">
                <rect x="3" y="3" width="18" height="18" rx="2"/>
                <line x1="12" y1="8" x2="12" y2="16"/>
                <line x1="8"  y1="12" x2="16" y2="12"/>
              </svg>
            </IconBtn>
          )}

          {/* Camera — primary */}
          {field.camera && (
            <IconBtn
              onClick={() => openModal('camera')}
              bg={primary} hoverBg={primary + 'cc'}
              title="Capture from camera"
            >
              {/* camera icon */}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8
                         a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                <circle cx="12" cy="13" r="4"/>
              </svg>
            </IconBtn>
          )}
        </div>
      )}

      {/* ── Full-screen preview ── */}
      {preview && imgSrc && createPortal(
        <div
          onClick={() => setPreview(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            background: 'rgba(0,0,0,.72)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <img
            src={imgSrc}
            onClick={e => e.stopPropagation()}
            style={{ maxWidth: '90vw', maxHeight: '90vh',
              borderRadius: 6, boxShadow: '0 8px 40px rgba(0,0,0,.5)' }}
            alt={field.caption}
          />
        </div>,
        document.body
      )}

      {/* ── Attachment modal ── */}
      {modalOpen && createPortal(
        <div
          onClick={e => e.target === e.currentTarget && closeModal()}
          style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            background: 'rgba(0,0,0,.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div style={{
            background: '#fff', borderRadius: 8, width: 620, maxWidth: '96vw',
            display: 'flex', flexDirection: 'column',
            boxShadow: '0 24px 64px rgba(0,0,0,.35)',
            animation: 'imgModalIn .15s ease', overflow: 'hidden',
          }}>

            {/* Title bar */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '10px 16px', background: primary, flexShrink: 0,
            }}>
              <span style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>
                {field.caption || 'Image'}
              </span>
              <button onClick={closeModal} style={{
                background: '#e53e3e', border: 'none', borderRadius: 4,
                width: 28, height: 28, cursor: 'pointer', color: '#fff',
                fontSize: 16, display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>✕</button>
            </div>

            {/* Tabs — only when both enabled */}
            {field.camera && field.imgUpload && (
              <div style={{
                display: 'flex', borderBottom: `1px solid ${BORDER_COLOR}`,
                padding: '0 16px', background: '#fafafa', flexShrink: 0,
              }}>
                {(['upload', 'camera'] as const).map(tab => (
                  <button key={tab}
                    onClick={() => {
                      if (tab === activeTab) return
                      if (activeTab === 'camera') stopCamera()
                      setSnapShot(null); setGalleryImg(null)
                      setActiveTab(tab)
                      if (tab === 'camera') startCamera()
                    }}
                    style={{
                      padding: '10px 18px', border: 'none', cursor: 'pointer',
                      fontSize: 13, fontWeight: 600, background: 'transparent',
                      fontFamily: 'Outfit, sans-serif',
                      color: activeTab === tab ? primary : '#6b7280',
                      borderBottom: activeTab === tab ? `2px solid ${primary}` : '2px solid transparent',
                      marginBottom: -1,
                    }}
                  >{tab === 'upload' ? '📁 Gallery' : '📷 Camera'}</button>
                ))}
              </div>
            )}

            {/* Content */}
            <div style={{ minHeight: 340, display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', padding: 16 }}>

              {activeTab === 'upload' && (
                galleryImg ? (
                  <div style={{ position: 'relative', width: '100%', height: 300,
                    display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <img src={galleryImg} alt="preview"
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
                    <button onClick={() => setGalleryImg(null)} style={{
                      position: 'absolute', top: 8, right: 8, background: '#fff',
                      border: 'none', borderRadius: '50%', width: 28, height: 28,
                      cursor: 'pointer', boxShadow: '0 1px 4px rgba(0,0,0,.2)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      color: '#dc2626', fontSize: 14,
                    }}>✕</button>
                  </div>
                ) : (
                  <div
                    onDrop={onDrop} onDragOver={e => e.preventDefault()}
                    onClick={() => fileRef.current?.click()}
                    style={{
                      width: '100%', height: 280,
                      border: `2px dashed ${BORDER_COLOR}`, borderRadius: 6,
                      display: 'flex', flexDirection: 'column', alignItems: 'center',
                      justifyContent: 'center', cursor: 'pointer', gap: 10,
                    }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = primary}
                    onMouseLeave={e => e.currentTarget.style.borderColor = BORDER_COLOR}
                  >
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none"
                      stroke={BORDER_COLOR} strokeWidth="1.5" strokeLinecap="round">
                      <rect x="3" y="3" width="18" height="18" rx="2"/>
                      <circle cx="8.5" cy="8.5" r="1.5"/>
                      <polyline points="21 15 16 10 5 21"/>
                    </svg>
                    <span style={{ fontSize: 13, color: '#9ca3af' }}>
                      Drag & drop or <span style={{ color: primary }}>click to browse</span>
                    </span>
                    <input ref={fileRef} type="file" accept="image/*"
                      style={{ display: 'none' }} onChange={onFileChange} />
                  </div>
                )
              )}

              {activeTab === 'camera' && (
                <div style={{ width: '100%', display: 'flex', flexDirection: 'column',
                  alignItems: 'center', gap: 12 }}>
                  {camError ? (
                    <div style={{ display: 'flex', flexDirection: 'column',
                      alignItems: 'center', gap: 8, color: '#dc2626', padding: 32 }}>
                      <svg width="40" height="40" viewBox="0 0 24 24" fill="none"
                        stroke="#dc2626" strokeWidth="1.5" strokeLinecap="round">
                        <path d="M23 7l-7 5 7 5V7z"/>
                        <rect x="1" y="5" width="15" height="14" rx="2"/>
                        <line x1="1" y1="1" x2="23" y2="23"/>
                      </svg>
                      <span style={{ fontSize: 13 }}>{camError}</span>
                      <button onClick={() => startCamera()} style={{
                        padding: '5px 14px', border: `1px solid ${BORDER_COLOR}`,
                        borderRadius: 4, cursor: 'pointer', fontSize: 12,
                        background: '#fff', color: primary,
                      }}>Retry</button>
                    </div>
                  ) : snapShot ? (
                    <div style={{ width: '100%', height: 300, display: 'flex',
                      alignItems: 'center', justifyContent: 'center' }}>
                      <img src={snapShot} alt="captured"
                        style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }} />
                    </div>
                  ) : (
                    <div style={{ width: '100%', height: 300, background: '#000',
                      borderRadius: 6, overflow: 'hidden', position: 'relative',
                      display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <video ref={videoRef} autoPlay playsInline muted
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      {!stream && <span style={{ position: 'absolute', color: '#9ca3af', fontSize: 13 }}>
                        Starting camera…
                      </span>}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8 }}>
                    {!snapShot && !camError && stream && (
                      <button onClick={capturePhoto} style={{
                        padding: '6px 18px', border: 'none', borderRadius: 4,
                        background: primary, color: '#fff', fontSize: 13,
                        cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
                      }}>📷 Capture</button>
                    )}
                    {!snapShot && !camError && stream && _cameraFacing === 'both' && (
                      <button onClick={switchCamera} style={{
                        padding: '6px 18px', border: `1px solid ${BORDER_COLOR}`,
                        borderRadius: 4, background: '#fff', color: '#374151',
                        fontSize: 13, cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
                      }}>{currentFacing === 'back' ? '🤳 Front' : '📷 Back'}</button>
                    )}
                    {snapShot && (
                      <button onClick={retake} style={{
                        padding: '6px 18px', border: `1px solid ${BORDER_COLOR}`,
                        borderRadius: 4, background: '#fff', color: '#374151',
                        fontSize: 13, cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
                      }}>↺ Retake</button>
                    )}
                  </div>
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{
              padding: '10px 16px', borderTop: `1px solid ${BORDER_COLOR}`,
              background: '#f9fafb', display: 'flex',
              justifyContent: 'flex-end', gap: 8, flexShrink: 0,
            }}>
              <button onClick={closeModal} style={{
                padding: '6px 18px', border: `1px solid ${BORDER_COLOR}`,
                borderRadius: 4, background: '#fff', color: '#374151',
                fontSize: 13, cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
              }}>Cancel</button>
              <button onClick={handleSave} disabled={!canSave} style={{
                padding: '6px 18px', border: 'none', borderRadius: 4,
                background: canSave ? primary : '#d1d5db', color: '#fff',
                fontSize: 13, cursor: canSave ? 'pointer' : 'not-allowed',
                fontFamily: 'Outfit, sans-serif', opacity: canSave ? 1 : 0.7,
              }}>Save</button>
            </div>
          </div>
          <style>{`@keyframes imgModalIn { from { opacity:0; transform:scale(.95) translateY(-8px) } to { opacity:1; transform:scale(1) translateY(0) } }`}</style>
        </div>,
        document.body
      )}
    </>
  )
}

// ── FieldWrapper — label + required star ──────────────────────────────────────
// layoutOrientation:
//   'vertical'   (default) — label above field
//   'horizantol'            — label left of field (inline)
// export function FieldWrapper({ field, children, colspan = 1 }: {
//   field: IField; children: React.ReactNode; colspan?: number
// }) {
//   // Read runtime override (set by action scripts: field.hidden = true)
//   const ctx = useContext(FormServiceContext)
//   const isHidden = ctx?.fieldOverrides?.[field.name]?.hidden ?? field.hidden

//   if (isHidden) return null

//   // isActionOnly — render button directly without label wrapper
//   // The button itself is rendered by SmartField; FieldWrapper just provides
//   // the grid column span so layout stays consistent.
//   if (field.isActionOnly) {
//     const wrapSty = field.styles?.wrapper
//     return (
//       <div style={{
//         gridColumn: `span ${Math.min(colspan, 24)}`,
//         display: 'flex',
//         alignItems: 'flex-end',
//         paddingBottom: 2,
//         ...wrapSty,
//       }}>
//         {children}
//       </div>
//     )
//   }

//   const labelSty = field.styles?.label
//   const wrapSty  = field.styles?.wrapper

//   const label = !field.noLabel ? (
//     <label style={{
//       display: 'flex', alignItems: 'center', gap: 3,
//       fontSize: 12, fontWeight: 600, color: '#374151',
//       whiteSpace: 'nowrap',
//       ...(isHorizontal
//         ? { minWidth: 120, flexShrink: 0, marginRight: 8 }
//         : { marginBottom: 5, overflow: 'hidden', textOverflow: 'ellipsis' }
//       ),
//       ...labelSty,
//     }}>
//       {field.caption || field.name}
//       {!field.allowEmpty && (
//         <span style={{ color: '#dc2626', fontSize: 13, lineHeight: 1 }}>*</span>
//       )}
//     </label>
//   ) : null

//   return (
//     <div style={{
//       gridColumn: `span ${Math.min(colspan, 24)}`,
//       display: isHorizontal ? 'flex' : 'block',
//       alignItems: isHorizontal ? 'center' : undefined,
//       ...wrapSty,
//     }}>
//       {label}
//       <div style={{ flex: isHorizontal ? 1 : undefined }}>{children}</div>
//     </div>
//   )
// }

export function FieldWrapper({ field, children, colspan = 1, rowspan, colStart, suppressInlineDisplay = false }: {
  field: IField
  children: React.ReactNode
  colspan?: number
  rowspan?: number
  colStart?: number
  suppressInlineDisplay?: boolean
}) {
  // Must use useFormState (not useContext) so FieldWrapper re-renders when
  // _setFieldHidden() calls notify() — useContext alone does not subscribe.
  const ctx = useFormState()
  const isHidden = ctx?.fieldOverrides?.[field.name]?.hidden ?? field.hidden
  if (isHidden) return null

  const gridStyles: React.CSSProperties = suppressInlineDisplay ? {} : {
    // Grid items default to min-width:auto (min-content), which makes wide
    // inputs/labels push the grid past its container on narrow screens.
    // minWidth:0 prevents the cell from expanding; overflow:clip clips overflow
    // without creating a new stacking context (so dropdown portals still show).
    minWidth: 0,
    overflow: 'clip',
    ...(colStart  && { gridColumnStart: colStart }),
    ...(colspan   && { gridColumnEnd:   `span ${Math.min(colspan, 24)}` }),
    ...(rowspan   && { gridRowEnd:      `span ${rowspan}` }),
  }

  if (field.isActionOnly) {
    return (
      <div style={{
          ...gridStyles,
        display: suppressInlineDisplay ? undefined : 'flex',
        alignItems: suppressInlineDisplay ? undefined : 'flex-end',
        paddingBottom: suppressInlineDisplay ? undefined : 2,
        ...resolveThemeTokens(field.styles?.wrapper),
      }}>
        {children}
      </div>
    )
  }

  // undefined/null = default Vertical; only explicit 'horizantol' makes it horizontal
  const isHorizontal = field.layoutOrientation === 'horizantol'

  const captionHasBreak = (field.caption || field.name || '').includes('~')
  const _fieldLabelPrimary = getPrimary()
  const label = !field.noLabel ? (
    <label className={field.allowEmpty === false ? 'css-label-required' : undefined} style={{
      display: suppressInlineDisplay ? undefined : (captionHasBreak ? 'block' : 'flex'),
      alignItems: captionHasBreak ? undefined : 'center',
      gap: captionHasBreak ? undefined : 4,
      fontSize: 'var(--pf-label-size, 12px)' as any,
      fontWeight: 500,
      fontFamily: 'var(--pf-font)' as any,
      color: '#475569',
      whiteSpace: captionHasBreak ? 'normal' : 'nowrap',
      ...(!suppressInlineDisplay && (isHorizontal
        ? { minWidth: 120, flexShrink: 0, marginRight: 8 }
        : { marginBottom: 4 }
      )),
      ...ensureReadable(resolveThemeTokens(field.styles?.label), '#ffffff'),   // readable on any theme
      ...(field.allowEmpty === false
        ? { fontWeight: 600, color: '#334155' }
        : {}),
    }}>
      {!captionHasBreak && (field as any).captionIcon && (
        <span style={{ color: _fieldLabelPrimary, fontSize: 12, lineHeight: 1, flexShrink: 0 }}>{(field as any).captionIcon}</span>
      )}
      {(() => {
        const raw = field.caption || field.name
        if (!raw) return raw
        // Resolve {varname} tokens using app variables from FormService context
        const vars: Record<string, any> = { ...(ctx?.appVars ?? {}), ...(ctx?.values ?? {}) }
        const resolved = raw.includes('{')
          ? raw.replace(/\{([^}]+)\}/g, (_: string, key: string) => {
              const val = vars[key]
              return val != null ? String(val) : `{${key}}`
            })
          : raw
        // ~ acts as a line-break marker in captions (e.g. "Order Received~Date")
        if (!resolved.includes('~')) return resolved
        const parts = resolved.split('~')
        return parts.map((part: string, i: number) => (
          <span key={i} style={{ display: 'block' }}>
            {part}
            {/* Put asterisk inline after the last segment */}
            {i === parts.length - 1 && !field.allowEmpty && (
              <span style={{ color: '#dc2626', fontSize: 13, lineHeight: 1, marginLeft: 2 }}>*</span>
            )}
          </span>
        ))
      })()}
      {/* Asterisk for non-~ captions: rendered here. For ~ captions it's inside the last segment above */}
      {!field.allowEmpty && !captionHasBreak && (
        <span style={{ color: '#dc2626', fontSize: 13, lineHeight: 1 }}>*</span>
      )}
    </label>
  ) : null

  return (
    <div data-fieldname={field.name} style={{
        ...gridStyles,
      display: suppressInlineDisplay ? undefined : (isHorizontal ? 'flex' : 'block'),
      alignItems: (!suppressInlineDisplay && isHorizontal) ? 'center' : undefined,
      ...resolveThemeTokens(field.styles?.wrapper),
      position: 'relative',
      ...(field.styles?.label?.fontWeight ? { '--css-form-fontweight': String(field.styles.label.fontWeight) } as any : {}),
    }}>
      {/* Debug: field name badge — visible when Ctrl+Shift+D is active */}
      {typeof window !== 'undefined' && (window as any).__cssDebug && (
        <span style={{
          position: 'absolute', top: 0, right: 0, zIndex: 9999,
          background: '#eab308', color: '#1c1917', fontSize: 9,
          fontFamily: 'monospace', padding: '0 3px', borderRadius: '0 0 0 3px',
          pointerEvents: 'none', lineHeight: '14px',
          maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }} title={`${field.name} | ${field.modeOfEntry} | ${field.fieldType}`}>
          {field.name}
        </span>
      )}
      {label}
      <div style={{ flex: (!suppressInlineDisplay && isHorizontal) ? 1 : undefined, minWidth: 0, overflow: 'hidden' }}>
        {children}
      </div>
    </div>
  )
}

// ── SmartField — picks the right component based on modeOfEntry + fieldType ───
// Mirrors BSS getComponentType / createFieldProps logic exactly.
/**
 * Field "Focus Hint" (css-dev → Field Info): a text shown next to the field while it has the
 * keyboard focus. ":fieldname" is replaced by that field's value — the grid row's first, then
 * the form's. Wraps SmartField, so header fields, grid cells and popup cells all get it.
 */
export function SmartField(props: Parameters<typeof SmartFieldCore>[0]) {
  if (!String(((props.field as any)?.focusHint ?? '')).trim()) return <SmartFieldCore {...props} />
  return <FieldHint field={props.field} rowData={props.rowData} formValues={props.formValues} appVars={props.appVars}>
    <SmartFieldCore {...props} /></FieldHint>
}

/**
 * Shows the field's Focus Hint while the field has the keyboard focus OR the mouse is over it.
 * Hover matters for read-only fields: they are disabled or plain text and never get focus
 * (Chrome still sends hover events from disabled inputs). Renders just `children` when the
 * field has no hint. Used by SmartField and by the plain-text cells of grids / popups.
 */
export function FieldHint({ field, rowData, formValues, appVars, children }: {
  field: any; rowData?: any; formValues?: any; appVars?: any; children: React.ReactNode
}) {
  const hint = String(field?.focusHint ?? '').replace(/\s+$/, '')
  if (!hint.trim()) return <>{children}</>
  return <FocusHintHost hint={hint} props={{ rowData, formValues, appVars }}>{children}</FocusHintHost>
}

function FocusHintHost({ hint, props, children }: { hint: string; props: any; children: React.ReactNode }) {
  const ctx = useContext(FormServiceContext) as any
  const [rect, setRect] = useState<DOMRect | null>(null)
  const targetRef = useRef<HTMLElement | null>(null)
  const focusedRef = useRef(false)
  // the whole field box under this wrapper (not a small inner span)
  const boxOf = (el: HTMLElement, wrap: HTMLElement): HTMLElement => {
    let cur: HTMLElement = el
    while (cur.parentElement && cur.parentElement !== wrap) cur = cur.parentElement
    return cur
  }
  const fmt = (v: any): string => {
    if (v === null || v === undefined || v === '') return '—'
    if (typeof v === 'object' && !Array.isArray(v)) return String(v.label ?? v.value ?? '—')
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
    const n = typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN
    return Number.isFinite(n) ? n.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : String(v)
  }
  const pick = (obj: any, name: string) => {
    if (!obj) return undefined
    if (name in obj) return obj[name]
    const k = Object.keys(obj).find(x => x.toLowerCase() === name.toLowerCase())
    return k === undefined ? undefined : obj[k]
  }
  const text = hint.replace(/(?<!:):([A-Za-z_]\w*)/g, (m, name: string) => {
    for (const src of [props.rowData, props.formValues, ctx?.values, props.appVars]) {
      const v = pick(src, name)
      if (v !== undefined) return fmt(v)
    }
    return m                                   // unknown name: leave ":name" as typed
  })
  // follow the field while scrolling / resizing
  useEffect(() => {
    if (!rect) return
    const upd = () => { if (targetRef.current) setRect(targetRef.current.getBoundingClientRect()) }
    window.addEventListener('scroll', upd, true); window.addEventListener('resize', upd)
    return () => { window.removeEventListener('scroll', upd, true); window.removeEventListener('resize', upd) }
  }, [!!rect])  // eslint-disable-line react-hooks/exhaustive-deps
  const W = 360
  const below = rect ? (window.innerHeight - rect.bottom > 150 || rect.top < 150) : true
  return (
    <>
      <span style={{ display: 'contents' }}
        onFocusCapture={e => {
          focusedRef.current = true
          targetRef.current = e.target as HTMLElement; setRect((e.target as HTMLElement).getBoundingClientRect())
        }}
        onBlurCapture={e => {
          const next = e.relatedTarget as Node | null
          if (next && (e.currentTarget as any).contains?.(next)) return
          focusedRef.current = false
          setRect(null)
        }}
        onMouseOverCapture={e => {
          if (focusedRef.current) return
          const box = boxOf(e.target as HTMLElement, e.currentTarget as HTMLElement)
          if (targetRef.current === box && rect) return
          targetRef.current = box; setRect(box.getBoundingClientRect())
        }}
        onMouseOutCapture={e => {
          if (focusedRef.current) return
          const next = e.relatedTarget as Node | null
          if (next && (e.currentTarget as any).contains?.(next)) return
          setRect(null)
        }}>
        {children}
      </span>
      {rect && createPortal(
        <div role="tooltip" style={{
          position: 'fixed', zIndex: 5000, pointerEvents: 'none',
          left: Math.max(8, Math.min(rect.left, window.innerWidth - W - 8)),
          ...(below ? { top: rect.bottom + 4 } : { bottom: window.innerHeight - rect.top + 4 }),
          maxWidth: W, background: '#fffbeb', color: '#1f2937', border: '1px solid #fcd34d', borderRadius: 6,
          boxShadow: '0 6px 18px rgba(0,0,0,.15)', padding: '6px 10px',
          fontFamily: "'JetBrains Mono', Consolas, monospace", fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre',
          overflow: 'hidden',
        }}>{text}</div>, document.body)}
    </>
  )
}

function SmartFieldCore({ field, value, onChange, onProgrammaticChange, disabled, readOnly, subReadonly, appName, formValues, appVars, rowData, parentDoc, borderless, rowIdx }: {
  field: IField; value: any; onChange: (name: string, val: any) => void
  onProgrammaticChange?: (name: string, val: any) => void
  disabled?: boolean; readOnly?: boolean
  /** the owning grid row is read-only — a sub grid opened from it opens for viewing */
  subReadonly?: boolean
  appName?: string; formValues?: Record<string, any>; appVars?: Record<string, any>
  rowData?: Record<string, any>; parentDoc?: IDocument; borderless?: boolean; rowIdx?: number
}) {
  const app  = appName ?? appService.appName ?? ''
  const mode = field.modeOfEntry ?? 'Input'

  // Listen for css:focusField dispatched by field.focus() in action scripts
  useEffect(() => {
    const handler = (e: Event) => {
      const { fieldName, rowIndex } = (e as CustomEvent).detail
      if (fieldName !== field.name) return
      // Scope to a specific grid row when rowIndex is given (grid cells share the
      // same data-fieldname, so we must pick the right row); else first match.
      const scope: ParentNode = (typeof rowIndex === 'number'
        ? document.querySelector(`tr[data-rowindex="${rowIndex}"]`)
        : null) ?? document
      const container = scope.querySelector(`[data-fieldname="${fieldName}"]`)
      const el = container?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        'input:not([type="file"]):not([disabled]), select:not([disabled]), textarea:not([disabled])'
      )
      el?.focus()
      ;(el as HTMLInputElement)?.select?.()
    }
    window.addEventListener('css:focusField', handler)
    return () => window.removeEventListener('css:focusField', handler)
  }, [field.name])

  // Read runtime overrides set by action scripts (field.setHidden, field.setReadonly, etc.)
  const ctx = useContext(FormServiceContext)
  const override = ctx?.fieldOverrides?.[field.name]
  const dcOverride = parentDoc ? ctx?.dcOverrides?.[parentDoc.name] : undefined

  // Save-validation errors set by onBeforeSave — show red border + message on the field
  const saveValidationError = (() => {
    if (!ctx?.fieldValidationErrors) return ''
    // Grid field key: "tableName:rowIdx:fieldName"
    if (rowIdx !== undefined && parentDoc) {
      const tbl = parentDoc.tableName || parentDoc.name
      return ctx.fieldValidationErrors[`${tbl}:${rowIdx}:${field.name}`] ?? ''
    }
    // Header field key: fieldName
    return ctx.fieldValidationErrors[field.name] ?? ''
  })()

  // Resolve pattern — mirrors BSS: disabled → readPretty → editable
  // Script overrides take precedence over schema defaults
  // exprMode:'expr' fields are always readonly — they are computed from expressions
  const effectiveHidden   = override?.hidden   ?? field.hidden   ?? false
  const effectiveReadonly = override?.readonly  ?? field.readonly ?? (field.exprMode === 'expr')
  const isDisabled   = disabled || effectiveReadonly || (dcOverride?.readonly ?? false)


  const isReadPretty = readOnly && !disabled

  // Options — must be called before any conditional return (React hooks rules)
  // pass skip=true when hidden so no network call is made
  const allFieldSchemas = ctx?.schema?.documents?.flatMap((d: any) => d.fields) ?? []
  const { options: loadedOptions, loading, reload: reloadOptions, liveSearch, isLive, liveLoadedTerm, crossGrid } = useFieldOptions(field, app, formValues, rowData, appVars, allFieldSchemas, effectiveHidden)

  if (effectiveHidden) return null

  // Row-param detection: check if any SQL bind param comes from rowData
  const sqlParamNames: string[] = (field.sql?.sql ?? '')
    .match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)?.map((m: string) => m.slice(1)) ?? []
  const hasRowParams = (rowData != null && sqlParamNames.some(k => k in rowData)) || crossGrid

  // Script-set options (from loadDatasource) always win, but only for non-row-param fields
  const scriptOptions = (!hasRowParams) ? ctx?.fieldOptions?.[field.name] : undefined
  const options = scriptOptions ?? loadedOptions

  const hasPending = !!(ctx?.pendingSelectValues?.[field.name] !== undefined)
  useEffect(() => {
    if (!ctx || !loadedOptions.length) return
    if (!hasRowParams && !scriptOptions) {
      // Header-only params: share options across all rows via fieldOptions
      ctx.fieldOptions = { ...ctx.fieldOptions, [field.name]: loadedOptions }
    }
    // Only attempt to resolve if there is actually a pending value.
    // Without this guard, every options reload (e.g. after user selects a value
    // and the component re-renders) would call resolvePendingSelectValues and
    // potentially fire OnFieldValueChange a second time.
    if (ctx.pendingSelectValues?.[field.name] !== undefined) {
      ctx.resolvePendingSelectValues?.(field.name, scriptOptions ?? loadedOptions)
    }
  }, [loadedOptions, scriptOptions, hasPending])

  // ── Grid row raw-value resolution ──────────────────────────────────────────
  // When addRow() seeds a grid Select field with a raw primitive (string label like
  // "TDS On Con", string FK id like "10000000000050", or numeric id like 10000000000050),
  // the value is stored as a primitive in the row. Once options load (async SQL fetch
  // with row params like :partycat), match the primitive against loaded options and
  // call onChange with the full option object so the field displays and saves correctly.
  // Covers: addRow({natofpay: "TDS On Con"})  — match by label
  //         addRow({natofpay: "10000000000050"}) — match by FK id string
  //         addRow({natofpay: 10000000000050})   — match by FK id number
  const isRawPrimitive = value !== null && value !== undefined &&
    (typeof value === 'string' || typeof value === 'number') &&
    value !== '' &&
    field.modeOfEntry === 'Select' && field.isReference
  // rawPrimitiveKey — changes when a new raw string value arrives.
  // optionsKey      — changes when option content changes (not just length).
  //
  // Both are needed together:
  //   • rawPrimitiveKey alone: handles "options already loaded, value just changed"
  //   • optionsKey alone:      handles "value unchanged, options re-fetched with
  //                             different row params (e.g. taxyn null→Taxable)"
  //   • Together they cover the fill case where a row-param field (etaxcode uses
  //     :taxyn from same DC) gets options loaded AFTER fill sets the raw string,
  //     AND options.length is the same across fetches (common: same count, diff set).
  const rawPrimitiveKey = isRawPrimitive ? String(value) : ''
  const optionsKey = options.map((o: any) => String(o.value ?? '')).join('|')
  // Latest change callback. The effect below deliberately runs only on value/options
  // changes, so it must not call a callback captured in an earlier render: in a grid
  // that old callback rebuilt the row from an old rows snapshot (e.g. the New-form
  // row with its own random subkeydc2) and wrote it over the record just loaded.
  const latestChangeCbRef = useRef<(n: string, v: any) => void>(onProgrammaticChange ?? onChange)
  latestChangeCbRef.current = onProgrammaticChange ?? onChange
  useEffect(() => {
    if (!isRawPrimitive) return
    const opts = options
    if (!opts.length) return
    // If this field is owned by resolveHiddenAutoSelectFields (_initialValueFields),
    // skip — it will set the full option object and fire OnFieldValueChange itself.
    // Firing here too causes a duplicate OnFieldValueChange with a double-proxied value.
    if ((ctx as any)?._initialValueFields?.has(field.name)) return
    // Re-read the LATEST value from ctx to avoid acting on a stale prop.
    const latestVal = ctx?.values?.[field.name]
    if (latestVal && typeof latestVal === 'object' && 'value' in latestVal) return
    const target = String(value).toLowerCase().trim()
    const matched = opts.find((o: any) =>
      String(o.value ?? '').toLowerCase().trim() === target ||
      String(o.label ?? '').toLowerCase().trim() === target ||
      Object.values(o).some((v: any) => v !== null && v !== undefined &&
        String(v).toLowerCase().trim() === target)
    )
    if (matched) {
      latestChangeCbRef.current(field.name, matched)
    }
  }, [isRawPrimitive, field.name, rawPrimitiveKey, optionsKey])

  // Field-level focus/blur/change events
  const { fireOnFocus, fireOnExit, fireOnValueChange, fireOnUserValueChange, fireOnClick, fireOnAction, fireOnInit } = useFieldEvents(field, rowIdx)

  // Field validation (required + schema validation expression) on blur
  const { error: blurValidationError, onBlur: handleValidationBlur } = useFieldValidation(field, value, formValues)
  // Save-validation error takes priority; falls back to blur-based error
  const validationError = saveValidationError || blurValidationError

  // Wrap fireOnExit to also run validation on field exit
  const handleBlurWithValidation = useCallback(() => {
    handleValidationBlur(value)
    fireOnExit()
  }, [handleValidationBlur, fireOnExit, value])

  // handleChange — called by user interactions only (keyboard, mouse selection)
  // Fires BOTH OnFieldUserValueChange (23) AND OnFieldValueChange (10)
  const handleChange = useCallback((name: string, val: any) => {
    // Clear save-validation error for this field when user edits it
    if (ctx?.fieldValidationErrors?.[name]) {
      ctx.fieldValidationErrors[name] = ''
    }
    if (ctx?.fieldValidationErrors && rowIdx !== undefined && parentDoc) {
      const tbl = parentDoc.tableName || parentDoc.name
      const gridKey = `${tbl}:${rowIdx}:${name}`
      if (ctx.fieldValidationErrors[gridKey]) ctx.fieldValidationErrors[gridKey] = ''
    }
    // Capture the value as it stood BEFORE onChange applies the new one —
    // `value` here is still the pre-change prop, since onChange/setFieldValue
    // hasn't run yet. Without this, oldValue would read as undefined inside
    // OnFieldUserValueChange scripts (the setTimeout below runs after state
    // has already moved on to the new value).
    const _oldValueForEvent = value
    onChange(name, val)
    setTimeout(() => {
      fireOnUserValueChange(_oldValueForEvent)  // user-only (event 23)
      fireOnValueChange(_oldValueForEvent)      // any change (event 10)
    }, 0)
  }, [onChange, fireOnUserValueChange, fireOnValueChange, value])

  // Track the last meaningful (non-null/undefined) value so handleProgrammaticChange
  // can report the correct oldValue even when the field was cleared to null/undefined
  // before auto-select fires (e.g. taxtype cleared when partyledger changes, then
  // auto-selects a new value — oldValue should be the previous GST/IGST, not null).
  const lastMeaningfulValueRef = useRef<any>(undefined)
  useEffect(() => {
    if (value !== null && value !== undefined && value !== '') {
      lastMeaningfulValueRef.current = value
    }
  }, [value])

  // handleProgrammaticChange — called by auto-select, fill, setValue (programmatic)
  // Uses onProgrammaticChange (if provided) so the grid can skip OnRowChange for
  // programmatic value changes (e.g. autoSelect after async TDS resolves).
  // Falls back to onChange for non-grid SmartFields that don't need the distinction.
  const handleProgrammaticChange = useCallback((name: string, val: any) => {
    // Use lastMeaningfulValueRef instead of `value` prop — when auto-select fires
    // after a field is cleared (e.g. taxtype reset when partyledger changes),
    // `value` is already null so we'd lose the old GST/IGST context. The ref
    // preserves the last non-null value across the clear→re-select cycle.
    const _oldValueForEvent = lastMeaningfulValueRef.current
    const cb = onProgrammaticChange ?? onChange
    cb(name, val)
    setTimeout(() => {
      fireOnValueChange(_oldValueForEvent)  // programmatic: no userValueChange
    }, 0)
  }, [onProgrammaticChange, onChange, fireOnValueChange])

  // Auto-select is programmatic — uses handleProgrammaticChange
  // Pass rowIdx as rowKey so adding a new grid row re-triggers auto-select
  useAutoSelect(field, options, value, handleProgrammaticChange, rowIdx)

  // Static designer style (field.styles.control) merged with runtime overrides set
  // by action scripts via field.setStyle({...}) / field.setColor('...') in OnFieldInit
  // or any other event. Script overrides take precedence over the static design-time
  // style since they represent the current intentional state (e.g. validation
  // highlighting, conditional emphasis).
  const controlStyles: React.CSSProperties | undefined = (() => {
    const base = resolveThemeTokens(field.styles?.control)
    const runtimeStyle = resolveThemeTokens(override?.style)
    const runtimeColor = override?.color
    if (!base && !runtimeStyle && !runtimeColor) return undefined
    // text always readable on its background, whatever the theme colour (a designer's
    // {theme.primary} background with fixed white text vanished on light themes)
    return ensureReadable({
      ...(base ?? {}),
      ...(runtimeStyle ?? {}),
      ...(runtimeColor ? { color: runtimeColor } : {}),
    }, (isDisabled || readOnly) ? '#f1f5f9' : '#ffffff')
  })()
  const props: FieldProps = {
    field, value, onChange: handleChange, disabled: isDisabled, readOnly, subReadonly,
    appName: app, formValues, rowData, parentDoc, rowIdx, borderless, controlStyles,
    onFocusEvent:    fireOnFocus,
    onBlurEvent:     handleBlurWithValidation,
    validationError: validationError || undefined,
  }

  // Fire OnFieldInit once on mount
  useEffect(() => { fireOnInit() }, [])

  // Action-only button — must come BEFORE isReadPretty check so buttons
  // always render as buttons even when the form is in read-only view mode.
  if (field.isActionOnly) {
    const primary = getPrimary()
    const btnCaption = override?.caption ?? field.prefix ?? field.caption
    const overrideStyle = override?.style ?? {}
    // controlStyles is built below (line ~5497) but isActionOnly returns early before
    // reaching it — build it inline here so field.styles.control props apply to buttons.
    const btnControlStyle = resolveThemeTokens(field.styles?.control) ?? {}
    const btnRuntimeStyle  = resolveThemeTokens(override?.style) ?? {}
    return (
      <button
        disabled={isDisabled}
        onClick={() => { if (!isDisabled) { fireOnAction(); fireOnClick() } }}
        style={{
          padding: isDisabled ? '4px 10px' : '7px 16px',
          borderRadius: 4,
          border: `1px solid ${isDisabled ? '#d0d8e4' : primary}`,
          background: isDisabled ? '#f5f7fa' : primary,
          color: isDisabled ? '#9ca3af' : '#fff',
          cursor: isDisabled ? 'not-allowed' : 'pointer',
          fontSize: isDisabled ? 11 : 13,
          fontFamily: 'Outfit, sans-serif',
          fontWeight: 500, transition: 'all .2s',
          opacity: isDisabled ? 0.7 : 1,
          ...btnControlStyle,
          ...overrideStyle,
          ...btnRuntimeStyle,
        }}
        onMouseEnter={e => { if (!isDisabled) (e.currentTarget as HTMLElement).style.opacity = '0.85' }}
        onMouseLeave={e => { if (!isDisabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}
      >
        {btnCaption}
      </button>
    )
  }

  // Image fields: always render ImageInput even when readonly — it shows the image
  // but hides action buttons. Must be BEFORE ReadPretty to avoid text path display.
  // Grid mode: compact thumbnail with + upload and × delete buttons
  if (field.isImage || field.imgUpload || field.modeOfEntry === 'Image' || field.imageMode) {
    if (parentDoc?.asGrid) {
      const rawVal = (value as string | null | undefined) ?? ''
      // _grid_img_: prefix = local base64 pending server save
      const rawImg = rawVal.startsWith('_grid_img_:') ? rawVal.slice(11) : rawVal
      // Resolve server path to full URL
      const imgVal = rawImg.startsWith('/') 
        ? `${(apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')}${rawImg}` 
        : rawImg
      const fileRef = React.useRef<HTMLInputElement>(null)
      const [gridImgPreview, setGridImgPreview] = React.useState(false)
      const primary2 = getPrimary()
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 4px' }}>
          {imgVal ? (
            <>
              {gridImgPreview && <ImagePreviewModal src={imgVal} onClose={() => setGridImgPreview(false)} />}
              <img src={imgVal} alt="" style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 4, border: '1px solid #e5e7eb', cursor: 'zoom-in' }}
                onClick={() => setGridImgPreview(true)} />
            </>
          ) : (
            <div style={{ width: 32, height: 32, borderRadius: 4, border: '1px dashed #d1d5db', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 16 }}>🖼</div>
          )}
          {!isReadPretty && !isDisabled && (
            <>
              <button title="Upload image" onClick={() => fileRef.current?.click()}
                style={{ width: 22, height: 22, borderRadius: 4, border: `1px solid ${primary2}`, background: 'transparent', color: primary2, cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>+</button>
              {imgVal && (
                <button title="Remove image" onClick={() => props.onChange?.(field.name, undefined)}
                  style={{ width: 22, height: 22, borderRadius: 4, border: '1px solid #dc2626', background: 'transparent', color: '#dc2626', cursor: 'pointer', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>×</button>
              )}
              <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
                onChange={async e => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  e.target.value = ''
                  // Store base64 with _grid_img_: prefix — uploaded to server on form save
                  const reader2 = new FileReader()
                  reader2.onload = (ev) => {
                    const base64 = ev.target?.result as string
                    props.onChange?.(field.name, '_grid_img_:' + base64)
                  }
                  reader2.readAsDataURL(file)
                }} />
            </>
          )}
        </div>
      )
    }
    return <ImageInput {...props} readOnly={isReadPretty || isDisabled} />
  }

  // For image fields in inactive grid rows — show thumbnail even in ReadPretty
  if ((field.isImage || field.imgUpload || field.modeOfEntry === 'Image' || field.imageMode) && parentDoc?.asGrid && isReadPretty) {
    const rv = (value as string | null | undefined) ?? ''
    const iv = rv.startsWith('_grid_img_:') ? rv.slice(11) : rv
    const src = iv.startsWith('/') ? `${(apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')}${iv}` : iv
    if (!src) return <span style={{ color: '#9ca3af', fontSize: 11 }}>—</span>
    return <img src={src} alt="" style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 4, border: '1px solid #e5e7eb', display: 'block' }} />
  }

  // Read-pretty (view-only label display) — after isActionOnly so buttons always show
  // Also show ReadPretty for disabled Select/lookup fields — avoids "— Select —" showing
  // in grid rows where the field is readonly but options may not have loaded
  const isSelectMode = mode === 'Select' || mode === 'Lookup' || field.selectMode === 'sql'
  const isPretty = field.prettyStyle && isDisabled
  if (isReadPretty || isPretty || (isDisabled && isSelectMode && !readOnly)) {
    const prettyBase: React.CSSProperties = isPretty ? {
      border: 'none',
      borderBottom: 'none',
      background: 'transparent',
      color: '#1a2a3a',
      padding: '4px 0',
      minHeight: 'unset',
    } : {}
    // controlStyles (from field's Styles tab) always win over prettyBase defaults
    return <ReadPretty field={field} value={value} options={options} controlStyle={{ ...prettyBase, ...controlStyles }} />
  }

  // QR reader
  if (field.isQRReader) return <QRReaderInput {...props} />

  // Image upload / register / verify — handled above before ReadPretty

  // Switch / binary
  if (mode === 'Switch' || field.fieldType === 'binary') return <SwitchInput {...props} />

  // Radio group
  if (mode === 'Radio' || field.radioGroupList?.length) {
    return <RadioGroupInput {...props} options={options} />
  }

  // All select variants — CSSSelect handles simple list and multi-column SQL popup
  // Select fields with expr that have NO sql (like cstyleno with selectMode:list+empty listValue)
  // should render as Input. But Select fields with sql+expr (default value exprs) keep Select render.
  const isSelectField = mode === 'Select' || mode === 'MutiSelect'
    || mode === 'SearchableSelect' || mode === 'ListSelect'
    // || field.liveSearch || field.autoSelect
    // || (field.selectMode === 'sql' && !!field.sql?.sql)
    || (field.selectMode === 'list' && !!field.listConfig?.listValue?.length)
    || !!field.listValue?.trim()
    || !!field.radioGroupList?.length

  if (isSelectField) {
    return <CSSSelect {...props} options={options} loading={loading} onReload={reloadOptions} onLiveSearch={isLive ? liveSearch : undefined} liveSearch={isLive} liveLoadedTerm={isLive ? liveLoadedTerm : undefined} />
    
  }

  // Auto-generate (sequence)
  if (mode === 'AutoGenerate') return <AutoGenerateInput {...props} />

  // Numeric
  if (field.fieldType === 'numeric') return <NumberInput {...props} />

  // Date / datetime
  if (field.fieldType === 'date' || field.fieldType === 'datetime') return <DateInput {...props} />

  // Default: text / password / multiline
  return <TextInput {...props} />
}