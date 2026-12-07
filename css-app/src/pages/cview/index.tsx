/**
 * css-app/src/pages/cview/index.tsx — cView Viewer
 * Synced with css-dev cView (Aug 2026):
 *  - Container layout support (ContainerRenderer)
 *  - kpi panel: headerColor, titleAlign, bodyBg, bodyColor, clickAction, filterExpr, decimals
 *  - kpi-multi: clickAction card, colored % badge pill
 *  - table-custom flat: FlatCustomTable with full pagination + RppSelect
 *  - GroupedTable: pagination bar, memoised groups, badgeColDefMap
 *  - PanelCard header: group-count + row-count badges
 *  - filterRows: correct AND-outer / OR-inner logic matching css-dev
 *  - runPanels: includes container panels + filterExpr for kpi
 *  - Cache: localStorage cache with lastReload timestamp (unchanged)
 */

import { useState, useEffect, useCallback, memo, useRef } from 'react'
import ReactDOM from 'react-dom'
import React from 'react'
// @ts-ignore
import GridLayout from 'react-grid-layout'
import type { LayoutItem } from 'react-grid-layout'
// @ts-ignore
import 'react-grid-layout/css/styles.css'
// @ts-ignore
import 'react-resizable/css/styles.css'
import { useAuthStore } from '../../store/auth'
import { getCViews, runCViewSQL } from '../../api'
import toast from 'react-hot-toast'
import { useAppService } from '../../services/AppServiceContext'
import { exportElement, type ExportKind } from '../../utils/exportView'
import {
  BarChart, Bar, LineChart, Line, AreaChart, Area,
  PieChart, Pie, Cell, ScatterChart, Scatter,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, Treemap,
  ReferenceLine,
} from 'recharts'

// ── Types ─────────────────────────────────────────────────────────────────────
type FilterType = 'select' | 'multiselect' | 'date' | 'daterange' | 'text' | 'number' | 'listbox'
type PanelType  = 'kpi' | 'kpi-multi' | 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'table' | 'table-custom' | 'scatter' | 'treemap' | 'text' | 'plain'

interface CFilter {
  id: string; label: string; type: FilterType; sql: string
  paramName: string; defaultAll: boolean; width: number
  value: any; options: { value: string; label: string }[]
  linkedColFilter?: string
  listboxWidth?: number
  listboxHeight?: number
  listboxBg?: string
  listboxTextColor?: string
  listboxHeaderBg?: string
  listboxHeaderColor?: string
  listboxSelBg?: string
  listboxSelColor?: string
  listboxColumns?: number
  listboxRow?: number
  listboxFlex?: number
  listboxCol?: number
  listboxDirection?: 'row' | 'column'
  listboxOrderBy?: 'asc' | 'desc' | 'selected-first' | 'custom'
  listboxOrderValues?: string
  listboxDragSelect?: boolean  // drag to multi-select a range of values (default false)
  defaultPreset?: string      // daterange default preset key (e.g. 'thisYear', 'currentFY', etc.)
}

interface CMetric {
  label: string; valueCol: string; totalCol?: string
  aggType?: 'sum' | 'count' | 'avg' | 'max' | 'min' | '%' | 'expr'
  decimals?: number; expr?: string; filterExpr?: string; panelExpr?: string
}

interface CTableColumn {
  header: string; fields: string[]; width?: number
  badge?: boolean; badgeColors?: Record<string, string>
  align?: 'left' | 'center' | 'right'
  badgeColor?: string   // one badge colour for every value
  image?: boolean; imageSize?: number; imageRound?: boolean   // image column
}

// ── Custom Table image column ────────────────────────────────────────────────
// The field holds an image path (/api/app-users/<app>/screen/.../x.jpg), a full URL or a
// data: URL; several paths separated by , ; or new line show side by side.
function cImageSrcs(v: string): string[] {
  const s = String(v ?? '').trim()
  if (!s) return []
  if (s.startsWith('data:')) return [s]
  return s.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean)
    .map(x => (/^(https?:|\/|blob:)/i.test(x) ? x
      : /^[A-Za-z0-9+/=]{100,}$/.test(x) ? `data:image/png;base64,${x}`
      // a bare server path (upload/x.jpg, api/...) resolved against the current page URL
      // (/app/cview/...) and showed broken — it is a server path, so anchor it at the root.
      // A Windows drive path (D:\...) cannot be served at all and keeps the placeholder.
      : /^[A-Za-z]:[\\/]/.test(x) ? x
      : '/' + x.replace(/\\/g, '/')))
}

/** number from a DB value: null / '' are NOT 0 (they must not pull avg / min down), and a
 *  formatted "1,234.50" is 1234.5 (parseFloat stopped at the comma and gave 1). */
function cNum(v: any): number {
  if (v === null || v === undefined) return NaN
  if (typeof v === 'number') return v
  const t = String(v).trim()
  if (!t) return NaN
  return parseFloat(/^-?[\d,]+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t)
}

/** scope keys come from panel titles / column names — "2024_target" or a column called
 *  `case` / `new` is not a valid parameter name, and ONE such key made new Function()
 *  throw, so EVERY formula panel silently showed 0. Such keys are left out. */
const C_RESERVED = new Set(('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval undefined NaN Infinity').split(' '))
function cSafeScope(scope: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(scope || {})) if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !C_RESERVED.has(k)) out[k] = v
  return out
}

/** :login_company / :login_branch … in the cView script / filter SQL are filled from the
 *  application variables (as dashboards do); before, every such param was sent as NULL. */
