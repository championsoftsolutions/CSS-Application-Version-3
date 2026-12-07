import axios from 'axios'

const api = axios.create({ baseURL: '/' })

// Attach JWT token to every request
api.interceptors.request.use(cfg => {
  const stored = localStorage.getItem('css-app-auth')
  if (stored) {
    try {
      const { state } = JSON.parse(stored)
      if (state?.token) cfg.headers.Authorization = `Bearer ${state.token}`
      // this browser tab's id — the server refuses a save while another tab/user holds the edit lock
      try {
        let cid = sessionStorage.getItem('css-dev-client')
        if (!cid) { cid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; sessionStorage.setItem('css-dev-client', cid) }
        cfg.headers['X-Edit-Client'] = cid
      } catch { /* no sessionStorage */ }
    } catch {}
  }
  // CSRF double-submit cookie
  if (cfg.method && !['get','head','options'].includes(cfg.method.toLowerCase())) {
    const csrfToken = document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1]
    if (csrfToken) cfg.headers['X-CSRF-Token'] = csrfToken
  }
  return cfg
})

// Allow 403 to resolve (not throw) so licence errors reach the .then() handler
api.interceptors.response.use(
  res => res,
  err => {
    if (err.response?.status === 403 && err.response?.data?.status === false) {
      return Promise.resolve(err.response)
    }
    return Promise.reject(err)
  }
)

export const getApps    = ()                          => api.get('/api/v3/app/apps/Developer')
export const loginApp   = (app: string, u: string, p: string) =>
  api.post(`/api/app-users/${app}/login`, { username: u, password: p, client: 'dev' })
// ── Two-factor (TOTP) — second login step for css-dev ────────────────────────
export const mfaSetup  = (app: string, mfaToken: string) =>
  api.post(`/api/app-users/${app}/mfa/setup`, { mfaToken })
export const mfaVerify = (app: string, mfaToken: string, body: { code?: string; backupCode?: string }) =>
  api.post(`/api/app-users/${app}/mfa/verify`, { mfaToken, ...body })
export const mfaStatus = (app: string) =>
  api.get(`/api/app-users/${app}/mfa/status`)
export const mfaRegenerateBackupCodes = (app: string, code: string) =>
  api.post(`/api/app-users/${app}/mfa/backup-codes`, { code })
// ── FastReport (.frx) files of a form (stored in the ReportServer reports folder) ──
export const frxList     = (app: string, form: string) => api.get(`/api/app-users/${app}/frx/${encodeURIComponent(form)}`)
export const frxDownload = (app: string, form: string, name: string) =>
  api.get(`/api/app-users/${app}/frx/${encodeURIComponent(form)}/${encodeURIComponent(name)}`, { responseType: 'blob' })
export const frxUpload   = (app: string, form: string, file: Blob, name: string) => {
  const fd = new FormData(); fd.append('file', file, `${name}.frx`); fd.append('name', name)
  return api.post(`/api/app-users/${app}/frx/${encodeURIComponent(form)}`, fd)
}
// Print designer: run a design's SELECT with test parameters → { data: { rows } }
export const runPrintSql = (app: string, sql: string, params: Record<string, any>) =>
  api.post(`/api/app-users/${app}/query`, { sql, params })
export const frxSetOutput = (app: string, form: string, name: string, output: 'default' | 'pdf' | 'html') =>
  api.put(`/api/app-users/${app}/frx/${encodeURIComponent(form)}/${encodeURIComponent(name)}/settings`, { output })
export const frxImportFr3 = (app: string, form: string, file: File) => {
  const fd = new FormData(); fd.append('file', file, file.name)
  return api.post(`/api/app-users/${app}/frx/${encodeURIComponent(form)}/import-fr3`, fd, { timeout: 180000 })
}
export const frxTicket   = (app: string, form: string, name: string, server: string) =>
  api.post(`/api/app-users/${app}/frx/${encodeURIComponent(form)}/${encodeURIComponent(name)}/ticket`, { server })
export const frxDelete   = (app: string, form: string, name: string) =>
  api.delete(`/api/app-users/${app}/frx/${encodeURIComponent(form)}/${encodeURIComponent(name)}`)
export const getForms   = (app: string)               => api.get(`/api/app-users/${app}/forms`)
/** All data table names in use, with the form (tscreen) that owns each one */
export const getTableNames = (app: string)            => api.get(`/api/app-users/${app}/tablenames`)
export const execPlugin = (app: string, id: string, action: string, param: any) =>
  api.post(`/api/plugins/${app}/${encodeURIComponent(id)}/execute`, { action, param })
export const getPlugins = ()                           => api.get(`/api/plugins`)
// ── Composite Pages (csspages only) ──────────────────────────────────────────
export const getPages   = (app: string)               => api.get(`/api/app-users/${app}/pages`)
export const savePage   = (app: string, data: any)    => api.post(`/api/app-users/${app}/pages`, data)
export const deletePage = (app: string, name: string) => api.delete(`/api/app-users/${app}/pages/${encodeURIComponent(name)}`)
/** Delete a form: drops its data tables and removes its CSS records — refused (409 + message) when a table cannot be dropped */
export const deleteForm = (app: string, name: string) => api.delete(`/api/app-users/${app}/forms/${encodeURIComponent(name)}`)
export const getFormData = (app: string, name: string) => api.get(`/api/app-users/${app}/forms/${name}`)
export const getReports     = (app: string)                      => api.get(`/api/app-users/${app}/reports`)
export const getReportData  = (app: string, iviewId: number)     => api.get(`/api/app-users/${app}/reports/${iviewId}`)
export const saveReport     = (app: string, data: any)           => {
  const id = data?.iviewId ?? data?.iviewid   // IViewData uses iviewId; DB row uses iviewid
  return id
    ? api.put(`/api/app-users/${app}/reports/${id}`, data)
    : api.post(`/api/app-users/${app}/reports`, data)
}
export const deleteReport   = (app: string, iviewId: number)     => api.delete(`/api/app-users/${app}/reports/${iviewId}`)
export const createForm = (app: string, data: { name: string; caption: string; layout?: string }) =>
  api.post(`/api/app-users/${app}/forms`, data)

