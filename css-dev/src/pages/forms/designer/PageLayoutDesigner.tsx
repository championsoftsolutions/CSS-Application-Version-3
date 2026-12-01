import { useMemo, useRef, useState } from 'react'
import type { IDocumentData } from '../../../types/form'

/**
 * Page layout designer — draws the form's CSS-grid layout and writes it into Form → Styles.
 *
 * css-app (DataContainerLayout / FormPreview) already understands:
 *   gridTemplateColumns / gridTemplateRows / gridTemplateAreas / gap …   on the form container
 *   dcProps: { tabs: ['tab1'], tab1: ['dc2','dc3'] }                      tab groups (a tab group is one grid area)
 * Area names: header document = its DC name, every other DC = its DC name, a tab group = its tab name.
 * This designer only edits those keys; every other key in the Styles JSON is kept.
 */
interface Props {
  docs: IDocumentData[]
  form: any
  onFormChange: (f: any) => void
}

type Rect = { r1: number; c1: number; r2: number; c2: number }   // inclusive, 0-based
const COLORS = ['#dbeafe', '#dcfce7', '#fef3c7', '#fce7f3', '#e0e7ff', '#ccfbf1', '#fee2e2', '#f3e8ff']
const PRIMARY = '#0747bd'
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n))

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

/** which object holds the layout keys: flat JSON, or the "desktop" branch of a responsive JSON */
const branchOf = (root: any): { branch: any; responsive: boolean } =>
  ('desktop' in root || 'mobile' in root || 'tablet' in root)
    ? { branch: root.desktop ?? {}, responsive: true }
    : { branch: root, responsive: false }

const rectsFromAreas = (areas: string): { rects: Record<string, Rect>; rows: number; cols: number; bad: string[] } => {
  const rows = (String(areas || '').match(/"[^"]*"|'[^']*'/g) || []).map(r => r.slice(1, -1).trim().split(/\s+/))
  const cols = Math.max(0, ...rows.map(r => r.length))
  const rects: Record<string, Rect> = {}
  rows.forEach((r, ri) => r.forEach((name, ci) => {
    if (name === '.') return
    const cur = rects[name]
    rects[name] = cur ? { r1: Math.min(cur.r1, ri), c1: Math.min(cur.c1, ci), r2: Math.max(cur.r2, ri), c2: Math.max(cur.c2, ci) } : { r1: ri, c1: ci, r2: ri, c2: ci }
  }))
  const bad: string[] = []
  for (const [name, rc] of Object.entries(rects)) {
    for (let r = rc.r1; r <= rc.r2; r++) for (let c = rc.c1; c <= rc.c2; c++) if (rows[r]?.[c] !== name) { if (!bad.includes(name)) bad.push(name) }
  }
  return { rects, rows: rows.length, cols, bad }
}

const overlaps = (a: Rect, b: Rect) => !(a.r2 < b.r1 || a.r1 > b.r2 || a.c2 < b.c1 || a.c1 > b.c2)


// ── row / column size picker ─────────────────────────────────────────────────
const SIZE_GROUPS: { label: string; opts: [string, string][] }[] = [
  { label: 'Content based', opts: [
    ['auto', 'auto — fits the content and also takes any free space'],
    ['max-content', 'max-content — exactly the content size (best for footers / totals)'],
    ['min-content', 'min-content — the smallest size without overflow'],
  ] },
  { label: 'Share of free space', opts: [
    ['1fr', '1fr — one share of the free space'],
    ['2fr', '2fr — two shares'], ['3fr', '3fr — three shares'], ['0.5fr', '0.5fr — half a share'],
  ] },
  { label: 'Fixed', opts: [
    ['50px', '50px'], ['100px', '100px'], ['150px', '150px'], ['200px', '200px'], ['300px', '300px'], ['360px', '360px'], ['400px', '400px'], ['500px', '500px'],
  ] },
  { label: 'Percent', opts: [['20%', '20%'], ['25%', '25%'], ['30%', '30%'], ['33%', '33%'], ['40%', '40%'], ['50%', '50%'], ['60%', '60%'], ['75%', '75%']] },
  { label: 'Range', opts: [
    ['minmax(100px, auto)', 'minmax(100px, auto) — at least 100px, grows with content'],
    ['minmax(200px, 1fr)', 'minmax(200px, 1fr) — at least 200px, shares free space'],
    ['minmax(0, 1fr)', 'minmax(0, 1fr) — shares free space, may shrink to 0'],
    ['fit-content(300px)', 'fit-content(300px) — content size, but never more than 300px'],
  ] },
]
const SIZE_ALL = SIZE_GROUPS.flatMap(g => g.opts.map(o => o[0]))

function SizePick({ value, onChange, title }: { value: string; onChange: (v: string) => void; title: string }) {
  const known = SIZE_ALL.includes(value)
  const [custom, setCustom] = useState(false)
  const showCustom = custom || !known
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <select value={showCustom ? '__custom' : value} title={title}
        onChange={e => { if (e.target.value === '__custom') setCustom(true); else { setCustom(false); onChange(e.target.value) } }}
        style={{ width: '100%', padding: '2px 4px', fontSize: 11, fontFamily: 'monospace', boxSizing: 'border-box' }}>
        {SIZE_GROUPS.map(g => (
          <optgroup key={g.label} label={g.label}>
            {g.opts.map(([v, d]) => <option key={v} value={v} title={d}>{v}</option>)}
          </optgroup>
        ))}
        <option value="__custom">Custom…</option>
      </select>
      {showCustom && (
        <input value={value} onChange={e => onChange(e.target.value)} placeholder="e.g. 12rem, calc(...)"
          style={{ width: '100%', padding: '2px 4px', fontSize: 11, fontFamily: 'monospace', boxSizing: 'border-box' }} />
      )}
    </div>
  )
}

