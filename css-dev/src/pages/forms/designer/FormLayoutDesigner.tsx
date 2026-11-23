import { useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { IDocumentData } from '../../../types/form'
import PageLayoutDesigner from './PageLayoutDesigner'

/**
 * Designer tab — visual layout of the form.
 *
 * It edits ONLY properties css-app already reads, so nothing else has to change:
 *   • field order / group      → group.items order (drag & drop)
 *   • field width (header DC)  → field.colWith  = number of the group's columns (resize handle)
 *   • field width (grid DC)    → field.colWith  = size unit, px = colWith*10+50 (resize handle)
 *   • group columns            → group.cols
 *   • grid DC                  → doc.tableWidth (%), doc.height (px)
 *   • DC order                 → docs array order (drag & drop)
 */
interface Props {
  docs: IDocumentData[]
  setDocs: Dispatch<SetStateAction<IDocumentData[]>>
  form: any
  onFormChange: (f: any) => void
}

const PRIMARY = '#0747bd'
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n))
// same mapping as css-app GridDocumentView.colWidthPx
const gridPx = (cw?: number) => (!cw ? 150 : cw > 150 ? clamp(cw, 60, 800) : clamp(cw * 10 + 50, 60, 800))

/** Same resolution css-app uses: base field from doc.fields, overridden by item.field */
const resolve = (doc: IDocumentData, item: any) => {
  const base: any = doc.fields.find((f: any) => String(f.key) === String(item.id) || f.name === item.name)
  if (!base) return null
  return item.field ? { ...base, ...item.field } : base
}

