// Reuse the single configured axios instance (token attach + 401->login redirect).
import api from './client'

// ── Auth ──────────────────────────────────────────────────────────────────────
export const login = (email: string, password: string) =>
  api.post('/api/auth/login', { email, password })

// ── Dashboard ─────────────────────────────────────────────────────────────────
export const getDashboardStats = () => api.get('/api/dashboard/stats')

// ── Plugins ───────────────────────────────────────────────────────────────────
// ── Scheduler ─────────────────────────────────────────────────────────────────
export const getSchedules     = ()           => api.get('/api/scheduler')
export const createSchedule   = (data: any)  => api.post('/api/scheduler', data)
export const updateSchedule   = (id: number, data: any) => api.put(`/api/scheduler/${id}`, data)
export const deleteSchedule   = (id: number) => api.delete(`/api/scheduler/${id}`)
export const toggleSchedule   = (id: number) => api.post(`/api/scheduler/${id}/toggle`)
export const runSchedule      = (id: number) => api.post(`/api/scheduler/${id}/run`)
export const getScheduleLogs  = (id: number) => api.get(`/api/scheduler/${id}/logs`)

// ── Plugins ───────────────────────────────────────────────────────────────────
export const getPlugins      = ()           => api.get('/api/plugins')
export const installPlugin   = (id: string) => api.post(`/api/plugins/${encodeURIComponent(id)}/install`)
export const uninstallPlugin = (id: string) => api.post(`/api/plugins/${encodeURIComponent(id)}/uninstall`)
export const execPlugin      = (app: string, id: string, action: string, param: any) =>
  api.post(`/api/plugins/${app}/${encodeURIComponent(id)}/execute`, { action, param })

// ── Applications ──────────────────────────────────────────────────────────────
export const createApplication = (data: {
  lable: string; server: string; service: string; port: string
  dbtype: string;                               // 'postgres'|'oracle'|'mssql'|'mysql'
  user: string; password: string; newUser: string; NewPassword: string
}) => api.post('/api/v3/app/createdb', data)

export const linkDatabase = (data: {
  lable: string; server: string; port?: string; service: string;
  dbtype: string;                               // 'postgres'|'oracle'|'mssql'|'mysql'
  user: string; password: string; schema: string; schemaPassword: string;
}) => api.post('/api/v3/app/linkdb', data)

export const deleteApplication = (lable: string, user: string, password: string) =>
  api.delete(`/api/v3/app/delete/${encodeURIComponent(lable)}`, { data: { user, password } })

export const renameApplication = (oldLable: string, newLable: string) =>
  api.put('/api/v3/app/rename', { oldLable, newLable })

// ── Users ─────────────────────────────────────────────────────────────────────
export const getUsers     = ()              => api.get('/api/users')
export const getUser      = (id: number)    => api.get(`/api/users/${id}`)
export const registerUser = (data: any)     => api.post('/api/auth/register', data)
export const updateUser   = (id: number, data: any) => api.put(`/api/users/${id}`, data)
export const deleteUser   = (id: number)    => api.delete(`/api/users/${id}`)

// ── Roles ─────────────────────────────────────────────────────────────────────
export const getRoles    = ()              => api.get('/api/roles')
export const createRole  = (data: any)     => api.post('/api/roles', data)
export const updateRole  = (id: number, data: any) => api.put(`/api/roles/${id}`, data)
export const deleteRole  = (id: number)    => api.delete(`/api/roles/${id}`)

// ── App Users (per-schema cssusers) ───────────────────────────────────────────
export const getAppList      = ()                           => api.get('/api/app-users/apps')
export const getAppUsers     = (app: string)                => api.get(`/api/app-users/${app}`)
export const createAppUser   = (app: string, data: any)    => api.post(`/api/app-users/${app}`, data)
export const updateAppUser   = (app: string, username: string, data: any) => api.put(`/api/app-users/${app}/${username}`, data)
export const kickAppUser     = (app: string, username: string) => api.post(`/api/app-users/${app}/kick/${username}`)
// ── css-dev two-factor (TOTP) management ─────────────────────────────────────
export const getMfaUsers          = (app: string) => api.get(`/api/app-users/${app}/mfa/users`)
export const resetUserMfa         = (app: string, username: string) => api.post(`/api/app-users/${app}/mfa/users/${encodeURIComponent(username)}/reset`)
export const unlockUserMfa        = (app: string, username: string) => api.post(`/api/app-users/${app}/mfa/users/${encodeURIComponent(username)}/unlock`)
export const regenUserBackupCodes = (app: string, username: string) => api.post(`/api/app-users/${app}/mfa/users/${encodeURIComponent(username)}/backup-codes`)