/** css-app "Developer Mode": one-time code → css-dev session (no password; 2FA was done in css-app) */
export const redeemDevHandoff = (app: string, code: string) =>
  api.post(`/api/app-users/${app}/dev-handoff/redeem`, { code })

// ── Full form save — sends complete IFormBase JSON to Oracle FormBuilder route
// POST (new form) or PUT (update existing) based on tscId presence
// Matches Oracle: tscId present → FormBuilder.updateForm, absent → FormBuilder.newForm
export const saveFormFull = (app: string, data: any) =>
  data?.tscId
    ? api.put(`/api/app-users/${app}/form`, data)
    : api.post(`/api/app-users/${app}/form`, data)

// Execute a SELECT query against the app schema — returns column metaData only (LIMIT 0)
// paramTypes: { paramName: 'date'|'numeric'|'character' } — helps resolve function overloads
export const executeSQL = (app: string, sql: string, paramTypes?: Record<string, string>) =>
  api.post(`/api/app-users/${app}/execute-sql`, { sql, paramTypes: paramTypes ?? {} })

// Execute a SELECT with real params — returns { Data: [rows[], metaData[]] } (Oracle shape)
export const executeSQLWithParams = (app: string, sql: string, params: Record<string, any>) =>
  api.post(`/api/app-users/${app}/selectparam`, { sql, params })

// Run a non-SELECT statement (INSERT / UPDATE / DELETE / DDL) — { status, rowCount, command }
// The server rejects SELECT here; use executeSQLWithParams for those.
// NOTE: this auto-commits — each call is its own transaction.
export const execNonQuery = (app: string, sql: string, params: Record<string, any> = {}) =>
  api.post(`/api/app-users/${app}/execute`, { sql, params })

// Run several statements on one connection inside ONE transaction.
// dryRun = true → the server rolls back at the end, so you see what the script
// WOULD do without keeping it. Used by the SQL Editor's manual-commit mode.
export const execBatch = (
  app: string,
  statements: { sql: string; params?: Record<string, any> }[],
  dryRun = false,
) => api.post(`/api/app-users/${app}/execute-batch`, { statements, dryRun })

export const getAppProps  = (app: string)             => api.get(`/api/v3/app/appprops/${app}`)
/** Table Partition: what converting the existing form tables would do / what blocks it */
export const getPartitionStatus = (app: string, form: string) => api.get(`/api/app-users/${app}/form/${encodeURIComponent(form)}/partition-status`)
/** Convert the existing form tables to partitioned tables: 'drop' (empty tables only) | 'rename' (backup + copy) */
export const convertPartition = (app: string, form: string, mode: 'drop' | 'rename') => api.post(`/api/app-users/${app}/form/${encodeURIComponent(form)}/partition-convert`, { mode })
export const saveAppProps = (app: string, data: any)  => api.put(`/api/v3/app/appprops/${app}`, data)
export const getCssJs     = (app: string)             => api.get(`/api/v3/app/cssjs/${app}`)
export const saveCssJs    = (app: string, code: string) => api.put(`/api/v3/app/cssjs/${app}`, { content: code })

// ── Menu (csspages) API ───────────────────────────────────────────────────────
export const getMenu        = (app: string)             => api.get(`/api/app-users/${app}/menu`)
export const updateMenuBulk = (app: string, menu: any[]) => api.put(`/api/app-users/${app}/menu`, { menu })
export const createMenuItem = (app: string, item: any)  => api.post(`/api/app-users/${app}/menu`, item)
export const patchMenuItem  = (app: string, name: string, data: any) => api.patch(`/api/app-users/${app}/menu/${name}`, data)
export const deleteMenuItem = (app: string, name: string) => api.delete(`/api/app-users/${app}/menu/${name}`)

export default api

// ── Dashboard Builder API ─────────────────────────────────────────────────────
export const getDashboards     = (app: string)                       => api.get(`/api/dashboard/dashboards/${app}`)
export const saveDashboards    = (app: string, dashboards: any[])    => api.put(`/api/dashboard/dashboards/${app}`, { dashboards })
export const runDashboardQuery = (app: string, sql: string, params: Record<string, any>, limit = 500) =>
  api.post(`/api/dashboard/query/${app}`, { sql, params, limit })

// ── cView API ─────────────────────────────────────────────────────────────────
export const getCViews    = (app: string)                    => api.get(`/api/dashboard/cviews/${app}`)
export const saveCView    = (app: string, view: any)         => api.put(`/api/dashboard/cviews/${app}`, view)
export const deleteCView  = (app: string, viewid: string)   => api.delete(`/api/dashboard/cviews/${app}/${viewid}`)
export const runCViewSQL  = (app: string, sql: string, params: Record<string, any> = {}, limit = 50000) =>
  api.post(`/api/dashboard/query/${app}`, { sql, params, limit })

// ── Planning Board API ────────────────────────────────────────────────────────
export const getPlanBoards   = (app: string)                    => api.get(`/api/dashboard/planboards/${app}`)
export const savePlanBoard   = (app: string, board: any)        => api.put(`/api/dashboard/planboards/${app}`, board)
export const deletePlanBoard = (app: string, boardid: string)   => api.delete(`/api/dashboard/planboards/${app}/${boardid}`)