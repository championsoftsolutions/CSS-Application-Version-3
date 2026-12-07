import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import type {
  IPrintDesign, IPrintElement, IPrintBand, IPrintColumn, IPrintTable, ElementType,
  ValueFormat, Align, VAlign, PageSize, Orientation,
} from './printTypes'
import { newDesign, pageDims, uidP, normalizeDesign, sqlParamNames, tableRows, CUSTOM_MIN, CUSTOM_MAX, labelGrid, isVerticalLine, fitGrid, imageRadius } from './printTypes'
import type { IGridElement, IGridCell, IPrintQuery, IWatermark, IPageStamp, ICrossTab, ILabelStyle, IPrintStyle } from './printTypes'
import { qrSvg, barcodeSvg } from './printCodes'
import PrintHelp from './PrintHelp'
import { useAuthStore } from '../../../store/auth'
import { runPrintSql } from '../../../api'
import { renderPrintHtml, openPrintWindow, evalExpr, type PrintData } from './printRender'

/**
 * Visual Print Designer (css-dev → Form Designer → "Print" tab)
 *
 * Page = Header band → Detail tables (one or more grid DCs, one after another) → Footer band.
 * Header / footer elements are placed freely (drag, resize, snap 1 mm).
 * Stored in the form schema as `printDesigns` and saved with the form.
 */

type BandKey = 'header' | 'footer' | 'label'
/** Selected cell of a layout table (r = -1 → its header row) */
type GridCellSel = { id: string; r: number; c: number } | null
type Sel =
  | { kind: 'el'; band: BandKey; id: string }
  | { kind: 'table'; idx: number }
  | { kind: 'query'; idx: number }
  | { kind: 'page' }

interface Props {
  form: any
  onFormChange: (f: any) => void
  docs: any[]
}

const PX_PER_MM = 96 / 25.4
const FORMATS: { v: ValueFormat; l: string }[] = [
  { v: 'text', l: 'Text' }, { v: 'number0', l: '1,234' }, { v: 'number2', l: '0.00' },
  { v: 'number3', l: '0.000' }, { v: 'amount', l: 'Amount 1,23,456.00' }, { v: 'date', l: 'Date dd-mm-yyyy' },
  { v: 'words', l: 'Amount in words' }, { v: 'image', l: 'Image (value is a picture path)' },
]
const FONTS = ['Arial, Helvetica, sans-serif', "'Times New Roman', serif", "'Courier New', monospace", 'Calibri, sans-serif', 'Verdana, sans-serif', 'Tahoma, sans-serif']

const snap = (v: number) => Math.round(v * 2) / 2          // 0.5 mm grid
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const isNumField = (f: any) => ['numeric', 'number', 'integer', 'decimal', 'float'].includes(String(f?.fieldType || '').toLowerCase())
const isDateField = (f: any) => ['date', 'datetime'].includes(String(f?.fieldType || '').toLowerCase())

/** Fresh ids for a copied / imported design (design, elements, tables, SQL). */
function reId(d: IPrintDesign) {
  d.id = uidP()
  for (const b of [d.header, d.footer, d.label].filter(Boolean) as IPrintBand[]) b.elements.forEach(e => { e.id = uidP() })
  ;(d.tables ?? []).forEach(t => { t.id = uidP() })
  ;(d.queries ?? []).forEach(q => { q.id = uidP() })
}

/** Move/shrink header & footer elements and tables so they fit the current content width. */
function fitToPage(d: IPrintDesign): IPrintDesign {
  const cw = pageDims(d).contentW
  const fitBand = (b: IPrintBand): IPrintBand => ({
    ...b,
    elements: b.elements.map(e => {
      const w = Math.min(e.w, cw)
      const x = Math.max(0, Math.min(e.x, +(cw - w).toFixed(1)))
      return w === e.w && x === e.x ? e : { ...e, w: +w.toFixed(1), x }
    }),
  })
  return {
    ...d,
    header: fitBand(d.header),
    footer: fitBand(d.footer),
    tables: fitTables(d.tables ?? [], cw),
  }
}
/** Single tables wider than the page → full width; side-by-side rows wider than the page → scaled down. */
function fitTables(tables: IPrintTable[], cw: number): IPrintTable[] {
  const out = tables.map(t => ({ ...t }))
  for (const row of tableRows(out)) {
    if (row.length === 1) {
      const t = out[row[0].i]
      if (t.width && t.width > cw) t.width = undefined
      // page got narrower: an X offset never pushes the table off the page
      if (t.x) { const w = t.width || cw; t.x = Math.max(0, Math.min(t.x, +(cw - w).toFixed(1))) || undefined }
      continue
    }
    const gaps = row.slice(1).reduce((s, x) => s + (x.t.gapLeft ?? 4), 0)
    const widths = row.map(x => Math.min(cw, x.t.width || cw))
    const total = widths.reduce((s, w) => s + w, 0) + gaps
    if (total <= cw + 0.01) continue
    const k = Math.max(0.05, (cw - gaps) / (total - gaps))
    row.forEach((x, n) => { out[x.i].width = +Math.max(20, widths[n] * k).toFixed(1) })
  }
  return out
}

