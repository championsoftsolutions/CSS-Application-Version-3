import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { IDocumentData } from '../../../types/form'

/**
 * Visual Designer tab — WYSIWYG layout editor.
 *
 * Draws the form roughly the way css-app renders it (header DCs with their field grid,
 * grid DCs as tables) and lets the developer change the layout on the drawing itself.
 * It writes ONLY properties css-app already reads — the same ones the Designer tab edits:
 *   • header field width   → field.colWith  (span of the group's columns; empty = full row)
 *   • grid column width    → field.colWith  (unit, px = colWith × 10 + 50 — css-app colWidthPx)
 *   • field / column order → group.items order
 *   • grid DC height       → doc.height (px, 0 = auto)
 *   • grid DC table width  → doc.tableWidth (%)
 *   • page layout          → Form → Styles: gridTemplateColumns / gridTemplateRows /
 *                            gridTemplateAreas (desktop branch when the JSON is responsive)
 */
interface Props {
  docs: IDocumentData[]
  setDocs: Dispatch<SetStateAction<IDocumentData[]>>
  form: any
  onFormChange: (f: any) => void
}

type Rect = { r1: number; c1: number; r2: number; c2: number }   // inclusive, 0-based
type Metrics = { cols: number[]; rows: number[]; cg: number; rg: number; pl: number; pt: number }

const PRIMARY = '#0747bd'
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n))
// same mapping as css-app GridDocumentView.colWidthPx
const gridPx = (cw?: number) => (!cw ? 150 : cw > 150 ? clamp(cw, 60, 800) : clamp(cw * 10 + 50, 60, 800))
const pxToUnit = (px: number) => clamp(Math.round((clamp(px, 60, 800) - 50) / 10), 1, 150)

/** split "30% minmax(0,1fr) 2fr" → ['30%','minmax(0,1fr)','2fr'] (respects parentheses) */
const tokens = (s: any): string[] => {
  const out: string[] = []; let cur = ''; let depth = 0
  for (const ch of String(s ?? '')) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = '' } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}
const parseJson = (raw: any): any => {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {} } catch { return null }
}
const branchOf = (root: any): { branch: any; responsive: boolean } =>
  ('desktop' in root || 'mobile' in root || 'tablet' in root)
    ? { branch: root.desktop ?? {}, responsive: true }
    : { branch: root, responsive: false }
