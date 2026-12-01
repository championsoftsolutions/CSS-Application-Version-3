/**
 * pages/c

 * QlikView-style analytics: filters, charts, click-drill-down
 *
 * FIX: All sub-components (FilterBar, Panel, Sidebar, Modals, DesignerPanel)
 * are defined OUTSIDE CViewPage so React never remounts them on state change.
 * This fixes the "input loses focus after 1 char" problem.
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
import ScriptEditor, { parseScriptBlocks } from './ScriptEditor'
import { useAuthStore } from '../../store/auth'
import { getCViews, saveCView, deleteCView, runCViewSQL } from '../../api'
import MonacoEditor from '@monaco-editor/react'
import toast from 'react-hot-toast'
import { useEditLock, EditLockBanner } from '../../hooks/useEditLock'
import { downloadPacked, unpackText, pickFileText } from '../../utils/cssPack'
import {
  BarChart, Bar, LineChart, Line, AreaChart, Area,
  PieChart, Pie, Cell, ScatterChart, Scatter,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, Treemap,
  ReferenceLine,
} from 'recharts'

// ── Types ──────────────────────────────────────────────────────────────────────

type FilterType = 'select' | 'multiselect' | 'date' | 'daterange' | 'text' | 'number' | 'listbox'
type PanelType  = 'kpi' | 'kpi-multi' | 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'table' | 'table-custom' | 'scatter' | 'treemap' | 'text' | 'plain'

interface CTableColumn {
  header: string          // column header label
  fields: string[]        // one or more field names stacked vertically
  width?: number          // flex width
  badge?: boolean         // render as colored badge (for status)
  badgeColors?: Record<string, string>  // value → color map
  badgeOrder?: string[]  // display order of badge values
  align?: 'left' | 'center' | 'right'
  badgeColor?: string    // one badge colour for every value (used when no value colour matches)
  image?: boolean        // render the (first) field as an image
  imageSize?: number     // image box in px (default 40)
  imageRound?: boolean   // round (avatar) instead of rounded square
}

// ── Custom Table image column ────────────────────────────────────────────────
// The field holds an image path (/api/app-users/<app>/screen/.../x.jpg), a full URL or a
// data: URL; several paths separated by , ; or new line show side by side.
function cImageSrcs(v: string): string[] {
  const s = String(v ?? '').trim()
  if (!s) return []
  if (s.startsWith('data:')) return [s]
  return s.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean)
    .map(x => (/^(https?:|\/|blob:)/i.test(x) ? x : /^[A-Za-z0-9+/=]{100,}$/.test(x) ? `data:image/png;base64,${x}` : x))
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
          onClick={e => { e.stopPropagation(); if ((e.currentTarget as HTMLImageElement).getAttribute('src')) window.open(src, '_blank', 'noopener') }}
          onError={e => { const el = e.currentTarget as HTMLImageElement; el.onerror = null; el.removeAttribute('src'); el.alt = '📷'; el.title = 'Image not found'; el.style.cursor = 'default'; el.style.fontSize = Math.round(px / 2.6) + 'px'; el.style.textAlign = 'center'; el.style.lineHeight = px + 'px'; el.style.borderStyle = 'dashed' }}
          style={{ width:px, height:px, objectFit:'cover', borderRadius: round ? '50%' : 6,
            border:'1px solid #e5e7eb', background:'#f9fafb', cursor:'zoom-in', display:'block' }} />
      ))}
    </div>
  )
}

interface CFilter {
  id: string; label: string; type: FilterType; sql: string
  paramName: string; defaultAll: boolean; width: number
  value: any; options: { value: string; label: string }[]
  defaultPreset?: string      // daterange default preset key (e.g. 'thisYear', 'currentFY', etc.)
  linkedColFilter?: string   // paramName of another filter whose value = column name to filter on
  listboxWidth?: number      // px width for listbox type (default 180)
  listboxHeight?: number     // px height for listbox type (default 200)
  listboxBg?: string         // body background (default #1a1a2e)
  listboxTextColor?: string  // unselected item text (default #d1d5db)
  listboxHeaderBg?: string   // header background (default #2d2d44)
  listboxHeaderColor?: string // header text color (default #e8e8e8)
  listboxSelBg?: string      // selected item background (default #0747bd)
  listboxSelColor?: string   // selected item text color (default #ffffff)
  listboxColumns?: number    // columns for grid layout (default 1 = vertical list)
  listboxRow?: number        // row group (default 1) — listboxes with same row render together
  listboxFlex?: number       // flex-grow (0=fixed width, 1=stretch to fill row)
  listboxCol?: number        // column group (default 0 = no column grouping, 1/2/3... = column index)
  listboxDirection?: 'row' | 'column'  // grid fill direction (default: row)
  listboxOrderBy?: 'asc' | 'desc' | 'selected-first' | 'custom'
  listboxOrderValues?: string
  listboxDragSelect?: boolean  // drag to multi-select a range of values (default false)
  x?: number; y?: number; w?: number; h?: number
}

interface CMetric {
  label: string
  valueCol: string
  totalCol?: string
  aggType?: 'sum' | 'count' | 'avg' | 'max' | 'min' | '%' | 'expr'
  decimals?: number
  expr?: string
  filterExpr?: string
  panelExpr?: string   // cross-panel expr: (planqty/totalplanqty)*100
}

interface CActionConfig {
  actionName: string
  actionFieldType?: string
  action: string
}

interface CPanel {
  id: string; title: string; type: PanelType; span: number; sql: string
  labelCol: string; valueCol: string; value2Col?: string
  color?: string; colors?: string[]
  prefix?: string; suffix?: string; subLabel?: string
  staticHtml?: string; tableColumns?: string[]
  customColumns?: CTableColumn[]   // for table-custom panel
  colResize?: boolean              // table-custom: users may drag column edges (default on; false = off)
  pageSize?: number                // rows per page
  groupBy?: string[]               // columns to group by (hierarchical)
  groupMeta?: {
    template?: string
    badgeCounts?: string
    badgeOrder?: string[]
    badgeCountOnly?: boolean   // show only count number, no status label
  }[]
  sortBy?: { col: string; dir: 'asc'|'desc' }[]   // sort detail rows
  tableHeaderBg?: string
  tableHeaderColor?: string
  tableGroupBg?: string[]
  tableGroupColor?: string[]
  tableBodyBg?: string
  tableAltBg?: string
  tableBodyColor?: string
  tableRowBorder?: string
  tableCellBorder?: string   // cell right border color
  clickFilter?: string
  clickFilterTarget?: string  // filter listbox paramName to update (if different from clickFilter)
  clickFilterValue?: string   // row column to use as filter value (if different from labelCol)
  headerColor?: string
  headerTextColor?: string   // kpi-multi header text color
  bodyBg?: string
  bodyColor?: string
  numFormat?: 'auto' | 'full' | 'K' | 'L' | 'Cr'
  metrics?: CMetric[]
  filterExpr?: string   // KPI WHERE condition
  decimals?: number      // KPI decimal places
  titleAlign?: 'left' | 'center' | 'right'
  border?: string         // CSS border e.g. '2px solid #0747bd'
  borderRadius?: number    // override border radius (px)
  clickAction?: string   // e.g. setFilter('status','EARLY') or setFilter('buyer','HUBLOT')
  plainFontSize?: number    // plain text font size (px)
  plainFontWeight?: 'normal' | 'bold' | '600' | '700' | '800'
  plainLineHeight?: number
  aggType?: 'sum' | 'count' | 'avg' | 'min' | 'max'  // aggregation for chart value column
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
  barSort?: 'default' | 'asc' | 'desc' | 'selected-first' | 'custom'  // bar sort order
  legendPosition?: 'bottom' | 'right' | 'top'
  labelPosition?: 'top' | 'inside'
  labelOrientation?: 'horizontal' | 'vertical'  // only when inside
  labelColor?: string
  seriesCol?: string   // column to pivot into series (e.g. 'status')
  seriesValues?: string[] // which values to show (e.g. ['EARLY','ONTIME','DUE'])
  seriesSort?: 'default' | 'asc' | 'desc' | 'selected-first' | 'custom'
  labelColors?: Record<string, string>
  series?: { key: string; color?: string; name?: string }[]
  dataSource?: 'Dataset' | 'SQL'  // default 'Dataset' — hides SQL editor when Dataset
  multiSelect?: boolean              // true = clickFilter multi-select; false = clickAction single-select
  expr?: string            // JS expression evaluated after all panels: (planqty/totalplanqty)*100
  name?: string            // unique key for scope lookup in expr: planned, early, ontime...
  cyclicDims?: string[]         // QlikView-style cyclic group: list of dimension columns to cycle through
  cyclicDimCaptions?: string[]  // display label for each cyclic dim tab (falls back to column name)
  cyclicDimColors?: string[]    // active-tab highlight color per cyclic dim
  x?: number; y?: number; w?: number; h?: number
  // Comment column
  commentCol?: boolean
  commentPopupTitle?: string
  commentRowDisplay?: string[]
  commentActions?: CActionConfig[]
}

interface CRow { id:string; cols:number; gap:number; panels:CPanel[]; rowHeight?:number }
interface CContainerTab { id: string; label: string; rows: CRow[] }
interface CContainer { id:string; title?:string; titleColor?:string; titleBg?:string; titleSize?:number; titleWeight?:number|string; titleAlign?:'left'|'center'|'right'; background?:string; padding?:number; gap?:number; borderRadius?:number; border?:string; boxShadow?:string; rows:CRow[]; tabs?:CContainerTab[]; x?:number; y?:number; w?:number; h?:number; defaultCollapsed?:boolean; collapsible?:boolean }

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
    sheets?: CSheet[]
  }
}

// ── Constants ──────────────────────────────────────────────────────────────────

const PANEL_TYPES: { type: PanelType; label: string; icon: string }[] = [
  { type:'kpi',       label:'KPI Card',      icon:'▣' },
  { type:'kpi-multi', label:'KPI Multi Card', icon:'▦▣' },
  { type:'bar',       label:'Bar Chart',     icon:'▦' },
  { type:'hbar',      label:'H-Bar',         icon:'▤' },
  { type:'line',      label:'Line Chart',    icon:'∿' },
  { type:'area',      label:'Area Chart',    icon:'◬' },
  { type:'pie',       label:'Pie Chart',     icon:'◕' },
  { type:'donut',     label:'Donut',         icon:'◎' },
  { type:'table',     label:'Table',         icon:'⊞' },
  { type:'table-custom', label:'Custom Table',   icon:'⊟' },
  { type:'scatter',   label:'Scatter',       icon:'⋮' },
  { type:'treemap',   label:'Treemap',       icon:'⊡' },
  { type:'text',      label:'Text/HTML',     icon:'T' },
  { type:'plain',     label:'Plain Text',    icon:'Aa' },
]
const FILTER_TYPES: { type: FilterType; label: string }[] = [
  { type:'select',      label:'Dropdown' },
  { type:'multiselect', label:'Multi-Select' },
  { type:'listbox',     label:'Listbox' },
  { type:'date',        label:'Date Picker' },
  { type:'daterange',   label:'Date Range' },
  { type:'text',        label:'Text Search' },
  { type:'number',      label:'Number' },
]
const COLORS = ['#0747bd','#22c55e','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#f97316','#ec4899','#14b8a6','#a3e635']
const uid = () => Math.random().toString(36).slice(2, 9)
const defaultFilter = (): CFilter => ({ id:uid(), label:'Filter', type:'select', sql:'', paramName:'param1', defaultAll:true, width:2, value:null, options:[], listboxWidth:180, listboxHeight:200 })
const defaultPanel  = (type: PanelType): CPanel => ({ id:uid(), title:'New Panel', type, span:4, sql:'', labelCol:'label', valueCol:'value', color:COLORS[0] })
const defaultRow       = (): CRow       => ({ id:uid(), cols:12, gap:16, panels:[] })
const defaultContainer = (): CContainer => ({ id:uid(), title:'Container', rows:[defaultRow()], w:6, h:8 })
const defaultView      = (): CView      => ({ viewid:uid(), viewname:'new_view', viewcaption:'New cView', viewconfig:{ filters:[], panels:[], cols:12, gap:16, containers:[] } })


  // Migrate legacy view: panels saved to viewconfig.containers instead of sheet.containers
  const migrateViewContainers = (v: CView): CView => {
    if (!v.viewconfig.sheets?.length || !v.viewconfig.containers?.length) return v
    const legacyContainers = v.viewconfig.containers
    const newSheets = v.viewconfig.sheets.map((s, sIdx) => {
      const newContainers = (s.containers || []).map(sCt => {
        const legacyCt = legacyContainers.find(lc => lc.id === sCt.id)
        if (!legacyCt) return sCt
        // Merge rows: if sheet row has no panels but legacy row has panels, copy them over
        const newRows = sCt.rows.map(sRow => {
          if (sRow.panels.length > 0) return sRow  // sheet already has panels, keep them
          const legacyRow = legacyCt.rows.find(lr => lr.id === sRow.id)
          if (legacyRow?.panels.length) return { ...sRow, panels: legacyRow.panels }
          return sRow
        })
        // Also add any legacy rows not present in sheet container
        const sheetRowIds = new Set(sCt.rows.map(r => r.id))
        const extraRows = legacyCt.rows.filter(lr => !sheetRowIds.has(lr.id))
        return { ...sCt, rows: [...newRows, ...extraRows] }
      })
      // Also add any legacy containers not present in this sheet
      // only onto the FIRST sheet — adding every unmatched legacy container to every sheet
      // showed a sheet-1 container on all sheets (and the next Save kept the copies)
      const allSheetCtIds = new Set((v.viewconfig.sheets || []).flatMap(s2 => (s2.containers || []).map(c => c.id)))
      const extraCts = sIdx === 0 ? legacyContainers.filter(lc => !allSheetCtIds.has(lc.id)) : []
      return { ...s, containers: [...newContainers, ...extraCts] }
    })
    // the legacy list is merged now — keeping it re-ran this merge on every load
    return { ...v, viewconfig: { ...v.viewconfig, sheets: newSheets, containers: [] } }
  }

// ── FitText — a KPI number that shrinks to fit its card (same as css-app) ─────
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

function fmtNum(n: any, prefix='', suffix='', format: 'auto'|'full'|'K'|'L'|'Cr' = 'auto', decimals?: number): string {
  const v = parseFloat(n)
  if (isNaN(v)) return String(n ?? '')
  const abs = Math.abs(v)
  const d = (n: number, def: number) => decimals !== undefined ? decimals : def
  let s: string
  if (format === 'full')    s = v.toLocaleString('en-IN', { minimumFractionDigits: decimals??0, maximumFractionDigits: decimals??2 })
  else if (format === 'K')  s = (v/1e3).toFixed(d(v,2))+'K'
  else if (format === 'L')  s = (v/1e5).toFixed(d(v,2))+'L'
  else if (format === 'Cr') s = (v/1e7).toFixed(d(v,2))+'Cr'
  else s = abs>=1e7 ? (v/1e7).toFixed(d(v,2))+'Cr' : abs>=1e5 ? (v/1e5).toFixed(d(v,2))+'L' : abs>=1e3 ? (v/1e3).toFixed(d(v,1))+'K' : v.toFixed(d(v,abs<10?2:0))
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

// ── Shared styles ──────────────────────────────────────────────────────────────

const SS = {
  btn: (active?: boolean): React.CSSProperties => ({
    padding:'6px 14px', borderRadius:7, border:`1px solid ${active ? '#0747bd' : '#e5e7eb'}`,
    background: active ? '#0747bd' : '#fff', color: active ? '#fff' : '#374151',
    fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:"'Outfit', sans-serif",
  }),
  card: { background:'#fff', borderRadius:10, border:'1px solid #e5e7eb', padding:16, boxSizing:'border-box' as const },
  label: { fontSize:11, fontWeight:600, color:'#6b7280', textTransform:'uppercase' as const, letterSpacing:'0.06em', marginBottom:4, display:'block' },
  input: { width:'100%', padding:'7px 10px', border:'1px solid #d1d5db', borderRadius:6, fontSize:13, outline:'none', boxSizing:'border-box' as const, fontFamily:"'Outfit', sans-serif", background:'#fff', color:'#111827' },
  inputDark: { width:'100%', padding:'10px 12px', border:'1px solid #d1d5db', borderRadius:8, fontSize:13, outline:'none', boxSizing:'border-box' as const, fontFamily:"'Outfit', sans-serif", background:'#fff', color:'#111827' },
}

// ── kpi-multi helpers (outside PanelCard to keep it pure) ─────────────────────

function filterRows(rows: any[], filterExpr?: string): any[] {
  if (!filterExpr?.trim()) return rows
  const stripQ = (v: string) => v.trim().replace(/^['"]|['"]$/g, '').trim()
  const evalCond = (c: string, row: any): boolean => {
    c = c.trim(); if (!c) return true
    const rv = (col: string) => String(row[col.toLowerCase()] ?? row[col.toUpperCase()] ?? '')
    const eqM = c.match(/^(\w+)\s*=\s*(.+)$/)
    if (eqM) return rv(eqM[1]).toLowerCase() === stripQ(eqM[2]).toLowerCase()
    const neM = c.match(/^(\w+)\s*!=\s*(.+)$/)
    if (neM) return rv(neM[1]).toLowerCase() !== stripQ(neM[2]).toLowerCase()
    const geM = c.match(/^(\w+)\s*>=\s*([\d.]+)$/)
    if (geM) return parseFloat(rv(geM[1])||'0') >= parseFloat(geM[2])
    const leM = c.match(/^(\w+)\s*<=\s*([\d.]+)$/)
    if (leM) return parseFloat(rv(leM[1])||'0') <= parseFloat(leM[2])
    const gtM = c.match(/^(\w+)\s*>\s*([\d.]+)$/)
    if (gtM) return parseFloat(rv(gtM[1])||'0') > parseFloat(gtM[2])
    const ltM = c.match(/^(\w+)\s*<\s*([\d.]+)$/)
    if (ltM) return parseFloat(rv(ltM[1])||'0') < parseFloat(ltM[2])
    const liM = c.match(/^(\w+)\s+contains\s+(.+)$/i)
    if (liM) return rv(liM[1]).toLowerCase().includes(stripQ(liM[2]).toLowerCase())
    return true
  }
  try {
    return rows.filter(row => {
      const orGroups = filterExpr.split(/\bOR\b/i)
      return orGroups.some(og => og.split(/\bAND\b/i).every(cond => evalCond(cond, row)))
    })
  } catch { return rows }
}

// null / '' → NaN so avg/min/max skip missing values (`?? 0` counted them as 0)
function numOrNaN(v: any): number {
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return NaN
  if (typeof v === 'number') return v
  const t = String(v).trim()
  return parseFloat(/^-?[\d,]+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t)   // "1,234.50" → 1234.5
}

/** scope keys from titles / columns: "2024_target" or `case` is not a valid parameter name and
 *  made new Function() throw for EVERY formula panel — such keys are left out */
const CV_RESERVED = new Set(('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval undefined NaN Infinity').split(' '))
function cvSafeScope(scope: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(scope || {})) if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !CV_RESERVED.has(k)) out[k] = v
  return out
}

/** runtime-only data never goes into the saved viewconfig: _panelScope (global values), the
 *  filter options computed from the loaded rows, and series computed from a seriesCol /
 *  cyclic dim (they held only the series visible under the current filter) */
function stripCViewRuntime(cfg: any): any {
  const c = JSON.parse(JSON.stringify(cfg ?? {}))
  const walk = (o: any) => {
    if (!o || typeof o !== 'object') return
    if (Array.isArray(o)) { o.forEach(walk); return }
    if ('_panelScope' in o) delete o._panelScope
    if (o.labelCol !== undefined && (o.seriesCol || o.cyclicDims?.length) && Array.isArray(o.series)) delete o.series
    for (const k of Object.keys(o)) walk(o[k])
  }
  walk(c)
  const clearOpts = (fs: any[]) => (fs || []).forEach((f: any) => { if (f && f.paramName) f.options = [] })
  clearOpts(c.filters); (c.sheets || []).forEach((s: any) => clearOpts(s.filters))
  return c
}

/** a DB date ("2026-03-31T18:30:00.000Z" for 1 Apr IST) as the LOCAL calendar day — slice(0,10)
 *  took the UTC day, so date / range filters missed rows */
