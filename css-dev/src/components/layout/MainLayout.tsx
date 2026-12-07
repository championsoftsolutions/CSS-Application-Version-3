import { useState, useEffect } from 'react'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../../store/auth'
import toast, { Toaster } from 'react-hot-toast'
import { useIdleLogout } from '../../hooks/useIdleLogout'
import TwoFactorModal from '../TwoFactorModal'
import { NexGenWord } from '../NexGenBrand'
import { useAskNotificationPermission, useIdleNotification, notifySessionExpired } from '../../hooks/useIdleNotification'

// ── Idle logout settings ─────────────────────────────────────────────────────
// Production: 30 minutes, warning for the last 60 seconds.
// (For a quick test set IDLE_TIMEOUT_MIN = 1 and IDLE_WARN_SEC = 20.)
// `: number` keeps TypeScript from narrowing to a literal type, so the
// singular/plural check below compiles whatever value is set here.
const IDLE_TIMEOUT_MIN: number = 30
const IDLE_WARN_SEC: number    = 60

const LOGO = (size: number) => (
  <img src="/develop/css-logo.png" alt="CSS Logo" width={size} height={size} style={{ objectFit: 'contain', borderRadius: 4 }} />
)

const NAV = [
  { path: '/home/forms',     icon: FormIcon,     label: 'Forms' },
  { path: '/home/reports',   icon: ReportIcon,   label: 'Reports' },
  { path: '/home/pages',     icon: PagesIcon,    label: 'Pages' },
  { path: '/home/dashboard', icon: DashIcon,     label: 'Dashboard' },
  { path: '/home/cview',     icon: CViewIcon,    label: 'cView' },
  { path: '/home/sql',       icon: SqlIcon,      label: 'SQL Editor' },
  { path: '/home/menu',      icon: MenuIcon,     label: 'Menu Builder' },
  { path: '/home/functions', icon: JSIcon,       label: 'JS Functions' },
  { path: '/home/settings',  icon: SettingsIcon, label: 'Settings' },
  { path: '/home/release-notes', icon: NotesIcon, label: 'Release Notes' },
  // { path: '/home/parameters', icon: ParamsIcon,  label: 'App Parameters' },
]

/** SQL Editor (pages/sql): schema tree, tabbed SQL editors, results */
function SqlIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="12" cy="5" rx="8" ry="3"/>
      <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/>
      <path d="M4 11v6c0 1.66 3.58 3 8 3"/>
      <path d="M17 15l-2 2.5 2 2.5M20 15l2 2.5-2 2.5"/>
    </svg>
  )
}

/** what changed in each build (tools/release.js) */
function NotesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 14.4 7.2 16.9l.9-5.4L4.2 7.7l5.4-.8z"/>
      <path d="M8 21h8"/>
    </svg>
  )
}

function FormIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2"/>
      <path d="M3 9h18M9 21V9"/>
    </svg>
  )
}
function ReportIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
      <polyline points="14 2 14 8 20 8"/>
      <line x1="8" y1="13" x2="16" y2="13"/>
      <line x1="8" y1="17" x2="16" y2="17"/>
    </svg>
  )
}
function CViewIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="9" height="9" rx="1"/><rect x="13" y="2" width="9" height="9" rx="1"/>
      <rect x="2" y="13" width="9" height="9" rx="1"/><rect x="13" y="13" width="9" height="9" rx="1"/>
      <path d="M6 6h.01M18 6h.01M6 18h.01M18 18h.01"/>
    </svg>
  )
}
function DashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
      <rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
    </svg>
  )
}
function SettingsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3"/>
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  )
}

function JSIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
      <polyline points="14 2 14 8 20 8"/>
      <path d="M10 13v4a1 1 0 0 0 1 1h2"/><path d="M16 13l-2 4 2 4"/>
    </svg>
  )
}


function ParamsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h16M4 12h16M4 18h7"/>
      <circle cx="19" cy="18" r="3"/>
      <path d="M19 15v6"/>
    </svg>
  )
}
function MenuIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="3" y1="6" x2="21" y2="6"/>
      <line x1="3" y1="12" x2="15" y2="12"/>
      <line x1="3" y1="18" x2="18" y2="18"/>
      <polyline points="17 9 20 12 17 15"/>
    </svg>
  )
}

function PagesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2"/>
      <line x1="3" y1="9" x2="21" y2="9"/>
      <line x1="12" y1="9" x2="12" y2="21"/>
    </svg>
  )
}

export default function MainLayout() {
  const { user, app, logout } = useAuthStore()
  const navigate  = useNavigate()
  const location  = useLocation()
  const [collapsedPref, setCollapsed] = useState(false)
  // Phones: the side menu is a drawer (☰ in the topbar), always shown full width when open
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches)
  const [drawerOpen, setDrawerOpen] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const h = () => { setIsMobile(mq.matches); if (!mq.matches) setDrawerOpen(false) }
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  useEffect(() => { setDrawerOpen(false) }, [location.pathname])   // choosing a page closes the drawer
  useEffect(() => {
    if (!drawerOpen) return
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false) }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [drawerOpen])
  const collapsed = collapsedPref && !isMobile
  const [show2fa, setShow2fa]     = useState(false)

  const handleLogout = () => { logout(); navigate('/login') }

  // ── Idle session: auto logout after IDLE_TIMEOUT_MIN minutes without activity ──
  const { secondsLeft, stayActive } = useIdleLogout({
    enabled:   !!user,
    timeoutMs: IDLE_TIMEOUT_MIN * 60_000,
    warnMs:    IDLE_WARN_SEC * 1000,
    onTimeout: () => {
      notifySessionExpired()
      logout()
      navigate('/login', { replace: true })
      toast.error(`Session expired after ${IDLE_TIMEOUT_MIN} minute${IDLE_TIMEOUT_MIN === 1 ? '' : 's'} of inactivity. Please sign in again.`, { duration: 8000 })
    },
  })
  // Browser / OS notification for the warning when this tab is hidden or unfocused
  useAskNotificationPermission(!!user)
  useIdleNotification({ secondsLeft, onStay: stayActive })

  const W = collapsed ? 56 : 220

  return (
    <div style={{ display: 'flex', height: '100vh', background: '#f0f2f7', fontFamily: "'Outfit', sans-serif" }}>

      {/* ── Idle warning (last 60 s) ─────────────────────────────────────── */}
      {secondsLeft !== null && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(13,26,58,.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div role="alertdialog" aria-live="assertive" style={{
            width: 360, maxWidth: 'calc(100vw - 32px)', background: '#fff', borderRadius: 12,
            padding: '22px 24px', boxShadow: '0 20px 50px rgba(13,26,58,.3)', textAlign: 'center',
          }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: '#0d1a3a', marginBottom: 6 }}>
              Session about to expire
            </div>
            <div style={{ fontSize: 13, color: '#5b6478', marginBottom: 14 }}>
              No activity for a while. You will be logged out in
            </div>
            <div style={{ fontSize: 32, fontWeight: 700, color: '#ca0c45', fontFamily: "'JetBrains Mono', monospace", marginBottom: 18 }}>
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button onClick={handleLogout} style={{
                padding: '8px 16px', borderRadius: 8, border: '1px solid #e5e8f0',
                background: '#fff', color: '#0d1a3a', cursor: 'pointer', fontSize: 13,
              }}>Logout now</button>
              <button onClick={stayActive} autoFocus style={{
                padding: '8px 16px', borderRadius: 8, border: 'none',
                background: '#0747bd', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600,
              }}>Stay signed in</button>
            </div>
          </div>
        </div>
      )}

      {show2fa && app && user?.username && (
        <TwoFactorModal app={app} username={user.username} onClose={() => setShow2fa(false)} />
      )}

      {/* ── Phone: backdrop behind the open drawer ─────────────────────────── */}
      {isMobile && drawerOpen && (
        <div onClick={() => setDrawerOpen(false)} aria-hidden="true"
          style={{ position: 'fixed', inset: 0, background: 'rgba(13,26,58,.45)', zIndex: 1199 }} />
      )}

      {/* ── Sidebar ──────────────────────────────────────────────────────── */}
      <aside style={{
        width: W, minHeight: '100vh', background: '#0d1a3a',
        display: 'flex', flexDirection: 'column',
        transition: 'width .2s ease', overflow: 'hidden',
        flexShrink: 0, position: 'relative', zIndex: 100,
        boxShadow: '2px 0 16px rgba(0,0,0,.25)',
        ...(isMobile ? {
          position: 'fixed', top: 0, left: 0, bottom: 0, minHeight: 0, zIndex: 1200, overflowY: 'auto',
          transform: drawerOpen ? 'none' : 'translateX(-100%)', transition: 'transform .2s ease',
          visibility: drawerOpen ? 'visible' : 'hidden',
        } : {}),
      }}>

        {/* Logo */}
        <div style={{
          padding: collapsed ? '20px 14px' : '20px 20px',
          borderBottom: '1px solid rgba(255,255,255,.08)',
          display: 'flex', alignItems: 'center', gap: 10,
          cursor: 'pointer', transition: 'padding .2s',
        }} onClick={() => isMobile ? setDrawerOpen(false) : setCollapsed(c => !c)}>
          {LOGO(28)}
          {!collapsed && (
            <div>
              <div style={{ lineHeight: 1, marginBottom: 6 }}>
                <NexGenWord color="#fff" size={18} />
              </div>
              <div style={{ color: 'rgba(255,255,255,.55)', fontSize: 10, fontFamily: "'JetBrains Mono', monospace", letterSpacing: '0.01em', whiteSpace: 'nowrap' }}>
                Developer Studio · v3.1
              </div>
            </div>
          )}
        </div>

        {/* App badge */}
        {!collapsed && app && (
          <div style={{
            margin: '12px 12px 4px',
            padding: '7px 12px', borderRadius: 7,
            background: 'rgba(7,71,189,.25)',
            border: '1px solid rgba(7,71,189,.4)',
          }}>
            <div style={{ fontSize: 9, color: 'rgba(255,255,255,.4)', letterSpacing: '0.1em', textTransform: 'uppercase', fontFamily: "'JetBrains Mono', monospace" }}>
              Application
            </div>
            <div style={{ color: '#60a5fa', fontWeight: 700, fontSize: 13, marginTop: 2 }}>
              {app}
            </div>
          </div>
        )}

        {/* Nav items */}
        <nav style={{ flex: 1, padding: '12px 8px' }}>
          {NAV.map(item => {
            const active = location.pathname.startsWith(item.path)
            return (
              <button key={item.path}
                onClick={() => navigate(item.path)}
                title={collapsed ? item.label : undefined}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center',
                  gap: collapsed ? 0 : 12,
                  justifyContent: collapsed ? 'center' : 'flex-start',
                  padding: collapsed ? '11px 0' : '11px 12px',
                  borderRadius: 8, border: 'none', cursor: 'pointer',
                  marginBottom: 2,
                  background: active
                    ? 'linear-gradient(90deg, rgba(7,71,189,.6), rgba(7,71,189,.3))'
                    : 'transparent',
                  color: active ? '#fff' : 'rgba(255,255,255,.5)',
                  borderLeft: active ? '3px solid #0747bd' : '3px solid transparent',
                  fontFamily: "'Outfit', sans-serif",
                  fontWeight: active ? 600 : 400, fontSize: 14,
                  transition: 'all .15s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'rgba(255,255,255,.06)'; e.currentTarget.style.color = '#fff' }}
                onMouseLeave={e => { if (!active) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'rgba(255,255,255,.5)' } }}
              >
                <item.icon />
                {!collapsed && item.label}
              </button>
            )
          })}
        </nav>

        {/* User + logout */}
        <div style={{ padding: '12px 8px', borderTop: '1px solid rgba(255,255,255,.08)' }}>
          {!collapsed && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '9px 12px', borderRadius: 8,
              background: 'rgba(255,255,255,.05)', marginBottom: 8,
            }}>
              <div style={{
                width: 30, height: 30, borderRadius: '50%', flexShrink: 0,
                background: 'linear-gradient(135deg, #0747bd, #ca0c45)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 700, fontSize: 13, color: '#fff',
              }}>
                {user?.username?.[0]?.toUpperCase() || 'U'}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ color: '#fff', fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user?.username}
                </div>
                <div style={{ color: 'rgba(255,255,255,.4)', fontSize: 11, fontFamily: "'JetBrains Mono', monospace" }}>
                  {user?.userrole}
                </div>
              </div>
            </div>
          )}
          <button onClick={() => setShow2fa(true)}
            title={collapsed ? 'Two-factor / backup codes' : undefined}
            style={{
              width: '100%', padding: collapsed ? '9px 0' : '8px 12px', marginBottom: 6,
              borderRadius: 8, border: '1px solid rgba(255,255,255,.15)',
              background: 'transparent', color: 'rgba(255,255,255,.7)',
              cursor: 'pointer', fontSize: 12, fontWeight: 600,
              fontFamily: "'Outfit', sans-serif",
              display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'flex-start',
              gap: 8, transition: 'all .15s',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,.08)'; e.currentTarget.style.color = '#fff' }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'rgba(255,255,255,.7)' }}
          >
            <span aria-hidden>🔐</span>{!collapsed && 'Two-factor / Backup codes'}
          </button>
          <button onClick={handleLogout}
            title={collapsed ? 'Logout' : undefined}
            style={{
              width: '100%', padding: collapsed ? '9px 0' : '8px 12px',
              borderRadius: 8, border: '1px solid rgba(202,12,69,.3)',
              background: 'transparent', color: 'rgba(202,12,69,.8)',
              cursor: 'pointer', fontSize: 12, fontWeight: 600,
              fontFamily: "'Outfit', sans-serif",
              display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'flex-start',
              gap: 8, transition: 'all .15s',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'rgba(202,12,69,.12)'; e.currentTarget.style.color = '#ca0c45' }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'rgba(202,12,69,.8)' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
              <polyline points="16 17 21 12 16 7"/>
              <line x1="21" y1="12" x2="9" y2="12"/>
            </svg>
            {!collapsed && 'Sign out'}
          </button>
        </div>
      </aside>

      {/* ── Main content ─────────────────────────────────────────────────── */}
      <main style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
        {/* Topbar */}
        <div style={{
          height: 52, background: '#fff',
          borderBottom: '1px solid #e5e8f0',
          display: 'flex', alignItems: 'center',
          padding: isMobile ? '0 12px' : '0 24px', gap: isMobile ? 10 : 16,
          boxShadow: '0 1px 4px rgba(0,0,0,.06)',
          flexShrink: 0,
        }}>
          {isMobile && (
            <button onClick={() => setDrawerOpen(true)} aria-label="Open menu" aria-expanded={drawerOpen} style={{
              width: 36, height: 36, borderRadius: 8, border: '1px solid #e5e8f0', background: '#fff', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#0d1a3a', flexShrink: 0,
            }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
            </button>
          )}
          <div style={{ flex: 1, minWidth: 0, fontSize: 13, color: '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {location.pathname.split('/').filter(Boolean).map((seg, i, arr) => (
              <span key={i}>
                <span style={{ color: i === arr.length - 1 ? '#0d1a3a' : '#9ca3af', fontWeight: i === arr.length - 1 ? 600 : 400, textTransform: 'capitalize' }}>
                  {seg}
                </span>
                {i < arr.length - 1 && <span style={{ margin: '0 6px', color: '#d1d5db' }}>/</span>}
              </span>
            ))}
          </div>
          {app && (
            <div style={{
              padding: '4px 12px', borderRadius: 100,
              background: 'rgba(7,71,189,.08)',
              border: '1px solid rgba(7,71,189,.2)',
              fontSize: 12, fontWeight: 600, color: '#0747bd',
              fontFamily: "'JetBrains Mono', monospace",
            }}>
              {app}
            </div>
          )}
        </div>

        {/* Page content */}
        <div style={{ flex: 1, padding: isMobile ? '14px 12px' : '28px 28px', overflow: 'auto' }}>
          <Outlet />
        </div>
      </main>
    </div>
  )
}