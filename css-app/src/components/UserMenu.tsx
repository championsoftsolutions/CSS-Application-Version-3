import { useEffect, useRef, useState } from 'react'
import { getLoginTime } from '../store/auth'
import { appService } from '../services/AppService'
import { getReadonlyBg, setReadonlyBg, READONLY_BG_SHADES } from '../utils/readonlyBg'

interface Props {
  open: boolean
  anchor: HTMLElement | null      // the avatar element — popover positions relative to it
  username?: string
  userrole?: string
  version?: string
  primary: string
  onChangePassword: () => void
  onLogout: () => void
  /** Users with Build access: open css-dev in a new tab, already signed in */
  onDeveloperMode?: () => void
  /** pick another application and sign in to it */
  onSwitchApp?: () => void
  onClose: () => void
  // POS session: when the session is open, offer "Logout Session" (slogou).
  showLogoutSession?: boolean
  onLogoutSession?: () => void
  /** `commit` = the user settled on this colour (preset swatch / OK) — the caller may
   *  close the menu. While they are still dragging in the colour picker or typing a
   *  hex code it is false, so the menu has to stay open. */
  onThemeChange?: (color: string, commit?: boolean) => void
  app?: string
  currentTheme?: string
  /** Which edge the menu sits on, and how to move it */
  menuSide?: 'left' | 'right' | 'top'
  onMenuSideChange?: (side: 'left' | 'right' | 'top') => void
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
  onChangePassword, onLogout, onClose, onDeveloperMode, onSwitchApp,
  showLogoutSession, onLogoutSession, onThemeChange, app, currentTheme,
  menuSide = 'left', onMenuSideChange,
}: Props) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [roBg, setRoBg] = useState(getReadonlyBg)
  const pickRoBg = (c: string) => { setRoBg(c); setReadonlyBg(c) }

  // ── Full Screen ───────────────────────────────────────────────────────────
  // Browser fullscreen (same as F11) — the whole app, address bar and tabs hidden.
  // The browser also leaves fullscreen on Esc / F11, so the label follows the real
  // state rather than what this menu last did.
  const [isFull, setIsFull] = useState(() => !!document.fullscreenElement)
  useEffect(() => {
    const sync = () => setIsFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  const toggleFullScreen = async () => {
    const el = document.documentElement as any
    try {
      if (!document.fullscreenElement) {
        const req = el.requestFullscreen ?? el.webkitRequestFullscreen ?? el.msRequestFullscreen
        if (req) await req.call(el)
      } else {
        const exit = (document as any).exitFullscreen ?? (document as any).webkitExitFullscreen ?? (document as any).msExitFullscreen
        if (exit) await exit.call(document)
      }
    } catch (e) {
      // Denied (iframe without allow="fullscreen", or an OS/browser restriction)
      console.warn('[fullscreen]', e)
    }
  }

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

  // Login date & time of this session (dd-mm-yyyy hh:mm AM/PM) + how long ago
  const loginAt = getLoginTime()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const loginText = loginAt ? (() => {
    const h = loginAt.getHours(), h12 = h % 12 || 12
    return `${p2(loginAt.getDate())}-${p2(loginAt.getMonth() + 1)}-${loginAt.getFullYear()} ${p2(h12)}:${p2(loginAt.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`
  })() : ''
  const sinceText = loginAt ? (() => {
    const mins = Math.max(0, Math.floor((Date.now() - loginAt.getTime()) / 60000))
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins} min ago`
    const hrs = Math.floor(mins / 60), rem = mins % 60
    if (hrs < 24) return `${hrs} h${rem ? ` ${rem} min` : ''} ago`
    const days = Math.floor(hrs / 24)
    return `${days} day${days > 1 ? 's' : ''} ago`
  })() : ''
  const loginTitle = loginAt ? loginAt.toString() : ''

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
          {loginText && (
            <div title={loginTitle} style={{ fontSize: 11, color: '#6b7280', marginTop: 4, lineHeight: 1.45 }}>
              <div style={{ whiteSpace: 'nowrap' }}>🕒 Logged in: <b style={{ color: '#374151', fontWeight: 600 }}>{loginText}</b></div>
              <div style={{ color: '#9ca3af', paddingLeft: 18 }}>{sinceText}</div>
            </div>
          )}
        </div>
      </div>

      {/* ── APPLICATION PARAMETERS (chosen in the Parameter window after login) ── */}
      {(() => {
        const vars: Record<string, any> = (appService as any).variables ?? {}
        const labels: Record<string, string> = (appService as any).paramLabels ?? {}
        const params = ((appService as any).appProperties?.parameters ?? [])
          .filter((p: any) => p?.type === 'parameter' && !p.hidden && p.name)
          .map((p: any) => {
            const raw = vars[p.name]
            const text = labels[p.name] ?? (raw && typeof raw === 'object' ? (raw.label ?? raw.value) : raw)
            return { caption: String(p.title || p.name), text: text === null || text === undefined || text === '' ? '—' : String(text) }
          })
        if (!params.length) return null
        return (
          <div style={{ padding: '10px 16px', borderBottom: '1px solid #f0f0f0' }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 6 }}>Application Parameters</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 10, rowGap: 4, fontSize: 12 }}>
              {params.map((p: any) => (
                <div key={p.caption} style={{ display: 'contents' }}>
                  <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>{p.caption}</span>
                  <span title={p.text} style={{ color: '#111827', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.text}</span>
                </div>
              ))}
            </div>
          </div>
        )
      })()}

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
                onClick={() => onThemeChange(color, true)}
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

          {/* ── Custom color picker + hex input ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
            {/* Native color picker — shown as a small colored swatch button */}
            <div style={{ position: 'relative', width: 28, height: 28, flexShrink: 0 }}>
              <div style={{
                width: 28, height: 28, borderRadius: 6,
                background: currentTheme || '#0d5eaa',
                border: '2px solid #e5e7eb',
                cursor: 'pointer', overflow: 'hidden',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
                  stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
                </svg>
              </div>
              <input type="color"
                value={currentTheme || '#0d5eaa'}
                onChange={e => onThemeChange(e.target.value)}
                style={{
                  position: 'absolute', inset: 0, opacity: 0,
                  width: '100%', height: '100%', cursor: 'pointer', border: 'none', padding: 0,
                }}
              />
            </div>
            {/* Hex code input */}
            <input
              type="text"
              maxLength={7}
              defaultValue={currentTheme || '#0d5eaa'}
              key={currentTheme}
              placeholder="#000000"
              onChange={e => {
                const val = e.target.value.trim()
                if (/^#[0-9a-fA-F]{6}$/.test(val)) onThemeChange(val)
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  const val = (e.currentTarget.value || '').trim()
                  if (/^#[0-9a-fA-F]{6}$/.test(val)) onThemeChange(val, true)
                }
              }}
              style={{
                flex: 1, height: 28, borderRadius: 6,
                border: '1px solid #e5e7eb',
                padding: '0 8px', fontSize: 12,
                fontFamily: 'monospace', color: '#374151',
                outline: 'none', background: '#f9fafb',
              }}
              onFocus={e => e.currentTarget.style.borderColor = currentTheme || '#0d5eaa'}
              onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
            />
            {/* Apply button */}
            <button
              onClick={e => {
                const input = (e.currentTarget.previousSibling as HTMLInputElement)
                const val = input?.value?.trim() || ''
                if (/^#[0-9a-fA-F]{6}$/.test(val)) onThemeChange(val, true)
              }}
              style={{
                height: 28, padding: '0 10px', borderRadius: 6,
                border: 'none', background: currentTheme || '#0d5eaa',
                color: '#fff', fontSize: 11, fontWeight: 600,
                cursor: 'pointer', flexShrink: 0, fontFamily: 'inherit',
              }}
            >OK</button>
          </div>

          {/* Which edge the menu sits on — kept in this browser, like the menu width */}
          {onMenuSideChange && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 5 }}>Menu Side</div>
              <div style={{ display: 'inline-flex', border: '1px solid #e5e7eb', borderRadius: 7, overflow: 'hidden' }}>
                {([
                  { v: 'left'  as const, label: 'Left'  },
                  { v: 'top'   as const, label: 'Top'   },
                  { v: 'right' as const, label: 'Right' },
                ]).map(o => {
                  const on = menuSide === o.v
                  return (
                    <button key={o.v} onClick={() => onMenuSideChange(o.v)}
                      title={o.v === 'top' ? 'Menu as a bar across the top' : `Menu on the ${o.label.toLowerCase()}`}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '5px 12px', border: 'none', cursor: 'pointer',
                        background: on ? primary : '#fff', color: on ? '#fff' : '#374151',
                        fontSize: 12, fontWeight: on ? 700 : 500,
                        fontFamily: 'inherit', transition: 'background .12s',
                      }}>
                      {/* a tiny page with the bar on that side */}
                      <svg width="14" height="12" viewBox="0 0 14 12" fill="none"
                        stroke="currentColor" strokeWidth="1.4">
                        <rect x="0.7" y="0.7" width="12.6" height="10.6" rx="1.6" />
                        {o.v === 'top'
                          ? <rect x="0.7" y="0.7" width="12.6" height="3.6" rx="1.6"
                              fill="currentColor" stroke="none" opacity="0.85" />
                          : <rect x={o.v === 'left' ? 0.7 : 9.3} y="0.7" width="4" height="10.6"
                              rx="1.6" fill="currentColor" stroke="none" opacity="0.85" />}
                      </svg>
                      {o.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Read-only / disabled field background — kept in this browser */}
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 5 }}>Read-only Field</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {READONLY_BG_SHADES.map(c => {
                const on = roBg.toLowerCase() === c
                return (
                  <button key={c} type="button" title={c === READONLY_BG_SHADES[0] ? `${c} (default)` : c}
                    aria-label={`Read-only field background ${c}`} aria-pressed={on}
                    onClick={() => pickRoBg(c)}
                    style={{
                      width: 26, height: 22, borderRadius: 5, padding: 0, cursor: 'pointer', flexShrink: 0,
                      background: c, border: on ? `2px solid ${primary}` : '1px solid #cbd5e1',
                      boxShadow: on ? `0 0 0 1px #fff inset` : 'none',
                    }} />
                )
              })}
              {/* any other colour */}
              <label title="Other colour" style={{ position: 'relative', width: 26, height: 22, flexShrink: 0, borderRadius: 5, cursor: 'pointer',
                border: !READONLY_BG_SHADES.includes(roBg.toLowerCase()) ? `2px solid ${primary}` : '1px dashed #94a3b8',
                background: !READONLY_BG_SHADES.includes(roBg.toLowerCase()) ? roBg : '#fff',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: '#64748b' }}>
                {READONLY_BG_SHADES.includes(roBg.toLowerCase()) && '+'}
                <input type="color" value={roBg} onChange={e => pickRoBg(e.target.value)} aria-label="Other read-only field colour"
                  style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%', height: '100%', cursor: 'pointer', border: 'none', padding: 0 }} />
              </label>
            </div>
            {/* how it looks */}
            <div style={{ marginTop: 6, padding: '4px 8px', borderRadius: 5, border: '1px solid #cbd5e1', fontSize: 12, fontWeight: 500,
              background: 'var(--pf-ro-bg, #f1f5f9)', color: 'var(--pf-ro-fg, #334155)' }}>Read-only value</div>
          </div>
        </div>
      )}

      {/* ── Actions ── */}
      <MenuRow icon={isFull ? <ExitFullIcon /> : <FullIcon />}
        label={isFull ? 'Exit Full Screen' : 'Full Screen'}
        onClick={() => { onClose(); void toggleFullScreen() }} primary={primary} />
      {onSwitchApp && (
        <MenuRow icon={<SwitchIcon />} label="Switch Application"
          onClick={() => { onClose(); onSwitchApp() }} primary={primary} />
      )}
      {onDeveloperMode && (
        <MenuRow icon={<CodeIcon />} label="Developer Mode"
          onClick={() => { onClose(); onDeveloperMode() }} primary={primary} />
      )}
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

function FullIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/>
      <path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>
    </svg>
  )
}

function ExitFullIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8h3a2 2 0 0 0 2-2V3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/>
      <path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/>
    </svg>
  )
}

function SwitchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
    </svg>
  )
}

function CodeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
    </svg>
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