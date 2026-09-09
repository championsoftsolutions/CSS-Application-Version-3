import { useEffect, useRef } from 'react'

interface Props {
  open: boolean
  anchor: HTMLElement | null      // the avatar element — popover positions relative to it
  username?: string
  userrole?: string
  version?: string
  primary: string
  onChangePassword: () => void
  onLogout: () => void
  onClose: () => void
  // POS session: when the session is open, offer "Logout Session" (slogou).
  showLogoutSession?: boolean
  onLogoutSession?: () => void
  onThemeChange?: (color: string) => void
  app?: string
  currentTheme?: string
}

/**
 * Dropdown card shown when the topbar avatar is clicked.
 * Mirrors the BSS-style menu: avatar header, two action rows, version footer.
 *
 * Positioning: anchored to the bottom-right of the avatar element. Auto-shifts
 * left if it would overflow the viewport. Closes on outside click or Escape.
 */
export default function UserMenu({
  open, anchor, username, userrole, version, primary,
  onChangePassword, onLogout, onClose,
  showLogoutSession, onLogoutSession, onThemeChange, app, currentTheme,
}: Props) {
  const cardRef = useRef<HTMLDivElement>(null)

  // Outside click / Esc → close
  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (cardRef.current?.contains(t)) return
      if (anchor?.contains(t)) return  // clicking the avatar again is handled by its own onClick
      onClose()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    // mousedown rather than click so we beat any click handlers inside the menu
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, anchor, onClose])

  if (!open || !anchor) return null

  // Compute position relative to the anchor's bounding box. Since the popover
  // uses position: fixed, viewport coordinates are correct.
  const r = anchor.getBoundingClientRect()
  const CARD_W = Math.min(280, window.innerWidth - 16)
  const top = r.bottom + 8
  let left  = r.right - CARD_W
  // Don't go off the left edge
  if (left < 8) left = 8
  // On mobile — stick to right edge with margin
  if (window.innerWidth <= 768) left = Math.max(8, window.innerWidth - CARD_W - 8)

  return (
    <div
      ref={cardRef}
      role="menu"
      style={{
        position: 'fixed',
        top, left,
        width: CARD_W, zIndex: 999,
        background: '#fff', borderRadius: 10,
        boxShadow: '0 10px 30px rgba(0,0,0,.18)',
        border: '1px solid #e5e7eb',
        fontFamily: 'Outfit, sans-serif',
        padding: '14px 0 10px',
      }}
    >
      {/* ── Header: avatar + username + role ── */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12,
        padding: '0 16px 12px', borderBottom: '1px solid #f0f0f0',
      }}>
        <div style={{
          width: 38, height: 38, borderRadius: '50%',
          background: '#cbd5e1', flexShrink: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 14, fontWeight: 700, color: '#475569',
        }}>
          {(username?.[0] || '?').toUpperCase()}
        </div>
        <div style={{ overflow: 'hidden' }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: '#111827', lineHeight: 1.2 }}>
            {username || 'unknown'}
          </div>
          <div style={{ fontSize: 12, color: '#6b7280', fontStyle: 'italic', marginTop: 2 }}>
            {userrole || ''}
          </div>
        </div>
      </div>

      {/* ── APPEARANCE ── */}
      {onThemeChange && (
        <div style={{ padding: '10px 16px', borderBottom: '1px solid #f0f0f0' }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 8 }}>Appearance</div>
          {app && <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 4 }}>Theme for <b style={{color:'#374151'}}>{app}</b></div>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginTop: 6 }}>
            {[
              '#0d5eaa','#1a73e8','#0891b2','#0f766e',
              '#1a7a4a','#16a34a','#65a30d','#ca8a04',
              '#c2621f','#dc2626','#b91c6e','#9333ea',
              '#7c3aed','#4f46e5','#312e81','#374151',
            ].map(color => (
              <button key={color} title={color}
                onClick={() => onThemeChange(color)}
                style={{
                  width: 22, height: 22, borderRadius: '50%',
                  background: color,
                  border: currentTheme === color ? '2px solid #fff' : '2px solid transparent',
                  outline: currentTheme === color ? `2px solid ${color}` : 'none',
                  cursor: 'pointer', padding: 0, flexShrink: 0,
                  boxShadow: currentTheme === color ? `0 0 0 2px ${color}` : 'none',
                  transition: 'transform .12s',
                }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = 'scale(1.25)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = 'scale(1)' }}
              />
            ))}
          </div>
        </div>
      )}

      {/* ── Actions ── */}
      <MenuRow icon={<LockIcon />} label="Change Password"
        onClick={() => { onClose(); onChangePassword() }} primary={primary} />
      {showLogoutSession && onLogoutSession && (
        <MenuRow icon={<SessionIcon />} label="Logout Session"
          onClick={() => { onClose(); onLogoutSession() }} primary={primary} />
      )}
      <MenuRow icon={<UserIcon />} label="Logout"
        onClick={() => { onClose(); onLogout() }} primary={primary} />

      {/* ── Footer: version ── */}
      <div style={{
        padding: '8px 16px 0', textAlign: 'right',
        fontSize: 11, color: '#9ca3af', fontStyle: 'italic',
      }}>
        Version : {version || '3.1'}
      </div>
    </div>
  )
}

function MenuRow({
  icon, label, onClick, primary,
}: { icon: React.ReactNode; label: string; onClick: () => void; primary: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: 12,
        width: '100%', padding: '10px 16px',
        border: 'none', background: 'transparent',
        fontSize: 13, color: '#374151', fontWeight: 500,
        cursor: 'pointer', textAlign: 'left',
        fontFamily: 'inherit',
      }}
      onMouseEnter={e => {
        e.currentTarget.style.background = '#f8fafc'
        e.currentTarget.style.color = primary
      }}
      onMouseLeave={e => {
        e.currentTarget.style.background = 'transparent'
        e.currentTarget.style.color = '#374151'
      }}
    >
      <span style={{ display: 'inline-flex', width: 18, color: 'inherit' }}>{icon}</span>
      {label}
    </button>
  )
}

function LockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  )
}
function UserIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  )
}
function SessionIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  )
}