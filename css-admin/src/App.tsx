import React, { Suspense, useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { useAuthStore } from './store/auth'
import api from './api/client'
import { getAppSetting } from './api'
import Sidebar      from './components/layout/Sidebar'
import Login        from './pages/Login'
import LicencePage  from './pages/Licence'
import Dashboard    from './pages/dashboard'
import Applications from './pages/applications'
import Users        from './pages/users'
import Roles        from './pages/roles'
import UserGroups   from './pages/usergroups'
import Connections  from './pages/Connections'
 
import Plugins      from './pages/plugins'
import ExportPage   from './pages/export'
import ConvertPage  from './pages/convert'
import OracleMigrate from './pages/OracleMigrate'
import OldApp       from './pages/OldApp'
import Security     from './components/layout/Security'
import LicenceSettings from './pages/LicMgr'
import AppSettingPage  from './pages/AppSetting'
import SchedulerPage  from './pages/Scheduler'
import ChatbotPage    from './pages/Chatbot'
import AIAgentAdmin   from './pages/AIAgentAdmin'
import DPDPReport        from './pages/DPDPReport'
import PunchingMachine  from './pages/PunchingMachine'
import QRGenerator      from './pages/QRGenerator'
import TraceBuilder     from './pages/Trace'

// ── Theme context ──────────────────────────────────────────────────────────
export const ThemeContext = React.createContext<{
  theme: string; toggleTheme: () => void
}>({ theme: 'light', toggleTheme: () => {} })

// ── Licence gate wraps the entire admin layout ────────────────────────────────
function AdminLayout() {
  const token = useAuthStore(s => s.token)
  const [licenceOk, setLicenceOk] = useState<boolean | null>(null) // null = checking

  useEffect(() => {
    if (!token) return
    api.get('/api/licence/check')
      .then(({ data }) => setLicenceOk(data.exists))
      .catch(err => {
        // The licence route is auth-only, so a 401/403 here means the token is
        // missing/expired/invalid — the api client redirects to /login.
        // Only a genuine (non-auth) failure means "no licence file".
        const status = err?.response?.status
        if (status !== 401 && status !== 403) setLicenceOk(false)
      })
  }, [token])

  if (!token) return <Navigate to="/login" replace />

  // Still checking
  if (licenceOk === null) {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex',
        alignItems: 'center', justifyContent: 'center',
        background: 'var(--bg)', color: 'var(--text3)',
        fontFamily: 'var(--font-mono)', fontSize: 13,
      }}>
        Checking licence...
      </div>
    )
  }

  // No licence file — show activation page
  if (!licenceOk) {
    return <LicencePage onActivated={() => setLicenceOk(true)} />
  }

  // Licence valid — show full admin panel
  return (
    <div style={{ display: 'flex', minHeight: '100vh' }}>
      <Sidebar />
      <main style={{
        flex: 1, padding: '36px 40px', background: 'var(--bg)', overflowY: 'auto',
      }}>
        <Outlet />
      </main>
    </div>
  )
}


// ── SuperAdminOnly — redirects non-superadmin users ──────────────────────────
function SuperAdminOnly({ children }: { children: React.ReactNode }) {
  const user = useAuthStore(s => s.user)
  return user?.role === 'superadmin' ? <>{children}</> : <Navigate to="/dashboard" replace />
}

export default function App() {
  const [theme, setTheme] = useState<string>(() =>
    localStorage.getItem('css-admin-theme') || 'light'
  )

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('css-admin-theme', theme)
  }, [theme])

  const toggleTheme = () => setTheme(t => t === 'light' ? 'dark' : 'light')
  // Apply the brand colour from data/app.setting.json (theme.light.primary)
  // over the index.css defaults, so the admin theme follows the app setting.
  useEffect(() => {
    getAppSetting()
      .then(({ data }: any) => {
        const t = data?.settings?.theme?.light
        const root = document.documentElement
        if (t?.primary)   root.style.setProperty('--accent',  t.primary)
        if (t?.secondary) root.style.setProperty('--accent2', t.secondary)
      })
      .catch(() => { /* keep index.css defaults if settings unavailable */ })
  }, [])

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
    <BrowserRouter basename="/admin">
      <Toaster position="top-right" toastOptions={{
        style: {
          background: 'var(--bg2)', color: 'var(--text)',
          border: '1px solid var(--border)',
          fontFamily: 'var(--font-body)', fontSize: 13,
        },
        success: { iconTheme: { primary: 'var(--success)', secondary: 'var(--bg2)' } },
        error:   { iconTheme: { primary: 'var(--danger)',  secondary: 'var(--bg2)' } },
      }} />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<AdminLayout />}>
          <Route index                element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard"    element={<Dashboard />} />
          {/* superadmin-only pages are guarded here too — the sidebar hid them, but an admin
              could still open them by typing the URL */}
          <Route path="/applications" element={<SuperAdminOnly><Applications /></SuperAdminOnly>} />
          <Route path="/users"        element={<Users />} />
          <Route path="/connections"   element={<Connections />} />
          <Route path="/roles"        element={<Roles />} />
          <Route path="/usergroups"   element={<UserGroups />} />
          <Route path="/security"         element={<Security />} />
          <Route path="/trace"            element={<TraceBuilder />} />
          <Route path="/appsetting"       element={<SuperAdminOnly><AppSettingPage /></SuperAdminOnly>} />
          <Route path="/licencesettings"  element={<SuperAdminOnly><LicenceSettings /></SuperAdminOnly>} />
          <Route path="/plugins"       element={<SuperAdminOnly><Plugins /></SuperAdminOnly>} />
          <Route path="/export"        element={<SuperAdminOnly><ExportPage /></SuperAdminOnly>} />
          <Route path="/convert"       element={<SuperAdminOnly><ConvertPage /></SuperAdminOnly>} />
          <Route path="/oracle-migrate" element={<SuperAdminOnly><OracleMigrate /></SuperAdminOnly>} />
          <Route path="/oldapp"        element={<SuperAdminOnly><OldApp /></SuperAdminOnly>} />
          <Route path="/scheduler"      element={<SuperAdminOnly><SchedulerPage /></SuperAdminOnly>} />
          <Route path="/chatbot"         element={<SuperAdminOnly><ChatbotPage /></SuperAdminOnly>} />
          <Route path="/ai-agent"        element={<SuperAdminOnly><AIAgentAdmin /></SuperAdminOnly>} />
          <Route path="/dpdp-report"       element={<DPDPReport />} />
          <Route path="/punching-machine"  element={<PunchingMachine />} />
          <Route path="/qr-generator"       element={<QRGenerator />} />
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
    </ThemeContext.Provider>
  )
}