// ── Export ────────────────────────────────────────────────────────────────────
export const exportApp = (app: string) =>
  api.get(`/api/export/${app}`, { responseType: 'blob' })

export const importApp = (formData: FormData) =>
  // FormData must include: file, lable, server, service, port, user, password,
  //                        newUser, NewPassword, dbtype ('postgres'|'oracle'|'mssql'|'mysql')
  api.post('/api/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } })

export const grantApp = (app: string, user: string, password: string) =>
  api.post(`/api/import/grant/${app}`, { user, password })
export const deleteAppUser   = (app: string, username: string) => api.delete(`/api/app-users/${app}/${username}`)

// ── App Roles (per-schema cssuseraccess; name is the identifier) ──────────────
// A role is just a rollname value in cssuseraccess. The User Roles tab does
// NOT touch cssusergroups — that table is owned by User Groups.
export const getAppRoles            = (app: string)                                  => api.get(`/api/app-users/${app}/roles`)
export const getAppRolePermissions  = (app: string, name: string)                    => api.get(`/api/app-users/${app}/roles/${encodeURIComponent(name)}/permissions`)
export const createAppRole          = (app: string, name: string, permissions: any[]) =>
                                                                                        api.post(`/api/app-users/${app}/roles`, { name, permissions })
export const saveAppRolePermissions = (app: string, name: string, permissions: any[], newName?: string) =>
                                                                                        api.put(`/api/app-users/${app}/roles/${encodeURIComponent(name)}/permissions`, { permissions, newName })
export const deleteAppRole          = (app: string, name: string)                    => api.delete(`/api/app-users/${app}/roles/${encodeURIComponent(name)}`)
export const getAppScreens          = (app: string)                                  => api.get(`/api/app-users/${app}/screens`)

// ── App properties (settings) ─────────────────────────────────────────────────
export const getAppProps  = (app: string)            => api.get(`/api/v3/app/appprops/${app}`)
export const saveAppProps = (app: string, data: any) => api.put(`/api/v3/app/appprops/${app}`, data)

// ── Global app settings (theme/company) from data/app.setting.json ────────────
export const getAppSetting  = (app?: string) => api.get('/api/v3/app/appsetting' + (app ? `?app=${encodeURIComponent(app)}` : ''))
export const saveAppSetting = (data: any, app?: string) => api.put('/api/v3/app/appsetting' + (app ? `?app=${encodeURIComponent(app)}` : ''), data)
export const getLicInfo    = () => api.get('/api/v3/app/licinfo')
export const getLicStatus  = () => api.get('/api/v3/app/licence/status')
export const uploadLicence = (file: File) => {
  const fd = new FormData(); fd.append('file', file)
  return api.post('/api/v3/app/licence/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
}

// ── User Groups (per-schema cssusergroups; userroles CSV holds role names) ────
// One user is assigned ONE group via cssusers.userrole. Login resolves
// group → role names (via the userroles CSV) → unioned cssuseraccess screens.
export const getAppUserGroups     = (app: string)                                                => api.get(`/api/app-users/${app}/usergroups`)
export const getAppUserGroup      = (app: string, id: number)                                    => api.get(`/api/app-users/${app}/usergroups/${id}`)
export const createAppUserGroup   = (app: string, name: string, roles: string[])                 => api.post(`/api/app-users/${app}/usergroups`, { name, roles })
export const updateAppUserGroup   = (app: string, id: number, name: string, roles: string[])    => api.put(`/api/app-users/${app}/usergroups/${id}`, { name, roles })
export const deleteAppUserGroup   = (app: string, id: number)                                    => api.delete(`/api/app-users/${app}/usergroups/${id}`)