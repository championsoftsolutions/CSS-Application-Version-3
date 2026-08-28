import React, { useRef, useEffect } from 'react'

// ── Button ────────────────────────────────────────────────────────────────────
interface BtnProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'danger' | 'ghost' | 'success'
  size?: 'sm' | 'md'
  loading?: boolean
}
export function Btn({ variant = 'primary', size = 'md', loading, children, style, ...p }: BtnProps) {
  const colors = {
    primary: { bg: 'var(--accent)',   hover: '#3a7de8',        color: '#fff',            border: 'none' },
    danger:  { bg: 'var(--danger)',   hover: '#dc2626',        color: '#fff',            border: 'none' },
    ghost:   { bg: 'var(--bg3)',      hover: 'var(--border2)', color: 'var(--text)',     border: '1px solid var(--border)' },
    success: { bg: 'var(--success)',  hover: '#16a34a',        color: '#fff',            border: 'none' },
  }
  const c = colors[variant]
  return (
    <button {...p} disabled={loading || p.disabled}
      style={{
        padding: size === 'sm' ? '6px 12px' : '9px 18px',
        borderRadius: 'var(--radius)', border: c.border,
        background: c.bg, color: c.color,
        fontWeight: 600, fontSize: size === 'sm' ? 12 : 13,
        cursor: p.disabled || loading ? 'not-allowed' : 'pointer',
        opacity: p.disabled || loading ? 0.6 : 1,
        transition: 'background .15s',
        display: 'inline-flex', alignItems: 'center', gap: 6,
        ...style,
      }}
      onMouseEnter={e => !p.disabled && (e.currentTarget.style.background = c.hover)}
      onMouseLeave={e => !p.disabled && (e.currentTarget.style.background = c.bg)}
    >
      {loading ? '⟳' : children}
    </button>
  )
}

// ── Badge ─────────────────────────────────────────────────────────────────────
export function Badge({ children, color = 'blue' }: { children: React.ReactNode, color?: string }) {
  const map: Record<string, string> = {
    blue:  '#1d4ed8', green: '#15803d', red: '#b91c1c',
    gray:  '#374151', amber: '#92400e',
  }
  return (
    <span style={{
      padding: '2px 8px', borderRadius: 4,
      background: map[color] || map.gray,
      color: '#fff', fontSize: 11, fontWeight: 600,
      fontFamily: 'var(--font-mono)', letterSpacing: '0.03em',
    }}>
      {children}
    </span>
  )
}

// ── Modal ─────────────────────────────────────────────────────────────────────
interface ModalProps {
  open: boolean; onClose: () => void
  title: string; children: React.ReactNode
  width?: number
}
export function Modal({ open, onClose, title, children, width = 480 }: ModalProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  // When the modal opens, force the body's scroll position to the top.
  // Without this, if the modal was previously scrolled and React reuses the
  // DOM node (e.g. opening Create after using Edit), the new content can
  // appear pre-scrolled — clipping the first field's label behind the
  // sticky title bar.
  useEffect(() => {
    if (open && bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [open])

  if (!open) return null
  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,.65)',
      // align-items: flex-start so a tall modal anchors to the top of the
      // viewport. With center-alignment, content overflow could push the
      // modal's top edge above the viewport — the title bar would render
      // but be invisible.
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
      zIndex: 1000, backdropFilter: 'blur(4px)',
      padding: '24px 16px',
      // NO overflow on the backdrop — the modal box's body handles its own
      // scrolling. Letting the backdrop scroll too would carry the title
      // bar out of view, breaking the pinned-header design.
    }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="animate-in" style={{
        background: 'var(--bg2)', border: '1px solid var(--border)',
        borderRadius: 12, width, maxWidth: '95vw',
        boxShadow: 'var(--shadow)',
        // dvh = "dynamic viewport height" — accounts for mobile browser
        // chrome (address bars) appearing/disappearing. CSS.supports check
        // ensures we only use it where it works (Safari 15.4+, Chrome 108+).
        // The 48px accounts for the wrapper's vertical padding (24px × 2).
        maxHeight: typeof CSS !== 'undefined' && CSS.supports?.('height: 100dvh')
          ? 'calc(100dvh - 48px)'
          : 'calc(100vh - 48px)',
        display: 'flex', flexDirection: 'column',
        overflow: 'hidden',
      }}>
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '18px 24px', borderBottom: '1px solid var(--border)',
          flexShrink: 0,                    // never shrink the title bar
        }}>
          <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 16 }}>
            {title}
          </span>
          <button onClick={onClose} style={{
            background: 'none', border: 'none', color: 'var(--text3)',
            fontSize: 18, cursor: 'pointer', lineHeight: 1,
          }}>✕</button>
        </div>
        <div ref={bodyRef} style={{
          padding: '24px',
          overflowY: 'auto',                // body scrolls when content overflows
          flex: 1,                          // takes remaining height inside maxHeight
          minHeight: 0,                     // critical: lets flex child shrink below content size
        }}>
          {children}
        </div>
      </div>
    </div>
  )
}

