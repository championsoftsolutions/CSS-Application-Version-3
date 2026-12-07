import React, { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

// Shared by the form designer's Map, Post and Action tabs.
const inp: React.CSSProperties = {
  width: '100%', padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 6,
  fontSize: 13, fontFamily: "'Outfit', sans-serif", outline: 'none', color: '#111',
  background: '#fff', boxSizing: 'border-box',
}
const sel: React.CSSProperties = { ...inp, appearance: 'none', cursor: 'pointer', paddingRight: 28 }

// Select with a search box — long lists (Target Form, source / target fields).
// Matches the caption or the name; ↑ ↓ Enter pick, Esc closes. The list is a fixed-position
// portal so the scrolling editor and the mapping table do not clip it.
export type SOpt = { value: string; label: string }
// Field lists show both, as the designer's field list does: "phsh - Book Excess" (name alone when the caption is the name)
export const nameCaption = (name: string, caption?: string) => caption && caption.trim() && caption !== name ? `${name} - ${caption}` : name
export function SearchSel({ value, options, onChange, placeholder = '—', disabled, small }: {
  value: string; options: SOpt[]; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; small?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const cur = options.find(o => o.value === value)
  const s = q.trim().toLowerCase()
  const shown = s ? options.filter(o => o.label.toLowerCase().includes(s) || o.value.toLowerCase().includes(s)) : options
  const close = () => { setOpen(false); setQ('') }
  const pick = (v: string) => { onChange(v); close(); btnRef.current?.focus() }
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => {
      if (!btnRef.current?.contains(e.target as Node) && !listRef.current?.contains(e.target as Node)) close()
    }
    const move = () => setRect(btnRef.current?.getBoundingClientRect() ?? null)
    document.addEventListener('mousedown', out)
    window.addEventListener('scroll', move, true); window.addEventListener('resize', move)
    return () => { document.removeEventListener('mousedown', out); window.removeEventListener('scroll', move, true); window.removeEventListener('resize', move) }
  }, [open])
  useEffect(() => { if (q) setHi(1) }, [q])   // typing → first match (row 0 is "—")
  useEffect(() => { listRef.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' }) }, [hi])
  const fs = small ? 12 : 13
  const below = rect ? window.innerHeight - rect.bottom > 280 || rect.top < 280 : true
  return (
    <div style={{ position: 'relative' }}>
      <button ref={btnRef} type="button" disabled={disabled}
        onClick={() => { if (open) { close(); return } setRect(btnRef.current?.getBoundingClientRect() ?? null); setHi(options.findIndex(o => o.value === value) + 1); setOpen(true) }}
        onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); btnRef.current?.click() } }}
        style={{ ...sel, fontSize: fs, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer', color: cur ? '#111' : '#9ca3af',
          borderColor: open ? '#0747bd' : '#d1d5db' }}
        title={cur ? `${cur.label}${!cur.label.includes(cur.value) ? ` (${cur.value})` : ''}` : undefined}>
        {cur ? cur.label : (value || placeholder)}
      </button>
      <span style={{ position: 'absolute', right: small ? 4 : 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: small ? 8 : 9, color: '#9ca3af' }}>▼</span>
      {open && rect && createPortal(
        <div ref={listRef} style={{ position: 'fixed', left: rect.left, width: Math.max(rect.width, 220), zIndex: 3000,
          ...(below ? { top: rect.bottom + 2 } : { bottom: window.innerHeight - rect.top + 2 }),
          background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,.12)',
          display: 'flex', flexDirection: 'column', maxHeight: 280, fontFamily: "'Outfit', sans-serif" }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search…"
            onKeyDown={e => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, shown.length)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)) }
              else if (e.key === 'Enter') { e.preventDefault(); pick(hi === 0 ? '' : shown[hi - 1]?.value ?? value) }
              else if (e.key === 'Escape') { e.preventDefault(); close(); btnRef.current?.focus() }
              else if (e.key === 'Tab') close()
            }}
            style={{ ...inp, fontSize: 12, border: 'none', borderBottom: '1px solid #e5e7eb', borderRadius: '6px 6px 0 0' }} />
          <div style={{ overflowY: 'auto' }}>
            {[{ value: '', label: placeholder }, ...shown].map((o, i) => (
              <div key={o.value || '__none'} data-i={i} onMouseDown={e => { e.preventDefault(); pick(o.value) }} onMouseEnter={() => setHi(i)}
                style={{ padding: '6px 10px', fontSize: 12, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 8,
                  background: i === hi ? 'rgba(7,71,189,.08)' : o.value === value && o.value ? 'rgba(7,71,189,.04)' : '#fff',
                  color: o.value ? '#111' : '#9ca3af', fontWeight: o.value === value && o.value ? 600 : 400 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.label}</span>
                {o.value && !o.label.includes(o.value) && <span style={{ color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace", fontSize: 11, flexShrink: 0 }}>{o.value}</span>}
              </div>
            ))}
            {!shown.length && <div style={{ padding: '8px 10px', fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>No match</div>}
          </div>
        </div>, document.body)}
    </div>
  )
}
