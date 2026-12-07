import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { useAuthStore } from './store/auth'
import Login from './pages/Login'
import MainLayout from './components/layout/MainLayout'
import FormsPage from './pages/forms'
import ReportsPage from './pages/reports'
import { DashboardPage } from './pages/dashboard'
import SettingsPage from './pages/settings'
import FunctionsPage from './pages/functions'
import MenuPage from './pages/menu'
import PagesPage from './pages/pages'
import ParametersPage from './pages/parameters/ndex'
import CViewPage from './pages/cview'
import ReleaseNotesPage from './pages/release-notes'
import SqlEditorPage from './pages/sql'


function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = useAuthStore(s => s.token)
  if (!token) return <Navigate to="/login" replace />
  return <>{children}</>
}

export default function App() {
  return (
    <BrowserRouter basename="/develop">
      <Toaster position="top-right" toastOptions={{
        style: { background: '#fff', color: '#0d1a3a', border: '1px solid #e5e8f0', fontFamily: "'Outfit', sans-serif", fontSize: 13 },
        success: { iconTheme: { primary: '#16a34a', secondary: '#fff' } },
        error:   { iconTheme: { primary: '#ca0c45', secondary: '#fff' } },
      }} />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/home" element={<RequireAuth><MainLayout /></RequireAuth>}>
          <Route index        element={<Navigate to="dashboard" replace />} />
          <Route path="forms"     element={<FormsPage />} />
          <Route path="reports"   element={<ReportsPage />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="settings"  element={<SettingsPage />} />
          <Route path="functions" element={<FunctionsPage />} />
          <Route path="menu"      element={<MenuPage />} />
          <Route path="pages"     element={<PagesPage />} />
          <Route path="parameters" element={<ParametersPage />} />
          <Route path="cview"      element={<CViewPage />} />
          <Route path="sql"        element={<SqlEditorPage />} />
          <Route path="release-notes" element={<ReleaseNotesPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  )
}