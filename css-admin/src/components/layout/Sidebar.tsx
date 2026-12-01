import { NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useContext, useEffect, useState } from 'react'
import { APP_VERSION_SHORT } from '../../version'
import { useAuthStore } from '../../store/auth'
import { ThemeContext } from '../../App'

type NavItem = { to: string; icon: string; label: string; roles: string[] }
type NavGroup = { key: string; label: string; icon: string; items: NavItem[] }

const ALL = ['admin', 'superadmin']
const SUPER = ['superadmin']

/** Sidebar menu, grouped. The route guards in App.tsx follow the same roles. */
export const NAV_GROUPS: NavGroup[] = [
  { key: 'overview', label: 'Overview', icon: '▦', items: [
    { to: '/dashboard',       icon: '▦',  label: 'Dashboard',        roles: ALL },
  ] },
  { key: 'apps', label: 'Applications', icon: '⬡', items: [
    { to: '/applications',    icon: '⬡',  label: 'Applications',     roles: SUPER },
    { to: '/connections',     icon: '⇌',  label: 'Connections',      roles: ALL },
    { to: '/export',          icon: '⬇',  label: 'Export / Import',  roles: SUPER },
    { to: '/appsetting',      icon: '⚙',  label: 'App Settings',     roles: SUPER },
    { to: '/licencesettings', icon: '🔑', label: 'Licence',          roles: SUPER },
    { to: '/plugins',         icon: '⧉',  label: 'Plugins',          roles: SUPER },
  ] },
  { key: 'access', label: 'Users & Access', icon: '◈', items: [
    { to: '/users',           icon: '◈',  label: 'Users',            roles: ALL },
    { to: '/roles',           icon: '◇',  label: 'User Roles',       roles: ALL },
    { to: '/usergroups',      icon: '◉',  label: 'User Groups',      roles: ALL },
    { to: '/security',        icon: '◆',  label: 'Security',         roles: ALL },
  ] },
  { key: 'automation', label: 'Automation & AI', icon: '✨', items: [
    { to: '/scheduler',       icon: '⏱',  label: 'Scheduler',        roles: SUPER },
    { to: '/chatbot',         icon: '🤖', label: 'Chatbot',          roles: SUPER },
    { to: '/ai-agent',        icon: '✨', label: 'AI Form Builder',  roles: SUPER },
  ] },
  { key: 'migration', label: 'Migration', icon: '🔄', items: [
    { to: '/convert',         icon: '🔄', label: 'Convert Database', roles: SUPER },
    { to: '/oracle-migrate',  icon: '🔶', label: 'Oracle Migration', roles: SUPER },
    { to: '/oldapp',          icon: '🔁', label: 'Old Application',  roles: SUPER },
  ] },
  { key: 'tools', label: 'Tools & Reports', icon: '⛓', items: [
    { to: '/dpdp-report',      icon: '🛡️', label: 'DPDP Report',      roles: ALL },
    { to: '/punching-machine', icon: '🖐', label: 'Punching Machine', roles: ALL },
    { to: '/qr-generator',     icon: '⬛', label: 'QR Generator',     roles: ALL },
    { to: '/trace',            icon: '⛓',  label: 'Trace',            roles: ALL },
  ] },
]

/** Routes only a superadmin may open (sidebar + route guard share this list). */
export const SUPERADMIN_ROUTES = NAV_GROUPS.flatMap(g => g.items).filter(i => !i.roles.includes('admin')).map(i => i.to)

const OPEN_KEY = 'css-admin-nav-open'
const readOpen = (): Record<string, boolean> => {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {} } catch { return {} }
}

