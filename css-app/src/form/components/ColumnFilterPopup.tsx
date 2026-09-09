// ── ColumnFilterPopup.tsx ──────────────────────────────────────────────────
// Excel-style per-column filter dropdown shared by ListViewMode + SearchDialog.
//
// Mode lists differ by column type:
//   • Text:        Contains · Equals · Starts With · Ends With · Not Contains · Blank · Not Blank
//   • Number/Date: Equals · Does Not Equal · Greater than · Greater than or equal to ·
//                  Less than · Less than or equal to · Between · Blank · Not Blank
//
// Selection logic:
//   • If `selected.size > 0`  → row passes when its formatted value is in `selected`
//   • Else if mode is Blank/Not Blank → no value needed
//   • Else if `value` is set → mode-based compare (numeric for num/date cols, string otherwise)
//   • Else                   → no filter (passes)

import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { appService } from '../../services/AppService'

export type FilterMode =
  // text modes
  | 'Contains' | 'Starts With' | 'Ends With' | 'Not Contains'
  // shared
  | 'Equals' | 'Blank' | 'Not Blank'
  // number / date modes
  | 'Does Not Equal'
  | 'Greater than' | 'Greater than or equal to'
  | 'Less than'    | 'Less than or equal to'
  | 'Between'

export interface ColFilter {
  mode: FilterMode
  value: string                   // typed value (or lower bound when mode = Between)
  value2?: string                 // upper bound for Between
  selected: Set<string>           // checked specific formatted values
}

/** Lightweight column descriptor — both ListViewMode and SearchDialog ColDef satisfy this. */
export interface FilterColMeta {
  isNum?: boolean
  isDate?: boolean
}

export const TEXT_MODES: FilterMode[] = [
  'Contains', 'Equals', 'Starts With', 'Ends With', 'Not Contains', 'Blank', 'Not Blank',
]

export const NUMBER_MODES: FilterMode[] = [
  'Equals', 'Does Not Equal',
  'Greater than', 'Greater than or equal to',
  'Less than', 'Less than or equal to',
  'Between', 'Blank', 'Not Blank',
]

export function modesFor(col: FilterColMeta | undefined): FilterMode[] {
  return (col?.isNum || col?.isDate) ? NUMBER_MODES : TEXT_MODES
}

/** Modes that don't take any free-text value. */
const NO_VALUE_MODES: FilterMode[] = ['Blank', 'Not Blank']

/** Build a fresh ColFilter with the right default mode for the column type. */
export function makeEmptyFilter(col?: FilterColMeta): ColFilter {
  const mode: FilterMode = (col?.isNum || col?.isDate) ? 'Equals' : 'Contains'
  return { mode, value: '', value2: '', selected: new Set() }
}

/** Back-compat constant — defaults to text mode. New code should call makeEmptyFilter(col). */
export const EMPTY_FILTER: ColFilter = makeEmptyFilter()

export function isFilterActive(f?: ColFilter | null): boolean {
  if (!f) return false
  if (f.selected.size > 0) return true
  if (NO_VALUE_MODES.includes(f.mode)) return true
  return !!f.value
}

// ── Parse helpers for numeric / date formatted cells ────────────────────────
// fmtCell renders numbers with `Intl.NumberFormat('en-IN')` → "1,00,000.50".
// Dates are rendered as dd/mm/yyyy or dd/mm/yyyy hh:mm or just hh:mm.
// We strip group separators / parse the date format back to a sortable number.

function isBlankFormatted(s: string): boolean {
  return s === '' || s === '—'
}

function parseNumeric(s: string): number {
  if (s == null) return NaN
  const cleaned = String(s).replace(/[, \u00A0]/g, '')
  if (cleaned === '' || cleaned === '—') return NaN
  return Number(cleaned)
}

function parseDateFormatted(s: string): number {
  if (!s || s === '—') return NaN
  // dd/mm/yyyy [hh:mm]
  let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?$/)
  if (m) {
    const [, dd, mm, yyyy, hh = '0', mi = '0'] = m
    return new Date(+yyyy, +mm - 1, +dd, +hh, +mi).getTime()
  }
  // hh:mm only (time mode)
  m = s.match(/^(\d{2}):(\d{2})$/)
  if (m) {
    const [, hh, mi] = m
    return (+hh) * 60 + (+mi)
  }
  // ISO fallback
  const t = Date.parse(s)
  return isNaN(t) ? NaN : t
}

