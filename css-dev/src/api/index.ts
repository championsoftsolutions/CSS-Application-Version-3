import axios from 'axios'

const api = axios.create({ baseURL: '/' })

// Attach JWT token to every request
api.interceptors.request.use(cfg => {
  const stored = localStorage.getItem('css-app-auth')
  if (stored) {
    try {
      const { state } = JSON.parse(stored)
      if (state?.token) cfg.headers.Authorization = `Bearer ${state.token}`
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
export const getForms   = (app: string)               => api.get(`/api/app-users/${app}/forms`)
export const execPlugin = (app: string, id: string, action: string, param: any) =>
  api.post(`/api/plugins/${app}/${encodeURIComponent(id)}/execute`, { action, param })
export const getPlugins = ()                           => api.get(`/api/plugins`)
// ── Composite Pages (csspages only) ──────────────────────────────────────────
export const getPages   = (app: string)               => api.get(`/api/app-users/${app}/pages`)
export const savePage   = (app: string, data: any)    => api.post(`/api/app-users/${app}/pages`, data)
export const deletePage = (app: string, name: string) => api.delete(`/api/app-users/${app}/pages/${encodeURIComponent(name)}`)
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

export const getAppProps  = (app: string)             => api.get(`/api/v3/app/appprops/${app}`)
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