import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { markActivityNow, clearActivity } from '../hooks/useIdleLogout'

interface AuthState {
  token:   string | null
  user:    any | null
  app:     string | null
  setAuth: (token: string, user: any, app: string) => void
  logout:  () => void
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token:   null,
      user:    null,
      app:     null,
      // Fresh login starts a fresh idle clock (a stale timestamp from an old
      // session must not log the user out right after signing in).
      setAuth: (token, user, app) => { markActivityNow(); set({ token, user, app }) },
      logout:  () => { clearActivity(); set({ token: null, user: null, app: null }) },
    }),
    { name: 'css-app-auth' }
  )
)