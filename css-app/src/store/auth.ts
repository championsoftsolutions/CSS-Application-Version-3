import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AuthState {
  token:   string | null
  user:    any    | null
  app:     string | null
  isQRLogin: boolean
  loginAt:  string | null     // ISO time of this login (kept across page refreshes)
  setAuth: (token: string, user: any, app: string, qrLogin?: boolean) => void
  logout:  () => void
}

// Inject CSS context into window for APK notification client
function syncWindowCss(user: any, app: string | null) {
  if (typeof window === 'undefined') return
  ;(window as any).__css = {
    username:  user?.username || user?.email || '',
    app:       app || '',
    appSecret: '',   // set by APK via URL param or meta tag
  }
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token:   null,
      user:    null,
      app:     null,
      isQRLogin: false,
      loginAt: null,
      setAuth: (token, user, app, qrLogin = false) => {
        set({ token, user, app, isQRLogin: qrLogin, loginAt: new Date().toISOString() })
        syncWindowCss(user, app)
        window.dispatchEvent(new Event('css:login'))
      },
      logout: () => {
        set({ token: null, user: null, app: null, loginAt: null })
        if (typeof window !== 'undefined') {
          ;(window as any).__css = {}
          window.dispatchEvent(new Event('css:logout'))
        }
      },
    }),
    {
      name: 'css-app-runtime-auth',
      // Re-sync window.__css on hydration (page refresh)
      onRehydrateStorage: () => (state) => {
        if (state?.user && state?.app) {
          syncWindowCss(state.user, state.app)
          // Delay so apk-notif-client.js has time to load
          setTimeout(() => window.dispatchEvent(new Event('css:login')), 500)
        }
      },
    }
  )
)

/**
 * When this session logged in: the stored login time, or — for sessions that logged in
 * before loginAt existed — the token's issued-at time (JWT "iat"). null if unknown.
 */
export function getLoginTime(): Date | null {
  const st = useAuthStore.getState() as any
  if (st.loginAt) { const d = new Date(st.loginAt); if (!isNaN(d.getTime())) return d }
  try {
    const part = String(st.token || '').split('.')[1]
    if (part) {
      const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
      if (json?.iat) return new Date(Number(json.iat) * 1000)
    }
  } catch { /* not a JWT */ }
  return null
}