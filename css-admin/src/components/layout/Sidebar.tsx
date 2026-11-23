import { NavLink, useNavigate } from 'react-router-dom'
import { useContext } from 'react'
import { useAuthStore } from '../../store/auth'
import { ThemeContext } from '../../App'

const allNav = [
  { to: '/dashboard',    icon: '▦', label: 'Dashboard',    roles: ['admin','superadmin'] },
  { to: '/applications', icon: '⬡', label: 'Applications', roles: ['superadmin'] },
  { to: '/connections',   icon: '⇌', label: 'Connections',   roles: ['admin','superadmin'] },
  { to: '/users',        icon: '◈', label: 'Users',        roles: ['admin','superadmin'] },
  { to: '/roles',        icon: '◇', label: 'User Roles',   roles: ['admin','superadmin'] },
  { to: '/usergroups',   icon: '◉', label: 'User Groups',  roles: ['admin','superadmin'] },
  { to: '/security',     icon: '◆', label: 'Security',       roles: ['admin','superadmin'] },
  { to: '/chatbot',      icon: '🤖', label: 'Chatbot',        roles: ['superadmin'] },
  { to: '/ai-agent',     icon: '✨', label: 'AI Form Builder', roles: ['superadmin'] },
  { to: '/appsetting',   icon: '⚙', label: 'App Settings',    roles: ['superadmin'] },
  { to: '/licencesettings', icon: '🔑', label: 'Licence',        roles: ['superadmin'] },
  { to: '/scheduler',    icon: '⏱', label: 'Scheduler',       roles: ['superadmin'] },
  { to: '/export',       icon: '⬇', label: 'Export / Import', roles: ['superadmin'] },
  { to: '/convert',      icon: '🔄', label: 'Convert Database', roles: ['superadmin'] },
  { to: '/oracle-migrate', icon: '🔶', label: 'Oracle Migration',   roles: ['superadmin'] },
  { to: '/oldapp',       icon: '🔁', label: 'Old Application',  roles: ['superadmin'] },
  { to: '/dpdp-report',      icon: '🛡️', label: 'DPDP Report',       roles: ['admin','superadmin'] },
  { to: '/punching-machine', icon: '🖐', label: 'Punching Machine',   roles: ['admin','superadmin'] },
  { to: '/qr-generator',     icon: '⬛', label: 'QR Generator',       roles: ['admin','superadmin'] },
  { to: '/trace',            icon: '⛓', label: 'Trace',              roles: ['admin','superadmin'] },
  { to: '/plugins',          icon: '⧉', label: 'Plugins',            roles: ['superadmin'] },
]

export default function Sidebar() {
  const { user, logout } = useAuthStore()
  const navigate = useNavigate()
  const { theme, toggleTheme } = useContext(ThemeContext)
  const role = user?.role || 'admin'
  const nav = allNav.filter(item => item.roles.includes(role))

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
            v3.0 PANEL
          </div>
        </div>
      </div>

      <nav style={{ flex: 1, padding: '16px 12px', overflowY: 'auto', overflowX: 'hidden' }}>
        {nav.map(item => (
          <NavLink key={item.to} to={item.to} style={({ isActive }) => ({
            display: 'flex', alignItems: 'center', gap: 12,
            padding: '10px 12px', borderRadius: 'var(--radius)',
            marginBottom: 4, textDecoration: 'none',
            fontWeight: isActive ? 700 : 500, fontSize: 13,
            color: isActive ? 'var(--accent)' : 'var(--text2)',
            background: isActive ? 'rgba(7,71,189,.1)' : 'transparent',
            borderLeft: isActive ? '2px solid var(--accent)' : '2px solid transparent',
            transition: 'all .15s',
          })}>
            <span style={{ fontSize: 16 }}>{item.icon}</span>
            {item.label}
          </NavLink>
        ))}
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