/** Compare two formatted cell strings using column-type-aware ordering. */
export function compareFormatted(a: string, b: string, col?: FilterColMeta): number {
  if (col?.isNum) {
    const na = parseNumeric(a), nb = parseNumeric(b)
    const aN = isNaN(na), bN = isNaN(nb)
    if (!aN && !bN) return na - nb
    if (aN && !bN) return 1
    if (!aN && bN) return -1
  }
  if (col?.isDate) {
    const da = parseDateFormatted(a), db = parseDateFormatted(b)
    const aN = isNaN(da), bN = isNaN(db)
    if (!aN && !bN) return da - db
    if (aN && !bN) return 1
    if (!aN && bN) return -1
  }
  return a.localeCompare(b)
}

const NUM_COMPARE_MODES: FilterMode[] = [
  'Equals', 'Does Not Equal',
  'Greater than', 'Greater than or equal to',
  'Less than', 'Less than or equal to',
  'Between',
]

/** Test a single formatted cell value against a column filter. */
export function applyColFilter(formatted: string, f: ColFilter, col?: FilterColMeta): boolean {
  // 1. Specific values ticked → membership test wins over everything else
  if (f.selected.size > 0) return f.selected.has(formatted)

  // 2. Blank / Not Blank
  if (f.mode === 'Blank')     return isBlankFormatted(formatted)
  if (f.mode === 'Not Blank') return !isBlankFormatted(formatted)

  // 3. Modes that need a value but none provided → no-op
  if (!f.value) return true

  // 4. Numeric / date comparison
  if ((col?.isNum || col?.isDate) && NUM_COMPARE_MODES.includes(f.mode)) {
    const parse = col.isDate ? parseDateFormatted : parseNumeric
    const cellNum = parse(formatted)
    const v1 = parse(f.value)

    // empty cell: passes only for "Does Not Equal" or when bound is unparseable (no-op)
    if (isNaN(cellNum)) return f.mode === 'Does Not Equal'
    if (isNaN(v1)) return true

    switch (f.mode) {
      case 'Equals':                    return cellNum === v1
      case 'Does Not Equal':            return cellNum !== v1
      case 'Greater than':              return cellNum >  v1
      case 'Greater than or equal to':  return cellNum >= v1
      case 'Less than':                 return cellNum <  v1
      case 'Less than or equal to':     return cellNum <= v1
      case 'Between': {
        const v2 = parse(f.value2 ?? '')
        if (isNaN(v2)) return cellNum >= v1            // upper missing → treat as ≥ lower
        const lo = Math.min(v1, v2), hi = Math.max(v1, v2)
        return cellNum >= lo && cellNum <= hi
      }
    }
  }

  // 5. Text comparison (works for any column type as a string fallback)
  const v = (formatted ?? '').toLowerCase()
  const q = f.value.toLowerCase()
  switch (f.mode) {
    case 'Equals':           return v === q
    case 'Does Not Equal':   return v !== q
    case 'Starts With':      return v.startsWith(q)
    case 'Ends With':        return v.endsWith(q)
    case 'Not Contains':     return !v.includes(q)
    case 'Contains':         return v.includes(q)
    default:                 return v.includes(q)
  }
}

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── Custom SVG checkbox ──────────────────────────────────────────────────────
// Native <input type="checkbox"> can't be used here because the host app's
// global CSS (`input, select { width:100%; padding:12px 16px; appearance:none;
// background:#141720 }`) turns it into a giant black pill.
function Box({ checked, indeterminate = false, onChange }: {
  checked: boolean; indeterminate?: boolean; onChange: () => void
}) {
  const primary = getPrimary()
  const active = checked || indeterminate
  return (
    <span
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      onClick={e => { e.stopPropagation(); onChange() }}
      style={{
        width: 14, height: 14, flexShrink: 0,
        border: `1.5px solid ${active ? primary : '#9ca3af'}`,
        background: active ? primary : '#fff',
        borderRadius: 3,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer', transition: 'all .12s', boxSizing: 'border-box',
      }}
    >
      {checked && !indeterminate && (
        <svg width="9" height="7" viewBox="0 0 9 7" fill="none">
          <path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {indeterminate && (
        <svg width="8" height="2" viewBox="0 0 8 2" fill="none">
          <path d="M1 1H7" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
    </span>
  )
}

// ── Funnel icon helper (use in column header next to caption / search input) ─
export function FunnelIcon({ active, onClick, title, dark = false }: {
  active: boolean
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void
  title?: string
  /** True when sitting on a dark/primary background — uses light icon + transparent border. */
  dark?: boolean
}) {
  const primary = getPrimary()

  if (dark) {
    // For use on primary-colored column headers (SearchDialog)
    const fill = active ? '#fde047' : 'rgba(255,255,255,0.85)'
    const borderColor = active ? '#fde047' : 'rgba(255,255,255,0.4)'
    const bg = active ? 'rgba(255,255,255,0.18)' : 'transparent'
    return (
      <button onClick={onClick} title={title || 'Filter'}
        style={{
          width: 20, height: 20, padding: 0, border: `1px solid ${borderColor}`,
          borderRadius: 4, background: bg,
          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          flexShrink: 0, transition: 'all .12s',
        }}
        onMouseEnter={e => {
          (e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.18)'
          ;(e.currentTarget as HTMLElement).style.borderColor = '#fff'
        }}
        onMouseLeave={e => {
          (e.currentTarget as HTMLElement).style.background = bg
          ;(e.currentTarget as HTMLElement).style.borderColor = borderColor
        }}
      >
        <svg width="10" height="10" viewBox="0 0 16 16" fill={fill}>
          <path d="M1.5 2.5h13a.5.5 0 0 1 .39.81L10 9.4V14a.5.5 0 0 1-.79.41l-2-1.43A.5.5 0 0 1 7 12.57V9.4L1.11 3.31a.5.5 0 0 1 .39-.81z" />
        </svg>
      </button>
    )
  }

  // Light variant (default — for filter rows on light bg)
  const color = active ? primary : '#9ca3af'
  return (
    <button onClick={onClick} title={title || 'Filter'}
      style={{
        width: 22, height: 22, padding: 0, border: `1px solid ${active ? primary : '#d1d5db'}`,
        borderRadius: 4, background: active ? `${primary}15` : '#fff',
        cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        flexShrink: 0, transition: 'all .12s',
      }}
      onMouseEnter={e => {
        (e.currentTarget as HTMLElement).style.borderColor = primary
        ;(e.currentTarget as HTMLElement).style.background = `${primary}15`
      }}
      onMouseLeave={e => {
        (e.currentTarget as HTMLElement).style.borderColor = active ? primary : '#d1d5db'
        ;(e.currentTarget as HTMLElement).style.background = active ? `${primary}15` : '#fff'
      }}
    >
      <svg width="11" height="11" viewBox="0 0 16 16" fill={color}>
        <path d="M1.5 2.5h13a.5.5 0 0 1 .39.81L10 9.4V14a.5.5 0 0 1-.79.41l-2-1.43A.5.5 0 0 1 7 12.57V9.4L1.11 3.31a.5.5 0 0 1 .39-.81z" />
      </svg>
    </button>
  )
}

// ── Popup ────────────────────────────────────────────────────────────────────
interface Props {
  anchorEl: HTMLElement
  colName: string
  colCaption: string
  /** Column type info — drives mode list, defaults, and value list ordering. */
  col?: FilterColMeta
  filter: ColFilter
  /** Called once on mount to compute the distinct value list (lazy by design). */
  getDistinctValues: () => string[]
  onChange: (next: ColFilter) => void
  onClear: () => void
  onClose: () => void
}

export default function ColumnFilterPopup({
  anchorEl, colName, colCaption, col, filter, getDistinctValues, onChange, onClear, onClose,
}: Props) {
  const primary = getPrimary()
  const [listSearch, setListSearch] = useState('')
  const popupRef = useRef<HTMLDivElement>(null)

  // Mode list for this column type
  const modes = useMemo(() => modesFor(col), [col?.isNum, col?.isDate])

  // Normalize mode if it isn't valid for this column type (e.g. "Contains"
  // saved by the simple input, then opened on a numeric column)
  useEffect(() => {
    if (!modes.includes(filter.mode)) {
      onChange({ ...filter, mode: modes[0] })
    }
    // run once per popup open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Effective mode shown in the dropdown (clamped to valid set)
  const effMode: FilterMode = modes.includes(filter.mode) ? filter.mode : modes[0]
  const isBetween = effMode === 'Between'
  const isBlankMode = effMode === 'Blank' || effMode === 'Not Blank'

  // Lazy compute distinct values once
  const allValues = useMemo(() => getDistinctValues(), [colName])

  // Filtered list for the search box
  const list = useMemo(() => {
    if (!listSearch) return allValues
    const q = listSearch.toLowerCase()
    return allValues.filter(v => v.toLowerCase().includes(q))
  }, [allValues, listSearch])

  // Position fixed, anchored under the funnel button. Clamp to viewport.
  const WIDTH = 290
  const rect = anchorEl.getBoundingClientRect()
  const top = Math.min(rect.bottom + 4, window.innerHeight - 380)
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - WIDTH - 8))

  // Outside-click + Escape close
  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      const t = e.target as Node
      if (popupRef.current && !popupRef.current.contains(t) && !anchorEl.contains(t)) onClose()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onMouse)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouse)
      document.removeEventListener('keydown', onKey)
    }
  }, [anchorEl, onClose])

  const toggleVal = (v: string) => {
    const s = new Set(filter.selected)
    s.has(v) ? s.delete(v) : s.add(v)
    onChange({ ...filter, selected: s })
  }

  const allChecked = list.length > 0 && list.every(v => filter.selected.has(v))
  const someChecked = !allChecked && list.some(v => filter.selected.has(v))

  const toggleAll = () => {
    const s = new Set(filter.selected)
    if (allChecked) list.forEach(v => s.delete(v))
    else            list.forEach(v => s.add(v))
    onChange({ ...filter, selected: s })
  }

  const active = isFilterActive(filter)

  // ── Reusable styles ──
  // NOTE: `appearance: 'auto'` is critical here — the host app's index.css has
  // a global `input, select { appearance: none }` rule that would otherwise
  // strip the native select arrow.
  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '6px 10px', borderRadius: 5,
    border: '1px solid #d1d5db', background: '#fff',
    fontSize: 12, color: '#374151', outline: 'none',
    fontFamily: 'Outfit, sans-serif', boxSizing: 'border-box',
    transition: 'border-color .15s',
    appearance: 'auto',
  }

  return createPortal(
    <div ref={popupRef}
      style={{
        position: 'fixed', top, left, zIndex: 9999, width: WIDTH,
        background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
        boxShadow: '0 12px 32px rgba(0,0,0,0.18)',
        fontFamily: 'Outfit, sans-serif',
        padding: 12,
        display: 'flex', flexDirection: 'column', gap: 8,
      }}
      onClick={e => e.stopPropagation()}
    >
      {/* Mode selector */}
      <select value={effMode}
        onChange={e => onChange({ ...filter, mode: e.target.value as FilterMode })}
        style={inputStyle}>
        {modes.map(m => <option key={m} value={m}>{m}</option>)}
      </select>

      {/* Free-text value(s) — hidden for Blank/Not Blank, doubled for Between */}
      {!isBlankMode && (
        <>
          <input
            value={filter.value}
            onChange={e => onChange({ ...filter, value: e.target.value })}
            placeholder={isBetween ? 'From' : ''}
            inputMode={col?.isNum ? 'decimal' : undefined}
            style={inputStyle}
            onFocus={e => e.currentTarget.style.borderColor = primary}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
          {isBetween && (
            <input
              value={filter.value2 ?? ''}
              onChange={e => onChange({ ...filter, value2: e.target.value })}
              placeholder="To"
              inputMode={col?.isNum ? 'decimal' : undefined}
              style={inputStyle}
              onFocus={e => e.currentTarget.style.borderColor = primary}
              onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
          )}
        </>
      )}

      {/* Search List */}
      <div style={{ position: 'relative' }}>
        <span style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#9ca3af', pointerEvents: 'none' }}>🔍</span>
        <input value={listSearch}
          onChange={e => setListSearch(e.target.value)}
          placeholder="Search List"
          style={{ ...inputStyle, padding: '6px 10px 6px 26px' }}
          onFocus={e => e.currentTarget.style.borderColor = primary}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
      </div>

      {/* Value list */}
      <div style={{
        border: '1px solid #e5e7eb', borderRadius: 5,
        maxHeight: 200, overflowY: 'auto', background: '#fff',
      }}>
        {allValues.length === 0 ? (
          <div style={{ padding: 14, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>
            No values available
          </div>
        ) : list.length === 0 ? (
          <div style={{ padding: 14, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>
            No matching values
          </div>
        ) : (
          <>
            <label style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
              cursor: 'pointer', borderBottom: '1px solid #f3f4f6', background: '#f9fafb',
              position: 'sticky', top: 0,
            }}>
              <Box checked={allChecked} indeterminate={someChecked} onChange={toggleAll} />
              <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                (Select All) · {list.length}
              </span>
            </label>
            {list.map(v => {
              const checked = filter.selected.has(v)
              return (
                <label key={v}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', cursor: 'pointer' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                  <Box checked={checked} onChange={() => toggleVal(v)} />
                  <span style={{ fontSize: 12, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {v === '' ? <em style={{ color: '#9ca3af' }}>(empty)</em> : v}
                  </span>
                </label>
              )
            })}
          </>
        )}
      </div>

      {/* Footer */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        borderTop: '1px solid #f3f4f6', paddingTop: 8, marginTop: 2,
      }}>
        <span style={{ fontSize: 12, color: '#374151', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 140 }}>
          {colCaption}
        </span>
        <button onClick={onClear} disabled={!active}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            padding: '4px 8px', border: 'none', background: 'transparent',
            color: active ? '#dc2626' : '#9ca3af',
            fontSize: 12, fontFamily: 'inherit',
            cursor: active ? 'pointer' : 'not-allowed',
          }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>✕</span>
          Clear Filter
        </button>
      </div>
    </div>,
    document.body,
  )
}