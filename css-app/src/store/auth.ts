import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AuthState {
  token:   string | null
  user:    any    | null
  app:     string | null
  isQRLogin: boolean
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
      setAuth: (token, user, app, qrLogin = false) => {
        set({ token, user, app, isQRLogin: qrLogin })
        syncWindowCss(user, app)
        window.dispatchEvent(new Event('css:login'))
      },
      logout: () => {
        set({ token: null, user: null, app: null })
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