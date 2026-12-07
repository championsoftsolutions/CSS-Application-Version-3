import axios from 'axios'

// ── apiInstance — mirrors Oracle's apiInstance ────────────────────────────────
// Token is read from sessionStorage matching Oracle's sessionStorage.setItem("token",...)
export const apiInstance = axios.create({ baseURL: '/' })

/** CSRF double-submit header (csrf_token cookie → X-CSRF-Token) for plain fetch() POSTs;
 *  the server rejects state-changing requests without it when CSRF_ENFORCE=true. */
export const csrfHeader = (): Record<string, string> => {
  const t = document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1]
  return t ? { 'X-CSRF-Token': t } : {}
}

apiInstance.interceptors.request.use(cfg => {
  // Primary: sessionStorage (set at login)
  // Fallback: Zustand persist store in localStorage (survives file-dialog focus loss)
  let token = sessionStorage.getItem('css-app-token')
  if (!token) {
    try {
      const stored = localStorage.getItem('css-app-runtime-auth')
      if (stored) token = JSON.parse(stored)?.state?.token ?? null
    } catch { /* ignore */ }
  }
  // Restore to sessionStorage if recovered from localStorage so future calls work
  if (token && !sessionStorage.getItem('css-app-token')) {
    sessionStorage.setItem('css-app-token', token)
  }
  if (token) cfg.headers.Authorization = `Bearer ${token}`

  // CSRF protection — send cookie value as header for state-changing requests
  // Server validates X-CSRF-Token === csrf_token cookie (double-submit pattern)
  if (cfg.method && !['get','head','options'].includes(cfg.method.toLowerCase())) {
    const csrfToken = document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1]
    if (csrfToken) cfg.headers['X-CSRF-Token'] = csrfToken
  }

  return cfg
})

apiInstance.interceptors.response.use(
  res => res,
  err => {
    if (err.response?.status === 403 && err.response?.data?.status === false) {
      return Promise.resolve(err.response)
    }
    // Admin deactivated this user mid-session or killed the session — force logout immediately
    if (err.response?.status === 403 && err.response?.data?.code === 'USER_INACTIVE') {
      const reason = err.response.data.reason
      const msg = reason === 'session_expired'
        ? 'Your session has been terminated by an administrator.'
        : (err.response.data.message || 'Your account has been deactivated.')
      alert(msg)
      const lastApp = sessionStorage.getItem('css-app-appname')
      sessionStorage.clear()
      window.location.href = lastApp ? `/app/${lastApp}` : '/app/login'
      return Promise.reject(err)
    }
    return Promise.reject(err)
  }
)

// ── App list  (mirrors Oracle GET /app/application) ──────────────────────────
export const getApps = () => apiInstance.get('/api/v3/app/apps/Application')

// ── Login  (mirrors Oracle POST /:appname/login/buildusers) ──────────────────
export const loginApp = (app: string, username: string, password: string) =>
  apiInstance.post(`/api/app-users/${app}/login`, { username, password })

/** 2FA (TOTP) after the password — users with "2FA for css-app" (css-admin → Users) */
export const mfaSetup  = (app: string, mfaToken: string) =>
  apiInstance.post(`/api/app-users/${app}/mfa/setup`, { mfaToken })
export const mfaVerify = (app: string, mfaToken: string, body: { code?: string; backupCode?: string }) =>
  apiInstance.post(`/api/app-users/${app}/mfa/verify`, { mfaToken, ...body })

// ── Logout  (removes the user's cssconnections row) ──────────────────────────
export const logoutApp = (app: string) =>
  apiInstance.post(`/api/app-users/${app}/logout`)

// ── Menu list  (mirrors Oracle POST /:appname/login/appmenu) ─────────────────
export const getMenuList = (app: string) =>
  apiInstance.get(`/api/app-users/${app}/menu`)

// ── Form datafile  (mirrors Oracle GET :appname/app/form/:name) ──────────────
export const getFormData = (app: string, name: string) =>
  apiInstance.get(`/api/app-users/${app}/forms/${name}`)

// ── Report list ───────────────────────────────────────────────────────────────
export const getReports = (app: string) =>
  apiInstance.get(`/api/app-users/${app}/reports`)

// ── Single report full data ───────────────────────────────────────────────────
export const getReportData = (app: string, iviewId: number) =>
  apiInstance.get(`/api/app-users/${app}/reports/${iviewId}`)