export default function PrintDesignerPanel({ form, onFormChange, docs }: Props) {
  const [showHelp, setShowHelp] = useState(false)
  // ── Local working copy (committed to the form on every discrete change) ────
  const [designs, setDesigns] = useState<IPrintDesign[]>(() =>
    Array.isArray(form?.printDesigns) ? JSON.parse(JSON.stringify(form.printDesigns)).map(normalizeDesign) : [])
  const [activeId, setActiveId] = useState<string | null>(() => (Array.isArray(form?.printDesigns) && form.printDesigns[0]?.id) || null)
  const [sel, setSel]   = useState<Sel>({ kind: 'page' })
  // Multi-selection (same band as sel): Ctrl/Shift+click or drag a box on empty band area
  const [multi, setMulti] = useState<string[]>([])
  const [marquee, setMarquee] = useState<{ band: BandKey; x: number; y: number; w: number; h: number } | null>(null)
  useEffect(() => { if (sel.kind !== 'el' || !multi.includes(sel.id)) setMulti(m => (m.length ? [] : m)) }, [sel])  // eslint-disable-line react-hooks/exhaustive-deps
  const [zoom, setZoom] = useState(1)
  const [activeBand, setActiveBand] = useState<BandKey>('header')

  const formRef = useRef(form); formRef.current = form
  const designsRef = useRef(designs); designsRef.current = designs
  // ── Undo / Redo ── every committed change is one step: a drag commits once (on mouse-up), and
  // commits less than 400 ms apart (typing, a width drag) merge into one step. Up to 100 steps.
  const histRef = useRef<{ past: IPrintDesign[][]; future: IPrintDesign[][]; last: IPrintDesign[]; at: number }>(
    { past: [], future: [], last: designs, at: 0 })
  const [, setHistTick] = useState(0)          // re-render so the Undo / Redo buttons enable / disable
  const commit = useCallback((next: IPrintDesign[]) => {
    const h = histRef.current
    if (h.last !== next) {
      const now = Date.now()
      if (!h.past.length || now - h.at > 400) { h.past.push(h.last); if (h.past.length > 100) h.past.shift() }
      h.future = []; h.last = next; h.at = now
      setHistTick(t => t + 1)
    }
    onFormChange({ ...formRef.current, printDesigns: next })
  }, [onFormChange])
  const applyHistory = (list: IPrintDesign[]) => {
    designsRef.current = list
    setDesigns(list)
    onFormChange({ ...formRef.current, printDesigns: list })
    if (!list.some(d => d.id === activeId)) setActiveId(list[0]?.id ?? null)   // an undone "add design"
    setMulti([]); setGridCell(null); setEditCell(null)
    setHistTick(t => t + 1)
  }
  const undo = () => {
    const h = histRef.current; if (!h.past.length) return
    const prev = h.past.pop()!; h.future.push(h.last); h.last = prev; h.at = 0
    applyHistory(prev)
  }
  const redo = () => {
    const h = histRef.current; if (!h.future.length) return
    const nx = h.future.pop()!; h.past.push(h.last); h.last = nx; h.at = 0
    applyHistory(nx)
  }

  const design = designs.find(d => d.id === activeId) ?? null
  const dims = design ? pageDims(design) : null
  const scale = PX_PER_MM * zoom
  const mm2px = (mm: number) => mm * scale

  /** Update the active design. `live` = during drag: don't commit yet. */
  // Computed from a ref (not inside a setState updater) so the parent form update
  // never happens during render, and back-to-back updates in one handler chain.
  const updateDesign = useCallback((fn: (d: IPrintDesign) => IPrintDesign, live = false) => {
    const next = designsRef.current.map(d => {
      if (d.id !== activeId) return d
      const nd = fn(d)
      // Page got narrower (size / orientation / custom W×H / margins)? keep everything on the page
      const shrunk = pageDims(nd).contentW < pageDims(d).contentW - 0.01
      return { ...(shrunk ? fitToPage(nd) : nd), updatedAt: new Date().toISOString() }
    })
    designsRef.current = next
    setDesigns(next)
    if (!live) commit(next)
  }, [activeId, commit])

  const updateBand = (band: BandKey, fn: (b: IPrintBand) => IPrintBand, live = false) =>
    updateDesign(d => ({ ...d, [band]: fn(d[band]) }), live)
  const updateEl = (band: BandKey, id: string, patch: Partial<IPrintElement> | ((e: IPrintElement) => Partial<IPrintElement>), live = false) =>
    updateBand(band, b => ({ ...b, elements: b.elements.map(e => e.id === id ? ({ ...e, ...(typeof patch === 'function' ? patch(e) : patch) } as IPrintElement) : e) }), live)

  // ── Field sources ─────────────────────────────────────────────────────────
  const headerDocs = useMemo(() => (docs || []).filter(d => !d.asGrid && !d.asPopGrid), [docs])
  const gridDocs   = useMemo(() => (docs || []).filter(d => d.asGrid && !d.asPopGrid), [docs])
  // Any grid, including pop-up grids (sizes, colours…), can be printed as a table
  const tableDocs  = useMemo(() => (docs || []).filter(d => d.asGrid || d.asPopGrid), [docs])
  const allHeaderFields = useMemo(() => headerDocs.flatMap(d => (d.fields || []).filter((f: any) => f.name && f.name !== 'recid')), [headerDocs])
  const fieldCaption = (name: string) => allHeaderFields.find((f: any) => f.name === name)?.caption || name
  const [fieldFilter, setFieldFilter] = useState('')

  // ── Design list ───────────────────────────────────────────────────────────
  const addDesign = () => {
    const n = designs.length + 1
    let name = `print${n}`; let i = n
    while (designs.some(d => d.name === name)) name = `print${++i}`
    const d = newDesign(name)
    d.caption = form?.caption ? `${form.caption}` : 'Print'
    // Sensible start: title on top, first grid DC as table
    d.header.elements.push({
      id: uidP(), type: 'text', x: 0, y: 2, w: +(pageDims(d).contentW).toFixed(1), h: 10,
      text: form?.caption || 'Title', style: { fontSize: 16, bold: true, align: 'center', vAlign: 'middle' },
    })
    if (gridDocs[0]) d.tables = [defaultTable(gridDocs[0], pageDims(d).contentW)]
    const next = [...designs, d]
    setDesigns(next); commit(next); setActiveId(d.id); setSel({ kind: 'page' })
  }
  /** BUNDLE: an entry that prints several designs of this form one after another as ONE document. */
  const addBundle = () => {
    const n = designs.filter(d => Array.isArray(d.bundle)).length + 1
    let name = `bundle${n}`; let i = n
    while (designs.some(d => d.name === name)) name = `bundle${++i}`
    const d = newDesign(name)
    d.caption = form?.caption ? `${form.caption} - Bundle` : 'Bundle'
    d.bundle = designs.filter(x => !Array.isArray(x.bundle)).map(x => x.id)   // start with all designs; remove / reorder
    const next = [...designs, d]
    setDesigns(next); commit(next); setActiveId(d.id); setSel({ kind: 'page' })
  }
  const duplicateDesign = () => {
    if (!design) return
    const copy: IPrintDesign = JSON.parse(JSON.stringify(design))
    copy.id = uidP(); copy.name = `${design.name}_copy`; copy.caption = `${design.caption} (copy)`
    reId(copy)
    const next = [...designs, copy]
    setDesigns(next); commit(next); setActiveId(copy.id)
  }
  // ── Export / Import (JSON file) ───────────────────────────────────────────
  const exportDesigns = (which: 'one' | 'all') => {
    const list = which === 'all' ? designs : design ? [design] : []
    if (!list.length) return
    const payload = {
      type: 'css-print-designs', version: 1,
      form: form?.name ?? '', formCaption: form?.caption ?? '',
      exportedAt: new Date().toISOString(),
      designs: list,
    }
    const fname = which === 'all' ? `${form?.name || 'form'}_print_designs.json` : `${form?.name || 'form'}_${list[0].name}.print.json`
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = fname
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    toast.success(`Exported ${list.length} design${list.length > 1 ? 's' : ''} → ${fname}`)
  }

  const importDesigns = () => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = '.json,application/json'
    inp.onchange = () => {
      const f = inp.files?.[0]; if (!f) return
      if (f.size > 20 * 1024 * 1024) { toast.error('File too large (max 20 MB)'); return }
      const r = new FileReader()
      r.onload = () => {
        let raw: any
        try { raw = JSON.parse(String(r.result)) } catch { toast.error('Not a JSON file'); return }
        // accepted: export file { designs: [...] }, a form JSON { printDesigns: [...] }, an array, or one design
        const list: any[] = Array.isArray(raw) ? raw
          : Array.isArray(raw?.designs) ? raw.designs
          : Array.isArray(raw?.printDesigns) ? raw.printDesigns
          : raw && typeof raw === 'object' ? [raw] : []
        const valid = list.filter(d => d && typeof d === 'object' && d.page && d.header && d.footer)
        if (!valid.length) { toast.error('No print designs found in this file'); return }

        const names = new Set(designs.map(d => d.name))
        const warnings: string[] = []
        const docNames = new Set((docs || []).map((d: any) => d.name))
        const headerNames = new Set(allHeaderFields.map((f: any) => f.name))
        const idMap = new Map<string, string>()   // old design id → new one (bundles list design ids)
        const imported: IPrintDesign[] = valid.map(src => {
          const d: IPrintDesign = normalizeDesign(JSON.parse(JSON.stringify(src)))
          const oldId = d.id
          reId(d)
          if (oldId) idMap.set(oldId, d.id)
          let name = String(d.name || 'print').replace(/[^A-Za-z0-9_]/g, '_') || 'print'
          if (names.has(name)) { let i = 2; while (names.has(`${name}_${i}`)) i++; name = `${name}_${i}` }
          names.add(name); d.name = name
          // references that don't exist in THIS form (designs copied from another form)
          const miss = new Set<string>()
          for (const t of d.tables) { const dc = String(t.dc ?? ''); if (!dc.startsWith('sql:') && !docNames.has(dc)) miss.add(`table ${dc || '(no DC)'}`) }
          const src2 = d.labelSheet?.source ?? ''
          if (d.mode === 'labels' && src2 && !src2.startsWith('sql:') && !docNames.has(src2)) miss.add(`label source ${src2}`)
          for (const el of [...d.header.elements, ...d.footer.elements] as any[])
            if (el.type === 'field' && !headerNames.has(String(el.field).split('.')[0])) miss.add(`field ${el.field}`)
          if (miss.size) warnings.push(`${d.caption || d.name}: ${[...miss].slice(0, 6).join(', ')}${miss.size > 6 ? ` +${miss.size - 6} more` : ''}`)
          return d
        })
        // a bundle imported with its designs points at their NEW ids (else: "Design no longer exists")
        for (const d of imported) if (Array.isArray(d.bundle)) d.bundle = d.bundle.map(id => idMap.get(id) ?? id)
        const next = [...designs, ...imported]
        setDesigns(next); commit(next); setActiveId(imported[0].id); setSel({ kind: 'page' })
        toast.success(`Imported ${imported.length} design${imported.length > 1 ? 's' : ''}${raw?.form && raw.form !== form?.name ? ` (from form "${raw.form}")` : ''} — press Save to keep`, { duration: 5000 })
        if (warnings.length) window.alert(`Imported, but these don't exist in this form — fix them in the designer:\n\n${warnings.join('\n')}`)
      }
      r.readAsText(f)
    }
    inp.click()
  }

  const deleteDesign = () => {
    if (!design || !window.confirm(`Delete print design "${design.caption || design.name}"?`)) return
    const next = designs.filter(d => d.id !== design.id)
    setDesigns(next); commit(next); setActiveId(next[0]?.id ?? null); setSel({ kind: 'page' })
  }

  // ── Elements ──────────────────────────────────────────────────────────────
  const addElement = (type: ElementType, band: BandKey = activeBand, at?: { x: number; y: number }, extra?: Partial<IPrintElement>) => {
    if (!design || !dims) return
    // Click-add (no drop point): stack under the lowest element of the band
    const bandNow = designsRef.current.find(d => d.id === activeId)?.[band]
    const nextY = bandNow && bandNow.elements.length ? snap(Math.max(...bandNow.elements.map(e => e.y + e.h)) + 1) : 2
    const base = { id: uidP(), x: at?.x ?? 0, y: at?.y ?? nextY, style: {} as any }
    let el: IPrintElement
    switch (type) {
      case 'text':  el = { ...base, type, w: 60, h: 7, text: 'Text', ...(extra as any) }; break
      case 'field': el = { ...base, type, w: 90, h: 6, field: '', label: '', showLabel: true, labelWidth: 30, format: 'text', ...(extra as any) }; break
      case 'image': el = { ...base, type, w: 30, h: 20, src: '', ...(extra as any) }; break
      case 'qrcode':  el = { ...base, type, w: 25, h: 25, value: '{{docid}}', level: 'M', ...(extra as any) }; break
      case 'barcode': el = { ...base, type, w: 60, h: 15, value: '{{docid}}', showText: true, style: { fontSize: 8 }, ...(extra as any) }; break
      case 'line':  el = { ...base, type, w: 60, h: 1, style: { borderWidth: 1 }, ...(extra as any) }; break
      case 'box':   el = { ...base, type, w: 60, h: 20, style: { borderWidth: 1 }, ...(extra as any) }; break
      case 'grid':  el = fitGrid({ ...base, type, w: 120, h: 24, cols: 4, rows: 3, colWidths: [30, 30, 30, 30], showHeader: true, headers: [], cells: [], borders: 'all', ...(extra as any) }); break
    }
    el.w = Math.min(el.w, bandW(band)); el.x = clamp(el.x, 0, bandW(band) - el.w)
    updateBand(band, bb => ({
      ...bb,
      height: el.y + el.h > bb.height ? Math.ceil(el.y + el.h + 2) : bb.height,   // grow band to fit
      elements: [...bb.elements, el],
    }))
    setSel({ kind: 'el', band, id: el.id }); setActiveBand(band)
  }
  /** Usable width of a band: page content width, or the label width in labels mode */
  const bandW = (band: BandKey) => band === 'label' ? (design?.labelSheet?.width ?? 60) : (dims?.contentW ?? 190)
  // Fields a label can show: rows of its data source first, then the form header
  const labelSrc = design?.labelSheet?.source ?? ''
  // (computed every render: for a SQL source the columns appear once its SQL is tested)
  const getLabelRowFields = (): any[] => !labelSrc ? []
    : labelSrc.startsWith('sql:')
      ? (sqlResultsRef.current[labelSrc.slice(4)]?.cols ?? []).map((c: string) => ({ name: c, caption: c }))
      : (tableDocs.find(d => d.name === labelSrc)?.fields ?? []).filter((f: any) => f.name && f.name !== 'recid')
  const findField = (name: string) => getLabelRowFields().find((x: any) => x.name === name) ?? allHeaderFields.find((x: any) => x.name === name)

  const addFieldEl = (f: any, band: BandKey = activeBand, at?: { x: number; y: number }) =>
    addElement('field', band, at, {
      field: f.name, label: f.caption || f.name,
      format: isDateField(f) ? 'date' : isNumField(f) ? 'number2' : 'text',
    } as any)

  // ── Layout table cells: select, edit in place, drop a field into a cell ──
  const [gridCell, setGridCell] = useState<GridCellSel>(null)
  const [editCell, setEditCell] = useState<GridCellSel>(null)
  const fieldToken = (name: string) => {
    const f = findField(name)
    const fmt = f ? (isDateField(f) ? 'date' : isNumField(f) ? 'number2' : '') : ''
    return `{{${name}${fmt ? `|${fmt}` : ''}}}`
  }
  type GridTarget = { band: BandKey; id: string } | { ti: number }
  const updateGridAt = (tg: GridTarget, fn: (g: IGridElement) => Partial<IGridElement>) => 'ti' in tg
    ? updateDesign(d => ({ ...d, tables: (d.tables ?? []).map((x, i) => i === tg.ti && x.layout ? { ...x, layout: { ...x.layout, ...fn(fitGrid(x.layout)) } } : x) }))
    : updateEl(tg.band, tg.id, e => fn(fitGrid(e as IGridElement)) as any)
  const setGridText = (tg: GridTarget, r: number, c: number, fn: (old: string) => string) =>
    updateGridAt(tg, g => {
      if (r < 0) { const headers = g.headers.slice(); headers[c] = fn(headers[c] ?? ''); return { headers } }
      const cells = g.cells.map(row => row.slice()); cells[r][c] = { ...cells[r][c], text: fn(cells[r][c].text ?? '') }
      return { cells }
    })
  const dropIntoCell = (tg: GridTarget, r: number, c: number, name: string) => {
    const tok = fieldToken(name)
    // a default "Column n" caption is replaced; anything else gets the field added after it
    setGridText(tg, r, c, old => !old.trim() || (r < 0 && /^Column \d+$/.test(old)) ? tok : `${old} ${tok}`)
    // a number field dropped into an empty, unaligned cell → right aligned
    const f = findField(name)
    if (r >= 0 && f && isNumField(f)) updateGridAt(tg, g => {
      const cl = g.cells[r][c]
      if (cl.align || cl.text.trim() !== tok) return {}
      const cells = g.cells.map(row => row.slice()); cells[r][c] = { ...cl, align: 'right' }; return { cells }
    })
    setGridCell({ id: 'ti' in tg ? `tbl:${design?.tables?.[tg.ti]?.id ?? tg.ti}` : tg.id, r, c })
  }

  const selEl: IPrintElement | null = design && sel.kind === 'el'
    ? design[sel.band].elements.find(e => e.id === sel.id) ?? null : null

  /** ids of all selected elements (primary + multi), in the selected band */
  const selIds: string[] = sel.kind === 'el' && design
    ? design[sel.band].elements.filter(e => e.id === sel.id || multi.includes(e.id)).map(e => e.id) : []
  const groupEls: IPrintElement[] = sel.kind === 'el' && design ? design[sel.band].elements.filter(e => selIds.includes(e.id)) : []

  const deleteSel = () => {
    if (sel.kind !== 'el') return
    const ids = new Set(selIds)
    updateBand(sel.band, b => ({ ...b, elements: b.elements.filter(e => !ids.has(e.id)) }))
    setMulti([]); setSel({ kind: 'page' })
  }
  const duplicateSel = () => {
    if (sel.kind !== 'el' || !selEl) return
    const copies = groupEls.map(g => ({ ...JSON.parse(JSON.stringify(g)), id: uidP(), x: g.x + 3, y: g.y + 3 }))
    updateBand(sel.band, b => ({ ...b, elements: [...b.elements, ...copies] }))
    const primary = copies[groupEls.findIndex(g => g.id === selEl.id)] ?? copies[0]
    setMulti(copies.length > 1 ? copies.map(c => c.id) : [])
    setSel({ kind: 'el', band: sel.band, id: primary.id })
  }
  /** Patch several elements of a band at once (fn gets each element) */
  const updateEls = (band: BandKey, ids: string[], fn: (e: IPrintElement) => Partial<IPrintElement>, live = false) => {
    const set = new Set(ids)
    updateBand(band, b => ({ ...b, elements: b.elements.map(e => set.has(e.id) ? ({ ...e, ...fn(e) } as IPrintElement) : e) }), live)
  }
  // Align / distribute / same size for the multi-selection
  const alignGroup = (how: 'left' | 'hcenter' | 'right' | 'top' | 'vmiddle' | 'bottom' | 'distH' | 'distV' | 'sameW' | 'sameH' | 'sameSize') => {
    if (sel.kind !== 'el' || groupEls.length < 2 || !selEl) return
    const g = groupEls
    const L = Math.min(...g.map(e => e.x)), R = Math.max(...g.map(e => e.x + e.w))
    const T = Math.min(...g.map(e => e.y)), B = Math.max(...g.map(e => e.y + e.h))
    const r1 = (n: number) => Math.round(n * 10) / 10
    const pos: Record<string, Partial<IPrintElement>> = {}
    if (how === 'left') g.forEach(e => { pos[e.id] = { x: L } })
    if (how === 'right') g.forEach(e => { pos[e.id] = { x: r1(R - e.w) } })
    if (how === 'hcenter') g.forEach(e => { pos[e.id] = { x: r1((L + R) / 2 - e.w / 2) } })
    if (how === 'top') g.forEach(e => { pos[e.id] = { y: T } })
    if (how === 'bottom') g.forEach(e => { pos[e.id] = { y: r1(B - e.h) } })
    if (how === 'vmiddle') g.forEach(e => { pos[e.id] = { y: r1((T + B) / 2 - e.h / 2) } })
    if (how === 'distH' || how === 'distV') {
      const hz = how === 'distH'
      const sorted = [...g].sort((a, b) => hz ? a.x - b.x : a.y - b.y)
      const total = sorted.reduce((s2, e) => s2 + (hz ? e.w : e.h), 0)
      const gap = ((hz ? R - L : B - T) - total) / (sorted.length - 1)
      if (gap < 0) {
        toast.error(`Not enough room to space them out — they need ${Math.ceil(total)} mm but span ${Math.floor(hz ? R - L : B - T)} mm. Move the first/last apart (or make the band ${hz ? 'wider' : 'taller'}) and try again.`, { duration: 5000 })
        return
      }
      let cur = hz ? L : T
      sorted.forEach(e => { pos[e.id] = hz ? { x: r1(cur) } : { y: r1(cur) }; cur += (hz ? e.w : e.h) + gap })
    }
    if (how === 'sameW' || how === 'sameSize') g.forEach(e => { pos[e.id] = { ...(pos[e.id] || {}), w: selEl.w } })
    if (how === 'sameH' || how === 'sameSize') g.forEach(e => { pos[e.id] = { ...(pos[e.id] || {}), h: selEl.h } })
    updateEls(sel.band, g.map(e => e.id), e => pos[e.id] || {})
  }

  // Keyboard: Delete, arrows (1 mm, Shift = 5 mm), Ctrl+D duplicate
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return   // a box keeps its own undo
      // Ctrl+Z = Undo · Ctrl+Y / Ctrl+Shift+Z = Redo
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase()
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return }
        if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && design && design[activeBand]?.elements.length) {
        e.preventDefault()
        const all = design[activeBand].elements.map(x => x.id)
        setSel({ kind: 'el', band: activeBand, id: all[0] }); setMulti(all); return
      }
      if (e.key === 'Escape' && multi.length) { setMulti([]); return }
      if (sel.kind !== 'el' || !selEl || !design || !dims) return
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSel(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSel(); return }
      const step = e.shiftKey ? 5 : 1
      const band = design[sel.band]
      const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
      if (mv[e.key]) {
        e.preventDefault()
        let [dx, dy] = mv[e.key]
        // the whole selection moves together and stays inside the band
        const g = groupEls
        dx = clamp(dx, -Math.min(...g.map(x => x.x)), bandW(sel.band) - Math.max(...g.map(x => x.x + x.w)))
        dy = clamp(dy, -Math.min(...g.map(x => x.y)), band.height - Math.max(...g.map(x => x.y + x.h)))
        updateEls(sel.band, selIds, el => ({ x: +(el.x + dx).toFixed(1), y: +(el.y + dy).toFixed(1) }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ── Mouse drag: move / resize element, resize band ────────────────────────
  type Drag =
    | { kind: 'move' | 'resize'; band: BandKey; id: string; sx: number; sy: number; o: { x: number; y: number; w: number; h: number };
        group?: { id: string; x: number; y: number; w: number; h: number }[] }
    | { kind: 'band'; band: BandKey; sy: number; o: number }
    | { kind: 'marquee'; band: BandKey; sx: number; sy: number; ox: number; oy: number; add: boolean }
    | { kind: 'ftable'; ti: number; sx: number; sy: number; ox: number; oy: number; w: number }
  const dragRef = useRef<Drag | null>(null)
  const marqueeRef = useRef(marquee); marqueeRef.current = marquee

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const dg = dragRef.current
      if (!dg || !design || !dims) return
      if (dg.kind === 'band') {
        const minH = Math.max(0, ...design[dg.band].elements.map(el => el.y + el.h))
        const h = snap(clamp(dg.o + (e.clientY - dg.sy) / scale, minH, dims.contentH))
        updateBand(dg.band, b => ({ ...b, height: h }), true)
        return
      }
      if (dg.kind === 'ftable') {
        const nx = snap(clamp(dg.ox + (e.clientX - dg.sx) / scale, 0, bandW('footer') - dg.w))
        const ny = snap(clamp(dg.oy + (e.clientY - dg.sy) / scale, 0, Math.max(0, design.footer.height - 2)))
        updateTableAt(dg.ti, t => ({ ...t, footerX: nx, footerY: ny }), true)
        return
      }
      if (dg.kind === 'marquee') {
        const x2 = dg.ox + (e.clientX - dg.sx) / scale, y2 = dg.oy + (e.clientY - dg.sy) / scale
        setMarquee({ band: dg.band, x: Math.min(dg.ox, x2), y: Math.min(dg.oy, y2), w: Math.abs(x2 - dg.ox), h: Math.abs(y2 - dg.oy) })
        return
      }
      const dx = (e.clientX - dg.sx) / scale, dy = (e.clientY - dg.sy) / scale
      const band = design[dg.band]
      if (dg.kind === 'move' && dg.group && dg.group.length > 1) {
        // move the whole selection, clamped so none of it leaves the band
        const g = dg.group
        const ddx = clamp(dx, -Math.min(...g.map(o => o.x)), bandW(dg.band) - Math.max(...g.map(o => o.x + o.w)))
        const ddy = clamp(dy, -Math.min(...g.map(o => o.y)), band.height - Math.max(...g.map(o => o.y + o.h)))
        const byId = new Map(g.map(o => [o.id, o]))
        updateEls(dg.band, g.map(o => o.id), el => { const o = byId.get(el.id)!; return { x: snap(o.x + ddx), y: snap(o.y + ddy) } }, true)
      } else if (dg.kind === 'move') {
        updateEl(dg.band, dg.id, {
          x: snap(clamp(dg.o.x + dx, 0, bandW(dg.band) - dg.o.w)),
          y: snap(clamp(dg.o.y + dy, 0, Math.max(0, band.height - dg.o.h))),
        }, true)
      } else {
        updateEl(dg.band, dg.id, el => ({
          w: snap(clamp(dg.o.w + dx, el.type === 'line' ? 0.5 : 3, bandW(dg.band) - dg.o.x)),
          h: snap(clamp(dg.o.h + dy, el.type === 'line' ? 0.5 : 3, Math.max(3, band.height - dg.o.y))),
        }), true)
      }
    }
    const onUp = () => {
      const dg = dragRef.current
      if (!dg) return
      if (dg.kind === 'marquee') {
        dragRef.current = null
        const mq = marqueeRef.current; setMarquee(null)
        if (!mq || !design || (mq.w < 1 && mq.h < 1)) return
        const hit = design[dg.band].elements.filter(el =>
          el.x < mq.x + mq.w && el.x + el.w > mq.x && el.y < mq.y + mq.h && el.y + Math.max(el.h, 1) > mq.y).map(el => el.id)
        const ids = dg.add && sel.kind === 'el' && sel.band === dg.band ? [...new Set([...selIds, ...hit])] : hit
        if (!ids.length) return
        setSel({ kind: 'el', band: dg.band, id: ids[0] }); setMulti(ids.length > 1 ? ids : []); setActiveBand(dg.band)
        return
      }
      dragRef.current = null
      commit(designsRef.current)                  // one commit per drag
      document.body.style.cursor = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
  })

  // ── Table helpers ─────────────────────────────────────────────────────────
  function defaultTable(doc: any, contentW: number): IPrintTable {
    const fields = (doc.fields || []).filter((f: any) => f.name && !f.hidden && f.name !== 'recid' && !/^subno|^subkey/i.test(f.name)).slice(0, 6)
    const w = fields.length ? +((contentW - 10) / fields.length).toFixed(1) : 30
    return {
      id: uidP(), dc: doc.name, title: '', titleBold: true, gapBefore: 4,
      columns: fields.map((f: any) => ({
        field: f.name, caption: f.caption || f.name, width: w,
        align: isNumField(f) ? 'right' : 'left',
        format: isDateField(f) ? 'date' : isNumField(f) ? 'number2' : 'text',
        total: false,
      })),
      showSerial: true, serialCaption: 'S.No', showTotals: true, totalLabel: 'Total',
      borders: 'all', fontSize: 9, headerBg: '#eeeeee', headerColor: '#000000', headerBold: true,
      rowHeight: 6, skipEmptyRows: true,
    }
  }
  // (sqlResults is declared further down; a ref lets the table code read it)
  const sqlResultsRef = useRef<Record<string, { cols: string[]; rows: any[] }>>({})
  // ── Tables (several per design; tIdx = the one being edited) ──
  const [tIdx, setTIdx] = useState(0)
  const tables: IPrintTable[] = design?.tables ?? []
  // the table the editor shows — every edit uses this same index (the raw tIdx can point past the
  // end after switching to a design with fewer tables: edits were lost, Fit columns said "No columns")
  const tI = Math.min(tIdx, Math.max(0, tables.length - 1))
  const tSel = tables[tI] ?? null
  // Another design opened (dropdown, add, import, delete …): start on its first table, on the band its
  // mode draws (labels → label, report → header) — else Add Text went into a band that is not shown —
  // and with nothing multi-selected or cell-selected from the previous design
  useEffect(() => {
    setTIdx(0); setMulti([]); setGridCell(null); setEditCell(null)
    const d = designsRef.current.find(x => x.id === activeId)
    setActiveBand(d?.mode === 'labels' ? 'label' : 'header')
  }, [activeId])  // eslint-disable-line react-hooks/exhaustive-deps
  const tableDoc = !tSel ? null
    : tSel.dc.startsWith('sql:')
      ? { name: tSel.dc, caption: tSel.dc, fields: (sqlResultsRef.current[tSel.dc.slice(4)]?.cols ?? tSel.columns.map(c => c.field)).map((c: string) => ({ name: c, caption: c })) }
      : tableDocs.find(d => d.name === tSel.dc)
  const updateTable = (fn: (t: IPrintTable) => IPrintTable | null) =>
    updateDesign(d => ({ ...d, tables: (d.tables ?? []).map((x, i) => i === tI ? fn(x) : x).filter(Boolean) as IPrintTable[] }))
  const addTable = (dcName: string) => {
    if (dcName === '__layout') {          // fixed rows × columns: text / header fields, no data rows
      if (!dims) return
      const w = dims.contentW
      const nt: IPrintTable = {
        id: uidP(), dc: '', kind: 'layout', title: '', columns: [], hideWhenEmpty: false,
        layout: fitGrid({ id: uidP(), type: 'grid', x: 0, y: 0, w, h: 0, style: {}, cols: 4, rows: 3, colWidths: [w / 4, w / 4, w / 4, w / 4].map(x => +x.toFixed(1)),
          showHeader: true, headers: [], cells: [], borders: 'all' }),
        showSerial: false, serialCaption: '', showTotals: false, totalLabel: '', borders: 'all', fontSize: design?.fontSize || 9,
        headerBg: '#eeeeee', headerColor: '#000000', headerBold: true, rowHeight: 6, skipEmptyRows: false,
      }
      updateDesign(d => ({ ...d, tables: [...(d.tables ?? []), nt] }))
      const idx = tables.length
      setTIdx(idx); setSel({ kind: 'table', idx })
      return
    }
    if (dcName.startsWith('sql:')) { const q = (design?.queries ?? []).find(x => `sql:${x.name}` === dcName); if (q) addQueryAsTable(q); return }
    const doc = tableDocs.find(d => d.name === dcName); if (!doc || !dims) return
    const nt = defaultTable(doc, dims.contentW)
    nt.title = doc.caption || doc.name
    updateDesign(d => ({ ...d, tables: [...(d.tables ?? []), nt] }))
    const idx = tables.length
    setTIdx(idx); setSel({ kind: 'table', idx })
  }
  const removeTable = (idx: number) => {
    if (!window.confirm('Remove this table from the print?')) return
    updateDesign(d => ({ ...d, tables: (d.tables ?? []).filter((_, i) => i !== idx) }))
    setTIdx(0); setSel({ kind: 'page' })
  }
  // ── SQL queries ──
  const app = useAuthStore(s => s.app) || ''
  const queries: IPrintQuery[] = design?.queries ?? []
  // Last test result per query name (designer only): columns + rows for columns list / preview
  const [sqlResults, setSqlResults] = useState<Record<string, { cols: string[]; rows: any[] }>>({})
  sqlResultsRef.current = sqlResults
  const [sqlBusy, setSqlBusy] = useState(false)
  const [sqlError, setSqlError] = useState<string | null>(null)
  const updateQuery = (idx: number, patch: Partial<IPrintQuery>) =>
    updateDesign(d => ({ ...d, queries: (d.queries ?? []).map((q, i) => i === idx ? { ...q, ...patch } : q) }))
  const addQuery = (forLabels = false) => {
    let n = queries.length + 1, name = forLabels ? 'labels' : `q${n}`
    while (queries.some(q => q.name === name)) name = forLabels ? `labels${++n}` : `q${++n}`
    const sql = forLabels
      // one row = one label; :recordid = the record being printed (or any header field, e.g. :docid)
      ? 'select b.barcode, b.bundleno, b.pcs, b.size, b.combo, b.lotno\nfrom bundledet b\nwhere b.masid = :recordid\norder by b.bundleno'
      : 'select companyname, add1, add2, add3, pincode\nfrom company\nwhere companyid = :ename'
    const q: IPrintQuery = { id: uidP(), name, sql, sample: {} }
    updateDesign(d => ({ ...d, queries: [...(d.queries ?? []), q],
      ...(forLabels ? { labelSheet: { ...d.labelSheet!, source: `sql:${name}` } } : {}) }))
    setSel({ kind: 'query', idx: queries.length }); setSqlError(null)
  }
  const removeQuery = (idx: number) => {
    const q = queries[idx]
    if (!q || !window.confirm(`Remove SQL "${q.name}"? Tables using sql:${q.name} will print empty.`)) return
    updateDesign(d => ({ ...d, queries: (d.queries ?? []).filter((_, i) => i !== idx),
      labelSheet: d.labelSheet?.source === `sql:${q.name}` ? { ...d.labelSheet, source: '' } : d.labelSheet }))
    setSel({ kind: 'page' })
  }
  const testQuery = async (q: IPrintQuery) => {
    if (!/^\s*select\b/i.test(q.sql)) { setSqlError('Only SELECT statements are allowed.'); return }
    setSqlBusy(true); setSqlError(null)
    try {
      const params: Record<string, any> = {}
      for (const p of sqlParamNames(q.sql)) {
        const v = String(q.sample?.[p] ?? '').trim()
        // a test date typed dd-mm-yyyy / dd/mm/yyyy / dd.mm.yyyy goes as yyyy-mm-dd: dd-mm-yyyy was sent
        // as text (Postgres: "date >= varchar" error) and dd/mm/yyyy was read month-first (01/12 = 12 Jan)
        const dm = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v)
        params[p] = v === '' ? null
          : dm ? `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`
          : (isNaN(Number(v)) ? v : Number(v))
      }
      const { data } = await runPrintSql(app, q.sql, params)
      // the server answers an SQL error with status:false + message (HTTP 200) — show it, it used to read as "no rows"
      if (data?.status === false) { setSqlError(data?.message || 'Query failed'); return }
      const rows: any[] = data?.rows ?? data?.data?.rows ?? []
      // no rows: the column names come from the server's field list, so the columns can still be added
      const cols = rows.length ? Object.keys(rows[0]) : (data?.fields ?? []).map((f: any) => f?.name ?? f).filter((n: any) => typeof n === 'string')
      setSqlResults(r => ({ ...r, [q.name]: { cols, rows } }))
      if (!rows.length) setSqlError(cols.length
        ? 'Query ran, but returned no rows for these test values — its columns are listed below and can still be added.'
        : 'Query ran, but returned no rows for these test values.')
    } catch (e: any) {
      setSqlError(e?.response?.data?.message || e?.message || 'Query failed')
    } finally { setSqlBusy(false) }
  }
  const addQueryAsTable = (q: IPrintQuery) => {
    const res = sqlResults[q.name]; if (!res || !dims) return
    const w = res.cols.length ? +((dims.contentW - 10) / Math.min(res.cols.length, 8)).toFixed(1) : 30
    const nt: IPrintTable = {
      ...defaultTable({ name: `sql:${q.name}`, fields: [] }, dims.contentW), title: q.name.toUpperCase(),
      columns: res.cols.slice(0, 8).map(c => {
        const sample = res.rows.find(r => r?.[c] !== null && r?.[c] !== undefined)?.[c]
        const numeric = typeof sample === 'number'      // numeric-looking strings (pincode, codes) stay text
        return { field: c, caption: c, width: w, align: numeric ? 'right' : 'left', format: numeric ? 'number2' : 'text', total: false }
      }),
    }
    updateDesign(d => ({ ...d, tables: [...(d.tables ?? []), nt] }))
    const idx = tables.length; setTIdx(idx); setSel({ kind: 'table', idx })
  }
  // Adds a text element and keeps the SQL panel open, so several columns can be added in a row
  // SQL column → a FIELD element (q1.col) so it has Label + Format like any form field
  const insertQueryField = (q: IPrintQuery, col: string, qi: number) => {
    const sample = sqlResults[q.name]?.rows?.[0]?.[col]
    const num = sample !== null && sample !== undefined && sample !== '' && !isNaN(Number(sample)) && typeof sample !== 'boolean'
    const date = typeof sample === 'string' && /^\d{4}-\d{2}-\d{2}(T|\s|$)/.test(sample)
    addElement('field', activeBand, undefined, {
      field: `${q.name}.${col}`, label: col, showLabel: false, w: 60,
      format: date ? 'date' : num ? 'number2' : 'text',
      ...(num ? { style: { align: 'right' } } : {}),
    } as any)
    setSel({ kind: 'query', idx: qi })
    toast.success(`${q.name}.${col} added to ${activeBand} — select it to set Label / Format`, { duration: 2200 })
  }

  const tableWidth = (t: IPrintTable) => +Math.min(dims?.contentW ?? 190, Math.max(10, t.width || (dims?.contentW ?? 190))).toFixed(1)
  /** space left of a table: its gap to the table before it (same row), or its X from the left margin (first in its row) */
  const leadOf = (t: IPrintTable) => t.sameRow ? (t.gapLeft ?? 4) : (t.x ?? 0)
  /** widest this table may be: content width minus the other tables (and gaps / X) in its row */
  const maxTableWidth = (ti: number) => {
    const row = tableRows(tables).find(r => r.some(x => x.i === ti)) ?? []
    const others = row.filter(x => x.i !== ti).reduce((s, x) => s + tableWidth(x.t) + leadOf(x.t), 0)
    const own = tables[ti] ? leadOf(tables[ti]) : 0
    return +Math.max(20, (dims?.contentW ?? 190) - others - own).toFixed(1)
  }
  // right edge: width; left edge: X (or the gap to the table before) and width together — the right edge stays put
  const tblResize = useRef<{ ti: number; x0: number; w0: number; max: number; edge?: 'left'; lead0?: number } | null>(null)
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const r = tblResize.current; if (!r) return
      const dmm = (e.clientX - r.x0) / mm2px(1)
      if (r.edge === 'left') {
        const lead0 = r.lead0 ?? 0
        const lead = clamp(snap(lead0 + dmm), 0, +(lead0 + r.w0 - 20).toFixed(1))
        const w = +(r.w0 - (lead - lead0)).toFixed(1)
        updateTableAt(r.ti, t => (t.sameRow ? { ...t, gapLeft: lead, width: w } : { ...t, x: lead || undefined, width: w }))
        return
      }
      const w = clamp(snap(r.w0 + dmm), 20, r.max)
      updateTableAt(r.ti, t => ({ ...t, width: w }))
    }
    const up = () => { if (tblResize.current) { tblResize.current = null; document.body.style.cursor = '' } }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  })
  /** Put a table beside the previous one (halving full-width tables so both fit) or back below it */
  const setSameRow = (ti: number, on: boolean) => {
    const cw = dims?.contentW ?? 190
    updateDesign(d => {
      const a = [...(d.tables ?? [])]
      const cur = a[ti]; if (!cur || ti === 0) return d
      if (!on) { a[ti] = { ...cur, sameRow: false, width: cur.width && cur.width < cw ? cur.width : undefined }; return { ...d, tables: a } }
      // tables already in the row the new one joins
      const rowIdx: number[] = []
      for (let j = ti - 1; j >= 0; j--) { rowIdx.unshift(j); if (!a[j].sameRow) break }
      const n = rowIdx.length + 1, gap = 4
      const even = +(((cw - gap * (n - 1)) / n)).toFixed(1)
      const used = rowIdx.reduce((s, j) => s + Math.min(cw, a[j].width || cw), 0) + gap * (n - 1)
      if (used + 20 > cw) rowIdx.forEach(j => { a[j] = { ...a[j], width: even } })   // make room
      const left = +(cw - rowIdx.reduce((s, j) => s + Math.min(cw, a[j].width || cw), 0) - gap * (n - 1)).toFixed(1)
      a[ti] = { ...cur, sameRow: true, gapLeft: cur.gapLeft ?? gap, width: Math.max(20, Math.min(left, cur.width && cur.width < cw ? cur.width : left)) }
      return { ...d, tables: a }
    })
  }

  const updateTableAt = (ti: number, fn: (t: IPrintTable) => IPrintTable, live = false) =>
    updateDesign(d => ({ ...d, tables: (d.tables ?? []).map((x, i) => i === ti ? fn(x) : x) }), live)
  // Drag the border between two columns: left grows, right shrinks (total width unchanged)
  const colResize = useRef<{ ti: number; ci: number; x0: number; w1: number; w2: number; pxPerUnit: number } | null>(null)
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const r = colResize.current; if (!r) return
      const dUnits = (e.clientX - r.x0) / r.pxPerUnit
      const w1 = Math.max(4, snap(r.w1 + dUnits)), w2 = Math.max(4, snap(r.w1 + r.w2 - w1))
      const w1b = r.w1 + r.w2 - w2      // keep the pair's total exact after clamping
      updateTableAt(r.ti, t => ({ ...t, columns: t.columns.map((c, i) =>
        i === r.ci ? { ...c, width: +w1b.toFixed(1) } : i === r.ci + 1 ? { ...c, width: +w2.toFixed(1) } : c) }))
    }
    const up = () => { if (colResize.current) { colResize.current = null; document.body.style.cursor = '' } }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  })
  // HTML5 drag & drop: reorder columns inside a table, and whole tables
  const [dragOver, setDragOver] = useState<string | null>(null)
  const moveColumn = (ti: number, from: number, to: number) => {
    if (from === to) return
    updateTableAt(ti, t => { const a = [...t.columns]; const [c] = a.splice(from, 1); a.splice(to, 0, c); return { ...t, columns: a } })
  }
  const moveTableTo = (from: number, to: number) => {
    if (from === to) return
    updateDesign(d => { const a = [...(d.tables ?? [])]; const [t] = a.splice(from, 1); a.splice(to, 0, t); return { ...d, tables: a } })
    setTIdx(to); setSel({ kind: 'table', idx: to })
  }

  const moveTable = (idx: number, dir: -1 | 1) => {
    const j = idx + dir; if (j < 0 || j >= tables.length) return
    updateDesign(d => { const a = [...(d.tables ?? [])]; [a[idx], a[j]] = [a[j], a[idx]]; return { ...d, tables: a } })
    setTIdx(j); setSel({ kind: 'table', idx: j })
  }
  const updateCol = (idx: number, patch: Partial<IPrintColumn>) =>
    updateTable(t => ({ ...t, columns: t.columns.map((c, i) => i === idx ? { ...c, ...patch } : c) }))
  const moveCol = (idx: number, dir: -1 | 1) => updateTable(t => {
    const cols = [...t.columns]; const j = idx + dir
    if (j < 0 || j >= cols.length) return t
    ;[cols[idx], cols[j]] = [cols[j], cols[idx]]
    return { ...t, columns: cols }
  })
  const toggleCol = (f: any) => updateTable(t => {
    const has = t.columns.some(c => c.field === f.name)
    return has
      ? { ...t, columns: t.columns.filter(c => c.field !== f.name) }
      : { ...t, columns: [...t.columns, { field: f.name, caption: f.caption || f.name, width: 25, align: isNumField(f) ? 'right' : 'left', format: isDateField(f) ? 'date' : isNumField(f) ? 'number2' : 'text', total: false }] }
  })
  /** Calculated column (qty * rate): its field is just a key, the value comes from c.expr */
  const addExprCol = () => updateTable(t => {
    let n = 1
    while (t.columns.some(c => c.field === `__x${n}`)) n++
    return { ...t, columns: [...t.columns, { field: `__x${n}`, caption: 'Amount', expr: '', width: 25, align: 'right', format: 'number2', total: true }] }
  })
  // Column widths → real mm: scaled so they add up to this table's width (look stays the same)
  const [fitFlash, setFitFlash] = useState(0)
  const fitColumns = () => {
    const t = tSel
    if (!dims || !t || !t.columns.length) { toast.error('No columns to fit'); return }
    const avail = +(Math.min(dims.contentW, t.width || dims.contentW) - (t.showSerial ? 10 : 0)).toFixed(1)
    const sum = +t.columns.reduce((s, c) => s + (c.width || 20), 0).toFixed(1)
    setFitFlash(Date.now())
    if (Math.abs(sum - avail) < 0.2) { toast.success(`Already fits — columns total ${avail} mm`, { duration: 1800 }); return }
    updateTable(x => ({ ...x, columns: x.columns.map(c => ({ ...c, width: +((c.width || 20) * avail / sum).toFixed(1) })) }))
    toast.success(`Fitted: columns ${sum} mm → ${avail} mm (table width)`, { duration: 2200 })
  }

  // ── Preview with sample data ──────────────────────────────────────────────
  const preview = () => {
    if (!design) return
    const header: Record<string, any> = {}
    for (const f of allHeaderFields as any[]) {
      if (isNumField(f) || isDateField(f)) {
        header[f.name] = isNumField(f) ? 12345.5 : new Date().toISOString().slice(0, 10)
      } else {
        // Sample option: label = [Caption], any other column (add1, pincode…) = [Caption.column]
        const cap = f.caption || f.name
        header[f.name] = new Proxy({ label: `[${cap}]` } as Record<string, any>, {
          get: (t, p) => (typeof p === 'string' && !(p in t) ? `[${cap}.${p}]` : (t as any)[p]),
        })
      }
    }
    const byDc: Record<string, Record<string, any>[]> = {}
    for (const tb of design.tables ?? []) {
      const doc = tableDocs.find(d => d.name === tb.dc)
      if (!doc || byDc[tb.dc]) continue
      byDc[tb.dc] = Array.from({ length: 12 }, (_, k) => {
        const i = k + 1, r: Record<string, any> = {}
        for (const f of doc.fields || []) r[f.name] = isNumField(f) ? i * 10.5 : isDateField(f) ? new Date().toISOString().slice(0, 10) : `${f.caption || f.name} ${i}`
        return r
      })
    }
    // labels mode: sample rows for the label source
    const lsrc = design.mode === 'labels' ? design.labelSheet?.source : ''
    if (lsrc && !lsrc.startsWith('sql:') && !byDc[lsrc]) {
      const doc = tableDocs.find(d => d.name === lsrc)
      if (doc) byDc[lsrc] = Array.from({ length: 14 }, (_, k) => {
        const i = k + 1, r: Record<string, any> = {}
        for (const f of doc.fields || []) r[f.name] = isNumField(f) ? i : isDateField(f) ? new Date().toISOString().slice(0, 10) : `${f.caption || f.name} ${i}`
        return r
      })
    }
    for (const q of design.queries ?? []) {
      const res = sqlResults[q.name]
      if (res) { header[q.name] = res.rows[0] ?? {}; byDc['sql:' + q.name] = res.rows }
      else {
        header[q.name] = new Proxy({} as Record<string, any>, { get: (_t, p) => (typeof p === 'string' ? `[${q.name}.${p}]` : undefined) })
        byDc['sql:' + q.name] = []
      }
    }
    const first = design.tables?.[0]?.dc
    const data: PrintData = { header, rows: (first && byDc[first]) || [], tables: byDc, title: `${design.caption || design.name} — preview`,
      meta: { printedBy: String((useAuthStore.getState() as any)?.user?.username ?? 'user'), printedAt: undefined } }
    if (!openPrintWindow(renderPrintHtml(design, data))) toast.error('Pop-up blocked — allow pop-ups for this site')
  }

  // ── Image upload (downscaled to keep the form JSON small) ────────────────
  const pickImage = (band: BandKey, id: string) => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml'
    inp.onchange = () => {
      const file = inp.files?.[0]; if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        const src = String(reader.result)
        if (file.type === 'image/svg+xml') { updateEl(band, id, { src } as any); return }
        const img = new Image()
        img.onload = () => {
          const max = 600
          const k = Math.min(1, max / Math.max(img.width, img.height))
          const c = document.createElement('canvas')
          c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
          c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
          const out = c.toDataURL(file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.85)
          if (out.length > 400_000) toast('Large image — the form file will grow. Consider a smaller logo.', { icon: '⚠️' })
          updateEl(band, id, { src: out } as any)
        }
        img.src = src
      }
      reader.readAsDataURL(file)
    }
    inp.click()
  }

  // ════════════════════════════════════════════════════════════════════════
  // Render
  // ════════════════════════════════════════════════════════════════════════
  const S = styles
  if (!design || !dims) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: '#6b7280' }}>
        <div style={{ fontSize: 40 }}>🖨</div>
        <div style={{ fontSize: 14 }}>No print designs for this form yet</div>
        <button style={S.primary} onClick={addDesign}>+ New print design</button>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={S.btn} onClick={importDesigns}>⤒ Import…</button>
          <button style={{ ...S.btn, color: '#2563eb' }} onClick={() => setShowHelp(true)}>? Help — how to design a print</button>
        </div>
        {showHelp && <PrintHelp onClose={() => setShowHelp(false)} />}
      </div>
    )
  }

  // ── BUNDLE editor (no canvas — just the list of designs it prints) ──────────
  if (Array.isArray(design.bundle)) {
    const ids = design.bundle
    const normal = designs.filter(d => !Array.isArray(d.bundle))
    const setIds = (next: string[]) => updateDesign(d => ({ ...d, bundle: next }))
    const move = (i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= ids.length) return; const a = [...ids];[a[i], a[j]] = [a[j], a[i]]; setIds(a) }
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, background: '#f3f4f6' }}>
        <div style={S.toolbar}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Print design</span>
          <select value={design.id} onChange={e => { setActiveId(e.target.value); setSel({ kind: 'page' }) }} style={{ ...S.input, width: 200 }}>
            {designs.map(d => <option key={d.id} value={d.id}>{Array.isArray(d.bundle) ? '📦 ' : ''}{d.caption || d.name} ({d.name})</option>)}
          </select>
          <button style={S.btn} onClick={addDesign}>+ New</button>
          <button style={S.btn} onClick={addBundle}>📦 New bundle</button>
          <button style={{ ...S.btn, color: '#b91c1c' }} onClick={deleteDesign}>Delete</button>
          {/* Undo / Redo (Ctrl+Z · Ctrl+Y) */}
          <button style={{ ...S.btn, opacity: histRef.current.past.length ? 1 : 0.45 }} disabled={!histRef.current.past.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo">↶ Undo</button>
          <button style={{ ...S.btn, opacity: histRef.current.future.length ? 1 : 0.45 }} disabled={!histRef.current.future.length} onClick={redo} title="Redo (Ctrl+Y)" aria-label="Redo">↷ Redo</button>
        </div>
        <div style={{ padding: 16, overflowY: 'auto', maxWidth: 720 }}>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>📦 Print bundle</div>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 14, lineHeight: 1.5 }}>
            Prints the designs below <b>one after another as one document</b> (each starts on a new page) — e.g. a Personal File:
            Check List → Appointment Order → Induction. It appears in the form's Print list like any other design.
            Page size, margins and the page stamp (<code>Page {'{{page}}'} of {'{{pages}}'}</code>, counted over the whole bundle) come from the <b>first</b> design.
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 2 }}>Caption (shown in the Print list)</div>
              <input style={S.input} value={design.caption} onChange={e => updateDesign(d => ({ ...d, caption: e.target.value }))} />
            </div>
            <div style={{ width: 180 }}>
              <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 2 }}>Name (for scripts: print('name'))</div>
              <input style={S.input} value={design.name} onChange={e => updateDesign(d => ({ ...d, name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') }))} />
            </div>
          </div>
          <div style={S.sectionTitle}>Designs in this bundle — printed in this order</div>
          {!ids.length && <div style={{ fontSize: 12, color: '#9ca3af', margin: '6px 0 10px' }}>Nothing yet — add a design below.</div>}
          {ids.map((id, i) => {
            const m = normal.find(d => d.id === id)
            return (
              <div key={id + i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, marginBottom: 4 }}>
                <span style={{ width: 22, textAlign: 'center', fontSize: 12, color: '#6b7280' }}>{i + 1}</span>
                <span style={{ flex: 1, fontSize: 13, color: m ? '#111827' : '#b91c1c' }}>
                  {m ? <>{m.caption || m.name} <span style={{ color: '#9ca3af' }}>({m.name})</span></> : 'Design no longer exists — remove it'}
                </span>
                <button style={S.mini} disabled={i === 0} onClick={() => move(i, -1)} title="Move up">↑</button>
                <button style={S.mini} disabled={i === ids.length - 1} onClick={() => move(i, 1)} title="Move down">↓</button>
                <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => setIds(ids.filter((_, k) => k !== i))} title="Remove from the bundle">✕</button>
              </div>
            )
          })}
          <div style={{ marginTop: 8 }}>
            <select value="" onChange={e => { const v = e.target.value; if (v) setIds([...ids, v]) }} style={{ ...S.input, width: 260 }}>
              <option value="">＋ Add a design…</option>
              {normal.map(d => <option key={d.id} value={d.id}>{d.caption || d.name} ({d.name}){ids.includes(d.id) ? ' — already added' : ''}</option>)}
            </select>
          </div>
        </div>
      </div>
    )
  }

  const renderBandEls = (band: BandKey) => design[band].elements.map(el => {
    const selected = sel.kind === 'el' && sel.band === band && (sel.id === el.id || multi.includes(el.id))
    const isPrimary = sel.kind === 'el' && sel.band === band && sel.id === el.id
    const st = el.style || {}
    const common: React.CSSProperties = {
      // lines get a 6 px grab area across their direction
      position: 'absolute', left: mm2px(el.x), top: mm2px(el.y),
      width: Math.max(mm2px(el.w), el.type === 'line' && isVerticalLine(el as any) ? 6 : 0),
      height: Math.max(mm2px(el.h), el.type === 'line' && !isVerticalLine(el as any) ? 6 : 0),
      outline: isPrimary ? '2px solid #2563eb' : selected ? '2px solid #60a5fa' : '1px dashed rgba(37,99,235,.35)', outlineOffset: 0,
      cursor: 'move', boxSizing: 'border-box', overflow: 'hidden', userSelect: 'none',
      ...((el.type === 'image' || (el.type === 'field' && el.format === 'image')) && imageRadius(el) ? { borderRadius: imageRadius(el) === '50%' ? '50%' : mm2px(imageRadius(el) as number) } : {}),
      fontSize: `${(st.fontSize ?? design.fontSize) * zoom}pt`, fontWeight: st.bold ? 700 : 400,
      fontStyle: st.italic ? 'italic' : 'normal', textDecoration: st.underline ? 'underline' : 'none',
      color: st.color || '#000', background: el.type === 'line' ? 'transparent' : (st.background || 'transparent'),
      display: 'flex', flexDirection: 'column',
      justifyContent: st.vAlign === 'middle' ? 'center' : st.vAlign === 'bottom' ? 'flex-end' : 'flex-start',
      textAlign: st.align || 'left', lineHeight: 1.25, fontFamily: design.fontFamily,
      border: (el.type === 'box' || st.border) ? `${st.borderWidth ?? 1}px solid ${st.borderColor || st.color || '#000'}` : undefined,
      padding: st.padding ? mm2px(st.padding) : undefined,
    }
    let inner: React.ReactNode = null
    if (el.type === 'text') inner = <div style={{ whiteSpace: 'pre-wrap' }}>{el.text}</div>
    else if (el.type === 'field') {
      const ls = el.labelStyle || {}
      const lst: React.CSSProperties = {
        ...(ls.fontSize ? { fontSize: `${ls.fontSize * zoom}pt` } : {}),
        ...(ls.bold !== undefined ? { fontWeight: ls.bold ? 700 : 400 } : {}),
        ...(ls.italic !== undefined ? { fontStyle: ls.italic ? 'italic' : 'normal' } : {}),
        ...(ls.underline !== undefined ? { textDecoration: ls.underline ? 'underline' : 'none' } : {}),
        ...(ls.color ? { color: ls.color } : {}),
      }
      inner = el.showLabel
      ? <div style={{ display: 'flex', alignItems: 'baseline' }}><span style={{ width: mm2px(el.labelWidth), flexShrink: 0, textAlign: ls.align || 'left', ...lst }}>{el.label}</span>{!el.hideColon && <span style={lst}>:&nbsp;</span>}<span style={{ flex: 1, color: el.expr !== undefined ? '#7c3aed' : '#2563eb', textAlign: st.align || 'left', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{el.expr !== undefined ? `= ${el.expr || '?'}` : `{${el.field || '?'}}`}</span></div>
      : <div style={{ color: el.expr !== undefined ? '#7c3aed' : '#2563eb' }}>{el.expr !== undefined ? `= ${el.expr || '?'}` : `{${el.field || '?'}}`}</div>
    }
    else if (el.type === 'image') inner = el.srcField
      ? <div style={{ fontSize: 11, color: '#2563eb', textAlign: 'center', marginTop: 4, overflow: 'hidden' }}>🖼 Image<br />{`{${el.srcField}}`}</div>
      : el.src
      ? <img src={el.src} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: el.fit === 'cover' ? 'cover' : 'contain', pointerEvents: 'none' }} />
      : <div style={{ fontSize: 11, color: '#9ca3af', textAlign: 'center', marginTop: 4 }}>Image<br />(select → Upload or Field)</div>
    else if (el.type === 'qrcode') inner = <div style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
      dangerouslySetInnerHTML={{ __html: qrSvg(el.value || ' ', el.level || 'M', st.color || '#000000') }} />
    else if (el.type === 'barcode') inner = <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', pointerEvents: 'none' }}>
      <div style={{ flex: 1, minHeight: 0 }} dangerouslySetInnerHTML={{ __html: barcodeSvg(el.value || ' ', st.color || '#000000') ||
        '<div style="font-size:10px;color:#b91c1c">Only printable ASCII</div>' }} />
      {el.showText !== false && <div style={{ textAlign: 'center', fontSize: `${(st.fontSize ?? 8) * zoom}pt`, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden' }}>{el.value}</div>}
    </div>
    else if (el.type === 'grid') {
      const tg = { band, id: el.id }
      inner = <GridCanvas g={el} gkey={el.id} zoom={zoom} gridCell={gridCell} editCell={editCell}
        rowPx={el.rowHeight && el.rowHeight > 0 ? mm2px(el.rowHeight) : undefined}
        onPick={(r, c) => setGridCell({ id: el.id, r, c })}
        onEdit={(r, c) => setEditCell({ id: el.id, r, c })}
        onText={(r, c, v) => { setGridText(tg, r, c, () => v); setEditCell(null) }}
        onDropField={(r, c, name) => { setActiveBand(band); setSel({ kind: 'el', band, id: el.id }); dropIntoCell(tg, r, c, name) }} />
    }
    else if (el.type === 'line') inner = <div style={!isVerticalLine(el)
      ? { borderTop: `${st.borderWidth ?? 1}px ${el.lineStyle || 'solid'} ${st.color || '#000'}`, width: '100%', marginTop: 2 }
      : { borderLeft: `${st.borderWidth ?? 1}px ${el.lineStyle || 'solid'} ${st.color || '#000'}`, height: '100%', marginLeft: 2 }} />

    return (
      <div key={el.id} style={common}
        onMouseDown={e => {
          e.stopPropagation(); e.preventDefault()
          setActiveBand(band)
          const sameBand = sel.kind === 'el' && sel.band === band
          const current = sameBand ? selIds : []
          if (e.ctrlKey || e.metaKey || e.shiftKey) {
            // toggle this element in the selection (no drag)
            const next = current.includes(el.id) ? current.filter(i => i !== el.id) : [...current, el.id]
            if (!next.length) { setMulti([]); setSel({ kind: 'page' }); return }
            const primary = next.includes(sel.kind === 'el' ? sel.id : '') ? (sel as any).id : next[next.length - 1]
            setSel({ kind: 'el', band, id: primary }); setMulti(next.length > 1 ? next : [])
            return
          }
          const inGroup = current.length > 1 && current.includes(el.id)
          if (!inGroup) setMulti([])
          setSel({ kind: 'el', band, id: el.id })
          const groupSrc = inGroup ? design[band].elements.filter(x => current.includes(x.id)) : []
          dragRef.current = { kind: 'move', band, id: el.id, sx: e.clientX, sy: e.clientY, o: { x: el.x, y: el.y, w: el.w, h: el.h },
            group: groupSrc.map(x => ({ id: x.id, x: x.x, y: x.y, w: x.w, h: x.h })) }
        }}>
        {inner}
        {isPrimary && selIds.length <= 1 && (
          <div title="Resize"
            onMouseDown={e => {
              e.stopPropagation(); e.preventDefault()
              document.body.style.cursor = 'nwse-resize'
              dragRef.current = { kind: 'resize', band, id: el.id, sx: e.clientX, sy: e.clientY, o: { x: el.x, y: el.y, w: el.w, h: el.h } }
            }}
            style={{ position: 'absolute', right: 0, bottom: 0, width: 9, height: 9, background: '#2563eb', cursor: 'nwse-resize' }} />
        )}
      </div>
    )
  })

  const bandBlock = (band: BandKey, label: string) => (
    <div style={{ position: 'relative' }}>
      <div style={{ ...S.bandLabel, color: activeBand === band ? '#2563eb' : '#9ca3af' }}>
        {label} · {band === 'label' ? `${bandW('label')} × ` : ''}{design[band].height} mm{band !== 'label' && design[band].repeat ? ' · every page' : ''}
      </div>
      <div
        onMouseDown={e => {
          setActiveBand(band)
          const add = e.shiftKey || e.ctrlKey || e.metaKey
          if (!add) { setMulti([]); setSel({ kind: 'page' }) }
          const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
          dragRef.current = { kind: 'marquee', band, sx: e.clientX, sy: e.clientY, ox: (e.clientX - rect.left) / scale, oy: (e.clientY - rect.top) / scale, add }
        }}
        onDragOver={e => { if (e.dataTransfer.types.includes('text/css-print-field')) e.preventDefault() }}
        onDrop={e => {
          const name = e.dataTransfer.getData('text/css-print-field'); if (!name) return
          e.preventDefault()
          const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
          const f = findField(name)
          if (f) addFieldEl(f, band, { x: snap((e.clientX - rect.left) / scale), y: snap((e.clientY - rect.top) / scale) })
        }}
        style={{
          position: 'relative', width: mm2px(bandW(band)), height: mm2px(design[band].height),
          outline: band === 'label' ? '1px solid #93c5fd' : undefined,
          backgroundColor: activeBand === band ? 'rgba(37,99,235,.03)' : '#fff',
          backgroundImage: 'linear-gradient(rgba(0,0,0,.04) 1px, transparent 1px), linear-gradient(90deg, rgba(0,0,0,.04) 1px, transparent 1px)',
          backgroundSize: `${mm2px(5)}px ${mm2px(5)}px`,
        }}>
        {renderBandEls(band)}
        {band === 'footer' && tables.map((tb, ti) => {
          if (tb.placement !== 'footerAt') return null
          const w = tableWidth(tb), cols = tb.kind === 'crosstab' ? [] : tb.columns
          const sum = cols.reduce((s2, c) => s2 + (c.width || 20), 0) || 1
          const selT = sel.kind === 'table' && sel.idx === ti
          return (
            <div key={`ft${tb.id || ti}`} title="Table in the footer — drag to move"
              onMouseDown={e => {
                e.stopPropagation(); e.preventDefault()
                setTIdx(ti); setSel({ kind: 'table', idx: ti })
                dragRef.current = { kind: 'ftable', ti, sx: e.clientX, sy: e.clientY, ox: tb.footerX ?? 0, oy: tb.footerY ?? 0, w }
              }}
              style={{ position: 'absolute', left: mm2px(tb.footerX ?? 0), top: mm2px(tb.footerY ?? 0), width: mm2px(w), cursor: 'move', zIndex: 5,
                outline: selT ? '2px solid #2563eb' : '1px dashed #d97706', background: 'rgba(255,251,235,.92)' }}>
              {tb.title && <div style={{ fontSize: `${((tb.titleFontSize || (tb.fontSize || 9) + 1)) * zoom}pt`, fontWeight: tb.titleBold === false ? 400 : 700, padding: '0 2px' }}>{tb.title}</div>}
              <div style={{ display: 'flex', borderTop: '1px solid #9ca3af', borderBottom: '1px solid #9ca3af', background: tb.headerBg || '#eee' }}>
                {tb.kind === 'crosstab'
                  ? <div style={{ padding: '1px 3px', fontSize: `${(tb.fontSize || 9) * zoom}pt` }}>Cross-tab · {tb.dc}</div>
                  : cols.map((c, ci) => (
                    <div key={ci} style={{ width: `${(c.width || 20) / sum * 100}%`, padding: '1px 3px', fontSize: `${(tb.fontSize || 9) * zoom}pt`, fontWeight: 700,
                      borderRight: '1px solid #d1d5db', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{c.caption}</div>))}
              </div>
              <div style={{ height: mm2px((tb.rowHeight || 6) * 2), fontSize: 10, color: '#92400e', padding: '1px 3px' }}>{tb.kind === 'layout' ? `layout table ${tb.layout?.cols}×${tb.layout?.rows}` : `rows of ${tb.dc}…`}</div>
            </div>
          )
        })}
        {marquee && marquee.band === band && (
          <div style={{ position: 'absolute', left: mm2px(marquee.x), top: mm2px(marquee.y), width: mm2px(marquee.w), height: mm2px(marquee.h),
            border: '1px dashed #2563eb', background: 'rgba(37,99,235,.08)', pointerEvents: 'none' }} />
        )}
      </div>
      <div title="Drag to change band height"
        onMouseDown={e => { e.preventDefault(); document.body.style.cursor = 'ns-resize'; dragRef.current = { kind: 'band', band, sy: e.clientY, o: design[band].height } }}
        style={S.bandResizer} />
    </div>
  )

  const t = tSel
  const labelRowFields = getLabelRowFields()
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, background: '#f3f4f6' }}>
      {/* ── Toolbar ─────────────────────────────────────────────────────── */}
      <div style={S.toolbar}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Print design</span>
        <select value={design.id} onChange={e => { setActiveId(e.target.value); setSel({ kind: 'page' }) }} style={{ ...S.input, width: 200 }}>
          {designs.map(d => <option key={d.id} value={d.id}>{Array.isArray(d.bundle) ? '📦 ' : ''}{d.caption || d.name} ({d.name})</option>)}
        </select>
        <button style={S.btn} onClick={addDesign}>+ New</button>
        <button style={S.btn} onClick={addBundle} title="One entry that prints several designs together as one document (e.g. Personal File)">📦 New bundle</button>
        <button style={S.btn} onClick={duplicateDesign}>Duplicate</button>
        {/* Undo / Redo (Ctrl+Z · Ctrl+Y) */}
        <button style={{ ...S.btn, opacity: histRef.current.past.length ? 1 : 0.45 }} disabled={!histRef.current.past.length} onClick={undo} title="Undo (Ctrl+Z)" aria-label="Undo">↶ Undo</button>
        <button style={{ ...S.btn, opacity: histRef.current.future.length ? 1 : 0.45 }} disabled={!histRef.current.future.length} onClick={redo} title="Redo (Ctrl+Y)" aria-label="Redo">↷ Redo</button>
        <select value="" title="Download as a .json file (to another form, app or server)"
          onChange={e => { const v = e.target.value as 'one' | 'all'; e.target.value = ''; if (v) exportDesigns(v) }}
          style={{ ...S.btn, width: 'auto', paddingRight: 8, appearance: 'auto', WebkitAppearance: 'menulist' } as any}>
          <option value="">⤓ Export…</option>
          <option value="one">This design</option>
          <option value="all" disabled={designs.length < 2}>All designs ({designs.length})</option>
        </select>
        <button style={S.btn} onClick={importDesigns} title="Add designs from an exported .json (or a form JSON)">⤒ Import…</button>
        <button style={{ ...S.btn, color: '#2563eb' }} onClick={() => setShowHelp(true)} title="How to use the Visual Print Designer (guide with examples)">? Help</button>
        {showHelp && <PrintHelp onClose={() => setShowHelp(false)} />}
        <button style={{ ...S.btn, color: '#b91c1c' }} onClick={deleteDesign}>Delete</button>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: '#6b7280' }}>Zoom</span>
        <select value={zoom} onChange={e => setZoom(Number(e.target.value))} style={{ ...S.input, width: 80 }}>
          {[0.5, 0.75, 1, 1.25, 1.5].map(z => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
        </select>
        <button style={S.primary} onClick={preview}>👁 Preview</button>
      </div>

      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* ── Left: toolbox + fields + table columns ─────────────────────── */}
        <div style={S.left}>
          <div style={S.sectionTitle}>Add to {activeBand === 'header' ? 'Header' : activeBand === 'label' ? 'Label' : 'Footer'}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 14 }}>
            {([['text', 'T  Text'], ['image', '🖼 Image'], ['hline', '― H Line'], ['vline', '│ V Line'], ['box', '▭ Box'], ['grid', '⊞ Table'], ['expr', 'ƒx Expression'], ['qrcode', '▦ QR code'], ['barcode', '║ Barcode']] as [string, string][]).map(([k, l]) =>
              <button key={k} style={S.btn} title={k === 'hline' ? 'Horizontal line' : k === 'vline' ? 'Vertical line' : undefined}
                onClick={() => k === 'expr' ? addElement('field', activeBand, undefined, { field: '', expr: '', label: 'Total', format: 'number2', style: { align: 'right' } } as any)
                  : k === 'hline' ? addElement('line', activeBand, undefined, { orientation: 'h', w: 60, h: 1 } as any)
                  : k === 'vline' ? addElement('line', activeBand, { x: 2, y: 1 },     // top of the band: never grows it
                      { orientation: 'v', w: 1, h: Math.max(3, Math.min(20, (design[activeBand]?.height ?? 20) - 2)) } as any)
                  : addElement(k as ElementType)}>{l}</button>)}
          </div>

          {design.mode === 'labels' && (
            <>
              <div style={S.sectionTitle}>Row fields · {labelSrc || '—'} <span style={{ fontWeight: 400, textTransform: 'none' }}>(drag or click)</span></div>
              <div style={{ overflowY: 'auto', flex: '0 0 auto', minHeight: 60, maxHeight: 240, marginBottom: 10 }}>
                {!labelRowFields.length && <div style={{ fontSize: 11, color: '#9ca3af' }}>
                  {labelSrc.startsWith('sql:')
                    ? <>Test the SQL (<b>▶ Test</b>) — its columns will be listed here.</>
                    : <>Choose the label data source on the right (click the empty page area).</>}
                </div>}
                {labelRowFields.map((f: any) => (
                  <div key={f.name} draggable
                    onDragStart={e => { e.dataTransfer.setData('text/css-print-field', f.name); e.dataTransfer.effectAllowed = 'copy' }}
                    onClick={() => addFieldEl(f, 'label')}
                    title={`${f.name} — click to add to the label, or drag onto it`}
                    style={S.fieldItem}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.caption || f.name}</span>
                    <span style={{ fontSize: 10, color: '#9ca3af', fontFamily: 'monospace' }}>{f.name}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          <div style={S.sectionTitle}>Header fields <span style={{ fontWeight: 400, textTransform: 'none' }}>(drag or click)</span></div>
          <input placeholder="Filter…" value={fieldFilter} onChange={e => setFieldFilter(e.target.value)} style={{ ...S.input, marginBottom: 6 }} />
          {/* lists keep a usable height (about 10 rows) and the whole left panel scrolls; with flex-shrink they were
              squeezed to 3–4 rows each so that everything fitted the panel */}
          <div style={{ overflowY: 'auto', flex: '0 0 auto', minHeight: 80, maxHeight: 280, marginBottom: 12 }}>
            {headerDocs.map(d => {
              const fs = (d.fields || []).filter((f: any) => f.name && f.name !== 'recid' &&
                (!fieldFilter || `${f.name} ${f.caption}`.toLowerCase().includes(fieldFilter.toLowerCase())))
              if (!fs.length) return null
              return (
                <div key={d.name}>
                  <div style={{ fontSize: 10, color: '#9ca3af', margin: '6px 0 2px' }}>{d.caption || d.name} ({d.name})</div>
                  {fs.map((f: any) => (
                    <div key={f.name} draggable
                      onDragStart={e => { e.dataTransfer.setData('text/css-print-field', f.name); e.dataTransfer.effectAllowed = 'copy' }}
                      onClick={() => addFieldEl(f)}
                      title={`${f.name} — click to add, or drag onto the page`}
                      style={S.fieldItem}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.caption || f.name}</span>
                      <span style={{ fontSize: 10, color: '#9ca3af', fontFamily: 'monospace' }}>{f.name}</span>
                    </div>
                  ))}
                </div>
              )
            })}
          </div>

          <div style={{ ...S.sectionTitle, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            Detail tables <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>{tables.length}</span>
          </div>
          <div style={{ marginBottom: 6, overflowY: 'auto', flex: '0 0 auto', minHeight: tables.length ? 30 : 0, maxHeight: 150 }}>
            {tables.map((tb, i) => (
              <div key={tb.id || i} onClick={() => { setTIdx(i); setSel({ kind: 'table', idx: i }) }}
                style={{ ...S.fieldItem, cursor: 'pointer', background: i === tI ? '#dbeafe' : '#f9fafb', borderColor: i === tI ? '#2563eb' : '#e5e7eb' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {i + 1}. {tb.title || (tb.kind === 'layout' ? 'Layout table' : tableDocs.find(d => d.name === tb.dc)?.caption || tb.dc)}
                </span>
                <span style={{ fontSize: 10, color: '#9ca3af', fontFamily: 'monospace' }}>{tb.kind === 'layout' ? `${tb.layout?.cols}×${tb.layout?.rows}` : tb.dc}</span>
              </div>
            ))}
          </div>
          <select value="" style={{ ...S.input, marginBottom: 8 }} onChange={e => { if (e.target.value) addTable(e.target.value) }}>
            <option value="">+ Add table…</option>
            <option value="__layout">⊞ Layout table (rows × columns — text / fields)</option>
            {tableDocs.map(d => <option key={d.name} value={d.name}>{d.caption || d.name} ({d.name}){d.asPopGrid ? ' · pop-up' : ''}</option>)}
            {queries.map(q => <option key={q.id} value={`sql:${q.name}`} disabled={!sqlResults[q.name]}>SQL: {q.name}{sqlResults[q.name] ? '' : ' (test it first)'}</option>)}
          </select>
          {t && tableDoc && t.kind !== 'crosstab' && (
            <>
              <div style={{ fontSize: 10, color: '#9ca3af', margin: '2px 0 4px' }}>Columns of table {tI + 1} ({t.dc})</div>
              <div style={{ overflowY: 'auto', flex: '0 0 auto', minHeight: 60, maxHeight: 240 }}>
                {(tableDoc.fields || []).filter((f: any) => f.name && f.name !== 'recid').map((f: any) => (
                  <label key={f.name} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '2px 0', cursor: 'pointer', color: '#374151' }}>
                    <input type="checkbox" checked={t.columns.some(c => c.field === f.name)} onChange={() => toggleCol(f)} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.caption || f.name}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          <div style={{ ...S.sectionTitle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
            SQL <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>{queries.length}</span>
          </div>
          <div style={{ overflowY: 'auto', flex: '0 0 auto', minHeight: 40, maxHeight: 170 }}>
          {queries.map((q, i) => (
            <div key={q.id} onClick={() => { setSel({ kind: 'query', idx: i }); setSqlError(null) }}
              style={{ ...S.fieldItem, cursor: 'pointer', background: sel.kind === 'query' && sel.idx === i ? '#dbeafe' : '#f9fafb',
                       borderColor: sel.kind === 'query' && sel.idx === i ? '#2563eb' : '#e5e7eb' }}>
              <span style={{ fontFamily: 'monospace' }}>{q.name}</span>
              <span style={{ fontSize: 10, color: sqlResults[q.name] ? '#15803d' : '#9ca3af' }}>{sqlResults[q.name] ? `${sqlResults[q.name].rows.length} rows` : 'not tested'}</span>
            </div>
          ))}
          </div>
          <button style={{ ...S.btn, marginTop: 4, flexShrink: 0 }} onClick={() => addQuery()}>+ Add SQL</button>
        </div>

        {/* ── Canvas ─────────────────────────────────────────────────────── */}
        <div style={{ flex: 1, overflow: 'auto', padding: 24 }} onMouseDown={() => setSel({ kind: 'page' })}>
          <div onMouseDown={e => e.stopPropagation()} style={{
            width: mm2px(dims.pageW), margin: '0 auto', background: '#fff', color: '#000', boxShadow: '0 2px 14px rgba(0,0,0,.15)',
            padding: `${mm2px(design.page.margin.top)}px ${mm2px(design.page.margin.right)}px ${mm2px(design.page.margin.bottom)}px ${mm2px(design.page.margin.left)}px`,
            minHeight: mm2px(Math.min(dims.pageH, design.header.height + design.footer.height + 60)),
          }}>
            {design.mode === 'labels' ? (() => {
              const g = labelGrid(design)
              return (
                <div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 10, lineHeight: 1.6 }}>
                    <b style={{ color: '#2563eb' }}>Labels mode</b> — one label per row of <b>{labelSrc || '(choose a data source)'}</b>:
                    {' '}{g.cols} across × {g.rows} down = <b>{g.perPage} per page</b>. Design ONE label below.
                    {g.fitCols < (design.labelSheet?.cols ?? 1) && <span style={{ color: '#b45309' }}> Only {g.fitCols} fit across this page.</span>}
                  </div>
                  {bandBlock('label', 'LABEL')}
                </div>
              )
            })() : <>
            {bandBlock('header', 'HEADER')}

            {/* Detail tables (click one to edit it) */}
            {tables.length === 0 && (
              <div style={{ margin: '16px 0 22px', padding: 14, fontSize: 12, color: '#9ca3af', textAlign: 'center', border: '1px dashed #d1d5db', width: mm2px(dims.contentW) }}>
                No detail table — use “+ Add table…” on the left
              </div>
            )}
            {tableRows(tables).map((row, ri) => {
              const rowTop = row[0].i === 0 ? 16 : Math.max(16, mm2px(row[0].t.gapBefore ?? 4))
              return (
            <div key={`row${ri}`} style={{ display: 'flex', alignItems: 'flex-start', margin: `${rowTop}px 0 22px` }}>
            {row.map(({ t: tb, i: ti }, rk) => {
              const selected = sel.kind === 'table' && sel.idx === ti
              const tW = tableWidth(tb)
              return (
            <div key={tb.id || ti}
              onDragOver={e => { if (e.dataTransfer.types.includes('text/css-table')) { e.preventDefault(); setDragOver(`t${ti}`) } }}
              onDragLeave={() => setDragOver(null)}
              onDrop={e => { const from = e.dataTransfer.getData('text/css-table'); setDragOver(null); if (from !== '') moveTableTo(Number(from), ti) }}
              style={{ position: 'relative', flex: '0 0 auto', marginLeft: mm2px(rk ? (tb.gapLeft ?? 4) : (tb.x ?? 0)),
                       boxShadow: dragOver === `t${ti}` ? '0 -3px 0 #2563eb' : undefined }}>
              <div draggable title="Drag to move this table up / down"
                onDragStart={e => { e.dataTransfer.setData('text/css-table', String(ti)); e.dataTransfer.effectAllowed = 'move' }}
                style={{ ...S.bandLabel, color: selected ? '#2563eb' : '#9ca3af', cursor: 'grab', userSelect: 'none', whiteSpace: 'nowrap' }}>⠿ TABLE {ti + 1} · {tb.kind === 'layout' ? 'layout' : tb.dc} · {tW} mm
                {(tb.placement ?? 'body') !== 'body' && <span style={{ marginLeft: 6, padding: '0 5px', borderRadius: 3, background: '#fef3c7', color: '#92400e' }}>
                  prints in FOOTER {tb.placement === 'footerAbove' ? '↑ above fields' : tb.placement === 'footerSide' ? '→ beside fields' : tb.placement === 'footerAt' ? `at X ${tb.footerX ?? 0}, Y ${tb.footerY ?? 0} (drag it there)` : '↓ below fields'}</span>}</div>
              <div onMouseDown={e => { e.stopPropagation(); setTIdx(ti); setSel({ kind: 'table', idx: ti }) }}
                style={{ width: mm2px(tW), position: 'relative', outline: selected ? '2px solid #2563eb' : '1px dashed #d1d5db', cursor: 'pointer' }}>
                {/* right edge: drag to change the table width */}
                <span title={`${tW} mm — drag to change the table width`}
                  onMouseDown={e => {
                    e.preventDefault(); e.stopPropagation()
                    setTIdx(ti); setSel({ kind: 'table', idx: ti })
                    tblResize.current = { ti, x0: e.clientX, w0: tW, max: maxTableWidth(ti) }
                    document.body.style.cursor = 'ew-resize'
                  }}
                  style={{ position: 'absolute', top: 0, right: -5, width: 10, height: '100%', cursor: 'ew-resize', zIndex: 4,
                           background: selected ? 'linear-gradient(90deg,transparent 3px,#2563eb 3px,#2563eb 7px,transparent 7px)' : 'transparent' }} />
                {/* left edge: drag to move where the table starts (X from the margin, or the gap to the
                    table on its left) — the right edge stays where it is */}
                <span title={`${rk ? 'Gap' : 'X'} ${rk ? (tb.gapLeft ?? 4) : (tb.x ?? 0)} mm — drag to move the left edge`}
                  onMouseDown={e => {
                    e.preventDefault(); e.stopPropagation()
                    setTIdx(ti); setSel({ kind: 'table', idx: ti })
                    tblResize.current = { ti, x0: e.clientX, w0: tW, max: maxTableWidth(ti), edge: 'left', lead0: leadOf(tb) }
                    document.body.style.cursor = 'ew-resize'
                  }}
                  style={{ position: 'absolute', top: 0, left: -5, width: 10, height: '100%', cursor: 'ew-resize', zIndex: 4,
                           background: selected ? 'linear-gradient(90deg,transparent 3px,#2563eb 3px,#2563eb 7px,transparent 7px)' : 'transparent' }} />
                {tb.title && (() => {
                  const b = tb.titleBorder || 'none', bc = tb.titleBorderColor || '#000', line = `1px solid ${bc}`
                  const boxed = b !== 'none' || !!tb.titleBg
                  return (
                    <div style={{ fontFamily: design.fontFamily, fontWeight: tb.titleBold === false ? 400 : 700,
                                  fontStyle: tb.titleItalic ? 'italic' : undefined, textDecoration: tb.titleUnderline ? 'underline' : undefined,
                                  textAlign: tb.titleAlign || 'left', color: tb.titleColor, background: tb.titleBg,
                                  border: b === 'all' ? line : undefined, borderBottom: b === 'all' ? 'none' : b === 'bottom' || b === 'topBottom' ? line : undefined,
                                  borderTop: b === 'topBottom' ? line : undefined,
                                  padding: boxed ? '2px 4px' : undefined, marginBottom: boxed ? 0 : 3,
                                  fontSize: `${(tb.titleFontSize || (tb.fontSize || design.fontSize) + 1) * zoom}pt` }}>{tb.title}</div>
                  )
                })()}
                {tb.kind === 'layout' && tb.layout ? (() => {
                  const gkey = `tbl:${tb.id ?? ti}`, tg = { ti }
                  const ls = tb.layout.style || {}
                  return (
                    <div style={{ fontFamily: design.fontFamily, fontSize: `${(ls.fontSize ?? tb.fontSize ?? design.fontSize) * zoom}pt`, color: ls.color || '#000',
                                  fontWeight: ls.bold ? 700 : 400, lineHeight: 1.2 }}>
                      <GridCanvas g={tb.layout} gkey={gkey} zoom={zoom} gridCell={gridCell} editCell={editCell} rowPx={mm2px(tb.rowHeight || 6)}
                        onPick={(r, c) => setGridCell({ id: gkey, r, c })}
                        onEdit={(r, c) => setEditCell({ id: gkey, r, c })}
                        onText={(r, c, v) => { setGridText(tg, r, c, () => v); setEditCell(null) }}
                        onDropField={(r, c, name) => { setTIdx(ti); setSel({ kind: 'table', idx: ti }); dropIntoCell(tg, r, c, name) }} />
                    </div>
                  )
                })() : tb.kind === 'crosstab' && tb.crosstab ? (() => {
                  const x = tb.crosstab, nv = Math.max(1, x.values.length)
                  const c = (w: number, st: any = {}, txt: any = '', key?: string | number) => <div key={key} style={{ width: mm2px(w), flexShrink: 0, borderRight: '1px solid #9ca3af', padding: '1px 3px', fontSize: `${(tb.fontSize || 9) * zoom}pt`, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', ...st }}>{txt}</div>
                  const hd = { background: tb.headerBg || '#eee', fontWeight: 700, textAlign: 'center' as const }
                  const sample = ['{col 1}', '{col 2}', '{col 3}']
                  const capW = nv > 1 ? (x.captionWidth || 22) : 0
                  return (
                    <div style={{ border: '1px solid #9ca3af', display: 'inline-block', background: '#fff' }}>
                      <div style={{ display: 'flex', borderBottom: '1px solid #9ca3af' }}>
                        {x.rowFields.map((f, fi) => c(f.width || 25, hd, f.caption || f.field, `rf${fi}`))}
                        {capW ? c(capW, hd) : null}
                        {sample.map((s, si) => c(x.cellWidth || 12, hd, x.colField ? s.replace('col', x.colField) : '—', `hc${si}`))}
                        {x.rowTotals && c(x.totalWidth || 16, hd, x.totalCaption || 'Total')}
                      </div>
                      {Array.from({ length: nv }, (_, vi) => (
                        <div key={vi} style={{ display: 'flex', borderBottom: '1px solid #e5e7eb' }}>
                          {x.rowFields.map((f, fi) => c(f.width || 25, { color: '#6b7280' }, vi === 0 ? `{${f.field}}` : '', `rf${fi}`))}
                          {capW ? c(capW, { textAlign: 'center' }, x.values[vi]?.caption) : null}
                          {sample.map((_, k) => c(x.cellWidth || 12, { textAlign: 'right', color: '#6b7280' }, x.values[vi] ? `${x.values[vi].agg}` : 'count', `vc${k}`))}
                          {x.rowTotals && c(x.totalWidth || 16, { textAlign: 'right', fontWeight: 700, color: '#6b7280' }, 'Σ')}
                        </div>
                      ))}
                      {x.colTotals && <div style={{ display: 'flex', background: tb.headerBg || '#eee' }}>
                        {c(x.rowFields.reduce((s, f) => s + (f.width || 25), 0), { fontWeight: 700, textAlign: 'center' }, x.grandCaption || 'Grand Total')}
                        {capW ? c(capW) : null}{sample.map((_, k) => c(x.cellWidth || 12, { textAlign: 'right' }, 'Σ', `gc${k}`))}{x.rowTotals && c(x.totalWidth || 16, { textAlign: 'right' }, 'Σ')}
                      </div>}
                    </div>
                  )
                })() : tb.columns.length ? (() => {
                  const t = tb
                  const serialW = t.showSerial ? 10 : 0
                  const sum = t.columns.reduce((s, c) => s + (c.width || 20), 0) + serialW
                  const k = tW / (sum || 1)
                  const cell = (w: number, extra: React.CSSProperties = {}): React.CSSProperties => ({
                    width: mm2px(w * k), flexShrink: 0, padding: '2px 4px', boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                    borderRight: t.borders === 'all' ? '1px solid #000' : undefined, ...extra,
                  })
                  const rowBase: React.CSSProperties = { display: 'flex', fontSize: `${t.fontSize * zoom}pt`, fontFamily: design.fontFamily, borderLeft: t.borders === 'all' ? '1px solid #000' : undefined }
                  const rowBorder = t.borders === 'none' ? undefined : t.borders === 'all' ? '1px solid #000' : '1px solid #999'
                  return (
                    <div>
                      <div style={{ ...rowBase, background: t.headerBg, color: t.headerColor, fontWeight: t.headerBold ? 700 : 400, borderTop: t.borders === 'all' ? '1px solid #000' : undefined, borderBottom: rowBorder }}>
                        {t.showSerial && <div style={cell(serialW, { textAlign: 'center' })}>{t.serialCaption}</div>}
                        {t.columns.map((c, ci) => (
                          <div key={c.field} draggable
                            title="Drag to reorder · drag the right edge to resize"
                            onDragStart={e => {
                              // a press on the resize handle must not start a column drag
                              if (colResize.current) { e.preventDefault(); return }
                              e.stopPropagation(); e.dataTransfer.setData('text/css-col', `${ti}:${ci}`); e.dataTransfer.effectAllowed = 'move'
                            }}
                            onDragOver={e => { if (e.dataTransfer.types.includes('text/css-col')) { e.preventDefault(); e.stopPropagation(); setDragOver(`c${ti}:${ci}`) } }}
                            onDragLeave={() => setDragOver(null)}
                            onDrop={e => {
                              e.stopPropagation(); setDragOver(null)
                              const [fti, fci] = e.dataTransfer.getData('text/css-col').split(':').map(Number)
                              if (fti === ti) moveColumn(ti, fci, ci)
                            }}
                            style={cell(c.width, { textAlign: ((c.headerAlign as any) === 'value' ? c.align : (c.headerAlign || 'center')) as any, position: 'relative', cursor: 'grab',
                              boxShadow: dragOver === `c${ti}:${ci}` ? 'inset 3px 0 0 #2563eb' : undefined })}>
                            {c.caption}
                            {ci < t.columns.length - 1 && (
                              <span
                                onMouseDown={e => {
                                  e.preventDefault(); e.stopPropagation()
                                  setTIdx(ti); setSel({ kind: 'table', idx: ti })
                                  colResize.current = { ti, ci, x0: e.clientX, w1: c.width || 20, w2: t.columns[ci + 1].width || 20, pxPerUnit: mm2px(1) * k }
                                  document.body.style.cursor = 'col-resize'
                                }}
                                onDragStart={e => e.preventDefault()}
                                title={`${c.width} mm — drag to resize`}
                                style={{ position: 'absolute', top: 0, right: 0, width: 7, height: '100%', cursor: 'col-resize', zIndex: 3,
                                         background: colResize.current?.ti === ti && colResize.current?.ci === ci ? 'rgba(37,99,235,.35)' : 'transparent' }} />
                            )}
                          </div>
                        ))}
                      </div>
                      {[1, 2, 3].map(i => (
                        <div key={i} style={{ ...rowBase, borderBottom: rowBorder, minHeight: mm2px(t.rowHeight), color: '#6b7280' }}>
                          {t.showSerial && <div style={cell(serialW, { textAlign: 'center' })}>{i}</div>}
                          {t.columns.map(c => <div key={c.field} style={cell(c.width, { textAlign: c.align })}>
                            {c.expr !== undefined ? <span style={{ color: '#7c3aed' }}>{`= ${c.expr || '?'}`}</span> : c.stackSep ? `{${c.field}} · split ${c.stackSep}` : `{${c.field}}`}
                            {(c.stackFields || []).map(f => <div key={f} style={{ fontSize: '88%', color: '#9ca3af' }}>{`{${f}}`}</div>)}
                          </div>)}
                        </div>
                      ))}
                      {t.showTotals && t.columns.some(c => c.total) && (
                        <div style={{ ...rowBase, background: t.headerBg, color: t.headerColor, fontWeight: 700, borderBottom: rowBorder }}>
                          {t.showSerial && <div style={cell(serialW)} />}
                          {t.columns.map((c, i) => <div key={c.field} style={cell(c.width, { textAlign: c.total ? c.align : 'right' })}>
                            {c.total ? 'Σ' : i === t.columns.findIndex(x => x.total) - 1 ? t.totalLabel : ''}</div>)}
                        </div>
                      )}
                    </div>
                  )
                })() : (
                  <div style={{ padding: 14, fontSize: 12, color: '#9ca3af', textAlign: 'center' }}>
                    Tick columns on the left
                  </div>
                )}
              </div>
            </div>
              )
            })}
            </div>
              )
            })}

            {bandBlock('footer', 'FOOTER')}
            </>}
          </div>
        </div>

        {/* ── Right: properties ──────────────────────────────────────────── */}
        <div style={S.right}>
          {sel.kind === 'el' && selEl && selIds.length > 1 ? (
            <GroupProps count={selIds.length} els={groupEls} primary={selEl} onAlign={alignGroup}
              onStyle={p => updateEls(sel.band, selIds, e => (e.type === 'text' || e.type === 'field') ? { style: { ...(e.style || {}), ...p } } : {})}
              onLabelStyle={p => updateEls(sel.band, selIds, e => e.type === 'field' ? ({ labelStyle: { ...((e as any).labelStyle || {}), ...p } } as any) : {})}
              onDelete={deleteSel} onDuplicate={duplicateSel} onClear={() => setMulti([])} />
          ) : sel.kind === 'el' && selEl ? (
            <ElementProps el={selEl} fieldCaption={fieldCaption} allHeaderFields={allHeaderFields} queryNames={queries.map(q => q.name)}
              gridCell={gridCell?.id === selEl.id ? gridCell : null} onGridCell={setGridCell} fieldToken={fieldToken}
              bandSize={{ w: bandW(sel.band), h: design[sel.band].height }}
              onChange={(p) => updateEl(sel.band, selEl.id, p)}
              onDelete={deleteSel} onDuplicate={duplicateSel}
              onUpload={() => pickImage(sel.band, selEl.id)} />
          ) : sel.kind === 'query' && queries[sel.idx] ? (() => {
            const qi = sel.idx, q = queries[qi], params = sqlParamNames(q.sql), res = sqlResults[q.name]
            const headerNames = new Set(allHeaderFields.map((f: any) => f.name))
            return (
            <div>
              <div style={{ ...S.sectionTitle, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                SQL — {q.name}
                <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => removeQuery(qi)} title="Remove SQL">🗑</button>
              </div>
              <Row label="Name (use as {{name.column}} or table sql:name)">
                {/* renamed on Enter / leaving the box, never to another SQL's name: renaming per keystroke
                    moved tables between queries (q12 → "q1" → q13 took q1's tables along) */}
                <CommitInput value={q.name} style={S.input} title="Enter to rename"
                  commit={raw => {
                    const v = raw.replace(/[^A-Za-z0-9_]/g, '').replace(/^\d+/, '')
                    if (!v) return 'Name: letters, digits and _ (not starting with a digit)'
                    if (queries.some((x, i) => i !== qi && x.name === v)) return `Another SQL is already named "${v}"`
                    const old = q.name
                    if (v === old) return
                    updateDesign(d => ({ ...d,
                      queries: (d.queries ?? []).map((x, i) => i === qi ? { ...x, name: v } : x),
                      tables: (d.tables ?? []).map(tb => tb.dc === `sql:${old}` ? { ...tb, dc: `sql:${v}` } : tb),
                      // labels mode: the label source follows the rename too
                      labelSheet: d.labelSheet?.source === `sql:${old}` ? { ...d.labelSheet, source: `sql:${v}` } : d.labelSheet }))
                    setSqlResults(r => { const { [old]: prev, ...rest } = r; return prev ? { ...rest, [v]: prev } : rest })
                  }} />
              </Row>
              {headerNames.has(q.name) && <div style={{ color: '#b45309', fontSize: 11, marginTop: -4, marginBottom: 8 }}>A form field has the same name — the SQL result will hide it in prints.</div>}
              <Row label="SELECT (parameters: :recordid or any form field, e.g. :docid, :ename)">
                <textarea value={q.sql} rows={12} spellCheck={false} wrap="off"
                  onChange={e => updateQuery(qi, { sql: e.target.value })}
                  onKeyDown={e => {                       // Tab inserts 2 spaces instead of leaving the box
                    if (e.key !== 'Tab') return
                    e.preventDefault()
                    const ta = e.currentTarget, a = ta.selectionStart, b = ta.selectionEnd
                    updateQuery(qi, { sql: q.sql.slice(0, a) + '  ' + q.sql.slice(b) })
                    requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = a + 2 })
                  }}
                  style={{ ...S.input, fontFamily: 'monospace', fontSize: 12, resize: 'vertical', lineHeight: 1.4,
                           whiteSpace: 'pre', overflow: 'auto', minHeight: 140, maxHeight: '60vh', background: '#ffffff', color: '#111827' }} />
              </Row>
              {params.length > 0 && (
                <>
                  <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4, lineHeight: 1.5 }}>
                    Test values (designer only). At print time each :param takes the record's value —
                    :recordid = record id; a list field sends its <b>id</b> first, and its <b>text</b> if that returns no rows.
                  </div>
                  {params.map(p => (
                    <div key={p} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontFamily: 'monospace', fontSize: 12, width: 90, flexShrink: 0, color: '#374151' }}>:{p}</span>
                      <input value={q.sample?.[p] ?? ''} placeholder={p.toLowerCase() === 'recordid' ? 'record id' : /date|_dt$/i.test(p) ? 'dd-mm-yyyy' : 'value'}
                        onChange={e => updateQuery(qi, { sample: { ...(q.sample ?? {}), [p]: e.target.value } })} style={S.input} />
                    </div>
                  ))}
                </>
              )}
              <button style={{ ...S.primary, marginTop: 6 }} disabled={sqlBusy} onClick={() => testQuery(q)}>{sqlBusy ? 'Running…' : '▶ Test'}</button>
              {sqlError && <div style={{ color: '#b91c1c', fontSize: 12, marginTop: 8, whiteSpace: 'pre-wrap' }}>{sqlError}</div>}
              {res && res.cols.length > 0 && (
                <>
                  <div style={{ ...S.sectionTitle, marginTop: 14 }}>Columns <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>(click = add to {activeBand})</span></div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
                    {res.cols.map(c => (
                      <button key={c} style={{ ...S.mini, fontFamily: 'monospace' }} title={`Adds {{${q.name}.${c}}}`} onClick={() => insertQueryField(q, c, qi)}>{c}</button>
                    ))}
                  </div>
                  <button style={S.btn} onClick={() => addQueryAsTable(q)}>＋ Add all rows as a table</button>
                  <div style={{ fontSize: 11, color: '#6b7280', margin: '10px 0 4px' }}>{res.rows.length} row(s){res.rows.length > 5 ? ' — first 5' : ''}</div>
                  <div style={{ overflowX: 'auto', border: '1px solid #e5e7eb', borderRadius: 6 }}>
                    <table style={{ borderCollapse: 'collapse', fontSize: 11 }}>
                      <thead><tr>{res.cols.map(c => <th key={c} style={{ padding: '3px 6px', background: '#f3f4f6', textAlign: 'left', whiteSpace: 'nowrap' }}>{c}</th>)}</tr></thead>
                      <tbody>{res.rows.slice(0, 5).map((r, i) => <tr key={i}>{res.cols.map(c => <td key={c} style={{ padding: '3px 6px', borderTop: '1px solid #f3f4f6', whiteSpace: 'nowrap' }}>{String(r?.[c] ?? '')}</td>)}</tr>)}</tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
            )
          })() : sel.kind === 'table' && t ? (
            <div>
              <div style={{ ...S.sectionTitle, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                Table {tI + 1} — {t.kind === 'layout' ? 'Layout table' : t.dc}
                <span style={{ display: 'flex', gap: 4 }}>
                  <button style={S.mini} onClick={() => moveTable(tI, -1)} title="Move up" disabled={tI === 0}>▲</button>
                  <button style={S.mini} onClick={() => moveTable(tI, 1)} title="Move down" disabled={tI >= tables.length - 1}>▼</button>
                  <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => removeTable(tI)} title="Remove table">🗑</button>
                </span>
              </div>
              {t.kind !== 'layout' && <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                <Toggle on={t.kind !== 'crosstab'} label="List" onClick={() => updateTable(x => ({ ...x, kind: 'list' }))} />
                <Toggle on={t.kind === 'crosstab'} label="Cross-tab (matrix)" onClick={() => updateTable(x => ({ ...x, kind: 'crosstab', crosstab: x.crosstab ?? defaultCrossTab(tableDoc?.fields ?? []) }))} />
              </div>}
              <Row label="Print in">
                <select value={t.placement ?? 'body'} onChange={e => updateTable(x => ({ ...x, placement: e.target.value as any }))} style={S.input}>
                  <option value="body">Body (between header and footer)</option>
                  <option value="footerAbove">Footer — above the footer fields</option>
                  <option value="footerBelow">Footer — below the footer fields</option>
                  <option value="footerSide">Footer — beside the footer fields (one row)</option>
                  <option value="footerAt">Footer — at a position (X, Y) — drag it in the footer</option>
                </select>
              </Row>
              {t.placement === 'footerAt' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: 6, alignItems: 'center', margin: '-2px 0 8px' }}>
                  <span style={{ fontSize: 11, color: '#6b7280' }}>X mm</span>
                  <Num value={t.footerX ?? 0} onChange={v => updateTable(x => ({ ...x, footerX: clamp(v, 0, dims.contentW - 10) }))} />
                  <span style={{ fontSize: 11, color: '#6b7280' }}>Y mm</span>
                  <Num value={t.footerY ?? 0} onChange={v => updateTable(x => ({ ...x, footerY: clamp(v, 0, Math.max(0, design.footer.height - 2)) }))} />
                </div>
              )}
              {t.placement === 'footerSide' && (() => {
                const els = design.footer.elements
                const minX = els.length ? Math.min(...els.map(e => e.x)) : dims.contentW
                const maxX = els.length ? Math.max(...els.map(e => e.x + e.w)) : 0
                return Math.max(minX, dims.contentW - maxX) < 20 ? (
                  <div style={{ fontSize: 11, color: '#b91c1c', background: '#fef2f2', borderRadius: 4, padding: '6px 8px', margin: '-4px 0 8px', lineHeight: 1.5 }}>
                    The footer fields/lines use the full width ({minX.toFixed(0)}–{maxX.toFixed(0)} mm), so there is no free side for this table.{' '}
                    <button style={{ ...S.mini, color: '#15803d' }} onClick={() => updateTable(x => ({ ...x, placement: 'footerAt', footerX: 0, footerY: 0, width: x.width || 90 }))}>Place it at X, Y instead</button>
                  </div>
                ) : null
              })()}
              {t.placement === 'footerSide' && (
                <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5, margin: '-4px 0 8px' }}>
                  One row: footer fields on the left (they take the width up to their right-most element), then every
                  “beside” table in order. Set each table's width (or drag its edge) so they fit; Space on the left = gap.
                </div>
              )}
              {(t.placement ?? 'body') !== 'body' && (
                <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5, margin: '-4px 0 8px' }}>
                  Prints with the footer{design.footer.repeat ? ' — on every page (footer repeats)' : ' — once, after the body tables'}.
                  Its height is added to the footer's.
                </div>
              )}
              <Row label="Title above the table ({{field}} allowed)">
                <input value={t.title ?? ''} onChange={e => updateTable(x => ({ ...x, title: e.target.value }))} style={S.input} placeholder="e.g. STYLEWISE ORDER QTY DETAILS" />
              </Row>
              {t.title?.trim() ? (
                <div style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: '6px 8px', marginBottom: 8 }}>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
                    <Num value={t.titleFontSize ?? ((t.fontSize || design.fontSize) + 1)} onChange={v => updateTable(x => ({ ...x, titleFontSize: v }))} title="Title font size (pt)" />
                    <Toggle on={t.titleBold !== false} label="B" onClick={() => updateTable(x => ({ ...x, titleBold: x.titleBold === false }))} bold />
                    <Toggle on={!!t.titleItalic} label="I" onClick={() => updateTable(x => ({ ...x, titleItalic: !x.titleItalic }))} italic />
                    <Toggle on={!!t.titleUnderline} label="U" onClick={() => updateTable(x => ({ ...x, titleUnderline: !x.titleUnderline }))} underline />
                    <input type="color" value={t.titleColor || '#000000'} onChange={e => updateTable(x => ({ ...x, titleColor: e.target.value }))} style={S.color} title="Title text colour" />
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, color: '#6b7280', minWidth: 44 }}>Align</span>
                    {(['left', 'center', 'right'] as Align[]).map(a =>
                      <Toggle key={a} on={(t.titleAlign || 'left') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => updateTable(x => ({ ...x, titleAlign: a }))} />)}
                    <span style={{ fontSize: 11, color: '#6b7280', marginLeft: 6 }}>Fill</span>
                    <input type="color" value={t.titleBg || '#ffffff'} onChange={e => updateTable(x => ({ ...x, titleBg: e.target.value }))} style={S.color} title="Title background" />
                    {t.titleBg && <button style={S.mini} onClick={() => updateTable(x => ({ ...x, titleBg: undefined }))} title="No fill">∅</button>}
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#6b7280', minWidth: 44 }}>Border</span>
                    <select value={t.titleBorder || 'none'} onChange={e => updateTable(x => ({ ...x, titleBorder: e.target.value as any }))}
                      style={{ ...S.input, background: '#ffffff', color: '#111827' }}>
                      <option value="none">None</option><option value="all">Box (joins the table)</option>
                      <option value="bottom">Line below</option><option value="topBottom">Lines above &amp; below</option>
                    </select>
                    {(t.titleBorder ?? 'none') !== 'none' && <input type="color" value={t.titleBorderColor || '#000000'} onChange={e => updateTable(x => ({ ...x, titleBorderColor: e.target.value }))} style={S.color} title="Border colour" />}
                  </div>
                </div>
              ) : null}
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 8 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 3 }}>Table width (mm) — or drag its right edge</div>
                  <Num value={tableWidth(t)} onChange={v => updateTable(x => ({ ...x, width: clamp(v, 20, maxTableWidth(tI)) }))} />
                </div>
                <button style={S.mini} title="Full width (or all the room left in its row)" onClick={() => updateTable(x => ({ ...x, width: maxTableWidth(tI) }))}>↔ Fill</button>
              </div>
              {/* where the table starts: X from the left margin (first table of a row); the width shrinks
                  when needed so the table stays on the page — also set by dragging the table's left edge */}
              {!t.sameRow && (t.placement ?? 'body') !== 'footerAt' && (t.placement ?? 'body') !== 'footerSide' && (
                <Row label="X from left margin (mm)">
                  <Num value={t.x ?? 0} onChange={v => updateTable(x => {
                    const cw = dims?.contentW ?? 190
                    const nx = clamp(snap(v), 0, cw - 20)
                    const w = Math.min(x.width || cw, +(cw - nx).toFixed(1))
                    return { ...x, x: nx || undefined, width: w >= cw ? undefined : w }
                  })} />
                </Row>
              )}
              {/* only beside a table printed in the same place (body / footer …) — see tableRows() */}
              {tI > 0 && (tables[tI - 1]?.placement ?? 'body') === (t.placement ?? 'body') && (
                <div style={{ marginBottom: 8 }}>
                  <Check label="Beside the previous table (same row)" v={!!t.sameRow} on={v => setSameRow(tI, v)} />
                  {t.sameRow && (
                    <Row label="Space on the left (mm)"><Num value={t.gapLeft ?? 4} onChange={v => updateTable(x => ({ ...x, gapLeft: Math.max(0, v) }))} /></Row>
                  )}
                </div>
              )}
              {/* default as printed: 1 mm above the first table, 4 mm above the others */}
              {!t.sameRow && <Row label="Space above (mm)"><Num value={t.gapBefore ?? (tI === 0 ? 1 : 4)} onChange={v => updateTable(x => ({ ...x, gapBefore: Math.max(0, v) }))} /></Row>}
              {tI > 0 && !t.sameRow && (t.placement ?? 'body') === 'body' && (
                <div style={{ marginBottom: 8 }} title="The table (and everything after it) starts on a new page — e.g. a new section of a multi-page document">
                  <Check label="Start a new page before this table" v={!!t.pageBreakBefore} on={v => updateTable(x => ({ ...x, pageBreakBefore: v }))} />
                </div>
              )}
              {t.kind === 'layout' && t.layout ? (<>
              <Row label="Row height (mm, minimum — grows with the text)"><Num value={t.rowHeight} onChange={v => updateTable(x => ({ ...x, rowHeight: Math.max(2, v) }))} /></Row>
              <div style={{ ...S.sectionTitle, marginTop: 10 }}>Layout table</div>
              <GridProps g={t.layout} gkey={`tbl:${t.id ?? tI}`} width={tableWidth(t)}
                onChange={p => updateTable(x => ({ ...x, layout: { ...x.layout!, ...p } }))}
                gridCell={gridCell} onGridCell={setGridCell} fieldToken={fieldToken} allHeaderFields={allHeaderFields} />
              </>) : (<>
              <Row label="Borders">
                <select value={t.borders} onChange={e => updateTable(x => ({ ...x, borders: e.target.value as any }))} style={S.input}>
                  <option value="all">All</option><option value="rows">Rows only</option><option value="none">None</option>
                </select>
              </Row>
              <Row label="Font size (pt)"><Num value={t.fontSize} onChange={v => updateTable(x => ({ ...x, fontSize: v }))} /></Row>
              <Row label="Row height (mm)"><Num value={t.rowHeight} onChange={v => updateTable(x => ({ ...x, rowHeight: v }))} /></Row>
              {t.kind === 'crosstab' && t.crosstab ? (
                <CrossTabProps x={t.crosstab} fields={(tableDoc?.fields ?? []).filter((f: any) => f.name && f.name !== 'recid')}
                  hideWhenEmpty={t.hideWhenEmpty !== false} onHide={v => updateTable(tb => ({ ...tb, hideWhenEmpty: v }))}
                  onChange={p => updateTable(tb => ({ ...tb, crosstab: { ...tb.crosstab!, ...p } }))} />
              ) : (<>
              <div style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: '8px 8px 4px', marginBottom: 8 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 11, color: '#6b7280', flex: 1 }}>Rows per page <span style={{ color: '#9ca3af' }}>(0 = as many as fit)</span></span>
                  <div style={{ width: 70 }}><Num value={t.rowsPerPage ?? 0} onChange={v => updateTable(x => ({ ...x, rowsPerPage: Math.max(0, Math.min(500, Math.round(v))) }))} /></div>
                </div>
                {(t.rowsPerPage ?? 0) > 0 && (
                  <>
                    <Check label="Fill the last page with blank rows" v={!!t.fillBlankRows} on={v => updateTable(x => ({ ...x, fillBlankRows: v }))} />
                    {t.fillBlankRows && (
                      <Row label="Lines in the blank rows">
                        <select value={t.blankRowLines ?? 'columns'} onChange={e => updateTable(x => ({ ...x, blankRowLines: e.target.value as any }))} style={S.input}>
                          <option value="columns">Column lines only (no row lines)</option>
                          <option value="all">All lines (like the data rows)</option>
                          <option value="none">No lines (empty space)</option>
                        </select>
                      </Row>
                    )}
                    {t.showTotals && t.columns.some(c => c.total) && (
                      <>
                        <Check label="Total at the end of every page" v={!!t.pageTotals} on={v => updateTable(x => ({ ...x, pageTotals: v }))} />
                        {t.pageTotals && <Row label="Page total label"><input value={t.pageTotalLabel ?? 'Page Total'} onChange={e => updateTable(x => ({ ...x, pageTotalLabel: e.target.value }))} style={S.input} /></Row>}
                      </>
                    )}
                    {(() => {
                      // Height check: header band + (title) + column header + N rows (+ totals) + footer on the last page
                      const ptToMm = 0.3528
                      const colHead = Math.max(5, (t.fontSize || design.fontSize) * ptToMm * 1.9)
                      const titleH = t.title ? ((t.titleFontSize || (t.fontSize || design.fontSize) + 1) * ptToMm * 1.6 + 1) : 0
                      const totalsH = t.showTotals && t.columns.some(c => c.total) ? t.rowHeight + (t.pageTotals ? t.rowHeight : 0) : 0
                      const gap = t.gapBefore ?? (tI === 0 ? 1 : 4)   // the set value wins, as when printing
                      const fixed = design.header.height + gap + titleH + colHead + totalsH + design.footer.height + 1
                      const free = dims.contentH - fixed
                      const maxRows = Math.max(1, Math.floor(free / (t.rowHeight || 6)))
                      const need = fixed + (t.rowsPerPage ?? 0) * (t.rowHeight || 6)
                      const over = need - dims.contentH
                      if (over <= 0) return (
                        <div style={{ fontSize: 11, color: '#15803d', lineHeight: 1.4, marginTop: 2 }}>
                          ✓ Fits: {t.rowsPerPage} rows × {t.rowHeight} mm = {+((t.rowsPerPage ?? 0) * t.rowHeight).toFixed(1)} mm of {free.toFixed(0)} mm free (max {maxRows} rows).
                        </div>
                      )
                      const fitRowH = Math.floor((free / (t.rowsPerPage || 1)) * 2) / 2
                      return (
                        <div style={{ fontSize: 11, color: '#b91c1c', lineHeight: 1.5, marginTop: 4, background: '#fef2f2', borderRadius: 4, padding: '6px 8px' }}>
                          Too tall by ≈{over.toFixed(0)} mm — the page will spill onto an extra page.
                          <br />Page {dims.contentH.toFixed(0)} mm = header {design.header.height} + table head ≈{colHead.toFixed(0)}{titleH ? ` + title ≈${titleH.toFixed(0)}` : ''}{totalsH ? ` + totals ${totalsH}` : ''} + footer {design.footer.height} + rows.
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                            <button style={{ ...S.mini, color: '#15803d' }} onClick={() => updateTable(x => ({ ...x, rowsPerPage: maxRows }))}>Use {maxRows} rows</button>
                            {fitRowH >= 4 && <button style={{ ...S.mini, color: '#15803d' }} onClick={() => updateTable(x => ({ ...x, rowHeight: fitRowH }))}>Use row height {fitRowH} mm</button>}
                          </div>
                        </div>
                      )
                    })()}
                  </>
                )}
              </div>
              <Row label="Header colour">
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="color" value={t.headerBg} onChange={e => updateTable(x => ({ ...x, headerBg: e.target.value }))} style={S.color} title="Background" />
                  <input type="color" value={t.headerColor} onChange={e => updateTable(x => ({ ...x, headerColor: e.target.value }))} style={S.color} title="Text" />
                  <Check label="Bold" v={t.headerBold} on={v => updateTable(x => ({ ...x, headerBold: v }))} />
                </div>
              </Row>
              <Check label="Serial no. column" v={t.showSerial} on={v => updateTable(x => ({ ...x, showSerial: v }))} />
              <Check label="Totals row" v={t.showTotals} on={v => updateTable(x => ({ ...x, showTotals: v }))} />
              <Check label="Skip empty rows" v={t.skipEmptyRows} on={v => updateTable(x => ({ ...x, skipEmptyRows: v }))} />
              <Check label="Hide the whole table when it has no records" v={t.hideWhenEmpty !== false} on={v => updateTable(x => ({ ...x, hideWhenEmpty: v }))} />
              {t.showTotals && <Row label="Total label"><input value={t.totalLabel} onChange={e => updateTable(x => ({ ...x, totalLabel: e.target.value }))} style={S.input} /></Row>}

              {/* Group by a column — header row with the value, total row "<label> : <value>" after each group */}
              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Group</div>
              <Row label="Group key column">
                <select value={t.groupKey ?? ''} onChange={e => updateTable(x => ({ ...x, groupKey: e.target.value || undefined }))} style={S.input}>
                  <option value="">— none —</option>
                  {((tableDoc?.fields?.length ? tableDoc.fields : t.columns.map(c => ({ name: c.field, caption: c.caption }))) as any[])
                    .filter((f: any) => f.name && f.name !== 'recid')
                    .map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name}</option>)}
                </select>
              </Row>
              {t.groupKey && <>
                <Check label="Group header row (key value)" v={t.groupHeader !== false} on={v => updateTable(x => ({ ...x, groupHeader: v }))} />
                {t.groupHeader !== false && <>
                  <Row label="Header align">
                    <select value={t.groupHeaderAlign ?? 'left'} onChange={e => updateTable(x => ({ ...x, groupHeaderAlign: e.target.value as Align }))} style={S.input}>
                      <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                    </select>
                  </Row>
                  <Row label="Header border">
                    <select value={t.groupHeaderBorder ?? 'table'} onChange={e => updateTable(x => ({ ...x, groupHeaderBorder: e.target.value as any }))} style={S.input}>
                      <option value="table">Same as table</option><option value="all">All sides</option><option value="bottom">Bottom only</option><option value="none">None</option>
                    </select>
                  </Row>
                  <Row label="Header style">
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <select value={t.groupHeaderStyle ?? 'bold'} onChange={e => updateTable(x => ({ ...x, groupHeaderStyle: e.target.value as any }))} style={S.input}>
                        <option value="normal">Normal</option><option value="bold">Bold</option><option value="italic">Italic</option><option value="bold italic">Bold Italic</option>
                      </select>
                      <Num value={t.groupHeaderFontSize ?? (t.fontSize || 9)} onChange={v => updateTable(x => ({ ...x, groupHeaderFontSize: v || undefined }))} title="Size (pt)" />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>pt</span>
                    </div>
                  </Row>
                  <Row label="Header colours">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="color" value={t.groupHeaderBg || '#f3f4f6'} onChange={e => updateTable(x => ({ ...x, groupHeaderBg: e.target.value }))} title="Background" style={{ width: 34, height: 26, padding: 1, border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', cursor: 'pointer' }} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Bg</span>
                      <input type="color" value={t.groupHeaderColor || '#000000'} onChange={e => updateTable(x => ({ ...x, groupHeaderColor: e.target.value }))} title="Text colour" style={{ width: 34, height: 26, padding: 1, border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', cursor: 'pointer' }} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Text</span>
                      {(t.groupHeaderBg || t.groupHeaderColor) && <button onClick={() => updateTable(x => ({ ...x, groupHeaderBg: undefined, groupHeaderColor: undefined }))} style={{ fontSize: 11, color: '#9ca3af', background: 'none', border: 'none', cursor: 'pointer' }}>reset</button>}
                    </div>
                  </Row>
                </>}
                <Check label="Group total row (key value + Σ columns)" v={t.groupFooter !== false} on={v => updateTable(x => ({ ...x, groupFooter: v }))} />
                {t.groupFooter !== false && <Row label="Group total label"><input value={t.groupTotalLabel ?? 'Total'} onChange={e => updateTable(x => ({ ...x, groupTotalLabel: e.target.value }))} style={S.input} /></Row>}
                <div style={{ fontSize: 10.5, color: '#9ca3af', margin: '2px 0 4px' }}>Rows are grouped as they come — sort the grid / SQL by this column. Σ columns are summed per group.</div>
              </>}

              <div style={{ ...S.sectionTitle, marginTop: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                Columns
                <span style={{ display: 'flex', gap: 4 }}>
                  <button style={{ ...S.btn, padding: '2px 8px', fontSize: 11 }} onClick={addExprCol} title="Calculated column, e.g. qty * rate">+ ƒx Expression</button>
                  <button key={fitFlash} className={fitFlash ? 'css-fit-flash' : undefined} style={{ ...S.btn, padding: '2px 8px', fontSize: 11 }} onClick={fitColumns}
                    title="Scale the column widths so they add up to the table width — the Width numbers then equal the printed mm">Fit to table</button>
                  <style>{'@keyframes cssFitFlash{0%{background:#2563eb;color:#fff}100%{background:#fff;color:inherit}}.css-fit-flash{animation:cssFitFlash .7s ease-out}'}</style>
                </span>
              </div>
              <Check label="Auto width — fit columns to the printed data" v={!!t.autoFit} on={v => updateTable(x => ({ ...x, autoFit: v || undefined }))} />
              <div style={{ fontSize: 10.5, color: '#9ca3af', margin: '-2px 0 8px', lineHeight: 1.4 }}>
                {t.autoFit ? 'On: column widths come from the data when printing (long text wide, short columns narrow; words never break). The Width (mm) values below are ignored.'
                  : 'Off: each column prints at its Width (mm), scaled to the table width. "Fit to table" makes those numbers add up to the table width.'}
              </div>
              {t.columns.map((c, i) => (
                <div key={c.field} style={{ border: '1px solid #e5e7eb', borderRadius: 6, padding: 8, marginBottom: 8, background: '#fff' }}>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, fontFamily: 'monospace', color: c.expr !== undefined ? '#7c3aed' : '#6b7280', flex: 1 }}>{c.expr !== undefined ? 'ƒx calculated' : c.field}</span>
                    <button style={S.mini} onClick={() => moveCol(i, -1)} title="Move left">◀</button>
                    <button style={S.mini} onClick={() => moveCol(i, 1)} title="Move right">▶</button>
                    <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => updateTable(x => ({ ...x, columns: x.columns.filter((_, j) => j !== i) }))} title="Remove">✕</button>
                  </div>
                  <input value={c.caption} onChange={e => updateCol(i, { caption: e.target.value })} style={{ ...S.input, marginBottom: 4 }} />
                  {c.expr !== undefined && (() => {
                    const ok = !c.expr.trim() || evalExpr(c.expr, () => 1) !== null
                    const fields = ((tableDoc?.fields?.length ? tableDoc.fields : []) as any[]).filter((f: any) => f.name && f.name !== 'recid')
                    return (
                      <div style={{ marginBottom: 4 }}>
                        <input value={c.expr} placeholder="e.g. qty * rate" spellCheck={false}
                          onChange={e => updateCol(i, { expr: e.target.value })} title="Expression"
                          style={{ ...S.input, fontFamily: 'monospace', fontSize: 12, background: '#ffffff', color: '#111827', borderColor: ok ? '#c4b5fd' : '#dc2626' }} />
                        <select value="" onChange={e => { const v = e.target.value; if (v) updateCol(i, { expr: `${c.expr}${c.expr && !/[\s(*/+\-%,]$/.test(c.expr) ? ' * ' : ''}${v}` }) }}
                          style={{ ...S.input, marginTop: 3, background: '#ffffff', color: '#111827' }} title="Add a column of the row">
                          <option value="">+ insert field…</option>
                          {fields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                          {t.columns.filter((x, j) => j < i && x.expr !== undefined).map(x => <option key={x.field} value={x.field}>ƒx {x.caption} ({x.field})</option>)}
                        </select>
                        <div style={{ fontSize: 10.5, color: ok ? '#9ca3af' : '#dc2626', marginTop: 2, lineHeight: 1.4 }}>
                          {ok ? <>+ − * / % ( ) · round(x, 2) · abs · min · max · iif(qty &gt; 0, amt / qty, 0) · header fields too</> : 'Check the expression'}
                        </div>
                      </div>
                    )
                  })()}
                  <div style={{ display: 'flex', gap: 4 }}>
                    {/* at least 1 mm: 0 printed as 20 mm (renderer: width || 20) */}
                    <Num value={c.width} onChange={v => updateCol(i, { width: Math.max(1, v) })} title="Width (mm)" />
                    <select value={c.align} onChange={e => updateCol(i, { align: e.target.value as Align })} style={S.input} title="Value align">
                      <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#6b7280', whiteSpace: 'nowrap', minWidth: 70 }}>Header align</span>
                    <select value={c.headerAlign ?? ''} onChange={e => updateCol(i, { headerAlign: (e.target.value || undefined) as any })} style={S.input} title="Column caption align">
                      <option value="">Center (default)</option><option value="left">Left</option><option value="right">Right</option><option value="value">Same as value</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#6b7280', whiteSpace: 'nowrap', minWidth: 70 }}
                      title="The same value on the rows that follow: print it on every row, merge them into one cell, or print it only once">Same values</span>
                    <select value={c.sameValue ?? ''} onChange={e => updateCol(i, { sameValue: (e.target.value || undefined) as any })} style={S.input}
                      title="Merge = one cell over the rows with the same value · No Repeat = value on the first row only. Rows should come sorted by this column.">
                      <option value="">Repeat (default)</option><option value="merge">Merge</option><option value="noRepeat">No Repeat</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                    <select value={c.format} onChange={e => updateCol(i, { format: e.target.value as ValueFormat })} style={S.input}>
                      {FORMATS.filter(f => f.v !== 'words').map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
                    </select>
                    <Check label="Σ" v={c.total} on={v => updateCol(i, { total: v })} />
                  </div>
                  {/* Stacked values: more fields shown under this value in the same cell */}
                  <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #e5e7eb' }}>
                    <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 3 }}>Stacked values (shown below in the same cell)</div>
                    {!!c.stackFields?.length && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 4 }}>
                        {c.stackFields.map(f => (
                          <span key={f} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, background: '#eef2ff', color: '#3730a3', border: '1px solid #c7d2fe', borderRadius: 10, padding: '1px 4px 1px 7px' }}>
                            {f}
                            <button onClick={() => updateCol(i, { stackFields: c.stackFields!.filter(x => x !== f).length ? c.stackFields!.filter(x => x !== f) : undefined })}
                              title="Remove" style={{ border: 'none', background: 'none', color: '#6366f1', cursor: 'pointer', fontSize: 11, padding: 0, lineHeight: 1 }}>✕</button>
                          </span>
                        ))}
                      </div>
                    )}
                    <select value="" onChange={e => { const v = e.target.value; if (v) updateCol(i, { stackFields: [...(c.stackFields || []), v] }) }}
                      style={{ ...S.input, background: '#ffffff', color: '#111827' }} title="Add a field under this value">
                      <option value="">+ add field…</option>
                      {((tableDoc?.fields?.length ? tableDoc.fields : t.columns.map(x => ({ name: x.field, caption: x.caption }))) as any[])
                        .filter((f: any) => f.name && f.name !== 'recid' && f.name !== c.field && !(c.stackFields || []).includes(f.name))
                        .map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                    </select>
                    <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                      <span style={{ fontSize: 11, color: '#6b7280', whiteSpace: 'nowrap', minWidth: 70 }} title="Split this value on the text, each part on its own line (e.g. A~B~C)">Split by</span>
                      <input value={c.stackSep ?? ''} placeholder="e.g. ~" onChange={e => updateCol(i, { stackSep: e.target.value || undefined })}
                        style={{ ...S.input, background: '#ffffff', color: '#111827' }} title="PHOENIX INFOWAYS~PRODUCTION~GST → 3 lines" />
                    </div>
                  </div>
                </div>
              ))}
              </>)}
              </>)}
            </div>
          ) : (
            <div>
              <div style={S.sectionTitle}>Design</div>
              <Row label="Name (id)"><input value={design.name} onChange={e => updateDesign(d => ({ ...d, name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') }))} style={S.input} /></Row>
              <Row label="Caption (menu)"><input value={design.caption} onChange={e => updateDesign(d => ({ ...d, caption: e.target.value }))} style={S.input} /></Row>

              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Layout</div>
              <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                <Toggle on={design.mode !== 'labels'} label="Report" onClick={() => { updateDesign(d => ({ ...d, mode: 'report' })); setActiveBand('header') }} />
                <Toggle on={design.mode === 'labels'} label="Labels (one per row)" onClick={() => { updateDesign(d => ({ ...d, mode: 'labels' })); setActiveBand('label') }} />
              </div>
              {design.mode === 'labels' && design.labelSheet && (() => {
                const ls = design.labelSheet
                const setLS = (p: Partial<typeof ls>) => updateDesign(d => ({ ...d, labelSheet: { ...d.labelSheet!, ...p } }))
                return (
                  <div style={{ marginBottom: 6 }}>
                    <Row label="One label per row of">
                      <select value={ls.source} onChange={e => setLS({ source: e.target.value })} style={S.input}>
                        <option value="">— choose data —</option>
                        <optgroup label="Grids of this form">
                          {tableDocs.map(d => <option key={d.name} value={d.name}>{d.caption || d.name} ({d.name}){d.asPopGrid ? ' · pop-up' : ''}</option>)}
                        </optgroup>
                        <optgroup label="SQL">
                          {queries.map(q => <option key={q.id} value={`sql:${q.name}`}>SQL: {q.name}</option>)}
                        </optgroup>
                      </select>
                    </Row>
                    <div style={{ display: 'flex', gap: 6, marginTop: -4, marginBottom: 8, flexWrap: 'wrap' }}>
                      <button style={S.mini} onClick={() => addQuery(true)} title="Write a SELECT that returns one row per label">＋ New SQL for labels</button>
                      {ls.source.startsWith('sql:') && (() => {
                        const qi = queries.findIndex(q => `sql:${q.name}` === ls.source)
                        if (qi < 0) return <>
                          <span style={{ fontSize: 11, color: '#b91c1c', alignSelf: 'center' }}>SQL "{ls.source.slice(4)}" not found</span>
                          {queries.map(q => (
                            <button key={q.id} style={{ ...S.mini, color: '#15803d' }} onClick={() => setLS({ source: `sql:${q.name}` })}>Use SQL: {q.name}</button>
                          ))}
                        </>
                        const res = sqlResults[queries[qi].name]
                        return <>
                          <button style={S.mini} onClick={() => { setSel({ kind: 'query', idx: qi }); setSqlError(null) }}>✎ Edit / ▶ Test SQL</button>
                          <span style={{ fontSize: 11, color: res ? '#15803d' : '#b45309', alignSelf: 'center' }}>
                            {res ? `${res.rows.length} rows · ${res.cols.length} columns` : 'Test it to list its columns'}
                          </span>
                        </>
                      })()}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto 1fr', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Width</span><Num value={ls.width} onChange={v => setLS({ width: clamp(v, 10, dims.contentW) })} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Height</span><Num value={design.label?.height ?? 40} onChange={v => updateDesign(d => ({ ...d, label: { ...d.label!, height: clamp(v, 5, dims.contentH) } }))} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Across</span><Num value={ls.cols} onChange={v => setLS({ cols: clamp(Math.round(v), 1, 20) })} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Copies</span><Num value={ls.copies ?? 1} onChange={v => setLS({ copies: clamp(Math.round(v), 1, 50) })} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Gap ↔</span><Num value={ls.gapX} onChange={v => setLS({ gapX: clamp(v, 0, 50) })} />
                      <span style={{ fontSize: 11, color: '#6b7280' }}>Gap ↕</span><Num value={ls.gapY} onChange={v => setLS({ gapY: clamp(v, 0, 50) })} />
                    </div>
                    <button style={{ ...S.mini, marginBottom: 6 }} title="Label width so that 'Across' labels fill the page width"
                      onClick={() => setLS({ width: +((dims.contentW - ls.gapX * (ls.cols - 1)) / ls.cols).toFixed(1) })}>↔ Fit {ls.cols} across</button>
                    <Row label="Copies from a row field (optional, e.g. no. of bundles)">
                      {ls.copiesField && labelRowFields.length > 0 && !labelRowFields.some((f: any) => f.name === ls.copiesField) && (
                        <div style={{ fontSize: 11, color: '#b91c1c', marginBottom: 4 }}>
                          "{ls.copiesField}" is not a column of {ls.source || 'the source'} —{' '}
                          <button style={{ ...S.mini, color: '#15803d' }} onClick={() => setLS({ copiesField: undefined })}>clear it</button>
                        </div>
                      )}
                      <select value={ls.copiesField ?? ''} onChange={e => setLS({ copiesField: e.target.value || undefined })} style={S.input}>
                        {ls.copiesField && !labelRowFields.some((f: any) => f.name === ls.copiesField) && <option value={ls.copiesField}>{ls.copiesField} (not in source)</option>}
                        <option value="">— use Copies above —</option>
                        {labelRowFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                      </select>
                    </Row>
                    <Row label="Cut lines">
                      <select value={ls.border} onChange={e => setLS({ border: e.target.value as any })} style={S.input}>
                        <option value="dashed">Dashed</option><option value="solid">Solid</option><option value="none">None</option>
                      </select>
                    </Row>
                    <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
                      In the label, fields and {'{{…}}'} read the row first, then the header ({'{{iono}}'}, {'{{bundleno}}'}). {'{{$label}}'} = running label number.
                    </div>
                  </div>
                )
              })()}

              <PageStampProps ps={design.pageStamp} onChange={v => updateDesign(d => ({ ...d, pageStamp: v }))}
                margin={design.pageStamp?.position === 'top' ? design.page.margin.top : design.page.margin.bottom}
                onMargin={mm => updateDesign(d => ({ ...d, page: { ...d.page, margin: { ...d.page.margin, [d.pageStamp?.position === 'top' ? 'top' : 'bottom']: mm } } }))} />

              <WatermarkProps wm={design.watermark} onChange={w => updateDesign(d => ({ ...d, watermark: w }))}
                allHeaderFields={allHeaderFields} />

              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Page</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select value={design.page.size} onChange={e => {
                    const size = e.target.value as PageSize
                    // switching to Custom starts from the current page size
                    updateDesign(d => size === 'Custom' && d.page.size !== 'Custom'
                      ? { ...d, page: { ...d.page, size, width: pageDims(d).pageW, height: pageDims(d).pageH } }
                      : { ...d, page: { ...d.page, size } })
                  }} style={S.input}>
                  {['A4', 'A5', 'A3', 'Letter', 'Legal'].map(s => <option key={s}>{s}</option>)}
                  <option value="Custom">Custom…</option>
                </select>
                {design.page.size !== 'Custom' ? (
                  <select value={design.page.orientation} onChange={e => updateDesign(d => ({ ...d, page: { ...d.page, orientation: e.target.value as Orientation } }))} style={S.input}>
                    <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
                  </select>
                ) : (
                  <button style={S.btn} title="Swap width and height"
                    onClick={() => updateDesign(d => ({ ...d, page: { ...d.page, width: d.page.height, height: d.page.width } }))}>⇄ Rotate</button>
                )}
              </div>
              {design.page.size === 'Custom' && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#6b7280' }}>W</span>
                    <Num value={design.page.width ?? 210} onChange={v => updateDesign(d => ({ ...d, page: { ...d.page, width: Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, v)) } }))} />
                    <span style={{ fontSize: 11, color: '#6b7280' }}>H</span>
                    <Num value={design.page.height ?? 297} onChange={v => updateDesign(d => ({ ...d, page: { ...d.page, height: Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, v)) } }))} />
                    <span style={{ fontSize: 11, color: '#6b7280' }}>mm</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {([['½ A4', 210, 148.5], ['4×6 in label', 101.6, 152.4], ['Tag 50×75', 50, 75], ['Sticker 100×50', 100, 50], ['Thermal 80 mm', 80, 200], ['Envelope DL', 220, 110]] as [string, number, number][]).map(([l, w, h]) => (
                      <button key={l} style={{ ...S.mini, fontSize: 11 }} title={`${w} × ${h} mm`}
                        onClick={() => updateDesign(d => ({ ...d, page: { ...d.page, width: w, height: h } }))}>{l}</button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>{CUSTOM_MIN}–{CUSTOM_MAX} mm. In the print dialog choose this paper size (or "Default") for an exact fit.</div>
                </div>
              )}
              <div style={{ fontSize: 11, color: '#6b7280', margin: '8px 0 4px' }}>Margins (mm) — top / right / bottom / left</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                {(['top', 'right', 'bottom', 'left'] as const).map(k =>
                  <Num key={k} value={design.page.margin[k]} onChange={v => updateDesign(d => ({ ...d, page: { ...d.page, margin: { ...d.page.margin, [k]: clamp(v, 0, 50) } } }))} />)}
              </div>

              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Default font</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select value={design.fontFamily} onChange={e => updateDesign(d => ({ ...d, fontFamily: e.target.value }))} style={S.input}>
                  {FONTS.map(f => <option key={f} value={f}>{f.split(',')[0].replace(/'/g, '')}</option>)}
                </select>
                <Num value={design.fontSize} onChange={v => updateDesign(d => ({ ...d, fontSize: v }))} title="pt" />
              </div>

              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Bands</div>
              <Row label="Header height (mm)"><Num value={design.header.height} onChange={v => updateBand('header', b => ({ ...b, height: clamp(v, 0, dims.contentH) }))} /></Row>
              <Check label="Repeat header on every page" v={design.header.repeat} on={v => updateBand('header', b => ({ ...b, repeat: v }))} />
              {design.header.repeat && (() => {
                // Chrome repeats a band on every page only up to ~¼ of the page
                const lim = Math.floor((dims.pageH - (design.pageStamp?.enabled && (design.pageStamp.position === 'top') === true ? design.page.margin.top : 0)) * 0.25 - 1)
                const used = design.header.height + design.page.margin.top
                if (used <= lim) return null
                const paged = (design.tables ?? []).some(t => (t.placement ?? 'body') === 'body' && t.kind !== 'crosstab' && (t.rowsPerPage || 0) > 0)
                return (
                  <div style={{ fontSize: 11, lineHeight: 1.5, margin: '2px 0 6px', padding: '5px 7px', borderRadius: 4,
                    background: paged ? '#ecfdf5' : '#fef3c7', color: paged ? '#065f46' : '#92400e' }}>
                    {paged
                      ? <>✓ Printed on every page at each <b>Rows per page</b> break (it is {used.toFixed(0)} mm; the browser alone repeats only up to ≈{lim} mm).</>
                      : <>⚠ {used.toFixed(0)} mm is taller than the browser repeats (≈{lim} mm incl. margin) — it will print on page 1 only.
                          Set <b>Rows per page</b> on the detail table, or make this band ≤ {Math.max(0, lim - design.page.margin.top).toFixed(0)} mm.</>}
                  </div>
                )
              })()}
              <Row label="Footer height (mm)"><Num value={design.footer.height} onChange={v => updateBand('footer', b => ({ ...b, height: clamp(v, 0, dims.contentH) }))} /></Row>
              <Check label="Repeat footer on every page" v={design.footer.repeat} on={v => updateBand('footer', b => ({ ...b, repeat: v }))} />
              {design.footer.repeat && (() => {
                // Chrome repeats a band on every page only up to ~¼ of the page
                const lim = Math.floor((dims.pageH - (design.pageStamp?.enabled && (design.pageStamp.position === 'top') === false ? design.page.margin.bottom : 0)) * 0.25 - 1)
                const used = design.footer.height + design.page.margin.bottom
                if (used <= lim) return null
                const paged = (design.tables ?? []).some(t => (t.placement ?? 'body') === 'body' && t.kind !== 'crosstab' && (t.rowsPerPage || 0) > 0)
                return (
                  <div style={{ fontSize: 11, lineHeight: 1.5, margin: '2px 0 6px', padding: '5px 7px', borderRadius: 4,
                    background: paged ? '#ecfdf5' : '#fef3c7', color: paged ? '#065f46' : '#92400e' }}>
                    {paged
                      ? <>✓ Printed on every page at each <b>Rows per page</b> break (it is {used.toFixed(0)} mm; the browser alone repeats only up to ≈{lim} mm).</>
                      : <>⚠ {used.toFixed(0)} mm is taller than the browser repeats (≈{lim} mm incl. margin) — it will print on page 1 only.
                          Set <b>Rows per page</b> on the detail table, or make this band ≤ {Math.max(0, lim - design.page.margin.bottom).toFixed(0)} mm.</>}
                  </div>
                )
              })()}

              <div style={{ ...S.sectionTitle, marginTop: 14 }}>Text placeholders</div>
              <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.7, fontFamily: 'monospace' }}>
                {'{{pono}}'} · {'{{podate|date}}'}<br />
                {'{{netamount|amount}}'} · {'{{netamount|words}}'}<br />
                {'{{sum:qty|number3}}'} · {'{{count}}'}<br />
                {'{{today}}'} · {'{{datetime}}'} · {'{{time}}'}  (date · date + time · time)<br />
                {'{{= netamt * 18 / 100 | amount}}'}  (calculation)<br />
                {'{{ename.add1}}'} · {'{{ename.pincode}}'}  (column of a list field)
              </div>
              <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 10, lineHeight: 1.5 }}>
                Keys: Delete · Arrows move 1 mm (Shift 5 mm) · Ctrl+D duplicate.<br />
                Saved with the form — press the designer's Save button.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Element properties ───────────────────────────────────────────────────────
function ElementProps({ el, onChange, onDelete, onDuplicate, onUpload, allHeaderFields, bandSize, gridCell, onGridCell, fieldToken, queryNames = [] }: {
  el: IPrintElement
  queryNames?: string[]
  gridCell?: GridCellSel
  onGridCell?: (c: GridCellSel) => void
  fieldToken?: (name: string) => string
  onChange: (p: Partial<IPrintElement>) => void
  onDelete: () => void
  onDuplicate: () => void
  onUpload: () => void
  fieldCaption: (n: string) => string
  allHeaderFields: any[]
  bandSize?: { w: number; h: number }
}) {
  const S = styles
  const st = el.style || {}
  const setStyle = (p: Partial<typeof st>) => onChange({ style: { ...st, ...p } } as any)
  const title = el.type === 'field' && el.expr !== undefined ? 'ƒx Expression' : ({ text: 'Text', field: 'Field', image: 'Image', line: 'Line', box: 'Box', grid: 'Layout table', qrcode: 'QR code', barcode: 'Barcode' } as Record<string, string>)[el.type]
  return (
    <div>
      <div style={{ ...S.sectionTitle, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        {title}
        <span style={{ display: 'flex', gap: 4 }}>
          <button style={S.mini} onClick={onDuplicate} title="Duplicate (Ctrl+D)">⧉</button>
          <button style={{ ...S.mini, color: '#b91c1c' }} onClick={onDelete} title="Delete">🗑</button>
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, marginBottom: 10 }}>
        {(['x', 'y', 'w', 'h'] as const).map(k => (
          <div key={k}><div style={{ fontSize: 10, color: '#9ca3af' }}>{k.toUpperCase()} mm</div>
            <Num value={el[k]} onChange={v => onChange({ [k]: Math.max(0, v) } as any)} /></div>
        ))}
      </div>

      {el.type === 'text' && (
        <>
        <Row label="Text  ({{field}} placeholders allowed)">
          <textarea value={el.text} rows={3} onChange={e => onChange({ text: e.target.value } as any)} style={{ ...S.input, resize: 'vertical', fontFamily: 'inherit' }} />
        </Row>
        {(() => {
          // Format per placeholder: {{q10.amount}} → {{q10.amount|number2}} (same as Field elements)
          const re = /\{\{\s*([^}|]+?)\s*(?:\|\s*([a-z0-9]+)\s*)?\}\}/gi
          const toks: { key: string; fmt: string; i: number }[] = []
          let m: RegExpExecArray | null, i = 0
          while ((m = re.exec(el.text || ''))) toks.push({ key: m[1].trim(), fmt: (m[2] || '').toLowerCase(), i: i++ })
          const fixed = new Set(['today', 'datetime', 'time', 'now', 'printedat', 'printedby', 'page', 'pages'])
          const list = toks.filter(t => !fixed.has(t.key.toLowerCase()))
          if (!list.length) return null
          const setFmt = (idx: number, fmt: string) => {
            let n = -1
            onChange({ text: (el.text || '').replace(re, (all: string, key: string) => {
              n++
              if (n !== idx) return all
              return `{{${key.trim()}${fmt && fmt !== 'text' ? `|${fmt}` : ''}}}`
            }) } as any)
          }
          return (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4 }}>Format</div>
              {list.map(t => (
                <div key={t.i} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                  <code style={{ flex: '0 0 45%', fontSize: 11, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.key}>{t.key}</code>
                  <select value={t.fmt || 'text'} onChange={e => setFmt(t.i, e.target.value)} style={{ ...S.input, flex: 1 }}>
                    {FORMATS.map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
                  </select>
                </div>
              ))}
            </div>
          )
        })()}
        </>
      )}
      {el.type === 'field' && (
        <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
          <Toggle on={el.expr === undefined} label="Field" onClick={() => onChange({ expr: undefined, format: el.format === 'number2' && !el.field ? 'text' : el.format } as any)} />
          <Toggle on={el.expr !== undefined} label="ƒx Expression" onClick={() => onChange({ expr: el.expr ?? (el.field ? el.field : ''), format: el.format === 'text' ? 'number2' : el.format } as any)} />
        </div>
      )}
      {el.type === 'field' && el.expr !== undefined && (() => {
        const ok = !el.expr.trim() || evalExpr(el.expr, () => 1, () => 1) !== null
        return (
          <>
            <Row label="Expression">
              <textarea value={el.expr} rows={2} spellCheck={false} placeholder="e.g. netamt * 18 / 100   or   sum(qty * rate)"
                onChange={e => onChange({ expr: e.target.value } as any)}
                style={{ ...S.input, fontFamily: 'monospace', fontSize: 12, resize: 'vertical', background: '#ffffff', color: '#111827', borderColor: ok ? '#c4b5fd' : '#dc2626' }} />
            </Row>
            <select value="" onChange={e => { const v = e.target.value; if (v) onChange({ expr: `${el.expr}${el.expr && !/[\s(*/+\-%,]$/.test(el.expr) ? ' + ' : ''}${v}` } as any) }}
              style={{ ...S.input, marginTop: -4, marginBottom: 4, background: '#ffffff', color: '#111827' }} title="Add a header field">
              <option value="">+ insert field…</option>
              {allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
            </select>
            <div style={{ fontSize: 10.5, color: ok ? '#6b7280' : '#dc2626', marginBottom: 8, lineHeight: 1.5 }}>
              {ok ? <>Header fields: <code>netamt - discount</code> · <code>round(netamt * 18 / 100, 2)</code><br />
                Detail rows: <code>sum(qty * rate)</code> · <code>count()</code> · <code>sum(iif(qty &gt; 0, 1, 0))</code><br />
                + − * / % ( ) · abs · min · max · floor · ceil · iif(cond, a, b)</> : 'Check the expression'}
            </div>
            <Check label="Show label" v={el.showLabel} on={v => onChange({ showLabel: v } as any)} />
            {el.showLabel && (
              <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                <input value={el.label} onChange={e => onChange({ label: e.target.value } as any)} style={S.input} placeholder="Label" />
                <Num value={el.labelWidth} onChange={v => onChange({ labelWidth: v } as any)} title="Label width (mm)" />
              </div>
            )}
            <Row label="Format">
              <select value={el.format} onChange={e => onChange({ format: e.target.value as ValueFormat } as any)} style={S.input}>
                {FORMATS.filter(f => f.v !== 'image' && f.v !== 'date').map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
              </select>
            </Row>
          </>
        )
      })()}
      {el.type === 'field' && el.expr === undefined && (
        <>
          <Row label="Field">
            <select value={el.field.split('.')[0]} onChange={e => {
              const f = allHeaderFields.find((x: any) => x.name === e.target.value)
              onChange({ field: e.target.value, label: el.label || f?.caption || e.target.value } as any)
            }} style={S.input}>
              <option value="">— select —</option>
              <optgroup label="Form fields">{allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}</optgroup>
              {queryNames.length > 0 && <optgroup label="SQL (first row)">{queryNames.map(q => <option key={`q_${q}`} value={q}>SQL: {q}</option>)}</optgroup>}
            </select>
          </Row>
          <Row label={queryNames.includes(el.field.split('.')[0]) ? 'SQL column' : 'Column of the selected option (optional)'}>
            <input value={el.field.includes('.') ? el.field.split('.').slice(1).join('.') : ''}
              placeholder="e.g. add1, add2, pincode"
              onChange={e => {
                const base = el.field.split('.')[0]
                const col = e.target.value.trim().replace(/[^A-Za-z0-9_]/g, '')
                onChange({ field: col ? `${base}.${col}` : base } as any)
              }} style={S.input} />
          </Row>
          <div style={{ fontSize: 11, color: '#9ca3af', margin: '-4px 0 8px', lineHeight: 1.4 }}>
            For a list (Select) field: any column of its SQL, e.g. Exporter → add1. In text use {'{{ename.add1}}'}.
            SQL: choose <b>SQL: q1</b> + its column. In text use {'{{q1.amount|number2}}'} (format after |).
          </div>
          <Check label="Show label" v={el.showLabel} on={v => onChange({ showLabel: v } as any)} />
          {el.showLabel && (
            <div style={{ display: 'flex', gap: 4 }}>
              <input value={el.label} onChange={e => onChange({ label: e.target.value } as any)} style={S.input} placeholder="Label" />
              <Num value={el.labelWidth} onChange={v => onChange({ labelWidth: v } as any)} title="Label width (mm)" />
            </div>
          )}
          <Row label="Format">
            <select value={el.expr !== undefined && el.format === 'text' ? 'number2' : el.format} onChange={e => onChange({ format: e.target.value as ValueFormat } as any)} style={S.input}>
              {/* an ƒx expression is a number: the print shows 'Text' as 0.00, so it is not offered */}
              {FORMATS.filter(f => el.expr === undefined || f.v !== 'text').map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
            </select>
          </Row>
        </>
      )}
      {el.type === 'grid' && (
        <GridProps g={el} gkey={el.id} width={el.w} fixedHeight onChange={p => onChange(p as any)}
          gridCell={gridCell} onGridCell={onGridCell} fieldToken={fieldToken} allHeaderFields={allHeaderFields} />
      )}
      {(el.type === 'qrcode' || el.type === 'barcode') && (
        <div style={{ marginBottom: 10 }}>
          <Row label="Value — {{field}} placeholders allowed">
            <textarea value={el.value} rows={2} onChange={e => onChange({ value: e.target.value } as any)}
              style={{ ...S.input, fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }}
              placeholder={el.type === 'qrcode' ? 'e.g. {{docid}} or https://…/{{recid}}' : 'e.g. {{docid}}'} />
          </Row>
          <Row label="Insert field">
            <select value="" onChange={e => { if (e.target.value) onChange({ value: `${el.value || ''}{{${e.target.value}}}` } as any) }} style={S.input}>
              <option value="">— add {'{{field}}'} —</option>
              {allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
            </select>
          </Row>
          {el.type === 'qrcode' ? (
            <Row label="Error correction (higher = survives damage, denser)">
              <select value={el.level || 'M'} onChange={e => onChange({ level: e.target.value } as any)} style={S.input}>
                <option value="L">L — 7%</option><option value="M">M — 15%</option><option value="Q">Q — 25%</option><option value="H">H — 30%</option>
              </select>
            </Row>
          ) : (
            <>
              <Check label="Show the value under the bars" v={el.showText !== false} on={v => onChange({ showText: v } as any)} />
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '6px 0' }}>
                <span style={{ fontSize: 11, color: '#6b7280' }}>Text size</span>
                <Num value={st.fontSize ?? 8} onChange={v => setStyle({ fontSize: v })} />
              </div>
              <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>Code 128 — letters, digits and symbols (printable ASCII).</div>
            </>
          )}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
            <span style={{ fontSize: 11, color: '#6b7280' }}>Colour</span>
            <input type="color" value={st.color || '#000000'} onChange={e => setStyle({ color: e.target.value })} style={S.color} />
          </div>
        </div>
      )}
      {el.type === 'image' && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            <Toggle on={el.srcField === undefined} label="Upload" onClick={() => onChange({ srcField: undefined } as any)} />
            <Toggle on={el.srcField !== undefined} label="From field (path)" onClick={() => onChange({ srcField: el.srcField ?? '' } as any)} />
          </div>
          {el.srcField === undefined ? (
            <>
              <button style={S.btn} onClick={onUpload}>{el.src ? 'Replace image…' : 'Upload image…'}</button>
              {el.src && <button style={{ ...S.btn, marginLeft: 6 }} onClick={() => onChange({ src: '' } as any)}>Remove</button>}
            </>
          ) : (
            <>
              <Row label="Field with the picture path / URL">
                <select value={allHeaderFields.some((f: any) => f.name === el.srcField) ? el.srcField : ''}
                  onChange={e => onChange({ srcField: e.target.value } as any)} style={S.input}>
                  <option value="">— choose a field —</option>
                  {allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                </select>
              </Row>
              <Row label="…or type a path (e.g. q1.imgpath, ename.logo)">
                <input value={el.srcField ?? ''} onChange={e => onChange({ srcField: e.target.value.replace(/[^A-Za-z0-9_.]/g, '') } as any)} style={S.input} />
              </Row>
              <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
                Works with image fields (/api/app-users/…/image/…jpg), full URLs and data: images.
                In a table, set a column's format to <b>Image</b>.
              </div>
            </>
          )}
        </div>
      )}
      {(el.type === 'image' || (el.type === 'field' && el.format === 'image' && el.expr === undefined)) && (
        <div style={{ marginBottom: 10 }}>
          <div style={{ ...S.sectionTitle, marginTop: 12 }}>Shape</div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            <Toggle on={!el.shape || el.shape === 'rect'} label="▭ Rectangle" onClick={() => onChange({ shape: undefined } as any)} />
            <Toggle on={el.shape === 'rounded'} label="▢ Rounded" onClick={() => onChange({ shape: 'rounded' } as any)} />
            <Toggle on={el.shape === 'circle'} label="◯ Circle" onClick={() => onChange({ shape: 'circle', fit: el.fit ?? 'cover' } as any)} />
          </div>
          {el.shape === 'rounded' && (
            <Row label="Corner radius (mm)"><Num value={el.radius ?? 3} onChange={v => onChange({ radius: Math.max(0, v) } as any)} /></Row>
          )}
          {el.shape === 'circle' && Math.abs(el.w - el.h) > 0.5 && (
            <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 6 }}>
              The box is not square, so it prints as an oval. <button style={S.mini} onClick={() => onChange({ h: el.w } as any)}>Make square</button>
            </div>
          )}
          <Row label="Fit">
            <select value={el.fit ?? 'contain'} onChange={e => onChange({ fit: e.target.value === 'cover' ? 'cover' : undefined } as any)} style={S.input}>
              <option value="contain">Whole picture</option>
              <option value="cover">Fill the shape (edges cropped)</option>
            </select>
          </Row>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <Check label="Border" v={!!st.border} on={v => setStyle({ border: v })} />
            {st.border && <>
              <input type="color" value={st.borderColor || '#000000'} onChange={e => setStyle({ borderColor: e.target.value })} style={S.color} title="Border colour" />
              <Num value={st.borderWidth ?? 1} onChange={v => setStyle({ borderWidth: Math.max(1, v) })} title="Border width (px)" />
            </>}
          </div>
        </div>
      )}

      {el.type === 'field' && el.showLabel && (() => {
        const ls = el.labelStyle || {}
        const setLS = (p: Partial<ILabelStyle>) => onChange({ labelStyle: { ...ls, ...p } } as any)
        return (
          <>
            <div style={{ ...S.sectionTitle, marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              Label style
              {el.labelStyle && Object.keys(el.labelStyle).length > 0 &&
                <button style={S.mini} onClick={() => onChange({ labelStyle: undefined } as any)} title="Label follows the value style again">Same as value</button>}
            </div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
              <Num value={ls.fontSize ?? st.fontSize ?? 10} onChange={v => setLS({ fontSize: v })} title="Label font size (pt)" />
              <Toggle on={ls.bold ?? !!st.bold} label="B" onClick={() => setLS({ bold: !(ls.bold ?? !!st.bold) })} bold />
              <Toggle on={ls.italic ?? !!st.italic} label="I" onClick={() => setLS({ italic: !(ls.italic ?? !!st.italic) })} italic />
              <Toggle on={ls.underline ?? !!st.underline} label="U" onClick={() => setLS({ underline: !(ls.underline ?? !!st.underline) })} underline />
              <input type="color" value={ls.color || st.color || '#000000'} onChange={e => setLS({ color: e.target.value })} style={S.color} title="Label colour" />
            </div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
              {(['left', 'center', 'right'] as Align[]).map(a =>
                <Toggle key={a} on={(ls.align || 'left') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => setLS({ align: a })} />)}
              <span style={{ width: 8 }} />
              <Check label='Hide ":"' v={!!el.hideColon} on={v => onChange({ hideColon: v } as any)} />
            </div>
          </>
        )
      })()}
      {(el.type === 'text' || el.type === 'field') && (
        <>
          <div style={{ ...S.sectionTitle, marginTop: 12 }}>{el.type === 'field' && el.showLabel ? 'Value style' : 'Style'}</div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
            <Num value={st.fontSize ?? 10} onChange={v => setStyle({ fontSize: v })} title="Font size (pt)" />
            <Toggle on={!!st.bold} label="B" onClick={() => setStyle({ bold: !st.bold })} bold />
            <Toggle on={!!st.italic} label="I" onClick={() => setStyle({ italic: !st.italic })} italic />
            <Toggle on={!!st.underline} label="U" onClick={() => setStyle({ underline: !st.underline })} underline />
            <input type="color" value={st.color || '#000000'} onChange={e => setStyle({ color: e.target.value })} style={S.color} title="Text colour" />
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            {(['left', 'center', 'right'] as Align[]).map(a =>
              <Toggle key={a} on={(st.align || 'left') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => setStyle({ align: a })} />)}
            <span style={{ width: 8 }} />
            {(['top', 'middle', 'bottom'] as VAlign[]).map(a =>
              <Toggle key={a} on={(st.vAlign || 'top') === a} label={a === 'top' ? '⤒' : a === 'middle' ? '↕' : '⤓'} onClick={() => setStyle({ vAlign: a })} />)}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <Check label="Border" v={!!st.border} on={v => setStyle({ border: v })} />
            <span style={{ fontSize: 11, color: '#6b7280' }}>Fill</span>
            <input type="color" value={st.background || '#ffffff'} onChange={e => setStyle({ background: e.target.value })} style={S.color} />
            {st.background && <button style={S.mini} onClick={() => setStyle({ background: undefined })} title="No fill">∅</button>}
          </div>
          <Row label="Padding (mm)"><Num value={st.padding ?? 0} onChange={v => setStyle({ padding: v })} /></Row>
        </>
      )}
      {(el.type === 'line' || el.type === 'box') && (
        <>
          <div style={{ ...S.sectionTitle, marginTop: 12 }}>Style</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Num value={st.borderWidth ?? 1} onChange={v => setStyle({ borderWidth: v })} title="Thickness (px)" />
            <input type="color" value={st.color || st.borderColor || '#000000'} onChange={e => setStyle({ color: e.target.value, borderColor: e.target.value })} style={S.color} />
            {el.type === 'box' && <>
              <span style={{ fontSize: 11, color: '#6b7280' }}>Fill</span>
              <input type="color" value={st.background || '#ffffff'} onChange={e => setStyle({ background: e.target.value })} style={S.color} />
              {/* once picked, a fill (even white) hides what lies under the box — it can be removed again */}
              {st.background && <button style={S.mini} onClick={() => setStyle({ background: undefined })} title="No fill">∅</button>}
            </>}
          </div>
          {el.type === 'line' && (() => {
            const vert = isVerticalLine(el)
            return (
              <>
                <div style={{ display: 'flex', gap: 4, margin: '8px 0 6px' }}>
                  <Toggle on={!vert} label="― Horizontal" onClick={() => { if (vert) onChange({ orientation: 'h', w: Math.max(el.h, 10), h: 1 } as any) }} />
                  <Toggle on={vert} label="│ Vertical" onClick={() => { if (!vert) onChange({ orientation: 'v', h: Math.max(el.w > 60 ? 20 : el.w, 5), w: 1 } as any) }} />
                </div>
                <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                  {(['solid', 'dashed', 'dotted'] as const).map(ls =>
                    <Toggle key={ls} on={(el.lineStyle || 'solid') === ls} label={ls === 'solid' ? '━ Solid' : ls === 'dashed' ? '╍ Dashed' : '┈ Dotted'} onClick={() => onChange({ lineStyle: ls } as any)} />)}
                </div>
                {bandSize && (
                  <button style={S.mini} onClick={() => onChange((vert ? { y: 0, h: bandSize.h } : { x: 0, w: bandSize.w }) as any)}
                    title={vert ? 'From the top to the bottom of the band' : 'Across the whole band width'}>
                    {vert ? '↕ Full height' : '↔ Full width'}
                  </button>
                )}
              </>
            )
          })()}
        </>
      )}
    </div>
  )
}

// ── Layout table (fixed rows × columns): canvas + properties, shared by the band element and the body table ──
function GridCanvas({ g: gIn, gkey, zoom, gridCell, editCell, onPick, onEdit, onDropField, onText, rowPx }: {
  g: IGridElement
  gkey: string
  zoom: number
  gridCell: GridCellSel
  editCell: GridCellSel
  onPick: (r: number, c: number) => void
  onEdit: (r: number, c: number) => void
  onDropField: (r: number, c: number, name: string) => void
  onText: (r: number, c: number, text: string) => void
  rowPx?: number            // body table: minimum row height (px); unset = fill the element box
}) {
  const g = fitGrid(gIn), st = g.style || {}, bc = g.borderColor || '#000', b = g.borders || 'all'
  const sumW = g.colWidths.reduce((a, x) => a + x, 0) || 1
  const cellBorder: React.CSSProperties = b === 'all' ? { border: `1px solid ${bc}` } : b === 'rows' ? { borderBottom: `1px solid ${bc}` } : {}
  const isSel = (r: number, c: number) => gridCell?.id === gkey && gridCell.r === r && gridCell.c === c
  const isEdit = (r: number, c: number) => editCell?.id === gkey && editCell.r === r && editCell.c === c
  const cellProps = (r: number, c: number) => ({
    onMouseDown: () => onPick(r, c),                       // bubbles on → selects / drags the table
    onDoubleClick: (e: React.MouseEvent) => { e.stopPropagation(); onPick(r, c); onEdit(r, c) },
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/css-print-field')) { e.preventDefault(); e.stopPropagation() } },
    onDrop: (e: React.DragEvent) => {
      const name = e.dataTransfer.getData('text/css-print-field'); if (!name) return
      e.preventDefault(); e.stopPropagation(); onDropField(r, c, name)
    },
    title: 'Drop a field here · double-click to type',
  })
  const editor = (r: number, c: number, text: string) => (
    <textarea autoFocus defaultValue={text} rows={2}
      onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } }}
      onBlur={e => onText(r, c, e.target.value)}
      style={{ width: '100%', height: '100%', minHeight: 18, font: 'inherit', fontSize: 11, border: 'none', outline: '2px solid #f59e0b', resize: 'none', background: '#fffbeb', color: '#111827', padding: 1, boxSizing: 'border-box' }} />
  )
  // {{field|fmt}} shows as a short blue {field}
  const show = (t: string) => (t || '').split(/(\{\{[^}]*\}\})/).map((part, i) => part.startsWith('{{')
    ? <span key={i} title={part} style={{ color: '#2563eb' }}>{`{${part.slice(2, -2).split('|')[0].trim()}}`}</span>
    : <span key={i} style={{ whiteSpace: 'pre-wrap' }}>{part}</span>)
  const rh = rowPx ? { height: rowPx } : {}
  return (
    <table style={{ width: '100%', height: rowPx ? undefined : '100%', borderCollapse: 'collapse', tableLayout: 'fixed', border: b === 'none' ? undefined : `1px solid ${bc}`, background: '#fff' }}>
      <colgroup>{g.colWidths.map((w, i) => <col key={i} style={{ width: `${w / sumW * 100}%` }} />)}</colgroup>
      <tbody>
        {g.showHeader && <tr>{g.headers.map((h, c) => (
          <th key={c} {...cellProps(-1, c)} style={{ ...cellBorder, ...rh, padding: '1px 3px', overflow: 'hidden', background: g.headerBg || '#eeeeee', color: g.headerColor || st.color || '#000',
            fontWeight: g.headerBold === false ? 400 : 700, textAlign: g.headerAlign || 'center', outline: isSel(-1, c) ? '2px solid #f59e0b' : undefined, outlineOffset: -2 }}>
            {isEdit(-1, c) ? editor(-1, c, h) : show(h)}</th>))}</tr>}
        {g.cells.map((row, r) => {
          let skip = 0
          return <tr key={r}>{row.map((cl, c) => {
            if (skip > 0) { skip--; return null }
            const span = Math.max(1, cl.colSpan || 1); skip = span - 1
            return (
              <td key={c} colSpan={span} {...cellProps(r, c)} style={{ ...cellBorder, ...rh, padding: '1px 3px', overflow: 'hidden', wordBreak: 'break-word',
                textAlign: cl.align || st.align || 'left', verticalAlign: cl.vAlign || st.vAlign || 'middle',
                fontWeight: cl.bold !== undefined ? (cl.bold ? 700 : 400) : undefined, fontStyle: cl.italic ? 'italic' : undefined,
                fontSize: cl.fontSize ? `${cl.fontSize * zoom}pt` : undefined, color: cl.color, background: cl.bg,
                outline: isSel(r, c) ? '2px solid #f59e0b' : undefined, outlineOffset: -2 }}>
                {isEdit(r, c) ? editor(r, c, cl.text) : cl.text ? show(cl.text) : <span style={{ color: '#d1d5db', fontSize: 10 }}>R{r + 1}C{c + 1}</span>}
              </td>)
          })}</tr>
        })}
      </tbody>
    </table>
  )
}

function GridProps({ g: gIn, gkey, width, onChange, gridCell, onGridCell, fieldToken, allHeaderFields, fixedHeight }: {
  g: IGridElement
  gkey: string
  width: number                                   // mm — for "Equal widths"
  onChange: (p: Partial<IGridElement>) => void
  gridCell?: GridCellSel
  onGridCell?: (c: GridCellSel) => void
  fieldToken?: (name: string) => string
  allHeaderFields: any[]
  fixedHeight?: boolean                           // band element: grow its box when rows are added
}) {
  const S = styles
  const g = fitGrid(gIn)
  const st = g.style || {}
  const setStyle = (p: Partial<IPrintStyle>) => onChange({ style: { ...st, ...p } })
  const setG = (p: Partial<IGridElement>) => {
    const n = fitGrid({ ...g, ...p })
    // more rows / a header → the box gets taller (≈ 6 mm a row, or the set Row height) so nothing is cut off;
    // with a Row height the box is exactly rows × that height
    const rh = n.rowHeight && n.rowHeight > 0 ? n.rowHeight : 0
    const need = +((n.rows + (n.showHeader ? 1 : 0)) * (rh || 6)).toFixed(1)
    const sizeChanged = p.rows !== undefined || p.showHeader !== undefined || p.rowHeight !== undefined
    onChange({ ...n, ...(fixedHeight && sizeChanged && (rh ? need !== g.h : need > g.h) ? { h: need } : {}) })
  }
  const setCell = (r: number, c: number, p: Partial<IGridCell>) => {
    const cells = g.cells.map(row => row.slice()); cells[r][c] = { ...cells[r][c], ...p }; onChange({ cells })
  }
  const setText = (r: number, c: number, text: string) => {
    if (r < 0) { const headers = g.headers.slice(); headers[c] = text; onChange({ headers }) } else setCell(r, c, { text })
  }
  // cells hidden under a merge from the left
  const covered = (r: number, c: number) => g.cells[r].some((x, i) => i < c && i + Math.max(1, x.colSpan || 1) > c)
  const gc = gridCell && gridCell.id === gkey && gridCell.r < g.rows && gridCell.c < g.cols && (gridCell.r < 0 ? g.showHeader : !covered(gridCell.r, gridCell.c)) ? gridCell : null
  const pick = (r: number, c: number) => onGridCell?.({ id: gkey, r, c })
  // committed on Enter / leaving the box: each keystroke used to resize the grid — typing "12" over "4"
  // first made it 1 column and deleted the text of columns 2–4
  const intIn = (v: number, on: (n: number) => void, max: number, title: string) => (
    <CommitInput type="number" min={1} max={max} value={v} title={`${title} — Enter to apply`}
      commit={s => {
        const n = Math.round(Number(s))
        if (s.trim() === '' || !Number.isFinite(n) || n < 1) return `Enter a number from 1 to ${max}`
        on(Math.min(max, n))
      }}
      style={{ ...S.input, width: '100%', background: '#ffffff', color: '#111827' }} />
  )
  const cellIn = (r: number, c: number, text: string, extra: React.CSSProperties = {}) => (
    <input key={`${r}:${c}`} value={text} onFocus={() => pick(r, c)} onChange={e => setText(r, c, e.target.value)}
      placeholder={r < 0 ? `Col ${c + 1}` : `R${r + 1}C${c + 1}`} title={text}
      style={{ ...S.input, minWidth: 0, padding: '3px 4px', fontSize: 11, background: '#ffffff', color: '#111827',
        borderColor: gc && gc.r === r && gc.c === c ? '#f59e0b' : '#d1d5db', boxShadow: gc && gc.r === r && gc.c === c ? '0 0 0 1px #f59e0b' : undefined, ...extra }} />
  )
  const selCell = gc && gc.r >= 0 ? g.cells[gc.r][gc.c] : null
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 8 }}>
        <div><div style={{ fontSize: 10, color: '#9ca3af' }}>Columns</div>{intIn(g.cols, n => setG({ cols: n }), 30, 'Number of columns')}</div>
        <div><div style={{ fontSize: 10, color: '#9ca3af' }}>Rows</div>{intIn(g.rows, n => setG({ rows: n }), 60, 'Number of rows (without the header)')}</div>
      </div>
      {/* header / footer table: its own row height (a body layout table uses the table's Row height) */}
      {fixedHeight && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: '#9ca3af' }}>Row height (mm) — empty = rows share the box height</div>
          <CommitInput type="number" min={2} max={100} value={g.rowHeight ?? ''} title="Row height in mm — Enter to apply, empty to clear"
            commit={s => {
              if (s.trim() === '') { setG({ rowHeight: undefined }); return }
              const n = Number(s)
              if (!Number.isFinite(n) || n < 2) return 'Row height: 2 mm or more'
              setG({ rowHeight: +Math.min(100, n).toFixed(1) })
            }}
            style={{ ...S.input, width: '100%', background: '#ffffff', color: '#111827' }} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 11, color: '#6b7280', minWidth: 48 }}>Borders</span>
        <select value={g.borders || 'all'} onChange={e => setG({ borders: e.target.value as any })} style={{ ...S.input, background: '#ffffff', color: '#111827' }}>
          <option value="all">All lines</option><option value="rows">Row lines</option><option value="outer">Outer only</option><option value="none">None</option>
        </select>
        <input type="color" value={g.borderColor || '#000000'} onChange={e => setG({ borderColor: e.target.value })} style={S.color} title="Line colour" />
      </div>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 11, color: '#6b7280', minWidth: 48 }}>Text</span>
        <Num value={st.fontSize ?? 10} onChange={v => setStyle({ fontSize: v })} title="Font size (pt)" />
        <Toggle on={!!st.bold} label="B" onClick={() => setStyle({ bold: !st.bold })} bold />
        <input type="color" value={st.color || '#000000'} onChange={e => setStyle({ color: e.target.value })} style={S.color} title="Text colour" />
      </div>

      <Check label="Header row (column names)" v={g.showHeader} on={v => setG({ showHeader: v })} />
      {g.showHeader && (
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', margin: '2px 0 6px' }}>
          <input type="color" value={g.headerBg || '#eeeeee'} onChange={e => setG({ headerBg: e.target.value })} style={S.color} title="Header background" />
          <input type="color" value={g.headerColor || '#000000'} onChange={e => setG({ headerColor: e.target.value })} style={S.color} title="Header text colour" />
          <Toggle on={g.headerBold !== false} label="B" onClick={() => setG({ headerBold: g.headerBold === false })} bold />
          {(['left', 'center', 'right'] as Align[]).map(a =>
            <Toggle key={a} on={(g.headerAlign || 'center') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => setG({ headerAlign: a })} />)}
        </div>
      )}

      <div style={{ ...S.sectionTitle, marginTop: 10 }}>Column widths (mm)</div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(g.cols, 4)}, 1fr)`, gap: 4, marginBottom: 4 }}>
        {g.colWidths.map((w, i) => (
          <div key={i}><div style={{ fontSize: 10, color: '#9ca3af' }}>Col {i + 1}</div>
            <Num value={w} onChange={v => { const cw = g.colWidths.slice(); cw[i] = Math.max(1, v); setG({ colWidths: cw }) }} title={`Column ${i + 1} width`} /></div>
        ))}
      </div>
      <button style={{ ...S.mini, marginBottom: 6 }} title="All columns the same width, filling the table"
        onClick={() => setG({ colWidths: g.colWidths.map(() => +(width / g.cols).toFixed(1)) })}>Equal widths</button>

      <div style={{ ...S.sectionTitle, marginTop: 10 }}>Cells</div>
      <div style={{ fontSize: 10.5, color: '#9ca3af', marginBottom: 4, lineHeight: 1.4 }}>
        Type text, or drag a field from the left onto a cell on the page. {'{{field}}'} placeholders allowed.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${g.cols}, minmax(0, 1fr))`, gap: 3, overflowX: 'auto' }}>
        {g.showHeader && g.headers.map((h, c) => cellIn(-1, c, h, { fontWeight: 700, background: '#f3f4f6' }))}
        {g.cells.map((row, r) => row.map((cl, c) => covered(r, c)
          ? <div key={`${r}:${c}`} title="Merged into the cell on the left" style={{ fontSize: 11, color: '#9ca3af', textAlign: 'center', alignSelf: 'center' }}>⟵</div>
          : cellIn(r, c, cl.text)))}
      </div>

      {gc ? (
        <div style={{ marginTop: 10, padding: 8, border: '1px solid #fcd34d', borderRadius: 6, background: '#fffbeb' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#92400e', marginBottom: 6 }}>
            {gc.r < 0 ? `Header · column ${gc.c + 1}` : `Cell · row ${gc.r + 1}, column ${gc.c + 1}`}
          </div>
          <textarea value={gc.r < 0 ? g.headers[gc.c] : selCell!.text} rows={2} onChange={e => setText(gc.r, gc.c, e.target.value)}
            style={{ ...S.input, resize: 'vertical', fontFamily: 'inherit', background: '#ffffff', color: '#111827', marginBottom: 4 }} />
          <select value="" onChange={e => { const v = e.target.value; if (!v) return
              const cur = gc.r < 0 ? g.headers[gc.c] : selCell!.text, tok = fieldToken ? fieldToken(v) : `{{${v}}}`
              setText(gc.r, gc.c, cur && !(gc.r < 0 && /^Column \d+$/.test(cur)) ? `${cur} ${tok}` : tok) }}
            style={{ ...S.input, background: '#ffffff', color: '#111827', marginBottom: 6 }}>
            <option value="">+ insert field…</option>
            {allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
          </select>
          {selCell && gc.r >= 0 && (<>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
              <Num value={selCell.fontSize ?? st.fontSize ?? 10} onChange={v => setCell(gc.r, gc.c, { fontSize: v })} title="Font size (pt)" />
              <Toggle on={selCell.bold ?? !!st.bold} label="B" onClick={() => setCell(gc.r, gc.c, { bold: !(selCell.bold ?? !!st.bold) })} bold />
              <Toggle on={!!selCell.italic} label="I" onClick={() => setCell(gc.r, gc.c, { italic: !selCell.italic })} italic />
              <input type="color" value={selCell.color || st.color || '#000000'} onChange={e => setCell(gc.r, gc.c, { color: e.target.value })} style={S.color} title="Text colour" />
              <input type="color" value={selCell.bg || '#ffffff'} onChange={e => setCell(gc.r, gc.c, { bg: e.target.value })} style={S.color} title="Cell background" />
              {selCell.bg && <button style={S.mini} onClick={() => setCell(gc.r, gc.c, { bg: undefined })} title="No fill">∅</button>}
            </div>
            <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
              {(['left', 'center', 'right'] as Align[]).map(a =>
                <Toggle key={a} on={(selCell.align || st.align || 'left') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => setCell(gc.r, gc.c, { align: a })} />)}
              <span style={{ width: 8 }} />
              {(['top', 'middle', 'bottom'] as VAlign[]).map(a =>
                <Toggle key={a} on={(selCell.vAlign || st.vAlign || 'middle') === a} label={a === 'top' ? '⤒' : a === 'middle' ? '↕' : '⤓'} onClick={() => setCell(gc.r, gc.c, { vAlign: a })} />)}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: '#6b7280', whiteSpace: 'nowrap' }} title="Merge this cell with the cells on its right">Merge cells →</span>
              {intIn(Math.max(1, selCell.colSpan || 1), n => setCell(gc.r, gc.c, { colSpan: Math.min(n, g.cols - gc.c) > 1 ? Math.min(n, g.cols - gc.c) : undefined }), g.cols - gc.c, 'How many columns this cell covers')}
            </div>
          </>)}
        </div>
      ) : (
        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 8 }}>Click a cell (here or on the page) to style it · double-click on the page to type.</div>
      )}
    </div>
  )
}