function cWithAppVars(sql: string, params: Record<string, any> | undefined, vars: any): Record<string, any> {
  const out: Record<string, any> = { ...(params ?? {}) }
  if (!vars) return out
  for (const m of String(sql || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    const k = m[1]
    if ((out[k] === undefined || out[k] === null || out[k] === '') && vars[k] !== undefined && vars[k] !== null) out[k] = vars[k]
  }
  return out
}
function CImageCell({ value, size, round, align }: { value: string; size?: number; round?: boolean; align?: string }) {
  const srcs = cImageSrcs(value)
  const px = size && size > 8 ? size : 40
  if (!srcs.length) return <span style={{ color:'#d1d5db', fontSize:11 }}>—</span>
  return (
    <div style={{ display:'flex', gap:4, flexWrap:'wrap',
      justifyContent: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start' }}>
      {srcs.map((src, i) => (
        <img key={i} src={src} alt="" loading="lazy"
          onClick={e => { e.stopPropagation(); if ((e.currentTarget as HTMLImageElement).getAttribute('src')) window.open(src, '_blank') }}
          onError={e => { const el = e.currentTarget as HTMLImageElement; el.onerror = null; el.removeAttribute('src'); el.alt = '📷'; el.title = 'Image not found'; el.style.cursor = 'default'; el.style.fontSize = Math.round(px / 2.6) + 'px'; el.style.textAlign = 'center'; el.style.lineHeight = px + 'px'; el.style.borderStyle = 'dashed' }}
          style={{ width:px, height:px, objectFit:'cover', borderRadius: round ? '50%' : 6,
            border:'1px solid #e5e7eb', background:'#f9fafb', cursor:'zoom-in', display:'block' }} />
      ))}
    </div>
  )
}

interface CActionConfig {
  actionName: string        // button label e.g. 'Update comment'
  actionFieldType?: string  // field type: 'comment'|'date'|'checkbox'
  action: string            // SQL/DDL to run e.g. runDDL
}

interface CPanel {
  id: string; title: string; type: PanelType; span: number; sql: string
  labelCol: string; valueCol: string; value2Col?: string
  color?: string; colors?: string[]
  prefix?: string; suffix?: string; subLabel?: string
  staticHtml?: string; tableColumns?: string[]
  customColumns?: CTableColumn[]
  pageSize?: number
  groupBy?: string[]
  groupMeta?: {
    template?: string
    badgeCounts?: string
    badgeOrder?: string[]
    badgeCountOnly?: boolean
  }[]
  sortBy?: { col: string; dir: 'asc' | 'desc' }[]
  tableHeaderBg?: string; tableHeaderColor?: string
  tableGroupBg?: string[]; tableGroupColor?: string[]
  tableBodyBg?: string; tableAltBg?: string
  tableBodyColor?: string; tableRowBorder?: string; tableCellBorder?: string
  dataSource?: 'Dataset' | 'SQL'  // default 'Dataset'
  multiSelect?: boolean  // true = clickFilter multi; false = clickAction single
  clickFilter?: string
  clickFilterTarget?: string
  clickFilterValue?: string
  headerColor?: string; headerTextColor?: string
  bodyBg?: string; bodyColor?: string
  numFormat?: 'auto' | 'full' | 'K' | 'L' | 'Cr'
  metrics?: CMetric[]
  filterExpr?: string
  decimals?: number
  titleAlign?: 'left' | 'center' | 'right'
  clickAction?: string
  plainFontSize?: number
  plainFontWeight?: 'normal' | 'bold' | '600' | '700' | '800'
  plainLineHeight?: number
  expr?: string           // JS expression evaluated after all panel data: (planqty/totalplanqty)*100
  name?: string
  aggType?: 'sum' | 'count' | 'avg' | 'min' | 'max'
  showBarLabel?: boolean
  barStacked?: boolean; barGrouped?: boolean
  seriesDisplay?: 'grouped' | 'stacked'  // multi-series: side-by-side or same bar
  showLegend?: boolean; showGrid?: boolean; showTooltip?: boolean
  xAxisLabel?: string; yAxisLabel?: string
  yAxisMin?: number; yAxisMax?: number
  referenceLine?: number; referenceLineColor?: string; referenceLineLabel?: string
  donutInnerRadius?: string | number  // e.g. '55%' or 80 — controls donut hole size
  donutOuterRadius?: string | number  // e.g. '70%' or 120
  barSize?: number; barRadius?: number
  chartBg?: string       // background color e.g. #f0f9ff
  chartBgImage?: string  // background image URL
  xAxisAngle?: number  // e.g. -45 for slanted labels
  dataOrder?: string[] // e.g. ['EARLY','ONTIME','DUE','DELAY','OVERDUE']
  barSort?: 'default' | 'asc' | 'desc' | 'selected-first' | 'custom'
  legendPosition?: 'bottom' | 'right' | 'top'
  labelPosition?: 'top' | 'inside'
  labelOrientation?: 'horizontal' | 'vertical'  // only when inside
  labelColor?: string
  seriesCol?: string   // column to pivot into series (e.g. 'status')
  seriesValues?: string[]
  seriesSort?: 'default' | 'asc' | 'desc' | 'selected-first' | 'custom' // which values to show (e.g. ['EARLY','ONTIME','DUE'])
  labelColors?: Record<string, string>
  series?: { key: string; color?: string; name?: string }[]
  border?: string
  borderRadius?: number
  // Comment column
  commentCol?: boolean
  commentPopupTitle?: string
  commentRowDisplay?: string[]
  commentActions?: CActionConfig[]
}

interface CRow { id: string; cols: number; gap: number; panels: CPanel[]; rowHeight?: number }
interface CContainerTab { id: string; label: string; rows: CRow[] }
interface CContainer {
  id: string; title?: string; titleColor?: string; background?: string
  padding?: number; gap?: number; minHeight?: number; maxHeight?: number
  x?: number; y?: number; w?: number; h?: number
  borderRadius?: number; border?: string; boxShadow?: string; rows: CRow[]
  tabs?: CContainerTab[]
  defaultCollapsed?: boolean; collapsible?: boolean
}

interface CSheet {
  id: string
  caption: string
  panels: CPanel[]
  containers?: CContainer[]   // per-sheet containers
  filterLayouts?: Record<string, { x?:number; y?:number; w?:number; h?:number; listboxColumns?:number; listboxDirection?:'row'|'column' }>  // per-sheet filter layout overrides keyed by filter id
}

interface CView {
  viewid: string; viewname: string; viewcaption: string
  viewconfig: {
    filters: CFilter[]; panels: CPanel[]; cols: number; gap: number
    background?: string; filterBackground?: string
    containers?: CContainer[]
    script?: string
    datasets?: { name: string; columns: { name: string; type: string; sample: string; distinct?: string[] }[] }[]
    sheets?: CSheet[]   // multiple sheets sharing same filters + dataset
  }
}

// ── Module-level modifier key tracker ────────────────────────────────────────


// ── Constants ─────────────────────────────────────────────────────────────────
const COLORS = ['#0747bd', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316', '#ec4899', '#14b8a6', '#a3e635']
const STATUS_COLORS: Record<string, string> = {
  EARLY: '#22c55e', ONTIME: '#0747bd', 'ON TIME': '#0747bd',
  DUE: '#f59e0b', DELAY: '#f97316', OVERDUE: '#ef4444', 'OVER DUE': '#ef4444', PLANNED: '#8b5cf6',
}

// ── FitText — a KPI number that shrinks to fit its card ──────────────────────
// A large value ("2,39,680") was wider than a narrow KPI card and its last digits were cut
// off. The text starts at the designer's size and steps down (to `min`) until it fits;
// it re-measures when the card is resized or the value changes.
function FitText({ size, min = 14, style, children }: { size: number; min?: number; style?: React.CSSProperties; children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [fs, setFs] = React.useState(size)
  const fit = React.useCallback(() => {
    const el = ref.current; if (!el) return
    let s = size; el.style.fontSize = s + 'px'
    while (s > min && el.scrollWidth > el.clientWidth + 1) { s -= 1; el.style.fontSize = s + 'px' }
    setFs(s)
  }, [size, min])
  React.useLayoutEffect(() => { fit() }, [fit, children])
  React.useEffect(() => {
    const el = ref.current; if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => fit()); ro.observe(el)
    return () => ro.disconnect()
  }, [fit])
  return <div ref={ref} style={{ ...style, fontSize: fs, whiteSpace: 'nowrap', overflow: 'hidden', maxWidth: '100%' }}>{children}</div>
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmtNum(n: any, prefix = '', suffix = '', format: 'auto' | 'full' | 'K' | 'L' | 'Cr' = 'auto', decimals?: number): string {
  const v = parseFloat(n)
  if (isNaN(v)) return String(n ?? '')
  const abs = Math.abs(v)
  const d = (def: number) => decimals !== undefined ? decimals : def
  let s: string
  if (format === 'full')    s = v.toLocaleString('en-IN', { minimumFractionDigits: decimals ?? 0, maximumFractionDigits: decimals ?? 2 })
  else if (format === 'K')  s = (v / 1e3).toFixed(d(2)) + 'K'
  else if (format === 'L')  s = (v / 1e5).toFixed(d(2)) + 'L'
  else if (format === 'Cr') s = (v / 1e7).toFixed(d(2)) + 'Cr'
  else s = abs >= 1e7 ? (v / 1e7).toFixed(d(2)) + 'Cr' : abs >= 1e5 ? (v / 1e5).toFixed(d(2)) + 'L' : abs >= 1e3 ? (v / 1e3).toFixed(d(1)) + 'K' : v.toFixed(d(abs < 10 ? 2 : 0))
  return `${prefix}${s}${suffix}`
}
// Axis ticks: always enough decimals to keep the steps apart, trailing zeros dropped —
// with the panel's Decimals = 0 the ticks 1.65Cr and 2.2Cr both printed "2Cr".
function fmtAxis(n: any, prefix = '', suffix = '', format: any = 'auto'): string {
  const s = fmtNum(n, '', '', format, 2)
  const m = s.match(/^(-?[\d,]*)(\.\d+)?(.*)$/)
  if (!m) return prefix + s + suffix
  const dec = (m[2] || '').replace(/0+$/, '')
  return prefix + m[1] + (dec === '.' ? '' : dec) + m[3] + suffix
}

// AND-outer / OR-inner — matches css-dev exactly
function filterRows(rows: any[], expr?: string): any[] {
  if (!expr?.trim()) return rows
  const stripQ = (v: string) => v.trim().replace(/^['"]|['"]$/g, '').trim()
  const evalCond = (c: string, row: any): boolean => {
    c = c.trim(); if (!c) return true
    const rv = (col: string) => String(row[col.toLowerCase()] ?? row[col.toUpperCase()] ?? '')
    const eqM = c.match(/^(\w+)\s*=\s*(.+)$/);  if (eqM) return rv(eqM[1]).toLowerCase() === stripQ(eqM[2]).toLowerCase()
    const neM = c.match(/^(\w+)\s*!=\s*(.+)$/); if (neM) return rv(neM[1]).toLowerCase() !== stripQ(neM[2]).toLowerCase()
    const geM = c.match(/^(\w+)\s*>=\s*([\d.]+)$/); if (geM) return parseFloat(rv(geM[1]) || '0') >= parseFloat(geM[2])
    const leM = c.match(/^(\w+)\s*<=\s*([\d.]+)$/); if (leM) return parseFloat(rv(leM[1]) || '0') <= parseFloat(leM[2])
    const gtM = c.match(/^(\w+)\s*>\s*([\d.]+)$/);  if (gtM) return parseFloat(rv(gtM[1]) || '0') > parseFloat(gtM[2])
    const ltM = c.match(/^(\w+)\s*<\s*([\d.]+)$/);  if (ltM) return parseFloat(rv(ltM[1]) || '0') < parseFloat(ltM[2])
    const liM = c.match(/^(\w+)\s+contains\s+(.+)$/i); if (liM) return rv(liM[1]).toLowerCase().includes(stripQ(liM[2]).toLowerCase())
    return true
  }
  try {
    return rows.filter(row => {
      const orGroups = expr.split(/\bOR\b/i)
      return orGroups.some(og => og.split(/\bAND\b/i).every(cond => evalCond(cond, row)))
    })
  } catch { return rows }
}

function computeMetric(m: CMetric, rows: any[], allPanelValues: Record<string,number> = {}): number {
  // Cross-panel expression: (planqty/totalplanqty)*100
  if (m.panelExpr?.trim()) {
    try {
      const safe = cSafeScope(allPanelValues)
      const keys = Object.keys(safe)
      const vals = keys.map(k => safe[k])
      // eslint-disable-next-line no-new-func
      const result = new Function(...keys, `"use strict"; try { return (${m.panelExpr}) } catch(e) { return 0 }`)(...vals)
      return isFinite(Number(result)) ? Number(result) : 0
    } catch { return 0 }
  }
  const fr = filterRows(rows, m.filterExpr)
  if (m.aggType === 'expr' && m.expr) {
    try {
      const sums: Record<string, number> = {}
      for (const r of fr) for (const col of Object.keys(r)) { const v = parseFloat(String(r[col] ?? 0)); if (!isNaN(v)) sums[col] = (sums[col] || 0) + v }
      const js = m.expr.replace(/\{(\w+)\}/g, (_, c) => String(sums[c.toLowerCase()] || 0))
      // eslint-disable-next-line no-new-func
      const res = new Function('return (' + js + ')')()
      return isFinite(res) ? res : 0
    } catch { return 0 }
  }
  if (m.aggType === 'count') return fr.length
  const col = (m.valueCol || '').toLowerCase()
  if (!col) return 0
  const vals = fr.map(r => parseFloat(String(r[col] ?? r[col.toUpperCase()] ?? 0))).filter(v => !isNaN(v))
  if (!vals.length) return 0
  switch (m.aggType) {
    case 'avg': return vals.reduce((s, v) => s + v, 0) / vals.length
    case 'max': return Math.max(...vals)
    case 'min': return Math.min(...vals)
    case '%':   return vals.reduce((s, v) => s + v, 0)
    default:    return vals.reduce((s, v) => s + v, 0)
  }
}

function formatMetricVal(val: number, m: CMetric, panel: CPanel): string {
  const dec = m.decimals; const fmt = panel.numFormat || 'auto'
  if (m.aggType === '%') return (dec !== undefined ? val.toFixed(dec) : val.toFixed(1)) + '%'
  if (fmt === 'full' || fmt === 'auto') {
    const opts: Intl.NumberFormatOptions = dec !== undefined ? { minimumFractionDigits: dec, maximumFractionDigits: dec } : { maximumFractionDigits: 2 }
    return (panel.prefix || '') + val.toLocaleString('en-IN', opts) + (panel.suffix || '')
  }
  const divisor = fmt === 'K' ? 1e3 : fmt === 'L' ? 1e5 : 1e7
  return (panel.prefix || '') + (dec !== undefined ? (val / divisor).toFixed(dec) : (val / divisor).toFixed(2)) + fmt + (panel.suffix || '')
}

function computePctBadge(m: CMetric, data: any[]): string | null {
  if (m.aggType === '%' || m.aggType === 'expr' || !m.totalCol || m.totalCol === '__expr__') return null
  const fr = filterRows(data, m.filterExpr); const tc = m.totalCol; let tot = 0
  if (tc.includes('{')) {
    try {
      const sums: Record<string, number> = {}
      for (const r of data) for (const col of Object.keys(r)) { const v = parseFloat(String(r[col] ?? 0)); if (!isNaN(v)) sums[col] = (sums[col] || 0) + v }
      // eslint-disable-next-line no-new-func
      tot = new Function('return (' + tc.replace(/\{(\w+)\}/g, (_, c) => String(sums[c.toLowerCase()] || 0)) + ')')() ?? 0
    } catch { tot = 0 }
  } else if (tc === '__count__') {
    tot = data.length
  } else {
    tot = data.map(r => parseFloat(String(r[tc] ?? 0))).filter(v => !isNaN(v)).reduce((s, v) => s + v, 0)
  }
  const agg = m.aggType || 'sum'
  const num = agg === 'count' ? fr.length : fr.map(r => parseFloat(String(r[m.valueCol] ?? 0))).filter(v => !isNaN(v)).reduce((s, v) => s + v, 0)
  return tot ? (num / tot * 100).toFixed(1) + '%' : '0%'
}

// ── Shared styles ─────────────────────────────────────────────────────────────
const SS = {
  btn: (active?: boolean): React.CSSProperties => ({
    padding: '5px 12px', borderRadius: 6,
    border: `1px solid ${active ? '#0747bd' : '#e5e7eb'}`,
    background: active ? '#0747bd' : '#fff',
    color: active ? '#fff' : '#374151',
    fontSize: 12, fontWeight: 600, cursor: 'pointer',
  }),
  input: { width: '100%', padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 12, outline: 'none', boxSizing: 'border-box' as const, background: '#fff', color: '#111827' },
  card: { background: '#fff', borderRadius: 10, border: '1px solid #e5e7eb', padding: 14, boxSizing: 'border-box' as const },
}

// ── RppSelect ─────────────────────────────────────────────────────────────────
const RppSelect = ({ value, onChange }: { value: number; onChange: (n: number) => void }) => {
  const [open, setOpen] = React.useState(false)
  const opts = [10, 25, 50, 100, 200, -1]
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600, color: '#374151', minWidth: 64 }}>
        <span>{value === -1 ? 'All' : value}</span>
        <span style={{ fontSize: 9, color: '#9ca3af' }}>▾</span>
      </button>
      {open && (
        <div style={{ position: 'absolute', bottom: 'calc(100% + 4px)', right: 0, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8, boxShadow: '0 4px 20px rgba(0,0,0,.12)', zIndex: 99, minWidth: 80, overflow: 'hidden' }}>
          {opts.map(n => (
            <div key={n} onClick={() => { onChange(n); setOpen(false) }}
              style={{ padding: '8px 16px', fontSize: 12, fontWeight: value === n ? 700 : 400, background: value === n ? '#0747bd' : 'transparent', color: value === n ? '#fff' : '#374151', cursor: 'pointer' }}
              onMouseEnter={e => { if (value !== n) (e.currentTarget as HTMLDivElement).style.background = '#f3f4f6' }}
              onMouseLeave={e => { if (value !== n) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}>
              {n === -1 ? 'All' : n}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── FlatCustomTable — table-custom without grouping, with pagination ──────────
// CommentPopup component
interface CommentPopupProps {
  panel: CPanel; row: any; onClose: () => void; app: string | null
  filterValues: Record<string,any>
}
const CommentPopup = ({ panel, row, onClose, app, filterValues }: CommentPopupProps) => {
  const [activeAction, setActiveAction] = React.useState<CActionConfig|null>(panel.commentActions?.[0] || null)
  const [comment, setComment] = React.useState('')
  const [revisedDate, setRevisedDate] = React.useState('')
  const [closed, setClosed] = React.useState(false)
  const [numberVal, setNumberVal] = React.useState('')
  const [switchVal, setSwitchVal] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const displayFields = panel.commentRowDisplay || []

  const handleSave = async () => {
    if (!activeAction) return
    setSaving(true)
    try {
      const { runCViewDML } = await import('../../api')
      const params: Record<string,any> = { ...filterValues }
      Object.entries(row).forEach(([k,v]) => { params[k.toLowerCase()] = v })
      params['_comment'] = comment
      params['_reviseddate'] = revisedDate
      params['_closed'] = closed ? 'Y' : 'N'
      params['_numberval'] = numberVal
      params['_switchval'] = switchVal ? 'Y' : 'N'
      await runCViewDML(app!, activeAction.action, params)
      onClose()
    } catch (e) { console.error(e) }
    finally { setSaving(false) }
  }

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center' }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background:'#fff', borderRadius:12, width:'min(560px,96vw)', maxHeight:'90vh', overflow:'auto', boxShadow:'0 24px 64px rgba(0,0,0,.3)', display:'flex', flexDirection:'column' }}>
        <div style={{ padding:'16px 20px', borderBottom:'1px solid #f3f4f6', display:'flex', alignItems:'flex-start', justifyContent:'space-between', flexShrink:0 }}>
          <div>
            <div style={{ fontSize:16, fontWeight:800, color:'#111827', textTransform:'uppercase', letterSpacing:'0.04em' }}>
              {panel.commentPopupTitle || 'Details'}
            </div>
            {displayFields.length > 0 && (
              <div style={{ fontSize:12, color:'#6b7280', marginTop:4 }}>
                {displayFields.map(f => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? '')).filter(Boolean).join(' � ')}
              </div>
            )}
          </div>
          <button onClick={onClose} style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:20, lineHeight:1, padding:4 }}>�</button>
        </div>
        {panel.commentActions && panel.commentActions.length > 0 && (
          <div style={{ padding:'12px 20px', borderBottom:'1px solid #f3f4f6', display:'flex', gap:8, flexWrap:'wrap' as const, flexShrink:0 }}>
            {panel.commentActions.map((a, i) => (
              <button key={i} onClick={() => { setActiveAction(a); setComment(''); setRevisedDate(''); setClosed(false); setNumberVal(''); setSwitchVal(false) }}
                style={{ padding:'7px 14px', borderRadius:8, border:'1.5px solid', cursor:'pointer', fontSize:13, fontWeight:600,
                  background: activeAction?.actionName === a.actionName ? '#7c3aed' : '#fff',
                  color: activeAction?.actionName === a.actionName ? '#fff' : '#374151',
                  borderColor: activeAction?.actionName === a.actionName ? '#7c3aed' : '#d1d5db' }}>
                {a.actionName}
              </button>
            ))}
          </div>
        )}
        <div style={{ padding:'16px 20px', flex:1 }}>
          <div style={{ marginBottom:12 }}>
            <label style={{ fontSize:11, fontWeight:700, color:'#6b7280', letterSpacing:'0.06em', textTransform:'uppercase' as const }}>
              COMMENT {comment.length}/100
            </label>
            <textarea value={comment} onChange={e => setComment(e.target.value.slice(0,100))}
              placeholder="What changed?" rows={3}
              style={{ width:'100%', marginTop:4, padding:'8px 10px', fontSize:13, border:'1.5px solid #d1d5db', borderRadius:8, resize:'vertical' as const, outline:'none', fontFamily:'inherit', boxSizing:'border-box' as const, display:'block' }} />
          </div>
          {activeAction?.actionFieldType === 'date' && (
            <div style={{ marginBottom:12 }}>
              <label style={{ fontSize:11, fontWeight:700, color:'#6b7280', letterSpacing:'0.06em', textTransform:'uppercase' as const }}>REVISED DATE</label>
              <input type="date" value={revisedDate} onChange={e => setRevisedDate(e.target.value)}
                style={{ width:'100%', marginTop:4, padding:'8px 10px', fontSize:13, border:'1.5px solid #d1d5db', borderRadius:8, outline:'none', boxSizing:'border-box' as const, display:'block' }} />
              <div style={{ fontSize:11, color:'#9ca3af', marginTop:4 }}>Leave it blank to remove an earlier revision.</div>
            </div>
          )}
          {activeAction?.actionFieldType === 'checkbox' && (
            <div style={{ marginBottom:12, display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 14px', border:'1.5px solid #e5e7eb', borderRadius:8, background:'#fafafa' }}>
              <span style={{ fontSize:13, fontWeight:600, color:'#374151' }}>Mark as closed</span>
              <input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)}
                style={{ width:18, height:18, accentColor:'#7c3aed', cursor:'pointer' }} />
            </div>
          )}
          {activeAction?.actionFieldType === 'number' && (
            <div style={{ marginBottom:12 }}>
              <label style={{ fontSize:11, fontWeight:700, color:'#6b7280', letterSpacing:'0.06em', textTransform:'uppercase' as const }}>VALUE</label>
              <input type="number" value={numberVal} onChange={e => setNumberVal(e.target.value)}
                style={{ width:'100%', marginTop:4, padding:'8px 10px', fontSize:13, border:'1.5px solid #d1d5db', borderRadius:8, outline:'none', boxSizing:'border-box' as const, display:'block' }} />
            </div>
          )}
          {activeAction?.actionFieldType === 'switch' && (
            <div style={{ marginBottom:12, display:'flex', alignItems:'center', justifyContent:'space-between' }}>
              <span style={{ fontSize:13, fontWeight:600, color:'#374151' }}>Toggle</span>
              <div onClick={() => setSwitchVal(v => !v)}
                style={{ width:44, height:24, borderRadius:12, background: switchVal ? '#7c3aed' : '#d1d5db', cursor:'pointer', position:'relative' as const, transition:'background .2s' }}>
                <div style={{ position:'absolute' as const, top:3, left: switchVal ? 23 : 3, width:18, height:18, borderRadius:9, background:'#fff', transition:'left .2s', boxShadow:'0 1px 3px rgba(0,0,0,.2)' }} />
              </div>
            </div>
          )}
          <div style={{ fontSize:12, color:'#9ca3af', marginTop:8 }}>No earlier comments.</div>
        </div>
        <div style={{ padding:'12px 20px', borderTop:'1px solid #f3f4f6', display:'flex', justifyContent:'flex-end', gap:8, flexShrink:0 }}>
          <button onClick={onClose} style={{ padding:'8px 20px', borderRadius:8, border:'1px solid #d1d5db', background:'#fff', fontSize:13, fontWeight:600, cursor:'pointer', color:'#374151' }}>Cancel</button>
          <button onClick={handleSave} disabled={saving || !activeAction}
            style={{ padding:'8px 20px', borderRadius:8, border:'none', background: saving ? '#a78bfa' : '#7c3aed', color:'#fff', fontSize:13, fontWeight:700, cursor: saving ? 'not-allowed' : 'pointer' }}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Custom Table column resize ────────────────────────────────────────────────
// Drag a header's right edge to resize a column; double-click the edge to reset.
// Widths: the user's own (kept per user, per panel in this browser) → else the designer's
// default (column.width, px, set by dragging in css-dev) → else automatic.
// Off when the panel's "Column resize" option is switched off (panel.colResize === false).
const ccolKey = (c: CTableColumn) => c.header || (c.fields || []).join('+')
function useCustomColWidths(panel: CPanel, storeKey: string | null, extraWidth = 0) {
  const cols = panel.customColumns || []
  const enabled = (panel as any).colResize !== false
  const [userW, setUserW] = React.useState<Record<string, number>>(() => {
    if (!storeKey) return {}
    try { return JSON.parse(localStorage.getItem(storeKey) || '{}') || {} } catch { return {} }
  })
  const widthOf = (c: CTableColumn): number | undefined =>
    (enabled ? userW[ccolKey(c)] : undefined) ?? (c.width && c.width >= 30 ? c.width : undefined)
  const hasWidths = cols.some(c => widthOf(c) !== undefined)
  const startResize = (e: React.MouseEvent, ci: number) => {
    e.preventDefault(); e.stopPropagation()
    const th = (e.currentTarget as HTMLElement).closest('th') as HTMLElement | null
    if (!th?.parentElement) return
    // snapshot every column's rendered width → fixed widths from here on, no jump
    const snap: Record<string, number> = {}
    Array.from(th.parentElement.children).forEach(h => {
      const k = (h as HTMLElement).dataset.ccol
      if (k !== undefined) snap[k] = Math.ceil((h as HTMLElement).getBoundingClientRect().width) + 1   // round UP: a cut-off pixel ellipsised the header
    })
    const key = ccolKey(cols[ci]); const startX = e.clientX; const startW = snap[key] ?? 120
    let latest = snap
    setUserW(latest)
    const move = (ev: MouseEvent) => { latest = { ...latest, [key]: Math.max(50, Math.round(startW + ev.clientX - startX)) }; setUserW(latest) }
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''; document.body.style.userSelect = ''
      if (storeKey) try { localStorage.setItem(storeKey, JSON.stringify(latest)) } catch { /* private mode */ }
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'
  }
  const reset = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation(); setUserW({})
    if (storeKey) try { localStorage.removeItem(storeKey) } catch { /* ignore */ }
  }
  const total = cols.reduce((s, c) => s + (widthOf(c) ?? 120), 0) + extraWidth
  const tableStyle: React.CSSProperties = hasWidths
    ? { width: total, minWidth: '100%', tableLayout: 'fixed' }
    : { width: '100%' }
  return { enabled, widthOf, startResize, reset, hasWidths, tableStyle }
}
const ColResizeHandle = ({ onMouseDown, onDoubleClick }: { onMouseDown: (e: React.MouseEvent) => void; onDoubleClick: (e: React.MouseEvent) => void }) => (
  <div onMouseDown={onMouseDown} onDoubleClick={onDoubleClick} onClick={e => e.stopPropagation()}
    title="Drag to resize · double-click to reset widths"
    style={{ position: 'absolute', top: 0, right: 0, width: 7, height: '100%', cursor: 'col-resize', zIndex: 3 }}
    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,.35)' }}
    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }} />
)

interface FlatCustomTableProps { panel: CPanel; data: any[]; renderCell: (row: any, col: CTableColumn) => React.ReactNode; filterValues?: Record<string,any>; clickFilters?: Record<string,any> }
const FlatCustomTable = memo(({ panel, data, renderCell, filterValues = {}, clickFilters = {} }: FlatCustomTableProps) => {
  const [rowsPerPage, setRowsPerPage] = React.useState(panel.pageSize || 50)
  const [page, setPage] = React.useState(1)
  React.useEffect(() => { setPage(1) }, [data.length])
  const [commentRow, setCommentRow] = React.useState<any|null>(null)
  const { app } = useAuthStore()
  const sortedData = React.useMemo(() => {
    if (!panel.sortBy?.length) return data
    return [...data].sort((a, b) => {
      for (const s of panel.sortBy!) {
        const av = String(a[s.col.toLowerCase()] ?? a[s.col.toUpperCase()] ?? '')
        const bv = String(b[s.col.toLowerCase()] ?? b[s.col.toUpperCase()] ?? '')
        const n = av.localeCompare(bv, undefined, { numeric: true })
        if (n !== 0) return s.dir === 'desc' ? -n : n
      }
      return 0
    })
  }, [data, JSON.stringify(panel.sortBy)])
  const total = sortedData.length
  const effRpp = rowsPerPage === -1 ? total || 1 : rowsPerPage
  const totalPages = Math.max(1, Math.ceil(total / effRpp))
  const start = (page - 1) * effRpp
  const end = rowsPerPage === -1 ? total : start + effRpp
  const pageRows = sortedData.slice(start, end)
  const cols = panel.customColumns || []
  const hasCommentCol = !!panel.commentCol
  const cw = useCustomColWidths(panel, app ? `cview_colw_${app}_${panel.id}` : null, hasCommentCol ? 40 : 0)
  const btnStyle = (disabled: boolean): React.CSSProperties => ({
    padding: '3px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff',
    cursor: disabled ? 'not-allowed' : 'pointer', color: disabled ? '#d1d5db' : '#374151', fontSize: 12,
  })
  return (
    <>
    {commentRow && <CommentPopup panel={panel} row={commentRow} onClose={() => setCommentRow(null)} app={app} filterValues={{ ...filterValues, ...clickFilters }} />}
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <div style={{ position: 'relative', border: `1px solid ${panel.tableRowBorder || '#e5e7eb'}`, borderRadius: 6, overflow: 'hidden', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ overflowX: 'auto', overflowY: 'auto', flex: 1, minHeight: 0 }}>
          <table style={{ ...cw.tableStyle, borderCollapse: 'collapse', fontSize: 12 }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
              <tr style={{ background: panel.tableHeaderBg || '#1e293b' }}>
                {hasCommentCol && (
                  <th style={{ padding:'8px 10px', textAlign:'center', color: panel.tableHeaderColor||'#fff', fontWeight:700, fontSize:11, letterSpacing:'0.06em', width:40, whiteSpace:'nowrap' as const }}></th>
                )}
                {cols.map((col, ci) => (
                  <th key={ci} data-ccol={ccolKey(col)} style={{ padding: '8px 10px', textAlign: (col.align || 'left') as any, fontWeight: 700, color: panel.tableHeaderColor || '#fff', borderRight: '1px solid #334155', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: panel.tableHeaderBg || '#1e293b',
                    ...(cw.widthOf(col) !== undefined ? { width: cw.widthOf(col), overflow: 'hidden', textOverflow: 'ellipsis' } : {}) }}>
                    {col.header}
                    {cw.enabled && <ColResizeHandle onMouseDown={e => cw.startResize(e, ci)} onDoubleClick={cw.reset} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row, ri) => (
                <tr key={ri} style={{ background: ri % 2 === 0 ? (panel.tableBodyBg || '#fff') : (panel.tableAltBg || '#f8fafc'), borderBottom: `1px solid ${panel.tableRowBorder || '#e5e7eb'}` }}>
                  {hasCommentCol && (
                    <td style={{ padding:'4px 6px', textAlign:'center', borderBottom:`1px solid ${panel.tableRowBorder||'#e5e7eb'}` }}>
                      <button onClick={() => setCommentRow(row)}
                        style={{ background:'none', border:'none', cursor:'pointer', fontSize:14, padding:'2px 4px', color:'#7c3aed', lineHeight:1 }}
                        title="Add/view comment">
                        ✏️
                      </button>
                    </td>
                  )}
                  {cols.map((col, ci) => (
                    <td key={ci} style={{ padding: '6px 10px', borderRight: `1px solid ${panel.tableCellBorder || '#f1f5f9'}`, textAlign: (col.align || 'left') as any, verticalAlign: 'top',
                      ...(cw.hasWidths ? { overflow: 'hidden', overflowWrap: 'anywhere' as const } : {}) }}>
                      {renderCell(row, col)}
                    </td>
                  ))}
                </tr>
              ))}
              {!data.length && <tr><td colSpan={cols.length} style={{ padding: 24, textAlign: 'center', color: '#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#f9fafb', borderTop: '1px solid #e5e7eb', fontSize: 12, gap: 8, flexShrink: 0, flexWrap: 'wrap', rowGap: 6 }}>
        <div style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>
          Showing <strong>{total ? start + 1 : 0}</strong>–<strong>{rowsPerPage === -1 ? total : Math.min(end, total)}</strong> of <strong>{total.toLocaleString('en-IN')}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ color: '#6b7280', whiteSpace: 'nowrap', fontSize: 11 }}>ROWS/PAGE</span>
          <RppSelect value={rowsPerPage} onChange={n => { setRowsPerPage(n); setPage(1) }} />
          <button onClick={() => setPage(1)} disabled={page === 1} style={btnStyle(page === 1)}>«</button>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} style={btnStyle(page === 1)}>‹</button>
          <span style={{ padding: '3px 10px', borderRadius: 6, background: '#0747bd', color: '#fff', fontWeight: 700, fontSize: 12, minWidth: 28, textAlign: 'center' as const }}>{page}</span>
          <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} style={btnStyle(page === totalPages)}>›</button>
          <button onClick={() => setPage(totalPages)} disabled={page === totalPages} style={btnStyle(page === totalPages)}>»</button>
        </div>
      </div>
    </div>
    </>
  )
})

// ── GroupedTable ──────────────────────────────────────────────────────────────
interface GroupedTableProps { panel: CPanel; data: any[]; filterValues?: Record<string,any>; clickFilters?: Record<string,any> }
const GroupedTable = memo(({ panel, data, filterValues = {}, clickFilters = {} }: GroupedTableProps) => {
  const cols          = panel.customColumns || []
  const groupByFields = panel.groupBy || []
  const [commentRow, setCommentRow] = React.useState<any|null>(null)
  const { app } = useAuthStore()
  const hasCommentCol = !!panel.commentCol
  const cw            = useCustomColWidths(panel, app ? `cview_colw_${app}_${panel.id}` : null, hasCommentCol ? 36 : 0)
  const groupMeta     = panel.groupMeta || []
  const [openL1, setOpenL1] = React.useState<Record<string, boolean>>({})
  const [openL2, setOpenL2] = React.useState<Record<string, boolean>>({})
  const [rowsPerPage, setRowsPerPage] = React.useState(panel.pageSize || 50)
  const [page, setPage] = React.useState(1)

  const { groups, sortedData } = React.useMemo(() => {
    const sorted = panel.sortBy?.length ? [...data].sort((a, b) => {
      for (const s of panel.sortBy!) {
        const av = String(a[s.col.toLowerCase()] ?? a[s.col.toUpperCase()] ?? '')
        const bv = String(b[s.col.toLowerCase()] ?? b[s.col.toUpperCase()] ?? '')
        const n = av.localeCompare(bv, undefined, { numeric: true })
        if (n !== 0) return s.dir === 'desc' ? -n : n
      }
      return 0
    }) : data
    type GroupNode = { key: string; rows: any[]; children: Record<string, { key: string; rows: any[] }> }
    const grps: Record<string, GroupNode> = {}
    for (const row of sorted) {
      const k1 = String(row[groupByFields[0]?.toLowerCase()] ?? row[groupByFields[0]?.toUpperCase()] ?? '')
      if (!grps[k1]) grps[k1] = { key: k1, rows: [], children: {} }
      grps[k1].rows.push(row)
      if (groupByFields[1]) {
        const k2 = String(row[groupByFields[1]?.toLowerCase()] ?? row[groupByFields[1]?.toUpperCase()] ?? '')
        if (!grps[k1].children[k2]) grps[k1].children[k2] = { key: k2, rows: [] }
        grps[k1].children[k2].rows.push(row)
      }
    }
    return { groups: grps, sortedData: sorted }
  }, [data, groupByFields.join(','), JSON.stringify(panel.sortBy)])

  const badgeColDefMap = React.useMemo(() => {
    const map: Record<string, CTableColumn | undefined> = {}
    for (const col of (panel.customColumns || [])) { if (col.badge) col.fields.forEach(f => { map[f] = col }) }
    return map
  }, [panel.customColumns])

  const badgeColDef = React.useCallback((col: string) => badgeColDefMap[col], [badgeColDefMap])

  React.useEffect(() => {
    if (!data.length) return
    const l1: Record<string, boolean> = {}; const l2: Record<string, boolean> = {}
    for (const row of data) {
      const k1 = String(row[groupByFields[0]?.toLowerCase()] ?? row[groupByFields[0]?.toUpperCase()] ?? '')
      const k2 = groupByFields[1] ? String(row[groupByFields[1]?.toLowerCase()] ?? row[groupByFields[1]?.toUpperCase()] ?? '') : ''
      l1[k1] = true; if (k2) l2[`${k1}__${k2}`] = true
    }
    setOpenL1(l1); setOpenL2(l2)
  }, [groupByFields.join(',')])

  React.useEffect(() => { setPage(1) }, [data.length])

  React.useEffect(() => {
    const expandAll = () => {
      const l1: Record<string, boolean> = {}; const l2: Record<string, boolean> = {}
      Object.values(groups).forEach(g => { l1[g.key] = true; Object.values(g.children).forEach(s => { l2[`${g.key}__${s.key}`] = true }) })
      setOpenL1(l1); setOpenL2(l2)
    }
    const collapseAll = () => {
      const l1: Record<string, boolean> = {}
      Object.values(groups).forEach(g => { l1[g.key] = false })
      setOpenL1(l1); setOpenL2({})
    }
    const handler = (e: Event) => { const action = (e as CustomEvent).detail; if (action === 'expand') expandAll(); else collapseAll() }
    document.addEventListener(`cview-grp-${panel.id}`, handler)
    return () => document.removeEventListener(`cview-grp-${panel.id}`, handler)
  }, [panel.id, groups])

  const renderBadgeCounts = React.useCallback((rows: any[], badgeCol: string, bcd?: CTableColumn, badgeOrder?: string[], countOnly?: boolean) => {
    const counts: Record<string, number> = {}
    rows.forEach(r => { const v = String(r[badgeCol.toLowerCase()] ?? r[badgeCol.toUpperCase()] ?? ''); if (v) counts[v] = (counts[v] || 0) + 1 })
    const entries = Object.entries(counts)
    if (badgeOrder?.length) {
      entries.sort(([a], [b]) => {
        const ai = badgeOrder.findIndex(o => o.toUpperCase() === a.toUpperCase())
        const bi = badgeOrder.findIndex(o => o.toUpperCase() === b.toUpperCase())
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
      })
    }
    return entries.map(([val, cnt]) => {
      const color = bcd?.badgeColors?.[val] || bcd?.badgeColors?.[val.toUpperCase()] || bcd?.badgeColor || STATUS_COLORS[val.toUpperCase()] || '#6b7280'
      return (
        <span key={val} title={`${val}: ${cnt}`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: countOnly ? '1px 7px' : '1px 8px', borderRadius: 20, background: color, color: '#fff', fontSize: 11, fontWeight: 700, marginLeft: 4, cursor: 'default' }}>
          {countOnly ? (
            <span style={{ fontSize: 11, fontWeight: 800 }}>{cnt}</span>
          ) : (
            <>
              <span style={{ fontSize: 9, opacity: 0.85 }}>{val}</span>
              <span style={{ background: 'rgba(0,0,0,0.2)', borderRadius: 10, padding: '0 5px', fontSize: 10, fontWeight: 800 }}>{cnt}</span>
            </>
          )}
        </span>
      )
    })
  }, [])

  const renderTemplate = React.useCallback((template: string, row: any) =>
    template.replace(/\{(\w+)\}/g, (_, f) => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? '')), [])

  const renderCell = React.useCallback((row: any, col: CTableColumn) => {
    const vals = col.fields.map(f => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? ''))
    if (col.image) return <CImageCell value={vals[0]} size={col.imageSize} round={col.imageRound} align={col.align} />
    const primary = vals[0]; const secondary = vals.slice(1)
    const bgColor = col.badge ? (col.badgeColors?.[primary] || col.badgeColors?.[primary.toUpperCase()] || col.badgeColor || STATUS_COLORS[primary.toUpperCase()] || '#6b7280') : undefined
    return col.badge ? (
      <span style={{ display: 'inline-block', padding: '3px 12px', borderRadius: 20, background: bgColor, color: '#fff', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{primary}</span>
    ) : (
      <div>
        <div style={{ fontWeight: 500, color: '#111827', whiteSpace: 'nowrap' }}>{primary}</div>
        {secondary.map((s, si) => s ? <div key={si} style={{ fontSize: 11, color: '#6b7280', marginTop: 1 }}>{s}</div> : null)}
      </div>
    )
  }, [])

  if (!cols.length) return <div style={{ padding: 20, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Configure columns in Edit Panel</div>

  const totalRows = data.length
  const effRpp = rowsPerPage === -1 ? totalRows || 1 : rowsPerPage
  const totalPages = Math.max(1, Math.ceil(totalRows / effRpp))
  const pageStart = (page - 1) * effRpp
  const pageEnd = rowsPerPage === -1 ? totalRows : pageStart + effRpp
  const pageRows = new Set(sortedData.slice(pageStart, pageEnd))
  const btnStyle = (disabled: boolean): React.CSSProperties => ({
    padding: '3px 9px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff',
    cursor: disabled ? 'not-allowed' : 'pointer', color: disabled ? '#d1d5db' : '#374151', fontSize: 12,
  })

  return (
    <>
    {commentRow && <CommentPopup panel={panel} row={commentRow} onClose={() => setCommentRow(null)} app={app} filterValues={{ ...filterValues, ...clickFilters }} />}
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <div style={{ position: 'relative', border: `1px solid ${panel.tableRowBorder || '#e5e7eb'}`, borderRadius: 6, overflow: 'hidden', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ overflowX: 'auto', overflowY: 'auto', flex: 1, minHeight: 0 }}>
          <table style={{ ...cw.tableStyle, borderCollapse: 'collapse', fontSize: 12 }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
              <tr style={{ background: panel.tableHeaderBg || '#1e293b' }}>
                {hasCommentCol && (
                  <th style={{ width:36, padding:'8px 6px', textAlign:'center', color: panel.tableHeaderColor||'#fff', fontWeight:700, fontSize:11, borderRight:'1px solid #334155' }}></th>
                )}
                {cols.map((col, ci) => (
                  <th key={ci} data-ccol={ccolKey(col)} style={{ padding: '8px 10px', textAlign: (col.align || 'left') as any, fontWeight: 700, color: panel.tableHeaderColor || '#fff', borderRight: '1px solid #334155', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: panel.tableHeaderBg || '#1e293b',
                    ...(cw.widthOf(col) !== undefined ? { width: cw.widthOf(col), overflow: 'hidden', textOverflow: 'ellipsis' } : {}) }}>
                    {col.header}
                    {cw.enabled && <ColResizeHandle onMouseDown={e => cw.startResize(e, ci)} onDoubleClick={cw.reset} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.values(groups).map(group => {
                const isL1Open = openL1[group.key] !== false
                const subGroups = Object.values(group.children)
                const hasL2 = subGroups.length > 0
                if (!group.rows.some(r => pageRows.has(r))) return null
                return (
                  <React.Fragment key={group.key}>
                    <tr style={{ background: panel.tableGroupBg?.[0] || '#1e3a5f', cursor: 'pointer' }} onClick={() => setOpenL1(p => ({ ...p, [group.key]: !isL1Open }))}>
                      <td colSpan={cols.length + (hasCommentCol ? 1 : 0)} style={{ padding: '7px 12px', color: panel.tableGroupColor?.[0] || '#fff', fontWeight: 700, fontSize: 12 }}>
                        <span style={{ marginRight: 8, fontSize: 11 }}>{isL1Open ? '▾' : '▸'}</span>
                        <span style={{ color: panel.tableGroupColor?.[0] || '#93c5fd' }}>{group.key}</span>
                        {groupMeta[0]?.template && group.rows[0] && (
                          <span style={{ marginLeft: 12, fontSize: 11, fontWeight: 400, opacity: 0.85 }}>{renderTemplate(groupMeta[0].template, group.rows[0])}</span>
                        )}
                        <span style={{ marginLeft: 10, fontSize: 11, opacity: 0.6, fontWeight: 400 }}>{group.rows.length} rows</span>
                        {groupMeta[0]?.badgeCounts && renderBadgeCounts(group.rows, groupMeta[0].badgeCounts, badgeColDef(groupMeta[0].badgeCounts), groupMeta[0].badgeOrder, groupMeta[0].badgeCountOnly)}
                      </td>
                    </tr>
                    {isL1Open && (hasL2 ? subGroups.map(sub => {
                      const l2Key = `${group.key}__${sub.key}`
                      const isL2Open = openL2[l2Key] !== false
                      if (!sub.rows.some(r => pageRows.has(r))) return null
                      return (
                        <React.Fragment key={sub.key}>
                          <tr style={{ background: panel.tableGroupBg?.[1] || '#2d4a6b', cursor: 'pointer' }} onClick={() => setOpenL2(p => ({ ...p, [l2Key]: !isL2Open }))}>
                            <td colSpan={cols.length + (hasCommentCol ? 1 : 0)} style={{ padding: '5px 24px', color: panel.tableGroupColor?.[1] || '#e2e8f0', fontWeight: 600, fontSize: 11 }}>
                              <span style={{ marginRight: 6, fontSize: 10 }}>{isL2Open ? '▾' : '▸'}</span>
                              <span style={{ color: panel.tableGroupColor?.[1] || '#bfdbfe' }}>{sub.key}</span>
                              {groupMeta[1]?.template && sub.rows[0] && (
                                <span style={{ marginLeft: 10, fontSize: 11, fontWeight: 400, opacity: 0.8 }}>{renderTemplate(groupMeta[1].template, sub.rows[0])}</span>
                              )}
                              <span style={{ marginLeft: 8, fontSize: 10, opacity: 0.6, fontWeight: 400 }}>{sub.rows.length} rows</span>
                              {groupMeta[1]?.badgeCounts && renderBadgeCounts(sub.rows, groupMeta[1].badgeCounts, badgeColDef(groupMeta[1].badgeCounts), groupMeta[1].badgeOrder, groupMeta[1].badgeCountOnly)}
                            </td>
                          </tr>
                          {isL2Open && sub.rows.filter(r => pageRows.has(r)).map((row, ri) => (
                            <tr key={ri} style={{ background: ri % 2 === 0 ? (panel.tableBodyBg || '#fff') : (panel.tableAltBg || '#f8fafc'), borderBottom: `1px solid ${panel.tableRowBorder || '#e5e7eb'}` }}>
                              {hasCommentCol && (
                                <td style={{ padding:'2px 4px', textAlign:'center', width:32 }}>
                                  <button onClick={() => setCommentRow(row)}
                                    style={{ background:'none', border:'none', cursor:'pointer', fontSize:12, padding:'1px 3px', color:'#7c3aed', lineHeight:1 }}>✏️</button>
                                </td>
                              )}
                              {cols.map((col, ci) => (
                                <td key={ci} style={{ padding: '5px 10px', paddingLeft: ci === 0 ? 32 : 10, borderRight: `1px solid ${panel.tableCellBorder || '#f1f5f9'}`, textAlign: (col.align || 'left') as any, verticalAlign: 'top', ...(cw.hasWidths ? { overflow: 'hidden', overflowWrap: 'anywhere' as const } : {}) }}>
                                  {renderCell(row, col)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </React.Fragment>
                      )
                    }) : group.rows.filter(r => pageRows.has(r)).map((row, ri) => (
                      <tr key={ri} style={{ background: ri % 2 === 0 ? '#fff' : '#f8fafc', borderBottom: `1px solid ${panel.tableRowBorder || '#e5e7eb'}` }}>
                        {hasCommentCol && (
                          <td style={{ padding:'2px 4px', textAlign:'center', width:32 }}>
                            <button onClick={() => setCommentRow(row)}
                              style={{ background:'none', border:'none', cursor:'pointer', fontSize:12, padding:'1px 3px', color:'#7c3aed', lineHeight:1 }}>✏️</button>
                          </td>
                        )}
                        {cols.map((col, ci) => (
                          <td key={ci} style={{ padding: '5px 10px', paddingLeft: ci === 0 ? 24 : 10, borderRight: `1px solid ${panel.tableCellBorder || '#f1f5f9'}`, textAlign: (col.align || 'left') as any, verticalAlign: 'top', ...(cw.hasWidths ? { overflow: 'hidden', overflowWrap: 'anywhere' as const } : {}) }}>
                            {renderCell(row, col)}
                          </td>
                        ))}
                      </tr>
                    )))}
                  </React.Fragment>
                )
              })}
              {!data.length && <tr><td colSpan={cols.length + (hasCommentCol ? 1 : 0)} style={{ padding: 24, textAlign: 'center', color: '#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#f9fafb', borderTop: '1px solid #e5e7eb', fontSize: 12, gap: 8, flexShrink: 0, flexWrap: 'wrap', rowGap: 6 }}>
        <div style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>
          Showing <strong>{Math.min(pageStart + 1, totalRows)}</strong>–<strong>{rowsPerPage === -1 ? totalRows : Math.min(pageEnd, totalRows)}</strong> of <strong>{totalRows.toLocaleString('en-IN')}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ color: '#6b7280', whiteSpace: 'nowrap', fontSize: 11 }}>ROWS/PAGE</span>
          <RppSelect value={rowsPerPage} onChange={n => { setRowsPerPage(n); setPage(1) }} />
          <button onClick={() => setPage(1)} disabled={page === 1} style={btnStyle(page === 1)}>«</button>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} style={btnStyle(page === 1)}>‹</button>
          <span style={{ padding: '3px 10px', borderRadius: 6, background: '#0747bd', color: '#fff', fontWeight: 700, fontSize: 12, minWidth: 28, textAlign: 'center' as const }}>{page}</span>
          <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} style={btnStyle(page === totalPages)}>›</button>
          <button onClick={() => setPage(totalPages)} disabled={page === totalPages} style={btnStyle(page === totalPages)}>»</button>
        </div>
      </div>
    </div>
    </>
  )
})

// ── PanelCard ─────────────────────────────────────────────────────────────────
interface PanelProps {
  panel: CPanel; data: any[]; loading: boolean
  clickFilters?: Record<string, any>
  filterValues?: Record<string, any>
  panelHeight?: number
  onChartClick: (p: CPanel, e: any) => void
  onCardClick: (p: CPanel) => void
}
const PanelCard = memo(({ panel, data, loading, clickFilters = {}, filterValues = {}, onChartClick, onCardClick, inContainer = false, panelHeight }: PanelProps & { inContainer?: boolean; panelHeight?: number }) => {
  const lc = panel.labelCol?.toLowerCase() || 'label'
  const vc = panel.valueCol?.toLowerCase() || 'value'
  const color       = panel.color || COLORS[0]
  const panelColors = panel.colors?.length ? panel.colors : COLORS
  const isClicked   = panel.clickFilter && clickFilters[panel.clickFilter] !== undefined
  const isCardActive = !!clickFilters['__cardActive']
  // QlikView-style legend multi-select: clicking a legend item filters the chart
  const [legendSelected, setLegendSelected] = React.useState<Set<string>>(new Set())
  // Legend drag-select highlight state
  const [lgDragKeys, setLgDragKeys] = React.useState<Set<string>>(new Set())
  const lgDragRef = React.useRef<Set<string>>(new Set())
  const lgDragging = React.useRef(false)
  // Drag-select state: track mouse drag over bars to multi-select X-axis values
  const dragStartRef = React.useRef<string | null>(null)
  const dragSelRef   = React.useRef<Set<string>>(new Set())
  const [isDragging, setIsDragging] = React.useState(false)
  // Sync legend selection with external filter (listbox/clear updates → legend stays in sync)
  React.useEffect(() => {
    // Determine the active filter value from either clickFilter or clickAction
    const _clickActionColMatch = panel.clickAction?.match(/setFilter\s*\(\s*['"]([\w]+)['"]/i)
    const _clickActionCol = _clickActionColMatch ? _clickActionColMatch[1] : null
    // For multi-series: check active cyclic dim or seriesCol for legend sync
    const _seriesCol = (panel as any).seriesCol
    const _cDims: string[] = (panel as any).cyclicDims || []
    const _cIdx = ((panel as any)._activeDimIdx ?? 0) % (_cDims.length || 1)
    const _activeCyclic = _cDims[_cIdx] || ''
    // Use active cyclic dim if different from seriesCol, else use seriesCol
    const _legendFilterCol = _activeCyclic && _activeCyclic !== _seriesCol ? _activeCyclic : _seriesCol
    const extVal = panel.clickFilter
      ? (clickFilters[panel.clickFilter] ?? filterValues[panel.clickFilterTarget || panel.clickFilter])
      : _clickActionCol
        ? filterValues[_clickActionCol]
        : _legendFilterCol
          ? (clickFilters[_legendFilterCol] ?? filterValues[_legendFilterCol])
          : undefined
    if (extVal === null || extVal === undefined) { setLegendSelected(new Set()); return }
    const arr: string[] = Array.isArray(extVal) ? extVal.map(String) : [String(extVal)]
    // Only sync legend if the filter value matches at least one of this panel's own series keys.
    // Prevents external dimension filters (e.g. month='August') from wrongly dimming year charts.
    // EXCEPTION: if extVal came from seriesCol filter, always sync (it matches series by definition)
    const _seriesColFilter = (panel as any).seriesCol
    const fromSeriesCol = _seriesColFilter && extVal === filterValues[_seriesColFilter]
    if (panel.series?.length && !fromSeriesCol) {
      const _nrmS = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
      const seriesKeys = panel.series.map((s: any) => _nrmS(s.key))
      const hasMatch = arr.some(v => seriesKeys.includes(_nrmS(v)))
      if (!hasMatch) { setLegendSelected(new Set()); return }
    }
    setLegendSelected(new Set(arr))
  }, [clickFilters, filterValues, panel.clickFilter, panel.clickAction, panel.series, (panel as any).seriesCol])
  const toggleLegend = (key: string, isSeries?: boolean) => {
    if (isSeries && (panel as any).seriesCol) {
      // Pass to parent via onChartClick with __seriesToggle flag
      // Parent (CViewViewer.handleChartClick) has access to refs and setters
      onChartClick(panel, { activeLabel: key, __seriesToggle: true, __seriesCol: (panel as any).seriesCol })
    } else {
      onChartClick(panel, { activeLabel: key, __multi: true })
    }
  }
  const onClick     = (entry: any) => onChartClick(panel, entry)
  const barCellClick = (barData: any, _i: number, e: React.MouseEvent) => {
    e.stopPropagation()
    // QlikView style: every bar click toggles that value in/out of multi-selection
    // Ctrl/Shift still works but is not required
    const isMulti = true
    const rowData = barData?.payload ?? barData
    // Use clickFilterValue col if set, otherwise use labelCol
    const filterValCol = panel.clickFilterValue?.toLowerCase() || lc
    // For cyclic dim charts: row[lc] = base label (e.g. 'April'), _subLabel = year (e.g. '23-24')
    const label = String(rowData?.[filterValCol] ?? rowData?.[lc] ?? rowData?.activeLabel ?? rowData?.name ?? '').trim()

    if (!label) return

    // If cyclic dim active and _subLabel exists (year/series value), set both filters
    const subLabel = rowData?._subLabel
    if (subLabel && (panel as any).seriesCol) {
      // Single-select for year (not multi) — replace previous year selection
      onChartClick(panel, { activeLabel: String(subLabel), __seriesToggle: true, __seriesCol: (panel as any).seriesCol, __singleSeries: true })
    }
    onChartClick(panel, { activeLabel: label, __multi: isMulti })
  }

  const TreemapCell = (props: any) => {
    const { x, y, width, height, name, index } = props
    return (
      <g>
        <rect x={x} y={y} width={width} height={height} fill={panelColors[(index || 0) % panelColors.length]} stroke="#fff" strokeWidth={2} rx={4} />
        {width > 40 && height > 25 && <text x={x + width / 2} y={y + height / 2} textAnchor="middle" fill="#fff" fontSize={11} fontWeight={600}>{name}</text>}
      </g>
    )
  }

  const ChartContent = () => {
    if (loading) return <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 13 }}>Loading…</div>

    if (panel.type === 'kpi') {
      const hdrColor   = panel.headerColor
      const hasHeader  = !!hdrColor
      const align      = panel.titleAlign || 'center'
      const valueColor = panel.bodyColor || color
      const metrics    = panel.metrics
      return (
        <div style={{ borderRadius: 10, overflow: 'hidden', cursor: panel.clickAction ? 'pointer' : 'default',
          boxShadow: isCardActive ? '0 0 0 3px #fff, 0 0 0 5px ' + (hdrColor || color) : 'none', transition: 'box-shadow .15s', margin: inContainer ? 0 : '-14px', height: inContainer ? '100%' : undefined, boxSizing: 'border-box' as const }}
          onClick={() => panel.clickAction && onCardClick(panel)}>
          {hasHeader && (
            <div style={{ background: hdrColor, padding: '8px 16px', textAlign: align as any,
              color: panel.headerTextColor || '#fff', fontWeight: 800, fontSize: 13,
              letterSpacing: '0.08em', textTransform: 'uppercase' as const, fontFamily: "'Outfit', sans-serif" }}>
              {panel.title}
              {panel.clickAction && <span style={{ fontSize: 10, marginLeft: 6, opacity: 0.7 }}>▶</span>}
            </div>
          )}
          <div style={{ padding: '16px', background: panel.bodyBg || '#fff', textAlign: align as any,
            display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
            {metrics?.length ? (
              <>
              {metrics.map((m, mi) => {
                const mval = computeMetric(m, data, (panel as any)._panelScope || {})
                return (
                  <FitText key={mi} size={28} style={{ fontWeight: 800, color: valueColor,
                    fontFamily: "'Outfit', sans-serif", lineHeight: 1.1,
                    marginBottom: mi < metrics.length - 1 ? 8 : 0 }}>
                    {formatMetricVal(mval, m, panel)}
                  </FitText>
                )
              })}
              {panel.subLabel && <div style={{ fontSize: 12, color: panel.bodyColor || '#9ca3af', marginTop: 6, opacity: 0.75 }}>{panel.subLabel}</div>}
              </>
            ) : (
              <>
                <FitText size={36} style={{ fontWeight: 800, color: valueColor, fontFamily: "'Outfit', sans-serif", lineHeight: 1 }}>
                  {fmtNum((data[0] || {})[vc] ?? 0, panel.prefix || '', panel.suffix || '', panel.numFormat || 'auto', panel.decimals)}
                </FitText>
                {panel.subLabel && <div style={{ fontSize: 12, color: panel.bodyColor || '#9ca3af', marginTop: 6, opacity: 0.75 }}>{panel.subLabel}</div>}
                {panel.clickAction && !hasHeader && <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 4, opacity: 0.5 }}>▶ click to filter</div>}
              </>
            )}
          </div>
        </div>
      )
    }

        if (panel.type === 'plain') {
      const rawVal = panel.staticHtml?.trim()
        ? panel.staticHtml
        : panel.sql?.trim()
          ? ((data[0]||{})[vc] ?? (data[0]||{})[panel.valueCol?.toLowerCase()||''] ?? panel.title ?? '')
          : (panel.title || '')
      const txt = String(rawVal)
      const fontSize   = panel.plainFontSize   ?? 14
      const fontWeight: any = panel.plainFontWeight ?? 'normal'
      const lineHeight = panel.plainLineHeight ?? 1.5
      const align  = panel.titleAlign || 'left'
      const col    = panel.bodyColor  || (panel.bodyBg ? '#fff' : '#111827')
      const bg     = panel.bodyBg || panel.color || 'transparent'
      const radius = panel.borderRadius ?? (panel.bodyBg || panel.color ? 8 : 0)
      const border = panel.border || (panel.bodyBg || panel.color ? `2px solid ${panel.color || panel.bodyBg}` : 'none')
      return (
        <div style={{ fontSize, fontWeight, lineHeight, color:col, textAlign:align as any,
          fontFamily:"'Outfit', sans-serif", background:bg, borderRadius:radius,
          border, padding: bg !== 'transparent' ? '8px 12px' : '4px 0', width:'100%', height:'100%',
          boxSizing:'border-box' as const, display:'flex', alignItems:'center',
          justifyContent: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start' }}>
          {txt}
        </div>
      )
    }

    if (panel.type === 'kpi-multi') {
      const metrics  = panel.metrics || [{ label: panel.title, valueCol: vc, aggType: 'sum' as const }]
      const hdrColor = panel.headerColor || color
      return (
        <div style={{ borderRadius: 10, overflow: 'hidden', cursor: panel.clickAction ? 'pointer' : 'default',
          boxShadow: isCardActive ? '0 0 0 3px #fff, 0 0 0 5px ' + hdrColor : 'none', transition: 'box-shadow .15s' }}
          onClick={() => panel.clickAction && onCardClick(panel)}>
          <div style={{ background: hdrColor, padding: '10px 16px', textAlign: 'center', color: panel.headerTextColor || '#fff', fontWeight: 800, fontSize: 14, letterSpacing: '0.08em', textTransform: 'uppercase', fontFamily: "'Outfit', sans-serif" }}>
            {panel.title}
            {panel.clickAction && <span style={{ fontSize: 10, marginLeft: 6, opacity: 0.7 }}>▶</span>}
          </div>
          <div style={{ padding: '10px 16px', background: panel.bodyBg || '#fff' }}>
            {metrics.map((m, i) => {
              const val   = computeMetric(m, data)
              const badge = computePctBadge(m, data)
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 6, rowGap: 2, marginBottom: i < metrics.length - 1 ? 8 : 0 }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: panel.bodyColor || '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{m.label}</span>
                  {/* value + badge wrap / tighten in a narrow (phone, two-up) card instead of spilling out */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0, marginLeft: 'auto' }}>
                    <span style={{ fontSize: 15, fontWeight: 800, color: panel.bodyColor || '#111827', fontFamily: "'Outfit', sans-serif" }}>
                      {formatMetricVal(val, m, panel)}
                    </span>
                    {badge !== null && (
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: parseFloat(badge) > 0 ? '#10b981' : '#6b7280', padding: '1px 7px', borderRadius: 10, minWidth: 44, textAlign: 'center' as const }}>{badge}</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )
    }

    if (panel.type === 'table-custom') {
      if (!panel.customColumns?.length) return (
        <div style={{ padding: 20, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Configure columns in Edit Panel → Custom Columns</div>
      )
      if (panel.groupBy?.length) return <GroupedTable panel={panel} data={data} filterValues={filterValues} clickFilters={clickFilters} />
      const renderCell = (row: any, col: CTableColumn) => {
        const vals = col.fields.map(f => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? ''))
        if (col.image) return <CImageCell value={vals[0]} size={col.imageSize} round={col.imageRound} align={col.align} />
        const primary = vals[0]; const secondary = vals.slice(1)
        const bgColor = col.badge ? (col.badgeColors?.[primary] || col.badgeColors?.[primary.toUpperCase()] || col.badgeColor || STATUS_COLORS[primary.toUpperCase()] || '#6b7280') : undefined
        return col.badge ? (
          <span style={{ display: 'inline-block', padding: '3px 12px', borderRadius: 20, background: bgColor, color: '#fff', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{primary}</span>
        ) : (
          <div>
            <div style={{ fontWeight: 500, color: panel.tableBodyColor || '#111827', whiteSpace: 'nowrap' }}>{primary}</div>
            {secondary.map((s, si) => s ? <div key={si} style={{ fontSize: 11, color: panel.tableBodyColor || '#6b7280', marginTop: 1, opacity: 0.7 }}>{s}</div> : null)}
          </div>
        )
      }
      return <FlatCustomTable panel={panel} data={data} renderCell={renderCell} filterValues={filterValues} clickFilters={clickFilters} />
    }

    if (panel.type === 'table') {
      const cols = panel.tableColumns?.length ? panel.tableColumns : data[0] ? Object.keys(data[0]) : []
      return (
        <div style={{ overflowX: 'auto', maxHeight: 340 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr style={{ background: '#f3f4f6' }}>
              {cols.map(c => <th key={c} style={{ padding: '8px 10px', textAlign: 'left', fontWeight: 700, color: '#374151', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap' }}>{c}</th>)}
            </tr></thead>
            <tbody>
              {data.slice(0, 500).map((row, i) => (
                <tr key={i} onClick={() => onClick(row)} style={{ background: i % 2 === 0 ? '#fff' : '#f9fafb', cursor: panel.clickFilter ? 'pointer' : 'default' }}>
                  {cols.map(c => <td key={c} style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', color: '#374151' }}>{String(row[c] ?? '')}</td>)}
                </tr>
              ))}
              {!data.length && <tr><td colSpan={cols.length} style={{ padding: 24, textAlign: 'center', color: '#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }

    if (panel.type === 'text') return (
      <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.6 }} dangerouslySetInnerHTML={{ __html: panel.staticHtml || '' }} />
    )

    // Apply sort order to data (used by all chart types)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const sortedData = React.useMemo(() => {
      const bs = panel.barSort || (panel.dataOrder?.length ? 'custom' : 'default')
      const _nrm = (v: any) => String(v ?? '').trim().toLowerCase()
      if (bs === 'asc') return [...data].sort((a,b) => _nrm(a[lc]).localeCompare(_nrm(b[lc])))
      if (bs === 'desc') return [...data].sort((a,b) => _nrm(b[lc]).localeCompare(_nrm(a[lc])))
      if (bs === 'selected-first') {
        const selVals = new Set(Array.from(legendSelected).map(s => s.trim().toLowerCase()))
        if (!selVals.size) return data
        return [...data].sort((a,b) => {
          const aS = selVals.has(_nrm(a[lc])) ? 0 : 1
          const bS = selVals.has(_nrm(b[lc])) ? 0 : 1
          return aS - bS
        })
      }
      if (bs === 'custom' && panel.dataOrder?.length) {
        const orderMap = Object.fromEntries(panel.dataOrder.map((v, i) => [v.trim().toLowerCase(), i]))
        return [...data].sort((a,b) => {
          const ai = orderMap[_nrm(a[lc])] ?? 999
          const bi = orderMap[_nrm(b[lc])] ?? 999
          return ai !== bi ? ai - bi : 0
        })
      }
      return data
    }, [data, panel.barSort, panel.dataOrder, lc, legendSelected])


    if (panel.type === 'pie' || panel.type === 'donut') {
      const showPieLgnd  = panel.showLegend !== false
      const showPieTip   = panel.showTooltip !== false
      const showPieLabel = panel.showBarLabel !== false  // reuse showBarLabel toggle
      const pieLgnPos   = panel.legendPosition || 'bottom'
      const pieLgnAlign  = pieLgnPos === 'right' ? 'right' : 'center'
      const pieLgnLayout = pieLgnPos === 'right' ? 'vertical' : 'horizontal'
      const pieLgnVAlign = pieLgnPos === 'right' ? 'middle' : pieLgnPos === 'top' ? 'top' : 'bottom'
      // Height: account for labels (need extra space) + legend at bottom
      const pieH = panelHeight
        ? Math.max(160, panelHeight - 20)
        : (showPieLabel ? 320 : (showPieLgnd && pieLgnPos !== 'right' ? 280 : 260))
      return (
        <ResponsiveContainer width="100%" height={pieH}>
          <PieChart>
            <Pie data={sortedData} dataKey={vc} nameKey={lc} cx="50%" cy="50%"
              innerRadius={panel.type === 'donut' ? (panel.donutInnerRadius ?? '55%') : 0} outerRadius={panel.donutOuterRadius ?? '70%'}
              label={showPieLabel
                ? ({ name, percent, value }: { name: string; percent: number; value: number }) =>
                    `${name} ${fmtNum(value, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)} (${(percent * 100).toFixed(0)}%)`
                : false}
              labelLine={showPieLabel}
              onClick={onClick}>
              {data.map((row: any, i: number) => {
                // QlikView-style: selected slice full opacity, others dimmed
                const sliceLabel = String(row[lc] ?? '')
                const _norm = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
                const selectedVal = panel.clickFilter
                  ? clickFilters[panel.clickFilter]
                  : panel.clickAction?.match(/setFilter\s*\(\s*['"]([\w]+)['"]/i)?.[1]
                    ? filterValues[panel.clickAction.match(/setFilter\s*\(\s*['"]([\w]+)['"]/i)![1]]
                    : undefined
                const hasSelection = selectedVal !== undefined && selectedVal !== null &&
                  (Array.isArray(selectedVal) ? selectedVal.length > 0 : true)
                const isSelected = hasSelection && (Array.isArray(selectedVal)
                  ? selectedVal.some((v: any) => _norm(v) === _norm(sliceLabel))
                  : _norm(selectedVal) === _norm(sliceLabel))
                const opacity = hasSelection ? (isSelected ? 1 : 0.25) : 1
                const stroke = isSelected ? '#fff' : 'none'
                return <Cell key={i} fill={panelColors[i % panelColors.length]} fillOpacity={opacity} stroke={stroke} strokeWidth={isSelected ? 2 : 0} />
              })}
            </Pie>
            {showPieTip && <Tooltip formatter={(v: any) => fmtNum(v, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)} />}
            {showPieLgnd && <Legend verticalAlign={pieLgnVAlign} align={pieLgnAlign as any} layout={pieLgnLayout as any} wrapperStyle={{ fontSize:11 }} />}
          </PieChart>
        </ResponsiveContainer>
      )
    }

    if (panel.type === 'scatter') return (
      <ResponsiveContainer width="100%" height={260}>
        <ScatterChart><CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey={lc} />
                      <YAxis dataKey={vc} />
          <Tooltip />{panel.showLegend !== false && <Legend verticalAlign={panel.legendPosition === 'right' ? 'middle' : panel.legendPosition === 'top' ? 'top' : 'bottom'} align={panel.legendPosition === 'right' ? 'right' : 'center'} layout={panel.legendPosition === 'right' ? 'vertical' : 'horizontal'} wrapperStyle={{ fontSize:11 }} />}
          <Scatter data={data} fill={color} onClick={onClick} />
        </ScatterChart>
      </ResponsiveContainer>
    )

    if (panel.type === 'treemap') {
      const tmData = data.map(r => ({ name: r[lc], size: Number(r[vc] ?? 0) }))
      return (
        <ResponsiveContainer width="100%" height={260}>
          <Treemap data={tmData} dataKey="size" aspectRatio={4 / 3} stroke="#fff" content={<TreemapCell />} />
        </ResponsiveContainer>
      )
    }

    const isHBar    = panel.type === 'hbar'
    const isStacked = panel.barStacked || panel.seriesDisplay === 'stacked'
    const showGrid  = panel.showGrid !== false
    const showLgnd  = panel.showLegend !== false
    const showTip   = panel.showTooltip !== false
    const barSz     = panel.barSize || (isHBar ? 20 : undefined)
    const barMaxSz  = panel.barSize ? undefined : 60
    const barRad    = panel.barRadius ?? 4
    const ChartComp = panel.type === 'line' ? LineChart : panel.type === 'area' ? AreaChart : BarChart
    const customLegend = showLgnd && !panel.series?.length && (panel.colors?.length || panel.labelColors) ? (
      <div style={{ display:'flex', flexWrap:'wrap', gap:'4px 12px',
        padding: panel.legendPosition === 'right' ? '4px 0 4px 8px' : panel.legendPosition === 'top' ? '4px 4px 8px' : '8px 4px 2px',
        justifyContent: panel.legendPosition === 'right' ? 'flex-start' : 'center',
        flexDirection: panel.legendPosition === 'right' ? 'column' : 'row',
        alignSelf: panel.legendPosition === 'right' ? 'center' : undefined,
        flexShrink: 0, maxWidth: panel.legendPosition === 'right' ? 120 : undefined }}>
        {sortedData.map((row: any, i: number) => {
          const label = String(row[lc] ?? '').trim()
          const barColor = panel.labelColors?.[label] || panel.labelColors?.[label.toUpperCase()] || panelColors[i % panelColors.length]
          return (
            <span key={i}
              onClick={() => toggleLegend(label)}
              style={{ display:'flex', alignItems:'center', gap:4, fontSize:11, cursor:'pointer', userSelect:'none',
                fontFamily:"'Outfit',sans-serif",
                opacity: legendSelected.size === 0 || Array.from(legendSelected).some(s => s.trim().toLowerCase() === label.trim().toLowerCase()) ? 1 : 0.35,
                fontWeight: Array.from(legendSelected).some(s => s.trim().toLowerCase() === label.trim().toLowerCase()) ? 700 : 400,
                padding:'2px 5px', borderRadius:4,
                background: Array.from(legendSelected).some(s => s.trim().toLowerCase() === label.trim().toLowerCase()) ? `${barColor}22` : 'transparent',
                border: Array.from(legendSelected).some(s => s.trim().toLowerCase() === label.trim().toLowerCase()) ? `1px solid ${barColor}88` : '1px solid transparent',
              }}>
              <span style={{ width:10, height:10, borderRadius:2, background:barColor, display:'inline-block', flexShrink:0 }} />
              {label}
            </span>
          )
        })}
      </div>
    ) : null
    const legendIsRight = panel.legendPosition === 'right'
    const legendIsTop   = panel.legendPosition === 'top'
    const hasVisibleLegend = showLgnd && (!!panel.series?.length || !!(panel.colors?.length || panel.labelColors))
    const chartHeight = panelHeight ? Math.max(100, panelHeight - (hasVisibleLegend ? (legendIsRight ? 70 : 110) : 20)) : panel.series?.length ? 280 : (panel.xAxisAngle ? 260 : 250)
    const resolvedBgImage = panel.chartBgImage?.startsWith('ls:')
      ? (() => { try { return localStorage.getItem(panel.chartBgImage!.slice(3)) || '' } catch { return '' } })()
      : (panel.chartBgImage || '')
    const chartBgStyle: React.CSSProperties = panel.chartBg || resolvedBgImage ? {
      background: resolvedBgImage
        ? `url('${resolvedBgImage}') center/cover no-repeat${panel.chartBg ? `, ${panel.chartBg}` : ''}`
        : panel.chartBg || 'transparent',
      borderRadius: 8, padding: 4
    } : {}
    const clickActionCol = (() => {
      if (!panel.clickAction) return null
      const m = panel.clickAction.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*bar\s*\)/i)
      return m ? m[1] : null
    })()
    return (
      <>
      <div style={{ display:'flex', flexDirection: legendIsRight && hasVisibleLegend ? 'row' : legendIsTop && hasVisibleLegend ? 'column-reverse' : 'column', flex:1, minHeight:0, alignItems: legendIsRight && hasVisibleLegend ? 'stretch' : undefined }}>
      <div style={{ ...chartBgStyle, flex:1, minWidth:0, userSelect: isDragging ? 'none' : 'auto', position:'relative' }}>
      <ResponsiveContainer width="100%" height={chartHeight} minHeight={200}>
        <ChartComp data={sortedData} layout={isHBar ? 'vertical' : 'horizontal'}
          onMouseDown={(e: any) => {
            if (!panel.clickFilter && !panel.clickAction) return
            const xVal = e?.activeLabel
            if (!xVal) return
            dragStartRef.current = xVal
            dragSelRef.current = new Set([xVal])
            // Don't set isDragging yet — wait until mouse moves to a DIFFERENT bar
          }}
          onMouseMove={(e: any) => {
            if (!dragStartRef.current) return
            const xVal = e?.activeLabel
            if (xVal && xVal !== dragStartRef.current) {
              // Moved to a different bar — now it's a real drag
              setIsDragging(true)
              dragSelRef.current.add(xVal)
            }
          }}
          onMouseUp={(e: any) => {
            const wasDragging = isDragging
            const xVal = e?.activeLabel
            if (xVal) dragSelRef.current.add(xVal)
            setIsDragging(false)
            dragStartRef.current = null
            const sel = Array.from(dragSelRef.current).filter(Boolean)
            dragSelRef.current = new Set()
            if (!wasDragging || sel.length <= 1) return  // single click → barCellClick handles it
            const baseLabels = [...new Set(sel.map((v: string) => v.includes('|~|') ? v.split('|~|')[0] : v))]
            const subLabels  = [...new Set(sel.filter((v: string) => v.includes('|~|')).map((v: string) => v.split('|~|')[1]))]
            if (panel.clickFilter && baseLabels.length > 0)
              onChartClick(panel, { __dragSelect: baseLabels, activeLabel: baseLabels[0], __multi: true })
            if (subLabels.length > 0 && (panel as any).seriesCol)
              onChartClick(panel, { __dragSelect: subLabels, activeLabel: subLabels[0], __seriesToggle: true, __seriesCol: (panel as any).seriesCol })
          }}
          onMouseLeave={() => {
            setIsDragging(false)
            dragStartRef.current = null
            dragSelRef.current = new Set()
          }}>
          {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" strokeOpacity={0.8} />}
          {isHBar ? <><YAxis dataKey={lc} type="category" width={120} tick={{ fontSize: 11 }} label={panel.yAxisLabel?{value:panel.yAxisLabel,angle:-90,position:'insideLeft',fontSize:11}:undefined} /><XAxis type="number" tick={{ fontSize: 11 }} domain={[panel.yAxisMin??'auto',panel.yAxisMax??'auto']} tickFormatter={(v:any) => fmtAxis(v, panel.prefix, panel.suffix, panel.numFormat)} /></>
                  : <>{(panel as any).cyclicDims?.length && panel.seriesCol ? (
              <XAxis dataKey='_xKey' height={52} interval={0}
                tick={(props: any) => {
                  const {x,y,payload} = props
                  const row = data.find((d:any) => d._xKey === payload.value)
                  const sub = row?._subLabel || payload.value
                  const base = row?.[lc] || ''
                  const dataIdx = data.findIndex((d:any) => d._xKey === payload.value)
                  const prevRow = dataIdx > 0 ? data[dataIdx-1] : null
                  const isFirstOfGroup = !prevRow || prevRow[lc] !== base
                  return (
                    <g transform={`translate(${x},${y})`}>
                      <text x={0} y={0} dy={14} textAnchor='middle' fill='#374151' fontSize={11}>{sub}</text>
                      {isFirstOfGroup && base && <text x={0} y={0} dy={30} textAnchor='middle' fill='#6b7280' fontSize={11} fontWeight={600}>{base}</text>}
                    </g>
                  )
                }}
                label={panel.xAxisLabel?{value:panel.xAxisLabel,position:'insideBottomRight',offset:0,fontSize:11,fill:'#6b7280'}:undefined}
              />
            ) : panel.xAxisAngle ? (
              <XAxis dataKey={lc} height={60} interval={0}
                tick={(props: any) => {
                  const {x,y,payload} = props
                  return <g transform={`translate(${x},${y})`}><text x={0} y={0} dy={8} textAnchor='end' fill='#6b7280' fontSize={11} transform={`rotate(${panel.xAxisAngle})`}>{payload.value}</text></g>
                }}
                label={panel.xAxisLabel?{value:panel.xAxisLabel,position:'insideBottomRight',offset:0,fontSize:11,fill:'#6b7280'}:undefined}
              />
            ) : (
              <XAxis dataKey={lc} height={30} interval={0} tick={{ fontSize: 11 }}
                label={panel.xAxisLabel?{value:panel.xAxisLabel,position:'insideBottomRight',offset:0,fontSize:11,fill:'#6b7280'}:undefined}
              />
            )}
            <YAxis tick={{ fontSize: 11 }} domain={[panel.yAxisMin ?? 0, panel.yAxisMax ?? 'auto']} tickFormatter={(v:any) => fmtAxis(v, panel.prefix, panel.suffix, panel.numFormat)} label={panel.yAxisLabel?{value:panel.yAxisLabel,angle:-90,position:'insideLeft',fontSize:11}:undefined} /></>}
          {showTip && <Tooltip
            content={(props: any) => {
              if (!props.active || !props.payload?.length) return null
              const lcColors: Record<string,string> = {}
              for (const [k,v2] of Object.entries(panel.labelColors||{})) lcColors[k.toUpperCase()] = v2 as string
              return (
                <div style={{ background:'#1f2937', borderRadius:8, padding:'8px 12px', fontSize:12, fontFamily:"'Outfit',sans-serif", boxShadow:'0 4px 12px rgba(0,0,0,.3)' }}>
                  <div style={{ fontWeight:700, fontSize:13, color:'#f9fafb', marginBottom:6 }}>{props.label}</div>
                  {props.payload.map((entry: any, i: number) => {
                    const col = lcColors[String(entry.name).toUpperCase()] || entry.color || entry.fill
                    const isSingle = !panel.series?.length || panel.series.length <= 1
                    return (
                      <div key={i} style={{ display:'flex', alignItems:'center', gap:6, marginBottom:3 }}>
                        {!isSingle && <span style={{ width:10, height:10, borderRadius:2, background:col, flexShrink:0, display:'inline-block' }} />}
                        {!isSingle && <span style={{ color:'#d1d5db' }}>{entry.name}</span>}
                        <span style={{ color:'#f9fafb', fontWeight:700, marginLeft: isSingle ? 0 : 'auto', paddingLeft: isSingle ? 0 : 8 }}>{fmtNum(entry.value, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)}</span>
                      </div>
                    )
                  })}
                </div>
              )
            }}
          />}
          {showLgnd && !!panel.series?.length && (
            <Legend
              wrapperStyle={{ fontSize:11, paddingTop:4 }}
              verticalAlign={legendIsRight ? 'middle' : legendIsTop ? 'top' : 'bottom'}
              align={legendIsRight ? 'right' : 'center'}
              layout={legendIsRight ? 'vertical' : 'horizontal'}
              content={({ payload }: any) => {
                const lgFireDrag = (keys: string[]) => {
                  setLgDragKeys(new Set())  // clear visual highlight
                  if (keys.length < 2) return
                  const cDimsD: string[] = (panel as any).cyclicDims || []
                  const cIdxD = ((panel as any)._activeDimIdx ?? 0) % (cDimsD.length || 1)
                  const activeCyclicD = cDimsD[cIdxD] || ''
                  const seriesColD = activeCyclicD && activeCyclicD !== (panel as any).seriesCol ? activeCyclicD : (panel as any).seriesCol
                  if (seriesColD) onChartClick(panel, { __dragSelect: keys, activeLabel: keys[0], __seriesToggle: true, __seriesCol: seriesColD })
                }
                return (
                <div style={{ display:'flex', flexWrap:'wrap', gap:'3px 10px',
                  justifyContent: legendIsRight ? 'flex-start' : 'center',
                  flexDirection: legendIsRight ? 'column' : 'row',
                  padding: legendIsRight ? '0 0 0 8px' : '6px 4px 0',
                  userSelect: 'none' }}
                  onMouseUp={() => {
                    // Handled by span onMouseUp
                  }}
                  onMouseLeave={() => {
                    if (lgDragging.current) {
                      lgDragging.current = false
                      lgFireDrag(Array.from(lgDragRef.current))
                      lgDragRef.current = new Set()
                      setLgDragKeys(new Set())
                    }
                  }}>
                  {(payload ?? []).map((entry: any, i: number) => {
                    const key = entry.dataKey || entry.value
                    const isOn = legendSelected.size === 0 || Array.from(legendSelected).some(s => s.trim().toLowerCase() === String(key).trim().toLowerCase())
                    // Dim if this series has no data for selected months
                    const _lgNorm = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
                    const _lgFilterCol = panel.clickFilter || panel.clickAction?.match(/setFilter\s*\(['"]([\w]+)['"]/i)?.[1]
                    const _lgFilterVal = _lgFilterCol ? (filterValues[_lgFilterCol] ?? clickFilters[panel.clickFilter||'']) : undefined
                    const _lgHasFilter = _lgFilterVal !== null && _lgFilterVal !== undefined && (Array.isArray(_lgFilterVal) ? _lgFilterVal.length > 0 : true)
                    const _lgLabelFilter = _lgHasFilter && _lgFilterCol && _lgFilterCol !== (panel as any).seriesCol
                    const seriesHasData = !_lgLabelFilter || sortedData.some((row: any) => {
                      const cellLabel = String(row[lc] ?? '')
                      const cellOk = Array.isArray(_lgFilterVal)
                        ? _lgFilterVal.some((v: any) => _lgNorm(v) === _lgNorm(cellLabel))
                        : _lgNorm(_lgFilterVal) === _lgNorm(cellLabel)
                      return cellOk && Number(row[String(key)] ?? 0) > 0
                    })
                    return (
                      <span key={i}
                        onMouseDown={(e: any) => {
                          e.preventDefault()
                          e.stopPropagation()
                          lgDragging.current = true
                          lgDragRef.current = new Set([String(key)])
                          setLgDragKeys(new Set([String(key)]))
                        }}
                        onMouseEnter={() => {
                          if (lgDragging.current) {
                            lgDragRef.current.add(String(key))
                            setLgDragKeys(new Set(lgDragRef.current))
                          }
                        }}
                        onMouseUp={(e: any) => {
                          e.stopPropagation()
                          lgDragging.current = false
                          setLgDragKeys(new Set())
                          const wasDrag = lgDragRef.current.size > 1
                          const keys = Array.from(lgDragRef.current)
                          lgDragRef.current = new Set()
                          if (wasDrag) {
                            lgFireDrag(keys)
                            return
                          }
                          // Single click — fire filter
                          const cDims2: string[] = (panel as any).cyclicDims || []
                          const cIdx2 = ((panel as any)._activeDimIdx ?? 0) % (cDims2.length || 1)
                          const activeCyclicDim = cDims2[cIdx2] || ''
                          const isCyclicLegend = activeCyclicDim && activeCyclicDim !== (panel as any).seriesCol
                          if (isCyclicLegend) {
                            onChartClick(panel, { activeLabel: key, __seriesToggle: true, __seriesCol: activeCyclicDim })
                          } else {
                            toggleLegend(key, !!panel.series?.length)
                          }
                        }}
                        style={(() => {
                          const _isLgSel = Array.from(legendSelected).some(s => s.trim().toLowerCase() === String(key).trim().toLowerCase())
                          const _isDragHl = lgDragKeys.has(String(key))
                          return {
                            display:'flex', alignItems:'center', gap:4, cursor:'crosshair', userSelect:'none',
                            opacity: (!isOn || !seriesHasData) ? 0.35 : 1,
                            fontSize:11, fontFamily:"'Outfit',sans-serif",
                            fontWeight: _isLgSel || _isDragHl ? 700 : 400,
                            padding:'2px 5px', borderRadius:4,
                            background: _isDragHl ? `${entry.color}44` : _isLgSel ? `${entry.color}22` : 'transparent',
                            border: _isDragHl ? `2px solid ${entry.color}` : _isLgSel ? `1px solid ${entry.color}88` : '1px solid transparent',
                            transform: _isDragHl ? 'scale(1.05)' : 'none',
                            transition:'all .1s'
                          }
                        })()}>
                        <span style={{ width:10, height:10, borderRadius:2, background:entry.color, flexShrink:0, display:'inline-block',
                          boxShadow: Array.from(legendSelected).some(s => s.trim().toLowerCase() === String(key).trim().toLowerCase()) ? `0 0 0 2px ${entry.color}66` : 'none' }} />
                        {entry.value}
                      </span>
                    )
                  })}
                  {legendSelected.size > 0 && (
                    <span onClick={() => onChartClick(panel, { __clear: true })}
                      style={{ fontSize:10, color:'#9ca3af', cursor:'pointer', padding:'2px 6px', alignSelf:'center' }}>
                      ✕ Clear
                    </span>
                  )}
                </div>
              )}}
            />
          )}
          {panel.referenceLine !== undefined && <ReferenceLine y={panel.referenceLine} stroke={panel.referenceLineColor||'#ef4444'} strokeDasharray="4 2" label={{value:panel.referenceLineLabel||String(panel.referenceLine),fill:panel.referenceLineColor||'#ef4444',fontSize:10}} />}
          {panel.type === 'line' && <Line type="monotone" dataKey={vc} stroke={color} strokeWidth={2} dot={false} />}
          {panel.type === 'area' && <Area type="monotone" dataKey={vc} stroke={color} fill={color + '30'} strokeWidth={2} />}
          {(panel.type === 'bar' || panel.type === 'hbar') && (panel.series?.length ? (
            // Multi-series mode
            ((() => {
              const _ss = (panel as any).seriesSort || 'default'
              const _sel = Array.from(legendSelected)
              const _nrm = (v: any) => String(v ?? '').trim().toLowerCase()
              if (_ss === 'asc') return [...panel.series!].sort((a,b) => a.key.localeCompare(b.key))
              if (_ss === 'desc') return [...panel.series!].sort((a,b) => b.key.localeCompare(a.key))
              if (_ss === 'selected-first') return [...panel.series!].sort((a,b) => {
                const aS = _sel.some(s => _nrm(s) === _nrm(a.key)) ? 0 : 1
                const bS = _sel.some(s => _nrm(s) === _nrm(b.key)) ? 0 : 1
                return aS - bS
              })
              return panel.series!
            })()).map((s, si) => {
              const seriesBaseColor = panel.labelColors?.[s.key]||panel.labelColors?.[s.key.toUpperCase()]||s.color||panelColors[si%panelColors.length]
              // Check both clickFilters (bar-click) and filterValues (listbox/external filter)
              // for the active selection — listbox sets filterValues, bar-click sets clickFilters
              const selectedVal2 = panel.clickFilter
                ? (clickFilters[panel.clickFilter] ?? filterValues[panel.clickFilter])
                : clickActionCol
                  ? filterValues[clickActionCol]
                  : undefined
              const hasSelection2 = selectedVal2 !== undefined && selectedVal2 !== null && (Array.isArray(selectedVal2) ? selectedVal2.length > 0 : true)
              // Normalize for comparison: trim whitespace, collapse spaces, lowercase
              // Handles: 'AUGUST' vs 'August', ' July ' vs 'July', etc.
              const _norm = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
              const seriesKey = _norm(s.key)
              const seriesSelected = hasSelection2 && (Array.isArray(selectedVal2)
                ? selectedVal2.some((v: any) => _norm(v) === seriesKey)
                : _norm(selectedVal2) === seriesKey)
              // Legend selection overrides filter-based dimming
              const legendHasSel = legendSelected.size > 0
              const _normKey = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
              const legendIsOn   = legendHasSel
                ? Array.from(legendSelected).some(sel => _normKey(sel) === _normKey(s.key))
                : true
              // For clickFilter (X-axis/label filter): don't dim at series level — dim at cell level instead
              // seriesSelected is meaningless when filter col differs from series col
              const filterIsLabelLevel  = hasSelection2 && panel.clickFilter && panel.clickFilter !== (panel as any).seriesCol
              const seriesOpacity = legendHasSel
                ? (legendIsOn ? 1 : 0.15)
                : filterIsLabelLevel ? 1
                : hasSelection2 ? (seriesSelected ? 1 : 0.15) : 1
              // Only add white stroke for filter-based selection (QlikView bar click), not legend selection
              const seriesStroke = (seriesSelected && hasSelection2) ? '#fff' : 'none'
              const seriesStrokeWidth = (seriesSelected && hasSelection2) ? 2 : 0
              return (
                <Bar key={s.key} dataKey={s.key} name={s.name||s.key}
                  fill={seriesBaseColor}
                  stackId={isStacked ? 'stack' : undefined}
                  radius={si===panel.series!.length-1 ? [barRad,barRad,0,0] : [0,0,0,0]}
                  barSize={barSz} maxBarSize={barMaxSz} cursor={(panel.clickFilter||panel.clickAction)?'pointer':'default'}
                  onClick={(panel.clickFilter||panel.clickAction) ? barCellClick : undefined}
                  label={panel.showBarLabel && seriesOpacity > 0.5 ? { position: isHBar ? 'right' : (panel.labelPosition==='inside' ? 'center' : 'top'), angle: panel.labelPosition==='inside' && panel.labelOrientation==='vertical' ? -90 : 0, fontSize:11, fill: panel.labelColor || (panel.labelPosition==='inside' ? '#fff' : '#374151') } : undefined}>
                  {sortedData.map((row: any, ri: number) => {
                    const cellVal = Number(row[s.key] ?? 0)
                    const cellFill = cellVal === 0 ? 'transparent' : seriesBaseColor
                    // Cell-level dimming: month filter + optional year/series filter
                    const cellLabel = String(row[lc] ?? '')
                    const cellMonthOk = filterIsLabelLevel && hasSelection2 && (Array.isArray(selectedVal2)
                      ? selectedVal2.some((v: any) => _norm(v) === _norm(cellLabel))
                      : _norm(selectedVal2) === _norm(cellLabel))
                    // Check if series (year) filter is also active
                    const _sCol = (panel as any).seriesCol
                    const _sFv = _sCol ? (clickFilters[_sCol] ?? filterValues[_sCol]) : null
                    const _sArr = _sFv ? (Array.isArray(_sFv) ? _sFv : [String(_sFv)]) : null
                    const cellSeriesOk = !_sArr || _sArr.some((v: any) => _norm(v) === _norm(s.key))
                    const cellIsSelected = cellMonthOk && cellSeriesOk
                    const cellDimmed = filterIsLabelLevel && hasSelection2 && !cellMonthOk
                    const cellOpacity = cellVal === 0 ? 0
                      : legendHasSel ? seriesOpacity  // legend dims at series level
                      : cellDimmed ? 0.15              // month filter dims non-selected months
                      : seriesOpacity
                    return <Cell key={ri}
                      fill={cellFill}
                      fillOpacity={cellOpacity}
                      stroke={cellIsSelected ? '#fff' : seriesStroke}
                      strokeWidth={cellIsSelected ? 2 : seriesStrokeWidth} />
                  })}
                </Bar>
              )
            })
          ) : (
            <Bar dataKey={vc} fill={color} radius={[barRad,barRad,0,0]} barSize={barSz} maxBarSize={barMaxSz} cursor={(panel.clickFilter||panel.clickAction)?'pointer':'default'}
              onClick={(panel.clickFilter||panel.clickAction) ? barCellClick : undefined}
              label={panel.showBarLabel ? (props: any) => {
                const _rowLbl = String(data[props.index]?.[lc] ?? '')
                const _nrm = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
                const _lgnOn = legendSelected.size === 0 || Array.from(legendSelected).some(s => _nrm(s) === _nrm(_rowLbl))
                if (!_lgnOn) return <g />
                const _x = props.x + props.width / 2
                const _y = panel.labelPosition === 'inside' ? props.y + props.height / 2 : props.y - 4
                return <text x={_x} y={_y} textAnchor="middle" dominantBaseline={panel.labelPosition === 'inside' ? 'middle' : 'auto'} fontSize={11} fill={panel.labelColor || (panel.labelPosition === 'inside' ? '#fff' : '#374151')}>{fmtNum(props.value, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)}</text>
              } : undefined}>
              {(() => {
                // Build stable label→color map from ALL unique labels in sortedData
                const _allLabels = [...new Set(sortedData.map((r: any) => String(r[lc] ?? '').trim()))].filter(Boolean)
                const _lblColorMap: Record<string,string> = {}
                _allLabels.forEach((lbl, idx) => {
                  _lblColorMap[lbl] = panel.labelColors?.[lbl] || panel.labelColors?.[lbl.toUpperCase()] || (panel.colors?.length ? panelColors[idx % panelColors.length] : color)
                })
                return data.map((row, i) => {
                  const label = String(row[lc] ?? '')
                  const baseColor = _lblColorMap[label] || (panel.colors?.length ? panelColors[i%panelColors.length] : color)
                const selectedVal = panel.clickFilter
                  ? clickFilters[panel.clickFilter]
                  : clickActionCol
                    ? filterValues[clickActionCol]
                    : undefined
                const _normSingle = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
                const isSelected = selectedVal !== undefined && (
                  Array.isArray(selectedVal)
                    ? selectedVal.some(v => _normSingle(v) === _normSingle(label))
                    : _normSingle(selectedVal) === _normSingle(label)
                )
                const hasSelection = selectedVal !== undefined && (Array.isArray(selectedVal) ? selectedVal.length > 0 : true)
                const legendHasSel2 = legendSelected.size > 0
                const _normL = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
                const legendIsOn2   = legendHasSel2
                  ? Array.from(legendSelected).some(sel => _normL(sel) === _normL(label))
                  : true
                const opacity = legendHasSel2
                  ? (legendIsOn2 ? 1 : 0.15)
                  : hasSelection ? (isSelected ? 1 : 0.15) : 1
                const stroke = isSelected ? '#fff' : 'none'
                const strokeWidth = isSelected ? 2 : 0
                return <Cell key={i} fill={baseColor} fillOpacity={opacity} stroke={stroke} strokeWidth={strokeWidth} />
              })})()
              }
              </Bar>
          ))}
        </ChartComp>
      </ResponsiveContainer>
      </div>
      {customLegend}
      </div>
      </>
    )
  }

  const isKpiMulti    = panel.type === 'kpi-multi'
  const isPlain       = panel.type === 'plain'
  const isGroupedTable = panel.type === 'table-custom' && (panel.groupBy?.length || 0) > 0
  const totalRows = data.length
  const groupCount = isGroupedTable && panel.groupBy?.[0]
    ? new Set(data.map(r => String(r[panel.groupBy![0].toLowerCase()] ?? r[panel.groupBy![0].toUpperCase()] ?? ''))).size
    : 0

  return (
    <div style={{ ...((isPlain || (inContainer && panel.type === 'kpi')) ? {} : SS.card), gridColumn: `span ${panel.span}`, outline: isClicked ? '2px solid #0747bd' : 'none', position: 'relative',
      padding: isKpiMulti ? 0 : (isPlain || (inContainer && panel.type === 'kpi')) ? 0 : 14, overflow: isKpiMulti ? 'hidden' : 'visible',
      height: '100%', display: 'flex', flexDirection: 'column' }}>
      {!isKpiMulti && !isPlain && !(inContainer && panel.type === 'kpi') && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>{panel.title}</div>
            {(panel as any).cyclicDims?.length > 0 && (() => {
              const cDims: string[] = (panel as any).cyclicDims
              const cCaptions: string[] = (panel as any).cyclicDimCaptions || []
              const cColors: string[]   = (panel as any).cyclicDimColors   || []
              const cIdx = ((panel as any)._activeDimIdx ?? 0) % cDims.length
              const activeCaption = cCaptions[cIdx] || cDims[cIdx] || ''
              return (
                <div style={{ display:'flex', alignItems:'center', gap:4 }}>
                  <span style={{ fontSize:10, color:'#6b7280', fontWeight:600 }}>{activeCaption.toUpperCase()}</span>
                  <div style={{ display:'flex', alignItems:'center', gap:2, background:'#f0f5ff', border:'1px solid #c7d7f5', borderRadius:6, padding:'2px 4px' }}>
                    {cDims.map((d: string, i: number) => {
                      const tabCaption = cCaptions[i] || d
                      const tabColor = cColors[i] || '#0747bd'
                      return (
                        <button key={d||i} onClick={() => (panel as any)._onCycleDim?.(i)}
                          style={{ padding:'2px 7px', fontSize:11, fontWeight: i===cIdx ? 700 : 400,
                            background: i===cIdx ? tabColor : 'transparent',
                            color: i===cIdx ? '#fff' : tabColor,
                            border:'none', borderRadius:4, cursor:'pointer' }}>
                          {tabCaption}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })()}
            {totalRows > 0 && (panel.type === 'table' || panel.type === 'table-custom') && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {isGroupedTable && groupCount > 0 && (
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#0747bd', borderRadius: 10, padding: '1px 8px' }}>{groupCount} groups</span>
                )}
                <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: '#6b7280', borderRadius: 10, padding: '1px 8px' }}>{totalRows.toLocaleString('en-IN')} rows</span>
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>

            {isGroupedTable && <>
              <button onClick={() => document.dispatchEvent(new CustomEvent(`cview-grp-${panel.id}`, { detail: 'expand' }))}
                style={{ padding: '2px 8px', fontSize: 11, fontWeight: 600, borderRadius: 4, border: '1px solid #d1d5db', background: '#f9fafb', color: '#374151', cursor: 'pointer' }}>▾ All</button>
              <button onClick={() => document.dispatchEvent(new CustomEvent(`cview-grp-${panel.id}`, { detail: 'collapse' }))}
                style={{ padding: '2px 8px', fontSize: 11, fontWeight: 600, borderRadius: 4, border: '1px solid #d1d5db', background: '#f9fafb', color: '#374151', cursor: 'pointer' }}>▸ All</button>
            </>}
            {loading && <span style={{ fontSize: 11, color: '#9ca3af' }}>↻</span>}
          </div>
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}><ChartContent /></div>
    </div>
  )
})


// ── ContainerPanel — measures height and passes px to PanelCard ──────────────
const ContainerPanel = ({ panel, panelData, clickFilters, filterValues, cardActive, onChartClick, onCardClick, activeDimIdx, onCycleDim }: {
  panel: CPanel; panelData: Record<string,any[]>; clickFilters: Record<string,any>; filterValues: Record<string,any>
  cardActive: boolean; onChartClick: (p: CPanel, e: any) => void; onCardClick: (p: CPanel) => void
  activeDimIdx: number; onCycleDim: (panelId: string, idx: number) => void
}) => {
  const ref = React.useRef<HTMLDivElement>(null)
  const [ph, setPh] = React.useState(200)
  React.useEffect(() => {
    const el = ref.current; if (!el) return
    const ro = new ResizeObserver(() => setPh(el.offsetHeight || 200))
    ro.observe(el); setPh(el.offsetHeight || 200)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={ref} style={{ height:'100%', minHeight:80, display:'flex', flexDirection:'column' }}>
      <PanelCard panel={{ ...panel, _activeDimIdx: activeDimIdx, _onCycleDim: (i: number) => onCycleDim(panel.id, i) } as any} data={panelData[panel.id]||[]} loading={false}
        clickFilters={{...clickFilters,__cardActive:cardActive}} filterValues={filterValues} inContainer
        panelHeight={ph} onChartClick={onChartClick} onCardClick={onCardClick} />
    </div>
  )
}

// ── FilterDropdown ────────────────────────────────────────────────────────────
// ── ListboxFilter — QlikView-style always-visible multi-select panel ──────────
interface ListboxFilterProps {
  filter: CFilter
  value: any
  onChange: (paramName: string, val: any) => void
  fillContainer?: boolean
}
const ListboxFilter = memo(({ filter: f, value, onChange, fillContainer }: ListboxFilterProps) => {
  const [search, setSearch] = React.useState('')
  const [showSearch, setShowSearch] = React.useState(false)
  const searchRef = React.useRef<HTMLInputElement>(null)
  const selected: string[] = Array.isArray(value) ? value : (value ? [value] : [])

  // ── Drag-select refs (only used when f.listboxDragSelect === true) ──
  const dragActive  = React.useRef(false)
  const dragKeys    = React.useRef<Set<string>>(new Set())
  const [dragHl, setDragHl] = React.useState<Set<string>>(new Set())

  const sortedOptions = React.useMemo(() => {
    const opts = [...f.options]
    if (f.listboxOrderBy === 'asc') opts.sort((a,b) => a.label.localeCompare(b.label))
    else if (f.listboxOrderBy === 'desc') opts.sort((a,b) => b.label.localeCompare(a.label))
    else if (f.listboxOrderBy === 'selected-first') {
      const sel = new Set(selected)
      opts.sort((a,b) => { const as=sel.has(a.value)?0:1, bs=sel.has(b.value)?0:1; return as-bs || a.label.localeCompare(b.label) })
    } else if (f.listboxOrderBy === 'custom' && f.listboxOrderValues) {
      const order = f.listboxOrderValues.split(',').map((s: string) => s.trim().toLowerCase())
      opts.sort((a,b) => {
        const ai = order.indexOf(a.label.toLowerCase()); const bi = order.indexOf(b.label.toLowerCase())
        if (ai === -1 && bi === -1) return a.label.localeCompare(b.label)
        if (ai === -1) return 1; if (bi === -1) return -1
        return ai - bi
      })
    }
    return opts
  }, [f.options, f.listboxOrderBy, f.listboxOrderValues, selected])
  const filteredOptions = sortedOptions.filter(o => !search || o.label.toLowerCase().includes(search.toLowerCase()))

  // trimmed, case-insensitive — same as the ticks, so a ticked value always unticks
  const _same = (a: any, b: any) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
  const toggle = (val: string) => {
    const next = selected.some(v => _same(v, val)) ? selected.filter(v => !_same(v, val)) : [...selected, val]
    onChange(f.paramName, next.length ? next : null)
  }

  // Commit drag selection: add dragged keys to (or remove from) current selection
  const commitDrag = () => {
    const keys = Array.from(dragKeys.current)
    dragActive.current = false
    dragKeys.current = new Set()
    setDragHl(new Set())
    if (keys.length === 0) return
    // Toggle: if all dragged keys already selected → deselect them; else add them
    const allAlreadySel = keys.every(k => selected.includes(k))
    const next = allAlreadySel
      ? selected.filter(v => !keys.includes(v))
      : [...new Set([...selected, ...keys])]
    onChange(f.paramName, next.length ? next : null)
  }

  const isDrag = !!(f as any).listboxDragSelect

  const w        = fillContainer ? undefined : (f.listboxWidth  || 180)
  const h        = fillContainer ? '100%'    : (f.listboxHeight || 200)
  const bodyBg   = f.listboxBg         || '#1a1a2e'
  const bodyText = f.listboxTextColor  || '#d1d5db'
  const hdrBg    = f.listboxHeaderBg   || '#2d2d44'
  const hdrText  = f.listboxHeaderColor|| '#e8e8e8'
  const selBg    = f.listboxSelBg      || '#0747bd'
  const selText  = f.listboxSelColor   || '#ffffff'
  const cols     = f.listboxColumns || 1

  const renderItem = (o: { value: string; label: string }) => {
    const isSelected = selected.some(s => s.trim().toLowerCase() === o.value.trim().toLowerCase())
    const isDragHl   = isDrag && dragHl.has(o.value)
    const bg  = isDragHl ? `${selBg}88` : isSelected ? selBg : 'transparent'
    const clr = isSelected || isDragHl ? selText : bodyText
    const cursor = isDrag ? 'crosshair' : 'pointer'
    const itemHandlers = isDrag ? {
      onMouseDown: (e: React.MouseEvent) => {
        e.preventDefault()
        dragActive.current = true
        dragKeys.current = new Set([o.value])
        setDragHl(new Set([o.value]))
      },
      onMouseEnter: () => {
        if (dragActive.current) {
          dragKeys.current.add(o.value)
          setDragHl(new Set(dragKeys.current))
        }
      },
      onMouseUp: () => { if (dragActive.current) commitDrag() },
      onClick: (e: React.MouseEvent) => e.preventDefault(),
    } : {
      onClick: () => toggle(o.value),
      onMouseEnter: (e: React.MouseEvent) => { if (!isSelected) (e.currentTarget as HTMLDivElement).style.background = hdrBg },
      onMouseLeave: (e: React.MouseEvent) => { (e.currentTarget as HTMLDivElement).style.background = isSelected ? selBg : 'transparent' },
    }
    return (
      <div key={o.value} {...itemHandlers}
        style={{ padding: cols > 1 ? '4px 8px' : '5px 8px', fontSize:12, cursor, fontFamily:"'Outfit', sans-serif",
          background: bg, color: clr,
          borderBottom: cols > 1 ? '1px solid #f0f0f0' : '1px solid #222',
          fontWeight: isSelected || isDragHl ? 600 : 400,
          whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis',
          ...(cols > 1 ? { textAlign:'left' as const, borderRight:'1px solid rgba(255,255,255,0.08)' } : {}),
        }}>
        {o.label}
      </div>
    )
  }

  return (
    <div
      style={{ width: fillContainer ? '100%' : (f.listboxFlex ? undefined : w), minWidth: fillContainer ? undefined : (f.listboxFlex ? w : undefined), height: fillContainer ? '100%' : undefined, flex: fillContainer ? undefined : (f.listboxFlex ? f.listboxFlex : undefined), flexShrink: fillContainer ? undefined : (f.listboxFlex ? 1 : 0), display:'flex', flexDirection:'column', background:bodyBg, borderRadius:6, border:'1px solid #333', overflow:'hidden', userSelect:'none' }}
      onMouseLeave={() => { if (isDrag && dragActive.current) commitDrag() }}
      onMouseUp={() => { if (isDrag && dragActive.current) commitDrag() }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'4px 8px', background:hdrBg, borderBottom:'1px solid #444', flexShrink:0 }}>
        {showSearch ? (
          <input ref={searchRef} value={search} onChange={e => setSearch(e.target.value)} placeholder={`Search ${f.label}...`} autoFocus
            style={{ flex:1, background:'rgba(255,255,255,.15)', border:'none', borderRadius:3, padding:'2px 6px', fontSize:11, color:hdrText, outline:'none', fontFamily:"'Outfit', sans-serif", minWidth:0 }} />
        ) : (
          <span style={{ fontSize:11, fontWeight:700, color:hdrText, textTransform:'uppercase', letterSpacing:'0.06em', fontFamily:"'JetBrains Mono', monospace", flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{f.label}</span>
        )}
        <div style={{ display:'flex', gap:4, alignItems:'center', flexShrink:0 }}>
          {isDrag && <span title='Drag Select ON' style={{ fontSize:10, color:selBg, fontWeight:700, letterSpacing:'.02em', userSelect:'none' }}>⇕</span>}
          {selected.length > 0 && (
            <span style={{ fontSize:11, color:hdrText, opacity:0.7, cursor:'pointer' }} onClick={() => onChange(f.paramName, null)}>✕</span>
          )}
          <span onClick={() => { setShowSearch(v => { if (v) setSearch(''); return !v }); setTimeout(() => searchRef.current?.focus(), 50) }}
            style={{ fontSize:13, color: showSearch ? selBg : hdrText, cursor:'pointer', opacity: showSearch ? 1 : 0.7, lineHeight:1, userSelect:'none' }} title="Search">
            {showSearch ? '\u2715' : '\uD83D\uDD0D'}
          </span>
        </div>
      </div>
      {/* Options list */}
      <div style={{ height: fillContainer ? undefined : h, flex: fillContainer ? 1 : undefined, overflowY:'auto', overflowX:'hidden' }}>
        {cols > 1 ? (
          <div style={{ display:'grid', gridTemplateColumns:`repeat(${cols}, 1fr)`, gridAutoFlow: f.listboxDirection === 'row' ? 'row' : 'column', gridTemplateRows: f.listboxDirection === 'row' ? undefined : `repeat(${Math.ceil(filteredOptions.length / cols)}, auto)`, gap:0 }}>
            {filteredOptions.map(o => renderItem(o))}
            {filteredOptions.length === 0 && (
              <div style={{ gridColumn:'1/-1', padding:'12px 8px', fontSize:11, color:bodyText, opacity:0.5, textAlign:'center' }}>No values</div>
            )}
          </div>
        ) : (<>
          {filteredOptions.map(o => renderItem(o))}
          {filteredOptions.length === 0 && (
            <div style={{ padding:'12px 8px', fontSize:11, color:bodyText, opacity:0.5, textAlign:'center' }}>No values</div>
          )}
        </>)}
      </div>
      {/* Footer: selected count */}
      {selected.length > 0 && (
        <div style={{ padding:'3px 8px', background:hdrBg, borderTop:'1px solid #444', fontSize:10, color:selBg, fontWeight:600 }}>
          {selected.length} selected
        </div>
      )}
    </div>
  )
})

// ── Date Picker filter ────────────────────────────────────────────────────────
// The date is a DRAFT while the user works the ↑/↓ keys or the calendar; it is applied
// only on Apply / Enter (Clear removes it, Esc closes unchanged). Applying on every change
// closed the dropdown — and re-ran the query — after the first ↑/↓ step or keystroke, so a
// month or day could not be stepped to.
const DateFilterInput = ({ value, inputStyle, onApply, onClose }: {
  value: string; inputStyle: React.CSSProperties; onApply: (v: string | null) => void; onClose: () => void
}) => {
  const [draft, setDraft] = React.useState(value || '')
  React.useEffect(() => { setDraft(value || '') }, [value])
  const apply = () => { onApply(draft || null); onClose() }
  const btn = (primary: boolean): React.CSSProperties => ({
    padding: '4px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer',
    border: primary ? 'none' : '1px solid #d1d5db', background: primary ? '#0747bd' : '#fff', color: primary ? '#fff' : '#374151',
  })
  return (
    <div style={{ padding: '10px 12px' }}>
      <input type="date" style={inputStyle} value={draft} autoFocus
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); apply() }
          else if (e.key === 'Escape') { e.preventDefault(); onClose() }
        }} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
        <button type="button" style={btn(false)} onClick={() => { setDraft(''); onApply(null); onClose() }}>Clear</button>
        <button type="button" style={btn(true)} onClick={apply}>Apply</button>
      </div>
    </div>
  )
}

interface FilterDropdownProps {
  filter: CFilter; value: any
  onChange: (paramName: string, val: any) => void
}
const FilterDropdown = memo(({ filter: f, value, onChange }: FilterDropdownProps) => {
  const [open, setOpen]     = useState(false)
  const [search, setSearch] = useState('')
  const [popPos, setPopPos] = useState({ top: 0, left: 0, width: 0 })
  const ref     = React.useRef<HTMLDivElement>(null)
  const btnRef  = React.useRef<HTMLButtonElement>(null)

  // Default value for daterange — use designer-set defaultPreset (fallback: thisYear)
  useEffect(() => {
    if (f.type === 'daterange' && (value === null || value === undefined)) {
      const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
      const n = new Date(); const y = n.getFullYear()
      const fy = n.getMonth() >= 3 ? y : y - 1
      const preset = f.defaultPreset || 'thisYear'
      const ranges: Record<string, [string,string]> = {
        thisMonth:    [fmt(new Date(y, n.getMonth(), 1)),   fmt(new Date(y, n.getMonth()+1, 0))],
        lastMonth:    [fmt(new Date(y, n.getMonth()-1, 1)), fmt(new Date(y, n.getMonth(), 0))],
        thisQuarter:  (() => { const q=Math.floor(n.getMonth()/3); return [fmt(new Date(y,q*3,1)),fmt(new Date(y,q*3+3,0))] })(),
        thisYear:     [fmt(new Date(y, 0, 1)),    fmt(new Date(y, 11, 31))],
        lastYear:     [fmt(new Date(y-1, 0, 1)),  fmt(new Date(y-1, 11, 31))],
        last12Months: (() => { const f2=new Date(n); f2.setFullYear(f2.getFullYear()-1); f2.setDate(f2.getDate()+1); return [fmt(f2),fmt(n)] })(),
        currentFY:    [fmt(new Date(fy, 3, 1)),   fmt(new Date(fy+1, 2, 31))],
        lastFY:       [fmt(new Date(fy-1, 3, 1)), fmt(new Date(fy, 2, 31))],
      }
      onChange(f.paramName, ranges[preset] || ranges['thisYear'])
    }
  }, [f.paramName, f.type, f.defaultPreset]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const openDropdown = () => {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setPopPos({ top: r.bottom + window.scrollY + 4, left: r.left + window.scrollX, width: r.width })
    }
    setOpen(o => !o)
  }

  const selected: string[] = Array.isArray(value) ? value : (value ? [value] : [])
  const filteredOptions = f.options.filter(o => !search || o.label.toLowerCase().includes(search.toLowerCase()))

  // same comparison as the ticks (trimmed, case-insensitive): an exact compare added a
  // second copy of a ticked value ("ABC  " from a chart click vs option "ABC") instead of
  // removing it, so it could never be unticked
  const _same = (a: any, b: any) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
  const toggle = (val: string) => {
    if (f.type === 'select') { onChange(f.paramName, selected.length && _same(selected[0], val) ? null : val); setOpen(false); return }
    const next = selected.some(v => _same(v, val)) ? selected.filter(v => !_same(v, val)) : [...selected, val]
    onChange(f.paramName, next.length ? next : null)
  }
  const clearAll  = () => { onChange(f.paramName, null); setSearch('') }
  // date range: both sides empty = no filter (not ['',''], which showed two blank chips)
  const setRange = (from: string, to: string) => onChange(f.paramName, (from || to) ? [from, to] : null)
  const selectAll = () => { onChange(f.paramName, f.options.map(o => o.value)) }

  const isDateRange  = f.type === 'daterange'
  const dateRangeVal = isDateRange && Array.isArray(value) ? value : null
  const label = isDateRange
    ? (dateRangeVal && (dateRangeVal[0] || dateRangeVal[1]) ? `${dateRangeVal[0] || '…'} → ${dateRangeVal[1] || '…'}` : f.label)
    : selected.length === 0 ? f.label
    : selected.length === 1 ? (f.options.find(o => o.value === selected[0])?.label || selected[0])
    : f.label
  const hasValue   = isDateRange ? !!(dateRangeVal && (dateRangeVal[0] || dateRangeVal[1])) : selected.length > 0
  const countBadge = (!isDateRange && selected.length > 1) ? selected.length : null

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <button ref={btnRef} onClick={openDropdown} style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 6, cursor: 'pointer', width: '100%',
        border: `1px solid ${hasValue ? '#0747bd' : '#d1d5db'}`,
        background: hasValue ? '#eff6ff' : '#fff', color: hasValue ? '#0747bd' : '#374151',
        fontSize: 13, fontWeight: hasValue ? 600 : 500, whiteSpace: 'nowrap', transition: 'all .15s',
      }}>
        {f.type === 'daterange' ? '📅 ' : ''}{label}
        {countBadge && <span style={{ background: '#0747bd', color: '#fff', borderRadius: 10, fontSize: 10, fontWeight: 700, padding: '1px 6px', marginLeft: 2 }}>{countBadge}</span>}
        {hasValue && !countBadge && <span onClick={e => { e.stopPropagation(); clearAll() }} style={{ marginLeft: 2, color: '#9ca3af', fontWeight: 400, fontSize: 12 }}>✕</span>}
        <span style={{ fontSize: 10, color: 'inherit', opacity: .7 }}>▾</span>
      </button>

      {open && typeof document !== 'undefined'
        ? ReactDOM.createPortal(
        <div ref={ref} style={{ position: 'fixed', top: popPos.top, left: popPos.left, zIndex: 99999, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.15)', minWidth: Math.max(220, popPos.width || 0), maxWidth: Math.max(320, popPos.width || 0), overflow: 'hidden' }}>
          <style>{`.cv-dd input[type=checkbox]{appearance:checkbox!important;-webkit-appearance:checkbox!important;width:15px!important;height:15px!important;border-radius:3px!important;background:#fff!important;border:1.5px solid #d1d5db!important;margin:0!important;padding:0!important;cursor:pointer!important;accent-color:#0747bd!important}`}</style>
          <div className="cv-dd">
            {f.type === 'daterange' && (
              <div style={{ padding: '10px 12px' }}>
                {/* Date presets */}
                {(() => {
                  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
                  const presets: { label: string; range: () => [string, string] }[] = [
                    { label: 'This Month',     range: () => { const n = new Date(); return [fmt(new Date(n.getFullYear(), n.getMonth(), 1)), fmt(new Date(n.getFullYear(), n.getMonth() + 1, 0))] } },
                    { label: 'Last Month',     range: () => { const n = new Date(); return [fmt(new Date(n.getFullYear(), n.getMonth() - 1, 1)), fmt(new Date(n.getFullYear(), n.getMonth(), 0))] } },
                    { label: 'This Quarter',   range: () => { const n = new Date(); const q = Math.floor(n.getMonth() / 3); return [fmt(new Date(n.getFullYear(), q * 3, 1)), fmt(new Date(n.getFullYear(), q * 3 + 3, 0))] } },
                    { label: 'This Year',      range: () => { const y = new Date().getFullYear(); return [fmt(new Date(y, 0, 1)), fmt(new Date(y, 11, 31))] } },
                    { label: 'Last Year',      range: () => { const y = new Date().getFullYear() - 1; return [fmt(new Date(y, 0, 1)), fmt(new Date(y, 11, 31))] } },
                    { label: 'Last 12 Months', range: () => { const n = new Date(); const from = new Date(n); from.setFullYear(from.getFullYear() - 1); from.setDate(from.getDate() + 1); return [fmt(from), fmt(n)] } },
                    { label: 'Current FY',     range: () => { const n = new Date(); const fy = n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1; return [fmt(new Date(fy, 3, 1)), fmt(new Date(fy + 1, 2, 31))] } },
                    { label: 'Last FY',        range: () => { const n = new Date(); const fy = (n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1) - 1; return [fmt(new Date(fy, 3, 1)), fmt(new Date(fy + 1, 2, 31))] } },
                  ]
                  const curFrom = Array.isArray(value) ? (value[0] || '') : ''
                  const curTo   = Array.isArray(value) ? (value[1] || '') : ''
                  return (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
                      {presets.map(p => {
                        const [pf, pt] = p.range()
                        const active = curFrom === pf && curTo === pt
                        return (
                          <button key={p.label} onClick={() => { onChange(f.paramName, [pf, pt]); setOpen(false) }}
                            style={{ fontSize: 11, padding: '3px 9px', borderRadius: 12, border: `1px solid ${active ? '#0747bd' : '#d1d5db'}`,
                              background: active ? '#0747bd' : '#f9fafb', color: active ? '#fff' : '#374151',
                              cursor: 'pointer', fontWeight: active ? 700 : 500, whiteSpace: 'nowrap' }}>
                            {p.label}
                          </button>
                        )
                      })}
                    </div>
                  )
                })()}
                <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4 }}>FROM</div>
                <input type="date" style={{ ...SS.input, marginBottom: 8 }}
                  value={Array.isArray(value) ? (value[0] || '') : ''}
                  onChange={e => setRange(e.target.value, Array.isArray(value) ? (value[1] || '') : '')}
                  onBlur={e => setRange(e.target.value, Array.isArray(value) ? (value[1] || '') : '')} />
                <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4 }}>TO</div>
                <input type="date" style={SS.input}
                  value={Array.isArray(value) ? (value[1] || '') : ''}
                  onChange={e => setRange(Array.isArray(value) ? (value[0] || '') : '', e.target.value)}
                  onBlur={e => setRange(Array.isArray(value) ? (value[0] || '') : '', e.target.value)} />
              </div>
            )}
            {f.type === 'date' && (
              <DateFilterInput value={selected[0] || ''} inputStyle={SS.input}
                onApply={v => onChange(f.paramName, v)} onClose={() => setOpen(false)} />
            )}
            {(f.type === 'text' || f.type === 'number') && (
              <div style={{ padding: '10px 12px' }}>
                <input style={SS.input} type={f.type} value={selected[0] || ''} placeholder={f.type === 'number' ? '0' : 'Search…'}
                  onChange={e => onChange(f.paramName, e.target.value || null)}
                  onKeyDown={e => e.key === 'Enter' && setOpen(false)} />
              </div>
            )}
            {(f.type === 'select' || f.type === 'multiselect') && (
              <>
                <div style={{ padding: '8px 10px', borderBottom: '1px solid #f3f4f6' }}>
                  <input style={{ ...SS.input, fontSize: 12 }} placeholder={`Search ${f.label}…`} value={search} onChange={e => setSearch(e.target.value)} autoFocus />
                </div>
                {f.type === 'multiselect' && (
                  <div style={{ display: 'flex', borderBottom: '1px solid #f3f4f6' }}>
                    <button onClick={selectAll} style={{ flex: 1, padding: '5px 8px', fontSize: 11, color: '#0747bd', background: 'none', border: 'none', cursor: 'pointer', borderRight: '1px solid #f3f4f6' }}>All</button>
                    <button onClick={clearAll}  style={{ flex: 1, padding: '5px 8px', fontSize: 11, color: '#6b7280', background: 'none', border: 'none', cursor: 'pointer' }}>Clear</button>
                  </div>
                )}
                <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                  {f.defaultAll && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', cursor: 'pointer', borderBottom: '1px solid #f9fafb' }} onClick={clearAll}>
                      <input type="checkbox" readOnly checked={selected.length === 0} onChange={() => {}} style={{ width:15, height:15, cursor:'pointer', flexShrink:0 }} />
                      <span style={{ fontSize: 13, color: '#6b7280' }}>All</span>
                    </div>
                  )}
                  {filteredOptions.map(o => (
                    <div key={o.value} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', cursor: 'pointer', background: selected.some(s => s.trim().toLowerCase() === o.value.trim().toLowerCase()) ? '#eff6ff' : 'transparent', borderBottom: '1px solid #f9fafb' }}
                      onMouseEnter={e => { if (!selected.some(s => s.trim().toLowerCase() === o.value.trim().toLowerCase())) (e.currentTarget as HTMLDivElement).style.background = '#f9fafb' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = selected.some(s => s.trim().toLowerCase() === o.value.trim().toLowerCase()) ? '#eff6ff' : 'transparent' }}
                      onClick={() => toggle(o.value)}>
                      <input type="checkbox" readOnly checked={selected.some(s => s.trim().toLowerCase() === o.value.trim().toLowerCase())} onChange={() => {}} style={{ width:15, height:15, cursor:'pointer', flexShrink:0 }} />
                      <span style={{ fontSize: 13, color: '#111827' }}>{o.label}</span>
                    </div>
                  ))}
                  {filteredOptions.length === 0 && <div style={{ padding: '12px', fontSize: 12, color: '#9ca3af', textAlign: 'center' }}>No results</div>}
                </div>
              </>
            )}
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  )
})

// ══════════════════════════════════════════════════════════════════════════════
// Main page
// ══════════════════════════════════════════════════════════════════════════════
interface CViewViewerProps {
  /** Comma-separated viewids from menu pagedata. When set, only those views are shown (in order). Empty/absent = show all. */
  viewIds?: string
}


// ══════════════════════════════════════════════════════════════════════════════
// CViewTab — one tab's independent data state (filters, panels, cache)
// ══════════════════════════════════════════════════════════════════════════════
interface CViewTabProps {
  view: CView
  app: string
  isActive: boolean
}

function CViewTab({ view, app, isActive }: CViewTabProps) {
  const [filterValues, setFilterValues] = useState<Record<string, any>>({})
  const [panelData, setPanelData]       = useState<Record<string, any[]>>({})
  const [activeDimMap, setActiveDimMap] = useState<Record<string,number>>({})
  const [collapsedCts, setCollapsedCts] = useState<Record<string,boolean>>({})
  const [activeTabMap, setActiveTabMap] = useState<Record<string,string>>({})
  const ctOriginalH = React.useRef<Record<string,number>>({})
  const [collapsedHMap, setCollapsedHMap] = useState<Record<string,number>>({})
  const [panelSeries, setPanelSeries]   = useState<Record<string, any[]>>({})
  const [cachedRows, setCachedRows]     = useState<any[]>([])
  const [clickFilters, setClickFilters] = useState<Record<string, any>>({})
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null)
  const [layoutEdit, setLayoutEdit] = useState(false)
  const liveLayoutRef = useRef<LayoutItem[]>([])
  const [containerWidth, setContainerWidth] = useState(1200)
  // Phone / narrow window: the designer's 12-column positions don't fit, so filters and
  // panels are stacked full-width in one column (top-to-bottom, left-to-right order).
  const isNarrow = (containerWidth > 0 && containerWidth < 640) || (typeof window !== 'undefined' && window.innerWidth < 640)
  const gridWrapRef = useRef<HTMLDivElement>(null)
  // Export (PDF / HTML / Image) — same as Dashboard export
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting]   = useState<ExportKind | null>(null)
  const LAYOUT_KEY = `cview_layout_${view.viewid}`
  const defaultLayout = (sheetPanels?: any[], sheetFiltersArg?: any[], sheetContainersArg?: any[]): LayoutItem[] => {
    const filterList = sheetFiltersArg || view.viewconfig.filters || []
    const filters = filterList.map((f: any, i: number) => ({
      i: f.id, x: (f as any).x ?? (i * 2) % (view.viewconfig.cols || 12), y: (f as any).y ?? 0, w: (f as any).w ?? 2, h: (f as any).h ?? (f.type === 'listbox' ? 4 : 1), minW: 1, minH: 1,
    }))
    const panelList = sheetPanels || view.viewconfig.panels || []
    const panels = panelList.map((p: any, i: number) => ({
      i: p.id, x: (p as any).x ?? (i * 4) % (view.viewconfig.cols || 12), y: (p as any).y ?? 2 + Math.floor((i * 4) / (view.viewconfig.cols || 12)) * 5,
      w: (p as any).w ?? (p as any).span ?? 4, h: (p as any).h ?? (p.type === 'kpi-multi' ? 3 : p.type === 'kpi' ? 2 : 8),
      minW: 1, minH: p.type === 'kpi-multi' ? 2 : p.type === 'kpi' ? 1 : 2,
    }))
    const ctList = sheetContainersArg || view.viewconfig.containers || []
    const containers_layout = ctList.map((ct: any, i: number) => ({
      i: 'ct_' + ct.id,
      x: ct.x ?? (i * 6) % (view.viewconfig.cols || 12),
      y: ct.y ?? 6 + Math.floor(i * 6 / (view.viewconfig.cols || 12)) * 10,
      w: ct.w ?? 6,
      h: (() => { const _kpiOnly = ct.rows.every((r: any) => r.panels.every((p: any) => p.type === 'kpi-multi' || p.type === 'kpi' || p.type === 'text' || p.type === 'plain')) && !(ct.tabs && ct.tabs.length > 0); return _kpiOnly ? Math.min(ct.h ?? 3, 3) : (ct.h ?? 8) })(),
      minW: 2, minH: 2,
    }))
    return [...filters, ...panels, ...containers_layout]
  }
  const rglLayoutRef = useRef<LayoutItem[]>([])
  let mergedLayout: LayoutItem[] = defaultLayout()
  useEffect(() => {
    const el = gridWrapRef.current; if (!el) return
    const ro = new ResizeObserver(entries => setContainerWidth(entries[0].contentRect.width))
    ro.observe(el); setContainerWidth(el.offsetWidth)
    return () => ro.disconnect()
  }, [])
  const [reloading, setReloading]       = useState(false)
  const [dataLoading, setDataLoading]   = useState(false)
  const [lastReload, setLastReload]     = useState<string | null>(null)
  const [loadError, setLoadError]       = useState<string | null>(null)   // query failed: shown, never cached
  const [truncated, setTruncated]       = useState(false)                 // row cap hit — totals incomplete
  const initializingRef = useRef(false)
  const rowsRef         = useRef<any[]>([])
  const fetchSeqRef     = useRef(0)     // only the newest script run may write rows
  const optSeqRef       = useRef(0)     // only the newest filter-options run may write options
  const seriesKeysRef   = useRef<Record<string, string[]>>({})   // every series key per panel (unfiltered)
  const _svc            = useAppService()
  const appVarsRef      = useRef<any>(null); appVarsRef.current = (_svc as any)?.variables ?? null
  const { user: _cvUser } = useAuthStore()

  // Build initial filterValues — apply defaultPreset for daterange filters
  const buildInitialFv = (filters: CFilter[]) => {
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
    const fv: Record<string, any> = {}
    filters.forEach(f => {
      if (f.type === 'daterange') {
        const n = new Date(); const y = n.getFullYear(); const fy = n.getMonth() >= 3 ? y : y - 1
        const preset = f.defaultPreset || 'thisYear'
        const ranges: Record<string, [string,string]> = {
          thisMonth:    [fmt(new Date(y, n.getMonth(), 1)),   fmt(new Date(y, n.getMonth()+1, 0))],
          lastMonth:    [fmt(new Date(y, n.getMonth()-1, 1)), fmt(new Date(y, n.getMonth(), 0))],
          thisQuarter:  (() => { const q=Math.floor(n.getMonth()/3); return [fmt(new Date(y,q*3,1)),fmt(new Date(y,q*3+3,0))] })(),
          thisYear:     [fmt(new Date(y, 0, 1)),    fmt(new Date(y, 11, 31))],
          lastYear:     [fmt(new Date(y-1, 0, 1)),  fmt(new Date(y-1, 11, 31))],
          last12Months: (() => { const f2=new Date(n); f2.setFullYear(f2.getFullYear()-1); f2.setDate(f2.getDate()+1); return [fmt(f2),fmt(n)] })(),
          currentFY:    [fmt(new Date(fy, 3, 1)),   fmt(new Date(fy+1, 2, 31))],
          lastFY:       [fmt(new Date(fy-1, 3, 1)), fmt(new Date(fy, 2, 31))],
        }
        fv[f.paramName] = ranges[preset] || ranges['thisYear']
      } else {
        fv[f.paramName] = f.defaultAll ? null : (f.value ?? null)
      }
    })
    return fv
  }

  // per USER: the script sees {{username}} / login variables, so one user's rows must not be
  // shown to the next user of the same browser
  const _cvUserName = String(_cvUser?.username || _cvUser?.email || 'anon')
  const CACHE_KEY = `cview_cache_${app}_${_cvUserName}_${view.viewid}`
  const CACHE_MAX_AGE_MS = 30 * 60 * 1000

  const saveCache = (rows: any[]) => {
    try {
      const ts = new Date().toISOString()
      const payload = JSON.stringify({ ts, rows })
      // Skip cache if > 2MB to avoid QuotaExceededError
      if (payload.length > 2 * 1024 * 1024) { setLastReload(ts); return }
      localStorage.setItem(CACHE_KEY, payload)
      setLastReload(ts)
    } catch { /* quota exceeded — skip cache silently */ }
  }

  const loadCache = (): { ts: string; rows: any[] } | null => {
    try {
      const raw = localStorage.getItem(CACHE_KEY); if (!raw) return null
      const c = JSON.parse(raw)
      // an empty result (old failed load) or an old one is a miss — it used to stick for good
      if (!Array.isArray(c?.rows) || !c.rows.length) return null
      if (!c.ts || Date.now() - new Date(c.ts).getTime() > CACHE_MAX_AGE_MS) return null
      return c
    }
    catch { return null }
  }

  const fmtReload = (ts: string | null) => {
    if (!ts) return ''
    const d = new Date(ts)
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' +
      d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  }

  const getRowVal = (row: any, col: string): string => {
    const raw = row[col] ?? row[col.toUpperCase()] ?? ''
    if (raw instanceof Date) return raw.toISOString().slice(0, 10)
    const s = String(raw ?? '')
    return s.length >= 10 && s.includes('T') ? s.slice(0, 10) : s
  }

  const loadFilterOptions = useCallback(async (v: CView, rows: any[], activeFv?: Record<string, any>) => {
    if (!v?.viewconfig?.filters?.length) return
    const seq = ++optSeqRef.current
    const updated = await Promise.all(v.viewconfig.filters.map(async f => {
      if (!f.paramName) return f
      if (f.sql?.trim()) {
        try {
          const { data } = await runCViewSQL(app, f.sql, cWithAppVars(f.sql, {}, appVarsRef.current), 500)
          // a SQL error came back as an empty option list with no message
          if (data?.status === false) { console.warn(`[cview] options for "${f.label || f.paramName}":`, data.message); return f }
          if (data?.truncated) console.warn(`[cview] options for "${f.label || f.paramName}" capped at 500`)
          const sqlRows: any[] = data?.data?.rows || data?.rows || []
          const options = sqlRows.map((r: any) => {
            const rLow = Object.fromEntries(Object.entries(r).map(([k,v]) => [k.toLowerCase(), v]))
            const keys = Object.keys(r)
            // Support both 'value,label' and 'label,value' column orders, or named columns
            const hasValue = 'value' in rLow; const hasLabel = 'label' in rLow
            const val = String(hasValue ? rLow['value'] : r[keys[0]] ?? '')
            const lbl = String(hasLabel ? rLow['label'] : (r[keys[1]] ?? r[keys[0]] ?? ''))
            return { value: val, label: lbl }
          }).filter((o: any) => o.value)
          return { ...f, options }
        } catch { return f }
      }
      const isColSrc = v.viewconfig.filters.some(x => x.linkedColFilter === f.paramName)
      const filteredRows = rows.filter(row => {
        for (const of2 of v.viewconfig.filters) {
          if (of2.id === f.id) continue
          if (v.viewconfig.filters.some(x => x.linkedColFilter === of2.paramName)) continue
          if (of2.linkedColFilter || of2.type === 'daterange') continue
          if (isColSrc) continue
          const val = activeFv?.[of2.paramName]; if (!val || (Array.isArray(val) && !val.length)) continue
          const pn = (of2.paramName || '').replace(/^:/, '')
          const rv = String(row[pn] ?? row[pn.toUpperCase()] ?? row[of2.paramName] ?? '').trim()
          const vals = Array.isArray(val) ? val.map((sv:string) => String(sv).trim()) : [String(val).trim()]
          if (!vals.includes(rv)) return false
        }
        return true
      })
      const selfVal = activeFv?.[f.paramName]
      const filteredWeak = new WeakSet(filteredRows)
      const sourceRows = selfVal ? rows.filter(row => {
        const rv = String(row[f.paramName] ?? row[f.paramName?.toUpperCase()] ?? '').trim()
        if (Array.isArray(selfVal)) return selfVal.map((sv: string) => sv.trim()).includes(rv) || filteredWeak.has(row)
        return rv === String(selfVal).trim() || filteredWeak.has(row)
      }) : filteredRows
      const seen = new Set<string>(); const options: { value: string; label: string }[] = []
      for (const row of sourceRows) {
        const pn2 = f.paramName?.replace(/^:/, '')
        const v2 = String(row[pn2] ?? row[pn2?.toUpperCase()] ?? row[f.paramName] ?? '').trim()
        if (v2 && !seen.has(v2)) { seen.add(v2); options.push({ value: v2, label: v2 }) }
      }
      return { ...f, options: options.sort((a, b) => a.label.localeCompare(b.label)) }
    }))
    // Update filter options in-place (functional update to avoid stale closure)
    // We can't call setView here since view is a prop; instead we patch via a local
    // viewFilters ref — but since view is passed by parent, we store updated options
    // in a local override state.
    if (seq !== optSeqRef.current) return   // a newer call started — its options win
    setFilterOptions(updated.map(f => ({ id: f.id, options: (f as any).options || [] })))
  }, [app, view])

  // Local filter options override (options computed from cached rows)
  const [filterOptions, setFilterOptions] = useState<{ id: string; options: { value: string; label: string }[] }[]>([])

  // Merge view filters with locally-computed options
  const resolvedView = React.useMemo((): CView => {
    if (!filterOptions.length) return view
    const optMap = new Map(filterOptions.map(fo => [fo.id, fo.options]))
    return {
      ...view,
      viewconfig: {
        ...view.viewconfig,
        filters: view.viewconfig.filters.map(f => optMap.has(f.id) ? { ...f, options: optMap.get(f.id)! } : f),
      },
    }
  }, [view, filterOptions])

  // Initialize collapsed state from ct.defaultCollapsed on view change
  useEffect(() => {
    const init: Record<string,boolean> = {}
    const initH: Record<string,number> = {}
    const allCts: any[] = [
      ...(resolvedView?.viewconfig?.containers||[]),
      ...(resolvedView?.viewconfig?.sheets||[]).flatMap((s:any) => s.containers||[])
    ]
    allCts.forEach((c:any) => {
      if (c.defaultCollapsed) {
        init[c.id] = true
        initH[c.id] = 1  // h:1 so GridLayout collapses the item
      }
    })
    setCollapsedCts(init)
    setCollapsedHMap(initH)
  }, [resolvedView?.viewid])

  const runPanels = useCallback((v: CView, fv: Record<string, any>, cf: Record<string, any>, rows: any[], dimMap?: Record<string,number>) => {
    const allPanels: CPanel[] = [
      ...(v.viewconfig.panels || []),
      // tabs of a top-level container too — their panels never got data
      ...((v.viewconfig.containers || []).flatMap((c: any) => [
        ...(c.rows || []).flatMap((r: any) => r.panels),
        ...(c.tabs || []).flatMap((t: any) => (t.rows || []).flatMap((r: any) => r.panels)),
      ])),
      ...((v.viewconfig.sheets || []).flatMap((s: any) => (s.containers||[]).flatMap((ct: any) => [
        ...ct.rows.flatMap((r: any) => r.panels),
        ...(ct.tabs||[]).flatMap((t: any) => t.rows.flatMap((r: any) => r.panels)),
      ]))),
    ]
    if (!allPanels.length) return

    // Apply clickFilters (QlikView-style bar selection) to filtered rows
    const cfEntries = Object.entries(cf).filter(([k, v]) => k !== '__cardActive' && v !== null && v !== undefined)
    const cfKeys = new Set(cfEntries.map(([k]) => k.toLowerCase()))

    const filtered = rows.filter(row => {
      // Apply bar click filters — support multi-select (array of values)
      for (const [key, filterVal] of cfEntries) {
        // Find matching row key case-insensitively
        const rowKey = Object.keys(row).find(k => k.toLowerCase() === key.toLowerCase()) || key
        const rowVal = String(row[rowKey] ?? '').trim().toLowerCase()
        if (Array.isArray(filterVal)) {
          // Multi-select: row must match one of the selected values
          if (!filterVal.some(v => String(v).trim().toLowerCase() === rowVal)) return false
        } else {
          if (String(filterVal).trim().toLowerCase() !== rowVal) return false
        }
      }
      for (const fil of v.viewconfig.filters) {
        const val = fv[fil.paramName]; if (!val || (Array.isArray(val) && !val.length)) continue
        if (cfKeys.has(fil.paramName.toLowerCase())) { continue }
        if (v.viewconfig.filters.some(other => other.linkedColFilter === fil.paramName)) continue
        if (fil.linkedColFilter) {
          const colName = String(fv[fil.linkedColFilter] || '').toLowerCase().replace(/\s+/g, ''); if (!colName) continue
          if (fil.type === 'daterange' && Array.isArray(val)) {
            const [from, to] = val; if (!from && !to) continue
            const rv = getRowVal(row, colName); if (from && rv < from) return false; if (to && rv > to) return false
          }
          continue
        }
        const rowVal = getRowVal(row, fil.paramName).trim()
        if (fil.type === 'daterange' && Array.isArray(val)) {
          const [from, to] = val; if (from && rowVal < from) return false; if (to && rowVal > to) return false
        } else if (Array.isArray(val)) {
          // exact, trimmed, case-insensitive. The old prefix match let "10" match "100" /
          // "1010", "Chennai" match "Chennai North", and an EMPTY row value match every
          // selection (''.startsWith) — so blank rows were never filtered out.
          const _rv = rowVal.toLowerCase()
          if (!val.some((sv: string) => String(sv).trim().toLowerCase() === _rv)) return false
        } else if (fil.type === 'text') {
          if (!rowVal.toLowerCase().includes(String(val).toLowerCase().trim())) return false
        } else if (fil.type === 'date') {
          // a date value '2026-07-13' also matches a row value with a time part
          const _sv = String(val).trim(); if (!rowVal || !(rowVal === _sv || rowVal.startsWith(_sv))) return false
        } else {
          if (String(val).trim().toLowerCase() !== rowVal.toLowerCase()) return false
        }
      }
      return true
    })


    // filteredExcludingFv: filters rows applying all active filters EXCEPT the excludeKey.
    // Used for clickAction panels (QlikView source chart) so they always show all series/bars.
    // Must start from raw 'rows' (not 'filtered') to bypass the excluded key's filter.
    const filteredExcludingFv = (excludeKey: string) => rows.filter(row => {
      const excLow = excludeKey.toLowerCase()
      // Apply clickFilters (bar selections) — skip excluded key
      for (const [key, filterVal] of cfEntries) {
        if (key.toLowerCase() === excLow) continue
        const rowKey = Object.keys(row).find(k => k.toLowerCase() === key.toLowerCase()) || key
        const rowVal = String(row[rowKey] ?? '').trim().toLowerCase()
        if (Array.isArray(filterVal)) { if (!filterVal.some(v => String(v).trim().toLowerCase() === rowVal)) return false }
        else { if (String(filterVal).trim().toLowerCase() !== rowVal) return false }
      }
      // Apply filterValues (listbox/dropdown filters) — skip excluded key
      for (const fil of v.viewconfig.filters) {
        if ((fil.paramName || '').toLowerCase() === excLow) continue
        const val = fv[fil.paramName]; if (!val || (Array.isArray(val) && !val.length)) continue
        if (cfKeys.has(fil.paramName.toLowerCase())) continue
        if (v.viewconfig.filters.some(other => other.linkedColFilter === fil.paramName)) continue
        // same rules as the main filter above — this path used a two-way prefix match
        // (blank rows matched everything, "10" matched "100") and dropped the dynamic-column
        // date range, so a clicked source chart counted rows the other panels excluded
        if (fil.linkedColFilter) {
          const colName = String(fv[fil.linkedColFilter] || '').toLowerCase().replace(/\s+/g, ''); if (!colName) continue
          if (fil.type === 'daterange' && Array.isArray(val)) {
            const [from, to] = val; if (!from && !to) continue
            const rv = getRowVal(row, colName); if (from && rv < from) return false; if (to && rv > to) return false
          }
          continue
        }
        const rowVal = getRowVal(row, fil.paramName).trim()
        if (fil.type === 'daterange' && Array.isArray(val)) {
          const [from, to] = val; if (from && rowVal < from) return false; if (to && rowVal > to) return false
        } else if (Array.isArray(val)) {
          const _rv = rowVal.toLowerCase()
          if (!val.some((sv: string) => String(sv).trim().toLowerCase() === _rv)) return false
        } else if (fil.type === 'text') {
          if (!rowVal.toLowerCase().includes(String(val).toLowerCase().trim())) return false
        } else if (fil.type === 'date') {
          const _sv = String(val).trim(); if (!rowVal || !(rowVal === _sv || rowVal.startsWith(_sv))) return false
        } else {
          if (String(val).trim().toLowerCase() !== rowVal.toLowerCase()) return false
        }
      }
      return true
    })
    const nd: Record<string, any[]> = {}
    const seriesMap: Record<string, any[]> = {}
    for (const panel of allPanels) {
      const lc = panel.labelCol?.toLowerCase(); const vc = panel.valueCol?.toLowerCase()
      if (!lc || !vc) { nd[panel.id] = filtered; continue }
      // clickFilter panel: exclude own filter from data so all bars show (QlikView source chart)
      // Check both clickFilters (bar-click) and filterValues (cascade) for the filter
      const cfFilterActive = panel.clickFilter && (
        cfKeys.has(panel.clickFilter.toLowerCase()) ||
        (fv[panel.clickFilterTarget || panel.clickFilter] !== null && fv[panel.clickFilterTarget || panel.clickFilter] !== undefined)
      )
      const panelCfKey = cfFilterActive ? panel.clickFilter : null
      // For clickAction setFilter('col', bar) panels: exclude the filter col from own data
      // ONLY when the panel's series keys match values from that filter column
      // (e.g. month chart with series=months → skip month filter to show all bars)
      // Year comparison chart with series=years → DO filter by month (show August for each year)
      const _caMatch = panel.clickAction?.match(/setFilter\s*\(\s*['"]([\w]+)['"]/i)
      const panelCaKey = _caMatch ? _caMatch[1] : null
      // Check if series keys look like filter values (not dimension keys like years)
      const caFilterVal = panelCaKey ? fv[panelCaKey] : null
      const caFilterArr: string[] = caFilterVal ? (Array.isArray(caFilterVal) ? caFilterVal.map(String) : [String(caFilterVal)]) : []
      const _nrmPR = (v: any) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
      // Source chart: show all series (exclude own filter so all bars remain visible)
      // Applies to both clickAction and clickFilter panels when series keys match filter values
      // cf (this run's selections), not the clickFilters captured when runPanels was created
      const cfFilterVal = panel.clickFilter ? (cf[panel.clickFilter] ?? fv[panel.clickFilterTarget || panel.clickFilter]) : null
      const cfFilterArr: string[] = cfFilterVal ? (Array.isArray(cfFilterVal) ? cfFilterVal.map(String) : [String(cfFilterVal)]) : []
      const effectiveFilterArr = caFilterArr.length > 0 ? caFilterArr : cfFilterArr
      const effectiveFilterKey = caFilterArr.length > 0 ? panelCaKey : panel.clickFilter || null
      // match against ALL series keys of the panel — panel.series used to be overwritten with
      // only the series left after the last filter, so the result depended on run history
      const _allSeriesKeys: string[] = [...(panel.series || []).map((s: any) => String(s.key)), ...(seriesKeysRef.current[panel.id] || [])]
      const seriesMatchesFilter = effectiveFilterKey && effectiveFilterArr.length > 0 && _allSeriesKeys.length > 0
        && _allSeriesKeys.some((k: string) => effectiveFilterArr.some((f2: string) => _nrmPR(k) === _nrmPR(f2)))
      const panelRows = panelCfKey
        ? filteredExcludingFv(panelCfKey)
        : seriesMatchesFilter
          ? filteredExcludingFv(effectiveFilterKey!)
          : filtered
      if (panel.type === 'kpi') {
        const kpiRows = filterRows(panelRows, panel.filterExpr)
        const total = kpiRows.reduce((s, r) => { const v2 = cNum(r[vc]); return s + (isNaN(v2) ? 0 : v2) }, 0)
        nd[panel.id] = [{ [vc]: total }]
      } else if (panel.type === 'kpi-multi' || panel.type === 'table' || panel.type === 'table-custom' || panel.type === 'plain' || panel.type === 'text') {
        nd[panel.id] = panelRows
      } else {
        const agg = (panel as any).aggType || 'sum'
        // expr aggType: evaluate formula per label group using first row's values
        if (agg === 'expr' && panel.expr) {
          const exprGroups: Record<string, any[]> = {}
          for (const row of panelRows) {
            const label = String(row[lc] ?? ''); if (!label) continue
            if (!exprGroups[label]) exprGroups[label] = []
            exprGroups[label].push(row)
          }
          const exprResult = Object.entries(exprGroups).map(([label, rows]: [string, any[]]) => {
            const scope: Record<string, number> = {}
            for (const key of Object.keys(rows[0] ?? {})) {
              const nums = rows.map(r => cNum(r[key])).filter(v => !isNaN(v))
              scope[key.toLowerCase()] = nums.reduce((a,b) => a+b, 0)
            }
            let val = 0
            const _safe = cSafeScope(scope)
            try { val = Function(...Object.keys(_safe), `return (${panel.expr})`)(...Object.values(_safe)) } catch { val = 0 }
            return { [lc]: label, [vc]: isNaN(val) ? 0 : val }
          })
          nd[panel.id] = exprResult
          continue
        }
        const grouped: Record<string, number[]> = {}
        for (const row of panelRows) {
          const label = String(row[lc] ?? '')
          if (!label) continue
          if (!grouped[label]) grouped[label] = []
          const val = agg === 'count' ? 1 : cNum(row[vc])
          if (!isNaN(val)) grouped[label].push(val)
          else if (agg === 'count') grouped[label].push(1)
        }
        const compute = (vals: number[]) => {
          if (!vals.length) return 0
          if (agg === 'count') return vals.length
          if (agg === 'avg')   return vals.reduce((a,b)=>a+b,0)/vals.length
          if (agg === 'min')   return Math.min(...vals)
          if (agg === 'max')   return Math.max(...vals)
          return vals.reduce((a,b)=>a+b,0)
        }
        const cyclicDims = (panel as any).cyclicDims as string[] | undefined
          const activeDimIdx2 = cyclicDims?.length ? ((dimMap || {})[panel.id] || 0) % cyclicDims.length : -1
          const effectiveSeriesCol = (cyclicDims?.length && activeDimIdx2 >= 0) ? cyclicDims[activeDimIdx2] : undefined
          const activeSeriesCol = effectiveSeriesCol || panel.seriesCol
          if (activeSeriesCol) {
          const hasCyclicWithSeries = !!(effectiveSeriesCol && panel.seriesCol)
          const sc = activeSeriesCol.toLowerCase()
          const subSc = hasCyclicWithSeries ? panel.seriesCol!.toLowerCase() : null
          const SEP = '|~|'
          // seriesVals: what actually appears in data (used for pivot)
          // allSeriesVals: from ALL rows (unfiltered) — used for stable color index assignment
          const seriesVals = panel.seriesValues?.length && !effectiveSeriesCol
            ? panel.seriesValues
            : [...new Set(panelRows.map((r: any) => String(r[sc] ?? r[sc.toUpperCase()] ?? '').trim()))].filter(Boolean)
          const allSeriesVals = panel.seriesValues?.length && !effectiveSeriesCol
            ? panel.seriesValues
            : [...new Set(rows.map((r: any) => String(r[sc] ?? r[sc.toUpperCase()] ?? '').trim()))].filter(Boolean)
          const pivoted: Record<string, any> = {}
          for (const row of panelRows) {
            const baseKey = String(row[lc] ?? row[lc?.toUpperCase()] ?? '').trim()
            const subKey = subSc ? String(row[subSc] ?? row[subSc.toUpperCase()] ?? '').trim() : ''
            const xKey = subKey ? baseKey + SEP + subKey : baseKey
            const sKey = String(row[sc] ?? row[sc.toUpperCase()] ?? '').trim()
            if (!baseKey) continue
            if (!pivoted[xKey]) pivoted[xKey] = { [lc]: baseKey, ...(subKey ? { _subLabel: subKey, _xKey: xKey } : {}) }
            const val = agg === 'count' ? 1 : cNum(row[vc])
            if (!pivoted[xKey][sKey]) pivoted[xKey][sKey] = []
            // a null / blank value is skipped (as in the non-series path) — pushing 0 pulled
            // avg / min down
            if (!isNaN(val)) pivoted[xKey][sKey].push(val)
          }
          const pivotedRows = Object.values(pivoted).map((row: any) => {
            const out: any = { [lc]: row[lc] }
            if (row._subLabel) out._subLabel = row._subLabel
            if (row._xKey) out._xKey = row._xKey
            for (const s of seriesVals) { const st = s.trim(); out[s] = (row[st] ?? row[s])?.length ? compute(row[st] ?? row[s]) : 0 }
            return out
          })
          if (panel.dataOrder?.length) {
            const orderMap = Object.fromEntries(panel.dataOrder.map((v: string, i: number) => [v.trim().toUpperCase(), i]))
            pivotedRows.sort((a: any, b: any) => {
              const ai = orderMap[String(a[lc]).trim().toUpperCase()] ?? 999
              const bi = orderMap[String(b[lc]).trim().toUpperCase()] ?? 999
              return ai - bi
            })
          }
          nd[panel.id] = pivotedRows
          // Build case-insensitive color lookup from labelColors
          const lcMap: Record<string, string> = {}
          for (const [k, v2] of Object.entries(panel.labelColors || {})) {
            lcMap[k.toUpperCase()] = v2 as string
          }
          const existingSeries = panel.series || []
          const computedSeries = seriesVals.map((s: string) => {
            const existing = existingSeries.find((e: any) => e.key === s)
            const matchedColor = lcMap[s.toUpperCase()]
            // Use allSeriesVals index so color is stable regardless of which series are filtered in/out
            const stableIdx = allSeriesVals.indexOf(s)
            const colorIdx = stableIdx >= 0 ? stableIdx : allSeriesVals.length
            return {
              key: s, name: s,
              color: matchedColor || existing?.color || COLORS[colorIdx % COLORS.length]
            }
          })
          ;(panel as any).series = computedSeries   // still read by container panels for display
          seriesKeysRef.current[panel.id] = allSeriesVals.map(String)
          seriesMap[panel.id] = computedSeries

        } else if (!activeSeriesCol) {
          let rows_result = Object.entries(grouped).map(([l, vals]) => ({ [lc]: l, [vc]: compute(vals) }))
          if (panel.dataOrder?.length) {
            const orderMap = Object.fromEntries(panel.dataOrder.map((v, i) => [v.trim().toUpperCase(), i]))
            rows_result = rows_result.sort((a, b) => {
              const ai = orderMap[String(a[lc]).trim().toUpperCase()] ?? 999
              const bi = orderMap[String(b[lc]).trim().toUpperCase()] ?? 999
              return ai !== bi ? ai - bi : Number(b[vc]) - Number(a[vc])
            })
            nd[panel.id] = rows_result   // an explicit order is kept whole
          } else {
            // a date / month / year axis is a trend: keep every point, in time order (it used
            // to keep the top 50 by value, so a daily chart showed 50 random days)
            const _isTime = rows_result.length > 0 && rows_result.slice(0, 5).every(r =>
              /^\d{4}(-\d{2}){0,2}/.test(String(r[lc])) || /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(String(r[lc]).trim()))
            if (_isTime) {
              nd[panel.id] = rows_result
            } else {
              rows_result = rows_result.sort((a, b) => Number(b[vc]) - Number(a[vc]))
              nd[panel.id] = rows_result.slice(0, Number((panel as any).maxItems) > 0 ? Number((panel as any).maxItems) : 50)
            }
          }
          if (!nd[panel.id]) nd[panel.id] = rows_result
        }
      }
    }
    // ── Build global panel scope for cross-panel expressions ────────────────
    // Scope: { panel_name: value, valueColName: value, title_snake: value }
    // Skip panels that have an expr (they consume the scope, not contribute to it)
    const globalScope: Record<string, number> = {}
    for (const p of allPanels) {
      if ((p as any).expr?.trim()) continue  // expr panels consume scope, skip
      const vc2 = p.valueCol?.toLowerCase() || 'value'
      let scopeVal: number
      if (p.metrics?.length) {
        // Compute metrics against the raw (pre-filter) rows so COUNT includes all data
        // computeMetric applies its own filterExpr (WHERE) internally
        // Use filtered (user-filter applied) so counts respect active filter selections
        // computeMetric applies its own filterExpr (WHERE status='EARLY' etc.) on top
        scopeVal = p.metrics.length === 1
          ? computeMetric(p.metrics[0], filtered)
          : p.metrics.reduce((sum, m) => sum + computeMetric(m, filtered), 0)
      } else {
        const raw = nd[p.id]?.[0]?.[vc2] ?? 0
        scopeVal = parseFloat(String(raw))
        if (isNaN(scopeVal)) scopeVal = 0
      }
      // Key by valueCol (may collide if multiple panels use same valueCol)
      globalScope[vc2] = (globalScope[vc2] ?? 0) + scopeVal
      // Key by panel title — snake_case
      const titleKey = (p.title || '').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')
      if (titleKey) globalScope[titleKey] = scopeVal
      // Key by panel.name — most explicit and reliable
      const nameKey = ((p as any).name || '').toLowerCase().replace(/[^a-z0-9_]/g, '')
      if (nameKey) globalScope[nameKey] = scopeVal
    }
    // Attach scope to kpi-multi panels so computeMetric can use it
    for (const p of allPanels) {
      if (p.type === 'kpi-multi') (p as any)._panelScope = globalScope
    }

    // ── Evaluate expr panels ─────────────────────────────────────────────────
    // Build a scope of all panel values by valueCol name and panel title
    // so expressions like (planqty/totalplanqty)*100 resolve correctly
    for (const panel of allPanels) {
      if (!panel.expr?.trim()) continue
      try {
        // Build scope: { panelTitle: value, valueColName: value, ...all panel values }
        const scope: Record<string, number> = cSafeScope(globalScope)
        const keys = Object.keys(scope)
        const vals = keys.map(k => scope[k])
        // eslint-disable-next-line no-new-func
        const result = new Function(...keys, `"use strict"; try { return (${panel.expr}) } catch(e) { return 0 }`)(...vals)
        const num = parseFloat(String(result))
        const vc3 = panel.valueCol?.toLowerCase() || 'value'
        nd[panel.id] = [{ [vc3]: isNaN(num) ? 0 : Math.round(num * 100) / 100 }]
      } catch { /* skip */ }
    }
    setPanelData(nd)
    if (Object.keys(seriesMap).length) setPanelSeries((prev: Record<string,any[]>) => ({ ...prev, ...seriesMap }))
  }, [])

  const fetchFreshData = useCallback(async (v: CView, background = false) => {
    if (!app || !v?.viewconfig?.script) return
    const seq = ++fetchSeqRef.current
    if (!background) setReloading(true)
    try {
      const sql = v.viewconfig.script.split('\n').filter((l: string) => !l.trim().startsWith('//')).join('\n').replace(/;\s*$/, '').trim()
      if (!sql.toUpperCase().includes('SELECT')) return
      let data: any
      try {
        data = (await runCViewSQL(app, sql, cWithAppVars(sql, {}, appVarsRef.current), 999999)).data
      } catch (e: any) {
        data = { status: false, message: e?.response?.data?.message || e?.message || 'Request failed' }
      }
      if (seq !== fetchSeqRef.current) return          // a newer load started — drop this one
      // a failed query (status:false / network) is SHOWN and never cached — it used to be
      // saved as an empty view and every later open showed it blank without fetching again
      if (data?.status === false) {
        const msg = String(data.message || 'Query failed')
        if (background) { console.warn('[cview] background refresh failed:', msg); return }   // keep the cached rows
        setLoadError(msg); toast.error('cView: ' + msg)
        return
      }
      setLoadError(null)
      setTruncated(!!data?.truncated)
      const rows = (data?.data?.rows || data?.rows || []).map((r: any) => { const o: any = {}; for (const k of Object.keys(r)) o[k.toLowerCase()] = r[k]; return o })
      rowsRef.current = rows
      setCachedRows(rows)
      saveCache(rows)
      // Reload keeps the user's CURRENT filters (the chips still show them); it used to
      // re-run with the defaults, so the panels and the chips disagreed. First load (no
      // filters yet) still starts from the defaults.
      const cur = filterValuesRef.current
      const fv = cur && Object.keys(cur).length ? cur : buildInitialFv(v.viewconfig.filters)
      void loadFilterOptions(v, rows, fv)
      runPanels(v, fv, clickFiltersRef.current ?? {}, rows, activeDimMapRef.current)
    } catch (e: any) {
      if (!background && seq === fetchSeqRef.current) { setLoadError(e?.message || 'Load failed'); console.error('[cview] load', e) }
    }
    finally { if (seq === fetchSeqRef.current) { setReloading(false); setDataLoading(false) } }
  }, [app, loadFilterOptions, runPanels])

  // On mount: try cache, else fetch
  useEffect(() => {
    initializingRef.current = true
    const fv = buildInitialFv(view.viewconfig.filters)
    setClickFilters({}); setPanelData({})
    const cached = loadCache()
    if (cached) {
      const rows = cached.rows
      rowsRef.current = rows
      setCachedRows(rows)
      setLastReload(cached.ts)
      runPanels(view, fv, {}, rows)
      void loadFilterOptions(view, rows, fv)
      setFilterValues(fv)
      filterValuesRef.current = fv
      initializingRef.current = false
      setLoadError(null)
      // the cache is shown at once, then refreshed quietly (rows replaced only on success)
      void fetchFreshData(view, true)
    } else {
      rowsRef.current = []
      setCachedRows([])
      setLastReload(null)
      setFilterValues(fv)
      initializingRef.current = false
      setDataLoading(true)
      fetchFreshData(view)
    }
  }, [view.viewid])

  const runPanelsRef    = useRef(runPanels); runPanelsRef.current = runPanels
  const filterValuesRef = useRef(filterValues); filterValuesRef.current = filterValues
  const cachedRowsRef   = useRef(cachedRows); cachedRowsRef.current = cachedRows
  const clickFiltersRef = useRef(clickFilters); clickFiltersRef.current = clickFilters
  const viewRef = useRef(view); viewRef.current = view
  const activeDimMapRef = useRef<Record<string, number>>({}); activeDimMapRef.current = activeDimMap

  useEffect(() => {
    if (initializingRef.current) return
    const rows = rowsRef.current.length > 0 ? rowsRef.current : cachedRowsRef.current
    if (rows.length > 0) runPanelsRef.current(resolvedView, filterValues, clickFiltersRef.current, rows, activeDimMap)
  }, [filterValues])

    useEffect(() => {
    const rows = cachedRowsRef.current.length > 0 ? cachedRowsRef.current : cachedRows

    if (resolvedView && rows.length > 0) runPanelsRef.current(resolvedView, filterValuesRef.current, clickFilters, rows, activeDimMap)
  }, [clickFilters])

  const handleFilterChange = useCallback((paramName: string, newVal: any) => {
    // If clearing a filter (newVal=null), also clear any clickFilters for the same param
    // so legend selection syncs correctly
    if (newVal === null) {
      setClickFilters(prev => {
        if (!(paramName in prev)) return prev
        const n = { ...prev }; delete n[paramName]; return n
      })
    }
    // Update filterValuesRef immediately so concurrent calls accumulate correctly
    filterValuesRef.current = { ...filterValuesRef.current, [paramName]: newVal }
    let newFv = { ...filterValuesRef.current }
    if (cachedRows.length > 0) {
      for (const f of view.viewconfig.filters) {
        if (f.linkedColFilter === paramName && f.type === 'daterange') {
          const col = String(newVal || '').toLowerCase()
          if (col) {
            const vals = cachedRows.map(r => { const raw = r[col]; if (raw instanceof Date) return raw.toISOString().slice(0, 10); const s = String(raw ?? ''); return s.match(/^\d{4}-\d{2}-\d{2}/) ? s.slice(0, 10) : '' }).filter(v => v).sort()
            if (vals.length) newFv = { ...newFv, [f.paramName]: [vals[0], vals[vals.length - 1]] }
          } else { newFv = { ...newFv, [f.paramName]: null } }
        }
      }
      const validRows = cachedRows.filter(row => {
        for (const [k, v] of Object.entries(newFv)) {
          if (!v || (Array.isArray(v) && !v.length)) continue
          const fd = view.viewconfig.filters.find(f => f.paramName === k)
          // text = "contains" and date = day match in the panels; an exact compare here
          // emptied validRows and wiped every other filter's selection
          if (fd?.type === 'daterange' || fd?.type === 'text' || fd?.linkedColFilter) continue
          if (view.viewconfig.filters.some(x => x.linkedColFilter === k)) continue
          const rv = getRowVal(row, k).trim().toLowerCase()
          if (fd?.type === 'date') { if (!rv.startsWith(String(v).trim().toLowerCase())) return false; continue }
          if (Array.isArray(v)) { if (!v.some((x: string) => String(x).trim().toLowerCase() === rv)) return false }
          else if (rv !== String(v).trim().toLowerCase()) return false
        }
        return true
      })
      for (const otherF of view.viewconfig.filters) {
        if (otherF.paramName === paramName) continue
        if (otherF.type === 'daterange' || otherF.type === 'text' || otherF.type === 'date' || otherF.linkedColFilter) continue
        if (view.viewconfig.filters.some(x => x.linkedColFilter === otherF.paramName)) continue
        const ov = newFv[otherF.paramName]; if (!ov) continue
        const vv = new Set(validRows.map(r => getRowVal(r, otherF.paramName).trim().toLowerCase()))
        if (Array.isArray(ov)) { const fn = ov.filter((sv: string) => vv.has(String(sv).trim().toLowerCase())); newFv = { ...newFv, [otherF.paramName]: fn.length ? fn : null } }
        else if (!vv.has(String(ov).trim().toLowerCase())) newFv = { ...newFv, [otherF.paramName]: null }
      }
    }
    // Only clear clickFilters for the panel's own clickFilter param, not all params
    // (clearing currency clickFilters would break multi-select accumulation)
    setClickFilters((prev: Record<string,any>) => {
      const next = { ...prev }; let chg = false
      // Only remove clickFilters entries that exactly match the paramName being changed
      if (next[paramName] !== undefined && newFv[paramName] != null) { delete next[paramName]; chg = true }
      return chg ? next : prev
    })
    setFilterValues(newFv)
    if (cachedRows.length > 0) void loadFilterOptions(resolvedView, cachedRows, newFv)
  }, [filterValues, view, cachedRows, loadFilterOptions, resolvedView])

  // const handleChartClick = useCallback((panel: CPanel, entry: any) => {
  //   if (!panel.clickFilter) return
  //   // Clear selection
  //   if (entry?.__clear) {
  //     setClickFilters((prev: Record<string,any>) => { const n={...prev}; delete n[panel.clickFilter!]; return n })
  //     return
  //   }
  //   const lc = panel.labelCol?.toLowerCase() || 'label'
  //   const val = entry?.activeLabel
  //     ?? entry?.activePayload?.[0]?.payload?.[lc]
  //     ?? entry?.payload?.[lc]
  //     ?? entry?.[lc]
  //     ?? entry?.name
  //   if (val === undefined || val === null || val === '') return
  //   const strVal = String(val)
  //   const isMulti = entry?.__multi  // set by bar onClick with Ctrl key
  //   setClickFilters((prev: Record<string,any>) => {
  //     const next = { ...prev }
  //     const cur = next[panel.clickFilter!]
  //     if (isMulti) {
  //       // Multi-select: toggle value in array
  //       const arr: string[] = Array.isArray(cur) ? [...cur] : (cur ? [String(cur)] : [])
  //       const idx = arr.findIndex(v => v.toLowerCase() === strVal.toLowerCase())
  //       if (idx >= 0) arr.splice(idx, 1)
  //       else arr.push(strVal)
  //       if (arr.length === 0) delete next[panel.clickFilter!]
  //       else next[panel.clickFilter!] = arr
  //     } else {
  //       // Single select: toggle
  //       if (Array.isArray(cur) ? cur.length === 1 && cur[0].toLowerCase() === strVal.toLowerCase() : cur === strVal)
  //         delete next[panel.clickFilter!]
  //       else next[panel.clickFilter!] = strVal
  //     }
  //     return next
  //   })
  // }, [])


    const handleCycleDim = useCallback((panelId: string, dimIdx: number) => {
    setActiveDimMap(prev => {
      const newMap = { ...prev, [panelId]: dimIdx }
      setTimeout(() => {
        if (viewRef.current && cachedRowsRef.current.length > 0) {
          runPanelsRef.current(viewRef.current, filterValuesRef.current, clickFiltersRef.current, cachedRowsRef.current, newMap)
        }
      }, 0)
      return newMap
    })
  }, [])

  const handleChartClick = useCallback((panel: CPanel, entry: any) => {
    if (entry?.__clear) {
      if (panel.clickFilter) {
        // Clear clickFilters and cascade via handleFilterChange
        setClickFilters((prev: Record<string,any>) => { const n={...prev}; delete n[panel.clickFilter!]; return n })
        const mirrorTarget = panel.clickFilterTarget || panel.clickFilter!
        handleFilterChange(mirrorTarget, null)
      }
      if (panel.clickAction) {
        // clickAction: clear via handleFilterChange to cascade to all panels
        const barCols = [...panel.clickAction.matchAll(/setFilter\s*\(\s*['"](\w+)['"]\s*,\s*bar\s*\)/gi)].map(m => m[1])
        barCols.forEach(col => handleFilterChange(col, null))
      }
      return
    }


    // __dragSelect: drag selected multiple X-axis values at once
    if (entry?.__dragSelect && Array.isArray(entry.__dragSelect)) {
      if (entry.__seriesToggle && entry.__seriesCol) {
        // Year drag select
        const seriesCol = String(entry.__seriesCol)
        const newVal: any = entry.__dragSelect.length ? entry.__dragSelect : null
        if (newVal === null) delete clickFiltersRef.current[seriesCol]
        else clickFiltersRef.current[seriesCol] = newVal
        setClickFilters((prev: Record<string,any>) => ({ ...prev, [seriesCol]: newVal }))
        // through handleFilterChange: cascade pruning + option refresh (a direct
        // setFilterValues left the list boxes offering values that no longer exist)
        handleFilterChange(seriesCol, newVal)
      } else if (panel.clickFilter) {
        // Month drag select
        const mirrorTarget = panel.clickFilterTarget || panel.clickFilter!
        const newVal: any = entry.__dragSelect.length ? entry.__dragSelect : null
        setClickFilters((prev: Record<string,any>) => {
          const n = { ...prev }
          if (newVal === null) delete n[panel.clickFilter!]
          else n[panel.clickFilter!] = newVal
          return n
        })
        handleFilterChange(mirrorTarget, newVal)
      }
      return
    }
    // __seriesToggle: series legend click - accumulate via ref then update state
    if (entry?.__seriesToggle && entry?.__seriesCol && entry?.activeLabel !== undefined) {
      const seriesCol = String(entry.__seriesCol)
      const key = String(entry.activeLabel)
      let newVal: any
      if (entry.__singleSeries) {
        // Bar click with cyclic dim: single-select for year (toggle same → clear)
        const cur = clickFiltersRef.current[seriesCol] ?? filterValues[seriesCol]
        const curStr = Array.isArray(cur) ? (cur.length === 1 ? cur[0] : null) : cur
        newVal = curStr !== null && String(curStr ?? '').toLowerCase() === key.toLowerCase() ? null : key
      } else {
        // Legend click: multi-select accumulate
        const curArr: string[] = (() => {
          const cur = clickFiltersRef.current[seriesCol] ?? filterValues[seriesCol]
          return Array.isArray(cur) ? [...cur] : (cur ? [String(cur)] : [])
        })()
        const idx = curArr.findIndex(v => v.toLowerCase() === key.toLowerCase())
        if (idx >= 0) curArr.splice(idx, 1); else curArr.push(key)
        newVal = curArr.length ? curArr : null
      }

      if (newVal === null) delete clickFiltersRef.current[seriesCol]
      else clickFiltersRef.current[seriesCol] = newVal
      setClickFilters((prev: Record<string,any>) => {
        const n = { ...prev }
        if (newVal === null) delete n[seriesCol]
        else n[seriesCol] = newVal
        return n
      })
      // Use handleFilterChange so filter chip appears and cascade works
      handleFilterChange(seriesCol, newVal)
      return
    }
    const lc2 = panel.labelCol?.toLowerCase() || 'label'
    const val = entry?.activeLabel ?? entry?.activePayload?.[0]?.payload?.[lc2] ?? entry?.payload?.[lc2] ?? entry?.[lc2] ?? entry?.name
    if (val === undefined || val === null || val === '') return
    const strVal = String(val)
    // QlikView: bar clicks always multi-select (toggle in/out)
    // Static clickAction setFilter('col','value') stays single-toggle (no dynamic bar value)
    const isDynamicBar = !panel.clickAction || /setFilter\s*\(\s*['"][\w]+['"]\s*,\s*bar\s*\)/i.test(panel.clickAction)
    // multiSelect prop controls mode; fallback: clickFilter=multi, clickAction=single
    const isMulti = !!(entry?.__multi) && (
      panel.multiSelect === true ||
      (panel.multiSelect === undefined && (!!panel.clickFilter || (!panel.clickAction && isDynamicBar)))
    )

    if (panel.clickAction && strVal) {
      const actions = panel.clickAction.split(';').map((s: string) => s.trim()).filter(Boolean)
      // Use handleFilterChange for each action so cascading QlikView filter recalculation runs
      // (updates all listbox options, not just the target filter)
      let handled = false
      for (const action of actions) {
        const mBar = action.match(/setFilter\s*\(\s*['"](\w+)['"]\s*,\s*bar\s*\)/i)
        if (mBar) {
          const col = mBar[1]
          const cur = filterValues[col]
          let newVal: any
          if (isMulti) {
            const arr: string[] = Array.isArray(cur) ? [...cur] : (cur ? [String(cur)] : [])
            const idx = arr.findIndex((v: string) => v.toLowerCase() === strVal.toLowerCase())
            if (idx >= 0) arr.splice(idx, 1); else arr.push(strVal)
            newVal = arr.length ? arr : null
          } else {
            const curStr = Array.isArray(cur) ? (cur.length === 1 ? cur[0] : null) : cur
            newVal = curStr !== null && String(curStr).toLowerCase() === strVal.toLowerCase() ? null : strVal
          }
          handleFilterChange(col, newVal)
          handled = true
        }
        const mStatic = action.match(/setFilter\s*\(\s*['"](\w+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i)
        if (mStatic) {
          const newVal = filterValues[mStatic[1]] === mStatic[2] ? null : mStatic[2]
          handleFilterChange(mStatic[1], newVal)
          handled = true
        }
        const mc = action.match(/clearFilter\s*\(\s*['"](\w+)['"]\s*\)/i)
        if (mc) { handleFilterChange(mc[1], null); handled = true }
      }
      if (handled) return
    }
    if (!panel.clickFilter) return

    // Compute new value for clickFilter — prefer clickFilters (updated synchronously) over filterValues
    const cfCur = clickFilters[panel.clickFilter] ?? filterValues[panel.clickFilterTarget || panel.clickFilter]
    let cfNewVal: any
    if (isMulti) {
      const arr: string[] = Array.isArray(cfCur) ? [...cfCur] : (cfCur ? [String(cfCur)] : [])
      const idx = arr.findIndex(v => v.toLowerCase() === strVal.toLowerCase())
      if (idx >= 0) arr.splice(idx, 1); else arr.push(strVal)
      cfNewVal = arr.length ? arr : null
    } else {
      const curStr = Array.isArray(cfCur) ? (cfCur.length === 1 ? cfCur[0] : null) : cfCur
      cfNewVal = curStr !== null && String(curStr ?? '').toLowerCase() === strVal.toLowerCase() ? null : strVal
    }
    // Also update clickFilters for local legend sync
    setClickFilters(prev => {
      const n = { ...prev }
      if (cfNewVal === null) delete n[panel.clickFilter!]
      else n[panel.clickFilter!] = cfNewVal
      return n
    })
    // Route through handleFilterChange for full cascade (same as listbox click)
    const mirrorTarget = panel.clickFilterTarget || panel.clickFilter!
    handleFilterChange(mirrorTarget, cfNewVal)
  }, [filterValues, clickFilters, handleFilterChange, setClickFilters])  // clickFilters in deps so multi-select reads current selection

  const handleCardClick = useCallback((panel: CPanel) => {
    if (!panel.clickAction) return
    const actions = panel.clickAction.split(';').map(s => s.trim()).filter(Boolean)
    // each change goes through handleFilterChange (cascade + list-box options), like a
    // list-box click; setFilterValues alone skipped both
    for (const action of actions) {
      const m = action.match(/setFilter\s*\(\s*['"](\w+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/)
      if (m) { const [, col, val] = m; const cur = filterValuesRef.current?.[col]; handleFilterChange(col, cur === val ? null : val) }
      const mc = action.match(/clearFilter\s*\(\s*['"](\w+)['"]\s*\)/)
      if (mc) handleFilterChange(mc[1], null)
    }
  }, [handleFilterChange])

  const clearAll = useCallback(() => {
    const cleared: Record<string, any> = {}; resolvedView.viewconfig.filters.forEach(f => { cleared[f.paramName] = null })
    filterValuesRef.current = cleared
    setFilterValues(cleared); setClickFilters({})
    if (cachedRows.length > 0) {
      void loadFilterOptions(resolvedView, cachedRows, cleared)
      runPanelsRef.current(resolvedView, cleared, {}, cachedRows, activeDimMap)
    }
  }, [view, cachedRows, loadFilterOptions, resolvedView])


  // ── Sheets: shared filters, per-sheet panels ───────────────────────────────
  const sheets: CSheet[] = resolvedView.viewconfig.sheets?.length
    ? resolvedView.viewconfig.sheets
    : [{ id: '__default__', caption: 'Sheet 1', panels: resolvedView.viewconfig.panels }]
  const activeSheet = sheets.find(s => s.id === activeSheetId) ?? sheets[0]
  const sheetContainers = (resolvedView.viewconfig.sheets?.length ? activeSheet.containers : resolvedView.viewconfig.containers) || []
  const activePanels = activeSheet.panels
  const sheetFilters = (resolvedView.viewconfig.filters || []).map((f: any) => {
    const lo = activeSheet?.filterLayouts?.[f.id]
    return lo ? { ...f, ...lo } : f
  })
  // Recompute mergedLayout with active sheet panels + localStorage override
  mergedLayout = (() => {
    const serverLayout = defaultLayout(activePanels, sheetFilters, sheetContainers)
    try {
      const saved = localStorage.getItem(LAYOUT_KEY)
      if (saved) {
        const parsed: LayoutItem[] = JSON.parse(saved)
        return serverLayout.map(sl => parsed.find((pl: LayoutItem) => pl.i === sl.i) || sl)
      }
    } catch {}
    return serverLayout
  })()
  const anyFilterActive = resolvedView.viewconfig.filters.some(f => { const v = filterValues[f.paramName]; return v !== null && v !== undefined && !(Array.isArray(v) && !v.length) })
  const chips: { label: string; paramName: string; val: string; display: string }[] = []
  resolvedView.viewconfig.filters.forEach(f => {
    const val = filterValues[f.paramName]; if (!val) return
    if (f.type === 'daterange' && Array.isArray(val) && (val[0] || val[1])) {
      chips.push({ label: f.label, paramName: f.paramName, val: '__daterange__', display: `${val[0] || '...'} → ${val[1] || '...'}` })
    } else if (Array.isArray(val) && val.length > 0) {
      val.forEach((v: string) => {
        const opt = f.options?.find((o: any) => o.value === v)
        chips.push({ label: f.label, paramName: f.paramName, val: v, display: opt?.label || v })
      })
    } else if (typeof val === 'string' && val) {
      const opt = f.options?.find((o: any) => o.value === val)
      chips.push({ label: f.label, paramName: f.paramName, val: val, display: opt?.label || val })
    }
  })

  // Keep rendering even when not active — just hide — so each tab preserves its state
  return (
    <div style={{ display: isActive ? 'flex' : 'none', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      {/* Topbar */}
      {/* wraps onto a second line on a phone instead of pushing Export / Reload off-screen */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, rowGap: 6, padding: isNarrow ? '6px 10px' : '0 12px', minHeight: 44, background: '#fff', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: '#0747bd' }}>◈</span>
        <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>
          {sheets.length > 1 ? `${view.viewcaption} › ${activeSheet.caption}` : view.viewcaption}
        </span>
        <div style={{ flex: 1 }} />
        <button onClick={() => setLayoutEdit(v => !v)}
          style={{ fontSize:11, padding:'3px 12px', borderRadius:6, border:'1px solid #d1d5db', background: layoutEdit ? '#0747bd' : '#f9fafb', color: layoutEdit ? '#fff' : '#374151', cursor:'pointer', fontWeight:600, whiteSpace:'nowrap' }}>
          {layoutEdit ? '\u2714 Done' : '\u270f\ufe0f Layout'}
        </button>
        {layoutEdit && (
          <>
            <button onClick={() => { const toSave = liveLayoutRef.current.length ? liveLayoutRef.current : rglLayoutRef.current.length ? rglLayoutRef.current : mergedLayout; localStorage.setItem(LAYOUT_KEY, JSON.stringify(toSave)); setLayoutEdit(false) }}
              style={{ fontSize:11, padding:'3px 12px', borderRadius:6, border:'1px solid #0747bd', background:'#0747bd', color:'#fff', cursor:'pointer', fontWeight:600, whiteSpace:'nowrap' }}>
              💾 Save Override
            </button>
            <button onClick={() => { localStorage.removeItem(LAYOUT_KEY); rglLayoutRef.current = defaultLayout(); setLayoutEdit(false) }}
              style={{ fontSize:11, padding:'3px 12px', borderRadius:6, border:'1px solid #fca5a5', background:'#fff', color:'#dc2626', cursor:'pointer', fontWeight:600, whiteSpace:'nowrap' }}>
              ↺ Reset
            </button>
          </>
        )}
        {lastReload && !reloading && (
          <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap' }}>🕐 {fmtReload(lastReload)}</span>
        )}
        {loadError && (
          <span title={loadError} style={{ fontSize: 11, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 6, padding: '2px 8px', maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>⚠ {loadError}</span>
        )}
        {truncated && !loadError && (
          <span title="The row limit was reached — totals may be incomplete" style={{ fontSize: 11, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 6, padding: '2px 8px', whiteSpace: 'nowrap' }}>⚠ Row limit reached</span>
        )}
        {/* Export: PDF / HTML / Image */}
        <div style={{ position: 'relative' }}>
          <button onClick={() => setExportOpen(o => !o)} disabled={!!exporting} title="Export this cView"
            style={{ ...SS.btn(), display: 'flex', alignItems: 'center', gap: 5, cursor: exporting ? 'wait' : 'pointer' }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            {exporting ? `Exporting ${exporting.toUpperCase()}…` : 'Export ▾'}
          </button>
          {exportOpen && (
            <>
              <div onClick={() => setExportOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 50 }} />
              <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 51, background: '#fff', border: '1px solid #e5e7eb',
                borderRadius: 8, boxShadow: '0 10px 30px rgba(0,0,0,.12)', minWidth: 170, padding: 4 }}>
                {([['pdf', 'PDF', 'A4 landscape, all panels'], ['html', 'HTML', 'Opens in any browser, offline'], ['image', 'Image (PNG)', 'Whole cView']] as const).map(([k, label, hint]) => (
                  <button key={k} role="menuitem" onClick={async () => {
                      setExportOpen(false); setExporting(k)
                      try {
                        await exportElement(k, (gridWrapRef.current?.querySelector('.layout') as HTMLElement | null) ?? gridWrapRef.current, {
                          title: sheets.length > 1 ? `${view.viewcaption} - ${activeSheet.caption}` : view.viewcaption,
                          subtitle: chips.map(c => `${c.label}: ${c.display}`).join('   ·   '),
                          background: '#f0f2f8',
                        })
                      } catch (e: any) { toast.error('Export failed: ' + (e?.message ?? e)) }
                      finally { setExporting(null) }
                    }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', background: 'transparent', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#f3f4f6')} onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: '#111827' }}>{label}</div>
                    <div style={{ fontSize: 11, color: '#6b7280' }}>{hint}</div>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <button onClick={() => fetchFreshData(view)} disabled={reloading}
          style={{ ...SS.btn(), display: 'flex', alignItems: 'center', gap: 5, opacity: reloading ? 0.6 : 1, minWidth: 80, justifyContent: 'center' }}>
          <span style={{ display: 'inline-block', animation: reloading ? 'spin 1s linear infinite' : 'none' }}>↻</span>
          {reloading ? 'Loading…' : 'Reload'}
        </button>
        {anyFilterActive && <button onClick={clearAll} style={{ padding: '4px 12px', borderRadius: 20, border: 'none', background: '#0747bd', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Clear All</button>}

      </div>

      {/* Active filter chips */}
      {chips.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: '4px 12px', background: '#f8fafc', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
          {chips.map((chip, ci) => (
            <span key={ci} style={{
              display: 'inline-flex', alignItems: 'center', gap: 4,
              background: '#eff6ff', border: '1px solid #bfdbfe',
              borderRadius: 20, padding: '2px 8px 2px 10px',
              fontSize: 12, fontWeight: 600, color: '#1e40af', whiteSpace: 'nowrap'
            }}>
              <span style={{ color: '#60a5fa', fontWeight: 400, marginRight: 1 }}>{chip.label}:</span>
              {chip.display}
              <span onClick={() => {
                const cur = filterValues[chip.paramName]
                let next: any
                if (chip.val === '__daterange__') next = null
                else if (Array.isArray(cur)) { const r = cur.filter((v: string) => v !== chip.val); next = r.length ? r : null }
                else next = null
                const nf = { ...filterValues, [chip.paramName]: next }
                filterValuesRef.current = nf
                setFilterValues(nf)
                // Also clear clickFilters for this param so legend/bar sync resets
                setClickFilters(prev => { const n = {...prev}; delete n[chip.paramName]; return n })
                if (cachedRowsRef.current.length > 0 && viewRef.current) {
                  void loadFilterOptions(viewRef.current, cachedRowsRef.current, nf)
                  runPanelsRef.current(viewRef.current, nf, clickFiltersRef.current, cachedRowsRef.current, activeDimMap)
                }
              }} style={{ cursor: 'pointer', marginLeft: 2, opacity: 0.6, fontWeight: 400, fontSize: 14, lineHeight: 1 }}>x</span>
            </span>
          ))}
        </div>
      )}
      {/* Progress bar */}
      <div style={{ height: 3, background: '#f3f4f6', flexShrink: 0, position: 'relative', overflow: 'hidden' }}>
        {(dataLoading || reloading) && (
          <div style={{ position: 'absolute', top: 0, left: 0, height: '100%', background: '#0747bd', animation: 'progress 1.4s ease-in-out infinite', borderRadius: 2 }} />
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 12, position: 'relative' }}>
        {dataLoading && (
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(240,242,248,0.85)', zIndex: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
            <div style={{ width: 40, height: 40, border: '3px solid #e5e7eb', borderTop: '3px solid #0747bd', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
            <span style={{ fontSize: 13, color: '#6b7280', fontWeight: 600 }}>Loading data…</span>
          </div>
        )}

        {/* Sheet tabs — shown when view has multiple sheets */}
        {sheets.length > 1 && (
          <div style={{ display:'flex', alignItems:'center', gap:0, borderBottom:'2px solid #e5e7eb', background:'#fff', flexShrink:0, overflowX:'auto', padding:'0 8px', marginBottom:4 }}>
            {sheets.map(sheet => {
              const isActive = sheet.id === activeSheet.id
              return (
                <div key={sheet.id} onClick={() => { liveLayoutRef.current = []; setActiveSheetId(sheet.id) }}
                  style={{ padding:'6px 16px', fontSize:12, fontWeight: isActive ? 700 : 500, color: isActive ? '#0747bd' : '#6b7280', cursor:'pointer', borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent', marginBottom:-2, whiteSpace:'nowrap', userSelect:'none' }}>
                  {sheet.caption}
                </div>
              )
            })}
          </div>
        )}
        {/* ── Unified GridLayout: filters + panels ── */}
          <div className="cview-grid-wrap" ref={gridWrapRef} style={{ position:'relative' }}>
            {/* phone rows: each panel takes one column of the 1- or 2-column row (a designer
                span such as 6 or 12 would otherwise overflow it) */}
            {isNarrow && <style>{`.cv-row-narrow > * { grid-column: auto / span 1 !important; min-width: 0; }`}</style>}

            <GridLayout
              key={activeSheet.id}
              className="layout"
              layout={(() => {
                const base = liveLayoutRef.current.length ? mergedLayout.map(ml => { const ll = liveLayoutRef.current.find(ll => ll.i === ml.i); if (!ll) return ml; const isCapped = ml.h !== undefined && ll.h > ml.h && !ml.i.startsWith('ct_'); return { ...ll, h: isCapped ? ml.h : ll.h } }) : mergedLayout
                const sized = Object.keys(collapsedHMap).length ? base.map(l => collapsedHMap[l.i.replace('ct_','')] ? { ...l, h: 1, minH: 1 } : l) : base
                if (!isNarrow || layoutEdit) return sized
                // phone: one full-width column, in reading order (by row, then by column)
                const cols = resolvedView.viewconfig.cols || 12
                let y = 0
                const isF = (l: any) => sheetFilters.some((f: any) => f.id === l.i)
                // all filters first (compact), then KPIs / charts / tables — on desktop the
                // filters sit BESIDE the charts, so plain reading order interleaved them
                return [...sized].sort((a, b) => (Number(isF(b)) - Number(isF(a))) || (a.y - b.y) || (a.x - b.x)).map(l => {
                  const isFilter = isF(l)
                  let h = isFilter ? Math.min(l.h, 2) : l.h     // a listbox stays two rows tall (it scrolls)
                  // a container's rows stack (KPIs two-up, others one per line) → grow it to match
                  const ct = l.i.startsWith('ct_') ? (sheetContainers as any[]).find((c: any) => 'ct_' + c.id === l.i) : null
                  const rows: any[] = ct ? (ct.tabs?.length ? (ct.tabs[0].rows || []) : (ct.rows || [])) : []
                  if (rows.length && !collapsedHMap[l.i.replace('ct_', '')]) {
                    const lines = rows.reduce((s, r) => {
                      const ps = r.panels || []; const kpi = ps.every((p: any) => ['kpi', 'kpi-multi', 'text', 'plain'].includes(p.type))
                      return s + Math.max(1, kpi ? Math.ceil(ps.length / 2) : ps.length)
                    }, 0)
                    h = Math.ceil(h * lines / rows.length)
                  }
                  const item = { ...l, x: 0, w: cols, y, h, minW: undefined, maxW: undefined }
                  y += h
                  return item
                })
              })()}
              width={containerWidth > 0 ? containerWidth : 1200}
              gridConfig={{ cols: resolvedView.viewconfig.cols || 12, rowHeight: 50, margin: [resolvedView.viewconfig.gap ?? 4, resolvedView.viewconfig.gap ?? 4] as [number,number], containerPadding: null, maxRows: Infinity }}
              dragConfig={{ enabled: layoutEdit, bounded: false, handle: '.item-drag-handle' }}
              resizeConfig={{ enabled: layoutEdit, handles: ['se'] as any }}
              autoSize
              onLayoutChange={(newLayout: readonly LayoutItem[]) => { if (layoutEdit) { rglLayoutRef.current = [...newLayout]; liveLayoutRef.current = newLayout.map(ll => { const ml = mergedLayout.find(m => m.i === ll.i); return ml && ll.h > ml.h ? { ...ll, h: ml.h } : ll }) } }}
            >
              {sheetFilters.map((f: any) => (
                <div key={f.id} className={f.type !== 'listbox' ? 'rgl-filter-dd' : ''} style={{ overflow: f.type === 'listbox' ? 'hidden' : 'visible', height:'100%', display:'flex', flexDirection:'column' }}>
                  {layoutEdit && (
                    <div className="item-drag-handle" style={{ height:20, background:'rgba(7,71,189,.08)', cursor:'grab', display:'flex', alignItems:'center', gap:6, padding:'0 8px', flexShrink:0 }}>
                      <svg width="12" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                      <span style={{ fontSize:10, color:'#64748b', fontWeight:600, flex:1 }}>{f.label}</span>
                    </div>
                  )}
                  <div style={{ flex:1, overflow: f.type === 'listbox' ? 'hidden' : 'visible', minHeight:0, position:'relative', display:'flex', alignItems:'stretch' }}>
                    {f.type === 'listbox' ? (
                      <ListboxFilter filter={f} fillContainer value={filterValues[f.paramName] ?? null} onChange={handleFilterChange} />
                    ) : (
                      <FilterDropdown filter={f} value={filterValues[f.paramName] ?? null} onChange={handleFilterChange} />
                    )}
                  </div>
                </div>
              ))}
              {activePanels.map((panel: any) => {
                const panelWithSeries = {
                  ...(panelSeries[panel.id] ? { ...panel, series: panelSeries[panel.id] } : panel),
                  _activeDimIdx: activeDimMap[panel.id] || 0,
                  _onCycleDim: (i: number) => handleCycleDim(panel.id, i)
                }
                const cardActive = panel.clickAction ? (() => {
                  const m = panel.clickAction!.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/)
                  return m ? filterValues[m[1]] === m[2] : false
                })() : false
                return (
                  <div key={panel.id} style={{ overflow:'hidden', height:'100%' }}>
                    {layoutEdit && (
                      <div className="item-drag-handle" style={{ position:'absolute', top:0, left:0, right:0, height:22, background:'rgba(7,71,189,.10)', cursor:'grab', display:'flex', alignItems:'center', gap:6, padding:'0 8px', zIndex:10, borderRadius:'8px 8px 0 0' }}>
                        <svg width="16" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                        <span style={{ fontSize:10, color:'#64748b', fontWeight:600 }}>{panel.title}</span>
                      </div>
                    )}
                    <div style={{ height:'100%', paddingTop: layoutEdit ? 22 : 0 }}>
                      <PanelCard panel={panelWithSeries} data={panelData[panel.id] || []} loading={false}
                        clickFilters={{ ...clickFilters, __cardActive: cardActive }}
                        filterValues={filterValues}
                        onChartClick={handleChartClick} onCardClick={handleCardClick} />
                    </div>
                  </div>
                )
              })}
              {/* Container grid items */}
              {sheetContainers.map((ct: any) => {
                const _allKpi = !ct.tabs?.length && ct.rows.every((r: any) => r.panels.every((p: any) => p.type === 'kpi-multi' || p.type === 'kpi' || p.type === 'text' || p.type === 'plain'))
                return (
                  <div key={'ct_' + ct.id} className={((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? 'rgl-ct-kpi' : ''} style={{ overflow:'hidden', height: ((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? 'fit-content' : '100%', display:'flex', flexDirection:'column', ...(!(_allKpi && !layoutEdit) && ct.background ? { background: ct.background } : {}), borderRadius: ct.borderRadius ?? 8, border: (_allKpi && !layoutEdit) ? 'none' : (ct.border || '1px solid #e5e7eb'), boxShadow: (_allKpi && !layoutEdit) ? 'none' : (ct.boxShadow || '0 1px 4px rgba(0,0,0,.08)') }}>
                    <div style={{ flex: (_allKpi && !layoutEdit) ? '0 0 auto' : 1, overflow: ct.rows.some((r:any) => r.panels.some((p:any) => p.type==='table-custom'||p.type==='table')) ? 'hidden' : 'auto', padding: (_allKpi && !layoutEdit) ? `${ct.padding??8}px ${ct.padding??8}px 0` : ct.padding??8, display:'flex', flexDirection:'column', gap: ct.gap??8, minHeight:0,
                      ...(_allKpi && !layoutEdit ? { background: ct.background || '#fff', borderRadius: ct.borderRadius ?? 8, border: ct.border || '1px solid #e5e7eb', boxShadow: ct.boxShadow || '0 1px 4px rgba(0,0,0,.08)' } : {}) }}>
                      {/* Title bar */}
                      {(ct.title || ct.collapsible !== false) && (
                      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding: ct.title ? '5px 10px' : '2px 4px', flexShrink:0, background: (ct as any).titleBg ? (ct as any).titleBg : undefined, ...(ct.title && !(ct as any).titleBg ? { borderBottom:'1px solid rgba(0,0,0,.08)' } : {}) }}>
                        {ct.title && <span style={{ fontWeight: (ct as any).titleWeight||700, fontSize: (ct as any).titleSize||12, color: ct.titleColor||'#374151', background: (ct as any).titleBg||undefined, flex: (ct as any).titleAlign==='center'||(ct as any).titleAlign==='right' ? 1 : undefined, textAlign: (ct as any).titleAlign||'left', padding: (ct as any).titleBg ? '2px 8px' : undefined, borderRadius: (ct as any).titleBg ? 4 : undefined }}>{ct.title}</span>}
                        {ct.collapsible !== false && (
                                                <button onClick={() => {
                          const key = 'ct_' + ct.id
                          const isNowCollapsed = !collapsedCts[ct.id]
                          setCollapsedCts(prev => ({ ...prev, [ct.id]: isNowCollapsed }))
                          if (isNowCollapsed) {
                            const cur = liveLayoutRef.current.find(l => l.i === key) || mergedLayout.find(l => l.i === key)
                            if (cur) ctOriginalH.current[ct.id] = cur.h
                            setCollapsedHMap(prev => ({ ...prev, [ct.id]: 1 }))
                          } else {
                            const origH = ctOriginalH.current[ct.id] || (mergedLayout.find(l => l.i === key)?.h ?? 8)
                            setCollapsedHMap(prev => { const n = { ...prev }; delete n[ct.id]; return n })
                            liveLayoutRef.current = liveLayoutRef.current.map(l => l.i === key ? { ...l, h: origH } : l)
                          }
                        }}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#94a3b8', fontSize:14, lineHeight:1, padding:'2px 4px', marginLeft:'auto', flexShrink:0 }}>
                          {collapsedCts[ct.id] ? '\u25bc' : '\u25b2'}
                        </button>
                        )}
                      </div>
                      )}
                      {/* Tab bar */}
                      {!collapsedCts[ct.id] && ct.tabs && ct.tabs.length > 0 && (
                        <div style={{ display:'flex', gap:0, borderBottom:'1px solid #e5e7eb', flexShrink:0, background:'#f8fafc' }}>
                          {ct.tabs.map((tab: CContainerTab) => {
                            const isActive = (activeTabMap[ct.id] || ct.tabs![0].id) === tab.id
                            return (
                              <button key={tab.id} onClick={() => setActiveTabMap(prev => ({ ...prev, [ct.id]: tab.id }))}
                                style={{ padding:'6px 14px', border:'none', borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent', background:'transparent', cursor:'pointer', fontSize:12, fontWeight: isActive ? 700 : 500, color: isActive ? '#0747bd' : '#6b7280', whiteSpace:'nowrap' as const, marginBottom:'-1px' }}>
                                {tab.label}
                              </button>
                            )
                          })}
                        </div>
                      )}
                      {!collapsedCts[ct.id] && (ct.tabs && ct.tabs.length > 0
                        ? (ct.tabs.find((t: CContainerTab) => t.id === (activeTabMap[ct.id] || ct.tabs![0].id))?.rows || [])
                        : ct.rows
                      ).map((row: any) => (
                        <div key={row.id} className={isNarrow ? 'cv-row-narrow' : undefined} style={{ display:'grid',
                          // phone: KPI rows two-up, every other row one panel per line
                          gridTemplateColumns: isNarrow
                            ? (row.panels.every((p:any)=>p.type==='kpi-multi'||p.type==='kpi'||p.type==='text'||p.type==='plain') ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)')
                            : `repeat(${row.cols||1},1fr)`,
                          gap:row.gap||8, alignItems:'stretch', flex: ct.tabs && ct.tabs.length > 0 ? 1 : undefined, minHeight: ct.tabs && ct.tabs.length > 0 ? 0 : undefined, ...(row.rowHeight ? { height:`${row.rowHeight}px`, gridAutoRows:`${row.rowHeight}px` } : row.panels.every((p:any)=>p.type==='kpi-multi'||p.type==='kpi'||p.type==='text'||p.type==='plain') ? { gridAutoRows:'auto' } : { flex:1, minHeight:0, gridAutoRows:'1fr' }) }}>
                          {row.panels.map((panel: any) => {
                            const cardActive = panel.clickAction ? (() => { const m = panel.clickAction.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/); return m ? filterValues[m[1]] === m[2] : false })() : false
                            const isFixedHeight = panel.type === 'kpi-multi' || panel.type === 'kpi' || panel.type === 'text' || panel.type === 'plain'
                            return (
                              <div key={panel.id} style={{ gridColumn:`span ${Math.min(panel.span||1, row.cols||1)}`, minHeight: isFixedHeight ? 0 : 120, display:'flex', flexDirection:'column', overflow: isFixedHeight ? undefined : 'hidden', ...(isFixedHeight ? { alignSelf:'start' } : {}) }}>
                                <ContainerPanel panel={panel} panelData={panelData}
                                  clickFilters={clickFilters} filterValues={filterValues} cardActive={cardActive}
                                  onChartClick={handleChartClick} onCardClick={handleCardClick}
                                  activeDimIdx={activeDimMap[panel.id] || 0} onCycleDim={handleCycleDim} />
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </GridLayout>
          </div>
      </div>
    </div>
  )
}

// ══════════════════════════════════════════════════════════════════════════════
// CViewViewer — manages the view list, sidebar, and tab bar
// ══════════════════════════════════════════════════════════════════════════════
interface CViewViewerProps {
  /** Comma-separated viewids from menu pagedata. When set, only those views are shown (in order). Empty/absent = show all. */
  viewIds?: string
}

export default function CViewViewer({ viewIds }: CViewViewerProps = {}) {
  const { app } = useAuthStore()
  const allowedIds = viewIds ? viewIds.split(',').map(s => s.trim()).filter(Boolean) : []
  const isSingleView = allowedIds.length === 1

  const [views, setViews]       = useState<CView[]>([])
  const [loading, setLoading]   = useState(false)
  const [sideOpen, setSideOpen] = useState(false)
  // Tab list — viewids of open tabs, in order opened
  const [openTabIds, setOpenTabIds]   = useState<string[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [listError, setListError]     = useState<string | null>(null)
  const fetchedRef = useRef(false)
  // another set of views requested → reload, and the tabs of the old set go
  useEffect(() => { fetchedRef.current = false; setOpenTabIds([]); setActiveTabId(null) }, [viewIds])

  // ── Load cViews ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!app || fetchedRef.current) return
    fetchedRef.current = true
    let cancelled = false   // viewIds changed while loading → this answer is stale
    setLoading(true); setListError(null)
    // Pass allowedIds to server so only required views are fetched
    getCViews(app, allowedIds.length > 0 ? allowedIds.join(',') : undefined)
      .then(({ data }) => {
        if (cancelled) return
        // a server error (bad table, no access) used to end as "No cViews found"
        if (data?.status === false) { setListError(String(data.message || 'Could not load cViews')); return }
        let loaded: CView[] = data.views || []
        if (allowedIds.length > 0) {
          const map = new Map(loaded.map(v => [v.viewid.toLowerCase().trim(), v]))
          loaded = allowedIds.map(id => map.get(id.toLowerCase().trim())).filter((v): v is CView => !!v)
        }
        setViews(loaded.map(migrateViewContainers))
        if (loaded.length > 0) {
          // Auto-open first view as first tab
          setOpenTabIds([loaded[0].viewid])
          setActiveTabId(loaded[0].viewid)
        }
      })
      .catch((e: any) => { if (!cancelled) setListError(e?.response?.data?.message || e?.message || 'Could not load cViews') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; fetchedRef.current = false }
    }, [app, viewIds])
  // ── Open a view as a tab (or focus if already open) ──────────────────────
  const openTab = useCallback((viewid: string) => {
    setOpenTabIds(prev => prev.includes(viewid) ? prev : [...prev, viewid])
    setActiveTabId(viewid)
    setSideOpen(false)   // always close sidebar after selecting a view
  }, [])

  // ── Close a tab ──────────────────────────────────────────────────────────
  const closeTab = useCallback((viewid: string) => {
    setOpenTabIds(prev => {
      const next = prev.filter(id => id !== viewid)
      setActiveTabId(curr => {
        if (curr !== viewid) return curr
        if (next.length === 0) return null
        const idx = prev.indexOf(viewid)
        return next[Math.max(0, idx - 1)]
      })
      return next
    })
  }, [])

  const viewMap = new Map(views.map(v => [v.viewid, v]))

  if (loading) return <div style={{ padding: 32, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Loading…</div>
  if (listError) return (
    <div style={{ padding: 32, textAlign: 'center', color: '#b91c1c', fontSize: 13 }}>⚠ {listError}</div>
  )
  if (!views.length) return (
    <div style={{ padding: 32, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>
      No cViews found{allowedIds.length > 0 ? ` (requested: ${allowedIds.join(', ')})` : ''}
    </div>
  )

  return (
    <div style={{ display: 'flex', height: '100%', overflow: 'hidden', background: '#f0f2f8', fontFamily: "'Outfit', sans-serif" }}>

      {/* ── Sidebar — hidden for single view ─────────────────────────────── */}
      {!isSingleView && (
        <div style={{ width: sideOpen ? 200 : 0, minWidth: sideOpen ? 200 : 0, background: '#fff', borderRight: '1px solid #e5e7eb', overflow: 'hidden', transition: 'width .2s,min-width .2s', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '10px 12px', borderBottom: '1px solid #e5e7eb', fontSize: 12, fontWeight: 700, color: '#374151' }}>◈ cViews</div>
          {views.map(v => {
            const isOpen   = openTabIds.includes(v.viewid)
            const isActive = activeTabId === v.viewid
            return (
              <div key={v.viewid} onClick={() => openTab(v.viewid)}
                style={{ padding: '10px 14px', cursor: 'pointer', fontSize: 13,
                  background: isActive ? '#eff6ff' : isOpen ? '#f8fafc' : 'transparent',
                  color: isActive ? '#0747bd' : '#374151',
                  borderLeft: isActive ? '3px solid #0747bd' : isOpen ? '3px solid #93c5fd' : '3px solid transparent',
                  fontWeight: isActive ? 600 : 400,
                  borderBottom: '1px solid #f3f4f6',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{v.viewcaption}</div>
                {isOpen && (
                  <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4,
                    background: isActive ? '#0747bd' : '#e0e7ff', color: isActive ? '#fff' : '#3730a3',
                    fontWeight: 700, marginLeft: 6, flexShrink: 0 }}>
                    open
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── Main area ────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

        {/* ── Single row: ☰ hamburger + tabs (or label when no tabs open) ─ */}
        {!isSingleView && openTabIds.length > 1 && (
          <div style={{ display: 'flex', alignItems: 'stretch', height: 38, background: '#fff', borderBottom: '1px solid #e5e7eb', flexShrink: 0, overflow: 'hidden' }}>
            {/* Hamburger */}
            <button onClick={() => setSideOpen(o => !o)}
              style={{ padding: '0 12px', border: 'none', borderRight: '1px solid #e5e7eb', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#374151', flexShrink: 0 }}>
              ☰
            </button>
            {/* Tabs strip */}
            <div style={{ display: 'flex', alignItems: 'stretch', flex: 1, overflowX: 'auto', scrollbarWidth: 'none' as const }}>
              {openTabIds.length === 0
                ? <span style={{ display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 12, fontWeight: 700, color: '#0747bd' }}>◈ cViews</span>
                : openTabIds.map(vid => {
                    const v = viewMap.get(vid)
                    if (!v) return null
                    const isActive = activeTabId === vid
                    return (
                      <div key={vid} onClick={() => setActiveTabId(vid)}
                        style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '0 12px', flexShrink: 0, cursor: 'pointer',
                          fontSize: 12, fontWeight: isActive ? 600 : 400,
                          color: isActive ? '#0747bd' : '#6b7280',
                          background: isActive ? '#f0f5ff' : 'transparent',
                          borderRight: '1px solid #e5e7eb',
                          borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent',
                          transition: 'color .12s, background .12s', userSelect: 'none' }}
                        onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLDivElement).style.background = '#f3f4f6' }}
                        onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = isActive ? '#f0f5ff' : 'transparent' }}>
                        <span style={{ color: isActive ? '#0747bd' : '#0747bdaa', fontSize: 11 }}>◈</span>
                        <span style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.viewcaption}</span>
                        <span onClick={e => { e.stopPropagation(); closeTab(vid) }}
                          style={{ width: 15, height: 15, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#9ca3af', flexShrink: 0, lineHeight: 1 }}
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#e5e7eb'; (e.currentTarget as HTMLElement).style.color = '#374151' }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; (e.currentTarget as HTMLElement).style.color = '#9ca3af' }}>
                          ✕
                        </span>
                      </div>
                    )
                  })
              }
            </div>
          </div>
        )}

        {/* ── Tab contents — render all, show only active (preserves state) */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
          {openTabIds.length === 0 ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#9ca3af' }}>
              <div style={{ fontSize: 36 }}>◈</div>
              <div style={{ fontSize: 13 }}>Select a cView from the sidebar</div>
            </div>
          ) : (
            openTabIds.map(vid => {
              const v = viewMap.get(vid)
              if (!v || !app) return null
              return (
                <CViewTab key={vid} view={v} app={app} isActive={activeTabId === vid} />
              )
            })
          )}
        </div>
      </div>

      <style>{`@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}@keyframes progress{0%{left:-40%;width:40%}60%{left:60%;width:40%}100%{left:100%;width:40%}}.react-grid-layout{background:transparent!important;background-image:none!important}.react-grid-layout>.react-grid-item{box-shadow:none}.react-grid-item.rgl-filter-dd{overflow:visible!important}.react-grid-item.rgl-ct-kpi{height:auto!important;min-height:0!important;overflow:hidden!important;transition:none!important}.react-grid-item.react-grid-placeholder{background:#0747bd!important;opacity:.15;border-radius:6px}`}</style>
    </div>
  )
function migrateViewContainers(v: any): any {
  if (!v?.viewconfig?.sheets?.length || !v?.viewconfig?.containers?.length) return v
  const legacyCts = v.viewconfig.containers
  const newSheets = v.viewconfig.sheets.map((s: any) => {
    const newCts = (s.containers || []).map((sCt: any) => {
      const legCt = legacyCts.find((lc2: any) => lc2.id === sCt.id)
      if (!legCt) return sCt
      const newRows = sCt.rows.map((sRow: any) => {
        if (sRow.panels.length > 0) return sRow
        const legRow = legCt.rows.find((lr: any) => lr.id === sRow.id)
        return legRow?.panels.length ? { ...sRow, panels: legRow.panels } : sRow
      })
      const sheetRowIds = new Set(sCt.rows.map((r: any) => r.id))
      const extraRows = legCt.rows.filter((lr: any) => !sheetRowIds.has(lr.id))
      return { ...sCt, rows: [...newRows, ...extraRows] }
    })
    const sheetCtIds = new Set((s.containers || []).map((c: any) => c.id))
    const extraCts = legacyCts.filter((lc2: any) => !sheetCtIds.has(lc2.id))
    return { ...s, containers: [...newCts, ...extraCts] }
  })
  return { ...v, viewconfig: { ...v.viewconfig, sheets: newSheets } }
}

}
// ══════════════════════════════════════════════════════════════════════════════
// CViewPreview — show a cView that is not saved yet (AI Agent → Dashboard → Preview).
// Runs the real viewer on the given view object under a throw-away viewid, and removes
// that viewid's cached rows / layout from localStorage when the preview closes.
// ══════════════════════════════════════════════════════════════════════════════
export function CViewPreview({ view }: { view: CView }) {
  const { app } = useAuthStore()
  const [pv] = useState<CView>(() => ({ ...view, viewid: `__aipreview_${Date.now().toString(36)}` }))
  useEffect(() => () => {
    try { for (const k of Object.keys(localStorage)) if (k.endsWith(pv.viewid)) localStorage.removeItem(k) } catch { /* private mode */ }
  }, [pv.viewid])
  if (!app) return null
  return <CViewTab view={pv} app={app} isActive />
}
