import { useMemo, useState, useRef, useEffect, useCallback } from 'react'
import { rowsToTsv, displayValue, rawValue, isDateLike } from './sqlUtils'

// ── Result grid ──────────────────────────────────────────────────────────────
// Sticky header, sortable columns, resizable columns, cell / row selection,
// Ctrl+C copy, and a value viewer for long text. Only the rows in view are
// mounted, so a 50k-row result still scrolls smoothly.

const ROW_H = 26          // must match the <tr> height below
const OVERSCAN = 12

export interface ResultGridProps {
  cols: string[]
  rows: any[]
  /** Shown when there are no rows at all. */
  empty?: string
}

type Sort = { col: string; dir: 'asc' | 'desc' } | null

// A date string is not a number, so check that first — otherwise "2025-03-30…"
// would never be numeric anyway, but booleans and ids must not be mixed up.
const isNum = (v: any) =>
  typeof v === 'number' ||
  (typeof v === 'string' && v !== '' && !isDateLike(v) && !isNaN(Number(v)))

/** What a cell shows — timestamps reformatted to local DD-MM-YYYY. */
const cellText = displayValue

export default function ResultGrid({ cols, rows, empty = 'No rows' }: ResultGridProps) {
  const [sort,     setSort]     = useState<Sort>(null)
  const [widths,   setWidths]   = useState<Record<string, number>>({})
  const [sel,      setSel]      = useState<{ r: number; c: number } | null>(null)
  const [viewer,   setViewer]   = useState<{ col: string; value: any } | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH,    setViewH]    = useState(400)
  const boxRef   = useRef<HTMLDivElement>(null)
  const resizing = useRef<{ col: string; x: number; w: number } | null>(null)

  // Reset view state whenever a new result arrives
  useEffect(() => { setSort(null); setSel(null); setScrollTop(0); boxRef.current?.scrollTo({ top: 0 }) }, [cols, rows])

  // Track the viewport height for windowing.
  // `cols` is a dep because the scroll box is only mounted once there are
  // columns — without it the observer would never attach to the real element.
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    return () => ro.disconnect()
  }, [cols])

  const sorted = useMemo(() => {
    if (!sort) return rows
    const { col, dir } = sort
    const mul = dir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const x = a[col], y = b[col]
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1    // nulls last
      if (y === null || y === undefined) return -1
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * mul
      return String(x).localeCompare(String(y), undefined, { numeric: true }) * mul
    })
  }, [rows, sort, cols])

  // Column widths — measured once from the first rows, then user-resizable
  const colW = useCallback((c: string) => {
    if (widths[c]) return widths[c]
    let len = c.length
    for (let i = 0; i < Math.min(sorted.length, 40); i++) len = Math.max(len, cellText(sorted[i][c]).length)
    return Math.max(70, Math.min(360, len * 7.6 + 26))
  }, [widths, sorted])

  // ── Column resize ──
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = resizing.current
      if (!r) return
      setWidths(w => ({ ...w, [r.col]: Math.max(50, r.w + e.clientX - r.x) }))
    }
    const onUp = () => { resizing.current = null }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
  }, [])

  // ── Copy ──
  const copy = useCallback((what: 'cell' | 'row' | 'all') => {
    let text = ''
    if (what === 'all')      text = rowsToTsv(cols, sorted)
    else if (sel && what === 'row')  text = rowsToTsv(cols, [sorted[sel.r]], false)
    else if (sel)            text = cellText(sorted[sel.r]?.[cols[sel.c]])
    if (text) navigator.clipboard?.writeText(text)
  }, [cols, sorted, sel])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!sel) return
      const t = e.target as HTMLElement
      if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName)) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { copy(e.shiftKey ? 'row' : 'cell'); return }
      const max = sorted.length - 1
      if (e.key === 'ArrowDown')  { e.preventDefault(); setSel(s => s && { ...s, r: Math.min(max, s.r + 1) }) }
      if (e.key === 'ArrowUp')    { e.preventDefault(); setSel(s => s && { ...s, r: Math.max(0, s.r - 1) }) }
      if (e.key === 'ArrowRight') { e.preventDefault(); setSel(s => s && { ...s, c: Math.min(cols.length - 1, s.c + 1) }) }
      if (e.key === 'ArrowLeft')  { e.preventDefault(); setSel(s => s && { ...s, c: Math.max(0, s.c - 1) }) }
      if (e.key === 'Enter')      { e.preventDefault(); setViewer({ col: cols[sel.c], value: sorted[sel.r]?.[cols[sel.c]] }) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sel, sorted, cols, copy])

  if (!cols.length) {
    return <div style={{ padding: 24, color: '#9ca3af', fontSize: 13, textAlign: 'center' }}>{empty}</div>
  }

  // ── Windowing ──
  const total   = sorted.length
  const first   = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const visible = Math.ceil(viewH / ROW_H) + OVERSCAN * 2
  const last    = Math.min(total, first + visible)
  const padTop  = first * ROW_H
  const padBot  = Math.max(0, (total - last) * ROW_H)

  const th: React.CSSProperties = {
    position: 'sticky', top: 0, zIndex: 2, background: '#f3f5fa', borderBottom: '1px solid #d7dbe6',
    borderRight: '1px solid #e5e8f0', padding: '0 8px', height: 28, textAlign: 'left',
    fontSize: 11.5, fontWeight: 700, color: '#334155', whiteSpace: 'nowrap', userSelect: 'none',
  }

  return (
    <div style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div ref={boxRef} onScroll={e => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff' }}>
        <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12, fontFamily: "'JetBrains Mono','Consolas',monospace" }}>
          <colgroup>
            <col style={{ width: 54 }} />
            {cols.map(c => <col key={c} style={{ width: colW(c) }} />)}
          </colgroup>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: 'right', color: '#9ca3af', fontWeight: 500 }}>#</th>
              {cols.map((c, ci) => {
                const on = sort?.col === c
                return (
                  <th key={c} style={{ ...th, position: 'sticky', cursor: 'pointer' }}
                    title={`${c} — click to sort`}
                    onClick={() => setSort(s => s?.col === c ? (s.dir === 'asc' ? { col: c, dir: 'desc' } : null) : { col: c, dir: 'asc' })}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, overflow: 'hidden' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c}</span>
                      {on && <span style={{ color: '#0747bd', fontSize: 9 }}>{sort!.dir === 'asc' ? '▲' : '▼'}</span>}
                      <span
                        onMouseDown={e => { e.preventDefault(); e.stopPropagation(); resizing.current = { col: c, x: e.clientX, w: colW(c) } }}
                        onClick={e => e.stopPropagation()}
                        title="Drag to resize"
                        style={{ marginLeft: 'auto', width: 7, height: 20, cursor: 'col-resize', flexShrink: 0 }} />
                    </div>
                    <span style={{ position: 'absolute', inset: 0, pointerEvents: 'none', borderRight: ci === cols.length - 1 ? 'none' : '1px solid #e5e8f0' }} />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {padTop > 0 && <tr style={{ height: padTop }}><td colSpan={cols.length + 1} style={{ padding: 0, border: 'none' }} /></tr>}
            {sorted.slice(first, last).map((row, k) => {
              const ri = first + k
              const selRow = sel?.r === ri
              return (
                <tr key={ri} style={{ height: ROW_H, background: selRow ? '#eef4ff' : ri % 2 ? '#fafbfd' : '#fff' }}>
                  <td style={{ padding: '0 8px', textAlign: 'right', color: '#b0b7c3', borderRight: '1px solid #e5e8f0', borderBottom: '1px solid #f1f3f7', fontSize: 11, userSelect: 'none' }}>{ri + 1}</td>
                  {cols.map((c, ci) => {
                    const v = row[c]
                    const nul = v === null || v === undefined
                    const txt = cellText(v)
                    const dte = !nul && isDateLike(v)
                    const on = sel?.r === ri && sel?.c === ci
                    return (
                      <td key={c}
                        onMouseDown={() => setSel({ r: ri, c: ci })}
                        onDoubleClick={() => setViewer({ col: c, value: v })}
                        title={dte ? `${txt}   (raw ${rawValue(v)})` : txt.length > 60 ? txt : undefined}
                        style={{
                          padding: '0 8px', borderRight: '1px solid #f1f3f7', borderBottom: '1px solid #f1f3f7',
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'default',
                          textAlign: !nul && isNum(v) && typeof v !== 'boolean' ? 'right' : 'left',
                          color: nul ? '#c3c9d4' : dte ? '#0f766e' : typeof v === 'number' ? '#0b5ea8' : '#111827',
                          fontStyle: nul ? 'italic' : 'normal',
                          boxShadow: on ? 'inset 0 0 0 2px #0747bd' : undefined,
                        }}>
                        {nul ? '[null]' : txt}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            {padBot > 0 && <tr style={{ height: padBot }}><td colSpan={cols.length + 1} style={{ padding: 0, border: 'none' }} /></tr>}
            {!total && (
              <tr><td colSpan={cols.length + 1} style={{ padding: 22, textAlign: 'center', color: '#9ca3af', fontFamily: "'Outfit',sans-serif" }}>{empty}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Value viewer — double-click a cell (or Enter) */}
      {viewer && (
        <div onClick={() => setViewer(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 4000, background: 'rgba(13,26,58,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ width: 640, maxWidth: '100%', maxHeight: '70vh', background: '#fff', borderRadius: 10, boxShadow: '0 20px 50px rgba(0,0,0,.25)', display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: "'Outfit',sans-serif" }}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid #e5e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <b style={{ fontSize: 13, color: '#0d1a3a' }}>{viewer.col}</b>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => navigator.clipboard?.writeText(cellText(viewer.value))}
                  style={{ padding: '4px 10px', border: '1px solid #e5e8f0', borderRadius: 6, background: '#fff', fontSize: 12, cursor: 'pointer' }}>Copy</button>
                <button onClick={() => setViewer(null)}
                  style={{ padding: '4px 10px', border: 'none', borderRadius: 6, background: '#f3f4f6', fontSize: 12, cursor: 'pointer' }}>✕</button>
              </div>
            </div>
            <pre style={{ margin: 0, padding: '12px 14px', overflow: 'auto', fontSize: 12.5, lineHeight: 1.6, fontFamily: "'JetBrains Mono','Consolas',monospace", whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: viewer.value === null ? '#9ca3af' : '#111827' }}>
              {viewer.value === null || viewer.value === undefined ? '[null]' : cellText(viewer.value)}
            </pre>
            {/* for a timestamp, also show what actually came over the wire */}
            {isDateLike(viewer.value) && (
              <div style={{ padding: '7px 14px', borderTop: '1px solid #f1f3f7', fontSize: 11.5, color: '#6b7280', fontFamily: "'JetBrains Mono',monospace" }}>
                raw: {rawValue(viewer.value)}
              </div>
            )}
            <div style={{ padding: '7px 14px', borderTop: '1px solid #f1f3f7', fontSize: 11, color: '#9ca3af' }}>
              {cellText(viewer.value).length.toLocaleString()} characters
            </div>
          </div>
        </div>
      )}
    </div>
  )
}