export default function PageLayoutDesigner({ docs, form, onFormChange }: Props) {
  const [active, setActive] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ name: string; rect: Rect } | null>(null)
  const [msg, setMsg] = useState('')
  const [dragItem, setDragItem] = useState<string | null>(null)
  const canvas = useRef<HTMLDivElement>(null)

  const root = parseJson((form as any).styles)
  const invalidJson = root === null
  const { branch, responsive } = branchOf(root ?? {})

  // ── what css-app lays out ──────────────────────────────────────────────────
  const visible = docs.filter(d => !d.hidden)
  const nonGrids = visible.filter(d => !d.asGrid)
  const grids = visible.filter(d => d.asGrid && !d.asPopGrid)
  const dcProps: any = branch.dcProps && typeof branch.dcProps === 'object' ? branch.dcProps : { tabs: [] }
  const tabNames: string[] = Array.isArray(dcProps.tabs) ? dcProps.tabs : []
  const tabMembers = (t: string): string[] => (Array.isArray(dcProps[t]) ? dcProps[t] : [])
  const inTab = new Set(tabNames.flatMap(tabMembers))
  // what a tab group may hold: grid DCs and non-grid (form) DCs; a pop grid opens from a button, so not that
  const tabCandidates = visible.filter(d => !(d.asGrid && d.asPopGrid))

  const items = useMemo(() => {
    const list: { id: string; label: string; kind: string }[] = []
    // a non-grid DC inside a tab group has no area of its own
    nonGrids.filter(d => !inTab.has(d.name)).forEach((d, i) => list.push({ id: d.name, label: `${d.caption || d.name}`, kind: i === 0 ? 'Header' : 'Footer' }))
    tabNames.forEach(t => list.push({ id: t, label: `Tabs: ${tabMembers(t).join(', ') || '(empty)'}`, kind: 'Tab group' }))
    grids.filter(d => !inTab.has(d.name)).forEach(d => list.push({ id: d.name, label: `${d.caption || d.name}`, kind: 'Grid' }))
    return list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, JSON.stringify(dcProps)])
  const colorOf = (id: string) => COLORS[Math.max(0, items.findIndex(i => i.id === id)) % COLORS.length]

  // ── grid model from the Styles JSON ────────────────────────────────────────
  const parsed = rectsFromAreas(branch.gridTemplateAreas)
  const colSizes = tokens(branch.gridTemplateColumns)
  const rowSizes = tokens(branch.gridTemplateRows)
  const nCols = Math.max(colSizes.length, parsed.cols) || 12   // empty page → 12 × 8 blank grid
  const nRows = Math.max(rowSizes.length, parsed.rows) || 8
  const hasGrid = nCols > 0 && nRows > 0
  const cols = Array.from({ length: nCols }, (_, i) => colSizes[i] || '1fr')
  const rowz = Array.from({ length: nRows }, (_, i) => rowSizes[i] || (rowSizes.length ? 'auto' : '1fr'))
  const rects: Record<string, Rect> = Object.fromEntries(Object.entries(parsed.rects).filter(([k]) => items.some(i => i.id === k) || true))
  const unplaced = items.filter(i => !rects[i.id])

  // ── write back ─────────────────────────────────────────────────────────────
  const commit = (patch: Record<string, any>) => {
    const nextBranch = { ...branch, ...patch }
    Object.keys(nextBranch).forEach(k => { if (nextBranch[k] === undefined) delete nextBranch[k] })
    const next = responsive ? { ...root, desktop: nextBranch } : nextBranch
    onFormChange({ ...form, styles: JSON.stringify(next, null, 2) })
  }
  const writeGrid = (r: Record<string, Rect>, c: string[], rw: string[], extra: Record<string, any> = {}) => {
    const matrix = Array.from({ length: rw.length }, () => Array.from({ length: c.length }, () => '.'))
    Object.entries(r).forEach(([name, rc]) => {
      for (let y = rc.r1; y <= rc.r2; y++) for (let x = rc.c1; x <= rc.c2; x++) if (matrix[y]?.[x] !== undefined) matrix[y][x] = name
    })
    commit({
      gridTemplateColumns: c.join(' '), gridTemplateRows: rw.join(' '),
      gridTemplateAreas: matrix.map(row => `"${row.join(' ')}"`).join(' '),
      ...extra,
    })
  }

  const placeRect = (name: string, rc: Rect) => {
    const clash = Object.entries(rects).find(([k, v]) => k !== name && overlaps(v, rc))
    if (clash) { setMsg(`"${name}" overlaps "${clash[0]}" — move or shrink that one first.`); return }
    setMsg('')
    writeGrid({ ...rects, [name]: rc }, cols, rowz)
  }
  const removeRect = (name: string) => { const { [name]: _x, ...rest } = rects; writeGrid(rest, cols, rowz) }

  const createGrid = () => {
    const c = ['360px', '1fr'], rw = ['1fr', '1fr', 'auto']
    const r: Record<string, Rect> = {}
    const freeNonGrids = nonGrids.filter(d => !inTab.has(d.name))
    const header = freeNonGrids[0]?.name, footers = freeNonGrids.slice(1).map(d => d.name)
    const standalone = grids.filter(d => !inTab.has(d.name)).map(d => d.name)
    const right = [...tabNames, ...standalone]
    if (header) r[header] = { r1: 0, c1: 0, r2: 1, c2: 0 }
    right.slice(0, 2).forEach((n, i) => { r[n] = { r1: i, c1: 1, r2: i, c2: 1 } })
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
  const setSize = (axis: 'col' | 'row', i: number, v: string) => {
    const t = (axis === 'col' ? cols : rowz).map((x, k) => (k === i ? (v.trim() || (axis === 'col' ? '1fr' : 'auto')) : x))
    axis === 'col' ? writeGrid(rects, t, rowz) : writeGrid(rects, cols, t)
  }

  // ── tab groups (dcProps) ───────────────────────────────────────────────────
  const setDcProps = (p: any) => commit({ dcProps: p.tabs?.length || Object.keys(p).some(k => k !== 'tabs') ? p : undefined })
  const addTab = () => {
    let n = 1; while (tabNames.includes(`tab${n}`)) n++
    setDcProps({ ...dcProps, tabs: [...tabNames, `tab${n}`], [`tab${n}`]: [] })
  }
  const delTab = (t: string) => {
    const { [t]: _x, ...rest } = dcProps
    const { [t]: _y, ...rects2 } = rects
    const nextProps = { ...rest, tabs: tabNames.filter(x => x !== t) }
    const dp = nextProps.tabs.length || Object.keys(nextProps).some(k => k !== 'tabs') ? nextProps : undefined
    // one write — two separate commits would each start from the same (stale) styles object
    if (hasGrid) writeGrid(rects2, cols, rowz, { dcProps: dp }); else commit({ dcProps: dp })
  }
  const toggleMember = (t: string, dc: string) => {
    const next: any = { ...dcProps, tabs: tabNames }
    tabNames.forEach(x => { next[x] = tabMembers(x).filter(n => n !== dc) })   // a DC belongs to one tab group only
    if (!tabMembers(t).includes(dc)) next[t] = [...next[t], dc]
    // a DC that moved into a tab no longer has its own area
    if (next[t].includes(dc) && rects[dc]) {
      const { [dc]: _z, ...rest } = rects
      writeGrid(rest, cols, rowz, { dcProps: next })
      return
    }
    setDcProps(next)
  }

  // ── pointer interaction on the canvas ──────────────────────────────────────
  const cellAt = (x: number, y: number) => {
    const b = canvas.current!.getBoundingClientRect()
    return { r: clamp(Math.floor(((y - b.top) / b.height) * nRows), 0, nRows - 1), c: clamp(Math.floor(((x - b.left) / b.width) * nCols), 0, nCols - 1) }
  }
  const drag = (e: React.PointerEvent, name: string, mode: 'paint' | 'move' | 'resize', start: Rect | null) => {
    e.preventDefault(); e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const s = cellAt(e.clientX, e.clientY)
    let cur: Rect | null = start
    const calc = (x: number, y: number): Rect | null => {
      const p = cellAt(x, y)
      if (mode === 'paint') return { r1: Math.min(s.r, p.r), c1: Math.min(s.c, p.c), r2: Math.max(s.r, p.r), c2: Math.max(s.c, p.c) }
      if (!start) return null
      if (mode === 'resize') return { ...start, r2: Math.max(start.r1, p.r), c2: Math.max(start.c1, p.c) }
      const dr = clamp(p.r - s.r, -start.r1, nRows - 1 - start.r2), dc = clamp(p.c - s.c, -start.c1, nCols - 1 - start.c2)
      return { r1: start.r1 + dr, r2: start.r2 + dr, c1: start.c1 + dc, c2: start.c2 + dc }
    }
    cur = calc(e.clientX, e.clientY)
    if (cur) setPreview({ name, rect: cur })
    const move = (ev: PointerEvent) => { cur = calc(ev.clientX, ev.clientY); if (cur) setPreview({ name, rect: cur }) }
    const up = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId)
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up)
      const fin = calc(ev.clientX, ev.clientY)
      setPreview(null)
      if (fin) placeRect(name, fin)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up)
  }

  // ── drop a palette item on the canvas ──────────────────────────────────────
  const defaultSize = (kind: string) =>
    kind === 'Footer' ? { w: nCols, h: 1 } : kind === 'Header' ? { w: Math.max(1, Math.round(nCols / 3)), h: Math.max(1, Math.round(nRows / 2)) } : { w: Math.max(1, Math.round(nCols / 2)), h: Math.max(1, Math.round(nRows / 3)) }
  const dropOnCanvas = (e: React.DragEvent) => {
    e.preventDefault()
    const name = dragItem; setDragItem(null)
    if (!name) return
    const { r, c } = cellAt(e.clientX, e.clientY)
    const existing = rects[name]
    const size = existing ? { w: existing.c2 - existing.c1 + 1, h: existing.r2 - existing.r1 + 1 } : defaultSize(items.find(i => i.id === name)?.kind ?? 'Grid')
    let w = Math.min(size.w, nCols - c), h = Math.min(size.h, nRows - r)
    const others = Object.entries(rects).filter(([k]) => k !== name).map(([, v]) => v)
    // shrink until it fits in free space (never overlap another area)
    while ((w > 1 || h > 1) && others.some(o => overlaps(o, { r1: r, c1: c, r2: r + h - 1, c2: c + w - 1 }))) {
      if (w >= h && w > 1) w--; else if (h > 1) h--; else w--
    }
    setActive(name)
    placeRect(name, { r1: r, c1: c, r2: r + h - 1, c2: c + w - 1 })
  }
  const clearLayout = () => commit({ gridTemplateColumns: undefined, gridTemplateRows: undefined, gridTemplateAreas: undefined })

  // exact position / size of the selected area
  const setPos = (name: string, k: 'col' | 'colSpan' | 'row' | 'rowSpan', v: number) => {
    const rc = rects[name]; if (!rc) return
    let col = rc.c1 + 1, colSpan = rc.c2 - rc.c1 + 1, row = rc.r1 + 1, rowSpan = rc.r2 - rc.r1 + 1
    if (k === 'col') col = v; if (k === 'colSpan') colSpan = v; if (k === 'row') row = v; if (k === 'rowSpan') rowSpan = v
    col = clamp(col, 1, nCols); row = clamp(row, 1, nRows)
    colSpan = clamp(colSpan, 1, nCols - col + 1); rowSpan = clamp(rowSpan, 1, nRows - row + 1)
    placeRect(name, { r1: row - 1, c1: col - 1, r2: row + rowSpan - 2, c2: col + colSpan - 2 })
  }

  // ── UI ─────────────────────────────────────────────────────────────────────
  const shown: Record<string, Rect> = { ...rects, ...(preview ? { [preview.name]: preview.rect } : {}) }
  const small: React.CSSProperties = { fontSize: 11, color: '#6b7280' }
  const inp: React.CSSProperties = { width: 78, padding: '2px 6px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 11, fontFamily: 'monospace' }

  if (invalidJson) {
    return <div style={{ padding: 24, color: '#b91c1c', fontSize: 13 }}>Form → Styles is not valid JSON. Fix it in the <b>Styles</b> tab first, then come back here.</div>
  }

  return (
    <div style={{ flex: 1, display: 'flex', minHeight: 0, background: '#f8fafc' }}>
      {/* ── palette ── */}
      <div style={{ width: 250, flexShrink: 0, borderRight: '1px solid #e5e7eb', background: '#fff', overflowY: 'auto', padding: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', marginBottom: 2 }}>Areas</div>
        <div style={{ ...small, marginBottom: 8 }}>Drag an area onto the page →</div>
        {items.map(it => (
          <div key={it.id} draggable onDragStart={e => { setDragItem(it.id); setActive(it.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => setDragItem(null)} onClick={() => setActive(it.id)} style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 5, borderRadius: 6, cursor: 'grab',
            border: `1px solid ${active === it.id ? PRIMARY : '#e5e7eb'}`, background: active === it.id ? '#eff6ff' : '#fff',
          }}>
            <span style={{ width: 14, height: 14, borderRadius: 3, background: colorOf(it.id), border: '1px solid #94a3b8', flexShrink: 0 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.id} <span style={{ fontWeight: 400, color: '#6b7280' }}>· {it.kind}</span></div>
              <div style={{ ...small, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</div>
            </div>
            {rects[it.id] ? <span title="placed" style={{ color: '#16a34a', fontSize: 12 }}>✓</span> : <span title="not placed" style={{ color: '#d97706', fontSize: 11 }}>!</span>}
          </div>
        ))}

        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', margin: '14px 0 6px', display: 'flex', alignItems: 'center' }}>
          Tab groups
          <button onClick={addTab} style={{ marginLeft: 'auto', fontSize: 11, border: '1px solid #d1d5db', background: '#fff', borderRadius: 4, cursor: 'pointer', padding: '1px 8px' }}>+ Add</button>
        </div>
        {tabNames.length === 0 && <div style={small}>Group several DCs — grids or forms — into one tabbed area (e.g. “Expense Details | Offset | Other Info”).</div>}
        {tabNames.map(t => (
          <div key={t} style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: 8, marginBottom: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
              <b style={{ fontSize: 12 }}>{t}</b>
              <button onClick={() => delTab(t)} title="Delete tab group" style={{ marginLeft: 'auto', border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer' }}>✕</button>
            </div>
            {tabCandidates.map(g => (
              <label key={g.name} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '1px 0' }}>
                <input type="checkbox" checked={tabMembers(t).includes(g.name)} onChange={() => toggleMember(t, g.name)} />
                {g.caption || g.name} <span style={small}>({g.name}{g.asGrid ? '' : ' · form'})</span>
              </label>
            ))}
          </div>
        ))}
        <div style={{ ...small, lineHeight: 1.5, marginTop: 10 }}>
          Tab height = the tallest member’s <b>Height</b> (DC property); a form DC scrolls inside the tab.
        </div>
      </div>

      {/* ── canvas ── */}
      <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 16 }}>
        {responsive && <div style={{ ...small, marginBottom: 8 }}>Styles JSON has desktop / tablet / mobile sections — this designer edits the <b>desktop</b> section only.</div>}
        {(
          <>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
              <span style={{ fontSize: 12 }}>Columns <button onClick={() => removeTrack('col')}>−</button> {nCols} <button onClick={() => addTrack('col')}>+</button></span>
              <span style={{ fontSize: 12 }}>Rows <button onClick={() => removeTrack('row')}>−</button> {nRows} <button onClick={() => addTrack('row')}>+</button></span>
              <span style={small}>Drag an area from the left onto the page. Drag a block to move it, its ◢ corner to resize — or type exact values below.</span>
              <button onClick={clearLayout} style={{ marginLeft: 'auto', fontSize: 11, border: '1px solid #fecaca', color: '#b91c1c', background: '#fff', borderRadius: 4, padding: '2px 10px', cursor: 'pointer' }}>Clear layout</button>
            </div>
            {parsed.bad.length > 0 && <div style={{ color: '#b45309', fontSize: 12, marginBottom: 8 }}>⚠ Not a rectangle in the current JSON: {parsed.bad.join(', ')} — redraw it.</div>}
            {msg && <div style={{ color: '#b91c1c', fontSize: 12, marginBottom: 8 }}>{msg}</div>}

            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${nCols}, 1fr)`, gap: 4, marginBottom: 4 }}>
              {cols.map((c, i) => <SizePick key={i} value={c} title={`Column ${i + 1} width`} onChange={v => setSize('col', i, v)} />)}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <div style={{ display: 'grid', gridTemplateRows: `repeat(${nRows}, 1fr)`, gap: 4, width: 124 }}>
                {rowz.map((r, i) => <SizePick key={i} value={r} title={`Row ${i + 1} height`} onChange={v => setSize('row', i, v)} />)}
              </div>
              <div ref={canvas} style={{
                position: 'relative', flex: 1, display: 'grid', gap: 4, minHeight: nRows * 70,
                gridTemplateColumns: `repeat(${nCols}, 1fr)`, gridTemplateRows: `repeat(${nRows}, 1fr)`,
                touchAction: 'none',
              }}
                onDragOver={e => { if (dragItem) e.preventDefault() }}
                onDrop={dropOnCanvas}>
                {Array.from({ length: nRows * nCols }, (_, k) => {
                  const r = Math.floor(k / nCols), c = k % nCols
                  return (
                    <div key={k}
                      onPointerDown={e => { if (active) drag(e, active, 'paint', null); else setMsg('Select an area on the left first.') }}
                      style={{ gridRow: r + 1, gridColumn: c + 1, background: '#fff', border: '1px dashed #cbd5e1', borderRadius: 4, cursor: active ? 'crosshair' : 'default' }} />
                  )
                })}
                {Object.entries(shown).map(([name, rc]) => (
                  <div key={name}
                    onPointerDown={e => { setActive(name); drag(e, name, 'move', rc) }}
                    style={{
                      gridRow: `${rc.r1 + 1} / ${rc.r2 + 2}`, gridColumn: `${rc.c1 + 1} / ${rc.c2 + 2}`,
                      background: colorOf(name), border: `2px solid ${active === name ? PRIMARY : '#64748b'}`, borderRadius: 6,
                      position: 'relative', cursor: 'move', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      opacity: preview?.name === name ? 0.75 : 1, userSelect: 'none',
                    }}>
                    <div style={{ textAlign: 'center', pointerEvents: 'none' }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{name}</div>
                      <div style={{ fontSize: 10, color: '#475569' }}>{items.find(i => i.id === name)?.kind ?? '?'}</div>
                    </div>
                    <button onPointerDown={e => e.stopPropagation()} onClick={() => removeRect(name)} title="Remove from layout"
                      style={{ position: 'absolute', top: 2, right: 4, border: 'none', background: 'none', cursor: 'pointer', color: '#dc2626', fontSize: 13 }}>✕</button>
                    <div onPointerDown={e => drag(e, name, 'resize', rc)} title="resize"
                      style={{ position: 'absolute', right: 0, bottom: 0, width: 16, height: 16, cursor: 'nwse-resize', color: PRIMARY, fontSize: 13, lineHeight: '16px', textAlign: 'center' }}>◢</div>
                  </div>
                ))}
              </div>
            </div>

            {active && rects[active] && (
              <div style={{ marginTop: 12, display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', padding: '8px 12px', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8 }}>
                <b style={{ fontSize: 12 }}>{active}</b>
                {([['col', 'Column', rects[active].c1 + 1], ['colSpan', 'Width (cols)', rects[active].c2 - rects[active].c1 + 1], ['row', 'Row', rects[active].r1 + 1], ['rowSpan', 'Height (rows)', rects[active].r2 - rects[active].r1 + 1]] as const).map(([k, label, val]) => (
                  <label key={k} style={{ fontSize: 11, color: '#374151', display: 'flex', alignItems: 'center', gap: 5 }}>
                    {label}
                    <input type="number" min={1} value={val} onChange={e => setPos(active, k, parseInt(e.target.value) || 1)} style={{ width: 56, padding: '2px 6px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12 }} />
                  </label>
                ))}
              </div>
            )}
            {unplaced.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12, color: '#b45309' }}>
                ⚠ Not placed yet: {unplaced.map(u => u.id).join(', ')} — css-app would put these in automatic extra cells.
              </div>
            )}
            <details style={{ marginTop: 14 }}>
              <summary style={{ fontSize: 12, cursor: 'pointer', color: '#374151' }}>Generated JSON (saved into Form → Styles)</summary>
              <pre style={{ fontSize: 11, background: '#0f172a', color: '#e2e8f0', padding: 12, borderRadius: 6, overflow: 'auto' }}>
                {JSON.stringify({ gridTemplateColumns: branch.gridTemplateColumns, gridTemplateRows: branch.gridTemplateRows, gridTemplateAreas: branch.gridTemplateAreas, dcProps: branch.dcProps }, null, 2)}
              </pre>
            </details>
          </>
        )}
      </div>
    </div>
  )
}