// ── FormField ─────────────────────────────────────────────────────────────────
export function Field({ label, children, error }: {
  label: string; children: React.ReactNode; error?: string
}) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{
        display: 'block', fontSize: 12, fontWeight: 600,
        color: 'var(--text2)', marginBottom: 6, letterSpacing: '0.05em',
        textTransform: 'uppercase',
      }}>{label}</label>
      {children}
      {error && <div style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{error}</div>}
    </div>
  )
}

// ── PageHeader ────────────────────────────────────────────────────────────────
export function PageHeader({ title, subtitle, action }: {
  title: string; subtitle?: string; action?: React.ReactNode
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
      marginBottom: 28,
    }}>
      <div>
        <h1 style={{
          fontFamily: 'var(--font-head)', fontWeight: 800,
          fontSize: 26, letterSpacing: '-0.5px', color: 'var(--text)',
        }}>{title}</h1>
        {subtitle && <p style={{ color: 'var(--text2)', marginTop: 4, fontSize: 13 }}>{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}

// ── Card ──────────────────────────────────────────────────────────────────────
export function Card({ children, style }: { children: React.ReactNode, style?: React.CSSProperties }) {
  return (
    <div style={{
      background: 'var(--bg2)', border: '1px solid var(--border)',
      borderRadius: 10, overflow: 'hidden', ...style,
    }}>
      {children}
    </div>
  )
}

// ── Table ─────────────────────────────────────────────────────────────────────
export function Table({ cols, rows, empty = 'No data' }: {
  cols: { key: string; label: string; render?: (v: any, row: any) => React.ReactNode }[]
  rows: any[]; empty?: string
}) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ background: 'var(--bg3)' }}>
            {cols.map(c => (
              <th key={c.key} style={{
                padding: '11px 16px', textAlign: 'left',
                fontSize: 11, fontWeight: 700, color: 'var(--text3)',
                letterSpacing: '0.08em', textTransform: 'uppercase',
                borderBottom: '1px solid var(--border)',
                fontFamily: 'var(--font-mono)',
              }}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={cols.length} style={{
                padding: '48px', textAlign: 'center',
                color: 'var(--text3)', fontStyle: 'italic',
              }}>{empty}</td>
            </tr>
          ) : rows.map((row, i) => (
            <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg3)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
            >
              {cols.map(c => (
                <td key={c.key} style={{ padding: '13px 16px', fontSize: 13, color: 'var(--text)' }}>
                  {c.render ? c.render(row[c.key], row) : row[c.key] ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Confirm Dialog ────────────────────────────────────────────────────────────
export function Confirm({ open, onClose, onConfirm, message, loading }: {
  open: boolean; onClose: () => void
  onConfirm: () => void; message: string; loading?: boolean
}) {
  return (
    <Modal open={open} onClose={onClose} title="Confirm Action" width={380}>
      <p style={{ color: 'var(--text2)', marginBottom: 24 }}>{message}</p>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn variant="danger" onClick={onConfirm} loading={loading}>Delete</Btn>
      </div>
    </Modal>
  )
}