// ── Small inputs ─────────────────────────────────────────────────────────────
/** Number box. While it has the focus it shows what is being typed: the design still updates on every
 *  complete number, but a caller that clamps (min page width 30 …) no longer overwrites a half-typed
 *  value ("100" used to become 1 → 30 → 300). Empty / "-" / "." = no change yet (a negative angle can be
 *  typed). Leaving the box shows the value that was actually stored. */
function Num({ value, onChange, title }: { value: number; onChange: (v: number) => void; title?: string }) {
  const shown = Number.isFinite(value) ? String(value) : '0'
  const [draft, setDraft] = useState<string | null>(null)
  return <input type="number" step={0.5} value={draft ?? shown} title={title}
    onFocus={() => setDraft(shown)}
    onChange={e => {
      const s = e.target.value
      setDraft(s)
      const n = Number(s)
      if (s.trim() !== '' && s !== '-' && s !== '.' && Number.isFinite(n)) onChange(n)
    }}
    onBlur={() => setDraft(null)}
    onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur() }}
    style={{ ...styles.input, width: '100%', minWidth: 52 }} />
}

/** Text / number box that commits only on Enter or leaving it — for values where a half-typed value
 *  does damage (a grid shrunk to 1 column loses its cells; a SQL name that briefly equals another one).
 *  commit() returns an error message to refuse the value (the box goes back to the stored value). */