function cvDay(raw: any): string {
  const d = raw instanceof Date ? raw : (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw) ? new Date(raw) : null)
  if (!d || isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** scalar filter values for the :name / {{name}} tokens the SQL actually uses */
function cvSqlParams(sql: string, fv: Record<string, any> | undefined): Record<string, any> {
  const out: Record<string, any> = {}
  if (!fv) return out
  const used = new Set<string>()
  for (const m of String(sql || '').matchAll(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}|(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) used.add(m[1] || m[2])
  for (const [k, v] of Object.entries(fv)) {
    const key = k.replace(/^:/, '')
    if (!used.has(key) || v === null || v === undefined || Array.isArray(v)) continue
    out[key] = v
  }
  return out
}

function computeMetric(m: CMetric, rows: any[], allPanelValues: Record<string,number> = {}): number {
  // Cross-panel expression: (planqty/totalplanqty)*100
  if (m.panelExpr?.trim()) {
    try {
      const safe = cvSafeScope(allPanelValues)
      const keys = Object.keys(safe)
      const vals = keys.map(k => safe[k])
      // eslint-disable-next-line no-new-func
      const result = new Function(...keys, `"use strict"; try { return (${m.panelExpr}) } catch(e) { return 0 }`)(...vals)
      return isFinite(Number(result)) ? Number(result) : 0
    } catch { return 0 }
  }
  const filteredRows = filterRows(rows, m.filterExpr)
  if (m.aggType === 'expr' && m.expr) {
    try {
      const sums: Record<string,number> = {}
      for (const r of filteredRows) {
        for (const col of Object.keys(r)) {
          const v = parseFloat(String(r[col] ?? 0))
          if (!isNaN(v)) sums[col] = (sums[col]||0)+v
        }
      }
      const js = m.expr.replace(/\{(\w+)\}/g, (_,c) => String(sums[c.toLowerCase()]||0))
      // eslint-disable-next-line no-new-func
      const result = new Function('return (' + js + ')')()
      return isFinite(result) ? result : 0
    } catch { return 0 }
  }
  if (m.aggType === 'count') return filteredRows.length
  const col = (m.valueCol||'').toLowerCase()
  if (!col) return 0
  const vals = filteredRows.map(r => numOrNaN(r[col] ?? r[col.toUpperCase()])).filter(v => !isNaN(v))
  if (!vals.length) return 0
  switch (m.aggType) {
    case 'avg':   return vals.reduce((a,b) => a+b, 0) / vals.length
    case 'max':   return Math.max(...vals)
    case 'min':   return Math.min(...vals)
    case '%':     return vals.reduce((a,b) => a+b, 0)
    default:      return vals.reduce((a,b) => a+b, 0)
  }
}

function formatMetricVal(val: number, m: CMetric, panel: CPanel): string {
  const dec = m.decimals
  const fmt = panel.numFormat || 'auto'
  if (m.aggType === '%') {
    return (dec !== undefined ? val.toFixed(dec) : val.toFixed(1)) + '%'
  }
  if (fmt === 'full' || fmt === 'auto') {
    const opts: Intl.NumberFormatOptions = dec !== undefined
      ? { minimumFractionDigits: dec, maximumFractionDigits: dec }
      : { maximumFractionDigits: 2 }
    return (panel.prefix||'') + val.toLocaleString('en-IN', opts) + (panel.suffix||'')
  }
  const divisor = fmt === 'K' ? 1e3 : fmt === 'L' ? 1e5 : 1e7
  const divided = val / divisor
  const formatted = dec !== undefined ? divided.toFixed(dec) : divided.toFixed(2)
  return (panel.prefix||'') + formatted + fmt + (panel.suffix||'')
}

function computePctBadge(m: CMetric, data: any[]): string | null {
  if (m.aggType === '%' || m.aggType === 'expr' || !m.totalCol || m.totalCol === '__expr__') return null
  // numerator: apply metric's own filterExpr
  const numRows  = filterRows(data, m.filterExpr)
  const tc = m.totalCol
  // denominator: use ALL data (no filterExpr) — so EARLY% = EARLY/PLANNED
  let tot = 0
  if (tc.includes('{')) {
    try {
      const sums: Record<string,number> = {}
      for (const r of data) {  // all rows — no filterExpr
        for (const col of Object.keys(r)) {
          const v = parseFloat(String(r[col]??0))
          if (!isNaN(v)) sums[col] = (sums[col]||0)+v
        }
      }
      const js = tc.replace(/\{(\w+)\}/g, (_,c) => String(sums[c.toLowerCase()]||0))
      // eslint-disable-next-line no-new-func
      tot = new Function('return (' + js + ')')() || 0
    } catch { tot = 0 }
  } else if (tc === '__count__') {
    tot = data.length  // total count of all rows
  } else {
    // tc is a column name — sum from ALL rows (no filterExpr)
    const _tcl = tc.toLowerCase()   // row keys are lowercased — an uppercase totalCol summed to 0
    const totVals = data.map(r => numOrNaN(r[_tcl] ?? r[tc])).filter(v=>!isNaN(v))
    tot = totVals.reduce((s,v)=>s+v,0)
  }
  // numerator: filtered rows value
  const col = (m.valueCol || '').toLowerCase()  // row keys are lowercased (see total above)
  const agg = m.aggType || 'sum'
  let num = 0
  if (agg === 'count') {
    num = numRows.length
  } else {
    const numVals = numRows.map(r => numOrNaN(r[col] ?? r[m.valueCol])).filter(v=>!isNaN(v))
    num = numVals.reduce((s,v)=>s+v,0)
  }
  return tot ? (num/tot*100).toFixed(1)+'%' : '0%'
}

// ══════════════════════════════════════════════════════════════════════════════
// Sub-components — defined OUTSIDE main component (no remount on state change)
// ══════════════════════════════════════════════════════════════════════════════

// ── Sidebar ────────────────────────────────────────────────────────────────────
interface SidebarProps { views: CView[]; activeId: string|null; loading: boolean; open: boolean; onToggle:()=>void; onSelect:(v:CView)=>void; onNew:()=>void }
const Sidebar = memo(({ views, activeId, loading, open, onToggle, onSelect, onNew }: SidebarProps) => (
  <div style={{ width: open ? 220 : 36, minWidth: open ? 220 : 36, background:'#fff', borderRight:'1px solid #e5e7eb', display:'flex', flexDirection:'column', overflow:'hidden', transition:'width .2s, min-width .2s', flexShrink:0 }}>
    <div style={{ padding:'10px 8px', borderBottom:'1px solid #e5e7eb', display:'flex', alignItems:'center', justifyContent:'space-between', gap:6 }}>
      <button onClick={onToggle} title={open ? 'Collapse sidebar' : 'Expand sidebar'}
        style={{ background:'none', border:'none', cursor:'pointer', color:'#6b7280', fontSize:16, padding:'0 2px', flexShrink:0, lineHeight:1 }}>
        {open ? '◀' : '▶'}
      </button>
      {open && <span style={{ fontSize:12, fontWeight:700, color:'#374151', flex:1 }}>cViews</span>}
      {open && <button onClick={onNew} style={{ ...SS.btn(), padding:'4px 10px', fontSize:11 }}>+ New</button>}
    </div>
    {open && (
      <div style={{ flex:1, overflowY:'auto' }}>
        {loading && <div style={{ padding:16, fontSize:12, color:'#9ca3af' }}>Loading…</div>}
        {views.map(v => (
          <div key={v.viewid} onClick={() => onSelect(v)} style={{
            padding:'10px 14px', cursor:'pointer', fontSize:13, borderBottom:'1px solid #f3f4f6',
            background: activeId===v.viewid ? '#eff6ff' : 'transparent',
            color:      activeId===v.viewid ? '#0747bd' : '#374151',
            borderLeft: activeId===v.viewid ? '3px solid #0747bd' : '3px solid transparent',
            fontWeight: activeId===v.viewid ? 600 : 400,
          }}>
            <div>{v.viewcaption}</div>
            <div style={{ fontSize:11, color:'#9ca3af', fontFamily:"'JetBrains Mono', monospace", marginTop:2 }}>{v.viewname}</div>
          </div>
        ))}
      </div>
    )}
  </div>
))

// ── Panel ──────────────────────────────────────────────────────────────────────
interface PanelProps { panel:CPanel; data:any[]; loading:boolean; mode:string; clickFilters:Record<string,any>; filterValues?:Record<string,any>; onEdit:(p:CPanel)=>void; onChartClick:(p:CPanel,e:any)=>void; onCardClick:(p:CPanel)=>void; inContainer?:boolean; panelHeight?:number }
const PanelCard = memo(({ panel, data, loading, mode, clickFilters, onEdit, onChartClick, onCardClick, inContainer=false, panelHeight }: PanelProps) => {
  const lc = panel.labelCol?.toLowerCase() || 'label'
  const vc = panel.valueCol?.toLowerCase()  || 'value'
  const color       = panel.color || COLORS[0]
  const panelColors = panel.colors?.length ? panel.colors : COLORS
  const isClicked   = panel.clickFilter && clickFilters[panel.clickFilter] !== undefined
  const isCardActive = !!clickFilters['__cardActive']
  const onClick     = (entry: any) => onChartClick(panel, entry)

  const TreemapCell = (props: any) => {
    const { x, y, width, height, name, index } = props
    return (
      <g>
        <rect x={x} y={y} width={width} height={height} fill={panelColors[(index||0)%panelColors.length]} stroke="#fff" strokeWidth={2} rx={4} />
        {width>40 && height>25 && <text x={x+width/2} y={y+height/2} textAnchor="middle" fill="#fff" fontSize={11} fontWeight={600}>{name}</text>}
      </g>
    )
  }

  const ChartContent = () => {
    if (loading) return <div style={{ height:200, display:'flex', alignItems:'center', justifyContent:'center', color:'#9ca3af', fontSize:13 }}>Loading…</div>

    if (panel.type==='kpi') {
      const hdrColor   = panel.headerColor
      const hasHeader  = !!hdrColor
      const align      = panel.titleAlign || 'center'
      const valueColor = panel.bodyColor || color
      const isActive   = isCardActive
      const metrics    = panel.metrics
      return (
        <div style={{ borderRadius:10, overflow:'hidden', cursor:panel.clickAction?'pointer':'default',
          boxShadow: isActive ? '0 0 0 3px #fff, 0 0 0 5px '+(hdrColor||color) : 'none', transition:'box-shadow .15s', margin: inContainer ? 0 : '-16px', height: inContainer ? '100%' : undefined, boxSizing:'border-box' as const }}
          onClick={() => panel.clickAction && onCardClick(panel)}>
          {hasHeader && (
            <div style={{ background:hdrColor, padding:'8px 16px', textAlign: align as any,
              color: panel.headerTextColor||'#fff', fontWeight:800, fontSize:13,
              letterSpacing:'0.08em', textTransform:'uppercase' as const, fontFamily:"'Outfit', sans-serif" }}>
              {panel.title}
              {panel.clickAction && <span style={{ fontSize:10, marginLeft:6, opacity:0.7 }}>▶</span>}
            </div>
          )}
          <div style={{ padding:'16px', background: panel.bodyBg||'#fff', textAlign: align as any,
            display:'flex', flexDirection:'column', justifyContent:'center', height: metrics?.length ? 'auto' : undefined }}>
            {metrics?.length ? (
              <>
              {metrics.map((m, mi) => {
                const mval = computeMetric(m, data, (panel as any)._panelScope||{})
                return (
                  <FitText key={mi} size={28} style={{ fontWeight:800, color: valueColor,
                    fontFamily:"'Outfit', sans-serif", lineHeight:1.1,
                    marginBottom: mi < metrics.length-1 ? 8 : 0 }}>
                    {formatMetricVal(mval, m, panel)}
                  </FitText>
                )
              })}
              {panel.subLabel && <div style={{ fontSize:12, color: panel.bodyColor||'#9ca3af', marginTop:6, opacity:0.75 }}>{panel.subLabel}</div>}
              </>
            ) : (
              <>
                <FitText size={36} style={{ fontWeight:800, color: valueColor, fontFamily:"'Outfit', sans-serif", lineHeight:1 }}>
                  {fmtNum((data[0]||{})[vc] ?? 0, panel.prefix||'', panel.suffix||'', panel.numFormat||'auto', panel.decimals)}
                </FitText>
                {panel.subLabel && <div style={{ fontSize:12, color: panel.bodyColor||'#9ca3af', marginTop:6, opacity:0.75 }}>{panel.subLabel}</div>}
                {panel.clickAction && !hasHeader && <div style={{ fontSize:10, color:'#9ca3af', marginTop:4, opacity:0.5 }}>▶ click to filter</div>}
              </>
            )}
          </div>
        </div>
      )
    }

    if (panel.type==='plain') {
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
      const bg     = panel.bodyBg || panel.color || 'transparent'
      const col    = panel.bodyColor || (bg !== 'transparent' ? '#fff' : '#111827')
      const radius = (panel as any).borderRadius ?? (bg !== 'transparent' ? 8 : 0)
      const border = panel.border || (bg !== 'transparent' ? `2px solid ${panel.color || panel.bodyBg}` : 'none')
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

    if (panel.type==='kpi-multi') {
      const metrics  = panel.metrics || [{ label: panel.title, valueCol: vc, aggType: 'sum' as const }]
      const hdrColor = panel.headerColor || color
      const isActive = isCardActive
      return (
        <div style={{ borderRadius:10, overflow:'hidden', cursor: panel.clickAction ? 'pointer' : 'default',
          boxShadow: isActive ? '0 0 0 3px #fff, 0 0 0 5px '+hdrColor : 'none', transition:'box-shadow .15s' }}
          onClick={() => panel.clickAction && onCardClick(panel)}>
          <div style={{ background:hdrColor, padding:'10px 16px', textAlign:'center', color: panel.headerTextColor || '#fff', fontWeight:800, fontSize:14, letterSpacing:'0.08em', textTransform:'uppercase', fontFamily:"'Outfit', sans-serif" }}>
            {panel.title}
            {panel.clickAction && <span style={{ fontSize:10, marginLeft:6, opacity:0.7 }}>▶</span>}
          </div>
          <div style={{ padding:'10px 16px', background: panel.bodyBg || '#fff' }}>
            {metrics.map((m, i) => {
              const val    = computeMetric(m, data, (panel as any)._panelScope || {})
              const badge  = computePctBadge(m, data)
              return (
                <div key={i} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom: i < metrics.length-1 ? 8 : 0 }}>
                  <span style={{ fontSize:11, fontWeight:600, color: panel.bodyColor || '#6b7280', textTransform:'uppercase', letterSpacing:'0.05em' }}>{m.label}</span>
                  <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                    <span style={{ fontSize:15, fontWeight:800, color: panel.bodyColor || '#111827', fontFamily:"'Outfit', sans-serif" }}>
                      {formatMetricVal(val, m, panel)}
                    </span>
                    {badge !== null && <span style={{ fontSize:11, fontWeight:700, color:'#fff', background: parseFloat(badge)>0?'#10b981':'#6b7280', padding:'1px 7px', borderRadius:10, minWidth:44, textAlign:'center' as const }}>{badge}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )
    }

    if (panel.type==='table-custom') {
      if (!panel.customColumns?.length) return (
        <div style={{ padding:20, textAlign:'center', color:'#9ca3af', fontSize:13 }}>
          Configure columns in Edit Panel → Custom Columns
        </div>
      )
      if (panel.groupBy?.length) return <GroupedTable panel={panel} data={data} />
      // Flat table (no grouping)
      const STATUS_COLORS: Record<string,string> = { EARLY:'#22c55e', ONTIME:'#0747bd', 'ON TIME':'#0747bd', DUE:'#f59e0b', DELAY:'#f97316', OVERDUE:'#ef4444', 'OVER DUE':'#ef4444', PLANNED:'#8b5cf6' }
      const pageSize = panel.pageSize || 200
      const renderCell = (row: any, col: CTableColumn) => {
        const vals = col.fields.map(f => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? ''))
        if (col.image) return <CImageCell value={vals[0]} size={col.imageSize} round={col.imageRound} align={col.align} />
        const primary = vals[0]; const secondary = vals.slice(1)
        const bgColor = col.badge ? (col.badgeColors?.[primary] || col.badgeColors?.[primary.toUpperCase()] || col.badgeColor || STATUS_COLORS[primary.toUpperCase()] || '#6b7280') : undefined
        return col.badge ? (
          <span style={{ display:'inline-block', padding:'3px 12px', borderRadius:20, background:bgColor, color:'#fff', fontSize:11, fontWeight:700, whiteSpace:'nowrap' }}>{primary}</span>
        ) : (
          <div>
            <div style={{ fontWeight:500, color:panel.tableBodyColor||'#111827', whiteSpace:'nowrap' }}>{primary}</div>
            {secondary.map((s, si) => s ? <div key={si} style={{ fontSize:11, color:panel.tableBodyColor||'#6b7280', marginTop:1, opacity:0.7 }}>{s}</div> : null)}
          </div>
        )
      }
      return <FlatCustomTable panel={panel} data={data} renderCell={renderCell} inContainer={inContainer} />
    }

    if (panel.type==='table') {
      const cols = panel.tableColumns?.length ? panel.tableColumns : data[0] ? Object.keys(data[0]) : []
      return (
        <div style={{ overflowX:'auto', maxHeight:340 }}>
          <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
            <thead><tr style={{ background:'#f3f4f6' }}>
              {cols.map(c => <th key={c} style={{ padding:'8px 10px', textAlign:'left', fontWeight:700, color:'#374151', borderBottom:'1px solid #e5e7eb', whiteSpace:'nowrap' }}>{c}</th>)}
            </tr></thead>
            <tbody>
              {data.slice(0,500).map((row,i) => (
                <tr key={i} onClick={() => onClick(row)} style={{ background:i%2===0 ? '#fff' : '#f9fafb', cursor:panel.clickFilter ? 'pointer' : 'default' }}>
                  {cols.map(c => <td key={c} style={{ padding:'7px 10px', borderBottom:'1px solid #f3f4f6', color:'#374151' }}>{String(row[c]??'')}</td>)}
                </tr>
              ))}
              {!data.length && <tr><td colSpan={cols.length} style={{ padding:24, textAlign:'center', color:'#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      )
    }

    if (panel.type==='pie' || panel.type==='donut') {
      const showPieLgnd  = panel.showLegend !== false
      const showPieTip   = panel.showTooltip !== false
      const showPieLabel = panel.showBarLabel !== false
      const pieLgnPos    = panel.legendPosition || 'bottom'
      const pieLgnAlign  = pieLgnPos === 'right' ? 'right' : 'center'
      const pieLgnLayout = pieLgnPos === 'right' ? 'vertical' : 'horizontal'
      const pieLgnVAlign = pieLgnPos === 'right' ? 'middle' : pieLgnPos === 'top' ? 'top' : 'bottom'
      const pieH = showPieLabel ? 320 : (showPieLgnd && pieLgnPos !== 'right' ? 280 : 260)
      return (
        <ResponsiveContainer width="100%" height={pieH}>
          <PieChart>
            <Pie data={data} dataKey={vc} nameKey={lc} cx="50%" cy="50%"
              innerRadius={panel.type==='donut' ? (panel.donutInnerRadius ?? '55%') : 0} outerRadius={panel.donutOuterRadius ?? '70%'}
              label={showPieLabel
                ? ({ name, percent, value }:{name:string;percent:number;value:number}) =>
                    `${name} ${fmtNum(value, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)} (${(percent*100).toFixed(0)}%)`
                : false}
              labelLine={showPieLabel}
              onClick={onClick}>
              {data.map((_:any,i:number) => <Cell key={i} fill={panelColors[i%panelColors.length]} />)}
            </Pie>
            {showPieTip && <Tooltip formatter={(v:any)=>fmtNum(v, panel.prefix, panel.suffix, panel.numFormat, panel.decimals)}/>}
            {showPieLgnd && <Legend verticalAlign={pieLgnVAlign} align={pieLgnAlign as any} layout={pieLgnLayout as any} wrapperStyle={{ fontSize:11 }} />}
          </PieChart>
        </ResponsiveContainer>
      )
    }

    if (panel.type==='scatter') return (
      <ResponsiveContainer width="100%" height={260}>
        <ScatterChart><CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey={lc} /><YAxis dataKey={vc} />
          <Tooltip /><Legend />
          <Scatter data={data} fill={color} onClick={onClick} />
        </ScatterChart>
      </ResponsiveContainer>
    )

    if (panel.type==='treemap') {
      const tmData = data.map(r => ({ name:r[lc], size:Number(r[vc]??0) }))
      return (
        <ResponsiveContainer width="100%" height={260}>
          <Treemap data={tmData} dataKey="size" aspectRatio={4/3} stroke="#fff" content={<TreemapCell />} />
        </ResponsiveContainer>
      )
    }

    const isHBar    = panel.type==='hbar'
    const isStacked = panel.barStacked || panel.seriesDisplay === 'stacked'
    const showGrid  = panel.showGrid !== false
    const showLgnd  = panel.showLegend !== false
    const showTip   = panel.showTooltip !== false
    const barSz     = panel.barSize || (isHBar ? 20 : undefined)
    const barMaxSz  = panel.barSize ? undefined : 60
    const barRad    = panel.barRadius ?? 4
    const ChartComp = panel.type==='line' ? LineChart : panel.type==='area' ? AreaChart : BarChart
    const customLegend = showLgnd && !panel.series?.length && (panel.colors?.length || panel.labelColors) ? (
      <div style={{ display:'flex', flexWrap:'wrap', gap:'4px 12px',
        padding: panel.legendPosition === 'right' ? '4px 0 4px 8px' : panel.legendPosition === 'top' ? '4px 4px 8px' : '8px 4px 2px',
        justifyContent: panel.legendPosition === 'right' ? 'flex-start' : 'center',
        flexDirection: panel.legendPosition === 'right' ? 'column' : 'row',
        alignSelf: panel.legendPosition === 'right' ? 'center' : undefined,
        flexShrink: 0, maxWidth: panel.legendPosition === 'right' ? 120 : undefined }}>
        {data.map((row: any, i: number) => {
          const label = String(row[lc] ?? '').trim()
          const barColor = panel.labelColors?.[label] || panel.labelColors?.[label.toUpperCase()] || panelColors[i % panelColors.length]
          return (
            <span key={i} style={{ display:'flex', alignItems:'center', gap:4, fontSize:11, color:'#374151', fontFamily:"'Outfit',sans-serif" }}>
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
    return (
      <>
      <div style={{ display:'flex', flexDirection: legendIsRight && hasVisibleLegend ? 'row' : legendIsTop && hasVisibleLegend ? 'column-reverse' : 'column', flex:1, minHeight:0 }}>
      <div style={{ ...chartBgStyle, flex:1, minWidth:0 }}>
      <ResponsiveContainer width="100%" height={inContainer ? (panelHeight ? Math.max(120, panelHeight - 74) : 250) : chartHeight} minHeight={inContainer ? 120 : 200}>
        <ChartComp data={data} layout={isHBar ? 'vertical' : 'horizontal'} onClick={onClick}>
          {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" strokeOpacity={0.8} />}
          {isHBar
            ? <><YAxis dataKey={lc} type="category" width={120} tick={{ fontSize:11 }} label={panel.yAxisLabel?{value:panel.yAxisLabel,angle:-90,position:'insideLeft',fontSize:11}:undefined} /><XAxis type="number" tick={{ fontSize:11 }} domain={[panel.yAxisMin??'auto',panel.yAxisMax??'auto']} tickFormatter={(v:any) => fmtAxis(v, panel.prefix, panel.suffix, panel.numFormat)} label={panel.xAxisLabel?{value:panel.xAxisLabel,position:'insideBottomRight',offset:0,fontSize:11,fill:'#6b7280'}:undefined} /></>
            : <>{(panel as any).cyclicDims?.length && panel.seriesCol ? (
              // Two-level XAxis: year sub-label per bar + month group header below
              <XAxis dataKey='_xKey' height={52} interval={0}
                tick={(props: any) => {
                  const {x,y,payload} = props
                  const row = data.find((d:any) => d._xKey === payload.value)
                  const sub = row?._subLabel || payload.value
                  const base = row?.[lc] || ''
                  // Check if this is the first bar of a month group
                  const dataIdx = data.findIndex((d:any) => d._xKey === payload.value)
                  const prevRow = dataIdx > 0 ? data[dataIdx-1] : null
                  const isFirstOfGroup = !prevRow || prevRow[lc] !== base
                  return (
                    <g transform={`translate(${x},${y})`}>
                      <text x={0} y={0} dy={14} textAnchor='middle' fill='#374151' fontSize={11}>{sub}</text>
                      {isFirstOfGroup && base && (
                        <text x={0} y={0} dy={30} textAnchor='middle' fill='#6b7280' fontSize={11} fontWeight={600}>{base}</text>
                      )}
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
              <XAxis dataKey={lc} height={30} interval={0} tick={{ fontSize:11 }}
                label={panel.xAxisLabel?{value:panel.xAxisLabel,position:'insideBottomRight',offset:0,fontSize:11,fill:'#6b7280'}:undefined}
              />
            )}
            <YAxis tick={{ fontSize:11 }} domain={[panel.yAxisMin??'auto',panel.yAxisMax??'auto']} tickFormatter={(v:any) => fmtAxis(v, panel.prefix, panel.suffix, panel.numFormat)} label={panel.yAxisLabel?{value:panel.yAxisLabel,angle:-90,position:'insideLeft',fontSize:11}:undefined} /></>}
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
          {showLgnd && !!panel.series?.length && <Legend wrapperStyle={{ fontSize:11, paddingTop:4 }} verticalAlign={legendIsRight ? 'middle' : legendIsTop ? 'top' : 'bottom'} align={legendIsRight ? 'right' : 'center'} layout={legendIsRight ? 'vertical' : 'horizontal'} />}
          {panel.referenceLine !== undefined && <ReferenceLine y={panel.referenceLine} stroke={panel.referenceLineColor||'#ef4444'} strokeDasharray="4 2" label={{value:panel.referenceLineLabel||String(panel.referenceLine),fill:panel.referenceLineColor||'#ef4444',fontSize:10}} />}
          {showLgnd && !panel.series?.length && <Legend verticalAlign={legendIsRight ? 'middle' : legendIsTop ? 'top' : 'bottom'} align={legendIsRight ? 'right' : 'center'} layout={legendIsRight ? 'vertical' : 'horizontal'} wrapperStyle={{ fontSize:11 }} />}
          {panel.type==='line' && <Line type="monotone" dataKey={vc} stroke={color} strokeWidth={2} dot={false} />}
          {panel.type==='area' && <Area type="monotone" dataKey={vc} stroke={color} fill={color+'30'} strokeWidth={2} />}
          {(panel.type==='bar'||panel.type==='hbar') && (panel.series?.length ? (
            panel.series.map((s,si) => (
              <Bar key={s.key} dataKey={s.key} name={s.name||s.key}
                fill={panel.labelColors?.[s.key]||panel.labelColors?.[s.key.toUpperCase()]||s.color||panelColors[si%panelColors.length]}
                stackId={isStacked ? 'stack' : undefined}
                radius={si===panel.series!.length-1 ? [barRad,barRad,0,0] : [0,0,0,0]}
                barSize={barSz} maxBarSize={barMaxSz} cursor={panel.clickFilter?'pointer':'default'}
                label={panel.showBarLabel ? { position: isHBar ? 'right' : (panel.labelPosition==='inside' ? 'center' : 'top'), angle: panel.labelPosition==='inside' && panel.labelOrientation==='vertical' ? -90 : 0, fontSize:11, fill: panel.labelColor||(panel.labelPosition==='inside'?'#fff':'#374151') } : undefined} />
            ))
          ) : (
            <Bar dataKey={vc} fill={color} radius={[barRad,barRad,0,0]} barSize={barSz} maxBarSize={barMaxSz} cursor={panel.clickFilter?'pointer':'default'}
              label={panel.showBarLabel ? { position: isHBar ? 'right' : (panel.labelPosition==='inside' ? 'center' : 'top'), angle: panel.labelPosition==='inside' && panel.labelOrientation==='vertical' ? -90 : 0, fontSize:11, fill: panel.labelColor||(panel.labelPosition==='inside'?'#fff':'#374151'), formatter:(v:any) => fmtNum(v, panel.prefix, panel.suffix, panel.numFormat, panel.decimals) } : undefined}>
              {data.map((row,i) => {
                const label = String(row[lc]??'')
                const baseColor = panel.labelColors?.[label]||panel.labelColors?.[label.toUpperCase()]||(panel.colors?.length?panelColors[i%panelColors.length]:color)
                const selectedVal = panel.clickFilter ? (clickFilters||{})[panel.clickFilter] : undefined
                const isSelected = selectedVal !== undefined && String(selectedVal).toLowerCase()===label.toLowerCase()
                const hasSelection = selectedVal !== undefined
                return <Cell key={i} fill={baseColor} fillOpacity={hasSelection?(isSelected?1:0.25):1} stroke={isSelected?'#fff':'none'} strokeWidth={isSelected?2:0} />
              })}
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

  const isKpiMulti = panel.type === 'kpi-multi'
  const isPlain     = panel.type === 'plain'
  const isGroupedTable = panel.type === 'table-custom' && (panel.groupBy?.length || 0) > 0
  return (
    <div style={{ ...((isPlain || (inContainer && panel.type==='kpi')) ? {} : SS.card), gridColumn: inContainer ? undefined : `span ${panel.span}`, outline: isClicked ? '2px solid #0747bd' : 'none', position:'relative',
      height: inContainer ? undefined : undefined, flex: inContainer ? 1 : undefined, minHeight: inContainer ? 0 : undefined, width: inContainer ? '100%' : undefined, alignSelf: inContainer ? 'stretch' : undefined, display: inContainer ? 'flex' : undefined, flexDirection: inContainer ? 'column' as const : undefined,
      padding: isKpiMulti ? 0 : (isPlain || (inContainer && panel.type === 'kpi')) ? 0 : 16, overflow: (isKpiMulti || (inContainer && panel.type === 'kpi')) ? 'hidden' : 'visible' }}>
      {!isKpiMulti && !isPlain && !(inContainer && panel.type==='kpi') && (
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
          <div style={{ fontSize:13, fontWeight:600, color:'#374151' }}>{panel.title}</div>
          <div style={{ display:'flex', gap:6, alignItems:'center' }}>
            {isClicked && <span style={{ fontSize:11, color:'#0747bd', fontWeight:600 }}>● {clickFilters[panel.clickFilter!]}</span>}
            {(panel as any).cyclicDims?.length > 0 && (() => {
              const cDims: string[] = (panel as any).cyclicDims
              const cCaptions: string[] = (panel as any).cyclicDimCaptions || []
              const cColors: string[] = (panel as any).cyclicDimColors || []
              const cIdx = ((panel as any)._activeDimIdx ?? 0) % cDims.length
              const activeCaption = cCaptions[cIdx] || cDims[cIdx] || ''
              const activeColor = cColors[cIdx] || '#0747bd'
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
            {isGroupedTable && <>
              <button onClick={() => document.dispatchEvent(new CustomEvent(`cview-grp-${panel.id}`, { detail:'expand' }))}
                style={{ padding:'2px 8px', fontSize:11, fontWeight:600, borderRadius:4, border:'1px solid #d1d5db', background:'#f9fafb', color:'#374151', cursor:'pointer' }}>▾ All</button>
              <button onClick={() => document.dispatchEvent(new CustomEvent(`cview-grp-${panel.id}`, { detail:'collapse' }))}
                style={{ padding:'2px 8px', fontSize:11, fontWeight:600, borderRadius:4, border:'1px solid #d1d5db', background:'#f9fafb', color:'#374151', cursor:'pointer' }}>▸ All</button>
            </>}
            {loading && <span style={{ fontSize:11, color:'#9ca3af' }}>↻</span>}
            {mode==='designer' && <button onClick={() => onEdit(panel)} style={{ ...SS.btn(), padding:'3px 8px', fontSize:11 }}>Edit</button>}
          </div>
        </div>
      )}
      {isKpiMulti && mode==='designer' && (
        <button onClick={() => onEdit(panel)} style={{ position:'absolute', top:8, right:8, zIndex:10, ...SS.btn(), padding:'2px 8px', fontSize:10, opacity:0.85 }}>Edit</button>
      )}
      <div style={{ width:'100%' }}><ChartContent /></div>
      <style>{`.react-grid-layout{background:transparent!important;background-image:none!important}.react-grid-item.rgl-filter-dd{overflow:visible!important}.react-grid-item.rgl-ct-kpi{height:auto!important;min-height:0!important;overflow:hidden!important;transition:none!important}.react-grid-item.react-grid-placeholder{background:#0747bd!important;opacity:.15;border-radius:6px}`}</style>
    </div>
  )
})

// ── Container Renderer ────────────────────────────────────────────────────────

// ── ContainerPanel — measures its height and passes px to PanelCard ─────────
const ContainerPanel = ({ panel, panelData, panelLoading, mode, clickFilters, filterValues, cardActive, onEditPanel, onChartClick, onCardClick, activeDimIdx, onCycleDim }: {
  panel: CPanel; panelData: Record<string,any[]>; panelLoading: Record<string,boolean>; mode: string
  clickFilters: Record<string,any>; filterValues: Record<string,any>; cardActive: boolean
  onEditPanel: (p: CPanel) => void; onChartClick: (p: CPanel, e: any) => void; onCardClick: (p: CPanel) => void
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
    <div ref={ref} style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column', width:'100%', alignSelf:'stretch' }}>
      <PanelCard panel={{ ...panel, _activeDimIdx: activeDimIdx, _onCycleDim: (i: number) => onCycleDim(panel.id, i) } as any}
        data={panelData[panel.id]||[]} loading={!!panelLoading[panel.id]}
        mode={mode} clickFilters={{...clickFilters,__cardActive:cardActive}} filterValues={filterValues} inContainer
        panelHeight={ph} onEdit={onEditPanel} onChartClick={onChartClick} onCardClick={onCardClick} />
    </div>
  )
}

interface ContainerRendererProps {
  containers: CContainer[]; panelData: Record<string,any[]>; panelLoading: Record<string,boolean>
  mode: string; filterValues: Record<string,any>; clickFilters: Record<string,any>
  activeTabMap?: Record<string,string>; onTabChange?: (ctId:string, tabId:string)=>void
  onEdit:(p:CPanel)=>void; onChartClick:(p:CPanel,e:any)=>void; onCardClick:(p:CPanel)=>void
  onEditContainer:(c:CContainer)=>void; onDeleteContainer:(id:string)=>void
  onAddRow:(cid:string)=>void; onDeleteRow:(cid:string,rid:string)=>void
  onAddPanel:(cid:string,rid:string,type:PanelType)=>void; onDeletePanel:(cid:string,rid:string,pid:string)=>void
  onMovePanel:(cid:string,rid:string,pid:string,dir:'left'|'right')=>void
}
const ContainerRenderer = memo(({ containers, panelData, panelLoading, mode, filterValues, clickFilters,
  onEdit, onChartClick, onCardClick, onEditContainer, onDeleteContainer,
  onAddRow, onDeleteRow, onAddPanel, onDeletePanel, onMovePanel,
  activeTabMap = {}, onTabChange }: ContainerRendererProps) => {
  return (
    <div style={{ display:'flex', flexDirection:'column' }}>
      {containers.map(ct => (
        <div key={ct.id} style={{ background:ct.background||'transparent', borderRadius:ct.borderRadius??10, padding:ct.padding??16,
          marginBottom: ct.gap??8,
          border: ct.border || (mode==='designer' ? '1px dashed #cbd5e1' : 'none'),
          boxShadow: ct.boxShadow, position:'relative' }}>
          {(ct.title || mode==='designer') && (
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom: ct.title ? 10 : 4 }}>
              {ct.title && <div style={{ fontSize: ct.titleSize||14, fontWeight: ct.titleWeight||700, color:ct.titleColor||'#374151', background: ct.titleBg||undefined, flex: ct.titleAlign==='center'||ct.titleAlign==='right' ? 1 : undefined, textAlign: ct.titleAlign||'left', padding: ct.titleBg ? '4px 8px' : undefined, borderRadius: ct.titleBg ? 4 : undefined }}>{ct.title}</div>}
              {mode==='designer' && (
                <div style={{ display:'flex', gap:5, marginLeft:'auto' }}>
                  <button onClick={() => onEditContainer(ct)} style={{ ...SS.btn(), fontSize:10, padding:'2px 7px' }}>⚙ Container</button>
                  <button onClick={() => onAddRow(ct.id)} style={{ ...SS.btn(true), fontSize:10, padding:'2px 7px' }}>+ Row</button>
                  <button onClick={() => { if(window.confirm('Delete this container?')) onDeleteContainer(ct.id) }}
                    style={{ ...SS.btn(), fontSize:10, padding:'2px 7px', color:'#dc2626', borderColor:'#fca5a5' }}>✕</button>
                </div>
              )}
            </div>
          )}
          <div style={{ display:'flex', flexDirection:'column', gap:12 }}>
            {/* Tab bar */}
            {ct.tabs && ct.tabs.length > 0 && (
              <div style={{ display:'flex', gap:0, borderBottom:'1px solid #e5e7eb', marginBottom:4, background:'#f8fafc' }}>
                {ct.tabs.map((tab: CContainerTab) => {
                  const isActive = (activeTabMap[ct.id] || ct.tabs![0].id) === tab.id
                  return (
                    <button key={tab.id} onClick={() => onTabChange?.(ct.id, tab.id)}
                      style={{ padding:'5px 12px', border:'none', borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent', background:'transparent', cursor:'pointer', fontSize:11, fontWeight: isActive ? 700 : 500, color: isActive ? '#0747bd' : '#6b7280', whiteSpace:'nowrap' as const, marginBottom:'-1px' }}>
                      {tab.label}
                    </button>
                  )
                })}
              </div>
            )}
            {(ct.tabs && ct.tabs.length > 0
              ? (ct.tabs.find((t:CContainerTab) => t.id === (activeTabMap[ct.id] || ct.tabs![0].id))?.rows || [])
              : ct.rows
            ).map(row => (
              <div key={row.id} style={{ border: mode==='designer' ? '1px dashed #e2e8f0' : 'none', borderRadius:8, padding: mode==='designer' ? 8 : 0 }}>
                {mode==='designer' && (
                  <div style={{ display:'flex', alignItems:'center', gap:5, marginBottom:6 }}>
                    <span style={{ fontSize:10, color:'#94a3b8', fontWeight:600 }}>ROW — {row.cols} cols, {row.gap}px gap{row.rowHeight ? `, ${row.rowHeight}px h` : ''}</span>
                    <button onClick={() => onAddPanel(ct.id, row.id, 'kpi')} style={{ ...SS.btn(), fontSize:10, padding:'1px 6px' }}>+ Panel</button>
                    <button onClick={() => { if(window.confirm('Delete this row?')) onDeleteRow(ct.id, row.id) }}
                      style={{ ...SS.btn(), fontSize:10, padding:'1px 6px', color:'#dc2626', borderColor:'#fca5a5', marginLeft:'auto' }}>✕ Row</button>
                  </div>
                )}
                <div style={{ display:'grid', gridTemplateColumns:`repeat(${row.cols},1fr)`, gap:row.gap, alignItems:'stretch', ...(row.rowHeight ? { gridAutoRows:`${row.rowHeight}px` } : {}) }}>
                  {row.panels.map((panel, pi) => {
                    const cardActive = panel.clickAction ? (() => {
                      const m = panel.clickAction!.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/)
                      return m ? filterValues[m[1]] === m[2] : false
                    })() : false
                    return (
                      <div key={panel.id} style={{ gridColumn:`span ${Math.min(panel.span||1, row.cols)}`, position:'relative', display:'flex', flexDirection:'column', minHeight:0, ...(panel.type==='kpi-multi'||panel.type==='kpi'||panel.type==='text'||panel.type==='plain' ? {alignSelf:'start'} : {}) }}>
                        {mode==='designer' && (
                          <>
                            {/* Edit button — left side */}
                            <button onClick={() => onEdit(panel)}
                              style={{ position:'absolute', top:'50%', left:-1, transform:'translateY(-50%)', zIndex:10,
                                ...SS.btn(true), fontSize:10, padding:'2px 6px', borderRadius:'4px 0 0 4px', opacity:0.9 }}>✏</button>
                            {/* Move/delete — top right */}
                            <div style={{ position:'absolute', top:-1, right:-1, zIndex:10, display:'flex', gap:3 }}>
                              <button onClick={() => onMovePanel(ct.id, row.id, panel.id, 'left')} disabled={pi===0}
                                style={{ ...SS.btn(), fontSize:10, padding:'1px 5px', opacity:pi===0?0.3:1 }}>◀</button>
                              <button onClick={() => onMovePanel(ct.id, row.id, panel.id, 'right')} disabled={pi===row.panels.length-1}
                                style={{ ...SS.btn(), fontSize:10, padding:'1px 5px', opacity:pi===row.panels.length-1?0.3:1 }}>▶</button>
                              <button onClick={() => onDeletePanel(ct.id, row.id, panel.id)}
                                style={{ ...SS.btn(), fontSize:10, padding:'1px 5px', color:'#dc2626', borderColor:'#fca5a5' }}>✕</button>
                            </div>
                          </>
                        )}
                        <PanelCard panel={panel} data={panelData[panel.id]||[]} loading={!!panelLoading[panel.id]}
                          mode={mode} clickFilters={{ ...clickFilters, __cardActive: cardActive }}
                          onEdit={onEdit} onChartClick={onChartClick} onCardClick={onCardClick} inContainer />
                      </div>
                    )
                  })}
                  {!row.panels.length && mode==='designer' && (
                    <div style={{ gridColumn:'1/-1', textAlign:'center', padding:'20px 0', color:'#94a3b8', fontSize:12, border:'1px dashed #e2e8f0', borderRadius:8 }}>
                      Click "+ Panel" to add panels to this row
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
})

// ── Edit Container Modal ───────────────────────────────────────────────────────
interface EditContainerProps { container: CContainer|null; onClose:()=>void; onSave:(c:CContainer)=>void }
const EditContainerModal = memo(({ container:initC, onClose, onSave }: EditContainerProps) => {
  const [ec, setEc] = React.useState<CContainer|null>(initC)
  React.useEffect(() => setEc(initC), [initC])
  if (!ec) return null
  const patch = (p: Partial<CContainer>) => setEc(prev => prev ? { ...prev, ...p } : prev)
  const IS = SS.inputDark
  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:999, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ background:'#fff', borderRadius:12, width:'min(560px,96vw)', padding:24, boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
        <div style={{ fontSize:15, fontWeight:700, color:'#111827', marginBottom:16 }}>⚙ Edit Container</div>
        <div style={{ display:'grid', gap:12 }}>
          <div><label style={SS.label}>Title (optional)</label><input style={IS} value={ec.title||''} onChange={e => patch({ title:e.target.value||undefined })} placeholder="Section title" /></div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:8 }}>
            <div><label style={SS.label}>Background Color</label>
              <div style={{ display:'flex', gap:4, alignItems:'center' }}>
                <input type="color" value={ec.background||'#ffffff'} onChange={e => patch({ background:e.target.value })}
                  style={{ width:30, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1, flexShrink:0 }} />
                <input style={{ ...IS, fontSize:11 }} value={ec.background||''} onChange={e => patch({ background:e.target.value||undefined })}
                  placeholder="transparent" />
              </div>
            </div>
            <div><label style={SS.label}>Title Background</label>
              <div style={{ display:'flex', gap:4, alignItems:'center' }}>
                <input type="color" value={ec.titleBg||'#ffffff'} onChange={e => patch({ titleBg:e.target.value })}
                  style={{ width:30, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1, flexShrink:0 }} />
                <input style={{ ...IS, fontSize:11 }} value={ec.titleBg||''} onChange={e => patch({ titleBg:e.target.value||undefined })}
                  placeholder="transparent" />
              </div>
            </div>
            <div><label style={SS.label}>Title Color</label>
              <div style={{ display:'flex', gap:4, alignItems:'center' }}>
                <input type="color" value={ec.titleColor||'#374151'} onChange={e => patch({ titleColor:e.target.value })}
                  style={{ width:30, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1, flexShrink:0 }} />
                <input style={{ ...IS, fontSize:11 }} value={ec.titleColor||''} onChange={e => patch({ titleColor:e.target.value||undefined })}
                  placeholder="#374151" />
              </div>
            </div>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
            <div><label style={SS.label}>Padding (px)</label>
              <input type="number" style={IS} value={ec.padding??8} onChange={e => patch({ padding:parseInt(e.target.value)||0 })} /></div>
            <div><label style={SS.label}>Gap Below (px)</label>
              <input type="number" style={IS} min={0} value={ec.gap??0} onChange={e => patch({ gap:parseInt(e.target.value)||0 })} /></div>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 2fr 2fr', gap:8 }}>
            <div><label style={SS.label}>Border Radius (px)</label>
              <input type="number" style={IS} min={0} value={ec.borderRadius??8} onChange={e => patch({ borderRadius:parseInt(e.target.value)||0 })} /></div>
            <div><label style={SS.label}>Border (CSS)</label>
              <input style={IS} value={ec.border||''} onChange={e => patch({ border:e.target.value||undefined })} placeholder="1px solid #e5e7eb" /></div>
            <div><label style={SS.label}>Box Shadow (CSS)</label>
              <input style={IS} value={ec.boxShadow||''} onChange={e => patch({ boxShadow:e.target.value||undefined })} placeholder="0 2px 8px rgba(0,0,0,.08)" /></div>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:8 }}>
            <div><label style={SS.label}>Font Size (px)</label>
              <input type="number" style={IS} min={8} max={48} value={ec.titleSize||12} onChange={e => patch({ titleSize: parseInt(e.target.value)||12 })} /></div>
            <div><label style={SS.label}>Font Weight</label>
              <select style={IS} value={ec.titleWeight||700} onChange={e => patch({ titleWeight: parseInt(e.target.value) })}>
                <option value={400}>Regular (400)</option>
                <option value={500}>Medium (500)</option>
                <option value={600}>SemiBold (600)</option>
                <option value={700}>Bold (700)</option>
                <option value={800}>ExtraBold (800)</option>
              </select>
            </div>
            <div><label style={SS.label}>Alignment</label>
              <select style={IS} value={ec.titleAlign||'left'} onChange={e => patch({ titleAlign: e.target.value as any })}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </div>
          </div>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 0', borderTop:'1px solid #f3f4f6', marginTop:4 }}>
            <div>
              <div style={{ fontSize:12, fontWeight:600, color:'#374151' }}>Default State</div>
              <div style={{ fontSize:11, color:'#9ca3af' }}>Initial state when view loads</div>
            </div>
            <div style={{ display:'flex', gap:6 }}>
              <button onClick={() => patch({ defaultCollapsed: false })} style={{ padding:'4px 12px', fontSize:11, fontWeight:600, borderRadius:6, border:'1px solid', cursor:'pointer', background: !ec.defaultCollapsed ? '#0747bd' : '#fff', color: !ec.defaultCollapsed ? '#fff' : '#374151', borderColor: !ec.defaultCollapsed ? '#0747bd' : '#d1d5db' }}>Expanded</button>
              <button onClick={() => patch({ defaultCollapsed: true })} style={{ padding:'4px 12px', fontSize:11, fontWeight:600, borderRadius:6, border:'1px solid', cursor:'pointer', background: ec.defaultCollapsed ? '#0747bd' : '#fff', color: ec.defaultCollapsed ? '#fff' : '#374151', borderColor: ec.defaultCollapsed ? '#0747bd' : '#d1d5db' }}>Collapsed</button>
            </div>
          </div>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 0', borderTop:'1px solid #f3f4f6' }}>
            <div>
              <div style={{ fontSize:12, fontWeight:600, color:'#374151' }}>Expand / Collapse Button</div>
              <div style={{ fontSize:11, color:'#9ca3af' }}>Show toggle button in title bar</div>
            </div>
            <div style={{ display:'flex', gap:6 }}>
              <button onClick={() => patch({ collapsible: true })} style={{ padding:'4px 12px', fontSize:11, fontWeight:600, borderRadius:6, border:'1px solid', cursor:'pointer', background: ec.collapsible !== false ? '#0747bd' : '#fff', color: ec.collapsible !== false ? '#fff' : '#374151', borderColor: ec.collapsible !== false ? '#0747bd' : '#d1d5db' }}>Show</button>
              <button onClick={() => patch({ collapsible: false })} style={{ padding:'4px 12px', fontSize:11, fontWeight:600, borderRadius:6, border:'1px solid', cursor:'pointer', background: ec.collapsible === false ? '#0747bd' : '#fff', color: ec.collapsible === false ? '#fff' : '#374151', borderColor: ec.collapsible === false ? '#0747bd' : '#d1d5db' }}>Hide</button>
            </div>
          </div>
          {/* Tabs */}
          <div style={{ marginTop:4, padding:'10px 12px', border:'1px solid #e5e7eb', borderRadius:8, background:'#fafafa' }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:6 }}>
              <span style={{ fontSize:12, fontWeight:700, color:'#374151' }}>Tabs ({(ec.tabs||[]).length})</span>
              <button onClick={() => patch({ tabs:[...(ec.tabs||[]),{ id:uid(), label:'Tab '+(((ec.tabs||[]).length)+1), rows:[defaultRow()] }] })}
                style={{ ...SS.btn(), fontSize:11, padding:'2px 10px' }}>+ Add Tab</button>
            </div>
            {(ec.tabs||[]).length === 0 && <div style={{ fontSize:11, color:'#9ca3af' }}>No tabs — container shows rows below</div>}
            {(ec.tabs||[]).map((tab, ti) => (
              <div key={tab.id} style={{ display:'grid', gridTemplateColumns:'1fr auto', gap:6, marginBottom:6, alignItems:'center' }}>
                <input style={{ ...IS, padding:'4px 8px', fontSize:12 }} value={tab.label}
                  onChange={e => { const tabs=[...(ec.tabs||[])]; tabs[ti]={...tabs[ti],label:e.target.value}; patch({tabs}) }}
                  placeholder="Tab label" />
                <button onClick={() => patch({ tabs:(ec.tabs||[]).filter((_,i)=>i!==ti) })}
                  style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:14 }}
                  onMouseEnter={e=>{(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}}
                  onMouseLeave={e=>{(e.currentTarget as HTMLButtonElement).style.color='#9ca3af'}}>x</button>
              </div>
            ))}
            {(ec.tabs||[]).length > 0 && <div style={{ fontSize:10, color:'#9ca3af', marginTop:4 }}>Each tab uses the Rows section below — rows are shared between tabs. To configure rows per tab, use the designer panel.</div>}
          </div>
          <div style={{ marginTop:4 }}>
            <label style={SS.label}>Rows ({ec.rows.length})</label>
            {ec.rows.map((row, ri) => (
              <div key={row.id} style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 28px', gap:6, marginBottom:6, alignItems:'center' }}>
                <div><label style={{ ...SS.label, marginBottom:2 }}>Cols</label>
                  <input type="number" min={1} max={12} style={{ ...IS, padding:'4px 8px' }} value={row.cols}
                    onChange={e => { const rows=[...ec.rows]; rows[ri]={ ...rows[ri], cols:parseInt(e.target.value)||12 }; patch({ rows }) }} /></div>
                <div><label style={{ ...SS.label, marginBottom:2 }}>Gap (px)</label>
                  <input type="number" min={0} style={{ ...IS, padding:'4px 8px' }} value={row.gap}
                    onChange={e => { const rows=[...ec.rows]; rows[ri]={ ...rows[ri], gap:parseInt(e.target.value)||0 }; patch({ rows }) }} /></div>
                <div><label style={{ ...SS.label, marginBottom:2 }}>Height (px)</label>
                  <input type="number" min={0} max={600} placeholder="auto" style={{ ...IS, padding:'4px 8px' }} value={row.rowHeight ?? ''}
                    onChange={e => { const rows=[...ec.rows]; rows[ri]={ ...rows[ri], rowHeight: e.target.value ? parseInt(e.target.value)||undefined : undefined }; patch({ rows }) }} /></div>
                <button onClick={() => patch({ rows:ec.rows.filter((_,i)=>i!==ri) })}
                  style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16, marginTop:16 }}
                  onMouseEnter={e=>{(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}}
                  onMouseLeave={e=>{(e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}}>✕</button>
              </div>
            ))}
            <button onClick={() => patch({ rows:[...ec.rows, defaultRow()] })} style={{ ...SS.btn(), width:'100%', fontSize:11, marginTop:4 }}>+ Add Row</button>
          </div>
        </div>
        <div style={{ display:'flex', gap:10, justifyContent:'flex-end', marginTop:20 }}>
          <button onClick={onClose} style={{ padding:'8px 20px', borderRadius:8, border:'1px solid #d1d5db', background:'#fff', color:'#374151', fontWeight:600, fontSize:13, cursor:'pointer' }}>Cancel</button>
          <button onClick={() => onSave(ec)} style={{ padding:'8px 20px', borderRadius:8, border:'none', background:'#0747bd', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer' }}>✔ Apply</button>
        </div>
      </div>
    </div>
  )
})

// ── Edit Panel Modal ───────────────────────────────────────────────────────────
interface EditPanelProps {
  panel: CPanel|null
  onClose: ()=>void
  onSave: (p:CPanel)=>void
  availableFields?: { name:string; type:string; sample:string }[]
}
const EditPanelModal = memo(({ panel:initPanel, onClose, onSave, availableFields=[] }: EditPanelProps) => {
  const [ep, setEp] = useState<CPanel|null>(() => {
    if (!initPanel) return null
    const p = { ...initPanel }
    if (p.type === 'bar' || p.type === 'hbar') {
      if ((p as any).showLegend  === undefined) (p as any).showLegend  = true
      if ((p as any).showGrid    === undefined) (p as any).showGrid    = true
      if ((p as any).showTooltip === undefined) (p as any).showTooltip = true
    }
    return p
  })
  useEffect(() => { if (initPanel?.id !== (ep?.id ?? null)) setEp(initPanel ? { ...initPanel } : null) }, [initPanel?.id])
  if (!ep) return null
  const patch = (p: Partial<CPanel>) => setEp(prev => prev ? { ...prev, ...p } : prev)
  const SH = (label: string, icon = '') => (
    <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, margin:'6px 0 2px',
      borderBottom:'1px solid #e5e7eb', paddingBottom:6 }}>
      {icon && <span style={{ fontSize:13 }}>{icon}</span>}
      <span style={{ fontSize:10, fontWeight:700, color:'#9ca3af', letterSpacing:'0.08em', textTransform:'uppercase' as const }}>{label}</span>
    </div>
  )
  const IS = SS.inputDark
  const numFields = availableFields.filter(f => f.type === 'number')

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:999, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ background:'#fff', borderRadius:12, width:'min(800px, 96vw)', maxHeight:'92vh', display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
        <div style={{ padding:'13px 20px', borderBottom:'1px solid #e5e7eb', display:'flex', justifyContent:'space-between', alignItems:'center', background:'#f8fafc', borderRadius:'12px 12px 0 0', flexShrink:0 }}>
          <span style={{ fontWeight:700, fontSize:14, color:'#111827' }}>Edit Panel — {PANEL_TYPES.find(pt => pt.type===ep.type)?.label || ep.type}</span>
          <button onClick={onClose} style={{ background:'none', border:'none', cursor:'pointer', fontSize:20, color:'#9ca3af' }}>✕</button>
        </div>
        <div style={{ flex:1, overflowY:'auto', padding:'16px 20px', display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>


          <div style={{ gridColumn:'1/-1' }}>
            <label style={SS.label}>Title</label>
            <input style={IS} value={ep.title} onChange={e => patch({ title:e.target.value })} />
          </div>
          <div>
            <label style={SS.label}>Chart Type</label>
            <select style={IS} value={ep.type} onChange={e => patch({ type:e.target.value as PanelType })}>
              {PANEL_TYPES.map(pt => <option key={pt.type} value={pt.type}>{pt.label}</option>)}
            </select>
          </div>
          <div>
            <label style={SS.label}>Span (1-12)</label>
            <input type="number" style={IS} min={1} max={12} value={ep.span} onChange={e => patch({ span:parseInt(e.target.value)||4 })} />
          </div>

          {/* Data Source toggle + SQL */}
          {ep.type !== 'kpi-multi' && ep.type !== 'table-custom' && (
            <div style={{ gridColumn:'1/-1' }}>
              <div style={{ display:'flex', alignItems:'center', gap:0, marginBottom:10, background:'#f1f5f9', borderRadius:8, padding:3, width:'fit-content' }}>
                {(['Dataset','SQL'] as const).map(m => (
                  <button key={m} onClick={() => patch({ dataSource: m } as any)}
                    style={{ padding:'5px 18px', borderRadius:6, border:'none', fontSize:12, fontWeight:600, cursor:'pointer',
                      background: ((ep as any).dataSource ?? 'Dataset') === m ? '#fff' : 'transparent',
                      color: ((ep as any).dataSource ?? 'Dataset') === m ? '#0747bd' : '#6b7280',
                      boxShadow: ((ep as any).dataSource ?? 'Dataset') === m ? '0 1px 4px rgba(0,0,0,.12)' : 'none',
                      transition:'all .15s' }}>
                    {m === 'Dataset' ? '📦 Dataset' : '🗄 SQL'}
                  </button>
                ))}
              </div>
              {((ep as any).dataSource ?? 'Dataset') === 'SQL' && (<>
                <div style={{ fontSize:11, color:'#92400e', background:'#fffbeb', border:'1px solid #fde68a', borderRadius:6, padding:'6px 10px', marginBottom:8 }}>
                  ⚠ Panel SQL is not run yet — the panel uses the rows of the view's script (Dataset). Put this query in the script instead.
                </div>
                <label style={SS.label}>SQL Query</label>
                <div style={{ border:'1px solid #d1d5db', borderRadius:8, overflow:'hidden' }}>
                  <MonacoEditor height="140px" language="sql" theme="vs" value={ep.sql} onChange={v => patch({ sql:v??'' })}
                    options={{ fontSize:12, minimap:{ enabled:false }, scrollBeyondLastLine:false, wordWrap:'on', automaticLayout:true, padding:{ top:8, bottom:8 } }} />
                </div>
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:4 }}>Use <code>:paramName</code> to link with filters</div>
              </>)}
            </div>
          )}

          {/* ── Bar/HBar specific settings ── */}
          {(ep.type==='bar' || ep.type==='hbar') && (
            <div style={{ gridColumn:'1/-1' }}>
              {SH('Chart Background','🖼')}
              {/* Chart Background */}
              <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:8, marginBottom:10, alignItems:'end' }}>
                <div>
                  <label style={SS.label}>Chart Background</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={(ep as any).chartBg||'#ffffff'}
                      onChange={e => patch({ chartBg: e.target.value } as any)}
                      style={{ width:32, height:32, borderRadius:4, border:'1px solid #e5e7eb', padding:2, cursor:'pointer' }} />
                    <input style={{ ...IS, flex:1, fontSize:11, fontFamily:'monospace' }}
                      value={(ep as any).chartBg||''}
                      onChange={e => patch({ chartBg: e.target.value||undefined } as any)}
                      placeholder="transparent" />
                    {(ep as any).chartBg && (
                      <button onClick={() => patch({ chartBg: undefined } as any)}
                        style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:14 }}>✕</button>
                    )}
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Background Image URL</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input style={{ ...IS, flex:1, fontSize:11 }}
                      value={(ep as any).chartBgImage||''}
                      onChange={e => patch({ chartBgImage: e.target.value||undefined } as any)}
                      placeholder="https://... or paste base64" />
                    {/* Upload image */}
                    <label style={{ ...SS.btn(), fontSize:10, padding:'4px 8px', cursor:'pointer', whiteSpace:'nowrap' as const }}>
                      📁 Upload
                      <input type="file" accept="image/*" style={{ display:'none' }} onChange={e => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        const reader = new FileReader()
                        reader.onload = () => {
          const b64 = reader.result as string
          // Store large base64 in localStorage, save key reference in panel
          const storageKey = `cview_bg_${ep?.id || Date.now()}`
          try {
            localStorage.setItem(storageKey, b64)
            patch({ chartBgImage: `ls:${storageKey}` } as any)
          } catch {
            // localStorage full — store directly (may hit server limit)
            patch({ chartBgImage: b64 } as any)
          }
        }
                        reader.readAsDataURL(file)
                      }} />
                    </label>
                    {(ep as any).chartBgImage && (
                      <button onClick={() => patch({ chartBgImage: undefined } as any)}
                        style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:14 }}>✕</button>
                    )}
                  </div>
                  {(ep as any).chartBgImage && (
                    <div style={{ marginTop:4, height:32, borderRadius:4, overflow:'hidden', border:'1px solid #e5e7eb' }}>
                      <img src={(ep as any).chartBgImage?.startsWith('ls:') ? (()=>{try{return localStorage.getItem((ep as any).chartBgImage.slice(3))||''}catch{return ''}})() : (ep as any).chartBgImage} style={{ width:'100%', height:'100%', objectFit:'cover' }} alt="bg preview" />
                    </div>
                  )}
                </div>
              </div>

              {SH('Display Options','👁')}
              {/* Toggles row */}
              <div style={{ display:'flex', flexWrap:'wrap', gap:16, marginBottom:10 }}>
                {([
                  ['Show Labels', 'showBarLabel', false],
                  ['Multi-Color', 'colors',       false],
                  ['Stacked',     'barStacked',   false],
                  ['Legend',      'showLegend',   true],
                  ['Grid',        'showGrid',     true],
                  ['Tooltip',     'showTooltip',  true],
                ] as [string, string, boolean][]).map(([label, key, defaultOn]) => {
                  // isOn: if prop is undefined use defaultOn, else use actual value
                  const rawVal = (ep as any)[key]
                  const isOn = key === 'colors'
                    ? !!(ep.colors?.length)
                    : rawVal === undefined ? defaultOn : !!rawVal
                  const toggle = () => {
                    if (key === 'colors') {
                      patch({ colors: isOn ? [] : [...COLORS] })
                    } else {
                      patch({ [key]: !isOn } as any)
                    }
                  }
                  return (
                    <label key={key} style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', fontSize:12, fontWeight:600, color:'#374151' }}>
                      <div onClick={toggle}
                        style={{ width:34, height:18, borderRadius:9, background:isOn?'#0747bd':'#d1d5db', position:'relative', cursor:'pointer', transition:'background .15s', flexShrink:0 }}>
                        <div style={{ position:'absolute', top:2, left:isOn?16:2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                      </div>
                      {label}
                    </label>
                  )
                })}
              </div>
              {SH('Dimensions','📐')}
              {/* Size & Radius */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 1fr', gap:6, marginBottom:8 }}>
                <div><label style={SS.label}>Bar Width</label>
                  <input type="number" style={IS} min={1} max={200} placeholder="auto" value={ep.barSize||''}
                    onChange={e => patch({ barSize: e.target.value ? parseInt(e.target.value) : undefined })} /></div>
                <div><label style={SS.label}>Bar Radius</label>
                  <input type="number" style={IS} min={0} max={20} value={ep.barRadius ?? 4}
                    onChange={e => patch({ barRadius: parseInt(e.target.value)||0 })} /></div>
                <div><label style={SS.label}>Y Min</label>
                  <input type="number" style={IS} placeholder="auto" value={ep.yAxisMin ?? ''}
                    onChange={e => patch({ yAxisMin: e.target.value ? parseFloat(e.target.value) : undefined })} /></div>
                <div><label style={SS.label}>Y Max</label>
                  <input type="number" style={IS} placeholder="auto" value={ep.yAxisMax ?? ''}
                    onChange={e => patch({ yAxisMax: e.target.value ? parseFloat(e.target.value) : undefined })} /></div>
                <div><label style={SS.label}>Aggregation</label>
                  <select style={IS} value={ep.aggType||'sum'} onChange={e => patch({ aggType: e.target.value as any })}>
                    <option value="sum">Sum</option>
                    <option value="count">Count</option>
                    <option value="avg">Average</option>
                    <option value="min">Min</option>
                    <option value="max">Max</option>
                  </select></div>
                <div><label style={SS.label}>Series Display</label>
                  <select style={IS} value={ep.seriesDisplay||'grouped'} onChange={e => patch({ seriesDisplay: e.target.value as any })}>
                    <option value="grouped">Grouped (side-by-side)</option>
                    <option value="stacked">Stacked</option>
                  </select></div>
              </div>
              {/* Axis labels + X angle */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 80px', gap:6, marginBottom:8 }}>
                <div><label style={SS.label}>X Axis Label</label>
                  <input style={IS} value={ep.xAxisLabel||''} onChange={e => patch({ xAxisLabel: e.target.value||undefined })} placeholder="e.g. Month" /></div>
                <div><label style={SS.label}>Y Axis Label</label>
                  <input style={IS} value={ep.yAxisLabel||''} onChange={e => patch({ yAxisLabel: e.target.value||undefined })} placeholder="e.g. Count" /></div>
                <div><label style={SS.label}>X Angle °</label>
                  <input type="number" style={IS} min={-90} max={0} value={ep.xAxisAngle??0}
                    onChange={e => patch({ xAxisAngle: parseInt(e.target.value)||0 })} placeholder="0" /></div>
              </div>
              {SH('Number Format','🔢')}
              {/* Value format */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 80px 80px 80px 80px', gap:6, marginBottom:8 }}>
                <div><label style={SS.label}>Legend Position</label>
                  <select style={IS} value={ep.legendPosition||'bottom'} onChange={e => patch({ legendPosition: e.target.value as any })}>
                    <option value="bottom">Bottom</option>
                    <option value="top">Top</option>
                    <option value="right">Right</option>
                  </select></div>
                <div><label style={SS.label}>Number Format</label>
                  <select style={IS} value={ep.numFormat||'auto'} onChange={e => patch({ numFormat: e.target.value as any })}>
                    <option value="auto">Auto (K/L/Cr)</option>
                    <option value="full">Full (1,08,567)</option>
                    <option value="K">K (thousands)</option>
                    <option value="L">L (lakhs)</option>
                    <option value="Cr">Cr (crores)</option>
                  </select></div>
                <div><label style={SS.label}>Prefix</label>
                  <input style={IS} value={ep.prefix||''} onChange={e => patch({ prefix: e.target.value||undefined })} placeholder="₹" /></div>
                <div><label style={SS.label}>Suffix</label>
                  <input style={IS} value={ep.suffix||''} onChange={e => patch({ suffix: e.target.value||undefined })} placeholder="%" /></div>
                <div><label style={SS.label}>Decimals</label>
                  <input type="number" style={IS} min={0} max={4} value={ep.decimals??''} placeholder="auto"
                    onChange={e => patch({ decimals: e.target.value ? parseInt(e.target.value) : undefined })} /></div>
              </div>

              {SH('Labels','🏷')}
              {/* Label controls - shown when Show Labels is on */}
              {ep.showBarLabel && (
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:8, marginBottom:10 }}>
                  <div>
                    <label style={SS.label}>Label Position</label>
                    <select style={IS} value={ep.labelPosition||'top'} onChange={e => patch({ labelPosition: e.target.value as any })}>
                      <option value="top">Top</option>
                      <option value="inside">Inside Bar</option>
                    </select>
                  </div>
                  {ep.labelPosition === 'inside' && (
                    <div>
                      <label style={SS.label}>Orientation</label>
                      <select style={IS} value={ep.labelOrientation||'horizontal'} onChange={e => patch({ labelOrientation: e.target.value as any })}>
                        <option value="horizontal">Horizontal</option>
                        <option value="vertical">Vertical</option>
                      </select>
                    </div>
                  )}
                  <div>
                    <label style={SS.label}>Label Color</label>
                    <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                      <input type="color" value={ep.labelColor||'#374151'} onChange={e => patch({ labelColor: e.target.value })}
                        style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:2 }} />
                      <input style={{ ...IS, flex:1 }} value={ep.labelColor||''} placeholder="#374151"
                        onChange={e => patch({ labelColor: e.target.value })} />
                    </div>
                  </div>
                </div>
              )}
              {SH('Interaction','🔗')}
              {/* Multi-Select toggle */}
              <div style={{ gridColumn:'1/-1', marginBottom:10 }}>
                <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:8 }}>
                  <label style={{ ...SS.label, margin:0 }}>Multi Select</label>
                  <div onClick={() => patch({ multiSelect: !(ep as any).multiSelect } as any)}
                    style={{ width:40, height:22, borderRadius:11, background:(ep as any).multiSelect ? '#0747bd' : '#d1d5db',
                      position:'relative', cursor:'pointer', transition:'background .15s', flexShrink:0 }}>
                    <div style={{ position:'absolute', top:3, left:(ep as any).multiSelect ? 20 : 3, width:16, height:16,
                      borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                  </div>
                  <span style={{ fontSize:11, color:'#6b7280' }}>
                    {(ep as any).multiSelect ? 'Multiple bars selectable — uses Click Filter' : 'Single bar selection — uses Click Action'}
                  </span>
                </div>

                {/* Multi Select ON → Click Filter */}
                {(ep as any).multiSelect && (
                  <div style={{ background:'#eff6ff', borderRadius:8, padding:'10px 12px', border:'1px solid #bfdbfe' }}>
                    <label style={SS.label}>Click Filter Column</label>
                    {((ep as any).dataSource ?? 'Dataset') === 'Dataset' ? (
                      <select style={IS} value={ep.clickFilter||''} onChange={e => patch({ clickFilter: e.target.value||undefined, clickAction: undefined })}>
                        <option value="">— select column —</option>
                        {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}{f.sample ? ` (${f.sample})` : ''}</option>)}
                      </select>
                    ) : (
                      <input style={IS} value={ep.clickFilter||''} onChange={e => patch({ clickFilter: e.target.value||undefined, clickAction: undefined })}
                        placeholder="e.g. month — clicking a bar toggles multi-selection" />
                    )}
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginTop:8 }}>
                      <div>
                        <label style={SS.label}>Filter Target (if different)</label>
                        <input style={IS} value={ep.clickFilterTarget||''} onChange={e => patch({ clickFilterTarget: e.target.value||undefined })}
                          placeholder="listbox paramName to update" />
                      </div>
                      <div>
                        <label style={SS.label}>Filter Value Column (if different)</label>
                        <input style={IS} value={ep.clickFilterValue||''} onChange={e => patch({ clickFilterValue: e.target.value||undefined })}
                          placeholder="e.g. buyer_id" />
                      </div>
                    </div>
                  </div>
                )}

                {/* Multi Select OFF → Click Action */}
                {!(ep as any).multiSelect && (
                  <div style={{ background:'#f0fdf4', borderRadius:8, padding:'10px 12px', border:'1px solid #bbf7d0' }}>
                    <label style={SS.label}>Click Filter Column</label>
                    {((ep as any).dataSource ?? 'Dataset') === 'Dataset' ? (
                      <select style={IS} value={ep.clickFilter||ep.clickAction?.match(/setFilter\s*\(['"]([\w]+)['"]/i)?.[1]||''}
                        onChange={e => {
                          const col = e.target.value
                          patch({ clickFilter: col||undefined, clickAction: col ? `setFilter('${col}', bar)` : undefined })
                        }}>
                        <option value="">— select column —</option>
                        {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}{f.sample ? ` (${f.sample})` : ''}</option>)}
                      </select>
                    ) : (
                      <input style={IS} value={ep.clickAction||''} onChange={e => patch({ clickAction: e.target.value||undefined, clickFilter: undefined })}
                        placeholder="setFilter('month', bar)" />
                    )}
                    <div style={{ fontSize:10, color:'#6b7280', marginTop:4 }}>
                      {((ep as any).dataSource ?? 'Dataset') === 'Dataset'
                        ? 'Select the column — each bar click filters all panels by that value'
                        : <>Use <code>bar</code> as the clicked value: <code>setFilter('month', bar)</code></>}
                    </div>
                  </div>
                )}
              </div>

              {SH('Order & Legend','📋')}
              <div style={{ marginBottom:8 }}>
                <label style={SS.label}>Legend Position</label>
                <select style={IS} value={ep.legendPosition||'bottom'} onChange={e => patch({ legendPosition: e.target.value as any })}>
                  <option value="bottom">Bottom</option>
                  <option value="top">Top</option>
                  <option value="right">Right</option>
                </select>
              </div>
              <div style={{ marginBottom:8 }}>
                <label style={SS.label}>Bar Order</label>
                <select style={IS} value={(ep as any).barSort || 'default'}
                  onChange={e => patch({ barSort: e.target.value as any, dataOrder: e.target.value !== 'custom' ? undefined : ep.dataOrder } as any)}>
                  <option value="default">Server order (default)</option>
                  <option value="asc">A → Z</option>
                  <option value="desc">Z → A</option>
                  <option value="selected-first">Selected first</option>
                  <option value="custom">Custom order</option>
                </select>
                {/* Custom order: space-separated input + field picker */}
                {((ep as any).barSort === 'custom') && (
                  <div style={{ marginTop:8 }}>
                    <input style={IS} value={ep.dataOrder?.join(' ')||''}
                      placeholder="e.g. EARLY ONTIME DUE DELAY OVERDUE"
                      onChange={e => patch({ dataOrder: e.target.value ? e.target.value.split(/[\s,]+/).filter(Boolean) : undefined })} />
                    {availableFields.length > 0 && (
                      <div style={{ marginTop:6 }}>
                        <label style={SS.label}>Add from Dataset</label>
                        <select style={IS} value=""
                          onChange={e => {
                            const val = e.target.value; if (!val) return
                            const cur = ep.dataOrder||[]
                            if (!cur.includes(val)) patch({ dataOrder: [...cur, val] })
                            e.target.value = ''
                          }}>
                          <option value="">— pick a value to add —</option>
                          {availableFields.filter(f => !(ep.dataOrder||[]).includes(f.name)).map(f => (
                            <option key={f.name} value={f.name}>{f.name}{f.sample ? ` — ${f.sample}` : ''}</option>
                          ))}
                        </select>
                        {(ep.dataOrder||[]).length > 0 && (
                          <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginTop:6 }}>
                            {(ep.dataOrder||[]).map((v,i) => (
                              <span key={i} style={{ display:'flex', alignItems:'center', gap:3, padding:'2px 8px', background:'#0747bd', color:'#fff', borderRadius:5, fontSize:11, fontWeight:600 }}>
                                {v}
                                <button onClick={() => patch({ dataOrder: (ep.dataOrder||[]).filter((_,j)=>j!==i) })}
                                  style={{ background:'none', border:'none', color:'#fff', cursor:'pointer', fontSize:12, padding:0, lineHeight:1, opacity:0.8 }}>✕</button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {SH('Reference Line','📏')}
              {/* Reference line */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 80px 1fr', gap:6, marginBottom:8 }}>
                <div><label style={SS.label}>Reference Line (value)</label>
                  <input type="number" style={IS} placeholder="e.g. 100" value={ep.referenceLine ?? ''}
                    onChange={e => patch({ referenceLine: e.target.value ? parseFloat(e.target.value) : undefined })} /></div>
                <div><label style={SS.label}>Color</label>
                  <input type="color" value={ep.referenceLineColor||'#ef4444'} onChange={e => patch({ referenceLineColor: e.target.value })}
                    style={{ width:'100%', height:32, border:'1px solid #e5e7eb', borderRadius:6, cursor:'pointer', padding:2 }} /></div>
                <div><label style={SS.label}>Label</label>
                  <input style={IS} value={ep.referenceLineLabel||''} onChange={e => patch({ referenceLineLabel: e.target.value||undefined })} placeholder="Target" /></div>
              </div>
              {SH('Color Mapping','🎨')}
              {/* Label→Color mapping */}
              <div style={{ marginBottom:8 }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:4 }}>
                  <label style={SS.label}>Label Colors (value → color)</label>
                  <button onClick={() => patch({ labelColors:{ ...(ep.labelColors||{}), '':'#6b7280' } })}
                    style={{ ...SS.btn(), fontSize:10, padding:'2px 8px' }}>+ Add</button>
                </div>
                {Object.entries(ep.labelColors||{}).map(([val, col], li) => (
                  <div key={li} style={{ display:'flex', gap:6, alignItems:'center', marginBottom:3 }}>
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={val}
                      onChange={e => { const lc2={...(ep.labelColors||{})}; delete lc2[val]; lc2[e.target.value]=col as string; patch({ labelColors:lc2 }) }}
                      placeholder="e.g. EARLY" />
                    <input type="color" value={col as string} onChange={e => patch({ labelColors:{ ...(ep.labelColors||{}), [val]:e.target.value } })}
                      style={{ width:32, height:30, border:'1px solid #d1d5db', borderRadius:4, padding:2, cursor:'pointer' }} />
                    <input style={{ ...IS, width:80, fontSize:11, fontFamily:'monospace' }} value={col as string}
                      onChange={e => patch({ labelColors:{ ...(ep.labelColors||{}), [val]:e.target.value } })} />
                    <button onClick={() => { const lc2={...(ep.labelColors||{})}; delete lc2[val]; patch({ labelColors:lc2 }) }}
                      style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:14 }}
                      onMouseEnter={e=>(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}
                      onMouseLeave={e=>(e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}>✕</button>
                  </div>
                ))}

              </div>
              {/* Multi-color palette when colors enabled */}
              {ep.colors?.length ? (
                <div style={{ marginBottom:8 }}>
                  <label style={SS.label}>Bar Colors (one per bar)</label>
                  <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                    {ep.colors.map((c,i) => (
                      <div key={i} style={{ display:'flex', alignItems:'center', gap:2 }}>
                        <input type="color" value={c} onChange={e => { const cols=[...ep.colors!]; cols[i]=e.target.value; patch({ colors:cols }) }}
                          style={{ width:28, height:28, borderRadius:4, border:'1px solid #e5e7eb', padding:2, cursor:'pointer' }} />
                        <span style={{ fontSize:9, color:'#9ca3af' }}>B{i+1}</span>
                        <button onClick={() => patch({ colors:ep.colors!.filter((_,j)=>j!==i) })}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:12, padding:0 }}
                          onMouseEnter={e=>(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}
                          onMouseLeave={e=>(e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}>×</button>
                      </div>
                    ))}
                    <button onClick={() => patch({ colors:[...(ep.colors||[]),'#6b7280'] })}
                      style={{ ...SS.btn(), fontSize:10, padding:'2px 8px' }}>+ Add</button>
                  </div>
                </div>
              ) : null}

            </div>
          )}

          {(ep.type==='bar' || ep.type==='hbar' || ep.type==='line' || ep.type==='area') && (
            <div style={{ gridColumn:'1/-1' }}>
              {SH('Multi-Series (Pivot)','📈')}
              {/* Series pivot — multi-bar by column value */}
              <div style={{ marginBottom:8, background:'#f0f9ff', borderRadius:8, padding:'10px 12px', border:'1px solid #bae6fd' }}>
                <label style={{ ...SS.label, color:'#0369a1' }}>MULTI-SERIES (pivot by column)</label>
                <div style={{ display:'grid', gridTemplateColumns:'1fr auto', gap:6, marginTop:4, alignItems:'start' }}>
                  <div><label style={SS.label}>Series Column</label>
                    {((ep as any).dataSource ?? 'Dataset') === 'Dataset' ? (
                      <select style={IS} value={(ep as any).seriesCol||''} onChange={e => patch({ seriesCol: e.target.value||undefined } as any)}>
                        <option value="">— select column —</option>
                        {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}{f.sample ? ` (${f.sample})` : ''}</option>)}
                      </select>
                    ) : (
                      <input style={IS} value={(ep as any).seriesCol||''} onChange={e => patch({ seriesCol: e.target.value||undefined } as any)} placeholder="e.g. status" />
                    )}
                  </div>
                  <div style={{ minWidth:140 }}>
                    <label style={SS.label}>Series Order</label>
                    <select style={IS} value={(ep as any).seriesSort || 'default'}
                      onChange={e => patch({ seriesSort: e.target.value as any, seriesValues: e.target.value !== 'custom' ? undefined : ep.seriesValues } as any)}>
                      <option value="default">Default</option>
                      <option value="asc">A → Z</option>
                      <option value="desc">Z → A</option>
                      <option value="selected-first">Selected first</option>
                      <option value="custom">Custom</option>
                    </select>
                    {/* Custom order: add from distinct values or type manually */}
                    {((ep as any).seriesSort === 'custom') && (
                      <div style={{ marginTop:6 }}>
                        <input style={IS} value={ep.seriesValues?.join(' ')||''} placeholder="e.g. EARLY ONTIME DUE DELAY OVERDUE"
                          onChange={e => patch({ seriesValues: e.target.value ? e.target.value.split(/[\s,]+/).filter(Boolean) : undefined })} />
                        {(ep as any).seriesCol && (() => {
                          const sc = (ep as any).seriesCol.toLowerCase()
                          const col = availableFields.find(c => c.name.toLowerCase() === sc)
                          const distinctVals: string[] = (col as any)?.distinct || []
                          if (!distinctVals.length) return null
                          return (
                            <div style={{ marginTop:5 }}>
                              <label style={SS.label}>Add from Dataset</label>
                              <select style={IS} value="" onChange={e => {
                                const val = e.target.value; if (!val) return
                                const cur = ep.seriesValues||[]
                                if (!cur.includes(val)) patch({ seriesValues: [...cur, val] })
                                e.target.value = ''
                              }}>
                                <option value="">— pick a value to add —</option>
                                {distinctVals.filter(v => !(ep.seriesValues||[]).includes(v)).map((v: string) => (
                                  <option key={v} value={v}>{v}</option>
                                ))}
                              </select>
                              {(ep.seriesValues||[]).length > 0 && (
                                <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginTop:5 }}>
                                  {(ep.seriesValues||[]).map((v,i) => (
                                    <span key={i} style={{ display:'flex', alignItems:'center', gap:3, padding:'2px 8px', background:'#0747bd', color:'#fff', borderRadius:5, fontSize:11, fontWeight:600 }}>
                                      {v}
                                      <button onClick={() => patch({ seriesValues: (ep.seriesValues||[]).filter((_,j)=>j!==i) })}
                                        style={{ background:'none', border:'none', color:'#fff', cursor:'pointer', fontSize:12, padding:0, opacity:0.8 }}>✕</button>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          )
                        })()}
                      </div>
                    )}
                  </div>
                </div>
                {/* Series color pickers */}
                {ep.seriesValues?.length ? (
                  <div style={{ marginTop:8 }}>
                    <label style={SS.label}>Series Colors</label>
                    <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:4 }}>
                      {ep.seriesValues.map((sv, si) => {
                        const curColor = ep.labelColors?.[sv] || ep.labelColors?.[sv.toUpperCase()] || COLORS[si % COLORS.length]
                        return (
                          <div key={sv} style={{ display:'flex', alignItems:'center', gap:5, background:'#f9fafb', borderRadius:6, padding:'4px 8px', border:'1px solid #e5e7eb' }}>
                            <input type="color" value={curColor}
                              onChange={e => patch({ labelColors: { ...(ep.labelColors||{}), [sv]: e.target.value } })}
                              style={{ width:24, height:24, borderRadius:4, border:'1px solid #d1d5db', padding:1, cursor:'pointer', flexShrink:0 }} />
                            <span style={{ fontSize:11, fontWeight:700, color:'#374151', minWidth:40 }}>{sv}</span>
                            <input style={{ ...IS, width:80, fontSize:11, fontFamily:'monospace', padding:'2px 6px' }}
                              value={curColor}
                              onChange={e => patch({ labelColors: { ...(ep.labelColors||{}), [sv]: e.target.value } })}
                              placeholder="#000000" />
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
              <div style={{ marginTop:10 }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:6, background:'#f0f9ff', borderRadius:8, padding:'8px 12px', border:'1px solid #bae6fd' }}>
                  <label style={{ ...SS.label, color:'#0369a1', margin:0 }}>CYCLIC DIMENSIONS</label>
                  <button onClick={() => patch({ cyclicDims: [...((ep as any).cyclicDims||[]), ''] })}
                    style={{ ...SS.btn(true), fontSize:10, padding:'2px 8px' }}>+ Add Dim</button>
                </div>
                <div style={{ fontSize:11, color:'#0369a1', marginBottom:8, paddingLeft:4 }}>
                  Add columns here. A tab bar appears on the chart to switch X-axis dimension.
                </div>
              {((ep as any).cyclicDims || []).length === 0 && (
                <div style={{ fontSize:11, color:'#9ca3af' }}>No cyclic dims — chart uses Label Column below</div>
              )}
              {/* Column headers */}
              {((ep as any).cyclicDims || []).length > 0 && (
                <div style={{ display:'grid', gridTemplateColumns:'20px 1fr 1fr 28px 22px', gap:4, alignItems:'center', marginBottom:2, paddingLeft:2 }}>
                  <div />
                  <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', textTransform:'uppercase', letterSpacing:'.04em' }}>Column</div>
                  <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', textTransform:'uppercase', letterSpacing:'.04em' }}>Caption</div>
                  <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', textTransform:'uppercase', letterSpacing:'.04em' }}>Color</div>
                  <div />
                </div>
              )}
              {((ep as any).cyclicDims || []).map((d: string, i: number) => {
                const captions: string[] = (ep as any).cyclicDimCaptions || []
                const colors: string[]   = (ep as any).cyclicDimColors   || []
                const caption = captions[i] || ''
                const dimColor = colors[i] || '#0747bd'
                const patchDim = (col: string, cap: string, clr: string) => {
                  const dims = [...((ep as any).cyclicDims||[])]; dims[i] = col
                  const caps = [...((ep as any).cyclicDimCaptions||[])]; caps[i] = cap
                  const clrs = [...((ep as any).cyclicDimColors||[])]; clrs[i] = clr
                  patch({ cyclicDims: dims, cyclicDimCaptions: caps, cyclicDimColors: clrs } as any)
                }
                const removeDim = () => {
                  const dims = ((ep as any).cyclicDims||[]).filter((_:string,j:number)=>j!==i)
                  const caps = ((ep as any).cyclicDimCaptions||[]).filter((_:string,j:number)=>j!==i)
                  const clrs = ((ep as any).cyclicDimColors||[]).filter((_:string,j:number)=>j!==i)
                  patch({ cyclicDims: dims, cyclicDimCaptions: caps, cyclicDimColors: clrs } as any)
                }
                return (
                  <div key={i} style={{ display:'grid', gridTemplateColumns:'20px 1fr 1fr 28px 22px', gap:4, alignItems:'center', marginBottom:5 }}>
                    <div style={{ fontSize:11, fontWeight:700, color:'#0747bd', textAlign:'center' }}>{i+1}</div>
                    {/* Column — dropdown when fields available, else text input */}
                    {availableFields.length > 0 ? (
                      <select style={{ ...SS.inputDark, fontSize:11 }} value={d}
                        onChange={e => {
                          const col = e.target.value
                          // Reset caption when column is cleared
                          patchDim(col, col ? caption : '', dimColor)
                        }}>
                        <option value=''>— column —</option>
                        {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                      </select>
                    ) : (
                      <input style={{ ...SS.inputDark, fontSize:11 }} value={d}
                        placeholder='e.g. CURRENCY'
                        onChange={e => patchDim(e.target.value, e.target.value ? caption : '', dimColor)} />
                    )}
                    {/* Caption — free-text label shown on the tab */}
                    <input style={{ ...SS.inputDark, fontSize:11 }} value={caption}
                      placeholder={d || 'tab label'}
                      onChange={e => patchDim(d, e.target.value, dimColor)} />
                    {/* Color picker for this dim's active-tab color */}
                    <input type='color' value={dimColor}
                      onChange={e => patchDim(d, caption, e.target.value)}
                      title='Tab active color'
                      style={{ width:28, height:28, borderRadius:4, border:'1px solid #374151', padding:1, cursor:'pointer', background:'none' }} />
                    {/* Remove */}
                    <button onClick={removeDim}
                      style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:14, lineHeight:1 }}
                      onMouseEnter={e=>(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}
                      onMouseLeave={e=>(e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}>✕</button>
                  </div>
                )
              })}
            </div>
            </div>
          )}
          {ep.type!=='text' && ep.type!=='kpi' && ep.type!=='kpi-multi' && ep.type!=='table-custom' && (
            <>
              {SH('Data Columns','📊')}
              <div>
                <label style={SS.label}>Label Column</label>
                {((ep as any).dataSource ?? 'Dataset') === 'Dataset' ? (
                  <select style={IS} value={ep.labelCol||''} onChange={e => patch({ labelCol: e.target.value })}>
                    <option value="">— select column —</option>
                    {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}{f.sample ? ` (${f.sample})` : ''}</option>)}
                  </select>
                ) : (
                  <input style={IS} value={ep.labelCol} onChange={e => patch({ labelCol:e.target.value })} placeholder="label" />
                )}
              </div>
              <div>
                <label style={SS.label}>Value Column</label>
                {/* Mode toggle: Column vs Formula */}
                <div style={{ display:'flex', gap:0, marginBottom:6, background:'#f1f5f9', borderRadius:6, padding:2, width:'fit-content' }}>
                  {(['Column','Formula'] as const).map(m => {
                    const isFormula = (ep as any).aggType === 'expr'
                    const active = m === 'Formula' ? isFormula : !isFormula
                    return (
                      <button key={m} onClick={() => patch({ aggType: m === 'Formula' ? 'expr' : 'sum' } as any)}
                        style={{ padding:'3px 12px', borderRadius:5, border:'none', fontSize:11, fontWeight:600, cursor:'pointer',
                          background: active ? '#fff' : 'transparent',
                          color: active ? '#0747bd' : '#6b7280',
                          boxShadow: active ? '0 1px 3px rgba(0,0,0,.12)' : 'none',
                          transition:'all .15s' }}>
                        {m === 'Formula' ? '∑ Formula' : '⬛ Column'}
                      </button>
                    )
                  })}
                </div>
                {(ep as any).aggType === 'expr' ? (
                  <div>
                    <input style={IS} value={ep.expr||''} onChange={e => patch({ expr: e.target.value||undefined })}
                      placeholder="e.g. (qty / total) * 100  or  (planqty / totalplanqty) * 100" />
                    <div style={{ fontSize:10, color:'#6b7280', marginTop:3 }}>
                      Use column names as variables:
                      <div style={{ display:'flex', gap:3, flexWrap:'wrap', marginTop:3 }}>
                        {availableFields.map(f => (
                          <code key={f.name}
                            onClick={() => patch({ expr: ((ep.expr||'') + (ep.expr ? ' ' : '') + f.name) })}
                            style={{ padding:'1px 5px', background:'#f1f5f9', borderRadius:3, cursor:'pointer', fontSize:10, border:'1px solid #e2e8f0' }}
                            title="Click to insert">
                            {f.name}
                          </code>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {((ep as any).dataSource ?? 'Dataset') === 'Dataset' ? (
                      <select style={IS} value={ep.valueCol||''} onChange={e => patch({ valueCol: e.target.value })}>
                        <option value="">— select column —</option>
                        {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}{f.sample ? ` (${f.sample})` : ''}</option>)}
                      </select>
                    ) : (
                      <input style={IS} value={ep.valueCol} onChange={e => patch({ valueCol:e.target.value })} placeholder="value" />
                    )}
                    <div style={{ display:'flex', gap:4, marginTop:4, flexWrap:'wrap' }}>
                      {(['sum','count','avg','min','max'] as const).map(agg => (
                        <button key={agg} onClick={() => patch({ aggType: agg } as any)}
                          style={{ padding:'2px 10px', fontSize:11, fontWeight:600, borderRadius:5, cursor:'pointer',
                            border:`1px solid ${(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#0747bd':'#e5e7eb'}`,
                            background:(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#0747bd':'#f9fafb',
                            color:(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#fff':'#374151' }}>
                          {agg.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {/* Pie / Donut specific props */}
          {(ep.type==='pie' || ep.type==='donut') && (
            <div style={{ gridColumn:'1/-1', background:'#fdf4ff', border:'1px solid #e9d5ff', borderRadius:8, padding:'10px 12px' }}>
              <label style={{ ...SS.label, color:'#7e22ce', margin:'0 0 8px 0', display:'block' }}>PIE / DONUT OPTIONS</label>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:8, marginBottom:8 }}>
                {([
                  ['Show Labels', 'showBarLabel', true],
                  ['Show Legend', 'showLegend',   true],
                  ['Tooltip',     'showTooltip',  true],
                  ['Multi-Color', 'colors',       false],
                ] as [string, string, boolean][]).map(([lbl, key, defaultOn]) => {
                  const isOn = key === 'colors' ? !!(ep.colors?.length) : ((ep as any)[key] ?? defaultOn)
                  return (
                    <label key={key} style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', fontSize:12, fontWeight:600, color:'#374151' }}>
                      <div onClick={() => {
                        if (key === 'colors') { patch({ colors: isOn ? [] : [...COLORS] }); return }
                        patch({ [key]: !isOn } as any)
                      }}
                        style={{ width:34, height:18, borderRadius:9, background:isOn?'#7e22ce':'#d1d5db', position:'relative', cursor:'pointer', transition:'background .15s', flexShrink:0 }}>
                        <div style={{ position:'absolute', top:2, left:isOn?16:2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                      </div>
                      {lbl}
                    </label>
                  )
                })}
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 80px 80px 80px 80px 80px', gap:8 }}>
                <div><label style={SS.label}>Legend Position</label>
                  <select style={IS} value={ep.legendPosition||'bottom'} onChange={e => patch({ legendPosition: e.target.value as any })}>
                    <option value="bottom">Bottom</option>
                    <option value="top">Top</option>
                    <option value="right">Right</option>
                  </select></div>
                <div><label style={SS.label}>Number Format</label>
                  <select style={IS} value={ep.numFormat||'auto'} onChange={e => patch({ numFormat: e.target.value as any })}>
                    <option value="auto">Auto</option>
                    <option value="full">Full</option>
                    <option value="K">K</option>
                    <option value="L">L</option>
                    <option value="Cr">Cr</option>
                  </select></div>
                <div><label style={SS.label}>Prefix</label>
                  <input style={IS} value={ep.prefix||''} onChange={e => patch({ prefix: e.target.value||undefined })} placeholder="₹" /></div>
                <div><label style={SS.label}>Suffix</label>
                  <input style={IS} value={ep.suffix||''} onChange={e => patch({ suffix: e.target.value||undefined })} placeholder="%" /></div>
                <div><label style={SS.label}>Decimals</label>
                  <input type="number" style={IS} min={0} max={4} value={ep.decimals??''} placeholder="auto"
                    onChange={e => patch({ decimals: e.target.value ? parseInt(e.target.value) : undefined })} /></div>
                <div><label style={SS.label}>Inner R%</label>
                  <input style={IS} value={(ep as any).donutInnerRadius ?? ''} placeholder="55%"
                    onChange={e => patch({ donutInnerRadius: e.target.value || undefined } as any)} /></div>
                <div><label style={SS.label}>Outer R%</label>
                  <input style={IS} value={(ep as any).donutOuterRadius ?? ''} placeholder="70%"
                    onChange={e => patch({ donutOuterRadius: e.target.value || undefined } as any)} /></div>
              </div>
              {/* Click Filter + Click Action */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginTop:8 }}>
                <div>
                  <label style={SS.label}>Click Filter Column</label>
                  <input style={IS} value={ep.clickFilter||''} onChange={e => patch({ clickFilter: e.target.value||undefined })}
                    placeholder="e.g. status — clicking a slice filters panels" />
                </div>
                <div>
                  <label style={SS.label}>Click Action</label>
                  <input style={IS} value={ep.clickAction||''} onChange={e => patch({ clickAction: e.target.value||undefined })}
                    placeholder="setFilter('status', bar)" />
                </div>
              </div>
            </div>
          )}

          {ep.type==='kpi' && (
            <>
              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Panel Name (scope variable for expr)</label>
                <input style={IS} value={(ep as any).name||''} onChange={e => patch({ name: e.target.value||undefined } as any)}
                  placeholder="e.g. early, ontime, planned — used in other panels' expr" />
              </div>
              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Expression (overrides SQL value)</label>
                <input style={IS} value={ep.expr||''} onChange={e => patch({ expr: e.target.value||undefined })}
                  placeholder="e.g. (planqty/totalplanqty)*100  or  (aa/totalrow)*100" />
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:4 }}>
                  Variables: any <code>valueCol</code> name from other panels, or panel title (lowercased, underscored)
                </div>
              </div>

              {/* ── KPI Multi-value metrics ── */}
              <div style={{ gridColumn:'1/-1', borderTop:'1px solid #f0f0f0', paddingTop:12 }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:8 }}>
                  <label style={{ ...SS.label, margin:0 }}>METRIC ROWS (optional — adds multiple values)</label>
                  <button onClick={() => patch({ metrics:[...(ep.metrics||[]),{ label:'', valueCol:'', aggType:'sum' as const }] })}
                    style={{ ...SS.btn(true), fontSize:11, padding:'2px 8px' }}>+ Add</button>
                </div>
                {(ep.metrics||[]).map((m, i) => {
                  const updateM = (upd: Partial<CMetric>) => {
                    const ms = [...(ep.metrics||[])]; ms[i]={ ...ms[i], ...upd }; patch({ metrics:ms })
                  }
                  return (
                    <div key={i} style={{ marginBottom:8, background:'#f8fafc', borderRadius:6, padding:'8px 10px' }}>
                      <div style={{ display:'grid', gridTemplateColumns:'80px 1fr 28px', gap:6, marginBottom:4, alignItems:'center' }}>
                        <div>
                          <label style={{ ...SS.label, marginBottom:2 }}>Agg</label>
                          <select style={{ ...IS, fontSize:11, padding:'4px 6px' }} value={m.aggType||'sum'}
                            onChange={e => updateM({ aggType: e.target.value as CMetric['aggType'] })}>
                            <option value="sum">SUM</option>
                            <option value="count">COUNT</option>
                            <option value="avg">AVG</option>
                            <option value="max">MAX</option>
                            <option value="min">MIN</option>
                            <option value="expr">Expr</option>
                          </select>
                        </div>
                        <div>
                          <label style={{ ...SS.label, marginBottom:2 }}>Value Column</label>
                          {m.aggType === 'expr' ? (
                            <input style={{ ...IS, fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}
                              value={m.expr||''} placeholder="{planqty}/{poqty}*100"
                              onChange={e => updateM({ expr: e.target.value })} />
                          ) : (
                            <select style={{ ...IS, fontSize:11 }} value={m.valueCol}
                              onChange={e => updateM({ valueCol: e.target.value })}>
                              <option value="">— column —</option>
                              {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                            </select>
                          )}
                        </div>
                        <button onClick={() => patch({ metrics:(ep.metrics||[]).filter((_,j)=>j!==i) })}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16, marginTop:16 }}
                          onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.color='#dc2626'}
                          onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}>✕</button>
                      </div>
                      {m.aggType !== 'expr' && (
                        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                          {m.panelExpr !== undefined ? (
                            <>
                              <span style={{ fontSize:10, fontWeight:700, color:'#0747bd', minWidth:36, cursor:'pointer' }}
                                title="Clear expression" onClick={() => updateM({ panelExpr: undefined })}>EXPR ×</span>
                              <input style={{ ...IS, flex:1, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:'3px 6px', borderColor:'#0747bd' }}
                                value={m.panelExpr||''} placeholder="(planqty/totalplanqty)*100"
                                onChange={e => updateM({ panelExpr: e.target.value||undefined })} />
                            </>
                          ) : (
                            <span style={{ fontSize:10, fontWeight:600, color:'#9ca3af', cursor:'pointer', textDecoration:'underline', textDecorationStyle:'dotted' as any }}
                              onClick={() => updateM({ panelExpr: '' })}>+ Cross-panel expr</span>
                          )}
                          <input type="number" style={{ ...IS, width:50, fontSize:11, padding:'3px 6px', textAlign:'center' as const }}
                            value={m.decimals??''} placeholder="dec"
                            onChange={e => updateM({ decimals: e.target.value==='' ? undefined : parseInt(e.target.value) })} />
                        </div>
                      )}
                      {m.aggType === 'expr' && (
                        <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                          <input type="number" style={{ ...IS, width:50, fontSize:11, padding:'3px 6px', textAlign:'center' as const }}
                            value={m.decimals??''} placeholder="dec"
                            onChange={e => updateM({ decimals: e.target.value==='' ? undefined : parseInt(e.target.value) })} />
                        </div>
                      )}
                      {/* WHERE condition */}
                      <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:4 }}>
                        <span style={{ fontSize:10, fontWeight:700, color:'#9ca3af', minWidth:36 }}>WHERE</span>
                        <input style={{ ...IS, flex:1, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:'3px 6px' }}
                          value={m.filterExpr||''} placeholder="status=Early  OR  qty>0"
                          onChange={e => updateM({ filterExpr: e.target.value||undefined })} />
                      </div>
                    </div>
                  )
                })}
              </div>

              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Value Column</label>
                {numFields.length > 0 && (
                  <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginBottom:6 }}>
                    {numFields.map(f => (
                      <button key={f.name} onClick={() => patch({ valueCol: f.name })}
                        style={{ padding:'4px 12px', fontSize:12, fontWeight:600, borderRadius:6,
                          border:`1px solid ${ep.valueCol===f.name?'#0747bd':'#e5e7eb'}`,
                          background:ep.valueCol===f.name?'#0747bd':'#f9fafb',
                          color:ep.valueCol===f.name?'#fff':'#374151', cursor:'pointer' }}>
                        {f.name}{f.sample && <span style={{ fontSize:10, opacity:0.7, marginLeft:4 }}>{f.sample}</span>}
                      </button>
                    ))}
                  </div>
                )}
                <input style={IS} value={ep.valueCol} onChange={e => patch({ valueCol:e.target.value })} placeholder="value" />
                <div style={{ display:'flex', gap:4, marginTop:4 }}>
                  {(['sum','count','avg','min','max'] as const).map(agg => (
                    <button key={agg} onClick={() => patch({ aggType: agg } as any)}
                      style={{ padding:'2px 10px', fontSize:11, fontWeight:600, borderRadius:5, cursor:'pointer',
                        border:`1px solid ${(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#0747bd':'#e5e7eb'}`,
                        background:(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#0747bd':'#f9fafb',
                        color:(ep as any).aggType===agg||(!((ep as any).aggType)&&agg==='sum')?'#fff':'#374151' }}>
                      {agg.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>WHERE Condition (optional)</label>
                <input style={{ ...IS, fontFamily:"'JetBrains Mono', monospace", fontSize:12 }}
                  value={ep.filterExpr||''} onChange={e => patch({ filterExpr: e.target.value||undefined })}
                  placeholder="status=EARLY  OR  status=ONTIME AND qty>0" />
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:3 }}>Filter rows before summing. e.g. status=EARLY · type=FABRIC</div>
              </div>
              <div>
                <label style={SS.label}>Header Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.headerColor||ep.color||'#0747bd'} onChange={e => patch({ headerColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.headerColor||''} onChange={e => patch({ headerColor:e.target.value||undefined })} placeholder="leave blank = no header" />
                </div>
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:2 }}>Leave blank to hide header bar</div>
              </div>
              <div>
                <label style={SS.label}>Header Text Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.headerTextColor||'#ffffff'} onChange={e => patch({ headerTextColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.headerTextColor||''} onChange={e => patch({ headerTextColor:e.target.value||undefined })} placeholder="#ffffff" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Title Align</label>
                <select style={IS} value={ep.titleAlign||'center'} onChange={e => patch({ titleAlign: e.target.value as any })}>
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                </select>
              </div>
              <div>
                <label style={SS.label}>Body Background</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.bodyBg||'#ffffff'} onChange={e => patch({ bodyBg:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.bodyBg||''} onChange={e => patch({ bodyBg:e.target.value||undefined })} placeholder="#ffffff" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Value / Text Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.bodyColor||ep.color||'#0747bd'} onChange={e => patch({ bodyColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.bodyColor||''} onChange={e => patch({ bodyColor:e.target.value||undefined })} placeholder="#0747bd" />
                </div>
              </div>
              <div><label style={SS.label}>Sub Label</label><input style={IS} value={ep.subLabel||''} onChange={e => patch({ subLabel:e.target.value })} placeholder="Total Sales" /></div>
              <div><label style={SS.label}>Prefix</label><input style={IS} value={ep.prefix||''} onChange={e => patch({ prefix:e.target.value })} placeholder="₹" /></div>
              <div><label style={SS.label}>Suffix</label><input style={IS} value={ep.suffix||''} onChange={e => patch({ suffix:e.target.value })} placeholder="Cr" /></div>
              <div>
                <label style={SS.label}>Number Format</label>
                <select style={IS} value={ep.numFormat||'auto'} onChange={e => patch({ numFormat: e.target.value as any })}>
                  <option value="auto">Auto (K/L/Cr)</option>
                  <option value="full">Full (1,08,567)</option>
                  <option value="K">K (thousands)</option>
                  <option value="L">L (lakhs)</option>
                  <option value="Cr">Cr (crores)</option>
                </select>
              </div>
              <div>
                <label style={SS.label}>Decimal Places</label>
                <input type="number" min={0} max={6} style={IS} value={ep.decimals??''} placeholder="auto"
                  onChange={e => patch({ decimals: e.target.value==='' ? undefined : parseInt(e.target.value) })} />
              </div>
              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Click Action (optional)</label>
                <input style={{ ...IS, fontFamily:"'JetBrains Mono', monospace", fontSize:12 }}
                  value={ep.clickAction||''} onChange={e => patch({ clickAction: e.target.value||undefined })}
                  placeholder="setFilter('status','EARLY')" />
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:3 }}>Use <code>setFilter('col','val')</code> to filter panels.</div>
              </div>
            </>
          )}

          {ep.type==='kpi-multi' && (
            <>
              <div>
                <label style={SS.label}>Header Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.headerColor||ep.color||'#0747bd'} onChange={e => patch({ headerColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.headerColor||''} onChange={e => patch({ headerColor:e.target.value })} placeholder="#0747bd" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Header Text Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.headerTextColor||'#ffffff'} onChange={e => patch({ headerTextColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.headerTextColor||''} onChange={e => patch({ headerTextColor:e.target.value||undefined })} placeholder="#ffffff" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Prefix</label>
                <input style={IS} value={ep.prefix||''} onChange={e => patch({ prefix:e.target.value })} placeholder="₹" />
              </div>
              <div>
                <label style={SS.label}>Body Background</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.bodyBg||'#ffffff'} onChange={e => patch({ bodyBg:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.bodyBg||''} onChange={e => patch({ bodyBg:e.target.value||undefined })} placeholder="#ffffff" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Body Text Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.bodyColor||'#111827'} onChange={e => patch({ bodyColor:e.target.value })}
                    style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2 }} />
                  <input style={{ ...IS, flex:1 }} value={ep.bodyColor||''} onChange={e => patch({ bodyColor:e.target.value||undefined })} placeholder="#111827" />
                </div>
              </div>
              <div>
                <label style={SS.label}>Number Format</label>
                <select style={IS} value={ep.numFormat||'auto'} onChange={e => patch({ numFormat: e.target.value as any })}>
                  <option value="auto">Auto (K/L/Cr)</option>
                  <option value="full">Full (1,08,567)</option>
                  <option value="K">K (thousands)</option>
                  <option value="L">L (lakhs)</option>
                  <option value="Cr">Cr (crores)</option>
                </select>
              </div>

              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Click Action (optional)</label>
                <input style={{ ...IS, fontFamily:"'JetBrains Mono', monospace", fontSize:12 }}
                  value={ep.clickAction||''}
                  onChange={e => patch({ clickAction: e.target.value||undefined })}
                  placeholder="setFilter('status','EARLY')" />
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:4 }}>
                  Clicking the card executes this action. Use <code>setFilter('col','val')</code> to filter panels.
                </div>
              </div>

              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Metrics — click number fields to add</label>
                {numFields.length > 0 && (
                  <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginBottom:8 }}>
                    {numFields.map(f => (
                      <button key={f.name} onClick={() => {
                        if (!(ep.metrics||[]).find(m => m.valueCol === f.name))
                          patch({ metrics: [...(ep.metrics||[]), { label: f.name.toUpperCase(), valueCol: f.name }] })
                      }} style={{ padding:'3px 10px', fontSize:11, fontWeight:600, borderRadius:5, border:'1px solid #d1d5db', background:'#f9fafb', color:'#374151', cursor:'pointer' }}>
                        + {f.name}
                      </button>
                    ))}
                  </div>
                )}

                {/* Header row */}
                <div style={{ display:'grid', gridTemplateColumns:'90px 70px 1fr 1fr 46px 28px', gap:4, marginBottom:4 }}>
                  {['Label','Agg','Value Col','Total (%)','Dec',''].map(h => (
                    <span key={h} style={{ fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase' as const }}>{h}</span>
                  ))}
                </div>

                {(ep.metrics||[]).map((m, i) => {
                  const updateM = (upd: Partial<CMetric>) => {
                    const ms = [...(ep.metrics||[])]
                    ms[i] = { ...ms[i], ...upd }
                    patch({ metrics: ms })
                  }
                  return (
                    <React.Fragment key={i}>
                      <div style={{ display:'grid', gridTemplateColumns:'90px 70px 1fr 1fr 46px 28px', gap:4, marginBottom:4 }}>
                        <input style={{ ...IS, padding:'5px 8px', fontSize:11 }} value={m.label}
                          onChange={e => updateM({ label: e.target.value })} placeholder="Label" />
                        <select style={{ ...IS, padding:'5px 4px', fontSize:11 }} value={m.aggType||'sum'}
                          onChange={e => updateM({ aggType: e.target.value as CMetric['aggType'] })}>
                          <option value="sum">SUM</option>
                          <option value="count">COUNT</option>
                          <option value="avg">AVG</option>
                          <option value="max">MAX</option>
                          <option value="min">MIN</option>
                          <option value="%">%</option>
                          <option value="expr">Expr</option>
                        </select>
                        {m.aggType === 'expr' ? (
                          <input style={{ ...IS, fontSize:11, fontFamily:"'JetBrains Mono', monospace", gridColumn:'3/5' }}
                            value={m.expr||''} placeholder="{planqty}/{poqty}*100"
                            onChange={e => updateM({ expr: e.target.value })} />
                        ) : (
                          <>
                            <select style={{ ...IS, fontSize:11 }} value={m.valueCol}
                              onChange={e => updateM({ valueCol: e.target.value })}>
                              <option value="">— value col —</option>
                              {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                            </select>
                            <div style={{ display:'flex', flexDirection:'column' as const, gap:2 }}>
                              <select style={{ ...IS, fontSize:11, padding:'5px 4px' }} value={m.totalCol||''}
                                onChange={e => updateM({ totalCol: e.target.value||undefined })}>
                                <option value="">— total % —</option>
                                <option value="__count__">Count (all rows)</option>
                                <option value="__expr__">Expr…</option>
                                {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                              </select>
                              {(m.totalCol === '__expr__' || (m.totalCol && m.totalCol.includes('{') )) && (
                                <input style={{ ...IS, fontSize:11, fontFamily:"'JetBrains Mono', monospace", padding:'4px 6px' }}
                                  value={m.totalCol === '__expr__' ? '' : m.totalCol}
                                  placeholder="{poqty}+{planqty}"
                                  onChange={e => updateM({ totalCol: e.target.value||undefined })} />
                              )}
                            </div>
                          </>
                        )}
                        <input type="number" style={{ ...IS, padding:'5px 4px', fontSize:11, textAlign:'center' as const }}
                          value={m.decimals??''} placeholder="0"
                          onChange={e => updateM({ decimals: e.target.value==='' ? undefined : parseInt(e.target.value) })} />
                        <button onClick={() => patch({ metrics:(ep.metrics||[]).filter((_,j)=>j!==i) })}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16 }}
                          onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                          onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
                      </div>
                      {/* WHERE filter for this metric */}
                      <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:4 }}>
                        <span style={{ fontSize:10, fontWeight:700, color:'#9ca3af', minWidth:36 }}>WHERE</span>
                        <input style={{ ...IS, flex:1, fontSize:11, fontFamily:"'JetBrains Mono', monospace", padding:'4px 8px' }}
                          value={m.filterExpr||''}
                          placeholder="status=Early  OR  qty>0 AND type=FABRIC"
                          onChange={e => updateM({ filterExpr: e.target.value||undefined })} />
                      </div>
                      {/* Cross-panel expression */}
                      <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:8 }}>
                        <span style={{ fontSize:10, fontWeight:700, color:'#0747bd', minWidth:36 }}>EXPR</span>
                        <input style={{ ...IS, flex:1, fontSize:11, fontFamily:"'JetBrains Mono', monospace", padding:'4px 8px', borderColor: m.panelExpr ? '#0747bd' : undefined }}
                          value={m.panelExpr||''}
                          placeholder="(planqty/totalplanqty)*100  — references other panel valueCol names"
                          onChange={e => updateM({ panelExpr: e.target.value||undefined })} />
                      </div>
                    </React.Fragment>
                  )
                })}

                <button onClick={() => patch({ metrics:[...(ep.metrics||[]),{ label:'LABEL', valueCol:'' }] })}
                  style={{ ...SS.btn(), width:'100%', marginTop:4, fontSize:11 }}>+ Add Metric Row</button>
                <div style={{ fontSize:11, color:'#9ca3af', marginTop:4 }}>
                  filterExpr: status=Early · qty{'>'} 0 · type=FABRIC · status!=Cancelled
                </div>
              </div>
            </>
          )}

          {ep.type==='table-custom' && (
            <div style={{ gridColumn:'1/-1' }}>
              <label style={SS.label}>Page Size</label>
              <input type="number" style={{ ...IS, marginBottom:10, width:100 }} value={ep.pageSize||200}
                onChange={e => patch({ pageSize: parseInt(e.target.value)||200 })} />

              {/* Table header colors */}
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginBottom:10 }}>
                <div>
                  <label style={SS.label}>Header Background</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableHeaderBg||'#1e293b'} onChange={e => patch({ tableHeaderBg: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableHeaderBg||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableHeaderBg: v||undefined }) }} placeholder="#1e293b" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Header Text Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableHeaderColor||'#ffffff'} onChange={e => patch({ tableHeaderColor: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableHeaderColor||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableHeaderColor: v||undefined }) }} placeholder="#ffffff" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Group L1 Background</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={(ep.tableGroupBg||[])[0]||'#1e3a5f'} onChange={e => patch({ tableGroupBg: [e.target.value, (ep.tableGroupBg||[])[1]||'#2d4a6b'] })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={(ep.tableGroupBg||[])[0]||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableGroupBg: [v||'#1e3a5f',(ep.tableGroupBg||[])[1]||'#2d4a6b'] }) }} placeholder="#1e3a5f" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Group L1 Text Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={(ep.tableGroupColor||[])[0]||'#ffffff'} onChange={e => patch({ tableGroupColor: [e.target.value, (ep.tableGroupColor||[])[1]||'#e2e8f0'] })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={(ep.tableGroupColor||[])[0]||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableGroupColor: [v||'#ffffff',(ep.tableGroupColor||[])[1]||'#e2e8f0'] }) }} placeholder="#ffffff" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Group L2 Background</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={(ep.tableGroupBg||[])[1]||'#2d4a6b'} onChange={e => patch({ tableGroupBg: [(ep.tableGroupBg||[])[0]||'#1e3a5f', e.target.value] })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={(ep.tableGroupBg||[])[1]||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableGroupBg: [(ep.tableGroupBg||[])[0]||'#1e3a5f',v||'#2d4a6b'] }) }} placeholder="#2d4a6b" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Group L2 Text Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={(ep.tableGroupColor||[])[1]||'#e2e8f0'} onChange={e => patch({ tableGroupColor: [(ep.tableGroupColor||[])[0]||'#fff', e.target.value] })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={(ep.tableGroupColor||[])[1]||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableGroupColor: [(ep.tableGroupColor||[])[0]||'#ffffff',v||'#e2e8f0'] }) }} placeholder="#e2e8f0" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Row Background</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableBodyBg||'#ffffff'} onChange={e => patch({ tableBodyBg: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableBodyBg||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableBodyBg: v||undefined }) }} placeholder="#ffffff" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Alt Row Background</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableAltBg||'#f8fafc'} onChange={e => patch({ tableAltBg: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableAltBg||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableAltBg: v||undefined }) }} placeholder="#f8fafc" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Row Text Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableBodyColor||'#111827'} onChange={e => patch({ tableBodyColor: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableBodyColor||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableBodyColor: v||undefined }) }} placeholder="#111827" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Row Border Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableRowBorder||'#e5e7eb'} onChange={e => patch({ tableRowBorder: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableRowBorder||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableRowBorder: v||undefined }) }} placeholder="#e5e7eb" />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Cell Border Color</label>
                  <div style={{ display:'flex', gap:4 }}>
                    <input type="color" value={ep.tableCellBorder||'#f1f5f9'} onChange={e => patch({ tableCellBorder: e.target.value })}
                      style={{ width:32, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:1 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ep.tableCellBorder||''} onChange={e => { const v=e.target.value; if(!v||v.match(/^#[0-9a-fA-F]{6}$/)) patch({ tableCellBorder: v||undefined }) }} placeholder="#f1f5f9" />
                  </div>
                </div>
              </div>
              <label style={SS.label}>Group By (select fields in order)</label>
              <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginBottom:6 }}>
                {availableFields.map(f => {
                  const idx = (ep.groupBy||[]).indexOf(f.name)
                  const active = idx >= 0
                  return (
                    <button key={f.name} onClick={() => {
                      const gb = [...(ep.groupBy||[])]
                      if (active) gb.splice(idx, 1)
                      else gb.push(f.name)
                      patch({ groupBy: gb })
                    }} style={{ padding:'3px 10px', fontSize:11, borderRadius:5, border:`1px solid ${active?'#0747bd':'#e5e7eb'}`, background:active?'#eff6ff':'#f9fafb', color:active?'#0747bd':'#374151', cursor:'pointer', fontWeight:active?700:400 }}>
                      {active && <span style={{ marginRight:4, fontSize:10, fontWeight:800 }}>{idx+1}</span>}
                      {f.name}
                    </button>
                  )
                })}
              </div>
              {(ep.groupBy||[]).length > 0 && (
                <div style={{ fontSize:11, color:'#6b7280', marginBottom:6 }}>
                  Grouping: {(ep.groupBy||[]).join(' → ')}
                  <button onClick={() => patch({ groupBy: [], groupMeta: [] })} style={{ marginLeft:8, background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:11 }}>Clear</button>
                </div>
              )}

              {/* Sort By */}
              <label style={SS.label}>Sort Rows By</label>
              <div style={{ marginBottom:10 }}>
                {(ep.sortBy||[]).map((s, si) => (
                  <div key={si} style={{ display:'flex', gap:6, alignItems:'center', marginBottom:4 }}>
                    <select style={{ ...IS, flex:1, fontSize:11 }} value={s.col}
                      onChange={e => { const sb=[...(ep.sortBy||[])]; sb[si]={...sb[si],col:e.target.value}; patch({sortBy:sb}) }}>
                      <option value="">— column —</option>
                      {availableFields.map(f=><option key={f.name} value={f.name}>{f.name}</option>)}
                    </select>
                    <select style={{ ...IS, width:80, fontSize:11 }} value={s.dir}
                      onChange={e => { const sb=[...(ep.sortBy||[])]; sb[si]={...sb[si],dir:e.target.value as 'asc'|'desc'}; patch({sortBy:sb}) }}>
                      <option value="asc">ASC ↑</option>
                      <option value="desc">DESC ↓</option>
                    </select>
                    <button onClick={() => patch({ sortBy:(ep.sortBy||[]).filter((_,j)=>j!==si) })}
                      style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16 }}
                      onMouseEnter={e=>{(e.currentTarget as HTMLButtonElement).style.color='#dc2626'}}
                      onMouseLeave={e=>{(e.currentTarget as HTMLButtonElement).style.color='#d1d5db'}}>✕</button>
                  </div>
                ))}
                <button onClick={() => patch({ sortBy:[...(ep.sortBy||[]),{col:'',dir:'asc'}] })}
                  style={{ ...SS.btn(), fontSize:11, padding:'3px 10px' }}>+ Add Sort</button>
              </div>
              {/* Group Meta — template + badge counts per level */}
              {(ep.groupBy||[]).map((gf, gi) => (
                <div key={gi} style={{ marginBottom:8, padding:'8px 10px', border:'1px solid #e5e7eb', borderRadius:6, background:'#f9fafb' }}>
                  <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', marginBottom:6 }}>LEVEL {gi+1}: {gf.toUpperCase()} GROUP HEADER</div>
                  <label style={{ fontSize:10, color:'#9ca3af', display:'block', marginBottom:3 }}>Extra info template (use {'{'}fieldname{'}'}):</label>
                  <input style={{ ...IS, fontSize:11, fontFamily:'monospace', marginBottom:6 }}
                    value={(ep.groupMeta||[])[gi]?.template || ''}
                    placeholder={`{buyer} · Del {deldate} · {proseq} tasks`}
                    onChange={e => {
                      const meta = [...(ep.groupMeta||[])]
                      while (meta.length <= gi) meta.push({})
                      meta[gi] = { ...meta[gi], template: e.target.value }
                      patch({ groupMeta: meta })
                    }} />
                  <label style={{ fontSize:10, color:'#9ca3af', display:'block', marginBottom:3 }}>Badge counts column (shows colored count pills):</label>
                  <select style={{ ...IS, fontSize:11, marginBottom:6 }}
                    value={(ep.groupMeta||[])[gi]?.badgeCounts || ''}
                    onChange={e => {
                      const meta = [...(ep.groupMeta||[])]
                      while (meta.length <= gi) meta.push({})
                      meta[gi] = { ...meta[gi], badgeCounts: e.target.value || undefined }
                      patch({ groupMeta: meta })
                    }}>
                    <option value="">— none —</option>
                    {(ep.customColumns||[]).filter(c => c.badge).map(c => (
                      <option key={c.fields[0]} value={c.fields[0]}>{c.header} ({c.fields[0]})</option>
                    ))}
                    {availableFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                  </select>
                  {(ep.groupMeta||[])[gi]?.badgeCounts && (
                    <>
                      <label style={{ fontSize:10, color:'#9ca3af', display:'block', marginBottom:3 }}>Badge order (space separated):</label>
                      <input style={{ ...IS, fontSize:11, fontFamily:'monospace', marginBottom:6 }}
                        value={(ep.groupMeta||[])[gi]?.badgeOrder?.join(' ') || ''}
                        placeholder="EARLY ONTIME DUE DELAY OVERDUE"
                        onChange={e => {
                          const meta = [...(ep.groupMeta||[])]
                          while (meta.length <= gi) meta.push({})
                          meta[gi] = { ...meta[gi], badgeOrder: e.target.value ? e.target.value.split(/[\s,]+/).map(s=>s.trim()).filter(Boolean) : undefined }
                          patch({ groupMeta: meta })
                        }} />
                      <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                        <div onClick={() => {
                          const meta = [...(ep.groupMeta||[])]
                          while (meta.length <= gi) meta.push({})
                          meta[gi] = { ...meta[gi], badgeCountOnly: !meta[gi].badgeCountOnly }
                          patch({ groupMeta: meta })
                        }} style={{ width:32, height:18, borderRadius:9, cursor:'pointer', flexShrink:0, background:(ep.groupMeta||[])[gi]?.badgeCountOnly?'#0747bd':'#d1d5db', position:'relative', transition:'background .15s' }}>
                          <div style={{ position:'absolute', top:2, left:(ep.groupMeta||[])[gi]?.badgeCountOnly?14:2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                        </div>
                        <span style={{ fontSize:11, color:'#374151' }}>Count only (hide status label)</span>
                      </div>
                    </>
                  )}
                </div>
              ))}
              {/* Column resize: users drag a header edge in css-app (widths kept per user) */}
              <div style={{ display:'flex', alignItems:'center', gap:8, margin:'4px 0 10px', flexWrap:'wrap' }}>
                <div onClick={() => patch({ colResize: ep.colResize === false ? undefined : false })}
                  style={{ width:32, height:18, borderRadius:9, cursor:'pointer', background: ep.colResize !== false ? '#0747bd' : '#d1d5db', position:'relative', transition:'background .15s', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left: ep.colResize !== false ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color:'#374151' }}>Column resize <span style={{ color:'#9ca3af' }}>— drag a header edge (double-click resets)</span></span>
                <button
                  title="Copy the widths you dragged in the preview into each column's Width (the default for every user)"
                  onClick={() => {
                    let w: Record<string, number> = {}
                    try { w = JSON.parse(localStorage.getItem(`cviewdev_colw_${ep.id}`) || '{}') || {} } catch { /* none */ }
                    if (!Object.keys(w).length) { alert('Drag the column edges in the preview first.'); return }
                    patch({ customColumns: (ep.customColumns || []).map(c => { const k = c.header || (c.fields || []).join('+'); return w[k] ? { ...c, width: w[k] } : c }) })
                  }}
                  style={{ padding:'3px 10px', fontSize:11, borderRadius:6, border:'1px solid #d1d5db', background:'#fff', cursor:'pointer', color:'#374151' }}>
                  Use widths from preview
                </button>
              </div>
              <label style={SS.label}>Custom Columns — drag to reorder</label>
              <div style={{ fontSize:11, color:'#9ca3af', marginBottom:8 }}>
                Each column can stack multiple fields vertically. Enable Badge for status columns. Width = default px (empty = automatic).
              </div>
              {(ep.customColumns||[]).map((col, ci) => {
                const updateCol = (upd: Partial<CTableColumn>) => {
                  const cols = [...(ep.customColumns||[])]
                  cols[ci] = { ...cols[ci], ...upd }
                  patch({ customColumns: cols })
                }
                return (
                  <div key={ci}
                    draggable
                    onDragStart={e => e.dataTransfer.setData('colIdx', String(ci))}
                    onDragOver={e => e.preventDefault()}
                    onDrop={e => {
                      e.preventDefault()
                      const fromIdx = parseInt(e.dataTransfer.getData('colIdx'))
                      if (fromIdx === ci) return
                      const cols = [...(ep.customColumns||[])]
                      const [moved] = cols.splice(fromIdx, 1)
                      cols.splice(ci, 0, moved)
                      patch({ customColumns: cols })
                    }}
                    style={{ ...SS.card, marginBottom:8, padding:10, border:'1px solid #e5e7eb', cursor:'default' }}>
                    <div style={{ display:'flex', gap:6, alignItems:'center', marginBottom:6 }}>
                      <span style={{ color:'#9ca3af', cursor:'grab', fontSize:16 }}>⠿</span>
                      <input style={{ ...IS, flex:1 }} value={col.header} placeholder="Column Header"
                        onChange={e => updateCol({ header: e.target.value })} />
                      <select style={{ ...IS, width:80 }} value={col.align||'left'} onChange={e => updateCol({ align: e.target.value as any })}>
                        <option value="left">Left</option>
                        <option value="center">Center</option>
                        <option value="right">Right</option>
                      </select>
                      <input type="number" min={0} style={{ ...IS, width:70 }} value={col.width ?? ''} placeholder="auto"
                        title="Default column width in px (empty = automatic). Users can still drag to resize when Column resize is on."
                        onChange={e => { const n = parseInt(e.target.value); updateCol({ width: Number.isFinite(n) && n >= 30 ? n : undefined }) }} />
                      <div style={{ display:'flex', alignItems:'center', gap:4 }}>
                        <span style={{ fontSize:11, color:'#6b7280' }}>Badge</span>
                        <div onClick={() => updateCol({ badge: !col.badge, ...(!col.badge ? { image: false } : {}) })} style={{ width:32, height:18, borderRadius:9, cursor:'pointer', background:col.badge?'#0747bd':'#d1d5db', position:'relative', transition:'background .15s' }}>
                          <div style={{ position:'absolute', top:2, left:col.badge?14:2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                        </div>
                      </div>
                      <div style={{ display:'flex', alignItems:'center', gap:4 }} title="Show the field's value (image path / URL) as an image">
                        <span style={{ fontSize:11, color:'#6b7280' }}>Image</span>
                        <div onClick={() => updateCol({ image: !col.image, ...(!col.image ? { badge: false } : {}) })} style={{ width:32, height:18, borderRadius:9, cursor:'pointer', background:col.image?'#0747bd':'#d1d5db', position:'relative', transition:'background .15s' }}>
                          <div style={{ position:'absolute', top:2, left:col.image?14:2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                        </div>
                      </div>
                      <button onClick={() => patch({ customColumns:(ep.customColumns||[]).filter((_,j)=>j!==ci) })}
                        style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16 }}
                        onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                        onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
                    </div>
                    {/* Fields picker */}
                    <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginBottom:6 }}>
                      {availableFields.map(f => (
                        <button key={f.name} onClick={() => {
                          if (!col.fields.includes(f.name)) updateCol({ fields: [...col.fields, f.name] })
                        }} style={{ padding:'2px 8px', fontSize:10, borderRadius:4, border:'1px solid #e5e7eb', background: col.fields.includes(f.name)?'#0747bd':'#f9fafb', color:col.fields.includes(f.name)?'#fff':'#374151', cursor:'pointer' }}>
                          {f.name}
                        </button>
                      ))}
                    </div>
                    {/* Selected fields */}
                    <div style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                      {col.fields.map((fld, fi) => (
                        <div key={fi} style={{ display:'flex', alignItems:'center', gap:4, padding:'2px 8px', borderRadius:4, background:'#eff6ff', color:'#1e3a8a', fontSize:11, fontFamily:'monospace', border:'1px solid #bfdbfe' }}>
                          {fld}
                          <span onClick={() => updateCol({ fields: col.fields.filter((_,j)=>j!==fi) })} style={{ cursor:'pointer', color:'#9ca3af' }}>×</span>
                        </div>
                      ))}
                    </div>
                    {/* Image options */}
                    {col.image && (
                      <div style={{ display:'flex', gap:10, alignItems:'center', marginTop:8, flexWrap:'wrap' }}>
                        <span style={{ fontSize:10, fontWeight:700, color:'#6b7280', letterSpacing:'0.05em' }}>IMAGE</span>
                        <label style={{ display:'flex', alignItems:'center', gap:4, fontSize:11, color:'#374151' }}>
                          Size
                          <input type="number" min={16} max={300} style={{ ...IS, width:64, fontSize:11 }} value={col.imageSize ?? ''} placeholder="40"
                            onChange={e => { const n = parseInt(e.target.value); updateCol({ imageSize: Number.isFinite(n) && n >= 16 ? n : undefined }) }} />
                          px
                        </label>
                        <select style={{ ...IS, width:110, fontSize:11 }} value={col.imageRound ? 'round' : 'square'}
                          onChange={e => updateCol({ imageRound: e.target.value === 'round' })}>
                          <option value="square">Square</option>
                          <option value="round">Round</option>
                        </select>
                        <span style={{ fontSize:10.5, color:'#9ca3af' }}>First field = image path / URL; click opens it</span>
                      </div>
                    )}
                    {/* Badge colors */}
                    {col.badge && (
                      <div style={{ marginTop:8 }}>
                        <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', letterSpacing:'0.05em', marginBottom:6 }}>BADGE COLORS</div>
                        {/* One colour for every value — no condition needed */}
                        <div style={{ display:'flex', gap:6, alignItems:'center', marginBottom:8, padding:'6px 8px', background:'#f9fafb', border:'1px solid #e5e7eb', borderRadius:6 }}>
                          <span style={{ fontSize:11, color:'#374151', flex:1 }}>Default colour <span style={{ color:'#9ca3af' }}>(all values)</span></span>
                          <input type="color" value={col.badgeColor || '#6b7280'}
                            onChange={e => updateCol({ badgeColor: e.target.value })}
                            style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2, flexShrink:0 }} />
                          <input style={{ ...IS, flex:'0 0 90px', fontSize:11, fontFamily:'monospace' }} value={col.badgeColor || ''}
                            onChange={e => updateCol({ badgeColor: e.target.value || undefined })} placeholder="auto" />
                          <span style={{ display:'inline-block', padding:'2px 10px', borderRadius:20, background:col.badgeColor || '#6b7280', color:'#fff', fontSize:10, fontWeight:700 }}>Sample</span>
                          {col.badgeColor && (
                            <button onClick={() => updateCol({ badgeColor: undefined })} title="Clear (use status colours)"
                              style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:14 }}>✕</button>
                          )}
                        </div>
                        <div style={{ fontSize:10, color:'#9ca3af', marginBottom:4 }}>Value colours below override the default for those values</div>
                        {Object.entries(col.badgeColors||{}).map(([status, color], bi) => (
                          <div key={bi} style={{ display:'flex', gap:6, alignItems:'center', marginBottom:4 }}>
                            <input style={{ ...IS, flex:1, fontSize:11 }} value={status}
                              onChange={e => {
                                const bc = { ...(col.badgeColors||{}) }
                                delete bc[status]
                                bc[e.target.value] = color as string
                                updateCol({ badgeColors: bc })
                              }} placeholder="Status value e.g. EARLY" />
                            <input type="color" value={color as string}
                              onChange={e => updateCol({ badgeColors: { ...(col.badgeColors||{}), [status]: e.target.value } })}
                              style={{ width:36, height:32, border:'1px solid #d1d5db', borderRadius:6, cursor:'pointer', padding:2, flexShrink:0 }} />
                            <input style={{ ...IS, flex:'0 0 90px', fontSize:11, fontFamily:'monospace' }} value={color as string}
                              onChange={e => updateCol({ badgeColors: { ...(col.badgeColors||{}), [status]: e.target.value } })}
                              placeholder="#22c55e" />
                            <button onClick={() => {
                              const bc = { ...(col.badgeColors||{}) }
                              delete bc[status]
                              updateCol({ badgeColors: bc })
                            }} style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:16, flexShrink:0 }}
                              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
                          </div>
                        ))}
                        <div style={{ display:'flex', gap:6, alignItems:'center', marginTop:4, flexWrap:'wrap' }}>
                          <button onClick={() => updateCol({ badgeColors: { ...(col.badgeColors||{}), '': '#6b7280' } })}
                            style={{ ...SS.btn(), fontSize:10, padding:'3px 10px' }}>+ Add</button>
                          {/* Add from dataset fields */}
                          {availableFields.filter(f => !Object.keys(col.badgeColors||{}).includes(f.name)).slice(0,8).map(f => (
                            <button key={f.name} onClick={() => updateCol({ badgeColors: { ...(col.badgeColors||{}), [f.name]: '#6b7280' } })}
                              style={{ ...SS.btn(), fontSize:10, padding:'2px 8px', color:'#0747bd', borderColor:'#0747bd' }}>{f.name}</button>
                          ))}
                        </div>
                        {/* Quick status presets */}
                        <div style={{ fontSize:10, fontWeight:700, color:'#6b7280', letterSpacing:'0.05em', marginTop:8, marginBottom:4 }}>QUICK PRESETS</div>
                        <div style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                          {[['EARLY','#3B82F6'],['ONTIME','#16A34A'],['DUE','#A855F7'],['DELAY','#F59E0B'],['OVERDUE','#EF4444'],['PLANNED','#14B8A6'],['PENDING','#6b7280'],['DONE','#22c55e']].map(([s,c]) => (
                            <button key={s} onClick={() => updateCol({ badgeColors: { ...(col.badgeColors||{}), [s]: c } })}
                              style={{ padding:'2px 10px', fontSize:10, borderRadius:10, border:`2px solid ${c}`, background:Object.keys(col.badgeColors||{}).includes(s)?c:'transparent', color:Object.keys(col.badgeColors||{}).includes(s)?'#fff':c, cursor:'pointer', fontWeight:700 }}>{s}</button>
                          ))}
                        </div>
                        {/* Badge display order */}
                        <div style={{ marginTop:8 }}>
                          <label style={{ fontSize:10, fontWeight:700, color:'#6b7280', letterSpacing:'0.05em', display:'block', marginBottom:4 }}>DISPLAY ORDER (space-separated)</label>
                          <input style={{ ...IS, fontSize:11, fontFamily:'monospace' }}
                            value={col.badgeOrder?.join(' ') || Object.keys(col.badgeColors||{}).join(' ')}
                            placeholder="EARLY ONTIME DUE DELAY OVERDUE"
                            onChange={e => updateCol({ badgeOrder: e.target.value ? e.target.value.split(/[\s,]+/).map((s:string)=>s.trim()).filter(Boolean) : undefined })} />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
              <button onClick={() => patch({ customColumns:[...(ep.customColumns||[]),{ header:'Column', fields:[], align:'left' }] })}
                style={{ ...SS.btn(), width:'100%', marginTop:4, fontSize:11 }}>+ Add Column</button>

              {/* Comment Column */}
              <div style={{ marginTop:12, padding:'10px 12px', border:'1px solid #e5e7eb', borderRadius:8, background:'#fafafa' }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:8 }}>
                  <span style={{ fontSize:12, fontWeight:700, color:'#374151' }}>Comment Column</span>
                  <label style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', fontSize:12 }}>
                    <input type="checkbox" checked={!!ep.commentCol} onChange={e => patch({ commentCol: e.target.checked || undefined })} />
                    Show
                  </label>
                </div>
                {ep.commentCol && (<>
                  <div style={{ marginBottom:8 }}>
                    <label style={SS.label}>Popup Title</label>
                    <input style={IS} value={ep.commentPopupTitle||''} onChange={e => patch({ commentPopupTitle: e.target.value||undefined })} placeholder="e.g. APPROVALS" />
                  </div>
                  <div style={{ marginBottom:8 }}>
                    <label style={SS.label}>Row Display Fields (comma-separated)</label>
                    <input style={IS} value={(ep.commentRowDisplay||[]).join(',')} placeholder="e.g. ue,buyer,color"
                      onChange={e => patch({ commentRowDisplay: e.target.value ? e.target.value.split(',').map(s=>s.trim()) : undefined })} />
                    <div style={{ fontSize:10, color:'#9ca3af', marginTop:2 }}>Fields from row shown as subtitle in popup</div>
                  </div>
                  <div>
                    <label style={SS.label}>Action Buttons</label>
                    {(ep.commentActions||[]).map((a, ai) => (
                      <div key={ai} style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 24px', gap:6, marginBottom:6, alignItems:'center' }}>
                        <input style={{ ...IS, padding:'4px 8px' }} value={a.actionName} placeholder="Button label"
                          onChange={e => { const ac=[...(ep.commentActions||[])]; ac[ai]={...ac[ai],actionName:e.target.value}; patch({commentActions:ac}) }} />
                        <select style={{ ...IS, padding:'4px 8px' }} value={a.actionFieldType||'comment'}
                          onChange={e => { const ac=[...(ep.commentActions||[])]; ac[ai]={...ac[ai],actionFieldType:e.target.value}; patch({commentActions:ac}) }}>
                          <option value="comment">Textarea</option>
                          <option value="date">Textarea + Date</option>
                          <option value="checkbox">Textarea + Checkbox</option>
                          <option value="number">Textarea + Number</option>
                          <option value="switch">Textarea + Switch</option>
                        </select>
                        <input style={{ ...IS, padding:'4px 8px', fontFamily:'monospace', fontSize:10 }} value={a.action} placeholder="SQL / runDDL"
                          onChange={e => { const ac=[...(ep.commentActions||[])]; ac[ai]={...ac[ai],action:e.target.value}; patch({commentActions:ac}) }} />
                        <button onClick={() => patch({ commentActions:(ep.commentActions||[]).filter((_,j)=>j!==ai) })}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:14 }}>x</button>
                      </div>
                    ))}
                    <button onClick={() => patch({ commentActions:[...(ep.commentActions||[]),{actionName:'',actionFieldType:'comment',action:''}] })}
                      style={{ ...SS.btn(), fontSize:11, padding:'3px 10px', marginTop:4 }}>+ Add Action</button>
                    <div style={{ marginTop:10, padding:'8px 10px', background:'#f0f9ff', border:'1px solid #bae6fd', borderRadius:6, fontSize:10, color:'#0369a1', lineHeight:1.7 }}>
                      <div style={{ fontWeight:700, marginBottom:4, color:'#0c4a6e' }}>🔗 SQL Named Params</div>
                      <div><b>Input fields:</b> <code>:_comment</code> — textarea &nbsp; <code>:_reviseddate</code> — date &nbsp; <code>:_closed</code> — Y/N &nbsp; <code>:_numberval</code> — number &nbsp; <code>:_switchval</code> — Y/N</div>
                      <div style={{ marginTop:3 }}><b>Row columns:</b> <code>:columnname</code> (lowercase) &nbsp;— e.g. <code>:ionos</code>, <code>:buyer</code>, <code>:status</code></div>
                      <div style={{ marginTop:3 }}><b>System:</b> <code>:username</code> — logged-in user</div>
                      <div style={{ marginTop:5, color:'#0369a1', fontStyle:'italic' }}>Example: <code>UPDATE tna SET remarks=:_comment, updby=:username WHERE id=:tnaid</code></div>
                    </div>
                  </div>
                </>)}
              </div>
            </div>
          )}
          {ep.type==='plain' && (
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:14 }}>
              <div>
                <label style={SS.label}>Font Size (px)</label>
                <input type="number" style={IS} min={8} max={120} value={ep.plainFontSize ?? 14}
                  onChange={e => patch({ plainFontSize: parseInt(e.target.value)||14 })} />
              </div>
              <div>
                <label style={SS.label}>Font Weight</label>
                <select style={IS} value={ep.plainFontWeight || 'normal'}
                  onChange={e => patch({ plainFontWeight: e.target.value as any })}>
                  <option value="normal">Normal</option>
                  <option value="600">Semi-Bold</option>
                  <option value="bold">Bold</option>
                  <option value="800">Extra Bold</option>
                </select>
              </div>
              <div>
                <label style={SS.label}>Text Color</label>
                <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                  <input type="color" value={ep.bodyColor||'#111827'} onChange={e => patch({ bodyColor: e.target.value })}
                    style={{ width:32, height:32, border:'1px solid #e5e7eb', borderRadius:4, padding:2, cursor:'pointer' }} />
                  <input style={{ ...IS, flex:1 }} value={ep.bodyColor||'#111827'} onChange={e => patch({ bodyColor: e.target.value })} />
                </div>
              </div>
              <div>
                <label style={SS.label}>Alignment</label>
                <select style={IS} value={ep.titleAlign||'left'}
                  onChange={e => patch({ titleAlign: e.target.value as any })}>
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                </select>
              </div>
              <div>
                <label style={SS.label}>Line Height</label>
                <input type="number" style={IS} step={0.1} min={1} max={4} value={ep.plainLineHeight ?? 1.5}
                  onChange={e => patch({ plainLineHeight: parseFloat(e.target.value)||1.5 })} />
              </div>
              <div>
                <label style={SS.label}>Static Text (no SQL)</label>
                <input style={IS} value={ep.staticHtml||''} onChange={e => patch({ staticHtml: e.target.value })}
                  placeholder="Leave blank to use SQL value" />
              </div>
            </div>
          )}

          {ep.type==='text' && (
            <div style={{ gridColumn:'1/-1' }}>
              <label style={SS.label}>HTML Content</label>
              <textarea style={{ ...IS, height:120, resize:'vertical', fontFamily:"'JetBrains Mono', monospace", fontSize:12 }}
                value={ep.staticHtml||''} onChange={e => patch({ staticHtml:e.target.value })} />
            </div>
          )}

          <div>
            <label style={SS.label}>Color</label>
            <div style={{ display:'flex', gap:6, alignItems:'center' }}>
              <input type="color" value={ep.color||'#0747bd'} onChange={e => patch({ color:e.target.value })}
                style={{ width:36, height:32, border:'1px solid #555', borderRadius:6, cursor:'pointer', padding:2, background:'none' }} />
              <input style={{ ...IS, flex:1 }} value={ep.color||''} onChange={e => patch({ color:e.target.value })} />
            </div>
          </div>
          <div>
            <label style={SS.label}>Click Filter Param</label>
            <input style={IS} value={ep.clickFilter||''} onChange={e => patch({ clickFilter:e.target.value||undefined })} placeholder="e.g. category" />
            <div style={{ fontSize:11, color:'#9ca3af', marginTop:2 }}>Clicking a bar/row sets this filter param</div>
          </div>
          <div>
            <label style={SS.label}>Filter Listbox Target (optional)</label>
            <input style={IS} value={ep.clickFilterTarget||''} onChange={e => patch({ clickFilterTarget:e.target.value||undefined })} placeholder="e.g. month (if different from Filter Column)" />
            <div style={{ fontSize:11, color:'#9ca3af', marginTop:2 }}>Maps bar click to a different listbox filter param</div>
          </div>
          <div>
            <label style={SS.label}>Filter Value Column (optional)</label>
            <input style={IS} value={ep.clickFilterValue||''} onChange={e => patch({ clickFilterValue:e.target.value||undefined })} placeholder="e.g. chmon (row col used as filter value)" />
            <div style={{ fontSize:11, color:'#9ca3af', marginTop:2 }}>Row column whose value is stored as filter (if different from Label Column)</div>
          </div>

        </div>
        <div style={{ padding:'12px 20px', borderTop:'2px solid #e5e7eb', display:'flex', gap:10, justifyContent:'flex-end', background:'#f8fafc', borderRadius:'0 0 12px 12px', flexShrink:0 }}>
          <button onClick={onClose} style={{ padding:'8px 20px', borderRadius:8, border:'1px solid #d1d5db', background:'#fff', color:'#374151', fontWeight:600, fontSize:13, cursor:'pointer' }}>Cancel</button>
          <button onClick={() => { if(ep) onSave(ep) }} style={{ padding:'8px 20px', borderRadius:8, border:'none', background:'#0747bd', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer' }}>✓ Apply</button>
        </div>
      </div>
    </div>
  )
})

// ── Edit Filter Modal ──────────────────────────────────────────────────────────
interface EditFilterProps {
  filter: CFilter|null
  onClose: ()=>void
  onSave: (f:CFilter)=>void
  availableFields?: { name:string; type:string; distinct?:string[]; sample:string }[]
}
const EditFilterModal = memo(({ filter:initFilter, onClose, onSave, availableFields=[] }: EditFilterProps) => {
  const [ef, setEf] = useState<CFilter|null>(initFilter)
  const [fieldSearch, setFieldSearch] = useState('')
  useEffect(() => { setEf(initFilter); setFieldSearch('') }, [initFilter])
  if (!ef) return null
  const patch = (p: Partial<CFilter>) => setEf(prev => prev ? { ...prev, ...p } : prev)
  const IS = SS.inputDark

  const filteredFields = availableFields.filter(f =>
    !fieldSearch || f.name.toLowerCase().includes(fieldSearch.toLowerCase())
  )
  const typeBg    = (t: string) => t === 'number' ? '#eff6ff' : t === 'date' ? '#fef3c7' : '#f0fdf4'
  const typeColor = (t: string) => t === 'number' ? '#1d4ed8' : t === 'date' ? '#b45309' : '#15803d'
  const typeIcon  = (t: string) => t === 'number' ? '123' : t === 'date' ? '📅' : 'Aa'

  const selectField = (field: { name:string; type:string; distinct?:string[]; sample:string }) => {
    patch({
      label:     field.name.charAt(0).toUpperCase() + field.name.slice(1),
      paramName: field.name,
      type:      field.type === 'date' ? 'date' : 'select',
      sql:       '',
    })
  }

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:999, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ background:'#fff', borderRadius:12, width:'min(780px, 96vw)', maxHeight:'90vh', display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
        <div style={{ padding:'14px 20px', borderBottom:'1px solid #e5e7eb', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
          <span style={{ fontWeight:700, fontSize:15, color:'#111827', userSelect:'none' }}>Edit Filter</span>
          <button onClick={onClose} style={{ background:'none', border:'none', cursor:'pointer', fontSize:20, color:'#9ca3af' }}>✕</button>
        </div>
        <div style={{ flex:1, display:'flex', overflow:'hidden' }}>
          {availableFields.length > 0 && (
            <div style={{ width:240, borderRight:'1px solid #e5e7eb', display:'flex', flexDirection:'column', overflow:'hidden', background:'#fafafa' }}>
              <div style={{ padding:'10px 12px', borderBottom:'1px solid #e5e7eb' }}>
                <div style={{ fontSize:11, fontWeight:700, color:'#6b7280', letterSpacing:'0.05em', marginBottom:6 }}>AVAILABLE FIELDS</div>
                <input value={fieldSearch} onChange={e => setFieldSearch(e.target.value)} placeholder="Search…"
                  style={{ width:'100%', padding:'5px 8px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:12, outline:'none', boxSizing:'border-box' as const, background:'#fff', color:'#111827' }} />
              </div>
              <div style={{ flex:1, overflowY:'auto' }}>
                {filteredFields.map(f => (
                  <div key={f.name} onClick={() => selectField(f)}
                    style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 12px', cursor:'pointer', borderBottom:'1px solid #f3f4f6',
                      background: ef.paramName === f.name ? '#eff6ff' : 'transparent',
                      borderLeft: ef.paramName === f.name ? '3px solid #0747bd' : '3px solid transparent' }}
                    onMouseEnter={e => { if(ef.paramName !== f.name) (e.currentTarget as HTMLDivElement).style.background='#f3f4f6' }}
                    onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = ef.paramName === f.name ? '#eff6ff' : 'transparent' }}>
                    <span style={{ fontSize:9, fontWeight:700, padding:'2px 4px', borderRadius:4, flexShrink:0, background:typeBg(f.type), color:typeColor(f.type), minWidth:22, textAlign:'center' as const }}>
                      {typeIcon(f.type)}
                    </span>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontSize:12, fontWeight:700, color: ef.paramName===f.name ? '#0747bd' : '#111827', fontFamily:'monospace' }}>{f.name}</div>
                      <div style={{ fontSize:10, color:'#9ca3af', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {f.distinct?.length || 0} values · {f.sample}
                      </div>
                    </div>
                  </div>
                ))}
                {filteredFields.length === 0 && <div style={{ padding:16, fontSize:12, color:'#9ca3af', textAlign:'center' }}>No fields</div>}
              </div>
            </div>
          )}
          <div style={{ flex:1, padding:20, overflowY:'auto', display:'grid', gridTemplateColumns:'1fr 1fr', gap:14, alignContent:'start' }}>
            <div><label style={SS.label}>Label</label><input style={IS} value={ef.label} onChange={e => patch({ label:e.target.value })} /></div>
            <div>
              <label style={SS.label}>Param Name</label>
              <input style={{ ...IS, fontFamily:"'JetBrains Mono', monospace" }} value={ef.paramName}
                onChange={e => patch({ paramName:e.target.value.replace(/\s/g,'') })} placeholder="paramName" />
            </div>
            <div>
              <label style={SS.label}>Filter Type</label>
              <select style={IS} value={ef.type} onChange={e => patch({ type:e.target.value as FilterType })}>
                {FILTER_TYPES.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label style={SS.label}>Width (grid cols)</label>
              <input type="number" style={IS} min={1} max={4} value={ef.width} onChange={e => patch({ width:parseInt(e.target.value)||2 })} />
            </div>
            {ef.type === 'listbox' && (
              <div style={{ gridColumn:'1/-1', display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                {/* Size */}
                <div>
                  <label style={SS.label}>Width (px)</label>
                  <input type="number" style={IS} min={100} max={600} value={ef.listboxWidth||180}
                    onChange={e => patch({ listboxWidth: parseInt(e.target.value)||180 })} />
                </div>
                <div>
                  <label style={SS.label}>Height (px)</label>
                  <input type="number" style={IS} min={80} max={600} value={ef.listboxHeight||200}
                    onChange={e => patch({ listboxHeight: parseInt(e.target.value)||200 })} />
                </div>
                <div>
                  <label style={SS.label}>Columns (1 = list, 2+ = grid)</label>
                  <input type="number" style={IS} min={1} max={12} value={ef.listboxColumns||1}
                    onChange={e => patch({ listboxColumns: parseInt(e.target.value)||1 })} />
                </div>
                <div>
                  <label style={SS.label}>Direction</label>
                  <select style={IS} value={ef.listboxDirection||'column'} onChange={e => patch({ listboxDirection: e.target.value as any })}>
                    <option value="column">Column (top→down, then next col)</option>
                    <option value="row">Row (left→right, then next row)</option>
                  </select>
                </div>
                <div>
                  <label style={SS.label}>Order By</label>
                  <select style={IS} value={ef.listboxOrderBy||''} onChange={e => patch({ listboxOrderBy: (e.target.value || undefined) as any })}>
                    <option value="">Server order (default)</option>
                    <option value="asc">A → Z</option>
                    <option value="desc">Z → A</option>
                    <option value="selected-first">Selected first</option>
                    <option value="custom">Custom order</option>
                  </select>
                </div>
                {ef.listboxOrderBy === 'custom' && (
                  <div style={{ gridColumn:'1/-1' }}>
                    <label style={SS.label}>Custom Order (comma-separated)</label>
                    <textarea style={{ ...IS, height:60, resize:'vertical' as const, fontFamily:"'JetBrains Mono',monospace", fontSize:11 }}
                      value={ef.listboxOrderValues||''}
                      placeholder="April, May, June, July, August, September, October, November, December, January, February, March"
                      onChange={e => patch({ listboxOrderValues: e.target.value })} />
                    <div style={{ fontSize:10, color:'#9ca3af', marginTop:3 }}>Values not in the list appear at end in A→Z order</div>
                  </div>
                )}
                {/* Drag Select toggle */}
                <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', justifyContent:'space-between', background:'#f0f9ff', borderRadius:7, padding:'8px 12px', border:'1px solid #bae6fd' }}>
                  <div>
                    <div style={{ fontSize:12, fontWeight:700, color:'#0369a1' }}>Drag Select</div>
                    <div style={{ fontSize:10, color:'#6b7280', marginTop:2 }}>
                      {(ef as any).listboxDragSelect ? 'Drag across items to multi-select a range' : 'Click to toggle items (default)'}
                    </div>
                  </div>
                  <div onClick={() => patch({ listboxDragSelect: !(ef as any).listboxDragSelect } as any)}
                    style={{ width:40, height:22, borderRadius:11, background:(ef as any).listboxDragSelect ? '#0747bd' : '#d1d5db',
                      position:'relative', cursor:'pointer', flexShrink:0, transition:'background .2s' }}>
                    <div style={{ position:'absolute', top:3, left:(ef as any).listboxDragSelect ? 20 : 3, width:16, height:16,
                      borderRadius:'50%', background:'#fff', transition:'left .2s', boxShadow:'0 1px 3px rgba(0,0,0,.2)' }} />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Row Group (1, 2, 3…)</label>
                  <input type="number" style={IS} min={1} max={10} value={ef.listboxRow||1}
                    onChange={e => patch({ listboxRow: parseInt(e.target.value)||1 })} />
                  <div style={{ fontSize:10, color:'#9ca3af', marginTop:3 }}>Listboxes with same row number render in one row</div>
                </div>
                <div>
                  <label style={SS.label}>Flex Grow (0=fixed, 1=stretch)</label>
                  <input type="number" style={IS} min={0} max={10} value={ef.listboxFlex||0}
                    onChange={e => patch({ listboxFlex: parseInt(e.target.value)||0 })} />
                  <div style={{ fontSize:10, color:'#9ca3af', marginTop:3 }}>Set 1 to stretch this listbox to fill remaining row width</div>
                </div>
                <div style={{ gridColumn:'1/-1' }}>
                  <label style={SS.label}>Column Group (0 = no grouping, 1 / 2 / 3… = column)</label>
                  <input type="number" style={IS} min={0} max={10} value={ef.listboxCol||0}
                    onChange={e => patch({ listboxCol: parseInt(e.target.value)||0 })} />
                  <div style={{ fontSize:10, color:'#9ca3af', marginTop:3 }}>
                    Group filters into vertical columns. Same col number = same column. Rows within a column stack top-to-bottom using Row Group.
                    <br/>e.g. Col 1 Row 1 = BUYER, Col 1 Row 2 = FOLLOW UP → stacked left column
                  </div>
                </div>
                {/* Header colors */}
                <div>
                  <label style={SS.label}>Header Background</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxHeaderBg||'#2d2d44'} onChange={e => patch({ listboxHeaderBg:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxHeaderBg||''} placeholder="#2d2d44"
                      onChange={e => patch({ listboxHeaderBg: e.target.value||undefined })} />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Header Text Color</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxHeaderColor||'#e8e8e8'} onChange={e => patch({ listboxHeaderColor:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxHeaderColor||''} placeholder="#e8e8e8"
                      onChange={e => patch({ listboxHeaderColor: e.target.value||undefined })} />
                  </div>
                </div>
                {/* Body colors */}
                <div>
                  <label style={SS.label}>Body Background</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxBg||'#1a1a2e'} onChange={e => patch({ listboxBg:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxBg||''} placeholder="#1a1a2e"
                      onChange={e => patch({ listboxBg: e.target.value||undefined })} />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Body Text Color</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxTextColor||'#d1d5db'} onChange={e => patch({ listboxTextColor:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxTextColor||''} placeholder="#d1d5db"
                      onChange={e => patch({ listboxTextColor: e.target.value||undefined })} />
                  </div>
                </div>
                {/* Selected colors */}
                <div>
                  <label style={SS.label}>Selected Background</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxSelBg||'#0747bd'} onChange={e => patch({ listboxSelBg:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxSelBg||''} placeholder="#0747bd"
                      onChange={e => patch({ listboxSelBg: e.target.value||undefined })} />
                  </div>
                </div>
                <div>
                  <label style={SS.label}>Selected Text Color</label>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <input type="color" value={ef.listboxSelColor||'#ffffff'} onChange={e => patch({ listboxSelColor:e.target.value })}
                      style={{ width:34, height:30, border:'1px solid #d1d5db', borderRadius:5, cursor:'pointer', padding:2 }} />
                    <input style={{ ...IS, flex:1, fontSize:11 }} value={ef.listboxSelColor||''} placeholder="#ffffff"
                      onChange={e => patch({ listboxSelColor: e.target.value||undefined })} />
                  </div>
                </div>
              </div>
            )}
            {ef.type === 'daterange' && (
              <div style={{ gridColumn:'1/-1' }}>
                <label style={SS.label}>Default Preset</label>
                <select style={IS} value={ef.defaultPreset || 'thisYear'} onChange={e => patch({ defaultPreset: e.target.value })}>
                  <option value="thisMonth">This Month</option>
                  <option value="lastMonth">Last Month</option>
                  <option value="thisQuarter">This Quarter</option>
                  <option value="thisYear">This Year</option>
                  <option value="lastYear">Last Year</option>
                  <option value="last12Months">Last 12 Months</option>
                  <option value="currentFY">Current FY (Apr–Mar)</option>
                  <option value="lastFY">Last FY (Apr–Mar)</option>
                </select>
                <div style={{ fontSize:10, color:'#9ca3af', marginTop:3 }}>Automatically applied when user opens the view for the first time</div>
              </div>
            )}
            <div style={{ gridColumn:'1/-1' }}>
              <label style={SS.label}>SQL (optional — leave blank to use cached data)</label>
              <textarea style={{ ...IS, height:70, fontFamily:"'JetBrains Mono', monospace", fontSize:12, resize:'vertical' as const }}
                value={ef.sql} onChange={e => patch({ sql:e.target.value })} placeholder="SELECT DISTINCT value, label FROM table ORDER BY 1" />
            </div>
            <div style={{ gridColumn:'1/-1' }}>
              <label style={SS.label}>Dynamic Column Filter (optional)</label>
              <input style={{ ...IS, fontFamily:"'JetBrains Mono', monospace" }} value={ef.linkedColFilter||''}
                onChange={e => patch({ linkedColFilter: e.target.value.trim()||undefined })}
                placeholder="e.g. dtfor  (param of filter whose value = column name)" />
              <div style={{ fontSize:11, color:'#9ca3af', marginTop:3 }}>
                When set, this daterange filter applies to the column named by the linked filter's value.<br/>
                e.g. dtfor=odate → filters odate column · dtfor=deldate → filters deldate column
              </div>
            </div>
            <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:10, padding:'4px 0' }}>
              <div onClick={() => patch({ defaultAll:!ef.defaultAll })} style={{
                width:40, height:22, borderRadius:11, cursor:'pointer', flexShrink:0,
                background: ef.defaultAll ? '#0747bd' : '#d1d5db', position:'relative', transition:'background .2s',
              }}>
                <div style={{ position:'absolute', top:3, left: ef.defaultAll ? 21 : 3, width:16, height:16, borderRadius:'50%', background:'#fff', boxShadow:'0 1px 3px rgba(0,0,0,.25)', transition:'left .2s' }} />
              </div>
              <label onClick={() => patch({ defaultAll:!ef.defaultAll })} style={{ fontSize:13, color:'#374151', cursor:'pointer', userSelect:'none' }}>
                Show "All" option by default
              </label>
            </div>
          </div>
        </div>
        <div style={{ padding:'12px 20px', borderTop:'1px solid #e5e7eb', display:'flex', gap:10, justifyContent:'flex-end' }}>
          <button onClick={onClose} style={SS.btn()}>Cancel</button>
          <button onClick={() => { if(ef) onSave(ef) }} style={SS.btn(true)}>✓ Apply</button>
        </div>
      </div>
    </div>
  )
})

// ── Designer Sidebar ───────────────────────────────────────────────────────────
interface DesignerProps {
  view: CView | null; mode: string; designTab: 'filters'|'panels'|'settings'
  onTabChange:(t:'filters'|'panels'|'settings')=>void
  onAddPanel:(type:PanelType)=>void; onEditPanel:(p:CPanel)=>void; onDeletePanel:(id:string)=>void; onDuplicatePanel:(p:CPanel)=>void
  onAddContainer:()=>void; onEditContainer:(ct:CContainer)=>void; onDeleteContainer:(id:string)=>void
  activeSheetPanels?: CPanel[]
  activeSheetContainers?: CContainer[]
  onAddFilter:()=>void; onEditFilter:(f:CFilter)=>void; onDeleteFilter:(id:string)=>void; onDuplicateFilter:(f:CFilter)=>void
  onClearFilters:()=>void
  onCopyFiltersFrom:(v:CView)=>void
  allViews:CView[]
  onDeletePanelFromRow:(cid:string,rid:string,pid:string)=>void
  onPatchConfig:(p:Partial<CView['viewconfig']>)=>void
  onPatchView:(p:Partial<CView>)=>void
}
const DesignerSidebar = memo(({ view, mode, designTab, onTabChange, onAddPanel, onEditPanel, onDeletePanel, onDeletePanelFromRow, onDuplicatePanel, onAddFilter, onEditFilter, onDeleteFilter, onDuplicateFilter, onClearFilters, onCopyFiltersFrom, allViews, onPatchConfig, onPatchView, activeSheetPanels, activeSheetContainers, onAddContainer, onEditContainer, onDeleteContainer }: DesignerProps) => {
  if (mode!=='designer' || !view) return null
  const tabStyle = (active:boolean): React.CSSProperties => ({
    flex:1, padding:'8px 0', fontSize:12, fontWeight:active?700:400,
    color:active?'#0747bd':'#6b7280', border:'none', background:'none',
    borderBottom:active?'2px solid #0747bd':'2px solid transparent', cursor:'pointer',
  })
  const IS = SS.inputDark
  return (
    <div style={{ width:300, borderLeft:'1px solid #e5e7eb', background:'#fff', display:'flex', flexDirection:'column', overflow:'hidden' }}>
      <div style={{ display:'flex', borderBottom:'1px solid #e5e7eb', flexShrink:0 }}>
        {(['filters','panels','settings'] as const).map(t => (
          <button key={t} style={tabStyle(designTab===t)} onClick={() => onTabChange(t)}>
            {t.charAt(0).toUpperCase()+t.slice(1)}
          </button>
        ))}
      </div>
      <div style={{ flex:1, overflowY:'auto', padding:12 }}>
        {designTab==='filters' && (
          <>
            <button onClick={onAddFilter} style={{ ...SS.btn(true), width:'100%', marginBottom:6 }}>+ Add Filter</button>
            <div style={{ display:'flex', gap:6, marginBottom:10 }}>
              {view.viewconfig.filters.length > 0 && (
                <button onClick={() => { if(window.confirm('Remove all filters?')) onClearFilters() }}
                  style={{ ...SS.btn(), flex:1, fontSize:11, color:'#dc2626', borderColor:'#fca5a5' }}>✕ Clear All</button>
              )}
              {allViews.filter(v2 => v2.viewid !== view.viewid && v2.viewconfig.filters.length > 0).length > 0 && (
                <select style={{ ...SS.inputDark, flex:2, fontSize:11, padding:'4px 6px' }} defaultValue=""
                  onChange={e => {
                    const src = allViews.find(v2 => v2.viewid === e.target.value)
                    if (src && window.confirm(`Copy ${src.viewconfig.filters.length} filter(s) from "${src.viewcaption}"?`)) onCopyFiltersFrom(src)
                    e.currentTarget.value = ''
                  }}>
                  <option value="">↙ Copy filters from…</option>
                  {allViews.filter(v2 => v2.viewid !== view.viewid && v2.viewconfig.filters.length > 0).map(v2 => (
                    <option key={v2.viewid} value={v2.viewid}>{v2.viewcaption} ({v2.viewconfig.filters.length})</option>
                  ))}
                </select>
              )}
            </div>
            {view.viewconfig.filters.map((f, i) => (
              <div key={f.id}
                draggable
                onDragStart={e => e.dataTransfer.setData('filterIdx', String(i))}
                onDragOver={e => e.preventDefault()}
                onDrop={e => {
                  e.preventDefault()
                  const fromIdx = parseInt(e.dataTransfer.getData('filterIdx'))
                  if (fromIdx === i) return
                  const filters = [...view.viewconfig.filters]
                  const [moved] = filters.splice(fromIdx, 1)
                  filters.splice(i, 0, moved)
                  onPatchConfig({ filters })
                }}
                style={{ ...SS.card, marginBottom:8, padding:10, cursor:'grab' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <span style={{ fontSize:16, color:'#9ca3af', cursor:'grab', userSelect:'none' }}>⠿</span>
                    <span style={{ fontSize:13, fontWeight:700, color:'#111827' }}>{f.label}</span>
                  </div>
                  <div style={{ display:'flex', gap:6 }}>
                    <button onClick={() => onEditFilter(f)} style={{ ...SS.btn(), padding:'2px 8px', fontSize:11 }}>Edit</button>
                    <button onClick={() => onDuplicateFilter(f)} style={{ ...SS.btn(), padding:'2px 8px', fontSize:11 }} title="Duplicate">📋</button>
                    <button onClick={() => onDeleteFilter(f.id)} style={{ ...SS.btn(), padding:'2px 8px', fontSize:11, color:'#dc2626', borderColor:'#fca5a5' }}>✕</button>
                  </div>
                </div>
                <div style={{ fontSize:11, color:'#6b7280', marginTop:4, paddingLeft:24 }}>{f.type} · :{f.paramName}</div>
              </div>
            ))}
          </>
        )}
        {designTab==='panels' && (
          <>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:6, marginBottom:10 }}>
              {PANEL_TYPES.map(pt => (
                <button key={pt.type} onClick={() => onAddPanel(pt.type)}
                  style={{ ...SS.btn(), display:'flex', alignItems:'center', gap:6, fontSize:11, padding:'6px 8px' }}>
                  <span style={{ fontSize:15 }}>{pt.icon}</span> {pt.label}
                </button>
              ))}
            </div>
            {activeSheetPanels && <div style={{ fontSize:10, color:'#9ca3af', fontWeight:700, textTransform:'uppercase', letterSpacing:'0.06em', marginBottom:6, paddingBottom:4, borderBottom:'1px solid #f3f4f6' }}>Panels in active sheet</div>}
            <button onClick={onAddContainer} style={{ ...SS.btn(), width:'100%', marginBottom:8, background:'#f0f5ff', borderColor:'#c7d7f5', color:'#0747bd', fontWeight:600 }}>⊞ Add Container</button>
            {/* Containers in active sheet */}
            {(activeSheetContainers||[]).length > 0 && (
              <>
                <div style={{ fontSize:10, color:'#9ca3af', fontWeight:700, textTransform:'uppercase', letterSpacing:'0.06em', marginBottom:6, marginTop:4, paddingBottom:4, borderBottom:'1px solid #f3f4f6' }}>Containers in active sheet</div>
                {(activeSheetContainers||[]).map((ct: CContainer) => (
                  <div key={ct.id} style={{ ...SS.card, marginBottom:6, padding:'8px 10px', display:'flex', alignItems:'center', gap:8, borderLeft:'3px solid #0747bd' }}>
                    <span style={{ fontSize:13, color:'#9ca3af' }}>⊞</span>
                    <div style={{ flex:1, cursor:'pointer' }} onClick={() => onEditContainer(ct)}>
                      <div style={{ fontSize:12, fontWeight:700, color:'#111827' }}>{ct.title || 'Container'}</div>
                      <div style={{ fontSize:11, color:'#6b7280', marginTop:1 }}>{ct.rows.flatMap((r:CRow)=>r.panels).length} panel(s)</div>
                    </div>
                    <button onClick={() => onDeleteContainer(ct.id)}
                      style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:14 }}
                      onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
                  </div>
                ))}
              </>
            )}
            {(activeSheetPanels ?? view.viewconfig.panels).map(p => (
              <div key={p.id} style={{ ...SS.card, marginBottom:6, padding:'8px 10px', display:'flex', alignItems:'center', gap:8 }}>
                <span style={{ fontSize:13, color:'#9ca3af', cursor:'grab' }}>⠿</span>
                <div style={{ flex:1, cursor:'pointer' }} onClick={() => onEditPanel(p)}>
                  <div style={{ fontSize:12, fontWeight:700, color:'#111827' }}>{p.title}</div>
                  <div style={{ fontSize:11, color:'#6b7280', marginTop:1 }}>{p.type} · span {p.span}</div>
                </div>
                <button onClick={() => onDuplicatePanel(p)}
                  style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:13 }} title="Duplicate"
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#0747bd' }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>📋</button>
                <button onClick={() => onDeletePanel(p.id)}
                  style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:14 }}
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
              </div>
            ))}
            {(view.viewconfig.containers||[]).map((ct, ci) => ct.rows.map((row, ri) => row.panels.map(p => (
              <div key={p.id} style={{ ...SS.card, marginBottom:6, padding:'8px 10px', display:'flex', alignItems:'center', gap:8, borderLeft:'3px solid #0747bd' }}>
                <span style={{ fontSize:11, color:'#0747bd', fontWeight:700, minWidth:16 }}>⊞</span>
                <div style={{ flex:1, cursor:'pointer' }} onClick={() => onEditPanel(p)}>
                  <div style={{ fontSize:12, fontWeight:700, color:'#111827' }}>
                    {p.title || <span style={{ color:'#9ca3af', fontStyle:'italic' }}>no title</span>}
                    {(p as any).name && <span style={{ fontSize:10, fontWeight:600, color:'#0747bd', background:'#eff6ff', borderRadius:4, padding:'1px 5px', marginLeft:5 }}>{(p as any).name}</span>}
                  </div>
                  <div style={{ fontSize:11, color:'#6b7280', marginTop:1 }}>
                    {p.type} · span {p.span} · C{ci+1} R{ri+1} · {ct.title||'Container'}
                  </div>
                </div>
                <button onClick={() => onDeletePanelFromRow(ct.id, row.id, p.id)}
                  style={{ background:'none', border:'none', cursor:'pointer', color:'#d1d5db', fontSize:14 }}
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color='#dc2626' }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color='#d1d5db' }}>✕</button>
              </div>
            ))))}
          </>
        )}
        {designTab==='settings' && (
          <>
            <label style={SS.label}>View Name</label>
            <input style={{ ...IS, marginBottom:10 }} value={view.viewname} onChange={e => onPatchView({ viewname:e.target.value })} />
            <label style={SS.label}>Caption</label>
            <input style={{ ...IS, marginBottom:10 }} value={view.viewcaption} onChange={e => onPatchView({ viewcaption:e.target.value })} />
            <label style={SS.label}>Grid Columns</label>
            <input type="number" style={{ ...IS, marginBottom:10 }} value={view.viewconfig.cols} onChange={e => onPatchConfig({ cols:parseInt(e.target.value)||12 })} />
            <label style={SS.label}>Gap (px)</label>
            <input type="number" style={{ ...IS, marginBottom:10 }} value={view.viewconfig.gap} onChange={e => onPatchConfig({ gap:parseInt(e.target.value)||4 })} />
          </>
        )}
      </div>
    </div>
  )
})

// ── RppSelect — Rows-per-page custom dropdown ────────────────────────────────
const RppSelect = ({ value, onChange }: { value: number; onChange: (n: number) => void }) => {
  const [open, setOpen] = React.useState(false)
  const opts = [10, 25, 50, 100, 200, -1]
  const ref  = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  return (
    <div ref={ref} style={{ position:'relative' }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 10px', border:'1px solid #d1d5db', borderRadius:6, background:'#fff', cursor:'pointer', fontSize:12, fontWeight:600, color:'#374151', minWidth:64 }}>
        <span>{value === -1 ? 'All' : value}</span>
        <span style={{ fontSize:9, color:'#9ca3af' }}>▾</span>
      </button>
      {open && (
        <div style={{ position:'absolute', bottom:'calc(100% + 4px)', right:0, background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, boxShadow:'0 4px 20px rgba(0,0,0,.12)', zIndex:99, minWidth:80, overflow:'hidden' }}>
          {opts.map(n => (
            <div key={n} onClick={() => { onChange(n); setOpen(false) }}
              style={{ padding:'8px 16px', fontSize:12, fontWeight:value===n?700:400,
                background: value===n ? '#0747bd' : 'transparent',
                color: value===n ? '#fff' : '#374151',
                cursor:'pointer' }}
              onMouseEnter={e => { if (value!==n) (e.currentTarget as HTMLDivElement).style.background='#f3f4f6' }}
              onMouseLeave={e => { if (value!==n) (e.currentTarget as HTMLDivElement).style.background='transparent' }}>
              {n === -1 ? 'All' : n}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── FlatCustomTable — table-custom without grouping, with pagination ──────────
// ── Custom Table column resize (designer preview) ─────────────────────────────
// Same behaviour as css-app: drag a header edge, double-click to reset. In the designer
// the dragged widths are kept in this browser (cviewdev_colw_<panel id>); "Use widths from
// preview" in the panel settings copies them into column.width = the default for everyone.
const ccolKey = (c: CTableColumn) => c.header || (c.fields || []).join('+')
function useCustomColWidths(panel: CPanel, extraWidth = 0) {
  const cols = panel.customColumns || []
  const enabled = panel.colResize !== false
  const storeKey = `cviewdev_colw_${panel.id}`
  const [userW, setUserW] = React.useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem(storeKey) || '{}') || {} } catch { return {} }
  })
  const widthOf = (c: CTableColumn): number | undefined =>
    (enabled ? userW[ccolKey(c)] : undefined) ?? (c.width && c.width >= 30 ? c.width : undefined)
  const hasWidths = cols.some(c => widthOf(c) !== undefined)
  const startResize = (e: React.MouseEvent, ci: number) => {
    e.preventDefault(); e.stopPropagation()
    const th = (e.currentTarget as HTMLElement).closest('th') as HTMLElement | null
    if (!th?.parentElement) return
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
      try { localStorage.setItem(storeKey, JSON.stringify(latest)) } catch { /* private mode */ }
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'
  }
  const reset = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation(); setUserW({})
    try { localStorage.removeItem(storeKey) } catch { /* ignore */ }
  }
  const total = cols.reduce((s, c) => s + (widthOf(c) ?? 120), 0) + extraWidth
  const tableStyle: React.CSSProperties = hasWidths ? { width: total, minWidth: '100%', tableLayout: 'fixed' } : { width: '100%' }
  return { enabled, widthOf, startResize, reset, hasWidths, tableStyle }
}
const ColResizeHandle = ({ onMouseDown, onDoubleClick }: { onMouseDown: (e: React.MouseEvent) => void; onDoubleClick: (e: React.MouseEvent) => void }) => (
  <div onMouseDown={onMouseDown} onDoubleClick={onDoubleClick} onClick={e => e.stopPropagation()}
    title="Drag to resize · double-click to reset widths"
    style={{ position: 'absolute', top: 0, right: 0, width: 7, height: '100%', cursor: 'col-resize', zIndex: 3 }}
    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,.35)' }}
    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }} />
)

interface FlatCustomTableProps { panel: CPanel; data: any[]; renderCell:(row:any,col:CTableColumn)=>React.ReactNode; inContainer?: boolean }
const FlatCustomTable = memo(({ panel, data, renderCell, inContainer=false }: FlatCustomTableProps) => {
  const rowsPerPageOpts = [10, 25, 50, 100, 200, -1]  // -1 = All
  const defaultRpp = 50
  const [rowsPerPage, setRowsPerPage] = React.useState(defaultRpp)
  const [page, setPage] = React.useState(1)
  React.useEffect(() => { setPage(1) }, [data.length])
  // Apply sortBy before pagination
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
  const end   = rowsPerPage === -1 ? total : start + effRpp
  const pageRows = sortedData.slice(start, end)
  const cols = panel.customColumns || []
  const cw = useCustomColWidths(panel)
  const btnStyle = (disabled: boolean): React.CSSProperties => ({
    padding:'3px 10px', borderRadius:6, border:'1px solid #d1d5db', background:'#fff',
    cursor: disabled ? 'not-allowed' : 'pointer', color: disabled ? '#d1d5db' : '#374151', fontSize:12,
  })
  return (
    <div style={{ display: inContainer ? 'flex' : 'block', flexDirection:'column', flex: inContainer ? 1 : undefined, minHeight: inContainer ? 0 : undefined, overflow: inContainer ? 'hidden' : undefined }}>
      <div style={{ position:'relative', border:`1px solid ${panel.tableRowBorder||'#e5e7eb'}`, borderRadius:6, overflow:'hidden', flex: inContainer ? 1 : undefined, minHeight: inContainer ? 0 : undefined, display: inContainer ? 'flex' : 'block', flexDirection:'column' }}>
        <div style={{ overflowX:'auto', overflowY:'auto', maxHeight: inContainer ? undefined : 500, flex: inContainer ? 1 : undefined, minHeight: inContainer ? 0 : undefined }}>
          <table style={{ ...cw.tableStyle, borderCollapse:'collapse', fontSize:12 }}>
            <thead style={{ position:'sticky', top:0, zIndex:2 }}>
              <tr style={{ background:panel.tableHeaderBg||'#1e293b' }}>
                {cols.map((col, ci) => (
                  <th key={ci} data-ccol={ccolKey(col)} style={{ padding:'8px 10px', textAlign:(col.align||'left') as any, fontWeight:700, color:panel.tableHeaderColor||'#fff', borderRight:'1px solid #334155', whiteSpace:'nowrap', position:'sticky', top:0, background:panel.tableHeaderBg||'#1e293b',
                    ...(cw.widthOf(col) !== undefined ? { width: cw.widthOf(col), overflow:'hidden', textOverflow:'ellipsis' } : {}) }}>
                    {col.header}
                    {cw.enabled && <ColResizeHandle onMouseDown={e => cw.startResize(e, ci)} onDoubleClick={cw.reset} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row, ri) => (
                <tr key={ri} style={{ background:ri%2===0?(panel.tableBodyBg||'#fff'):(panel.tableAltBg||'#f8fafc'), borderBottom:`1px solid ${panel.tableRowBorder||'#e5e7eb'}` }}>
                  {cols.map((col, ci) => (
                    <td key={ci} style={{ padding:'6px 10px', borderRight:`1px solid ${panel.tableCellBorder||'#f1f5f9'}`, textAlign:(col.align||'left') as any, verticalAlign:'top', ...(cw.hasWidths ? { overflow:'hidden', overflowWrap:'anywhere' as const } : {}) }}>
                      {renderCell(row, col)}
                    </td>
                  ))}
                </tr>
              ))}
              {!data.length && <tr><td colSpan={cols.length} style={{ padding:24, textAlign:'center', color:'#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {/* Pagination */}
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 12px', background:'#f9fafb', borderTop:'1px solid #e5e7eb', fontSize:12, gap:8 }}>
        <div style={{ color:'#6b7280', whiteSpace:'nowrap' }}>
          Showing <strong>{total ? start+1 : 0}</strong>–<strong>{rowsPerPage===-1?total:Math.min(end, total)}</strong> of <strong>{total.toLocaleString('en-IN')}</strong>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
          <span style={{ color:'#6b7280', whiteSpace:'nowrap', fontSize:11 }}>ROWS/PAGE</span>
          <RppSelect value={rowsPerPage} onChange={n => { setRowsPerPage(n); setPage(1) }} />
          <button onClick={() => setPage(1)} disabled={page===1} style={btnStyle(page===1)}>«</button>
          <button onClick={() => setPage(p => Math.max(1,p-1))} disabled={page===1} style={btnStyle(page===1)}>‹</button>
          <span style={{ padding:'3px 10px', borderRadius:6, background:'#0747bd', color:'#fff', fontWeight:700, fontSize:12, minWidth:28, textAlign:'center' as const }}>{page}</span>
          <button onClick={() => setPage(p => Math.min(totalPages,p+1))} disabled={page===totalPages} style={btnStyle(page===totalPages)}>›</button>
          <button onClick={() => setPage(totalPages)} disabled={page===totalPages} style={btnStyle(page===totalPages)}>»</button>
        </div>
      </div>
    </div>
  )
})

// ── GroupedTable — table-custom with expand/collapse group rows ───────────────
interface GroupedTableProps { panel: CPanel; data: any[] }
const GroupedTable = memo(({ panel, data }: GroupedTableProps) => {
  const cols          = panel.customColumns || []
  const cw            = useCustomColWidths(panel)
  const groupByFields = panel.groupBy || []
  const pageSize      = panel.pageSize || 200
  const [openL1, setOpenL1] = useState<Record<string,boolean>>({})
  const [openL2, setOpenL2] = useState<Record<string,boolean>>({})

  const groupMeta = panel.groupMeta || []

  // Render badge count pills for a set of rows
  const renderBadgeCounts = (rows: any[], badgeCol: string, badgeColDef?: CTableColumn, badgeOrder?: string[], countOnly?: boolean) => {
    const counts: Record<string, number> = {}
    rows.forEach(r => { const v = String(r[badgeCol.toLowerCase()] ?? r[badgeCol.toUpperCase()] ?? ''); if (v) counts[v] = (counts[v]||0)+1 })
    const entries = Object.entries(counts)
    if (badgeOrder?.length) {
      entries.sort(([a], [b]) => {
        const ai = badgeOrder.findIndex(o => o.toUpperCase() === a.toUpperCase())
        const bi = badgeOrder.findIndex(o => o.toUpperCase() === b.toUpperCase())
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
      })
    }
    return entries.map(([val, cnt]) => {
      const color = badgeColDef?.badgeColors?.[val] || badgeColDef?.badgeColors?.[val.toUpperCase()] || badgeColDef?.badgeColor || STATUS_COLORS[val.toUpperCase()] || '#6b7280'
      return (
        <span key={val} title={`${val}: ${cnt}`}
          style={{ display:'inline-flex', alignItems:'center', gap:3, padding: countOnly ? '1px 7px' : '1px 8px', borderRadius:20, background:color, color:'#fff', fontSize:11, fontWeight:700, marginLeft:4, cursor:'default' }}>
          {countOnly ? (
            <span style={{ fontSize:11, fontWeight:800 }}>{cnt}</span>
          ) : (
            <>
              <span style={{ fontSize:9, opacity:0.85 }}>{val}</span>
              <span style={{ background:'rgba(0,0,0,0.2)', borderRadius:10, padding:'0 5px', fontSize:10, fontWeight:800 }}>{cnt}</span>
            </>
          )}
        </span>
      )
    })
  }

  // Render template string like '{styleno} · {buyer} Del {deldate}'
  const renderTemplate = (template: string, row: any) =>
    template.replace(/\{(\w+)\}/g, (_, f) => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? ''))

  // Find badge column definition
  const badgeColDef = (col: string) => (panel.customColumns||[]).find(c => c.badge && c.fields.includes(col))
  useEffect(() => {
    if (!data.length) return
    const l1: Record<string,boolean> = {}
    const l2: Record<string,boolean> = {}
    data.forEach(row => {
      const k1 = String(row[groupByFields[0]?.toLowerCase()] ?? row[groupByFields[0]?.toUpperCase()] ?? '')
      const k2 = groupByFields[1] ? String(row[groupByFields[1]?.toLowerCase()] ?? row[groupByFields[1]?.toUpperCase()] ?? '') : ''
      l1[k1] = true
      if (k2) l2[`${k1}__${k2}`] = true
    })
    setOpenL1(l1); setOpenL2(l2)
  }, [data.length, groupByFields.join(',')])

  // Listen for expand/collapse events from PanelCard title buttons
  useEffect(() => {
    const handler = (e: Event) => {
      const action = (e as CustomEvent).detail
      if (action === 'expand') expandAll()
      else collapseAll()
    }
    document.addEventListener(`cview-grp-${panel.id}`, handler)
    return () => document.removeEventListener(`cview-grp-${panel.id}`, handler)
  }, [panel.id])

  const STATUS_COLORS: Record<string,string> = {
    EARLY:'#22c55e', ONTIME:'#0747bd', 'ON TIME':'#0747bd',
    DUE:'#f59e0b', DELAY:'#f97316', OVERDUE:'#ef4444', 'OVER DUE':'#ef4444', PLANNED:'#8b5cf6',
  }

  const renderCell = (row: any, col: CTableColumn) => {
    const vals    = col.fields.map(f => String(row[f.toLowerCase()] ?? row[f.toUpperCase()] ?? ''))
    if (col.image) return <CImageCell value={vals[0]} size={col.imageSize} round={col.imageRound} align={col.align} />
    const primary = vals[0]; const secondary = vals.slice(1)
    const bgColor = col.badge ? (col.badgeColors?.[primary] || col.badgeColors?.[primary.toUpperCase()] || col.badgeColor || STATUS_COLORS[primary.toUpperCase()] || '#6b7280') : undefined
    return col.badge ? (
      <span style={{ display:'inline-block', padding:'3px 12px', borderRadius:20, background:bgColor, color:'#fff', fontSize:11, fontWeight:700, whiteSpace:'nowrap' }}>{primary}</span>
    ) : (
      <div>
        <div style={{ fontWeight:500, color:'#111827', whiteSpace:'nowrap' }}>{primary}</div>
        {secondary.map((s, si) => s ? <div key={si} style={{ fontSize:11, color:'#6b7280', marginTop:1 }}>{s}</div> : null)}
      </div>
    )
  }

  // Build groups
  type GroupNode = { key: string; rows: any[]; children: Record<string, { key:string; rows:any[] }> }
  // Sort data by sortBy before grouping
  const sortedData = panel.sortBy?.length ? [...data].sort((a, b) => {
    for (const s of panel.sortBy!) {
      const av = String(a[s.col.toLowerCase()] ?? a[s.col.toUpperCase()] ?? '')
      const bv = String(b[s.col.toLowerCase()] ?? b[s.col.toUpperCase()] ?? '')
      const n = av.localeCompare(bv, undefined, { numeric: true })
      if (n !== 0) return s.dir === 'desc' ? -n : n
    }
    return 0
  }) : data

  const groups: Record<string, GroupNode> = {}
  for (const row of sortedData) {
    const k1 = String(row[groupByFields[0]?.toLowerCase()] ?? row[groupByFields[0]?.toUpperCase()] ?? '')
    if (!groups[k1]) groups[k1] = { key:k1, rows:[], children:{} }
    groups[k1].rows.push(row)
    if (groupByFields[1]) {
      const k2 = String(row[groupByFields[1]?.toLowerCase()] ?? row[groupByFields[1]?.toUpperCase()] ?? '')
      if (!groups[k1].children[k2]) groups[k1].children[k2] = { key:k2, rows:[] }
      groups[k1].children[k2].rows.push(row)
    }
  }

  const allOpen = Object.values(openL1).every(v => v !== false)

  const expandAll = () => {
    const l1: Record<string,boolean> = {}
    const l2: Record<string,boolean> = {}
    Object.values(groups).forEach(g => {
      l1[g.key] = true
      Object.values(g.children).forEach(s => { l2[`${g.key}__${s.key}`] = true })
    })
    setOpenL1(l1); setOpenL2(l2)
  }

  const collapseAll = () => {
    const l1: Record<string,boolean> = {}
    Object.values(groups).forEach(g => { l1[g.key] = false })
    setOpenL1(l1); setOpenL2({})
  }

  if (!cols.length) return <div style={{ padding:20, textAlign:'center', color:'#9ca3af', fontSize:13 }}>Configure columns in Edit Panel</div>

  const [page, setPage] = React.useState(1)
  const rowsPerPageOpts = [10, 25, 50, 100, 200, -1]  // -1 = All
  const defaultRpp = 50
  const [rowsPerPage, setRowsPerPage] = React.useState(defaultRpp)

  // Reset page when data changes
  React.useEffect(() => { setPage(1) }, [data.length])

  // For non-grouped: paginate flat rows
  const allFlatRows = React.useMemo(() => {
    if (Object.values(groups).some(g => Object.keys(g.children).length > 0) || Object.values(groups).some(g => Object.keys(groups).length > 0)) return []
    return sortedData
  }, [groups, sortedData])

  const totalRows = data.length
  const effRpp = rowsPerPage === -1 ? totalRows || 1 : rowsPerPage
  const totalPages = Math.max(1, Math.ceil(totalRows / effRpp))
  const pageStart = (page - 1) * effRpp
  const pageEnd = rowsPerPage === -1 ? totalRows : pageStart + effRpp

  return (
    <div>
      {/* Table with sticky header fix: use position:relative on wrapper, overflow on tbody via CSS */}
      <div style={{ position:'relative', border:`1px solid ${panel.tableRowBorder||'#e5e7eb'}`, borderRadius:6, overflow:'hidden' }}>
        <div style={{ overflowX:'auto', overflowY:'auto', maxHeight:560 }}>
          <table style={{ ...cw.tableStyle, borderCollapse:'collapse', fontSize:12 }}>
            <thead style={{ position:'sticky', top:0, zIndex:2 }}>
              <tr style={{ background:panel.tableHeaderBg||'#1e293b' }}>
                {cols.map((col, ci) => (
                  <th key={ci} data-ccol={ccolKey(col)} style={{ padding:'8px 10px', textAlign:(col.align||'left') as any, fontWeight:700, color:panel.tableHeaderColor||'#fff', borderRight:'1px solid #334155', whiteSpace:'nowrap', position:'sticky', top:0, background:panel.tableHeaderBg||'#1e293b',
                    ...(cw.widthOf(col) !== undefined ? { width: cw.widthOf(col), overflow:'hidden', textOverflow:'ellipsis' } : {}) }}>
                    {col.header}
                    {cw.enabled && <ColResizeHandle onMouseDown={e => cw.startResize(e, ci)} onDoubleClick={cw.reset} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(() => {
                const pageRows = new Set(sortedData.slice(pageStart, pageEnd))
                return Object.values(groups).map(group => {
                  const isL1Open = openL1[group.key] !== false
                  const subGroups = Object.values(group.children)
                  const hasL2 = subGroups.length > 0
                  if (!group.rows.some(r => pageRows.has(r))) return null
                  return (
                    <React.Fragment key={group.key}>
                      <tr style={{ background:panel.tableGroupBg?.[0]||'#1e3a5f', cursor:'pointer' }} onClick={() => setOpenL1(p => ({ ...p, [group.key]: !isL1Open }))}>
                        <td colSpan={cols.length} style={{ padding:'7px 12px', color:panel.tableGroupColor?.[0]||'#fff', fontWeight:700, fontSize:12 }}>
                          <span style={{ marginRight:8, fontSize:11 }}>{isL1Open ? '▾' : '▸'}</span>
                          <span style={{ color:panel.tableGroupColor?.[0]||'#93c5fd' }}>{group.key}</span>
                          {groupMeta[0]?.template && group.rows[0] && (
                            <span style={{ marginLeft:12, fontSize:11, fontWeight:400, opacity:0.85 }}>{renderTemplate(groupMeta[0].template, group.rows[0])}</span>
                          )}
                          <span style={{ marginLeft:10, fontSize:11, opacity:0.6, fontWeight:400 }}>{group.rows.length} tasks · {group.rows.length} rows</span>
                          {groupMeta[0]?.badgeCounts && renderBadgeCounts(group.rows, groupMeta[0].badgeCounts, badgeColDef(groupMeta[0].badgeCounts), groupMeta[0].badgeOrder, groupMeta[0].badgeCountOnly)}
                        </td>
                      </tr>
                      {isL1Open && (hasL2 ? subGroups.map(sub => {
                        const l2Key = `${group.key}__${sub.key}`
                        const isL2Open = openL2[l2Key] !== false
                        if (!sub.rows.some(r => pageRows.has(r))) return null
                        return (
                          <React.Fragment key={sub.key}>
                            <tr style={{ background:panel.tableGroupBg?.[1]||'#2d4a6b', cursor:'pointer' }} onClick={() => setOpenL2(p => ({ ...p, [l2Key]: !isL2Open }))}>
                              <td colSpan={cols.length} style={{ padding:'5px 24px', color:panel.tableGroupColor?.[1]||'#e2e8f0', fontWeight:600, fontSize:11 }}>
                                <span style={{ marginRight:6, fontSize:10 }}>{isL2Open ? '▾' : '▸'}</span>
                                <span style={{ color:panel.tableGroupColor?.[1]||'#bfdbfe' }}>{sub.key}</span>
                                {groupMeta[1]?.template && sub.rows[0] && (
                                  <span style={{ marginLeft:10, fontSize:11, fontWeight:400, opacity:0.8 }}>{renderTemplate(groupMeta[1].template, sub.rows[0])}</span>
                                )}
                                <span style={{ marginLeft:8, fontSize:10, opacity:0.6, fontWeight:400 }}>{sub.rows.length} rows</span>
                                {groupMeta[1]?.badgeCounts && renderBadgeCounts(sub.rows, groupMeta[1].badgeCounts, badgeColDef(groupMeta[1].badgeCounts), groupMeta[1].badgeOrder, groupMeta[1].badgeCountOnly)}
                              </td>
                            </tr>
                            {isL2Open && sub.rows.filter(r => pageRows.has(r)).map((row, ri) => (
                              <tr key={ri} style={{ background:ri%2===0?(panel.tableBodyBg||'#fff'):(panel.tableAltBg||'#f8fafc'), borderBottom:`1px solid ${panel.tableRowBorder||'#e5e7eb'}` }}>
                                {cols.map((col, ci) => (
                                  <td key={ci} style={{ padding:'5px 10px', paddingLeft:ci===0?32:10, borderRight:`1px solid ${panel.tableCellBorder||'#f1f5f9'}`, textAlign:(col.align||'left') as any, verticalAlign:'top', ...(cw.hasWidths ? { overflow:'hidden', overflowWrap:'anywhere' as const } : {}) }}>
                                    {renderCell(row, col)}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </React.Fragment>
                        )
                      }) : group.rows.filter(r => pageRows.has(r)).map((row, ri) => (
                        <tr key={ri} style={{ background:ri%2===0?'#fff':'#f8fafc', borderBottom:`1px solid ${panel.tableRowBorder||'#e5e7eb'}` }}>
                          {cols.map((col, ci) => (
                            <td key={ci} style={{ padding:'5px 10px', paddingLeft:ci===0?24:10, borderRight:`1px solid ${panel.tableCellBorder||'#f1f5f9'}`, textAlign:(col.align||'left') as any, verticalAlign:'top', ...(cw.hasWidths ? { overflow:'hidden', overflowWrap:'anywhere' as const } : {}) }}>
                              {renderCell(row, col)}
                            </td>
                          ))}
                        </tr>
                      )))}
                    </React.Fragment>
                  )
                })
              })()}
              {!data.length && <tr><td colSpan={cols.length} style={{ padding:24, textAlign:'center', color:'#9ca3af' }}>No data</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination bar */}
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 12px', background:'#f9fafb', borderTop:'1px solid #e5e7eb', fontSize:12, gap:8 }}>
        <div style={{ color:'#6b7280', whiteSpace:'nowrap' }}>
          Showing <strong>{Math.min(pageStart+1, totalRows)}</strong>–<strong>{rowsPerPage===-1?totalRows:Math.min(pageEnd, totalRows)}</strong> of <strong>{totalRows.toLocaleString('en-IN')}</strong>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
          <span style={{ color:'#6b7280', whiteSpace:'nowrap', fontSize:11 }}>ROWS/PAGE</span>
          <RppSelect value={rowsPerPage} onChange={n => { setRowsPerPage(n); setPage(1) }} />
          <button onClick={() => setPage(1)} disabled={page===1} style={{ padding:'3px 9px', borderRadius:6, border:'1px solid #d1d5db', background:'#fff', cursor:page===1?'not-allowed':'pointer', color:page===1?'#d1d5db':'#374151', fontSize:12 }}>«</button>
          <button onClick={() => setPage(p => Math.max(1,p-1))} disabled={page===1} style={{ padding:'3px 9px', borderRadius:6, border:'1px solid #d1d5db', background:'#fff', cursor:page===1?'not-allowed':'pointer', color:page===1?'#d1d5db':'#374151', fontSize:12 }}>‹</button>
          <span style={{ padding:'3px 10px', borderRadius:6, background:'#0747bd', color:'#fff', fontWeight:700, fontSize:12, minWidth:28, textAlign:'center' as const }}>{page}</span>
          <button onClick={() => setPage(p => Math.min(totalPages,p+1))} disabled={page===totalPages} style={{ padding:'3px 9px', borderRadius:6, border:'1px solid #d1d5db', background:'#fff', cursor:page===totalPages?'not-allowed':'pointer', color:page===totalPages?'#d1d5db':'#374151', fontSize:12 }}>›</button>
          <button onClick={() => setPage(totalPages)} disabled={page===totalPages} style={{ padding:'3px 9px', borderRadius:6, border:'1px solid #d1d5db', background:'#fff', cursor:page===totalPages?'not-allowed':'pointer', color:page===totalPages?'#d1d5db':'#374151', fontSize:12 }}>»</button>
        </div>
      </div>
    </div>
  )

})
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

  const toggle = (val: string) => {
    const next = selected.includes(val) ? selected.filter(v => v !== val) : [...selected, val]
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

interface FilterDropdownProps {
  filter: CFilter
  value: any
  onChange: (paramName: string, val: any) => void
}
// ── Date Picker filter ────────────────────────────────────────────────────────
// Draft while the user steps ↑/↓ or uses the calendar; applied on Apply / Enter only
// (Clear removes it, Esc closes unchanged). Applying on every change closed the dropdown
// after the first step, so a month or day could not be stepped to.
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
const FilterDropdown = memo(({ filter: f, value, onChange }: FilterDropdownProps) => {
  const [open, setOpen]     = useState(false)
  const [search, setSearch] = useState('')
  const [popPos, setPopPos] = useState({ top: 0, left: 0, width: 0 })
  const ref    = React.useRef<HTMLDivElement>(null)
  const btnRef = React.useRef<HTMLButtonElement>(null)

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
  }, [f.paramName, f.type]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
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

  const toggle = (val: string) => {
    if (f.type === 'select') { onChange(f.paramName, selected[0] === val ? null : val); setOpen(false); return }
    const next = selected.includes(val) ? selected.filter(v => v !== val) : [...selected, val]
    onChange(f.paramName, next.length ? next : null)
  }
  const clearAll  = () => { onChange(f.paramName, null); setSearch('') }
  // date range: both sides empty = no filter (not ['',''], which showed two blank chips)
  const setRange = (from: string, to: string) => onChange(f.paramName, (from || to) ? [from, to] : null)
  const selectAll = () => { onChange(f.paramName, f.options.map(o => o.value)) }

  const isDateRange = f.type === 'daterange'
  const dateRangeVal = isDateRange && Array.isArray(value) ? value : null

  const label = isDateRange
    ? (dateRangeVal && (dateRangeVal[0] || dateRangeVal[1])
        ? `${dateRangeVal[0] || '…'} → ${dateRangeVal[1] || '…'}`
        : f.label)
    : selected.length === 0 ? f.label
    : selected.length === 1 ? (f.options.find(o => o.value === selected[0])?.label || selected[0])
    : f.label
  const hasValue = isDateRange
    ? !!(dateRangeVal && (dateRangeVal[0] || dateRangeVal[1]))
    : selected.length > 0
  const countBadge = (!isDateRange && selected.length > 1) ? selected.length : null

  return (
    <div style={{ position:'relative', width:'100%' }}>
      <button ref={btnRef} onClick={openDropdown} style={{
        display:'flex', alignItems:'center', gap:6, padding:'6px 12px', borderRadius:6, cursor:'pointer', width:'100%',
        border:`1px solid ${hasValue ? '#0747bd' : '#d1d5db'}`,
        background: hasValue ? '#eff6ff' : '#fff', color: hasValue ? '#0747bd' : '#374151',
        fontSize:13, fontWeight: hasValue ? 600 : 500, whiteSpace:'nowrap', transition:'all .15s',
      }}>
        {f.type === 'daterange' ? '📅 ' : ''}{label}
        {countBadge && (
          <span style={{ background:'#0747bd', color:'#fff', borderRadius:10, fontSize:10, fontWeight:700, padding:'1px 6px', marginLeft:2 }}>{countBadge}</span>
        )}
        {hasValue && !countBadge && <span onClick={e => { e.stopPropagation(); clearAll() }} style={{ marginLeft:2, color:'#9ca3af', fontWeight:400, fontSize:12 }}>✕</span>}
        <span style={{ fontSize:10, color:'inherit', opacity:.7 }}>▾</span>
      </button>

      {open && typeof document !== 'undefined'
        ? ReactDOM.createPortal(
        <div ref={ref} style={{ position: 'fixed', top: popPos.top, left: popPos.left, zIndex: 99999, background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, boxShadow:'0 8px 24px rgba(0,0,0,.15)', minWidth: Math.max(220, popPos.width || 0), maxWidth: Math.max(320, popPos.width || 0), overflow:'hidden' }}>
          <style>{`.cv-dd input[type=checkbox]{appearance:checkbox!important;-webkit-appearance:checkbox!important;width:15px!important;height:15px!important;border-radius:3px!important;background:#fff!important;border:1.5px solid #d1d5db!important;margin:0!important;padding:0!important;cursor:pointer!important;accent-color:#0747bd!important}`}</style>
          <div className="cv-dd">
            {f.type === 'daterange' && (
              <div style={{ padding:'10px 12px' }}>
                {/* Date presets */}
                {(() => {
                  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
                  const presets: { label: string; range: () => [string, string] }[] = [
                    { label: 'This Month',    range: () => { const n = new Date(); return [fmt(new Date(n.getFullYear(), n.getMonth(), 1)), fmt(new Date(n.getFullYear(), n.getMonth() + 1, 0))] } },
                    { label: 'Last Month',    range: () => { const n = new Date(); return [fmt(new Date(n.getFullYear(), n.getMonth() - 1, 1)), fmt(new Date(n.getFullYear(), n.getMonth(), 0))] } },
                    { label: 'This Quarter',  range: () => { const n = new Date(); const q = Math.floor(n.getMonth() / 3); return [fmt(new Date(n.getFullYear(), q * 3, 1)), fmt(new Date(n.getFullYear(), q * 3 + 3, 0))] } },
                    { label: 'This Year',     range: () => { const y = new Date().getFullYear(); return [fmt(new Date(y, 0, 1)), fmt(new Date(y, 11, 31))] } },
                    { label: 'Last Year',     range: () => { const y = new Date().getFullYear() - 1; return [fmt(new Date(y, 0, 1)), fmt(new Date(y, 11, 31))] } },
                    { label: 'Last 12 Months',range: () => { const n = new Date(); const from = new Date(n); from.setFullYear(from.getFullYear() - 1); from.setDate(from.getDate() + 1); return [fmt(from), fmt(n)] } },
                    { label: 'Current FY',    range: () => { const n = new Date(); const fy = n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1; return [fmt(new Date(fy, 3, 1)), fmt(new Date(fy + 1, 2, 31))] } },
                    { label: 'Last FY',       range: () => { const n = new Date(); const fy = (n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1) - 1; return [fmt(new Date(fy, 3, 1)), fmt(new Date(fy + 1, 2, 31))] } },
                  ]
                  const curFrom = Array.isArray(value) ? (value[0]||'') : ''
                  const curTo   = Array.isArray(value) ? (value[1]||'') : ''
                  return (
                    <div style={{ display:'flex', flexWrap:'wrap', gap:4, marginBottom:10 }}>
                      {presets.map(p => {
                        const [pf, pt] = p.range()
                        const active = curFrom === pf && curTo === pt
                        return (
                          <button key={p.label} onClick={() => { onChange(f.paramName, [pf, pt]); setOpen(false) }}
                            style={{ fontSize:11, padding:'3px 9px', borderRadius:12, border:`1px solid ${active ? '#0747bd' : '#d1d5db'}`,
                              background: active ? '#0747bd' : '#f9fafb', color: active ? '#fff' : '#374151',
                              cursor:'pointer', fontWeight: active ? 700 : 500, whiteSpace:'nowrap' }}>
                            {p.label}
                          </button>
                        )
                      })}
                    </div>
                  )
                })()}
                <div style={{ fontSize:11, color:'#6b7280', marginBottom:4 }}>FROM</div>
                <input type="date" style={{ ...SS.input, marginBottom:8 }}
                  value={Array.isArray(value) ? (value[0]||'') : ''}
                  onChange={e => setRange(e.target.value, Array.isArray(value) ? (value[1]||'') : '')}
                  onBlur={e => setRange(e.target.value, Array.isArray(value) ? (value[1]||'') : '')} />
                <div style={{ fontSize:11, color:'#6b7280', marginBottom:4 }}>TO</div>
                <input type="date" style={SS.input}
                  value={Array.isArray(value) ? (value[1]||'') : ''}
                  onChange={e => setRange(Array.isArray(value) ? (value[0]||'') : '', e.target.value)}
                  onBlur={e => setRange(Array.isArray(value) ? (value[0]||'') : '', e.target.value)} />
              </div>
            )}
            {f.type === 'date' && (
              <DateFilterInput value={selected[0]||''} inputStyle={SS.input}
                onApply={v => onChange(f.paramName, v)} onClose={() => setOpen(false)} />
            )}
            {(f.type === 'text' || f.type === 'number') && (
              <div style={{ padding:'10px 12px' }}>
                <input style={SS.input} type={f.type} value={selected[0]||''} placeholder={f.type==='number' ? '0' : 'Search…'}
                  onChange={e => onChange(f.paramName, e.target.value||null)}
                  onKeyDown={e => e.key==='Enter' && setOpen(false)} />
              </div>
            )}
            {(f.type === 'select' || f.type === 'multiselect') && (
              <>
                <div style={{ padding:'8px 10px', borderBottom:'1px solid #f3f4f6' }}>
                  <input style={{ ...SS.input, fontSize:12 }} placeholder={`Search ${f.label}…`} value={search} onChange={e => setSearch(e.target.value)} autoFocus />
                </div>
                {f.type === 'multiselect' && (
                  <div style={{ display:'flex', borderBottom:'1px solid #f3f4f6' }}>
                    <button onClick={selectAll} style={{ flex:1, padding:'5px 8px', fontSize:11, color:'#0747bd', background:'none', border:'none', cursor:'pointer', borderRight:'1px solid #f3f4f6' }}>All</button>
                    <button onClick={clearAll}  style={{ flex:1, padding:'5px 8px', fontSize:11, color:'#6b7280', background:'none', border:'none', cursor:'pointer' }}>Clear</button>
                  </div>
                )}
                <div style={{ maxHeight:200, overflowY:'auto' }}>
                  {f.defaultAll && (
                    <div style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 12px', cursor:'pointer', borderBottom:'1px solid #f9fafb' }} onClick={clearAll}>
                      <input type="checkbox" readOnly checked={selected.length===0} onChange={() => {}} style={{ width:15, height:15, cursor:'pointer', flexShrink:0 }} />
                      <span style={{ fontSize:13, color:'#6b7280' }}>All</span>
                    </div>
                  )}
                  {filteredOptions.map(o => (
                    <div key={o.value} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 12px', cursor:'pointer', background: selected.includes(o.value) ? '#eff6ff' : 'transparent', borderBottom:'1px solid #f9fafb' }}
                      onMouseEnter={e => { if(!selected.includes(o.value)) (e.currentTarget as HTMLDivElement).style.background='#f9fafb' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background=selected.includes(o.value)?'#eff6ff':'transparent' }}
                      onClick={() => toggle(o.value)}>
                      <input type="checkbox" readOnly checked={selected.includes(o.value)} onChange={() => {}} style={{ width:15, height:15, cursor:'pointer', flexShrink:0 }} />
                      <span style={{ fontSize:13, color:'#111827' }}>{o.label}</span>
                    </div>
                  ))}
                  {filteredOptions.length === 0 && <div style={{ padding:'12px', fontSize:12, color:'#9ca3af', textAlign:'center' }}>No results</div>}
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
// Main component
// ══════════════════════════════════════════════════════════════════════════════

export default function CViewPage() {
  const { app } = useAuthStore()
  const [views, setViews]           = useState<CView[]>([])
  const [activeId, setActiveId]     = useState<string|null>(null)
  const [view, setView]             = useState<CView|null>(null)
  const [mode, setMode]             = useState<'viewer'|'designer'>('designer')
  const [loading, setLoading]       = useState(false)
  const [saving, setSaving]         = useState(false)
  const [scriptOpen, setScriptOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [filterValues, setFilterValues] = useState<Record<string,any>>({})
  const [panelData, setPanelData]       = useState<Record<string,any[]>>({})
  const [activeDimMap, setActiveDimMap] = useState<Record<string,number>>({})
  const [collapsedCts, setCollapsedCts] = useState<Record<string,boolean>>({})
  const [collapsedHMap, setCollapsedHMap] = useState<Record<string,number>>({})
  const ctOriginalH = React.useRef<Record<string,number>>({})
  const [activeTabMap, setActiveTabMap] = useState<Record<string,string>>({})  // panelId -> active cyclicDim index
  const [panelLoading]                  = useState<Record<string,boolean>>({})
  const [cachedRows, setCachedRows]     = useState<any[]>([])
  const cachedRowsViewRef = useRef<string | null>(null)   // the view the cached rows belong to
  const loadSeqRef        = useRef(0)                     // newest script load wins
  const optSeqRef         = useRef(0)                     // newest filter-options run wins
  const savedSnapRef      = useRef<string>('')            // saved config, for the unsaved-changes check
  const [clickFilters, setClickFilters] = useState<Record<string,any>>({})
  const [editPanel, setEditPanel]   = useState<CPanel|null>(null)
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null)
  const activeSheetIdRef = useRef<string | null>(null)
  activeSheetIdRef.current = activeSheetId  // sync immediately during render
  const [renamingSheetId, setRenamingSheetId] = useState<string | null>(null)

  const defaultLayout = (sheetPanels?: CPanel[], sheetFiltersArg?: CFilter[], sheetContainersArg?: CContainer[]): LayoutItem[] => {
    const filterList = sheetFiltersArg || view?.viewconfig.filters || []
    const filters = filterList.map((f: CFilter, i: number) => ({
      i: f.id, x: f.x ?? (i * 2) % (view?.viewconfig.cols || 12), y: f.y ?? 0,
      w: (f as any).w ?? 2, h: (f as any).h ?? (f.type === 'listbox' ? 5 : 1),
      minW: 1, minH: 1,
    }))
    const panelList = sheetPanels || view?.viewconfig.panels || []
    const panels = panelList.map((p, i) => ({
      i: p.id, x: (p as any).x ?? (i * 4) % (view?.viewconfig.cols || 12), y: (p as any).y ?? 2 + Math.floor((i * 4) / (view?.viewconfig.cols || 12)) * 5,
      w: (p as any).w ?? (p as any).span ?? 4, h: (p as any).h ?? (p.type === 'kpi-multi' ? 3 : p.type === 'kpi' ? 2 : 8),
      minW: 1, minH: p.type === 'kpi-multi' ? 2 : p.type === 'kpi' ? 1 : 2,
    }))
    const sheetCtList = sheetContainersArg || view?.viewconfig.containers || []
    const containers = sheetCtList.map((ct, i) => ({
      i: 'ct_' + ct.id,
      x: ct.x ?? (i * 6) % (view?.viewconfig.cols || 12),
      y: ct.y ?? 6 + Math.floor(i * 6 / (view?.viewconfig.cols || 12)) * 10,
      w: ct.w ?? 6,
      h: (() => { const _kpiOnly = ct.rows.every((r: any) => r.panels.every((p: any) => p.type === 'kpi-multi' || p.type === 'kpi' || p.type === 'text' || p.type === 'plain')) && !(ct.tabs && ct.tabs.length > 0); return _kpiOnly ? Math.min(ct.h ?? 3, 3) : (ct.h ?? 8) })(),
      minW: 2, minH: 2,
    }))
    return [...filters, ...panels, ...containers]
  }
  // mergedLayout computed after sheet helpers (where activeSheet is available)
  let mergedLayout: LayoutItem[] = defaultLayout()
  const [editFilter, setEditFilter] = useState<CFilter|null>(null)
  const [designTab, setDesignTab]   = useState<'filters'|'panels'|'settings'>('panels')
  const [layoutEdit, setLayoutEdit] = useState(false)
  const [layoutVersion, setLayoutVersion] = useState(0)  // increment to force GridLayout re-render
  const liveLayoutRef = useRef<LayoutItem[]>([])
  const prevSheetIdRef = useRef<string|null>(null)
  if (prevSheetIdRef.current !== activeSheetId) { prevSheetIdRef.current = activeSheetId; liveLayoutRef.current = [] }
  const [containerWidth, setContainerWidth] = useState(1200)
  const gridWrapRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = gridWrapRef.current; if (!el) return
    const ro = new ResizeObserver(entries => setContainerWidth(entries[0].contentRect.width))
    ro.observe(el); setContainerWidth(el.offsetWidth)
    return () => ro.disconnect()
  }, [])

  const fetchedRef = useRef(false)
  useEffect(() => {
    if (!app || fetchedRef.current) return
    fetchedRef.current = true
    setLoading(true)
    getCViews(app)
      .then(({ data }) => {
        if (data?.status === false) { toast.error('Failed to load cViews: ' + (data.message || '')); return }
        const loaded: CView[] = (data.views || []).map(migrateViewContainers)
        setViews(loaded)
        if (loaded.length > 0 && !activeId) { setActiveId(loaded[0].viewid); setView(migrateViewContainers(loaded[0])) }
      })
      .catch(() => toast.error('Failed to load cViews'))
      .finally(() => setLoading(false))
  }, [app])

  const loadFilterOptions = useCallback(async (v: CView, rows: any[], activeFilters?: Record<string, any>) => {
    if (!v?.viewconfig?.filters?.length) return
    const seq = ++optSeqRef.current
    const updatedFilters = await Promise.all(v.viewconfig.filters.map(async f => {
      if (!f.paramName) return f

      // If filter has SQL — run it against DB (other filters' values go in as :params)
      if (f.sql?.trim()) {
        try {
          const { data } = await runCViewSQL(app!, f.sql, cvSqlParams(f.sql, activeFilters), 500)
          // a SQL error used to wipe this filter's options silently
          if (data?.status === false) { toast.error(`Filter "${f.label || f.paramName}": ${data.message || 'query error'}`); return f }
          if (data?.truncated) toast(`Filter "${f.label || f.paramName}": only the first 500 options`, { icon: '⚠' })
          const sqlRows: any[] = data?.data?.rows || data?.rows || []
          const options = sqlRows.map((r: any) => {
            const rLow = Object.fromEntries(Object.entries(r).map(([k,v]) => [k.toLowerCase(), v]))
            const keys = Object.keys(r)
            const hasValue = 'value' in rLow; const hasLabel = 'label' in rLow
            const val = String(hasValue ? rLow['value'] : r[keys[0]] ?? '')
            const lbl = String(hasLabel ? rLow['label'] : (r[keys[1]] ?? r[keys[0]] ?? ''))
            return { value: val, label: lbl }
          }).filter(o => o.value)
          return { ...f, options }
        } catch { return f }
      }

      // No SQL — compute distinct from cachedRows with cascading
      const filteredRows = rows.filter(row => {
        for (const otherFilter of v.viewconfig.filters) {
          if (otherFilter.id === f.id) continue
          // Skip column-selector sources (e.g. dtfor) and linkedColFilter dateranges
          if (v.viewconfig.filters.some(x => x.linkedColFilter === otherFilter.paramName)) continue
          if (otherFilter.linkedColFilter || otherFilter.type === 'daterange') continue
          const val = activeFilters?.[otherFilter.paramName]
          if (!val || (Array.isArray(val) && !val.length)) continue
          // trimmed + case-insensitive, like the trimmed option values (CHAR-padded data
          // emptied other filters' option lists in the preview)
          const rowVal = String(row[otherFilter.paramName] ?? row[otherFilter.paramName?.toLowerCase()] ?? '').trim().toLowerCase()
          if (Array.isArray(val)) { if (!val.some((x: any) => String(x).trim().toLowerCase() === rowVal)) return false }
          else if (otherFilter.type === 'text') { if (!rowVal.includes(String(val).toLowerCase().trim())) return false }
          else if (otherFilter.type === 'date') { if (!rowVal.startsWith(String(val).trim().toLowerCase())) return false }
          else { if (rowVal !== String(val).trim().toLowerCase()) return false }
        }
        return true
      })
      // Also include all rows matching this filter's own current value
      // so its own options don't disappear when selected
      const selfVal = activeFilters?.[f.paramName]
      const allRows = selfVal ? rows : filteredRows
      const sourceRows = selfVal ? rows.filter(row => {
        const rv = String(row[f.paramName] ?? row[f.paramName?.toLowerCase()] ?? '').trim().toLowerCase()
        if (Array.isArray(selfVal)) return selfVal.some((x: any) => String(x).trim().toLowerCase() === rv) || filteredRows.includes(row)
        return rv === String(selfVal).trim().toLowerCase() || filteredRows.includes(row)
      }) : filteredRows
      void allRows // suppress unused
      const seen = new Set<string>()
      const options: { value: string; label: string }[] = []
      for (const row of sourceRows) {
        const v2 = String(row[f.paramName] ?? row[f.paramName?.toLowerCase()] ?? '').trim()
        if (v2 && !seen.has(v2)) { seen.add(v2); options.push({ value: v2, label: v2 }) }
      }
      return { ...f, options: options.sort((a, b) => a.label.localeCompare(b.label)) }
    }))

    // only the OPTIONS are merged, by filter id, into the CURRENT view — writing the whole
    // filter list built from `v` replaced filters added / edited (or another view's
    // filters, after a switch) while the SQL was running
    if (seq !== optSeqRef.current) return
    const optMap = new Map(updatedFilters.map(f => [f.id, (f as any).options]))
    setView(prev => (!prev || prev.viewid !== v.viewid) ? prev : {
      ...prev, viewconfig: { ...prev.viewconfig, filters: prev.viewconfig.filters.map(f => optMap.has(f.id) ? { ...f, options: optMap.get(f.id) ?? f.options } : f) },
    })
  }, [app])

  const runPanels = useCallback((v: CView, fv: Record<string,any>, cf: Record<string,any>, rows: any[], dimMap?: Record<string,number>) => {
    const hasPanels = (v?.viewconfig?.panels?.length||0) > 0
      || (v?.viewconfig?.containers||[]).some(c=>c.rows.some(r=>r.panels.length>0))
      || (v?.viewconfig?.sheets||[]).some(s=>(s.containers||[]).some(c=>c.rows.some(r=>r.panels.length>0)))
    if (!hasPanels) return
    // the cyclic-dim tab picked by the user survives filter / click re-runs (it reset to dim 0)
    dimMap = dimMap ?? activeDimMapRef.current

    const getRowVal = (row: any, col: string): string => {
      const raw = row[col] ?? row[col.toLowerCase()] ?? ''
      const day = cvDay(raw); if (day) return day
      return String(raw ?? '').trim()
    }
    const _empty = (val: any) => val === null || val === undefined || val === '' || (Array.isArray(val) && !val.length)

    const filtered = rows.filter(row => {
      for (const fil of v.viewconfig.filters) {
        const val = fv[fil.paramName]
        if (_empty(val)) continue   // a value of 0 is a real selection (`!val` skipped it)

        // Skip column-selector filters (e.g. dtfor — its value is a column name, not data)
        if (v.viewconfig.filters.some(other => other.linkedColFilter === fil.paramName)) continue

        // Dynamic column filter (e.g. daterange linked to dtfor)
        if (fil.linkedColFilter) {
          const colName = String(fv[fil.linkedColFilter] || '').toLowerCase().replace(/\s+/g, '')
          if (!colName) continue
          if (fil.type === 'daterange' && Array.isArray(val)) {
            const [from, to] = val
            if (!from && !to) continue
            const rv = getRowVal(row, colName)
            if (!rv) return false   // no date → outside any range
            if (from && rv < from) return false
            if (to   && rv > to)   return false
          }
          continue
        }

        // Normal filters
        const rowVal = getRowVal(row, fil.paramName).trim()
        if (fil.type === 'daterange' && Array.isArray(val)) {
          const [from, to] = val
          if ((from || to) && !rowVal) return false   // a row with no date kept slipping through a "to"-only range
          if (from && rowVal < from) return false
          if (to   && rowVal > to)   return false
        } else if (fil.type === 'number' && !Array.isArray(val) && !isNaN(numOrNaN(val))) {
          // numbers compare as numbers ("10" = "10.00")
          if (numOrNaN(rowVal) !== numOrNaN(val)) return false
        } else if (Array.isArray(val)) {
          // exact, trimmed, case-insensitive (the prefix match let "10" match "100" and an
          // empty row value match every selection) — same rule as css-app
          const _rv = rowVal.trim().toLowerCase()
          if (!val.some((v:string) => String(v).trim().toLowerCase() === _rv)) return false
        } else if (fil.type === 'text') {
          if (!rowVal.toLowerCase().includes(String(val).toLowerCase().trim())) return false
        } else if (fil.type === 'date') {
          const _sv = String(val).trim(); if (!rowVal || !(rowVal === _sv || rowVal.startsWith(_sv))) return false
        } else {
          if (String(val).trim().toLowerCase() !== rowVal.trim().toLowerCase()) return false
        }
      }
      for (const [param, val] of Object.entries(cf)) {
        // trimmed + case-insensitive, key lowercased like the rows (CHAR-padded values or a
        // clickFilter typed as STATUS filtered everything out)
        const rv = String(row[param] ?? row[param.toLowerCase()] ?? '').trim().toLowerCase()
        if (rv !== String(val ?? '').trim().toLowerCase()) return false
      }
      return true
    })
    const newPanelData: Record<string, any[]> = {}
    const allPanels: CPanel[] = [
      ...(v.viewconfig.panels || []),
      ...((v.viewconfig.containers || []).flatMap(c => [
        ...c.rows.flatMap(r => r.panels),
        ...(c.tabs||[]).flatMap(t => t.rows.flatMap(r => r.panels)),
      ])),
      ...((v.viewconfig.sheets || []).flatMap(s => (s.containers||[]).flatMap(ct => [
        ...ct.rows.flatMap(r => r.panels),
        ...(ct.tabs||[]).flatMap(t => t.rows.flatMap(r => r.panels)),
      ]))),
    ]
    for (const panel of allPanels) {
      const cyclicDims = (panel as any).cyclicDims as string[] | undefined
      const activeDimIdx = cyclicDims?.length ? ((dimMap || {})[panel.id] || 0) % cyclicDims.length : -1
      // Cyclic dims switch the series/color column (QlikView style), X-axis stays fixed
      const effectiveSeriesCol = (cyclicDims?.length && activeDimIdx >= 0) ? cyclicDims[activeDimIdx] : panel.seriesCol
      const lc = panel.labelCol?.toLowerCase()
      const vc = panel.valueCol?.toLowerCase()
      if (!lc || !vc) { newPanelData[panel.id] = filtered; continue }
      if (panel.type === 'kpi') {
        const kpiRows = filterRows(filtered, panel.filterExpr)
        const total = kpiRows.reduce((s, r) => { const v2 = numOrNaN(r[vc]); return s + (isNaN(v2) ? 0 : v2) }, 0)
        newPanelData[panel.id] = [{ [vc]: total }]
      } else if (panel.type === 'kpi-multi' || panel.type === 'table' || panel.type === 'table-custom' || panel.type === 'plain' || panel.type === 'text') {
        newPanelData[panel.id] = filtered
      } else {
        const agg = (panel as any).aggType || 'sum'
        const grouped: Record<string, number[]> = {}
        for (const row of filtered) {
          const label = String(row[lc] ?? row[lc?.toUpperCase()] ?? '')
          if (!label) continue
          if (!grouped[label]) grouped[label] = []
          const val = agg === 'count' ? 1 : numOrNaN(row[vc])   // null is skipped, not 0
          if (!isNaN(val)) grouped[label].push(val)
          else if (agg === 'count') grouped[label].push(1)
        }
        const compute = (vals: number[]) => {
          if (!vals.length) return 0
          if (agg === 'count') return vals.length
          if (agg === 'avg')   return vals.reduce((a,b)=>a+b,0)/vals.length
          if (agg === 'min')   return Math.min(...vals)
          if (agg === 'max')   return Math.max(...vals)
          return vals.reduce((a,b)=>a+b,0)  // sum default
        }
        const activeSeriesCol = effectiveSeriesCol || panel.seriesCol
        if (activeSeriesCol) {
          // Pivot: when cyclicDim active + panel.seriesCol set:
          //   xKey = lc + SEPARATOR + seriesCol (compound: CHMON+ORDYEAR)
          //   sc   = cyclicDim (CURRENCY/MERCH etc.) as color series
          // When cyclicDim active + no seriesCol: xKey=lc, sc=cyclicDim
          // When no cyclicDim: original behavior
          const hasCyclicWithSeries = !!(effectiveSeriesCol && panel.seriesCol)
          const sc = activeSeriesCol.toLowerCase()
          const subSc = hasCyclicWithSeries ? panel.seriesCol!.toLowerCase() : null
          const SEP = '|~|'
          const seriesVals = panel.seriesValues?.length && !effectiveSeriesCol
            ? panel.seriesValues
            : [...new Set(filtered.map((r: any) => String(r[sc] ?? r[sc.toUpperCase()] ?? '').trim()))].filter(Boolean)
          const pivoted: Record<string, any> = {}
          for (const row of filtered) {
            const baseKey = String(row[lc] ?? row[lc?.toUpperCase()] ?? '').trim()
            const subKey = subSc ? String(row[subSc] ?? row[subSc.toUpperCase()] ?? '').trim() : ''
            const xKey = subKey ? baseKey + SEP + subKey : baseKey
            const sKey = String(row[sc] ?? row[sc.toUpperCase()] ?? '').trim()
            if (!baseKey) continue
            if (!pivoted[xKey]) { pivoted[xKey] = { [lc]: baseKey, ...(subKey ? { _subLabel: subKey, _xKey: xKey } : {}) } }
            const val = agg === 'count' ? 1 : numOrNaN(row[vc])
            if (!pivoted[xKey][sKey]) pivoted[xKey][sKey] = []
            if (!isNaN(val)) pivoted[xKey][sKey].push(val)   // null skipped (pulled avg / min down)
          }
          const pivotedRows = Object.values(pivoted).map((row: any) => {
            const out: any = { [lc]: row[lc] }
            if (row._subLabel) out._subLabel = row._subLabel
            if (row._xKey) out._xKey = row._xKey
            for (const sv of seriesVals) { const st = String(sv).trim(); out[sv] = (row[st] ?? row[sv])?.length ? compute(row[st] ?? row[sv]) : 0 }
            return out
          })
          if (panel.dataOrder?.length) {
            const orderMap = Object.fromEntries(panel.dataOrder.map((v, i) => [v.trim().toUpperCase(), i]))
            pivotedRows.sort((a: any, b: any) => {
              const ai = orderMap[String(a[lc]).trim().toUpperCase()] ?? 999
              const bi = orderMap[String(b[lc]).trim().toUpperCase()] ?? 999
              return ai - bi
            })
          }
          newPanelData[panel.id] = pivotedRows
          // Auto-set panel.series if not already set
          // Build case-insensitive color lookup from labelColors
          const lcMap: Record<string, string> = {}
          for (const [k, v2] of Object.entries(panel.labelColors || {})) {
            lcMap[k.toUpperCase()] = v2 as string
          }
          const existingSeries = panel.series || []
          ;(panel as any).series = seriesVals.map((s: string, i: number) => {
            const existing = existingSeries.find((e: any) => e.key === s)
            const matchedColor = lcMap[s.toUpperCase()]
            return {
              key: s, name: s,
              color: matchedColor || existing?.color || COLORS[i % COLORS.length]
            }
          })
        } else {
          let rows_result = Object.entries(grouped)
            .map(([label, vals]) => ({ [lc]: label, [vc]: compute(vals) }))
          if (panel.dataOrder?.length) {
            const orderMap = Object.fromEntries(panel.dataOrder.map((v, i) => [v.trim().toUpperCase(), i]))
            rows_result = rows_result.sort((a, b) => {
              const ai = orderMap[String(a[lc]).trim().toUpperCase()] ?? 999
              const bi = orderMap[String(b[lc]).trim().toUpperCase()] ?? 999
              return ai !== bi ? ai - bi : Number(b[vc]) - Number(a[vc])
            })
          } else {
            rows_result = rows_result.sort((a, b) => Number(b[vc]) - Number(a[vc]))
          }
          newPanelData[panel.id] = rows_result.slice(0, 50)
        }
      }
    }
    // ── Build global panel scope for cross-panel expr ────────────────────
    const globalScope: Record<string, number> = {}
    for (const p of allPanels) {
      if ((p as any).expr?.trim()) continue
      const vc2 = p.valueCol?.toLowerCase() || 'value'
      let scopeVal: number
      if (p.metrics?.length) {
        scopeVal = p.metrics.length === 1
          ? computeMetric(p.metrics[0], filtered)
          : p.metrics.reduce((sum, m) => sum + computeMetric(m, filtered), 0)
      } else {
        const raw = newPanelData[p.id]?.[0]?.[vc2] ?? 0
        scopeVal = parseFloat(String(raw))
        if (isNaN(scopeVal)) scopeVal = 0
      }
      globalScope[vc2] = (globalScope[vc2] ?? 0) + scopeVal
      const titleKey = (p.title || '').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')
      if (titleKey) globalScope[titleKey] = scopeVal
      const nameKey = ((p as any).name || '').toLowerCase().replace(/[^a-z0-9_]/g, '')
      if (nameKey) globalScope[nameKey] = scopeVal
    }
    // Attach scope to kpi/kpi-multi panels and evaluate panel-level expr
    for (const p of allPanels) {
      ;(p as any)._panelScope = globalScope
      if ((p as any).expr?.trim()) {
        try {
          const _safe = cvSafeScope(globalScope)
          const keys = Object.keys(_safe)
          const vals = keys.map(k => _safe[k])
          // eslint-disable-next-line no-new-func
          const result = new Function(...keys, `"use strict"; try { return (${(p as any).expr}) } catch(e) { return 0 }`)(...vals)
          const num = parseFloat(String(result))
          const vc3 = p.valueCol?.toLowerCase() || 'value'
          newPanelData[p.id] = [{ [vc3]: isNaN(num) ? 0 : Math.round(num * 100) / 100 }]
        } catch { /* skip */ }
      }
    }
    setPanelData(newPanelData)
  }, [])

  const autoLoadData = useCallback(async (v: CView, fvIn?: Record<string, any>) => {
    if (!app || !v?.viewconfig?.script) return
    const seq = ++loadSeqRef.current
    try {
      // the FIRST dataset of the script — the whole multi-dataset script (// A … ; // B …)
      // went out as ONE statement and failed silently, so such views opened blank
      const sql = parseScriptBlocks(String(v.viewconfig.script))[0]?.sql || ''
      if (!sql) return
      const fv: Record<string, any> = fvIn ?? {}
      if (!fvIn) v.viewconfig.filters.forEach(f => { fv[f.paramName] = f.defaultAll ? null : (f.value ?? null) })
      const { data } = await runCViewSQL(app, sql, cvSqlParams(sql, fv), 999999)
      if (seq !== loadSeqRef.current) return   // a newer load (another view) started
      if (data?.status === false) { toast.error('cView script: ' + (data.message || 'query error')); return }
      if (data?.truncated) toast('Row limit reached — totals may be incomplete', { icon: '⚠' })
      const raw: any[] = data?.data?.rows || data?.rows || []
      const rows = raw.map((r: any) => { const o: any = {}; for (const k of Object.keys(r)) o[k.toLowerCase()] = r[k]; return o })
      cachedRowsViewRef.current = v.viewid
      setCachedRows(rows)
      loadFilterOptions(v, rows, fv)
      runPanels(v, fv, {}, rows)
    } catch (e: any) {
      if (seq === loadSeqRef.current) toast.error('cView script: ' + (e?.response?.data?.message || e?.message || 'load failed'))
    }
  }, [app, loadFilterOptions, runPanels])

  useEffect(() => {
    if (!view) return
    const fv: Record<string,any> = {}
    view.viewconfig.filters.forEach(f => { fv[f.paramName] = f.defaultAll ? null : (f.value??null) })
    setFilterValues(fv); setClickFilters({}); setPanelData({}); liveLayoutRef.current = []
    // Init collapse state from defaultCollapsed
    const initCt: Record<string,boolean> = {}
    ;(view?.viewconfig?.sheets||[]).forEach((s:any) => (s.containers||[]).forEach((c:any) => { if (c.defaultCollapsed) initCt[c.id] = true }))
    ;(view?.viewconfig?.containers||[]).forEach((c:any) => { if (c.defaultCollapsed) initCt[c.id] = true })
    setCollapsedCts(initCt); setCollapsedHMap({})
    // the cached rows are reused only when they belong to THIS view — after a switch they were
    // the previous view's rows, so the new view's charts were built from the wrong data
    if (cachedRows.length > 0 && cachedRowsViewRef.current === view.viewid) { void loadFilterOptions(view, cachedRows); runPanels(view, fv, {}, cachedRows) }
    else { setCachedRows([]); cachedRowsViewRef.current = null; autoLoadData(view) }
    savedSnapRef.current = JSON.stringify(stripCViewRuntime(view.viewconfig))
  }, [view?.viewid])

  const applyFilters = useCallback(() => {
    if (view) { runPanels(view, filterValues, clickFilters, cachedRows); void loadFilterOptions(view, cachedRows, filterValues) }
  }, [view, filterValues, clickFilters, cachedRows, runPanels, loadFilterOptions])

  const handleCycleDim = useCallback((panelId: string, idx: number) => {
    setActiveDimMap(prev => {
      const newMap = { ...prev, [panelId]: idx }
      // Re-run panels with new dim map after state update
      setTimeout(() => {
        if (viewRef.current && cachedRowsRef.current.length > 0) {
          runPanelsRef.current(viewRef.current, filterValuesRef.current, clickFiltersRef.current, cachedRowsRef.current, newMap)
        }
      }, 0)
      return newMap
    })
  }, [])

  const handleChartClick = useCallback((panel: CPanel, entry: any) => {
    if (!panel.clickFilter || !entry) return
    const val = entry[panel.labelCol?.toLowerCase()] ?? entry.name ?? entry.value
    setClickFilters(prev => { const next = { ...prev }; if (next[panel.clickFilter!]===val) delete next[panel.clickFilter!]; else next[panel.clickFilter!] = val; return next })
  }, [])

  const handleCardClick = useCallback((panel: CPanel) => {
    if (!panel.clickAction) return
    // Parse setFilter('col','val') calls — supports multiple semicolon-separated
    const actions = panel.clickAction.split(';').map(s => s.trim()).filter(Boolean)
    const newFv = { ...filterValues }
    let changed = false
    for (const action of actions) {
      const m = action.match(/setFilter\s*\(\s*['"](\w+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/)
      if (m) {
        const [, col, val] = m
        // Toggle: click same card again → clear filter
        if (newFv[col] === val) { newFv[col] = null } else { newFv[col] = val }
        changed = true
      }
      // clearFilter('col')
      const mc = action.match(/clearFilter\s*\(\s*['"](\w+)['"]\s*\)/)
      if (mc) { newFv[mc[1]] = null; changed = true }
    }
    if (changed) {
      setFilterValues(newFv)
      if (view && cachedRows.length > 0) {
        loadFilterOptions(view, cachedRows, newFv)
        runPanels(view, newFv, clickFilters, cachedRows)
      }
    }
  }, [filterValues, view, cachedRows, clickFilters, loadFilterOptions, runPanels])

  useEffect(() => { if (view) runPanels(view, filterValues, clickFilters, cachedRows) }, [clickFilters])

  // Re-run panels on any filter change — use ref to avoid stale closure
  const runPanelsRef = useRef(runPanels)
  runPanelsRef.current = runPanels
  const activeDimMapRef = useRef(activeDimMap)
  activeDimMapRef.current = activeDimMap
  const viewRef = useRef(view)
  viewRef.current = view
  const cachedRowsRef = useRef(cachedRows)
  cachedRowsRef.current = cachedRows
  const filterValuesRef = useRef(filterValues)
  filterValuesRef.current = filterValues
  const clickFiltersRef = useRef(clickFilters)
  clickFiltersRef.current = clickFilters

  // whenever the loaded rows change, the panels are rebuilt from them — an earlier run
  // with no rows (a view switch, a filter default arriving first) left them empty
  // although the rows were there
  useEffect(() => {
    if (viewRef.current && cachedRows.length > 0)
      runPanelsRef.current(viewRef.current, filterValuesRef.current, clickFiltersRef.current, cachedRows)
  }, [cachedRows])

  const scriptParamKeyRef = useRef('')
  useEffect(() => {
    const v = viewRef.current
    // a script that uses a filter as :param / {{param}} is re-run with the new value
    const sql = v?.viewconfig?.script ? (parseScriptBlocks(String(v.viewconfig.script))[0]?.sql || '') : ''
    const used = sql ? cvSqlParams(sql, filterValues) : {}
    const key = JSON.stringify(used)
    if (v && sql && Object.keys(used).length && key !== scriptParamKeyRef.current) {
      scriptParamKeyRef.current = key
      void autoLoadData(v, filterValues)
      return
    }
    scriptParamKeyRef.current = key
    if (v && cachedRowsRef.current.length > 0) {
      runPanelsRef.current(v, filterValues, clickFiltersRef.current, cachedRowsRef.current)
    }
  }, [filterValues])

  // Re-run panels when container panel list changes (e.g. after adding a panel to a row)
  const allContainerPanelIds = [
    ...((view?.viewconfig.containers || []).flatMap(c => c.rows.flatMap(r => r.panels.map(p => p.id)))),
    ...((view?.viewconfig.sheets || []).flatMap(s => (s.containers || []).flatMap(c => c.rows.flatMap(r => r.panels.map(p => p.id))))),
  ].join(',')
  const allContainerPanelIdsRef = useRef(allContainerPanelIds)
  useEffect(() => {
    if (allContainerPanelIds === allContainerPanelIdsRef.current) return
    allContainerPanelIdsRef.current = allContainerPanelIds
    if (viewRef.current && cachedRowsRef.current.length > 0) {
      runPanelsRef.current(viewRef.current, filterValues, clickFiltersRef.current, cachedRowsRef.current)
    }
  }, [allContainerPanelIds])

  const patchConfig = useCallback((p: Partial<CView['viewconfig']>) => setView(v => v ? { ...v, viewconfig:{ ...v.viewconfig, ...p } } : v), [])
  const patchView   = useCallback((p: Partial<CView>) => setView(v => v ? { ...v, ...p } : v), [])


  // ── Sheet helpers ─────────────────────────────────────────────────────────────
  const getSheets = (v: CView | null): CSheet[] => {
    if (!v) return []
    if (v.viewconfig.sheets?.length) return v.viewconfig.sheets
    return [{ id: '__default__', caption: v.viewcaption || 'Sheet 1', panels: v.viewconfig.panels || [] }]
  }
  const sheets: CSheet[] = getSheets(view)
  const activeSheet: CSheet = (sheets.find(s => s.id === activeSheetId) ?? sheets[0]) || { id: '__default__', caption: 'Sheet 1', panels: [] }
  // Merge shared filters with per-sheet layout overrides
  const sheetFilters = (view?.viewconfig.filters || []).map(f => {
    const lo = activeSheet?.filterLayouts?.[f.id]
    return lo ? { ...f, ...lo } : f
  })
  // Merge sheet containers + viewconfig.containers (migration: old containers in viewconfig)
  const sheetContainers: CContainer[] = [
    ...(view?.viewconfig.sheets?.length ? (activeSheet.containers || []) : (view?.viewconfig.containers || [])),
    // Include viewconfig.containers that aren't already in any sheet
    ...(view?.viewconfig.sheets?.length && view.viewconfig.containers?.length
      ? view.viewconfig.containers.filter(ct =>
          !(view.viewconfig.sheets||[]).some(s => (s.containers||[]).some(sc => sc.id === ct.id))
        )
      : []),
  ]
  mergedLayout = defaultLayout(activeSheet.panels, sheetFilters, sheetContainers)
  const commitSheets = (newSheets: CSheet[]) => {
    if (!view) return
    setView({ ...view, viewconfig: { ...view.viewconfig, sheets: newSheets, panels: newSheets.flatMap(s => s.panels) } })
  }
  React.useEffect(() => { setActiveSheetId(null); liveLayoutRef.current = [] }, [view?.viewid])
  const addSheet = () => {
    if (!view) return
    const base = view.viewconfig.sheets?.length
      ? view.viewconfig.sheets
      : [{ id: uid(), caption: view.viewcaption || 'Sheet 1', panels: view.viewconfig.panels || [] }]
    const newSheet: CSheet = { id: uid(), caption: 'Sheet ' + (base.length + 1), panels: [] }
    commitSheets([...base, newSheet])
    setActiveSheetId(newSheet.id)
  }
  const copySheet = () => {
    if (!view) return
    const base = view.viewconfig.sheets?.length
      ? view.viewconfig.sheets
      : [{ id: uid(), caption: view.viewcaption || 'Sheet 1', panels: view.viewconfig.panels || [] }]
    // Deep-copy active sheet panels with new ids so they're independent
    const copiedPanels: CPanel[] = activeSheet.panels.map(p => ({ ...p, id: uid() }))
    const newSheet: CSheet = { id: uid(), caption: activeSheet.caption + ' (copy)', panels: copiedPanels }
    const next = [...base, newSheet]
    commitSheets(next)
    setActiveSheetId(newSheet.id)
  }
  const addPanelToActiveSheet = (p: CPanel) => {
    if (!view) return
    if (view.viewconfig.sheets?.length) {
      commitSheets(sheets.map(s => s.id === activeSheet.id ? { ...s, panels: [...s.panels, p] } : s))
    } else { setView(v => v ? { ...v, viewconfig: { ...v.viewconfig, panels: [...(v.viewconfig.panels||[]), p] } } : v) }
  }
  const updatePanelInSheets = (ep: CPanel) => {
    if (!view) return
    if (view.viewconfig.sheets?.length) {
      commitSheets(sheets.map(s => ({ ...s, panels: s.panels.map(p => p.id === ep.id ? ep : p) })))
    } else { setView(v => v ? { ...v, viewconfig: { ...v.viewconfig, panels: (v.viewconfig.panels||[]).map(p => p.id === ep.id ? ep : p) } } : v) }
  }
  const deletePanelFromSheets = (id: string) => {
    if (!view) return
    if (view.viewconfig.sheets?.length) {
      commitSheets(sheets.map(s => ({ ...s, panels: s.panels.filter(p => p.id !== id) })))
    } else { setView(v => v ? { ...v, viewconfig: { ...v.viewconfig, panels: (v.viewconfig.panels||[]).filter(p => p.id !== id) } } : v) }
  }
  const handleAddPanel    = useCallback((type: PanelType) => { const p = defaultPanel(type); addPanelToActiveSheet(p); setEditPanel(p) }, [view, activeSheetId])
  const handleSavePanel   = useCallback((ep: CPanel) => { updatePanelInSheets(ep); setEditPanel(null) }, [view])
  const handleDeletePanel = useCallback((id: string) => { deletePanelFromSheets(id) }, [view])
  const handleAddFilter   = useCallback(() => setEditFilter(defaultFilter()), [])
  const handleDuplicateFilter = useCallback((f: CFilter) => {
    if (!view) return
    const copy: CFilter = { ...f, id: uid(), label: f.label + ' (copy)', paramName: f.paramName + '_copy', x: undefined as any, y: undefined as any }
    patchConfig({ filters: [...view.viewconfig.filters, copy] })
  }, [view, patchConfig])
  const handleDuplicatePanel = useCallback((p: CPanel) => {
    const copy: CPanel = { ...p, id: uid(), title: p.title + ' (copy)', x: undefined as any, y: undefined as any }
    addPanelToActiveSheet(copy)
  }, [view, activeSheetId])
  const handleSaveFilter = useCallback((ef: CFilter) => {
    const sheetLocalKeys = new Set(['x','y','w','h',
      'listboxWidth','listboxHeight','listboxBg','listboxTextColor',
      'listboxHeaderBg','listboxHeaderColor','listboxSelBg','listboxSelColor',
      'listboxColumns','listboxRow','listboxFlex','listboxCol',
      'listboxDirection','listboxOrderBy','listboxOrderValues','listboxDragSelect'])
    if (view?.viewconfig.sheets?.length) {
      const globalProps: any = {}
      const localProps: any = {}
      for (const [k, v] of Object.entries(ef)) {
        if (sheetLocalKeys.has(k)) localProps[k] = v
        else globalProps[k] = v
      }
      // Use functional setView to always work on latest state (avoids stale closure)
      let savedView: CView | null = null
      setView(prev => {
        if (!prev) return prev
        const newFilters = prev.viewconfig.filters.find(f => f.id === ef.id)
          ? prev.viewconfig.filters.map(f => f.id === ef.id ? { ...globalProps, options: f.options } : f)
          : [...prev.viewconfig.filters, { ...globalProps, options: [] }]
        const activeSheetId2 = activeSheetIdRef.current || prev.viewconfig.sheets?.[0]?.id
        const newSheets = (prev.viewconfig.sheets || []).map(s => {
          if (s.id !== activeSheetId2) return s
          const existingLayouts = s.filterLayouts || {}
          const newFilterLayouts = { ...existingLayouts, [ef.id]: { ...(existingLayouts[ef.id] || {}), ...localProps } }
          return { ...s, filterLayouts: newFilterLayouts }
        })
        savedView = { ...prev, viewconfig: { ...prev.viewconfig, filters: newFilters, sheets: newSheets } }
        return savedView
      })
      // Re-run panels after state update so container charts stay visible
      setTimeout(() => {
        if (viewRef.current && cachedRowsRef.current.length > 0) {
          runPanelsRef.current(viewRef.current, filterValues, clickFiltersRef.current, cachedRowsRef.current)
        }
      }, 0)
    } else {
      const exists = view?.viewconfig.filters.find(f => f.id === ef.id)
      if (exists) patchConfig({ filters: view!.viewconfig.filters.map(f => f.id === ef.id ? ef : f) })
      else patchConfig({ filters: [...(view?.viewconfig.filters || []), { ...ef, options: [] }] })
    }
    setEditFilter(null)
  }, [view, patchConfig, activeSheet])
  const handleDeleteFilter= useCallback((id: string) => patchConfig({ filters:view!.viewconfig.filters.filter(f=>f.id!==id) }), [view, patchConfig])
  const handleClearFilters = useCallback(() => patchConfig({ filters:[] }), [patchConfig])
  const handleCopyFiltersFrom = useCallback((src: CView) => {
    patchConfig({ filters: src.viewconfig.filters.map(f => ({ ...f, id:uid(), options:[] })) })
  }, [patchConfig])

  // ── Container handlers ─────────────────────────────────────────────────────
  const [editContainer, setEditContainer] = useState<CContainer|null>(null)
  const patchContainers = useCallback((updater: (cs: CContainer[]) => CContainer[]) => {
    setView(v => {
      if (!v) return v
      if (v.viewconfig.sheets?.length) {
        // Containers live in sheet.containers when sheets are active
        const aid = activeSheetIdRef.current || v.viewconfig.sheets[0].id
        const newSheets = v.viewconfig.sheets.map(s =>
          s.id === aid ? { ...s, containers: updater(s.containers || []) } : s
        )
        return { ...v, viewconfig: { ...v.viewconfig, sheets: newSheets } }
      }
      return { ...v, viewconfig: { ...v.viewconfig, containers: updater(v.viewconfig.containers || []) } }
    })
  }, [])
  const handleAddContainer = useCallback(() => {
    // Capture activeSheetId at call time (not inside functional update)
    const capturedAid = activeSheetIdRef.current
    setView(v => {
      if (!v) return v
      const newCt = defaultContainer()
      if (v.viewconfig.sheets?.length) {
        const aid = capturedAid || v.viewconfig.sheets[0].id
        const newSheets = v.viewconfig.sheets.map(s =>
          s.id === aid ? { ...s, containers: [...(s.containers||[]), newCt] } : s
        )
        return { ...v, viewconfig: { ...v.viewconfig, sheets: newSheets } }
      }
      return { ...v, viewconfig: { ...v.viewconfig, containers: [...(v.viewconfig.containers||[]), newCt] } }
    })
  }, [])
  const handleEditContainer   = useCallback((c: CContainer) => setEditContainer({ ...c }), [])
  const handleSaveContainer = useCallback((ct: CContainer) => {
    if (!view) return
    if (view.viewconfig.sheets?.length) {
      const newSheets = view.viewconfig.sheets.map(s =>
        s.id === activeSheet.id ? { ...s, containers: (s.containers||[]).map(x => x.id===ct.id?ct:x) } : s
      )
      setView({ ...view, viewconfig: { ...view.viewconfig, sheets: newSheets } })
    } else {
      patchContainers(cs => cs.map(x => x.id===ct.id?ct:x))
    }
    setEditContainer(null)
  }, [view, activeSheet, patchContainers])
  const handleDeleteContainer = useCallback((id: string) => {
    setView(v => {
      if (!v) return v
      // Always remove from viewconfig.containers (legacy + fallback)
      const newContainers = (v.viewconfig.containers||[]).filter(ct => ct.id !== id)
      // Also remove from all sheets' containers
      const newSheets = v.viewconfig.sheets?.map(s => ({
        ...s, containers: (s.containers||[]).filter(ct => ct.id !== id)
      }))
      return { ...v, viewconfig: { ...v.viewconfig, containers: newContainers, ...(newSheets ? { sheets: newSheets } : {}) } }
    })
  }, [])
  const handleAddRow          = useCallback((cid: string) => patchContainers(cs => cs.map(c=>c.id===cid?{...c,rows:[...c.rows,defaultRow()]}:c)), [patchContainers])
  const handleDeleteRow       = useCallback((cid: string, rid: string) => patchContainers(cs => cs.map(c=>c.id===cid?{...c,rows:c.rows.filter(r=>r.id!==rid)}:c)), [patchContainers])
  const handleAddPanelToRow   = useCallback((cid: string, rid: string, type: PanelType) => {
    const p = defaultPanel(type)
    patchContainers(cs => cs.map(c => c.id===cid ? { ...c, rows:c.rows.map(r=>r.id===rid?{...r,panels:[...r.panels,p]}:r) } : c))
    setPanelData(prev => ({ ...prev, [p.id]: [] }))
    setEditPanel({ ...p })
  }, [patchContainers])
  const handleDeletePanelFromRow = useCallback((cid: string, rid: string, pid: string) => {
    patchContainers(cs => cs.map(c => c.id===cid ? { ...c, rows:c.rows.map(r=>r.id===rid?{...r,panels:r.panels.filter(p=>p.id!==pid)}:r) } : c))
  }, [patchContainers])
  const handleMovePanelInRow = useCallback((cid: string, rid: string, pid: string, dir: 'left'|'right') => {
    patchContainers(cs => cs.map(c => c.id===cid ? { ...c, rows:c.rows.map(r => {
      if (r.id!==rid) return r
      const idx = r.panels.findIndex(p=>p.id===pid); if(idx<0) return r
      const panels=[...r.panels]; const swap=dir==='left'?idx-1:idx+1
      if(swap<0||swap>=panels.length) return r
      ;[panels[idx],panels[swap]]=[panels[swap],panels[idx]]
      return {...r,panels}
    }) } : c))
  }, [patchContainers])
  const handleSavePanelInLayout = useCallback((ep: CPanel) => {
    const inContainer = view?.viewconfig.containers?.some(c=>c.rows.some(r=>r.panels.some(p=>p.id===ep.id))||c.tabs?.some(t=>t.rows.some(r=>r.panels.some(p=>p.id===ep.id))))
      || (view?.viewconfig.sheets||[]).some(s=>(s.containers||[]).some(c=>c.rows.some(r=>r.panels.some(p=>p.id===ep.id))||c.tabs?.some(t=>t.rows.some(r=>r.panels.some(p=>p.id===ep.id)))))
    if (inContainer) {
      const updateCt = (cts: CContainer[]) => cts.map(c=>({
        ...c,
        rows: c.rows.map(r=>({...r,panels:r.panels.map(p=>p.id===ep.id?ep:p)})),
        tabs: c.tabs?.map(t=>({...t,rows:t.rows.map(r=>({...r,panels:r.panels.map(p=>p.id===ep.id?ep:p)}))})),
      }));
      const updatedContainers = updateCt(view!.viewconfig.containers||[]);
      const updatedSheets = view!.viewconfig.sheets?.map(s=>({...s, containers: updateCt((s as any).containers||[])}));
      const updatedView: CView = { ...view!, viewconfig:{ ...view!.viewconfig, containers:updatedContainers, ...(updatedSheets ? {sheets:updatedSheets} : {}) } }
      setView(updatedView)
      setEditPanel(null)
      // Always refresh data so container panel gets its data
      if (cachedRows.length > 0) { runPanels(updatedView, filterValues, clickFilters, cachedRows) }
      else if (updatedView.viewconfig.script) { autoLoadData(updatedView) }
    } else {
      handleSavePanel(ep)
    }
  }, [view, cachedRows, filterValues, clickFilters, handleSavePanel, runPanels, autoLoadData])

  // Designing a cView locks it (viewing does not): another developer/tab → Save and Delete disabled
  const editLock = useEditLock('cview', mode === 'designer' ? view?.viewid ?? null : null)

  const saveView = async () => {
    if (!view || !app) return
    if (editLock.readOnly) { toast.error(`${editLock.message} — not saved`); return }
    setSaving(true)
    try {
      const configToSave = stripCViewRuntime({
        ...view.viewconfig,
        datasets: (view.viewconfig.datasets||[]).map(d => ({ name:d.name, columns:d.columns.map(c=>({ name:c.name, type:c.type, sample:c.sample, distinct:(c as any).distinct })) })),
      })
      const { data: sr } = await saveCView(app, { viewid:view.viewid, viewname:view.viewname, viewcaption:view.viewcaption, viewconfig:configToSave })
      // the server answers a DB error with 200 + status:false — that showed "saved ✓"
      if (sr?.status === false) throw new Error(sr.message || 'Save failed')
      savedSnapRef.current = JSON.stringify(stripCViewRuntime(view.viewconfig))
      setViews(prev => { const idx=prev.findIndex(v=>v.viewid===view.viewid); return idx>=0 ? prev.map((v,i)=>i===idx?view:v) : [...prev,view] })
      toast.success('cView saved ✓')
    } catch (e:any) { toast.error(e.message) }
    finally { setSaving(false) }
  }

  // ── Export / Import (encoded .cssview — not editable JSON; imports into the logged-in app) ──
  const VIEW_MAGIC = 'CSSVIEW1'
  const cleanConfig = (cfg: any) => stripCViewRuntime({
    ...cfg,
    datasets: (cfg?.datasets||[]).map((d:any) => ({ name:d.name, columns:(d.columns||[]).map((c:any)=>({ name:c.name, type:c.type, sample:c.sample, distinct:c.distinct })) })),
  })
  const exportViews = async (list: CView[], file: string) => {
    if (!list.length) { toast.error('Nothing to export'); return }
    try {
      await downloadPacked(VIEW_MAGIC, { type:'css-cviews', version:1, exportedAt:new Date().toISOString(),
        views: list.map(v => ({ viewname:v.viewname, viewcaption:v.viewcaption, viewconfig:cleanConfig(v.viewconfig) })) }, file)
      toast.success(`${list.length} cView(s) exported`)
    } catch (e:any) { toast.error(e.message) }
  }
  const importViews = async () => {
    if (!app) return
    const text = await pickFileText('.cssview')
    if (text == null) return
    let items: any[]
    try {
      const data = await unpackText(text, VIEW_MAGIC, 'cView export (.cssview)')
      items = Array.isArray(data) ? data : Array.isArray(data?.views) ? data.views : data?.viewname ? [data] : []
    } catch (e:any) { toast.error(e.message); return }
    items = items.filter(v => v && v.viewname && v.viewconfig)
    if (!items.length) { toast.error('No cViews found in file'); return }
    let next = [...views], done = 0, last: CView | null = null
    for (const it of items) {
      const ex = next.find(v => (v.viewname||'').toLowerCase() === String(it.viewname).toLowerCase())
      if (ex && !window.confirm(`cView "${it.viewname}" already exists. Replace it?`)) continue
      const nv: CView = migrateViewContainers({ viewid: ex ? ex.viewid : uid(), viewname:it.viewname, viewcaption:it.viewcaption || it.viewname, viewconfig:it.viewconfig })
      try {
        const { data: ir } = await saveCView(app, { viewid:nv.viewid, viewname:nv.viewname, viewcaption:nv.viewcaption, viewconfig:cleanConfig(nv.viewconfig) })
        if (ir?.status === false) throw new Error(ir.message || 'Save failed')
        next = ex ? next.map(v => v.viewid===ex.viewid ? nv : v) : [...next, nv]
        done++; last = nv
      } catch (e:any) { toast.error(`${it.viewname}: ${e.message}`) }
    }
    setViews(next)
    if (last) { setActiveId(last.viewid); setView(last); setMode('viewer'); setCachedRows([]) }
    if (done) toast.success(`${done} cView(s) imported`)
  }

  /** unsaved designer edits are lost on a switch — ask first */
  const confirmLeave = () => {
    if (!view || mode !== 'designer' || !savedSnapRef.current) return true
    if (JSON.stringify(stripCViewRuntime(view.viewconfig)) === savedSnapRef.current) return true
    return window.confirm(`"${view.viewcaption}" has unsaved changes. Leave without saving?`)
  }

  const deleteView = async () => {
    if (editLock.readOnly) { toast.error(editLock.message); return }
    if (!view || !app || !window.confirm(`Delete "${view.viewcaption}"?`)) return
    try {
      const { data: dr } = await deleteCView(app, view.viewid)
      if (dr?.status === false) throw new Error(dr.message || 'Delete failed')
      const next = views.filter(v=>v.viewid!==view.viewid)
      setViews(next); setView(next[0]||null); setActiveId(next[0]?.viewid||null)
      toast.success('Deleted')
    } catch (e:any) { toast.error(e.message) }
  }

  return (
    <div style={{ display:'flex', height:'100%', flexDirection:'column', background:'#f0f2f8', fontFamily:"'Outfit', sans-serif" }}>
      <div style={{ display:'flex', alignItems:'center', gap:10, padding:'0 16px', height:46, background:'#fff', borderBottom:'1px solid #e5e7eb', flexShrink:0 }}>
        <span style={{ fontSize:14, fontWeight:700, color:'#0747bd', marginRight:4 }}>◈ cView</span>
        {view && <span style={{ fontSize:13, color:'#374151', fontWeight:600 }}>{view.viewcaption}</span>}
        <div style={{ flex:1 }} />
        <button onClick={importViews} title="Import cViews (.cssview)" style={{ ...SS.btn(), color:'#0747bd' }}>⤒ Import</button>
        <button onClick={() => exportViews(views, 'cviews_all.cssview')} title="Export all cViews" style={{ ...SS.btn(), color:'#0747bd' }}>⤓ All</button>
        {view && <button onClick={() => exportViews([view], `cview_${view.viewname}.cssview`)} title="Export this cView" style={{ ...SS.btn(), color:'#0747bd' }}>⤓ Export</button>}
        {view && (
          <>
            <button onClick={() => setScriptOpen(true)} style={{ ...SS.btn(), color:'#6b7280' }}>⌨ Script Editor</button>
            <button onClick={() => { const nm = mode==='viewer' ? 'designer' : 'viewer'; setMode(nm); if(cachedRows.length===0 && view) autoLoadData(view) }} style={SS.btn(mode==='designer')}>
              {mode==='designer' ? '👁 Preview' : '✎ Design'}
            </button>
            {mode==='viewer' && <button onClick={() => cachedRows.length>0 ? runPanels(view,filterValues,clickFilters,cachedRows) : autoLoadData(view)} style={SS.btn()}>↻ Refresh</button>}
            {mode==='designer' && (
              <>
                <button onClick={saveView} disabled={saving || editLock.readOnly} title={editLock.message || undefined}
                  style={{ ...SS.btn(true), ...(editLock.readOnly ? { opacity:.45, cursor:'not-allowed' } : {}) }}>{saving ? 'Saving…' : editLock.readOnly ? '🔒 Save' : '💾 Save'}</button>
                <button onClick={deleteView} disabled={editLock.readOnly} title={editLock.message || undefined}
                  style={{ ...SS.btn(), color:'#dc2626', borderColor:'#fca5a5', ...(editLock.readOnly ? { opacity:.45, cursor:'not-allowed' } : {}) }}>🗑 Delete</button>
              </>
            )}
          </>
        )}
      </div>
      <EditLockBanner lock={editLock} />

      <div style={{ flex:1, display:'flex', overflow:'hidden' }}>
        <Sidebar views={views} activeId={activeId} loading={loading} open={sidebarOpen} onToggle={() => setSidebarOpen(o => !o)}
          onSelect={v => { if (!confirmLeave()) return; const mv = migrateViewContainers(v); setActiveId(mv.viewid); setView(mv); setMode('viewer') }}
          onNew={() => { if (!confirmLeave()) return; const v=defaultView(); setViews(p=>[...p,v]); setView(v); setActiveId(v.viewid); setMode('designer') }} />

        <div style={{ flex:1, overflow:'auto', padding:16 }}>
          {!view ? (
            <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'80%', color:'#9ca3af' }}>
              <div style={{ fontSize:48, marginBottom:12 }}>◈</div>
              <div style={{ fontSize:16, fontWeight:600, marginBottom:6 }}>No cView selected</div>
              <div style={{ fontSize:13 }}>Select from sidebar or create new</div>
            </div>
          ) : (<>
            <div ref={gridWrapRef} style={{ position:'relative' }}>
                {/* Sheet tabs */}
                <div style={{ display:'flex', alignItems:'center', gap:0, borderBottom:'2px solid #e5e7eb', background:'#fff', marginBottom:4, borderRadius:'6px 6px 0 0', overflow:'hidden' }} >
                  {sheets.map(sheet => {
                    const isActive = sheet.id === activeSheet.id
                    return (
                      <div key={sheet.id}
                        onPointerDown={() => { liveLayoutRef.current = []; setActiveSheetId(sheet.id) }}
                        style={{ display:'flex', alignItems:'center', gap:4, padding:'5px 14px', fontSize:12, fontWeight: isActive ? 700 : 500, color: isActive ? '#0747bd' : '#6b7280', cursor:'pointer', borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent', marginBottom:-2, background: isActive ? '#f0f5ff' : 'transparent', userSelect:'none' as const }}>
                        {renamingSheetId === sheet.id ? (
                          <input autoFocus value={sheet.caption}
                            onPointerDown={e => e.stopPropagation()}
                            onChange={e => commitSheets(sheets.map(s => s.id === sheet.id ? { ...s, caption: e.target.value } : s))}
                            onBlur={() => setRenamingSheetId(null)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setRenamingSheetId(null) }}
                            style={{ border:'1px solid #0747bd', borderRadius:3, background:'#fff', fontSize:12, fontWeight:700, color:'#0747bd', outline:'none', padding:'0 4px', width: Math.max(60, sheet.caption.length * 8) }} />
                        ) : (
                          <span onDoubleClick={e => { e.stopPropagation(); if (mode==='designer') setRenamingSheetId(sheet.id) }}
                            style={{ userSelect:'none' as const }}>{sheet.caption}</span>
                        )}
                        {mode === 'designer' && sheets.length > 1 && (
                          <span onPointerDown={e => { e.stopPropagation(); const next = sheets.filter(s => s.id !== sheet.id); commitSheets(next); setActiveSheetId(next[0].id) }}
                            style={{ fontSize:10, color:'#9ca3af', cursor:'pointer', lineHeight:1, userSelect:'none' as const }}>✕</span>
                        )}
                      </div>
                    )
                  })}
                  {mode === 'designer' && (
                    <>
                      <button onClick={() => addSheet()}
                        style={{ padding:'4px 10px', fontSize:11, color:'#0747bd', cursor:'pointer', fontWeight:600, border:'1px solid #c7d7f5', borderRadius:4, background:'#f0f5ff', marginLeft:4 }}>
                        + Blank
                      </button>
                      <button onClick={() => copySheet()}
                        style={{ padding:'4px 10px', fontSize:11, color:'#0747bd', cursor:'pointer', fontWeight:600, border:'1px solid #c7d7f5', borderRadius:4, background:'#f0f5ff', marginLeft:4 }}>
                        + Copy
                      </button>
                    </>
                  )}
                </div>
                {/* Move/Resize toolbar */}
                <div style={{ display:'flex', gap:6, justifyContent:'flex-end', marginBottom:6 }}>
                  <button onClick={() => setLayoutEdit(v => !v)}
                    style={{ fontSize:11, padding:'3px 12px', borderRadius:6, border:'1px solid #d1d5db', background: layoutEdit ? '#0747bd' : '#f9fafb', color: layoutEdit ? '#fff' : '#374151', cursor:'pointer', fontWeight:600 }}>
                    {layoutEdit ? '✔ Done Moving' : '✏️ Move / Resize'}
                  </button>
                  {layoutEdit && (
                    <button onClick={() => {
                      const rp = view.viewconfig.panels.map((p: any) => { const {x:_a,y:_b,w:_c,h:_d,...r} = p; return r })
                      const rf = view.viewconfig.filters.map((f: any) => { const {x:_a,y:_b,w:_c,h:_d,...r} = f; return r })
                      setView({ ...view, viewconfig: { ...view.viewconfig, panels: rp as any, filters: rf as any } })
                      setLayoutEdit(false)
                    }} style={{ fontSize:11, padding:'3px 12px', borderRadius:6, border:'1px solid #fca5a5', background:'#fff', color:'#dc2626', cursor:'pointer', fontWeight:600 }}>
                      ↺ Reset Positions
                    </button>
                  )}
                </div>
                {/* Active filter chips */}
                {(() => {
                  const _chips: { label: string; paramName: string; val: string; display: string }[] = []
                  ;(view?.viewconfig.filters || []).forEach((f: any) => {
                    const val = filterValues[f.paramName]; if (!val) return
                    if (f.type === 'daterange' && Array.isArray(val) && (val[0] || val[1])) {
                      _chips.push({ label: f.label, paramName: f.paramName, val: '__daterange__', display: `${val[0]||'...'} → ${val[1]||'...'}` })
                    } else if (Array.isArray(val) && val.length > 0) {
                      val.forEach((v: string) => {
                        const opt = (f.options || []).find((o: any) => o.value === v)
                        _chips.push({ label: f.label, paramName: f.paramName, val: v, display: opt?.label || v })
                      })
                    } else if (typeof val === 'string' && val) {
                      const opt = (f.options || []).find((o: any) => o.value === val)
                      _chips.push({ label: f.label, paramName: f.paramName, val, display: opt?.label || val })
                    }
                  })
                  if (!_chips.length) return null
                  return (
                    <div style={{ display:'flex', flexWrap:'wrap', gap:4, padding:'4px 12px', background:'#f8fafc', borderBottom:'1px solid #e5e7eb' }}>
                      {_chips.map((chip, ci) => (
                        <span key={ci} style={{ display:'inline-flex', alignItems:'center', gap:4, background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:20, padding:'2px 8px 2px 10px', fontSize:12, fontWeight:600, color:'#1e40af', whiteSpace:'nowrap' }}>
                          <span style={{ color:'#60a5fa', fontWeight:400, marginRight:1 }}>{chip.label}:</span>
                          {chip.display}
                          <span onClick={() => {
                            const cur = filterValues[chip.paramName]
                            let next: any
                            if (chip.val === '__daterange__') next = null
                            else if (Array.isArray(cur)) { const r = cur.filter((v: string) => v !== chip.val); next = r.length ? r : null }
                            else next = null
                            const nf = { ...filterValues, [chip.paramName]: next }
                            setFilterValues(nf)
                            if (view && cachedRows.length > 0) runPanels(view, nf, clickFilters, cachedRows)
                          }} style={{ cursor:'pointer', marginLeft:2, opacity:0.6, fontWeight:400, fontSize:14, lineHeight:1 }}>x</span>
                        </span>
                      ))}
                    </div>
                  )
                })()}
                {layoutEdit && <div style={{ position:'absolute', inset:0, background:'repeating-linear-gradient(90deg,rgba(7,71,189,.03) 0,rgba(7,71,189,.03) calc(8.333% - 6px),transparent calc(8.333% - 6px),transparent 8.333%)', pointerEvents:'none', zIndex:0, borderRadius:8 }} />}
                <GridLayout key={activeSheet.id} className="layout" layout={liveLayoutRef.current.length ? mergedLayout.map(ml => { const ll = liveLayoutRef.current.find(ll => ll.i === ml.i); if (!ll) return ml; const isCapped = ml.h !== undefined && ll.h > ml.h && !ml.i.startsWith('ct_'); return { ...ll, h: isCapped ? ml.h : ll.h } }) : mergedLayout} width={containerWidth > 0 ? containerWidth : 1200}
                  gridConfig={{ cols: view.viewconfig.cols || 12, rowHeight: 50, margin: [view?.viewconfig.gap ?? 4, view?.viewconfig.gap ?? 4] as [number,number], containerPadding: [0,0] as [number,number], maxRows: Infinity }}
                  dragConfig={{ enabled: layoutEdit, bounded: false, handle: '.item-drag-handle' }}
                  resizeConfig={{ enabled: layoutEdit, handles: ['se'] as any }}
                  autoSize
                  onLayoutChange={(newLayout: readonly LayoutItem[]) => {
                    if (!layoutEdit) return
                    liveLayoutRef.current = newLayout.map(ll => { const ml = mergedLayout.find(m => m.i === ll.i); return ml && ll.h > ml.h && !ll.i.startsWith('ct_') ? { ...ll, h: ml.h } : ll })
                    const up = view.viewconfig.panels.map(p => { const l = newLayout.find(ll => ll.i === p.id); return l ? { ...p, x:l.x, y:l.y, w:l.w, h:l.h } : p })
                    // Save container positions to active sheet
                    const uc = sheetContainers.map(ct => { const l = newLayout.find(ll => ll.i === 'ct_'+ct.id); return l ? { ...ct, x:l.x, y:l.y, w:l.w, h:l.h } : ct })
                    const newSheets4 = view.viewconfig.sheets?.map(s =>
                      s.id === activeSheet.id ? { ...s, containers: uc } : s
                    )
                    // Save filter positions per-sheet (layout only, not shared filter config)
                    const newFilterLayouts: Record<string, any> = { ...activeSheet.filterLayouts }
                    view.viewconfig.filters.forEach(f => { const l = newLayout.find(ll => ll.i === f.id); if (l) newFilterLayouts[f.id] = { ...newFilterLayouts[f.id], x:l.x, y:l.y, w:l.w, h:l.h } })
                    const updatedSheets = view.viewconfig.sheets?.map(s => ({
                      ...s,
                      panels: s.panels.map(p => { const l = newLayout.find(ll => ll.i === p.id); return l ? { ...p, x:l.x, y:l.y, w:l.w, h:l.h } : p }),
                      ...(s.id === activeSheet.id ? { filterLayouts: newFilterLayouts } : {})
                    }))
                    // For views without sheets, still update flat filters
                    const uf = !view.viewconfig.sheets?.length
                      ? view.viewconfig.filters.map(f => { const l = newLayout.find(ll => ll.i === f.id); return l ? { ...f, x:l.x, y:l.y, w:l.w, h:l.h } : f })
                      : view.viewconfig.filters
                    const finalSheets = view.viewconfig.sheets?.map(s => ({
                      ...s,
                      // Update panel positions in sheet
                      panels: s.panels.map((p: CPanel) => { const l = newLayout.find(ll => ll.i === p.id); return l ? { ...p, x:l.x, y:l.y, w:l.w, h:l.h } : p }),
                      // Update container positions in sheet
                      containers: (s.containers || []).map((ct: CContainer) => { const l = newLayout.find(ll => ll.i === 'ct_'+ct.id); return l ? { ...ct, x:l.x, y:l.y, w:l.w, h:l.h } : ct }),
                      // Update filter layout overrides in active sheet
                      ...(s.id === activeSheet.id ? { filterLayouts: newFilterLayouts } : {})
                    }))
                    setView({ ...view, viewconfig: { ...view.viewconfig, panels: up, filters: uf as any,
                      ...(finalSheets ? { sheets: finalSheets } : { containers: uc }) } })
                  }}>
                  {sheetFilters.map(f => (
                    <div key={f.id} className={f.type !== 'listbox' ? 'rgl-filter-dd' : ''} style={{ background:'transparent', borderRadius:8, overflow: f.type === 'listbox' ? 'hidden' : 'visible', height:'100%', display:'flex', flexDirection:'column' }}>
                      {layoutEdit ? (
                        <div className="item-drag-handle" style={{ height:20, background:'rgba(7,71,189,.08)', cursor:'grab', display:'flex', alignItems:'center', gap:6, padding:'0 8px', flexShrink:0 }}>
                          <svg width="12" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                          <span style={{ fontSize:10, color:'#64748b', fontWeight:600, flex:1 }}>{f.label}</span>
                          {mode==='designer' && <span onClick={e => { e.stopPropagation(); const lo2 = activeSheet?.filterLayouts?.[f.id] || {}; setEditFilter({ ...f, ...lo2 }) }} style={{ fontSize:10, color:'#0747bd', cursor:'pointer' }}>✏️</span>}
                        </div>
                      ) : null}
                      <div style={{ flex:1, overflow: f.type === 'listbox' ? 'hidden' : 'visible', minHeight:0, position:'relative', display:'flex', alignItems:'stretch' }}>
                        {f.type === 'listbox' ? (
                          <ListboxFilter filter={f} fillContainer value={filterValues[f.paramName] ?? null}
                            onChange={(pn, val) => { const nf = { ...filterValues, [pn]: val }; setFilterValues(nf); if (cachedRows.length > 0) { void loadFilterOptions(view, cachedRows, nf); runPanels(view, nf, clickFilters, cachedRows) } }} />
                        ) : (
                          <FilterDropdown filter={f} value={filterValues[f.paramName] ?? null}
                            onChange={(pn, val) => { const nf = { ...filterValues, [pn]: val }; setFilterValues(nf); if (view && cachedRows.length > 0) { void loadFilterOptions(view, cachedRows, nf); runPanels(view, nf, clickFilters, cachedRows) } }} />
                        )}
                      </div>
                    </div>
                  ))}
                  {(activeSheet?.panels || []).map(panel => {
                    const cardActive = panel.clickAction ? (() => { const m = panel.clickAction!.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/); return m ? filterValues[m[1]] === m[2] : false })() : false
                    return (
                      <div key={panel.id} style={{ overflow:'hidden', height:'100%' }}>
                        {layoutEdit && (
                          <div className="item-drag-handle" style={{ position:'absolute', top:0, left:0, right:0, height:22, background:'rgba(7,71,189,.10)', cursor:'grab', display:'flex', alignItems:'center', gap:6, padding:'0 8px', zIndex:10, borderRadius:'8px 8px 0 0' }}>
                            <svg width="16" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                            <span style={{ fontSize:10, color:'#64748b', fontWeight:600, flex:1 }}>{panel.title}</span>
                            {mode==='designer' && <span onClick={e => { e.stopPropagation(); setEditPanel({ ...panel }) }} style={{ fontSize:10, color:'#0747bd', cursor:'pointer', padding:'0 4px' }}>✏️</span>}
                          </div>
                        )}
                        <div style={{ height:'100%', paddingTop: layoutEdit ? 22 : 0 }}>
                          <PanelCard panel={{ ...panel, _activeDimIdx: (activeDimMap[panel.id]||0), _onCycleDim: (i: number) => handleCycleDim(panel.id, i) } as any}
                          data={panelData[panel.id]||[]} loading={!!panelLoading[panel.id]}
                            mode={mode} clickFilters={{ ...clickFilters, __cardActive: cardActive }}
                            onEdit={p => setEditPanel({ ...p })} onChartClick={handleChartClick} onCardClick={handleCardClick} />
                        </div>
                      </div>
                    )
                  })}
              {/* Container grid items */}
              {sheetContainers.map(ct => {
                const _allKpi = !ct.tabs?.length && ct.rows.every((r: any) => r.panels.every((p: any) => p.type === 'kpi-multi' || p.type === 'kpi' || p.type === 'text' || p.type === 'plain'))
                const _activeRows = ct.tabs && ct.tabs.length > 0
                  ? (ct.tabs.find((t: CContainerTab) => t.id === (activeTabMap[ct.id] || ct.tabs![0].id))?.rows || [])
                  : ct.rows
                return (
                <div key={'ct_' + ct.id} className={((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? 'rgl-ct-kpi' : ''} style={{ overflow:'hidden', height: ((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? 'fit-content' : '100%', display:'flex', flexDirection:'column', background: ct.background || '#fff', borderRadius: ct.borderRadius ?? 8, border: ct.border || '1px solid #e5e7eb', boxShadow: ct.boxShadow || '0 1px 4px rgba(0,0,0,.08)', userSelect:'none' as const }}>
                  {layoutEdit ? (
                    <div className="item-drag-handle" style={{ height:24, background:'rgba(7,71,189,.12)', cursor:'grab', display:'flex', alignItems:'center', gap:6, padding:'0 8px', flexShrink:0 }}>
                      <svg width="14" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                      <span style={{ fontSize:11, fontWeight:700, color:'#0747bd', flex:1 }}>{ct.title||'Container'}</span>
                      {mode==='designer' && <>
                        <span onPointerDown={e=>{e.stopPropagation();setEditContainer({...ct})}} style={{ fontSize:10, color:'#0747bd', cursor:'pointer', marginRight:4 }}>✏️</span>
                        <span onPointerDown={e=>{
                          e.stopPropagation()
                          const copiedCt: CContainer = {
                            ...ct,
                            id: uid(),
                            title: (ct.title||'Container') + ' (copy)',
                            x: (ct.x??0) + 1, y: (ct.y??0) + 1,
                            rows: ct.rows.map(r => ({ ...r, id: uid(), panels: r.panels.map(p => ({ ...p, id: uid() })) }))
                          }
                          const updatedContainers = [...sheetContainers, copiedCt]
                          if (view.viewconfig.sheets?.length) {
                            const ns = view.viewconfig.sheets.map(s => s.id === activeSheet.id ? { ...s, containers: updatedContainers } : s)
                            setView({ ...view, viewconfig: { ...view.viewconfig, sheets: ns } })
                          } else { setView({ ...view, viewconfig: { ...view.viewconfig, containers: updatedContainers } }) }
                        }} style={{ fontSize:10, color:'#6b7280', cursor:'pointer', marginRight:4 }}>📋</span>
                        <span onPointerDown={e=>{e.stopPropagation();handleDeleteContainer(ct.id)}} style={{ fontSize:10, color:'#dc2626', cursor:'pointer', padding:'0 4px' }}>✕</span>
                      </>}
                    </div>
                  ) : (ct.title || mode==='designer') ? (
                    <div style={{ padding:'5px 8px', fontWeight: ct.titleWeight||700, fontSize: ct.titleSize||12, color: ct.titleColor||'#374151', background: ct.titleBg||undefined, flexShrink:0, borderBottom: ct.titleBg ? 'none' : '1px solid #f3f4f6', display:'flex', alignItems:'center', gap:6, minHeight:28, justifyContent: ct.titleAlign === 'center' ? 'center' : ct.titleAlign === 'right' ? 'flex-end' : 'flex-start' }}>
                      <span style={{ flex:1 }}>{ct.title||''}</span>
                      {mode!=='designer' && (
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
                            setCollapsedHMap(prev => { const n={...prev}; delete n[ct.id]; return n })
                            liveLayoutRef.current = liveLayoutRef.current.map(l => l.i === key ? { ...l, h: origH } : l)
                          }
                        }} style={{ background:'none', border:'none', cursor:'pointer', color:'#94a3b8', fontSize:12, padding:'2px 4px', flexShrink:0 }}>
                          {collapsedCts[ct.id] ? '▼' : '▲'}
                        </button>
                      )}
                      {mode==='designer' && <>
                        <span onClick={()=>setEditContainer({...ct})} style={{ fontSize:10, color:'#9ca3af', cursor:'pointer' }}>✏️</span>
                        <span onClick={()=>{
                          const copiedCt: CContainer = {
                            ...ct,
                            id: uid(),
                            title: (ct.title||'Container') + ' (copy)',
                            x: (ct.x??0) + 1, y: (ct.y??0) + 1,
                            rows: ct.rows.map(r => ({ ...r, id: uid(), panels: r.panels.map(p => ({ ...p, id: uid() })) }))
                          }
                          const updatedContainers = [...sheetContainers, copiedCt]
                          if (view.viewconfig.sheets?.length) {
                            const ns = view.viewconfig.sheets.map(s => s.id === activeSheet.id ? { ...s, containers: updatedContainers } : s)
                            setView({ ...view, viewconfig: { ...view.viewconfig, sheets: ns } })
                          } else { setView({ ...view, viewconfig: { ...view.viewconfig, containers: updatedContainers } }) }
                        }} style={{ fontSize:10, color:'#9ca3af', cursor:'pointer' }}>📋</span>
                        <div style={{ position:'relative', display:'inline-block' }}>
                          <button style={{ fontSize:10, padding:'2px 8px', borderRadius:4, border:'1px solid #c7d7f5', background:'#f0f5ff', color:'#0747bd', cursor:'pointer', fontWeight:600 }}>+ Panel ▾</button>
                          <select
                            style={{ position:'absolute', top:0, left:0, width:'100%', height:'100%', opacity:0, cursor:'pointer', fontSize:12 }}
                            onChange={e => {
                              const type = e.target.value as PanelType
                              e.target.value = ''
                              if (!type) return
                              const p = defaultPanel(type)
                              const activeTabId = activeTabMap[ct.id] || ct.tabs?.[0]?.id
                              const updatedContainers = sheetContainers.map((x: CContainer) => {
                                if (x.id !== ct.id) return x
                                if (x.tabs && x.tabs.length > 0 && activeTabId) {
                                  // Add panel to active tab's first row
                                  const newTabs = x.tabs.map(t => t.id === activeTabId
                                    ? { ...t, rows: t.rows.length > 0
                                        ? [{ ...t.rows[0], panels: [...(t.rows[0]?.panels||[]), p] }, ...t.rows.slice(1)]
                                        : [{ id: uid(), cols: 1, gap: 8, panels: [p] }]
                                    }
                                    : t)
                                  return { ...x, tabs: newTabs }
                                }
                                return { ...x, rows:[{ ...x.rows[0], panels:[...(x.rows[0]?.panels||[]), p] }] }
                              })
                              if (view.viewconfig.sheets?.length) {
                                const ns = view.viewconfig.sheets.map(s => s.id === activeSheet.id ? { ...s, containers: updatedContainers } : s)
                                setView({ ...view, viewconfig: { ...view.viewconfig, sheets: ns } })
                              } else { setView({ ...view, viewconfig: { ...view.viewconfig, containers: updatedContainers } }) }
                              setEditPanel({ ...p })
                            }}>
                            <option value="">Select panel type...</option>
                            {PANEL_TYPES.map(pt => <option key={pt.type} value={pt.type}>{pt.icon} {pt.label}</option>)}
                          </select>
                        </div>
                      </>}
                    </div>
                  ) : null}
                  {ct.tabs && ct.tabs.length > 0 && !collapsedCts[ct.id] && (
                    <div style={{ display:'flex', gap:0, borderBottom:'1px solid #e5e7eb', flexShrink:0, background:'#f8fafc' }}>
                      {ct.tabs.map((tab: CContainerTab) => {
                        const isActive = (activeTabMap[ct.id] || ct.tabs![0].id) === tab.id
                        return (
                          <button key={tab.id} onClick={() => setActiveTabMap(prev => ({ ...prev, [ct.id]: tab.id }))}
                            style={{ padding:'5px 12px', border:'none', borderBottom: isActive ? '2px solid #0747bd' : '2px solid transparent', background:'transparent', cursor:'pointer', fontSize:11, fontWeight: isActive ? 700 : 500, color: isActive ? '#0747bd' : '#6b7280', whiteSpace:'nowrap' as const, marginBottom:'-1px' }}>
                            {tab.label}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  <div style={{ flex: ((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? '0 0 auto' : 1, overflow: ct.rows.some((r: any) => r.panels.some((p: any) => p.type==='table-custom'||p.type==='table')) || (ct.tabs||[]).some((t: any) => t.rows.some((r: any) => r.panels.some((p: any) => p.type==='table-custom'||p.type==='table'))) ? 'hidden' : 'auto', padding: ((_allKpi || collapsedCts[ct.id]) && !layoutEdit) ? `${ct.padding??8}px ${ct.padding??8}px 0` : ct.padding??8, display:'flex', flexDirection:'column', gap: ct.gap??8, minHeight: _allKpi ? undefined : 0 }}>
                    {!collapsedCts[ct.id] && _activeRows.map(row => (
                      <div key={row.id} style={{ display:'grid', gridTemplateColumns:`repeat(${row.cols},1fr)`, gap:row.gap, alignItems:'stretch', flex: ct.tabs && ct.tabs.length > 0 ? 1 : undefined, minHeight: ct.tabs && ct.tabs.length > 0 ? 0 : undefined, ...(row.rowHeight ? { height:`${row.rowHeight}px`, gridAutoRows:`${row.rowHeight}px` } : 
                      row.panels.every((p: CPanel) => p.type === 'kpi-multi' || p.type === 'kpi' || p.type === 'text' || p.type === 'plain')
                        ? { gridAutoRows:'auto' }
                        : { flex:1, minHeight:0, gridAutoRows:'1fr' }) }}>
                        {row.panels.map((panel) => {
                      const cardActive = panel.clickAction ? (() => { const m = panel.clickAction!.match(/setFilter\s*\(\s*['"]([\w]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/); return m ? filterValues[m[1]] === m[2] : false })() : false
                      return (
                        <div key={panel.id} style={{ gridColumn:`span ${Math.min(panel.span||1, row.cols)}`, minHeight:0, minWidth:0, position:'relative', display:'flex', flexDirection:'column' }}>
                          {mode==='designer' && (
                            <div style={{ position:'absolute', top:4, right:4, zIndex:20, display:'flex', gap:4 }}>
                              <span onClick={() => setEditPanel({...panel})}
                                style={{ background:'rgba(255,255,255,.85)', border:'1px solid #e5e7eb', borderRadius:4, padding:'2px 6px', fontSize:10, cursor:'pointer', color:'#0747bd', fontWeight:600 }}>✏️</span>
                              <span onClick={() => {
                                const updateCt = (cts: CContainer[]) => cts.map(x =>
                                  x.id === ct.id ? { ...x, rows: x.rows.map(r => ({ ...r, panels: r.panels.filter(p => p.id !== panel.id) })) } : x
                                )
                                if (view.viewconfig.sheets?.length) {
                                  const ns = view.viewconfig.sheets.map(s => s.id === activeSheet.id ? { ...s, containers: updateCt((s as any).containers||[]) } : s)
                                  setView({ ...view, viewconfig: { ...view.viewconfig, sheets: ns } })
                                } else {
                                  setView({ ...view, viewconfig: { ...view.viewconfig, containers: updateCt(view.viewconfig.containers||[]) } })
                                }
                              }} style={{ background:'rgba(255,255,255,.85)', border:'1px solid #fca5a5', borderRadius:4, padding:'2px 6px', fontSize:10, cursor:'pointer', color:'#dc2626', fontWeight:600 }}>✕</span>
                            </div>
                          )}
                          <ContainerPanel panel={panel} panelData={panelData} panelLoading={panelLoading}
                            mode={mode} clickFilters={clickFilters} filterValues={filterValues} cardActive={cardActive}
                            onEditPanel={setEditPanel} onChartClick={handleChartClick} onCardClick={handleCardClick}
                            activeDimIdx={activeDimMap[panel.id] || 0} onCycleDim={handleCycleDim} />
                        </div>
                      )
                        })}
                        {!row.panels.length && mode==='designer' && (
                          <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', justifyContent:'center', color:'#9ca3af', fontSize:12, border:'2px dashed #e5e7eb', borderRadius:6, minHeight:60 }}>
                            Click + Panel to add
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                )
              })
              }
                </GridLayout>
            </div>
          </>)}
        </div>

        <DesignerSidebar view={view} mode={mode} designTab={designTab} onTabChange={setDesignTab}
          onAddPanel={handleAddPanel} onEditPanel={p => setEditPanel({ ...p })} onDeletePanel={handleDeletePanel}
          activeSheetPanels={activeSheet?.panels || []}
          onDeletePanelFromRow={handleDeletePanelFromRow}
          onClearFilters={handleClearFilters} onCopyFiltersFrom={handleCopyFiltersFrom} allViews={views}
          onAddFilter={handleAddFilter} onEditFilter={f => { const lo = activeSheet?.filterLayouts?.[f.id] || {}; setEditFilter({ ...f, ...lo }) }} onDeleteFilter={handleDeleteFilter}
          onDuplicateFilter={handleDuplicateFilter} onDuplicatePanel={handleDuplicatePanel} onAddContainer={handleAddContainer}
          activeSheetContainers={sheetContainers}
          onEditContainer={handleEditContainer} onDeleteContainer={handleDeleteContainer}
          onPatchConfig={patchConfig} onPatchView={patchView} />
      </div>

      <EditContainerModal container={editContainer} onClose={() => setEditContainer(null)} onSave={handleSaveContainer} />
      <EditPanelModal key={editPanel?.id} panel={editPanel} onClose={() => setEditPanel(null)} onSave={handleSavePanelInLayout}
        availableFields={(view?.viewconfig.datasets?.[0]?.columns || []) as any} />
      <EditFilterModal filter={editFilter} onClose={() => setEditFilter(null)} onSave={handleSaveFilter}
        availableFields={view?.viewconfig.datasets?.[0]?.columns || []} />

      {scriptOpen && (
        <ScriptEditor onClose={() => setScriptOpen(false)} initialScript={view?.viewconfig.script as string || ''}
          onApply={datasets => {
            // a failed first dataset is not applied (it saved the script and showed 0 rows)
            if (datasets[0]?.error && !datasets[0]?.rows?.length) { toast.error(`${datasets[0].name}: ${datasets[0].error}`); return }
            if (datasets[0]?.error) toast(datasets[0].error, { icon: '⚠' })
            const rows = datasets[0]?.rows || []
            cachedRowsViewRef.current = view?.viewid ?? null
            setCachedRows(rows)
            if (view) {
              const newView: CView = {
                ...view,
                viewconfig: {
                  ...view.viewconfig,
                  script: datasets.map(d => `// ${d.name}\n${d.sql}`).join('\n\n;\n\n'),
                  // distinct kept — the "add from distinct values" picker read it and was always empty
                  datasets: datasets.map(d => ({ name:d.name, columns:d.columns.map(c=>({ name:c.name, type:c.type, sample:c.sample, distinct:(c.distinct || []).slice(0, 500) } as any)) })),
                },
              }
              setView(newView)
              loadFilterOptions(newView, rows)
              runPanels(newView, filterValues, {}, rows)
            }
            setScriptOpen(false)
            toast.success(`${rows.length.toLocaleString()} rows cached — ${datasets[0]?.columns.length||0} fields available`)
          }} />
      )}
    </div>
  )
}