export default function Sidebar() {
  const { user, logout } = useAuthStore()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { theme, toggleTheme } = useContext(ThemeContext)
  const role = user?.role || 'admin'
  const groups = NAV_GROUPS
    .map(g => ({ ...g, items: g.items.filter(i => i.roles.includes(role)) }))
    .filter(g => g.items.length > 0)

  // open / closed per group, remembered; groups start open
  const [open, setOpen] = useState<Record<string, boolean>>(readOpen)
  const isOpen = (k: string) => open[k] !== false
  const toggle = (k: string) => setOpen(prev => {
    const next = { ...prev, [k]: !(prev[k] !== false) }
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)) } catch { /* private mode */ }
    return next
  })
  // the group of the page being shown always opens (e.g. after a direct link)
  useEffect(() => {
    const g = NAV_GROUPS.find(gr => gr.items.some(i => pathname.startsWith(i.to)))
    if (g && open[g.key] === false) setOpen(prev => ({ ...prev, [g.key]: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  return (
    <aside style={{
      width: 220, height: '100vh', background: 'var(--bg2)',
      borderRight: '1px solid var(--border)', display: 'flex',
      flexDirection: 'column', overflow: 'hidden', position: 'sticky', top: 0,
    }}>
      <div style={{ padding: '16px 16px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <img src="/admin/css-logo.jpeg" alt="CSS Logo" width={30} height={30} style={{ objectFit: 'contain', borderRadius: 6, background: '#fff', padding: 2, flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontFamily: 'var(--font-head)', fontWeight: 800, fontSize: 16, letterSpacing: '-0.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            CSS<span style={{ color: 'var(--accent)' }}>·</span>Admin
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text3)', marginTop: 2 }}>
            v{APP_VERSION_SHORT} PANEL
          </div>
        </div>
      </div>

      <nav style={{ flex: 1, padding: '10px 12px 16px', overflowY: 'auto', overflowX: 'hidden' }}>
        {groups.map(g => {
          const single = g.items.length === 1          // Overview → just its link, no heading
          const opened = single || isOpen(g.key)
          const hasActive = g.items.some(i => pathname.startsWith(i.to))
          return (
            <div key={g.key} style={{ marginBottom: 6 }}>
              {!single && (
                <button type="button" onClick={() => toggle(g.key)} aria-expanded={opened}
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', gap: 6,
                    padding: '8px 8px 6px', background: 'transparent', border: 'none', cursor: 'pointer',
                    fontFamily: 'var(--font-mono)', fontSize: 10.5, fontWeight: 700, letterSpacing: '.08em',
                    textTransform: 'uppercase', color: hasActive ? 'var(--accent)' : 'var(--text3)',
                  }}>
                  <span style={{ flex: 1, textAlign: 'left' }}>{g.label}</span>
                  <span style={{ fontSize: 10, transition: 'transform .15s', transform: opened ? 'rotate(90deg)' : 'none' }}>▸</span>
                </button>
              )}
              {opened && g.items.map(item => (
                <NavLink key={item.to} to={item.to} style={({ isActive }) => ({
                  display: 'flex', alignItems: 'center', gap: 12,
                  padding: '9px 12px', borderRadius: 'var(--radius)',
                  marginBottom: 2, textDecoration: 'none',
                  fontWeight: isActive ? 700 : 500, fontSize: 13,
                  color: isActive ? 'var(--accent)' : 'var(--text2)',
                  background: isActive ? 'rgba(7,71,189,.1)' : 'transparent',
                  borderLeft: isActive ? '2px solid var(--accent)' : '2px solid transparent',
                  transition: 'all .15s',
                })}>
                  <span style={{ fontSize: 15, width: 18, textAlign: 'center' }}>{item.icon}</span>
                  {item.label}
                </NavLink>
              ))}
            </div>
          )
        })}
      </nav>

      <div style={{ padding: '16px', borderTop: '1px solid var(--border)' }}>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '10px 12px', borderRadius: 'var(--radius)',
          background: 'var(--bg3)', marginBottom: 8,
        }}>
          <div style={{
            width: 32, height: 32, borderRadius: '50%',
            background: 'linear-gradient(135deg, var(--accent), var(--accent2))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontWeight: 700, fontSize: 12, color: '#fff', fontFamily: 'var(--font-head)',
          }}>
            {user?.name?.[0]?.toUpperCase() || 'A'}
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600 }}>{user?.name || 'Admin'}</div>
            <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
              {user?.role || 'admin'}
            </div>
          </div>
        </div>
        {/* ── Theme toggle ── */}
        <button onClick={toggleTheme} style={{
          width: '100%', padding: '8px', borderRadius: 'var(--radius)', marginBottom: 6,
          background: 'transparent', border: '1px solid var(--border)',
          color: 'var(--text2)', fontSize: 12, fontWeight: 500, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          transition: 'all .15s',
        }}
          onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--accent)', e.currentTarget.style.color = 'var(--accent)')}
          onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)', e.currentTarget.style.color = 'var(--text2)')}
        >
          <span style={{ fontSize: 14 }}>{theme === 'light' ? '🌙' : '☀'}</span>
          <span>{theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
        </button>

        <button onClick={() => { logout(); navigate('/login') }} style={{
          width: '100%', padding: '8px', borderRadius: 'var(--radius)',
          background: 'transparent', border: '1px solid var(--border)',
          color: 'var(--text2)', fontSize: 12, fontWeight: 500, cursor: 'pointer', transition: 'all .15s',
        }}
          onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--danger)', e.currentTarget.style.color = 'var(--danger)')}
          onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)', e.currentTarget.style.color = 'var(--text2)')}
        >
          Sign out
        </button>
      </div>
    </aside>
  )
}