function CommitInput({ value, commit, type = 'text', min, max, title, style }: {
  value: string | number; commit: (v: string) => string | void
  type?: 'text' | 'number'; min?: number; max?: number; title?: string; style?: React.CSSProperties
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const done = (el: HTMLInputElement) => {
    if (draft === null || draft === String(value)) { setDraft(null); return }
    const err = commit(draft)
    if (err) { toast.error(err); el.select?.() }
    setDraft(null)
  }
  return <input type={type} min={min} max={max} step={type === 'number' ? 1 : undefined} title={title}
    value={draft ?? String(value)}
    onChange={e => setDraft(e.target.value)}
    onBlur={e => done(e.currentTarget)}
    onKeyDown={e => {
      if (e.key === 'Enter') { e.preventDefault(); done(e.currentTarget) }
      else if (e.key === 'Escape') { e.preventDefault(); setDraft(null) }
    }}
    style={style} />
}
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div style={{ marginBottom: 8 }}><div style={{ fontSize: 11, color: '#6b7280', marginBottom: 3 }}>{label}</div>{children}</div>
}
function Check({ label, v, on }: { label: string; v: boolean; on: (v: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#374151', cursor: 'pointer', margin: '4px 0', whiteSpace: 'nowrap' }}>
      <input type="checkbox" checked={!!v} onChange={e => on(e.target.checked)} />{label}
    </label>
  )
}
function Toggle({ on, label, onClick, bold, italic, underline }: { on: boolean; label: string; onClick: () => void; bold?: boolean; italic?: boolean; underline?: boolean }) {
  return <button onClick={onClick} style={{
    ...styles.mini, minWidth: 26, background: on ? '#dbeafe' : '#fff', borderColor: on ? '#2563eb' : '#d1d5db',
    fontWeight: bold ? 800 : 500, fontStyle: italic ? 'italic' : 'normal', textDecoration: underline ? 'underline' : 'none',
  }}>{label}</button>
}

const styles: Record<string, React.CSSProperties> = {
  toolbar: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', background: '#fff', borderBottom: '1px solid #e5e7eb', flexShrink: 0 },
  left: { width: 250, flexShrink: 0, background: '#fff', borderRight: '1px solid #e5e7eb', padding: 12, display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto', overflowX: 'hidden' },
  right: { width: 290, flexShrink: 0, background: '#fff', borderLeft: '1px solid #e5e7eb', padding: 14, overflowY: 'auto' },
  sectionTitle: { fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 },
  input: { width: '100%', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 12, background: '#fff', color: '#111827', boxSizing: 'border-box', outline: 'none' },
  btn: { padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap' },
  primary: { padding: '7px 14px', border: 'none', borderRadius: 6, background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
  mini: { padding: '2px 6px', border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', color: '#374151', fontSize: 11, cursor: 'pointer' },
  color: { width: 28, height: 26, padding: 0, border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', cursor: 'pointer' },
  fieldItem: { display: 'flex', justifyContent: 'space-between', gap: 6, padding: '4px 8px', margin: '2px 0', borderRadius: 5, border: '1px solid #e5e7eb', fontSize: 12, color: '#374151', cursor: 'grab', background: '#f9fafb' },
  bandLabel: { position: 'absolute', left: -2, top: -14, fontSize: 9, fontWeight: 700, letterSpacing: '0.08em' },
  bandResizer: { height: 6, cursor: 'ns-resize', background: 'repeating-linear-gradient(90deg, #cbd5e1 0 6px, transparent 6px 10px)', margin: '1px 0 16px' },
}


// ── Watermark (page panel) ──────────────────────────────────────────────────
function WatermarkProps({ wm, onChange, allHeaderFields }: {
  wm?: IWatermark; onChange: (w: IWatermark) => void; allHeaderFields: any[]
}) {
  const S = styles
  const w: IWatermark = wm ?? { enabled: false, kind: 'text', text: 'DRAFT', fontSize: 72, color: '#9ca3af', opacity: 0.12, angle: -35, size: 60 }
  const set = (p: Partial<IWatermark>) => onChange({ ...w, ...p })
  const pick = () => {
    const inp = document.createElement('input')
    inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/webp,image/svg+xml'
    inp.onchange = () => {
      const f = inp.files?.[0]; if (!f) return
      const r = new FileReader()
      r.onload = () => {
        const src = String(r.result)
        if (f.type === 'image/svg+xml') { set({ image: src }); return }
        const img = new Image()
        img.onload = () => {
          const k = Math.min(1, 800 / Math.max(img.width, img.height))
          const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
          c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
          set({ image: c.toDataURL('image/png') })
        }
        img.src = src
      }
      r.readAsDataURL(f)
    }
    inp.click()
  }
  return (
    <div style={{ marginTop: 14 }}>
      <div style={S.sectionTitle}>Watermark</div>
      <Check label="Print a watermark on every page" v={w.enabled} on={v => set({ enabled: v })} />
      {w.enabled && (
        <div style={{ marginTop: 6 }}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            <Toggle on={w.kind !== 'image'} label="Text" onClick={() => set({ kind: 'text' })} />
            <Toggle on={w.kind === 'image'} label="Image" onClick={() => set({ kind: 'image' })} />
          </div>
          {w.kind !== 'image' ? (
            <>
              <Row label="Text ({{field}} allowed)"><input value={w.text ?? ''} onChange={e => set({ text: e.target.value })} style={S.input} placeholder="DRAFT / COPY / {{status}}" /></Row>
              <Row label="Insert field">
                <select value="" onChange={e => { if (e.target.value) set({ text: `${w.text || ''}{{${e.target.value}}}` }) }} style={S.input}>
                  <option value="">— add {'{{field}}'} —</option>
                  {allHeaderFields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                </select>
              </Row>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: '#6b7280' }}>Size (pt)</span><Num value={w.fontSize ?? 72} onChange={v => set({ fontSize: v })} />
                <input type="color" value={w.color || '#9ca3af'} onChange={e => set({ color: e.target.value })} style={S.color} title="Colour" />
              </div>
            </>
          ) : (
            <div style={{ marginBottom: 6 }}>
              <button style={S.btn} onClick={pick}>{w.image ? 'Replace image…' : 'Upload image…'}</button>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
                <span style={{ fontSize: 11, color: '#6b7280' }}>Width (% of page)</span><Num value={w.size ?? 60} onChange={v => set({ size: Math.max(5, Math.min(100, v)) })} />
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: '#6b7280' }}>Opacity %</span>
            <Num value={Math.round((w.opacity ?? 0.12) * 100)} onChange={v => set({ opacity: Math.max(2, Math.min(100, v)) / 100 })} />
            <span style={{ fontSize: 11, color: '#6b7280' }}>Angle°</span>
            <Num value={w.angle ?? -35} onChange={v => set({ angle: Math.max(-90, Math.min(90, v)) })} />
          </div>
        </div>
      )}
    </div>
  )
}


// ── Page stamp (page panel) ─────────────────────────────────────────────────
function PageStampProps({ ps, onChange, margin, onMargin }: {
  ps?: IPageStamp; onChange: (v: IPageStamp) => void; margin: number; onMargin: (mm: number) => void
}) {
  const S = styles
  const v: IPageStamp = ps ?? { enabled: false, position: 'bottom', left: 'Printed by {{printedBy}}', center: 'Page {{page}} of {{pages}}', right: '{{printedAt}}', fontSize: 8, color: '#374151' }
  const set = (p: Partial<IPageStamp>) => onChange({ ...v, ...p })
  const tokens = ['{{page}}', '{{pages}}', '{{printedBy}}', '{{printedAt}}', '{{today}}', '{{datetime}}', '{{time}}']
  const slot = (key: 'left' | 'center' | 'right', label: string) => (
    <Row label={label}>
      <input value={v[key]} onChange={e => set({ [key]: e.target.value } as any)} style={S.input} placeholder="(empty)" />
    </Row>
  )
  return (
    <div style={{ marginTop: 14 }}>
      <div style={S.sectionTitle}>Page stamp</div>
      <Check label="Page no. / printed date & user on every page" v={v.enabled} on={e => set({ enabled: e })} />
      {v.enabled && (
        <div style={{ marginTop: 6 }}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            <Toggle on={v.position !== 'top'} label="Bottom" onClick={() => set({ position: 'bottom' })} />
            <Toggle on={v.position === 'top'} label="Top" onClick={() => set({ position: 'top' })} />
          </div>
          {slot('left', 'Left')}{slot('center', 'Centre')}{slot('right', 'Right')}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {tokens.map(tk => <code key={tk} style={{ fontSize: 10, background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>{tk}</code>)}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 11, color: '#6b7280' }}>Size (pt)</span><Num value={v.fontSize ?? 8} onChange={n => set({ fontSize: Math.max(5, Math.min(16, n)) })} />
            <input type="color" value={v.color || '#374151'} onChange={e => set({ color: e.target.value })} style={S.color} title="Colour" />
          </div>
          <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
            Printed inside the {v.position === 'top' ? 'top' : 'bottom'} page margin ({margin} mm).
            {margin < 7 && <> <span style={{ color: '#b45309' }}>Too small for the text —</span>{' '}
              <button style={{ ...S.mini, color: '#15803d' }} onClick={() => onMargin(8)}>set margin to 8 mm</button></>}
            {' '}Page numbers appear in the browser's print preview / PDF.
          </div>
        </div>
      )}
    </div>
  )
}


// ── Cross-tab editor ────────────────────────────────────────────────────────
function defaultCrossTab(fields: any[]): ICrossTab {
  const f = fields.filter((x: any) => x.name && x.name !== 'recid')
  const num = f.filter((x: any) => String(x.fieldType ?? '').toLowerCase() === 'numeric')
  const txt = f.filter((x: any) => String(x.fieldType ?? '').toLowerCase() !== 'numeric')
  return {
    rowFields: txt[0] ? [{ field: txt[0].name, caption: txt[0].caption || txt[0].name, width: 25 }] : [],
    colField: txt[1]?.name ?? txt[0]?.name ?? '', colCaption: '', colOrder: 'data', rowOrder: 'data',
    values: num[0] ? [{ field: num[0].name, caption: num[0].caption || num[0].name, agg: 'sum', format: 'number0' }] : [],
    cellWidth: 12, captionWidth: 22, totalWidth: 16, rowTotals: true, colTotals: true, totalCaption: 'Total', grandCaption: 'Grand Total',
  }
}

function CrossTabProps({ x, fields, onChange, hideWhenEmpty, onHide }: {
  x: ICrossTab; fields: any[]; onChange: (p: Partial<ICrossTab>) => void; hideWhenEmpty: boolean; onHide: (v: boolean) => void
}) {
  const S = styles
  const cap = (n: string) => fields.find((f: any) => f.name === n)?.caption || n
  const fieldSel = (value: string, on: (v: string) => void, allowEmpty = false) => (
    <select value={value} onChange={e => on(e.target.value)} style={S.input}>
      {(allowEmpty || !value) && <option value="">— field —</option>}
      {value && !fields.some((f: any) => f.name === value) && <option value={value}>{value}</option>}
      {fields.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
    </select>
  )
  const setRow = (i: number, p: any) => onChange({ rowFields: x.rowFields.map((r, j) => j === i ? { ...r, ...p } : r) })
  const setVal = (i: number, p: any) => onChange({ values: x.values.map((v, j) => j === i ? { ...v, ...p } : v) })
  const box = { border: '1px solid #e5e7eb', borderRadius: 6, padding: 8, marginBottom: 8, background: '#fff' }
  return (
    <div>
      <div style={{ ...S.sectionTitle, marginTop: 8 }}>Rows <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>(one line per distinct value)</span></div>
      {x.rowFields.map((r, i) => (
        <div key={i} style={box}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
            {fieldSel(r.field, v => setRow(i, { field: v, caption: r.caption && r.caption !== cap(r.field) ? r.caption : cap(v) }))}
            <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => onChange({ rowFields: x.rowFields.filter((_, j) => j !== i) })}>✕</button>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <input value={r.caption} onChange={e => setRow(i, { caption: e.target.value })} style={S.input} placeholder="Caption" />
            <div style={{ width: 70 }}><Num value={r.width} onChange={v => setRow(i, { width: v })} title="Width (mm)" /></div>
          </div>
        </div>
      ))}
      <button style={{ ...S.mini, marginBottom: 6 }} onClick={() => onChange({ rowFields: [...x.rowFields, { field: '', caption: '', width: 25 }] })}>＋ Row field</button>
      <Row label="Row order">
        <select value={x.rowOrder ?? 'data'} onChange={e => onChange({ rowOrder: e.target.value as any })} style={S.input}>
          <option value="data">As in the data</option><option value="asc">A → Z</option>
        </select>
      </Row>

      <div style={{ ...S.sectionTitle, marginTop: 12 }}>Columns <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>(one per distinct value)</span></div>
      <Row label="Column field">{fieldSel(x.colField, v => onChange({ colField: v }))}</Row>
      <Row label="Caption above the columns (optional)"><input value={x.colCaption ?? ''} onChange={e => onChange({ colCaption: e.target.value })} style={S.input} placeholder="e.g. SIZES" /></Row>
      <Row label="Column order">
        <select value={x.colOrder} onChange={e => onChange({ colOrder: e.target.value as any })} style={S.input}>
          <option value="data">As in the data</option><option value="asc">A → Z / 0 → 9</option><option value="desc">Z → A / 9 → 0</option>
          <option value="field">By a sequence field…</option>
        </select>
      </Row>
      {x.colOrder === 'field' && <Row label="Sequence field (e.g. size order no.)">{fieldSel(x.colOrderField ?? '', v => onChange({ colOrderField: v }), true)}</Row>}

      <div style={{ ...S.sectionTitle, marginTop: 12 }}>Values <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>(several = stacked)</span></div>
      {x.values.map((v, i) => (
        <div key={i} style={box}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
            {fieldSel(v.field, f => setVal(i, { field: f, caption: v.caption && v.caption !== cap(v.field) ? v.caption : cap(f) }))}
            <button style={{ ...S.mini, color: '#b91c1c' }} onClick={() => onChange({ values: x.values.filter((_, j) => j !== i) })}>✕</button>
          </div>
          <input value={v.caption} onChange={e => setVal(i, { caption: e.target.value })} style={{ ...S.input, marginBottom: 4 }} placeholder="Caption (e.g. Order Qty)" />
          <div style={{ display: 'flex', gap: 4 }}>
            <select value={v.agg} onChange={e => setVal(i, { agg: e.target.value })} style={S.input}>
              <option value="sum">Sum</option><option value="count">Count</option><option value="avg">Average</option><option value="min">Min</option><option value="max">Max</option>
            </select>
            <select value={v.format} onChange={e => setVal(i, { format: e.target.value })} style={S.input}>
              {FORMATS.filter(f => !['words', 'image', 'date'].includes(f.v)).map(f => <option key={f.v} value={f.v}>{f.l}</option>)}
            </select>
          </div>
        </div>
      ))}
      <button style={{ ...S.mini, marginBottom: 6 }} onClick={() => onChange({ values: [...x.values, { field: '', caption: '', agg: 'sum', format: 'number0' }] })}>＋ Value</button>

      <div style={{ ...S.sectionTitle, marginTop: 12 }}>Totals & widths</div>
      <Check label="Total column (right)" v={x.rowTotals} on={v => onChange({ rowTotals: v })} />
      {x.rowTotals && <Row label="Total caption"><input value={x.totalCaption} onChange={e => onChange({ totalCaption: e.target.value })} style={S.input} /></Row>}
      <Check label="Grand total rows (bottom)" v={x.colTotals} on={v => onChange({ colTotals: v })} />
      {x.colTotals && <Row label="Grand total caption"><input value={x.grandCaption} onChange={e => onChange({ grandCaption: e.target.value })} style={S.input} /></Row>}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 6, alignItems: 'center', margin: '6px 0' }}>
        <span style={{ fontSize: 11, color: '#6b7280' }}>Column width</span><Num value={x.cellWidth} onChange={v => onChange({ cellWidth: Math.max(4, v) })} />
        {x.values.length > 1 && <><span style={{ fontSize: 11, color: '#6b7280' }}>Value caption width</span><Num value={x.captionWidth} onChange={v => onChange({ captionWidth: Math.max(5, v) })} /></>}
        {x.rowTotals && <><span style={{ fontSize: 11, color: '#6b7280' }}>Total width</span><Num value={x.totalWidth} onChange={v => onChange({ totalWidth: Math.max(5, v) })} /></>}
      </div>
      <Check label="Hide the whole table when it has no records" v={hideWhenEmpty} on={onHide} />
      <div style={{ fontSize: 11, color: '#9ca3af', lineHeight: 1.5, marginTop: 4 }}>
        Widths are mm; if all columns are wider than the table, they shrink to fit. Table width / “beside previous table” work as for lists.
      </div>
    </div>
  )
}


// ── Multi-selection panel ───────────────────────────────────────────────────
function GroupProps({ count, els, primary, onAlign, onStyle, onLabelStyle, onDelete, onDuplicate, onClear }: {
  count: number; els: IPrintElement[]; primary: IPrintElement
  onAlign: (how: any) => void; onStyle: (p: Partial<IPrintStyle>) => void; onLabelStyle: (p: Partial<ILabelStyle>) => void
  onDelete: () => void; onDuplicate: () => void; onClear: () => void
}) {
  const S = styles
  const B = (how: string, label: string, title: string, disabled = false) => (
    <button key={how} style={{ ...S.mini, minWidth: 34, opacity: disabled ? 0.4 : 1 }} disabled={disabled} title={title} onClick={() => onAlign(how)}>{label}</button>
  )
  const texts = els.filter(e => e.type === 'text' || e.type === 'field')
  const fields = els.filter(e => e.type === 'field')
  const st = (texts[0]?.style || {}) as IPrintStyle
  return (
    <div>
      <div style={{ ...S.sectionTitle, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        {count} selected
        <span style={{ display: 'flex', gap: 4 }}>
          <button style={S.mini} onClick={onDuplicate} title="Duplicate all (Ctrl+D)">⧉</button>
          <button style={{ ...S.mini, color: '#b91c1c' }} onClick={onDelete} title="Delete all (Delete)">🗑</button>
        </span>
      </div>
      <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 8, lineHeight: 1.5 }}>
        Aligns to the selection's edges; <b>same size</b> copies the element clicked last (dark outline:
        {' '}{(primary as any).label || (primary as any).text || primary.type}).
      </div>
      <Row label="Align">
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {B('left', '⇤', 'Align left edges')}{B('hcenter', '↔', 'Align centres (horizontal)')}{B('right', '⇥', 'Align right edges')}
          <span style={{ width: 6 }} />
          {B('top', '⤒', 'Align top edges')}{B('vmiddle', '↕', 'Align middles (vertical)')}{B('bottom', '⤓', 'Align bottom edges')}
        </div>
      </Row>
      <Row label="Distribute (equal gaps)">
        <div style={{ display: 'flex', gap: 4 }}>
          {B('distH', '⇹ Across', 'Equal horizontal gaps', count < 3)}{B('distV', '⇳ Down', 'Equal vertical gaps', count < 3)}
        </div>
      </Row>
      <Row label="Same size as the last clicked">
        <div style={{ display: 'flex', gap: 4 }}>
          {B('sameW', 'Width', 'Same width')}{B('sameH', 'Height', 'Same height')}{B('sameSize', 'Both', 'Same width and height')}
        </div>
      </Row>
      {texts.length > 0 && (
        <>
          <div style={{ ...S.sectionTitle, marginTop: 12 }}>{fields.length ? 'Value / text style' : 'Text style'} ({texts.length})</div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
            <Num value={st.fontSize ?? 10} onChange={v => onStyle({ fontSize: v })} title="Font size (pt)" />
            <Toggle on={!!st.bold} label="B" onClick={() => onStyle({ bold: !st.bold })} bold />
            <Toggle on={!!st.italic} label="I" onClick={() => onStyle({ italic: !st.italic })} italic />
            <input type="color" value={st.color || '#000000'} onChange={e => onStyle({ color: e.target.value })} style={S.color} title="Colour" />
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
            {(['left', 'center', 'right'] as Align[]).map(a =>
              <Toggle key={a} on={(st.align || 'left') === a} label={a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'} onClick={() => onStyle({ align: a })} />)}
          </div>
        </>
      )}
      {fields.length > 0 && (() => {
        const ls = ((fields[0] as any).labelStyle || {}) as ILabelStyle
        return (
          <>
            <div style={{ ...S.sectionTitle, marginTop: 12 }}>Label style ({fields.length} fields)</div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
              <Num value={ls.fontSize ?? st.fontSize ?? 10} onChange={v => onLabelStyle({ fontSize: v })} title="Label font size (pt)" />
              <Toggle on={!!ls.bold} label="B" onClick={() => onLabelStyle({ bold: !ls.bold })} bold />
              <Toggle on={!!ls.italic} label="I" onClick={() => onLabelStyle({ italic: !ls.italic })} italic />
              <input type="color" value={ls.color || '#000000'} onChange={e => onLabelStyle({ color: e.target.value })} style={S.color} title="Label colour" />
            </div>
          </>
        )
      })()}
      <button style={{ ...S.btn, marginTop: 10 }} onClick={onClear}>Clear selection (Esc)</button>
      <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 10, lineHeight: 1.5 }}>
        Ctrl/Shift+click adds or removes an element · drag on empty band area selects by box · Ctrl+A selects the whole band ·
        drag or arrow keys move all · Delete removes all.
      </div>
    </div>
  )
}