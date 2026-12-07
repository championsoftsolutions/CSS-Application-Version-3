/**
 * RowEntryPopup — a grid row's fields as a form popup (css-dev DC property "Row Entry": Popup / Both).
 *
 * Shared by the normal grid (GridDocumentView) and the pop grid (SubGridDialog). The caller keeps the
 * row state and passes `renderField` — the grid's own SmartField bound to its own set-cell — so
 * expressions, Fill, dependent options and actions behave exactly as in the grid. This component owns
 * only the window: layout, focus, Tab trap, Esc / Ctrl+Enter, move (title bar) and resize (edges /
 * corners), with the last size and place remembered per form + DC.
 */
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface RowEntryField { name: string; caption?: string; allowEmpty?: boolean; multiLine?: boolean }

// what can take the focus inside a field (an input, or a Select's tabindex=0 trigger)
const FIELD_FOCUSABLE = [
  '[data-rowform-field] input:not([disabled]):not([readonly]):not([type="hidden"])',
  '[data-rowform-field] textarea:not([disabled]):not([readonly])',
  '[data-rowform-field] select:not([disabled])',
  '[data-rowform-field] [tabindex="0"]:not([aria-disabled="true"])',
].join(', ')
const ANY_FOCUSABLE = `${FIELD_FOCUSABLE}, button:not([disabled])`

type Box = { x: number; y: number; w: number; h: number }

/** Previous / Next row: the caller checks + commits the current row, then opens the other one */
export interface RowEntryNav {
  pos: number                      // 1-based place of this row in the grid
  total: number
  canPrev: boolean
  canNext: boolean
  nextIsNew?: boolean              // Next on the last row adds a new row (Allow New Row)
  onPrev: () => void
  onNext: () => void
}