// ── Execute DDL/DML — runs non-SELECT SQL (CREATE VIEW, INSERT, UPDATE etc.) ──
export const executeSQL = (app: string, sql: string, params?: Record<string, any>) =>
  apiInstance.post(`/api/app-users/${app}/execute`, { sql, params: params ?? {} })

// ── App properties  (mirrors Oracle POST /app/appproperty/view) ───────────────
export const getAppProps = (app: string) =>
  apiInstance.get(`/api/v3/app/appprops/${app}`)

// ── Query data — runs SELECT and returns actual rows (used by AppParameterModal)
// In-flight dedup: identical requests that fire before the first one resolves share one Promise.
// Keyed by app+sql+params so only truly identical requests are deduplicated.
const _queryInflight = new Map<string, Promise<any>>()
// params in a stable key order (the same params built in another order are still the same request)
const _sortedJson = (o: Record<string, any>) => JSON.stringify(Object.keys(o).sort().reduce((a: any, k) => { a[k] = o[k]; return a }, {}))
/** queryData extra for a form field's OWN SQL (its list options): the server reads the SQL from the saved
 *  form, so it is not sent. formName = the open screen (falls back to the field's tScreen). */
export const fieldSqlRef = (formName: any, field: { name?: string; tScreen?: string } | null | undefined): { formname?: string; fieldname?: string } => {
  const formname = String(formName || field?.tScreen || '').trim()
  return formname && field?.name ? { formname, fieldname: field.name } : {}
}
/** FNV-1a of the trimmed SQL — the server compares it with the saved field's SQL (same function there). */
export const sqlHash = (s: string) => { let h = 0x811c9dc5; for (const ch of String(s ?? '').trim()) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16) }
export const queryData = (app: string, sql: string, params?: Record<string, any>, paramTypes?: Record<string, string>, extra?: { search?: string; searchCols?: string[]; limit?: number; fieldname?: string; formname?: string; noCache?: boolean; _svrQuery?: string }) => {
  // formname + fieldname (a list field of a saved form): the SQL is NOT sent — the server reads it from the
  // form. When the saved form has no / another SQL for the field (unsaved preview, form changed since the
  // screen opened) the server says so and the request goes again with the SQL.
  const url = `/api/app-users/${app}/query`
  // _svrQuery names the field too (SVR-expression query) — then fieldname is not added (it would mask PII)
  const byRef = !!(extra?.formname && (extra?.fieldname || extra?._svrQuery) && sql?.trim())
  const post = (body: Record<string, any>) => {
    if (!byRef) { const { formname: _f, ...b } = body; return apiInstance.post(url, { sql, ...b }) }
    return apiInstance.post(url, { ...body, formname: extra!.formname, ...(extra!.fieldname ? { fieldname: extra!.fieldname } : {}), sqlhash: sqlHash(sql) })
      .catch(e => {
        const code = e?.response?.data?.code
        if (code === 'FIELD_SQL_NOT_FOUND' || code === 'FIELD_SQL_CHANGED') { const { formname: _f, ...b } = body; return apiInstance.post(url, { sql, ...b }) }
        throw e
      })
  }
  // noCache: the same SQL asked twice must really be asked twice — a sequence
  // query (MAX(no)+1) run once per imported record would otherwise be served
  // the first record's answer and every record would get the same number.
  if (extra?.noCache) {
    const { noCache: _nc, ...rest } = extra
    return post({ params: params ?? {}, paramTypes: paramTypes ?? {}, ...rest })
  }
  // Dedup identical selects — also when extra only names the field (fieldname: logging, not a different query);
  // live search (search / searchCols / limit) must always fire.
  // _svrQuery = SVR expr field query — must always go to server (ENC-scan, plain decrypt).
  const onlyName = !!extra && extra.search === undefined && !extra.searchCols?.length && extra.limit === undefined && !extra._svrQuery
  if (!extra || onlyName) {
    const key = app + '|' + sql.trim() + '|' + _sortedJson(params ?? {})
    const inflight = _queryInflight.get(key)
    if (inflight) return inflight
    const promise = post({ params: params ?? {}, paramTypes: paramTypes ?? {}, ...(onlyName ? { fieldname: extra!.fieldname } : {}) })
    _queryInflight.set(key, promise)
    promise.finally(() => setTimeout(() => _queryInflight.delete(key), 500))
    return promise
  }
  return post({ params: params ?? {}, paramTypes: paramTypes ?? {}, ...(extra ?? {}) })
}

