import axios from 'axios'

const api = axios.create({ baseURL: '/' })

api.interceptors.request.use(cfg => {
  const stored = localStorage.getItem('css-auth')
  if (stored) {
    const { state } = JSON.parse(stored)
    if (state?.token) cfg.headers.Authorization = `Bearer ${state.token}`
  }
  // CSRF double-submit cookie
  if (cfg.method && !['get','head','options'].includes(cfg.method.toLowerCase())) {
    const csrfToken = document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1]
    if (csrfToken) cfg.headers['X-CSRF-Token'] = csrfToken
  }
  return cfg
})

// On an expired / invalid / missing token, clear the stored auth and send the
// user back to the login page. The server returns 401 for a missing token and
// 403 ("Token expired." / "Invalid token.") for a bad one, so we handle both —
// but a plain 403 like "Insufficient permissions." must NOT log the user out.
// The login request itself is exempt so wrong credentials show an inline error.
api.interceptors.response.use(
  res => res,
  err => {
    const status = err?.response?.status
    const msg = String(err?.response?.data?.message || '')
    const url = String(err?.config?.url || '')
    const isLoginCall = url.includes('/api/auth/login')
    const isTokenMsg = /^(Token expired\.|Invalid token\.|Access token required\.)$/.test(msg)
    const authFailed = status === 401 || (status === 403 && isTokenMsg)
    if (authFailed && !isLoginCall) {
      try { localStorage.removeItem('css-auth') } catch { /* ignore */ }
      const loginPath = '/admin/login'
      if (window.location.pathname !== loginPath) {
        window.location.replace(loginPath)
      }
    }
    return Promise.reject(err)
  }
)

export default api