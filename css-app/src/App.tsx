import { useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { useAuthStore } from './store/auth'
import { AppServiceProvider } from './services/AppServiceContext'
import { appService } from './services/AppService'
import Login   from './pages/Login'
import Home    from './pages/Home'
import QRLogin from './pages/QRLogin'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = useAuthStore(s => s.token)
  // After a page refresh the login is still stored but the app service is empty:
  // rebuild it (app name, variables, app properties) before Home mounts.
  const [ready, setReady] = useState(() => !!appService.appName)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!token || ready) return
    const { user, app } = useAuthStore.getState()
    appService.restoreSession({ token, user, app })
      .then(ok => (ok ? setReady(true) : setFailed(true)))
      .catch(() => setFailed(true))
  }, [token, ready])
  if (!token || failed) return <Navigate to="/login" replace />
  if (!ready) return <div style={{ padding: 24, fontFamily: "'Outfit', sans-serif", color: '#64748b' }}>Loading…</div>
  return <>{children}</>
}

export default function App() {
  return (
    <BrowserRouter basename="/app">
      <AppServiceProvider>
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: '#0e1018', color: '#edf0f7',
              border: '1px solid #1f2436', fontFamily: "'Outfit', sans-serif",
              fontSize: 13,
            },
            success: { iconTheme: { primary: '#22c55e', secondary: '#0e1018' } },
            error:   { iconTheme: { primary: '#ca0c45', secondary: '#0e1018' } },
          }}
        />
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/home"  element={<RequireAuth><Home /></RequireAuth>} />
          <Route path="/qr/:app/:uname/:password" element={<QRLogin />} />
          <Route path="/:app" element={<Login />} />
          <Route path="*"     element={<Navigate to="/login" replace />} />
        </Routes>
      </AppServiceProvider>
    </BrowserRouter>
  )
}