// ── Session validity check — polled every 60s to detect kick/deactivation ────
export const checkSession = (app: string) =>
  apiInstance.get(`/api/app-users/${app}/session`)

// ── Record locking ────────────────────────────────────────────────────────────
// acquireRecordLock — try to get exclusive access; returns { locked, lockedBy?, lockedAt? }
export const acquireRecordLock = (app: string, form: string, recId: number | string) =>
  apiInstance.post(`/api/app-users/${app}/form/${form}/${recId}/lock`)

// releaseRecordLock — give up lock when leaving the record
export const releaseRecordLock = (app: string, form: string, recId: number | string) =>
  apiInstance.delete(`/api/app-users/${app}/form/${form}/${recId}/lock`)

// releaseRecordLockBeacon — same as releaseRecordLock, but survives the page being closed.
// axios is cancelled when the tab unloads; fetch(keepalive) is still delivered, so a lock is
// not left behind for the whole TTL when the user simply closes the tab or the browser.
export const releaseRecordLockBeacon = (app: string, form: string, recId: number | string) => {
  try {
    let token = sessionStorage.getItem('css-app-token')
    if (!token) {
      try { token = JSON.parse(localStorage.getItem('css-app-runtime-auth') || '{}')?.state?.token ?? null } catch { /* ignore */ }
    }
    if (!token) return
    void fetch(`/api/app-users/${app}/form/${form}/${recId}/lock`, {
      method: 'DELETE', keepalive: true,
      headers: { Authorization: `Bearer ${token}`, ...csrfHeader() },
    }).catch(() => {})
  } catch { /* best effort */ }
}

// checkRecordLock — peek at lock without acquiring (list-view badge)
export const checkRecordLock = (app: string, form: string, recId: number | string) =>
  apiInstance.get(`/api/app-users/${app}/form/${form}/${recId}/lock`)

// ── Select param — runs SELECT with named params, returns rows + meta ─────────
/** limit: max rows (server default 500 — dropdown lists); report sub reports pass more */
export const selectparam = (app: string, sql: string, params?: Record<string, any>, limit?: number) =>
  apiInstance.post(`/api/app-users/${app}/selectparam`, { sql, params: params ?? {}, ...(limit ? { limit } : {}) })
// ── Dashboard Builder API ─────────────────────────────────────────────────────
// ── Dashboard inmemory cache — one JSON file per dashboard ───────────────────
const safeName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)

// Read full dashboard cache → { ts, components: { compName: { rows } } }
export const getDashCache = (app: string, dash: string) =>
  apiInstance.get<{ ts: number; components: Record<string, { rows: any[] }> }>(
    `/api/dash-cache/${app}/${encodeURIComponent(safeName(dash))}`
  ).then(r => r.data).catch(() => null)

// Write one component into the dashboard cache file (server merges)
export const setDashCache = (app: string, dash: string, comp: string, rows: any[]) =>
  apiInstance.post(
    `/api/dash-cache/${app}/${encodeURIComponent(safeName(dash))}`,
    { comp: safeName(comp), rows }
  ).catch(() => {})

// Write ALL components at once (bulk save — one network call)
export const setDashCacheBulk = (app: string, dash: string, components: Record<string, { rows: any[] }>) =>
  apiInstance.post(
    `/api/dash-cache/${app}/${encodeURIComponent(safeName(dash))}/bulk`,
    { components }
  ).catch(() => {})

// Delete dashboard cache file
export const clearDashCache = (app: string, dash: string) =>
  apiInstance.delete(`/api/dash-cache/${app}/${encodeURIComponent(safeName(dash))}`).catch(() => {})

export const getDashboards     = (app: string) =>
  apiInstance.get(`/api/dashboard/dashboards/${app}`)
export const runDashboardQuery = (app: string, sql: string, params: Record<string, any>) =>
  apiInstance.post(`/api/dashboard/query/${app}`, { sql, params, limit: 500 })
// ── cView API ─────────────────────────────────────────────────────────────────
export const getCViews   = (app: string, ids?: string) =>
  apiInstance.get(`/api/dashboard/cviews/${app}${ids ? `?ids=${encodeURIComponent(ids)}` : ''}`)
export const runCViewSQL = (app: string, sql: string, params: Record<string, any> = {}, limit = 5000) =>
  apiInstance.post(`/api/dashboard/query/${app}`, { sql, params, limit })

export const runCViewDML = (app: string, sql: string, params: Record<string, any> = {}) =>
  apiInstance.post(`/api/dashboard/exec/${app}`, { sql, params })