export default function FormLayoutDesigner({ docs, setDocs, form, onFormChange }: Props) {
  const [mode, setMode] = useState<'page' | 'fields'>('page')
  const [sel, setSel] = useState(0)
  const [dragField, setDragField] = useState<{ key: string } | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const [overGid, setOverGid] = useState<string | null>(null)
  const [dragDoc, setDragDoc] = useState<number | null>(null)
  const [overDoc, setOverDoc] = useState<number | null>(null)
  const [preview, setPreview] = useState<{ key: string; value: number } | null>(null)
  const resizing = useRef(false)

  const di = clamp(sel, 0, Math.max(0, docs.length - 1))
  const doc = docs[di]
  if (!doc) return <div style={{ padding: 24, color: '#6b7280' }}>No documents yet.</div>

  const patchDoc = (patch: Partial<IDocumentData>) =>
    setDocs(p => p.map((d, i) => (i === di ? { ...d, ...patch } : d)))

  // ── field width ────────────────────────────────────────────────────────────
  const setColWith = (key: string, value: number) =>
    setDocs(p => p.map((d, i) => i !== di ? d : ({
      ...d,
      fields: d.fields.map((f: any) => String(f.key) === key ? { ...f, colWith: value } : f),
      groups: d.groups.map(g => ({
        ...g,
        items: g.items.map((it: any) => String(it.id) === key && it.field ? { ...it, field: { ...it.field, colWith: value } } : it),
      })),
    })))

  const setGroupCols = (gid: string, cols: number) =>
    patchDoc({ groups: doc.groups.map(g => (String(g.id) === gid ? { ...g, cols } : g)) })

  // ── field drag & drop (reorder / move between groups) ──────────────────────
  const moveField = (toGid: string, beforeKey: string | null) => {
    if (!dragField || dragField.key === beforeKey) return
    const groups = doc.groups.map(g => ({ ...g, items: [...g.items] }))
    let moved: any = null
    for (const g of groups) {
      const i = g.items.findIndex(it => String(it.id) === dragField.key)
      if (i !== -1) { [moved] = g.items.splice(i, 1); break }
    }
    const dst = groups.find(g => String(g.id) === toGid)
    if (!moved || !dst) return
    const at = beforeKey ? dst.items.findIndex(it => String(it.id) === beforeKey) : -1
    if (at === -1) dst.items.push(moved); else dst.items.splice(at, 0, moved)
    patchDoc({ groups })
  }

  // ── DC drag & drop (order) ─────────────────────────────────────────────────
  const moveDoc = (from: number, to: number) => {
    if (from === to) return
    const next = [...docs]
    const [m] = next.splice(from, 1)
    next.splice(to, 0, m)
    setDocs(next)
    setSel(to)
  }

  // ── resize (pointer capture; preview locally, commit on release) ───────────
  const startResize = (e: React.PointerEvent, key: string, cardEl: HTMLElement, gridEl: HTMLElement | null, cols: number) => {
    e.preventDefault(); e.stopPropagation()
    resizing.current = true
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    const left = cardEl.getBoundingClientRect().left
    const track = gridEl ? (gridEl.getBoundingClientRect().width / cols) : 0
    let last = 0
    const calc = (x: number) => doc.asGrid
      ? clamp(Math.round((clamp(x - left, 60, 800) - 50) / 10), 1, 150)
      : clamp(Math.round((x - left) / track), 1, cols)
    const move = (ev: PointerEvent) => { last = calc(ev.clientX); setPreview({ key, value: last }) }
    const up = (ev: PointerEvent) => {
      handle.releasePointerCapture(ev.pointerId)
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      last = calc(ev.clientX)
      setColWith(key, last)
      setPreview(null)
      resizing.current = false
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }

  // ── field card ─────────────────────────────────────────────────────────────
  const card = (f: any, key: string, cols: number, gridRef: { current: HTMLDivElement | null }) => {
    const cw = preview?.key === key ? preview.value : f.colWith
    const isGrid = !!doc.asGrid
    const span = isGrid ? 1 : clamp(Number(cw) || cols, 1, cols)
    let cardEl: HTMLDivElement | null = null
    return (
      <div
        key={key}
        ref={el => { cardEl = el }}
        draggable={!resizing.current}
        onDragStart={e => { if (resizing.current) { e.preventDefault(); return } setDragField({ key }); e.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => { setDragField(null); setOverKey(null); setOverGid(null) }}
        onDragOver={e => { if (dragField) { e.preventDefault(); e.stopPropagation(); setOverKey(key) } }}
        onDrop={e => {
          e.preventDefault(); e.stopPropagation()
          const g = doc.groups.find(g => g.items.some((it: any) => String(it.id) === key))
          if (g) moveField(String(g.id), key)
          setDragField(null); setOverKey(null); setOverGid(null)
        }}
        style={{
          gridColumn: isGrid ? undefined : `span ${span}`,
          width: isGrid ? gridPx(Number(cw) || undefined) : undefined,
          flexShrink: isGrid ? 0 : undefined,
          position: 'relative', boxSizing: 'border-box', minHeight: 46, padding: '6px 14px 6px 8px',
          background: f.hidden ? '#f9fafb' : '#fff',
          border: `1px ${f.hidden ? 'dashed' : 'solid'} ${overKey === key ? PRIMARY : '#cbd5e1'}`,
          borderLeft: overKey === key && dragField ? `4px solid ${PRIMARY}` : undefined,
          borderRadius: 6, cursor: 'grab', opacity: dragField?.key === key ? 0.4 : f.hidden ? 0.65 : 1,
          overflow: 'hidden', userSelect: 'none',
        }}
        title={`${f.name}${f.hidden ? ' (hidden)' : ''} — drag to move, drag the right edge to resize`}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {f.caption || f.name}{f.allowEmpty === false ? <span style={{ color: '#dc2626' }}> *</span> : null}
        </div>
        <div style={{ fontSize: 10, color: '#6b7280', fontFamily: 'monospace', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {f.name} · {f.modeOfEntry}
        </div>
        <span style={{
          position: 'absolute', right: 8, bottom: 3, fontSize: 9, fontWeight: 700, color: PRIMARY,
          background: '#eff6ff', borderRadius: 4, padding: '0 4px',
        }}>{isGrid ? `${cw ?? 10}` : `${span}/${cols}`}</span>
        <div
          onPointerDown={e => cardEl && startResize(e, key, cardEl, gridRef.current, cols)}
          draggable={false}
          style={{ position: 'absolute', top: 0, right: 0, width: 8, height: '100%', cursor: 'ew-resize', background: preview?.key === key ? PRIMARY : 'transparent', borderRight: `3px solid ${PRIMARY}55` }}
        />
      </div>
    )
  }

  // ── groups ─────────────────────────────────────────────────────────────────
  const groupBlock = (g: IDocumentData['groups'][number]) => {
    const gid = String(g.id)
    const cols = clamp(Number(g.cols) || 24, 1, 24)
    const gridRef: { current: HTMLDivElement | null } = { current: null }
    const items = (g.items || []).map((it: any) => ({ it, f: resolve(doc, it) })).filter(x => x.f && !x.f.hidden)   // hidden fields are not laid out by css-app — keep them out of the designer
    return (
      <div key={gid} style={{ marginBottom: 14, border: `1px solid ${overGid === gid && dragField ? PRIMARY : '#e5e7eb'}`, borderRadius: 8, background: '#fff' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', background: '#f3f4f6', borderBottom: '1px solid #e5e7eb', borderRadius: '8px 8px 0 0' }}>
          <strong style={{ fontSize: 12, color: '#111827' }}>{g.title || 'Group'}</strong>
          <span style={{ fontSize: 11, color: '#6b7280' }}>{items.length} fields</span>
          {!doc.asGrid && (
            <label style={{ marginLeft: 'auto', fontSize: 11, color: '#374151', display: 'flex', alignItems: 'center', gap: 6 }}>
              Columns
              <input type="number" min={1} max={24} value={cols}
                onChange={e => setGroupCols(gid, clamp(parseInt(e.target.value) || 1, 1, 24))}
                style={{ width: 54, padding: '2px 6px', border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12 }} />
            </label>
          )}
        </div>
        <div
          ref={el => { gridRef.current = el }}
          onDragOver={e => { if (dragField) { e.preventDefault(); setOverGid(gid); setOverKey(null) } }}
          onDrop={e => { e.preventDefault(); moveField(gid, null); setDragField(null); setOverKey(null); setOverGid(null) }}
          style={doc.asGrid
            ? { display: 'flex', gap: 4, padding: 10, overflowX: 'auto', minHeight: 62 }
            : { display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 6, padding: 10, minHeight: 62, alignItems: 'start' }}
        >
          {items.length === 0 && <div style={{ gridColumn: '1 / -1', color: '#9ca3af', fontSize: 12, padding: 8 }}>Drop fields here</div>}
          {items.map(({ it, f }) => card(f, String(it.id), cols, gridRef))}
        </div>
      </div>
    )
  }

  const fieldsView = (
    <div style={{ flex: 1, display: 'flex', minHeight: 0, background: '#f8fafc' }}>
      {/* ── DC list (drag to reorder) ── */}
      <div style={{ width: 200, flexShrink: 0, borderRight: '1px solid #e5e7eb', background: '#fff', overflowY: 'auto', padding: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', marginBottom: 8 }}>Documents</div>
        {docs.map((d, i) => (
          <div key={String(d.id ?? d.name)}
            draggable
            onClick={() => setSel(i)}
            onDragStart={() => setDragDoc(i)}
            onDragEnd={() => { setDragDoc(null); setOverDoc(null) }}
            onDragOver={e => { if (dragDoc !== null) { e.preventDefault(); setOverDoc(i) } }}
            onDrop={e => { e.preventDefault(); if (dragDoc !== null) moveDoc(dragDoc, i); setDragDoc(null); setOverDoc(null) }}
            style={{
              padding: '8px 10px', marginBottom: 6, borderRadius: 6, cursor: 'grab', fontSize: 12,
              border: `1px solid ${i === di ? PRIMARY : overDoc === i && dragDoc !== null ? PRIMARY : '#e5e7eb'}`,
              background: i === di ? '#eff6ff' : '#fff', opacity: dragDoc === i ? 0.4 : 1,
              borderTop: overDoc === i && dragDoc !== null && dragDoc !== i ? `3px solid ${PRIMARY}` : undefined,
            }}>
            <div style={{ fontWeight: 600, color: '#111827' }}>{d.caption || d.name}</div>
            <div style={{ fontSize: 10, color: '#6b7280', fontFamily: 'monospace' }}>{d.name} · {d.asGrid ? 'grid' : 'header'} · {d.fields.length} fields</div>
          </div>
        ))}
        <div style={{ fontSize: 10, color: '#9ca3af', lineHeight: 1.5, marginTop: 6 }}>
          Drag to change the order. The first document is the master — keep it first.
        </div>
      </div>

      {/* ── Canvas ── */}
      <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{doc.caption || doc.name} <span style={{ fontWeight: 400, color: '#6b7280', fontSize: 12 }}>({doc.asGrid ? 'Grid' : 'Header'} document)</span></h3>
          {doc.asGrid && (
            <>
              <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                Table width {doc.tableWidth ?? 100}%
                <input type="range" min={20} max={100} step={5} value={doc.tableWidth ?? 100}
                  onChange={e => patchDoc({ tableWidth: parseInt(e.target.value) })} />
              </label>
              <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                Height (px, 0 = auto)
                <input type="number" min={0} step={10} value={doc.height || 0}
                  onChange={e => patchDoc({ height: Math.max(0, parseInt(e.target.value) || 0) })}
                  style={{ width: 70, padding: '2px 6px', border: '1px solid #d1d5db', borderRadius: 4 }} />
              </label>
            </>
          )}
        </div>
        <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 12 }}>
          {doc.asGrid
            ? 'Drag a column to reorder it. Drag its right edge to change the width (the number is the colWith unit; px = unit × 10 + 50).'
            : 'Drag a field to reorder it or move it to another group. Drag its right edge to change how many columns it spans (n / group columns).'}
        </div>
        {doc.groups.map(groupBlock)}
      </div>
    </div>
  )

  const tab = (m: 'page' | 'fields', label: string) => (
    <button onClick={() => setMode(m)} style={{
      padding: '8px 16px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13,
      fontWeight: mode === m ? 700 : 500, color: mode === m ? '#111' : '#6b7280',
      borderBottom: mode === m ? `2px solid ${PRIMARY}` : '2px solid transparent',
    }}>{label}</button>
  )
  return (
    <div className="fld-designer" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, color: '#111827' }}>
      {/* The app's global (dark) input/button styles must not leak into the designer canvas */}
      <style>{`
        .fld-designer { color: #111827; }
        .fld-designer input:not([type=checkbox]), .fld-designer select { background: #fff !important; color: #111827 !important; border: 1px solid #d1d5db; border-radius: 4px; }
        .fld-designer input[type=checkbox] { accent-color: #0747bd; }
        .fld-designer button { background: #fff; color: #111827; border: 1px solid #d1d5db; border-radius: 4px; cursor: pointer; }
      `}</style>
      <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', background: '#fff', padding: '0 12px', flexShrink: 0 }}>
        {tab('page', '▦ Page layout (areas & tabs)')}
        {tab('fields', '☰ Field layout (order & width)')}
      </div>
      {mode === 'page'
        ? <PageLayoutDesigner docs={docs} form={form} onFormChange={onFormChange} />
        : fieldsView}
    </div>
  )
}