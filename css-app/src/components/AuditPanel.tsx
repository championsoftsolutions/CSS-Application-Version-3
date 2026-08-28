import { useState, useEffect, useCallback, useRef } from 'react'
import type { AxiosInstance } from 'axios'

interface AuditLog {
  id: number
  fieldname: string
  fieldcaption: string
  oldvalue: string
  newvalue: string
  username: string
  loggedon: string
  recid: string
}

interface Props {
  open: boolean
  onClose: () => void
  app: string
  formname: string
  caption?: string
  apiInstance: AxiosInstance
  primary?: string
}

const th: React.CSSProperties = {
  padding: '9px 12px', textAlign: 'left', fontWeight: 600,
  fontSize: 11, color: '#6b7280', textTransform: 'uppercase',
  letterSpacing: '.05em', borderBottom: '2px solid #e5e7eb', whiteSpace: 'nowrap',
}
const td: React.CSSProperties = { padding: '8px 12px', fontSize: 12, verticalAlign: 'top' }

type WindowMode = 'normal' | 'minimized' | 'maximized'

export default function AuditPanel({ open, onClose, app, formname, caption, apiInstance, primary = '#0747bd' }: Props) {
  const [logs,    setLogs]    = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(false)
  const [search,  setSearch]  = useState('')
  const [mode,    setMode]    = useState<WindowMode>('normal')

  // Drag state
  const [pos,  setPos]  = useState({ x: 0, y: 0 })
  const [size] = useState({ w: 820, h: 560 })
  const dragging = useRef(false)
  const dragStart = useRef({ mx: 0, my: 0, px: 0, py: 0 })
  const panelRef = useRef<HTMLDivElement>(null)

  const title = caption || formname

  const load = useCallback(() => {
    if (!open || !app || !formname) return
    setLoading(true)
    const params: any = { formname, limit: 500 }
    apiInstance.get(`/api/audit/${app}/logs`, { params })
      .then(r => setLogs(r.data?.logs || []))
      .catch(() => setLogs([]))
      .finally(() => setLoading(false))
  }, [open, app, formname])

  useEffect(() => { load() }, [load])
  // reset position/mode when opened
  useEffect(() => { if (open) { setPos({ x: 0, y: 0 }); setMode('normal') } }, [open])

  if (!open) return null

  const filtered = search.trim()
    ? logs.filter(l =>
        [l.fieldcaption, l.fieldname, l.username, l.oldvalue, l.newvalue]
          .some(v => v?.toLowerCase().includes(search.toLowerCase()))
      )
    : logs

  const fmt = (dt: string) => {
    try {
      return new Date(dt).toLocaleString('en-GB', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
      })
    } catch { return dt }
  }

  // ── Drag handlers ──────────────────────────────────────────────────────────
  const onHeaderMouseDown = (e: React.MouseEvent) => {
    if (mode === 'maximized') return
    dragging.current = true
    dragStart.current = { mx: e.clientX, my: e.clientY, px: pos.x, py: pos.y }
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return
      setPos({ x: dragStart.current.px + ev.clientX - dragStart.current.mx,
               y: dragStart.current.py + ev.clientY - dragStart.current.my })
    }
    const onUp = () => { dragging.current = false; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // ── Window style based on mode ─────────────────────────────────────────────
  const getWindowStyle = (): React.CSSProperties => {
    if (mode === 'maximized') return {
      position: 'fixed', inset: 0, width: '100vw', height: '100vh',
      borderRadius: 0, zIndex: 1301,
    }
    if (mode === 'minimized') return {
      position: 'fixed', bottom: 12, right: 12,
      width: 280, height: 44, borderRadius: 10,
      overflow: 'hidden', zIndex: 1301,
    }
    return {
      position: 'fixed',
      left: `calc(50% + ${pos.x}px)`,
      top: `calc(50% + ${pos.y}px)`,
      transform: 'translate(-50%, -50%)',
      width: size.w, height: size.h,
      minWidth: 500, minHeight: 200,
      borderRadius: 14, resize: 'both', overflow: 'auto',
      zIndex: 1301,
    }
  }

  return (
    <>
      {/* Backdrop — only in normal/maximized mode */}
      {mode !== 'minimized' && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,.4)' }}
          onClick={() => mode === 'normal' && onClose()} />
      )}

      <div ref={panelRef} style={{
        background: '#fff',
        boxShadow: '0 16px 56px rgba(0,0,0,.28)',
        display: 'flex', flexDirection: 'column',
        fontFamily: 'inherit',
        ...getWindowStyle(),
      }}>

        {/* ── Header ── */}
        <div
          onMouseDown={onHeaderMouseDown}
          style={{
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '0 12px 0 16px', height: 44,
            background: primary, flexShrink: 0,
            cursor: mode === 'maximized' ? 'default' : 'move',
            userSelect: 'none',
          }}
        >
          {/* Doc icon */}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
            <line x1="16" y1="13" x2="8" y2="13"/>
            <line x1="16" y1="17" x2="8" y2="17"/>
          </svg>

          {/* Title */}
          <span style={{ flex: 1, fontWeight: 700, fontSize: 13, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Audit Log — {title}
          </span>

          {/* Refresh */}
          {mode !== 'minimized' && (
            <button onClick={load} title="Refresh" style={{
              border: 'none', background: 'rgba(255,255,255,.15)', color: '#fff',
              cursor: 'pointer', borderRadius: 6, padding: '4px 10px', fontSize: 12,
              fontFamily: 'inherit', flexShrink: 0,
            }}>↻ Refresh</button>
          )}

          {/* Window controls */}
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {/* Minimize */}
            <button
              onClick={() => setMode(m => m === 'minimized' ? 'normal' : 'minimized')}
              title={mode === 'minimized' ? 'Restore' : 'Minimize'}
              style={winBtn('#f59e0b')}
            >
              <svg width="8" height="8" viewBox="0 0 10 2"><rect x="0" y="0" width="10" height="2" fill="#fff" rx="1"/></svg>
            </button>
            {/* Maximize */}
            <button
              onClick={() => setMode(m => m === 'maximized' ? 'normal' : 'maximized')}
              title={mode === 'maximized' ? 'Restore' : 'Maximize'}
              style={winBtn('#10b981')}
            >
              {mode === 'maximized'
                ? <svg width="8" height="8" viewBox="0 0 10 10"><rect x="1" y="3" width="6" height="6" fill="none" stroke="#fff" strokeWidth="1.5" rx="1"/><rect x="3" y="1" width="6" height="6" fill="none" stroke="#fff" strokeWidth="1.5" rx="1"/></svg>
                : <svg width="8" height="8" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="#fff" strokeWidth="1.5" rx="1"/></svg>
              }
            </button>
            {/* Close */}
            <button onClick={onClose} title="Close" style={winBtn('#ef4444')}>
              <svg width="8" height="8" viewBox="0 0 10 10">
                <line x1="1" y1="1" x2="9" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
                <line x1="9" y1="1" x2="1" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
              </svg>
            </button>
          </div>
        </div>

        {/* ── Body (hidden when minimized) ── */}
        {mode !== 'minimized' && (<>

          {/* Search bar */}
          <div style={{ padding: '10px 16px', borderBottom: '1px solid #e5e7eb', flexShrink: 0, background: '#fafafa' }}>
            <input
              value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search field, user, value…"
              style={{
                width: '100%', padding: '7px 12px', border: '1px solid #e5e7eb',
                borderRadius: 8, fontSize: 12, outline: 'none', fontFamily: 'inherit',
                background: '#fff', boxSizing: 'border-box',
              }}
            />
          </div>

          {/* Log table */}
          <div style={{ flex: 1, overflow: 'auto' }}>
            {loading ? (
              <div style={{ padding: 32, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Loading…</div>
            ) : filtered.length === 0 ? (
              <div style={{ padding: 48, textAlign: 'center', color: '#9ca3af' }}>
                <div style={{ fontSize: 28, marginBottom: 8 }}>📋</div>
                <div style={{ fontSize: 13 }}>No audit logs found</div>
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: '#f3f4f6', position: 'sticky', top: 0, zIndex: 1 }}>
                    <th style={th}>Date / Time</th>
                    <th style={th}>User</th>
                    <th style={th}>Field</th>
                    <th style={th}>Old Value</th>
                    <th style={th}>New Value</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((log, i) => (
                    <tr key={log.id} style={{ background: i % 2 === 0 ? '#fff' : '#fafafa', borderBottom: '1px solid #f3f4f6' }}>
                      <td style={td}>{fmt(log.loggedon)}</td>
                      <td style={{ ...td, fontWeight: 600, color: primary }}>{log.username}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{log.fieldcaption || log.fieldname}</td>
                      <td style={{ ...td, color: '#ef4444', background: log.oldvalue ? '#fef2f2' : undefined, maxWidth: 200, wordBreak: 'break-word' as const }}>
                        {log.oldvalue || <span style={{ color: '#d1d5db' }}>—</span>}
                      </td>
                      <td style={{ ...td, color: '#16a34a', background: log.newvalue ? '#f0fdf4' : undefined, maxWidth: 200, wordBreak: 'break-word' as const }}>
                        {log.newvalue || <span style={{ color: '#d1d5db' }}>—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Footer */}
          <div style={{ padding: '8px 16px', borderTop: '1px solid #e5e7eb', flexShrink: 0, display: 'flex', justifyContent: 'space-between', color: '#9ca3af', fontSize: 11 }}>
            <span>{filtered.length} {filtered.length === 1 ? 'entry' : 'entries'}</span>
            <span>Showing latest 500 records</span>
          </div>

        </>)}
      </div>
    </>
  )
}

function winBtn(bg: string): React.CSSProperties {
  return {
    width: 22, height: 22, borderRadius: '50%', border: 'none',
    background: bg, cursor: 'pointer', display: 'flex',
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    opacity: 0.9, padding: 0,
  }
}