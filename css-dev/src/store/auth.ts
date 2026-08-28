import { create } from 'zustand'
import { persist } from 'zustand/middleware'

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
      setAuth: (token, user, app) => set({ token, user, app }),
      logout:  () => set({ token: null, user: null, app: null }),
    }),
    { name: 'css-app-auth' }
  )
)