const rectsFromAreas = (areas: string): { rects: Record<string, Rect>; rows: number; cols: number } => {
  const rows = (String(areas || '').match(/"[^"]*"|'[^']*'/g) || []).map(r => r.slice(1, -1).trim().split(/\s+/))
  const cols = Math.max(0, ...rows.map(r => r.length))
  const rects: Record<string, Rect> = {}
  rows.forEach((r, ri) => r.forEach((name, ci) => {
    if (name === '.') return
    const cur = rects[name]
    rects[name] = cur ? { r1: Math.min(cur.r1, ri), c1: Math.min(cur.c1, ci), r2: Math.max(cur.r2, ri), c2: Math.max(cur.c2, ci) } : { r1: ri, c1: ci, r2: ri, c2: ci }
  }))
  return { rects, rows: rows.length, cols }
}
const overlaps = (a: Rect, b: Rect) => !(a.r2 < b.r1 || a.r1 > b.r2 || a.c2 < b.c1 || a.c1 > b.c2)
const frOf = (t: string) => { const m = /^([\d.]+)fr$/.exec(t.trim()); return m ? parseFloat(m[1]) : null }
const round2 = (n: number) => Math.round(n * 100) / 100

/** Same resolution css-app uses: base field from doc.fields, overridden by item.field */
const resolve = (doc: IDocumentData, item: any) => {
  const base: any = doc.fields.find((f: any) => String(f.key) === String(item.id) || f.name === item.name)
  if (!base) return null
  return item.field ? { ...base, ...item.field } : base
}
/** visible fields of a DC in css-app order (groups → items), with their group */
const laidOut = (doc: IDocumentData) => {
  const out: { f: any; key: string; gid: string }[] = []
  for (const g of doc.groups || []) for (const it of (g.items || []) as any[]) {
    const f = resolve(doc, it)
    if (f && !f.hidden) out.push({ f, key: String(it.id), gid: String(g.id) })
  }
  return out
}

/** pointer drag helper: capture on the handle, call move on every move and up on release */
const pointerDrag = (e: React.PointerEvent, move: (ev: PointerEvent) => void, up: (ev: PointerEvent) => void) => {
  e.preventDefault(); e.stopPropagation()
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  const mv = (ev: PointerEvent) => move(ev)
  const fin = (ev: PointerEvent) => {
    try { el.releasePointerCapture(ev.pointerId) } catch { /* already released */ }
    el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', fin)
    up(ev)
  }
  el.addEventListener('pointermove', mv); el.addEventListener('pointerup', fin)
}

export default function VisualDesigner({ docs, setDocs, form, onFormChange }: Props) {
  const [sel, setSel] = useState<{ doc: string; key?: string } | null>(null)
  const [fieldPrev, setFieldPrev] = useState<{ doc: string; key: string; value: number } | null>(null)
  const [dcPrev, setDcPrev] = useState<{ doc: string; height?: number; tableWidth?: number } | null>(null)
  const [areaPrev, setAreaPrev] = useState<{ name: string; rect: Rect } | null>(null)
  const [colsPrev, setColsPrev] = useState<string[] | null>(null)
  const [dragField, setDragField] = useState<{ doc: string; key: string } | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<Record<string, string>>({})
  const [showGrid, setShowGrid] = useState(true)
  const [msg, setMsg] = useState('')
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const resizing = useRef(false)
  const canvas = useRef<HTMLDivElement>(null)

  // ── page model (Form → Styles) ─────────────────────────────────────────────
  const root = parseJson((form as any).styles)
  const invalidJson = root === null
  const { branch, responsive } = branchOf(root ?? {})
  const visible = docs.filter(d => !d.hidden)
  const nonGrids = visible.filter(d => !d.asGrid)
  const grids = visible.filter(d => d.asGrid && !d.asPopGrid)
  const popGrids = visible.filter(d => d.asGrid && d.asPopGrid)
  const dcProps: any = branch.dcProps && typeof branch.dcProps === 'object' ? branch.dcProps : { tabs: [] }
  const tabNames: string[] = Array.isArray(dcProps.tabs) ? dcProps.tabs : []
  const tabMembers = (t: string): string[] => (Array.isArray(dcProps[t]) ? dcProps[t] : [])
  const inTab = new Set(tabNames.flatMap(tabMembers))
  const freeNonGrids = nonGrids.filter(d => !inTab.has(d.name))   // a form DC inside a tab group has no area of its own
  const areaIds = [
    ...freeNonGrids.map(d => d.name),
    ...tabNames,
    ...grids.filter(d => !inTab.has(d.name)).map(d => d.name),
  ]
  const isGridLayout = 'gridTemplateAreas' in branch || 'gridTemplateColumns' in branch
  const parsed = rectsFromAreas(branch.gridTemplateAreas)
  const colSizes = tokens(branch.gridTemplateColumns)
  const rowSizes = tokens(branch.gridTemplateRows)
  const nCols = Math.max(colSizes.length, parsed.cols, 1)
  const nRows = Math.max(rowSizes.length, parsed.rows, 1)
  const cols = Array.from({ length: nCols }, (_, i) => colSizes[i] || '1fr')
  const rowz = Array.from({ length: nRows }, (_, i) => rowSizes[i] || 'auto')
  const rects = parsed.rects
  const unplaced = areaIds.filter(id => !rects[id])
  const shownCols = colsPrev ?? cols

  const commit = (patch: Record<string, any>) => {
    const nextBranch = { ...branch, ...patch }
    Object.keys(nextBranch).forEach(k => { if (nextBranch[k] === undefined) delete nextBranch[k] })
    const next = responsive ? { ...root, desktop: nextBranch } : nextBranch
    onFormChange({ ...form, styles: JSON.stringify(next, null, 2) })
  }
  const writeGrid = (r: Record<string, Rect>, c: string[], rw: string[]) => {
    const matrix = Array.from({ length: rw.length }, () => Array.from({ length: c.length }, () => '.'))
    Object.entries(r).forEach(([name, rc]) => {
      for (let y = rc.r1; y <= rc.r2; y++) for (let x = rc.c1; x <= rc.c2; x++) if (matrix[y]?.[x] !== undefined) matrix[y][x] = name
    })
    commit({
      gridTemplateColumns: c.join(' '), gridTemplateRows: rw.join(' '),
      gridTemplateAreas: matrix.map(row => `"${row.join(' ')}"`).join(' '),
    })
  }
  const placeRect = (name: string, rc: Rect) => {
    const clash = Object.entries(rects).find(([k, v]) => k !== name && overlaps(v, rc))
    if (clash) { setMsg(`"${name}" would overlap "${clash[0]}" — move or shrink that one first.`); return }
    setMsg('')
    writeGrid({ ...rects, [name]: rc }, cols, rowz)
  }
  const removeRect = (name: string) => { const { [name]: _x, ...rest } = rects; writeGrid(rest, cols, rowz) }
  const createGrid = () => {
    const c = ['360px', '1fr'], rw = ['1fr', '1fr', 'max-content']
    const r: Record<string, Rect> = {}
    const header = freeNonGrids[0]?.name, footers = freeNonGrids.slice(1).map(d => d.name)
    const right = [...tabNames, ...grids.filter(d => !inTab.has(d.name)).map(d => d.name)]
    if (header) r[header] = { r1: 0, c1: 0, r2: right.length > 1 ? 1 : 0, c2: right.length ? 0 : 1 }
    right.slice(0, 2).forEach((n, i) => { r[n] = { r1: i, c1: 1, r2: right.length === 1 ? 1 : i, c2: 1 } })
    if (footers[0]) r[footers[0]] = { r1: 2, c1: 0, r2: 2, c2: 1 }
    writeGrid(r, c, rw)
  }
  const addTrack = (axis: 'col' | 'row') =>
    axis === 'col' ? writeGrid(rects, [...cols, '1fr'], rowz) : writeGrid(rects, cols, [...rowz, 'auto'])
  const removeTrack = (axis: 'col' | 'row') => {
    const n = axis === 'col' ? nCols : nRows
    if (n <= 1) return
    const last = n - 1
    const next: Record<string, Rect> = {}
    for (const [k, v] of Object.entries(rects)) {
      const lo = axis === 'col' ? v.c1 : v.r1
      if (lo >= last) continue
      next[k] = axis === 'col' ? { ...v, c2: Math.min(v.c2, last - 1) } : { ...v, r2: Math.min(v.r2, last - 1) }
    }
    writeGrid(next, axis === 'col' ? cols.slice(0, -1) : cols, axis === 'row' ? rowz.slice(0, -1) : rowz)
  }
  const setTrack = (axis: 'col' | 'row', i: number, v: string) => {
    const t = (axis === 'col' ? cols : rowz).map((x, k) => (k === i ? (v.trim() || (axis === 'col' ? '1fr' : 'auto')) : x))
    axis === 'col' ? writeGrid(rects, t, rowz) : writeGrid(rects, cols, t)
  }

  // ── measure the rendered page grid (real track sizes → snapping + rulers) ──
  const measure = useCallback(() => {
    const el = canvas.current
    if (!el) { setMetrics(null); return }
    const cs = getComputedStyle(el)
    const nums = (s: string) => s.split(/\s+/).map(parseFloat).filter(n => !isNaN(n))
    const m: Metrics = {
      cols: nums(cs.gridTemplateColumns), rows: nums(cs.gridTemplateRows),
      cg: parseFloat(cs.columnGap) || 0, rg: parseFloat(cs.rowGap) || 0,
      pl: parseFloat(cs.paddingLeft) || 0, pt: parseFloat(cs.paddingTop) || 0,
    }
    setMetrics(prev => (JSON.stringify(prev) === JSON.stringify(m) ? prev : m))
  }, [])
  useLayoutEffect(() => {
    measure()
    const el = canvas.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  })

  const cellAt = (x: number, y: number) => {
    const el = canvas.current, m = metrics
    if (!el || !m) return { r: 0, c: 0, inside: false }
    const b = el.getBoundingClientRect()
    const lx = x - b.left - m.pl, ly = y - b.top - m.pt
    const find = (sizes: number[], gap: number, p: number) => {
      let acc = 0
      for (let i = 0; i < sizes.length; i++) { acc += sizes[i] + gap; if (p < acc - gap / 2) return i }
      return sizes.length - 1
    }
    return {
      c: clamp(find(m.cols, m.cg, lx), 0, nCols - 1), r: clamp(find(m.rows, m.rg, ly), 0, nRows - 1),
      inside: x >= b.left && x <= b.right && y >= b.top && y <= b.bottom,
    }
  }

  // ── page area move / resize / drop from tray ───────────────────────────────
  const dragArea = (e: React.PointerEvent, name: string, mode: 'move' | 'resize') => {
    const start = rects[name]; if (!start) return
    const s = cellAt(e.clientX, e.clientY)
    const calc = (ev: PointerEvent): Rect => {
      const p = cellAt(ev.clientX, ev.clientY)
      if (mode === 'resize') return { ...start, r2: Math.max(start.r1, p.r), c2: Math.max(start.c1, p.c) }
      const dr = clamp(p.r - s.r, -start.r1, nRows - 1 - start.r2), dc = clamp(p.c - s.c, -start.c1, nCols - 1 - start.c2)
      return { r1: start.r1 + dr, r2: start.r2 + dr, c1: start.c1 + dc, c2: start.c2 + dc }
    }
    setSel({ doc: name })
    pointerDrag(e, ev => setAreaPrev({ name, rect: calc(ev) }), ev => {
      const fin = calc(ev); setAreaPrev(null)
      if (JSON.stringify(fin) !== JSON.stringify(start)) placeRect(name, fin)
    })
  }
  const dropFromTray = (e: React.PointerEvent, name: string) => {
    pointerDrag(e, ev => {
      const p = cellAt(ev.clientX, ev.clientY)
      setAreaPrev(p.inside ? { name, rect: { r1: p.r, c1: p.c, r2: p.r, c2: p.c } } : null)
    }, ev => {
      setAreaPrev(null)
      const p = cellAt(ev.clientX, ev.clientY)
      if (p.inside) placeRect(name, { r1: p.r, c1: p.c, r2: p.r, c2: p.c })
    })
  }
  /** drag the divider between column i and i+1 */
  const dragTrack = (e: React.PointerEvent, i: number) => {
    const m = metrics; if (!m) return
    const x0 = e.clientX, wi = m.cols[i], wj = m.cols[i + 1]
    const calc = (ev: PointerEvent): string[] => {
      const dx = ev.clientX - x0
      const next = [...cols]
      const fi = frOf(cols[i]), fj = frOf(cols[i + 1])
      if (fi !== null && fj !== null) {
        const nw = clamp(wi + dx, 40, wi + wj - 40), tot = fi + fj
        const a = round2(tot * nw / (wi + wj))
        next[i] = `${a}fr`; next[i + 1] = `${round2(tot - a)}fr`
      } else if (fi === null) {
        next[i] = `${Math.round(clamp(wi + dx, 40, 4000))}px`
      } else {
        next[i + 1] = `${Math.round(clamp(wj - dx, 40, 4000))}px`
      }
      return next
    }
    pointerDrag(e, ev => setColsPrev(calc(ev)), ev => { const c = calc(ev); setColsPrev(null); writeGrid(rects, c, rowz) })
  }

  // ── doc / field edits (same in-memory schema as the Designer tab) ──────────
  const patchDoc = (name: string, patch: Partial<IDocumentData>) =>
    setDocs(p => p.map(d => (d.name === name ? { ...d, ...patch } : d)))
  const setColWith = (docName: string, key: string, value: number | undefined) =>
    setDocs(p => p.map(d => d.name !== docName ? d : ({
      ...d,
      fields: d.fields.map((f: any) => String(f.key) === key ? { ...f, colWith: value } : f),
      groups: d.groups.map(g => ({
        ...g,
        items: g.items.map((it: any) => String(it.id) === key && it.field ? { ...it, field: { ...it.field, colWith: value } } : it),
      })),
    })))
  const moveField = (docName: string, toGid: string, beforeKey: string | null) => {
    if (!dragField || dragField.doc !== docName || dragField.key === beforeKey) return
    const key = dragField.key
    setDocs(p => p.map(d => {
      if (d.name !== docName) return d
      const groups = d.groups.map(g => ({ ...g, items: [...g.items] }))
      let moved: any = null
      for (const g of groups) {
        const i = g.items.findIndex((it: any) => String(it.id) === key)
        if (i !== -1) { [moved] = g.items.splice(i, 1); break }
      }
      const dst = groups.find(g => String(g.id) === toGid)
      if (!moved || !dst) return d
      const at = beforeKey ? dst.items.findIndex((it: any) => String(it.id) === beforeKey) : -1
      if (at === -1) dst.items.push(moved); else dst.items.splice(at, 0, moved)
      return { ...d, groups }
    }))
  }
  const endDrag = () => { setDragField(null); setOverKey(null) }

  /** field / column right-edge resize */
  const startFieldResize = (e: React.PointerEvent, doc: IDocumentData, key: string, cellEl: HTMLElement | null, gridEl: HTMLElement | null, gcols: number) => {
    if (!cellEl) return
    resizing.current = true
    setSel({ doc: doc.name, key })
    const left = cellEl.getBoundingClientRect().left
    let track = 0, gap = 0
    if (gridEl && !doc.asGrid) {
      gap = parseFloat(getComputedStyle(gridEl).columnGap) || 0
      track = (gridEl.getBoundingClientRect().width - gap * (gcols - 1)) / gcols
    }
    const calc = (x: number) => doc.asGrid
      ? pxToUnit(x - left)
      : clamp(Math.round((x - left + gap) / (track + gap)), 1, gcols)
    pointerDrag(e, ev => setFieldPrev({ doc: doc.name, key, value: calc(ev.clientX) }), ev => {
      setColWith(doc.name, key, calc(ev.clientX))
      setFieldPrev(null)
      resizing.current = false
    })
  }

  /** grid DC height (bottom edge) / table width (right edge) */
  const startDcResize = (e: React.PointerEvent, doc: IDocumentData, axis: 'h' | 'w', boxEl: HTMLElement | null) => {
    if (!boxEl) return
    setSel({ doc: doc.name })
    const b = boxEl.getBoundingClientRect()
    const calc = (ev: PointerEvent) => axis === 'h'
      ? { height: clamp(Math.round((ev.clientY - b.top) / 10) * 10, 60, 3000) }
      : { tableWidth: clamp(Math.round(((ev.clientX - b.left) / b.width) * 20) * 5, 20, 100) }
    pointerDrag(e, ev => setDcPrev({ doc: doc.name, ...calc(ev) }), ev => { patchDoc(doc.name, calc(ev)); setDcPrev(null) })
  }

  // ── renderers ──────────────────────────────────────────────────────────────
  const isSel = (doc: string, key?: string) => sel?.doc === doc && sel?.key === key
  const handleStyle = (active: boolean): React.CSSProperties => ({
    position: 'absolute', top: 0, right: 0, width: 8, height: '100%', cursor: 'ew-resize', zIndex: 2,
    background: active ? PRIMARY : 'transparent', borderRight: `2px solid ${PRIMARY}44`,
  })
  const dropHandlers = (doc: IDocumentData, gid: string, key: string) => ({
    onDragOver: (e: React.DragEvent) => { if (dragField?.doc === doc.name) { e.preventDefault(); e.stopPropagation(); setOverKey(key) } },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); moveField(doc.name, gid, key); endDrag() },
  })
  const dragProps = (doc: IDocumentData, key: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      if (resizing.current) { e.preventDefault(); return }
      setDragField({ doc: doc.name, key }); e.dataTransfer.effectAllowed = 'move'
    },
    onDragEnd: endDrag,
  })

  const headerDoc = (doc: IDocumentData) => (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8, padding: '8px 12px' }}>
      {(doc.groups || []).map(g => {
        const gid = String(g.id)
        const gcols = clamp(Number(g.cols) || 24, 1, 24)
        const gridRef: { current: HTMLDivElement | null } = { current: null }
        const items = (g.items || []).map((it: any) => ({ it, f: resolve(doc, it) })).filter(x => x.f && !x.f.hidden)
        return (
          <div key={gid} style={{ marginBottom: 8 }}>
            {g.showTitle !== false && g.title && (
              <div style={{ padding: '5px 12px', marginBottom: 8, background: `${PRIMARY}18`, borderLeft: `3px solid ${PRIMARY}`, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.06em', color: PRIMARY }}>
                {g.title} <span style={{ fontWeight: 400, color: '#6b7280', textTransform: 'none', letterSpacing: 0 }}>· {gcols} cols</span>
              </div>
            )}
            <div ref={el => { gridRef.current = el }}
              onDragOver={e => { if (dragField?.doc === doc.name) { e.preventDefault(); setOverKey(null) } }}
              onDrop={e => { e.preventDefault(); moveField(doc.name, gid, null); endDrag() }}
              style={{ display: 'grid', gridTemplateColumns: `repeat(${gcols}, minmax(0, 1fr))`, columnGap: 12, rowGap: 10, alignItems: 'start', minHeight: 30 }}>
              {items.length === 0 && <div style={{ gridColumn: '1 / -1', fontSize: 11, color: '#9ca3af' }}>Drop fields here</div>}
              {items.map(({ it, f }) => {
                const key = String(it.id)
                const cw = fieldPrev?.doc === doc.name && fieldPrev.key === key ? fieldPrev.value : f.colWith
                const span = cw ? clamp(Number(cw), 1, gcols) : gcols
                let cellEl: HTMLDivElement | null = null
                const selected = isSel(doc.name, key)
                return (
                  <div key={key} ref={el => { cellEl = el }} {...dragProps(doc, key)} {...dropHandlers(doc, gid, key)}
                    onClick={e => { e.stopPropagation(); setSel({ doc: doc.name, key }) }}
                    title={`${f.name} — drag to move, drag the right edge to resize (${cw ? `${span}/${gcols}` : 'full row'})`}
                    style={{
                      gridColumn: `span ${span}`, position: 'relative', minWidth: 0, padding: 3, borderRadius: 4, cursor: 'grab',
                      outline: selected ? `2px solid ${PRIMARY}` : overKey === key && dragField ? `2px dashed ${PRIMARY}` : '1px dashed transparent',
                      background: overKey === key && dragField ? '#eff6ff' : undefined,
                      opacity: dragField?.key === key && dragField.doc === doc.name ? 0.4 : 1, userSelect: 'none',
                    }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: 3 }}>
                      {f.caption || f.name}{f.allowEmpty === false ? <span style={{ color: '#dc2626' }}> *</span> : null}
                    </div>
                    <div style={{ height: f.modeOfEntry === 'Image' ? 70 : 28, border: '1px solid #d1d5db', borderRadius: 4, background: f.readonly ? '#f3f4f6' : '#fff', display: 'flex', alignItems: 'center', padding: '0 6px', fontSize: 10, color: '#9ca3af', fontFamily: 'monospace', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      {f.name}{f.modeOfEntry && f.modeOfEntry !== 'Input' ? ` · ${f.modeOfEntry}` : ''}
                      <span style={{ marginLeft: 'auto', fontSize: 9, fontWeight: 700, color: PRIMARY }}>{cw ? `${span}/${gcols}` : 'full'}</span>
                    </div>
                    <div draggable={false} onPointerDown={e => startFieldResize(e, doc, key, cellEl, gridRef.current, gcols)}
                      onDoubleClick={e => { e.stopPropagation(); setColWith(doc.name, key, undefined) }}
                      style={handleStyle(fieldPrev?.key === key && fieldPrev.doc === doc.name)} title="drag = width · double-click = full row" />
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )

  const gridDoc = (doc: IDocumentData, fill: boolean) => {
    const fields = laidOut(doc)
    const h = dcPrev?.doc === doc.name && dcPrev.height !== undefined ? dcPrev.height : doc.height
    const tw = dcPrev?.doc === doc.name && dcPrev.tableWidth !== undefined ? dcPrev.tableWidth : (doc.tableWidth ?? 100)
    let boxEl: HTMLDivElement | null = null
    const hasH = !!h && h > 10
    const widthOf = (f: any, key: string) => gridPx(fieldPrev?.doc === doc.name && fieldPrev.key === key ? fieldPrev.value : f.colWith)
    const sumPx = fields.reduce((s, x) => s + widthOf(x.f, x.key), 0) + 36
    return (
      <div ref={el => { boxEl = el }} onClick={() => setSel({ doc: doc.name })}
        style={{
          position: 'relative', display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: 8,
          border: `1px solid ${isSel(doc.name) ? PRIMARY : '#e5e7eb'}`, boxSizing: 'border-box',
          height: hasH ? h : fill ? '100%' : 220, minHeight: hasH ? h : 120,
        }}>
        {doc.showTitle !== false && (
          <div style={{ padding: '6px 10px', fontSize: 12, fontWeight: 700, color: '#111827', borderBottom: '1px solid #f1f5f9', display: 'flex', gap: 8, alignItems: 'center' }}>
            {doc.caption || doc.name}
            <span style={{ fontWeight: 400, fontSize: 10, color: '#6b7280' }}>height {hasH ? `${h}px` : 'auto'} · table {tw}%</span>
          </div>
        )}
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative' }}>
          <table style={{ width: `${tw}%`, minWidth: sumPx, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 11 }}>
            <colgroup>
              <col style={{ width: 36 }} />
              {fields.map(({ f, key }) => <col key={key} style={{ width: widthOf(f, key) }} />)}
            </colgroup>
            <thead>
              <tr>
                <th style={{ background: '#f1f5f9', border: '1px solid #e2e8f0', padding: '6px 4px', color: '#94a3b8' }}>#</th>
                {fields.map(({ f, key, gid }) => {
                  let cellEl: HTMLTableCellElement | null = null
                  const cw = fieldPrev?.doc === doc.name && fieldPrev.key === key ? fieldPrev.value : f.colWith
                  return (
                    <th key={key} ref={el => { cellEl = el }} {...dragProps(doc, key)} {...dropHandlers(doc, gid, key)}
                      onClick={e => { e.stopPropagation(); setSel({ doc: doc.name, key }) }}
                      title={`${f.name} — drag to reorder, drag the right edge to resize (colWith ${cw ?? '—'} = ${gridPx(cw)}px)`}
                      style={{
                        position: 'relative', background: isSel(doc.name, key) ? '#dbeafe' : overKey === key && dragField ? '#eff6ff' : '#f1f5f9',
                        border: '1px solid #e2e8f0', borderLeft: overKey === key && dragField ? `3px solid ${PRIMARY}` : '1px solid #e2e8f0',
                        padding: '6px 10px 6px 6px', textAlign: 'left', fontWeight: 600, color: '#334155', cursor: 'grab',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'none',
                        opacity: dragField?.key === key && dragField.doc === doc.name ? 0.4 : 1,
                      }}>
                      {f.caption || f.name}
                      <span style={{ position: 'absolute', right: 8, bottom: 1, fontSize: 8, color: PRIMARY, fontWeight: 700 }}>{cw ?? ''}</span>
                      <div draggable={false} onPointerDown={e => startFieldResize(e, doc, key, cellEl, null, 1)}
                        style={handleStyle(fieldPrev?.key === key && fieldPrev.doc === doc.name)} />
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {[1, 2, 3].map(r => (
                <tr key={r}>
                  <td style={{ border: '1px solid #f1f5f9', padding: '6px 4px', color: '#cbd5e1', textAlign: 'center' }}>{r}</td>
                  {fields.map(({ key }) => <td key={key} style={{ border: '1px solid #f1f5f9', padding: 6 }} />)}
                </tr>
              ))}
            </tbody>
          </table>
          {/* table width handle */}
          <div onPointerDown={e => startDcResize(e, doc, 'w', boxEl)} onClick={e => e.stopPropagation()} title={`table width ${tw}% — drag`}
            style={{ position: 'absolute', top: 0, left: `calc(${tw}% - 4px)`, width: 8, height: 34, cursor: 'ew-resize', background: dcPrev?.doc === doc.name && dcPrev.tableWidth !== undefined ? PRIMARY : `${PRIMARY}33`, borderRadius: 3 }} />
        </div>
        {/* height handle */}
        <div onPointerDown={e => startDcResize(e, doc, 'h', boxEl)} onDoubleClick={e => { e.stopPropagation(); patchDoc(doc.name, { height: 0 }) }}
          onClick={e => e.stopPropagation()} title="drag = DC height · double-click = auto"
          style={{ position: 'absolute', left: '50%', bottom: -5, transform: 'translateX(-50%)', width: 60, height: 9, borderRadius: 5, cursor: 'ns-resize', zIndex: 3, background: dcPrev?.doc === doc.name && dcPrev.height !== undefined ? PRIMARY : '#93c5fd', border: '1px solid #fff' }} />
      </div>
    )
  }

  const tabGroup = (t: string) => {
    // grid and form (non-grid) DCs can both be tabs
    const members = tabMembers(t).map(n => visible.find(g => g.name === n && !(g.asGrid && g.asPopGrid))).filter((d): d is IDocumentData => !!d)
    const cur = members.find(m => m.name === activeTab[t]) ?? members[0]
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div style={{ display: 'flex', gap: 2, borderBottom: '1px solid #e5e7eb' }}>
          {members.map(m => (
            <button key={m.name} onClick={() => setActiveTab(p => ({ ...p, [t]: m.name }))}
              style={{ padding: '4px 12px', fontSize: 11, border: 'none', borderBottom: cur?.name === m.name ? `2px solid ${PRIMARY}` : '2px solid transparent', fontWeight: cur?.name === m.name ? 700 : 400, borderRadius: 0 }}>
              {m.caption || m.name}
            </button>
          ))}
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: cur && !cur.asGrid ? 'auto' : undefined }}>{cur ? (cur.asGrid ? gridDoc(cur, true) : headerDoc(cur)) : <div style={{ fontSize: 11, color: '#9ca3af', padding: 10 }}>Empty tab group</div>}</div>
      </div>
    )
  }

  const areaContent = (id: string) => {
    const d = visible.find(x => x.name === id)
    if (tabNames.includes(id)) return tabGroup(id)
    if (!d) return <div style={{ fontSize: 11, color: '#9ca3af', padding: 10 }}>{id} (not a visible DC)</div>
    return d.asGrid ? gridDoc(d, true) : headerDoc(d)
  }
  const areaLabel = (id: string) => {
    if (tabNames.includes(id)) return `${id} · Tabs`
    const d = visible.find(x => x.name === id)
    if (!d) return id
    return `${d.caption || d.name} · ${d.name}${d.asGrid ? '' : freeNonGrids[0]?.name === d.name ? ' · Header' : ' · Footer'}`
  }

  // ── selection inspector ────────────────────────────────────────────────────
  const inspector = () => {
    if (!sel) return <span style={{ fontSize: 11, color: '#6b7280' }}>Click a field, column or DC to see exact values.</span>
    const d = docs.find(x => x.name === sel.doc)
    const rc = rects[sel.doc]
    const num: React.CSSProperties = { width: 64, padding: '2px 6px', fontSize: 12 }
    const lbl: React.CSSProperties = { fontSize: 11, display: 'flex', alignItems: 'center', gap: 5 }
    if (d && sel.key) {
      const it = laidOut(d).find(x => x.key === sel.key)
      if (!it) return null
      return (
        <>
          <b style={{ fontSize: 12 }}>{d.name}.{it.f.name}</b>
          <label style={lbl}>colWith
            <input type="number" min={1} max={d.asGrid ? 150 : 24} value={it.f.colWith ?? ''} placeholder={d.asGrid ? '—' : 'full'} style={num}
              onChange={e => setColWith(d.name, sel.key!, e.target.value === '' ? undefined : clamp(parseInt(e.target.value) || 1, 1, d.asGrid ? 150 : 24))} />
          </label>
          <span style={{ fontSize: 11, color: '#6b7280' }}>{d.asGrid ? `= ${gridPx(it.f.colWith)}px` : 'columns of the group (empty = full row)'}</span>
        </>
      )
    }
    return (
      <>
        <b style={{ fontSize: 12 }}>{areaLabel(sel.doc)}</b>
        {d?.asGrid && (
          <>
            <label style={lbl}>Height px (0 = auto)
              <input type="number" min={0} step={10} value={d.height || 0} style={num} onChange={e => patchDoc(d.name, { height: Math.max(0, parseInt(e.target.value) || 0) })} />
            </label>
            <label style={lbl}>Table width %
              <input type="number" min={20} max={100} step={5} value={d.tableWidth ?? 100} style={num} onChange={e => patchDoc(d.name, { tableWidth: clamp(parseInt(e.target.value) || 100, 20, 100) })} />
            </label>
          </>
        )}
        {isGridLayout && rc && (
          <span style={{ fontSize: 11, color: '#6b7280' }}>area: column {rc.c1 + 1}{rc.c2 > rc.c1 ? `–${rc.c2 + 1}` : ''}, row {rc.r1 + 1}{rc.r2 > rc.r1 ? `–${rc.r2 + 1}` : ''}</span>
        )}
      </>
    )
  }

  if (invalidJson) {
    return <div style={{ padding: 24, color: '#b91c1c', fontSize: 13 }}>Form → Styles is not valid JSON. Fix it in the <b>Styles</b> tab first, then come back here.</div>
  }

  // ── page ───────────────────────────────────────────────────────────────────
  const shownRects: Record<string, Rect> = { ...rects, ...(areaPrev ? { [areaPrev.name]: areaPrev.rect } : {}) }
  const cssPass: React.CSSProperties = {}
  for (const k of ['gap', 'rowGap', 'columnGap', 'padding', 'background'] as const) if (branch[k] !== undefined) (cssPass as any)[k] = branch[k]

  const colEdges = metrics ? metrics.cols.map((_, i) => metrics.pl + metrics.cols.slice(0, i + 1).reduce((a, b) => a + b, 0) + metrics.cg * i + metrics.cg / 2) : []
  const colMids = metrics ? metrics.cols.map((w, i) => metrics.pl + metrics.cols.slice(0, i).reduce((a, b) => a + b, 0) + metrics.cg * i + w / 2) : []
  const rowMids = metrics ? metrics.rows.map((h, i) => metrics.pt + metrics.rows.slice(0, i).reduce((a, b) => a + b, 0) + metrics.rg * i + h / 2) : []
  const trackInp: React.CSSProperties = { width: 92, padding: '1px 4px', fontSize: 11, fontFamily: 'monospace', textAlign: 'center' }

  const gridPage = (
    <div style={{ position: 'relative', paddingLeft: 104 }}>
      {/* column ruler — type a size, or drag the ┃ dividers */}
      <div style={{ position: 'relative', height: 26, marginBottom: 4 }}>
        {colMids.map((x, i) => (
          <input key={`c${i}-${shownCols[i]}`} defaultValue={shownCols[i]} title={`Column ${i + 1} width`}
            onBlur={e => { if (e.target.value !== cols[i]) setTrack('col', i, e.target.value) }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            style={{ ...trackInp, position: 'absolute', top: 2, left: x - 46 }} />
        ))}
        {colEdges.slice(0, -1).map((x, i) => (
          <div key={`d${i}`} onPointerDown={e => dragTrack(e, i)} title="drag to change the column widths"
            style={{ position: 'absolute', top: 0, left: x - 4, width: 8, height: 26, cursor: 'col-resize', background: colsPrev ? PRIMARY : `${PRIMARY}55`, borderRadius: 3 }} />
        ))}
      </div>
      {/* row ruler */}
      <div style={{ position: 'absolute', left: 0, top: 30, width: 96, height: '100%' }}>
        {rowMids.map((y, i) => (
          <input key={`r${i}-${rowz[i]}`} defaultValue={rowz[i]} title={`Row ${i + 1} height`}
            onBlur={e => { if (e.target.value !== rowz[i]) setTrack('row', i, e.target.value) }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            style={{ ...trackInp, position: 'absolute', left: 0, top: y - 10 }} />
        ))}
      </div>
      <div ref={canvas} style={{
        display: 'grid', gap: 8, ...cssPass, minHeight: 560, position: 'relative',
        gridTemplateColumns: shownCols.join(' '), gridTemplateRows: rowz.join(' '),
        background: (cssPass as any).background ?? '#f3f5f8', borderRadius: 6, outline: '1px solid #e2e8f0',
      }}>
        {showGrid && Array.from({ length: nRows * nCols }, (_, k) => (
          <div key={`cell${k}`} style={{ gridRow: Math.floor(k / nCols) + 1, gridColumn: (k % nCols) + 1, border: '1px dashed #cbd5e1', borderRadius: 4, minHeight: 24, pointerEvents: 'none' }} />
        ))}
        {Object.entries(shownRects).filter(([id]) => areaIds.includes(id) || rects[id]).map(([id, rc]) => (
          <div key={id} style={{
            gridRow: `${rc.r1 + 1} / ${rc.r2 + 2}`, gridColumn: `${rc.c1 + 1} / ${rc.c2 + 2}`, minWidth: 0, minHeight: 0,
            position: 'relative', display: 'flex', flexDirection: 'column',
            outline: areaPrev?.name === id ? `2px dashed ${PRIMARY}` : isSel(id) ? `2px solid ${PRIMARY}` : '1px solid #cbd5e1',
            borderRadius: 6, background: areaPrev?.name === id ? '#dbeafecc' : 'transparent', zIndex: areaPrev?.name === id ? 5 : 1,
          }}>
            <div onPointerDown={e => dragArea(e, id, 'move')} title="drag to move this area"
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 6px', fontSize: 10, color: '#475569', background: '#e2e8f0', borderRadius: '6px 6px 0 0', cursor: 'move', userSelect: 'none', flexShrink: 0 }}>
              <span>⠿</span><b>{areaLabel(id)}</b>
              <button onPointerDown={e => e.stopPropagation()} onClick={() => removeRect(id)} title="Remove from the page layout"
                style={{ marginLeft: 'auto', border: 'none', background: 'none', color: '#dc2626', padding: 0, fontSize: 11 }}>✕</button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 2 }}>{areaContent(id)}</div>
            <div onPointerDown={e => dragArea(e, id, 'resize')} title="drag to resize the area (snaps to page cells)"
              style={{ position: 'absolute', right: 0, bottom: 0, width: 16, height: 16, cursor: 'nwse-resize', color: PRIMARY, fontSize: 13, lineHeight: '16px', textAlign: 'center', zIndex: 4, background: '#ffffffcc', borderRadius: 3 }}>◢</div>
          </div>
        ))}
      </div>
    </div>
  )

  const flowPage = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, background: '#f3f5f8', padding: 12, borderRadius: 6 }}>
      {nonGrids[0] && <div onClick={() => setSel({ doc: nonGrids[0].name })}>{headerDoc(nonGrids[0])}</div>}
      {grids.map(g => <div key={g.name}>{gridDoc(g, false)}</div>)}
      {nonGrids.slice(1).map(d => <div key={d.name} onClick={() => setSel({ doc: d.name })}>{headerDoc(d)}</div>)}
    </div>
  )

  return (
    <div className="vis-designer" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, color: '#111827', background: '#f8fafc' }}>
      <style>{`
        .vis-designer { color: #111827; }
        .vis-designer input:not([type=checkbox]), .vis-designer select { background: #fff !important; color: #111827 !important; border: 1px solid #d1d5db; border-radius: 4px; }
        .vis-designer input[type=checkbox] { accent-color: ${PRIMARY}; }
        .vis-designer button { background: #fff; color: #111827; border: 1px solid #d1d5db; border-radius: 4px; cursor: pointer; }
      `}</style>
      {/* toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '6px 16px', background: '#fff', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
        {isGridLayout ? (
          <>
            <span style={{ fontSize: 12 }}>Columns <button onClick={() => removeTrack('col')}>−</button> {nCols} <button onClick={() => addTrack('col')}>+</button></span>
            <span style={{ fontSize: 12 }}>Rows <button onClick={() => removeTrack('row')}>−</button> {nRows} <button onClick={() => addTrack('row')}>+</button></span>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={showGrid} onChange={e => setShowGrid(e.target.checked)} /> page cells</label>
          </>
        ) : (
          <>
            <span style={{ fontSize: 12, color: '#6b7280' }}>No page grid in Form → Styles — css-app stacks the DCs top to bottom.</span>
            <button onClick={createGrid} style={{ fontSize: 12, padding: '2px 10px' }}>Create page grid</button>
          </>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginLeft: 'auto', flexWrap: 'wrap' }}>{inspector()}</div>
      </div>
      <div style={{ padding: '4px 16px', fontSize: 11, color: '#6b7280', background: '#fff', borderBottom: '1px solid #f1f5f9', flexShrink: 0 }}>
        Drag a field / column to reorder · drag its right edge to resize (double-click = full row) · grid DC: blue bar at the bottom = height, at the table top = table width
        {isGridLayout && ' · area title bar = move, ◢ = resize · column ruler: type sizes or drag ┃'}
        {responsive && <> · editing the <b>desktop</b> section of Styles</>}
      </div>
      {msg && <div style={{ padding: '4px 16px', color: '#b91c1c', fontSize: 12, background: '#fef2f2' }}>{msg} <button onClick={() => setMsg('')} style={{ fontSize: 10, marginLeft: 6 }}>ok</button></div>}

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 16 }} onClick={() => setSel(null)}>
        <div onClick={e => e.stopPropagation()}>
          {isGridLayout && unplaced.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10, fontSize: 11, color: '#b45309' }}>
              Not on the page — drag into a cell:
              {unplaced.map(id => (
                <span key={id} onPointerDown={e => dropFromTray(e, id)}
                  style={{ padding: '3px 10px', border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: 12, cursor: 'grab', color: '#92400e', userSelect: 'none' }}>
                  ⠿ {areaLabel(id)}
                </span>
              ))}
            </div>
          )}
          {isGridLayout ? gridPage : flowPage}

          {popGrids.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', marginBottom: 6 }}>Popup grids (opened from a field, not on the page)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {popGrids.map(g => <div key={g.name}>{gridDoc(g, false)}</div>)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