export function RowEntryPopup({ title, fields, captionOf, cols, width, storeKey, primary, errors, isNew, canAddMore,
  zIndex = 1100, focusKey, nav, readOnly = false, renderField, onCancel, onOk }: {
  title: string
  fields: RowEntryField[]
  captionOf: (f: RowEntryField) => string
  cols: number
  width: number
  storeKey: string                 // localStorage key for the remembered size / place
  primary: string
  errors: Record<string, string>
  isNew: boolean
  canAddMore: boolean              // show "Save & Add Row"
  zIndex?: number
  focusKey: string                 // changes when another row opens → focus the first field again
  nav?: RowEntryNav
  /** view only (form / DC / row read-only, grid disabled): no OK / Save & Add, Cancel reads "Close" */
  readOnly?: boolean
  renderField: (f: RowEntryField) => React.ReactNode
  onCancel: () => void
  onOk: (thenAdd?: boolean) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const mobile = useIsMobileView()
  const [z] = useState(() => topLayerZ(zIndex))
  const fit = (b: Box): Box => {
    const w = Math.min(Math.max(360, b.w), window.innerWidth - 16)
    const h = Math.min(Math.max(220, b.h), window.innerHeight - 16)
    return { w, h, x: Math.min(Math.max(8, b.x), window.innerWidth - w - 8), y: Math.min(Math.max(8, b.y), window.innerHeight - h - 8) }
  }
  const [box, setBox] = useState<Box | null>(() => {
    try { const v = JSON.parse(localStorage.getItem(storeKey) || 'null'); return v && v.w > 0 ? fit(v) : null } catch { return null }
  })
  const save = (b: Box | null) => {
    try { if (b) localStorage.setItem(storeKey, JSON.stringify(b)); else localStorage.removeItem(storeKey) } catch { /* private mode */ }
  }
  /** mode 'move' (title bar) or a resize edge: 'e' 's' 'se' 'w' 'n' … */
  const startDrag = (e: React.MouseEvent, mode: string) => {
    if (e.button !== 0 || !boxRef.current || mobile) return
    e.preventDefault(); e.stopPropagation()
    const r = boxRef.current.getBoundingClientRect()
    const start = { mx: e.clientX, my: e.clientY, x: r.left, y: r.top, w: r.width, h: r.height }
    let last: Box = { x: start.x, y: start.y, w: start.w, h: start.h }
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - start.mx, dy = ev.clientY - start.my
      const b = { x: start.x, y: start.y, w: start.w, h: start.h }
      if (mode === 'move') { b.x += dx; b.y += dy }
      else {
        if (mode.includes('e')) b.w = start.w + dx
        if (mode.includes('s')) b.h = start.h + dy
        if (mode.includes('w')) { b.w = start.w - dx; b.x = start.x + dx }
        if (mode.includes('n')) { b.h = start.h - dy; b.y = start.y + dy }
      }
      last = fit(b); setBox(last)
    }
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      document.body.style.userSelect = ''
      save(last)
    }
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }
  // the first editable field in field order — a Select (div tabindex=0) counts, a read-only one does not
  useEffect(() => {
    // read-only: nothing to type in, so the Close button takes the focus (Esc / PageUp / PageDown work)
    const t = setTimeout(() => {
      const w = wrapRef.current
      if (!w) return
      const el = (readOnly ? null : w.querySelector<HTMLElement>(FIELD_FOCUSABLE))
        ?? [...w.querySelectorAll<HTMLElement>('button:not([disabled])')].pop()
      el?.focus()
    }, 80)
    return () => clearTimeout(t)
  }, [focusKey, readOnly])

  return createPortal(
    <div ref={wrapRef} role="dialog" aria-modal="true" aria-label={title}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape') { e.preventDefault(); onCancel() }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (readOnly) onCancel(); else onOk() }
        // PageUp / PageDown = Previous / Next row (not while a dropdown list is open)
        else if (nav && (e.key === 'PageUp' || e.key === 'PageDown') && !(e.target as HTMLElement).closest?.('[role="listbox"]')) {
          e.preventDefault()
          if (e.key === 'PageUp' && nav.canPrev) nav.onPrev()
          if (e.key === 'PageDown' && nav.canNext) nav.onNext()
        }
        else if (e.key === 'Tab' && wrapRef.current) {
          // focus stays in the popup: Tab past OK goes back to the first field (Shift+Tab the other way)
          const list = [...wrapRef.current.querySelectorAll<HTMLElement>(ANY_FOCUSABLE)].filter(el => el.offsetParent !== null)
          if (!list.length) return
          const first = wrapRef.current.querySelector<HTMLElement>(FIELD_FOCUSABLE) ?? list[0]
          const last = list[list.length - 1], act = document.activeElement
          if (!e.shiftKey && act === last) { e.preventDefault(); first.focus() }
          else if (e.shiftKey && act === first) { e.preventDefault(); last.focus() }
        }
      }}
      style={{ position: 'fixed', inset: 0, zIndex: z, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div ref={boxRef}
        style={{
          ...(box && !mobile
            ? { position: 'fixed', left: box.x, top: box.y, width: box.w, height: box.h }
            : { position: 'relative', width: mobile ? '100%' : Math.min(window.innerWidth - 24, width), maxHeight: 'calc(100vh - 24px)' }),
          background: '#fff', borderRadius: 10, boxShadow: '0 24px 64px rgba(0,0,0,.28)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: 'var(--pf-font)' }}>
        {/* resize handles — edges and corners */}
        {([
          ['n',  { top: 0, left: 10, right: 10, height: 6, cursor: 'ns-resize' }],
          ['s',  { bottom: 0, left: 10, right: 10, height: 6, cursor: 'ns-resize' }],
          ['e',  { right: 0, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' }],
          ['w',  { left: 0, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' }],
          ['ne', { top: 0, right: 0, width: 12, height: 12, cursor: 'nesw-resize' }],
          ['nw', { top: 0, left: 0, width: 12, height: 12, cursor: 'nwse-resize' }],
          ['se', { bottom: 0, right: 0, width: 14, height: 14, cursor: 'nwse-resize',
            // visible grip, so the corner reads as "resize"
            background: 'linear-gradient(135deg, transparent 55%, #94a3b8 55%, #94a3b8 62%, transparent 62%, transparent 72%, #94a3b8 72%, #94a3b8 79%, transparent 79%)' }],
          ['sw', { bottom: 0, left: 0, width: 12, height: 12, cursor: 'nesw-resize' }],
        ] as [string, React.CSSProperties][]).map(([m, st]) => (
          <div key={m} data-rowform-resize={m} onMouseDown={e => startDrag(e, m)} style={{ position: 'absolute', zIndex: 3, ...st }} />
        ))}
        <div onMouseDown={e => startDrag(e, 'move')}
          onDoubleClick={() => { setBox(null); save(null) }}
          title="Drag to move · double-click to reset size and place"
          style={{ padding: '10px 16px', background: primary, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            flexShrink: 0, cursor: 'move', userSelect: 'none' }}>
          <span style={{ fontSize: 14, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {title}
            {readOnly && <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.04em', padding: '2px 8px', borderRadius: 999,
              background: 'rgba(255,255,255,.2)', border: '1px solid rgba(255,255,255,.45)' }}>READ ONLY</span>}
          </span>
          <button type="button" tabIndex={-1} onMouseDown={e => e.stopPropagation()} onClick={onCancel} aria-label="Close (Esc)" title="Close (Esc)"
            style={{ border: 'none', background: 'transparent', color: '#fff', fontSize: 16, cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>
        <div style={{ padding: '14px 16px', overflowY: 'auto', flex: 1,
          display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: '12px 16px', alignContent: 'start' }}>
          {fields.map(f => (
            <div key={f.name} data-rowform-field={f.name} style={{ minWidth: 0, gridColumn: f.multiLine && cols > 1 ? '1 / -1' : undefined }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 4 }}>
                {captionOf(f)}{f.allowEmpty === false && <span style={{ color: '#dc2626', marginLeft: 3 }}>*</span>}
              </label>
              {renderField(f)}
              {errors[f.name] && <div style={{ fontSize: 11, color: '#dc2626', marginTop: 3 }}>{errors[f.name]}</div>}
            </div>
          ))}
        </div>
        <div style={{ padding: '10px 16px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
          {nav ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}
              title={readOnly ? 'PageUp / PageDown · Esc to close' : 'PageUp / PageDown · Esc to cancel · Ctrl+Enter to save'}>
              <button type="button" onClick={nav.onPrev} disabled={!nav.canPrev} aria-label="Previous row (PageUp)" title="Previous row (PageUp)"
                style={navBtn(nav.canPrev, primary)}>‹ Previous</button>
              <span style={{ fontSize: 12, color: '#6b7280', minWidth: 74, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
                {isNew ? 'New row' : `Row ${nav.pos} of ${nav.total}`}
              </span>
              <button type="button" onClick={nav.onNext} disabled={!nav.canNext}
                aria-label={nav.nextIsNew ? 'Next — new row (PageDown)' : 'Next row (PageDown)'} title={nav.nextIsNew ? 'Save and add a new row (PageDown)' : 'Next row (PageDown)'}
                style={navBtn(nav.canNext, primary)}>{nav.nextIsNew ? 'New Row ›' : 'Next ›'}</button>
            </div>
          ) : <span style={{ fontSize: 11, color: '#9ca3af' }}>{readOnly ? 'Esc to close' : 'Esc to cancel · Ctrl+Enter to save'}</span>}
          <div style={{ display: 'flex', gap: 8 }}>
            {readOnly ? (
              <button type="button" onClick={onCancel}
                style={{ padding: '7px 22px', borderRadius: 6, border: 'none', background: primary, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Close</button>
            ) : <>
            <button type="button" onClick={onCancel}
              style={{ padding: '7px 16px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
            {isNew && canAddMore && (
              <button type="button" onClick={() => onOk(true)}
                style={{ padding: '7px 16px', borderRadius: 6, border: `1px solid ${primary}`, background: '#fff', color: primary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Save &amp; Add Row</button>
            )}
            <button type="button" onClick={() => onOk()}
              style={{ padding: '7px 22px', borderRadius: 6, border: 'none', background: primary, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>OK</button>
            </>}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** z-index for a window opened now: above whatever window is already open (a form opened as a
 *  popup window sits at 2000+, the Row Entry popup above it …), but below the dropdown lists
 *  (9999) and the row menu (10000), so a Select inside it still shows. Read once, on open. */
/** Mobile view (phone width, < 768px): grid DCs always add / edit rows in the Row Entry popup */
export const MOBILE_VIEW_MAX = 767
export function useIsMobileView(): boolean {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.innerWidth <= MOBILE_VIEW_MAX)
  useEffect(() => {
    const on = () => setM(window.innerWidth <= MOBILE_VIEW_MAX)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return m
}
/** Row Entry popup columns: mobile view → the DC's Mobile Columns (default 1), else Columns (default 2) */
export function rowEntryColsOf(doc: any, mobile: boolean): number {
  const n = mobile ? Number(doc?.mobileCols) || 1 : Number(doc?.rowEntryCols) || 2
  return Math.min(4, Math.max(1, n))
}

export function topLayerZ(min: number): number {
  let top = min
  document.body.querySelectorAll<HTMLElement>('*').forEach(el => {
    if (el.style.position !== 'fixed') return
    const zi = parseInt(el.style.zIndex || '', 10)
    if (zi >= top && zi < 9000) top = zi + 10
  })
  return top
}

const navBtn = (on: boolean, primary: string): React.CSSProperties => ({
  padding: '6px 12px', borderRadius: 6, border: `1px solid ${on ? primary + '66' : '#e5e7eb'}`, background: '#fff',
  color: on ? primary : '#c0c4cc', fontSize: 12.5, fontWeight: 600, cursor: on ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap',
})

/** Close dropdowns a grid row opened, before the popup opens (Selects close on an outside mousedown) */
export function closeInlineDropdowns() {
  ;(document.activeElement as HTMLElement | null)?.blur?.()
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
}

/** An empty field value: null / '' / an option object without a value */
export const isEmptyRowValue = (v: any) => v === null || v === undefined || v === '' ||
  (typeof v === 'object' && !Array.isArray(v) && 'value' in v && (v.value === null || v.value === undefined || v.value === ''))
