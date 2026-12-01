import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { KpiCardsBody } from './kpiCards'
import { Pane } from './CompositePage'
import toast from 'react-hot-toast'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../store/auth'
import { useAppService } from '../services/AppServiceContext'
import TraceViewer from './TraceViewer'
import { getDashboards, runDashboardQuery, getDashCache, setDashCache, setDashCacheBulk, clearDashCache } from '../api'

const _safeName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)
import GridLayout from 'react-grid-layout'
/** Lets a KPI card's click script place a report / screen INTO a dashboard container: openIn('Container title', 'bslib', {…}, 'report') */
const DashOpenInCtx = React.createContext<((target: any, name: any, params?: any, kind?: string) => void) | null>(null)

/** KPI Cards "Card click action": a small script run when a card is clicked (same idea as Pages buttons).
 *  card.title / card.value / card.<column> = the clicked card's record; application variables
 *  (login_company …) are usable by name. openReport(name, params, popup) · openScreen(name, params, popup) ·
 *  getVar(name) · toast(...) */
function runKpiAction(script: string, row: any, ctx: { openIn?: ((target: any, name: any, params?: any, kind?: string) => void) | null; onNavigate: (t: string, n: string, p?: Record<string,string>, popup?: boolean) => void; vars: Record<string, any>; dashVars: Record<string, any> }) {
  const card = { ...row, title: row?.label ?? row?.item, value: row?.value }
  const strParams = (p?: Record<string, any>) => Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, String(v ?? '')]))
  const api: Record<string, any> = {
    card,
    openReport: (name: string, params?: Record<string, any>, popup?: boolean) => ctx.onNavigate('Report', name, strParams(params), popup),
    openScreen: (name: string, params?: Record<string, any>, popup?: boolean) => ctx.onNavigate('Screen', name, strParams(params), popup),
    // place into a named container (its title): openIn('Container', 'bslib', {…}, 'report'); target 'popup' opens a popup
    openIn: (target: any, name: any, params?: any, kind?: string) => {
      if (String(target).toLowerCase() === 'popup') { ctx.onNavigate(kind === 'report' ? 'Report' : 'Screen', name, strParams(params), true); return }
      if (ctx.openIn) ctx.openIn(target, name, params, kind); else ctx.onNavigate(kind === 'report' ? 'Report' : 'Screen', name, strParams(params))
    },
    openInReport: (target: any, name: any, params?: any) => api.openIn(target, name, params, 'report'),
    openInScreen: (target: any, name: any, params?: any) => api.openIn(target, name, params, 'screen'),
    getVar: (k: string) => ctx.dashVars[k] ?? ctx.vars[k] ?? '',
    toast: Object.assign((m: any) => toast(String(m)), {
      success: (m: any) => toast.success(String(m)), error: (m: any) => toast.error(String(m)), info: (m: any) => toast(String(m)),
    }),
  }
  const RESERVED = new Set(['arguments', 'eval', 'class', 'const', 'function', 'var', 'let', 'new', 'return', 'this', 'null', 'true', 'false', 'default', 'delete', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'typeof', 'void', 'with', 'yield', 'await', 'enum', 'export', 'import', 'super', 'in', 'instanceof', 'do', 'debugger', 'static', 'public', 'private', 'protected', 'package', 'interface', 'implements'])
  const all: Record<string, any> = { ...api }
  Object.entries({ ...ctx.vars, ...ctx.dashVars }).forEach(([k, v]) => {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !RESERVED.has(k) && !(k in all)) all[k] = v ?? ''
  })
  try {
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(all), script)(...Object.values(all))
  } catch (e: any) { toast.error('Card action: ' + (e?.message ?? e)) }
}

/** :login_company / :login_branch / :login_finyear … — any :name in the SQL that is not a dashboard parameter
 *  is filled from the application variables, so dashboard SQL can use them just like screens and reports do. */
function withAppVars(sql: string, params: Record<string, any> | undefined, vars: any): Record<string, any> {
  const out: Record<string, any> = { ...(params ?? {}) }
  if (!vars) return out
  for (const m of String(sql || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    const k = m[1]
    if ((out[k] === undefined || out[k] === null || out[k] === '') && vars[k] !== undefined && vars[k] !== null) out[k] = vars[k]
  }
  return out
}


// @ts-ignore
import 'react-grid-layout/css/styles.css'
import {
  Chart,
  CategoryScale, LinearScale, BarElement, LineElement, PointElement,
  ArcElement, Title, Tooltip, Legend, Filler,
  BarController, LineController, PieController, DoughnutController,
  RadarController, RadialLinearScale, PolarAreaController,
  ScatterController
} from 'chart.js'

// Register all Chart.js components needed across dashboard widget types
Chart.register(
  CategoryScale, LinearScale, BarElement, LineElement, PointElement,
  ArcElement, Title, Tooltip, Legend, Filler,
  BarController, LineController, PieController, DoughnutController,
  RadarController, RadialLinearScale, PolarAreaController,
  ScatterController
)

// Expose on window so legacy win.Chart references in ChartCanvas still work
;(window as any).Chart = Chart

// ── Types (mirrors css-dev) ───────────────────────────────────────────────────
interface DashParam  { key: string; label: string; type: string; value: string; options?: string; sql?: string; expression?: string }
interface CompConfig {
  // KPI Cards (type 'kpis') — one SQL, many cards
  kpisMode?: 'auto'|'row'|'column'; kpisPerRow?: number; kpisMinWidth?: number; kpisGap?: number
  kpisLabelCol?: string; kpisValueCol?: string; kpisSubCol?: string; kpisDeltaCol?: string
  kpisColorCol?: string; kpisSkipCols?: string; kpisMultiColor?: boolean; kpisRules?: any[]
  kpisAction?: string; kpisLayout?: 'card'|'panel'; kpisLines?: any[]; kpisHeaderArrow?: boolean; kpisBadgeBg?: string
  kpisTitlePos?: string; kpisTitleAlign?: string; kpisTitleCase?: string; kpisTitleSpacing?: number; kpisTitleItalic?: boolean; kpisTitleBg?: string
  kpisBorderPos?: string; kpisBorderColor?: string; kpisBorderWidth?: number; kpisSubFormat?: boolean; kpisDeltaInvert?: boolean
  prefix?: string; suffix?: string; format?: string; deltaLabel?: string
  color?: string; valuePrefix?: string; columns?: string[]
  showLabels?: boolean; multiColor?: boolean; stacked?: boolean
  showLegend?: boolean; showGrid?: boolean; showTooltip?: boolean; dualAxis?: boolean
  legendPosition?: string
  cardBg?: string; valueColor?: string; prefixColor?: string; suffixColor?: string
  titleColor?: string; titleBold?: boolean; subLabelColor?: string; hideDelta?: boolean; hideSubLabel?: boolean; hidden?: boolean
  autoRefresh?: boolean; refreshInterval?: number
  linkType?: string; linkName?: string; linkParam?: string; linkPopup?: boolean
  actions?: ActionItem[]; relations?: CompRelation[]
  drilldown?: boolean   // row click re-runs THIS component with clicked row params
  staticHtml?: string   // static HTML content for text type (skips SQL)
  commaSeparate?: boolean; decimals?: number
  titleAlign?: string; subLabelAlign?: string; subLabelBold?: boolean
  iconUrl?: string; iconBg?: string; iconPosition?: string; iconSize?: number
  titleFontSize?: number; valueFontSize?: number; subLabelFontSize?: number
  sparkline?: boolean; sparklineColor?: string
  accentBorder?: boolean; accentColor?: string
  labelBold?: boolean; labelColor?: string; labelSize?: number
  valueBold?: boolean; valueColor2?: string; valueSize?: number
  labelPosition?: string
}
interface ActionItem  { id: string; caption: string; linkType: string; linkName: string; linkParam: string; popup?: boolean }
interface CompRelation { id: string; targetId: string; paramMap: string; drilldown?: boolean }
interface Component  { id: string; type: string; title: string; span: number; sql: string; config: CompConfig; data?: any; loading?: boolean; error?: string; drillLabel?: string; truncated?: boolean; x?: number; y?: number; w?: number; h?: number }
interface DashRow    { id: string; components: Component[]; minHeight?: number }
interface DashContainer { id: string; title?: string; titleColor?: string; titleBg?: string; titleSize?: number; titleBold?: boolean; background?: string; padding?: number; gap?: number; borderRadius?: number; border?: string; boxShadow?: string; components: Component[]; x?: number; y?: number; w?: number; h?: number }
interface Dashboard  { id: string; name: string; color: string; params: DashParam[]; rows?: DashRow[]; containers?: DashContainer[]; components: Component[]; gridCols?: number; gridRowHeight?: number; gridGap?: number; fitScreen?: boolean }

interface Props {
  /** If provided, shows only this dashboard by id. If absent, shows the first dashboard. */
  dashboardId?: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const fmtNum = (v: any, cfg: CompConfig): string => {
  const n = parseFloat(String(v ?? 0)) || 0
  const dec = cfg.decimals ?? (cfg.format === 'decimal' ? 1 : 0)
  const comma = cfg.commaSeparate !== false
  const fmt = (x: number, d: number) => comma ? x.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }) : x.toFixed(d)
  if (cfg.format === 'lakh' || cfg.format === 'lakhs') { const l = n / 100000; return l >= 1 ? fmt(l, Math.max(dec, 2)) + 'L' : fmt(n, dec) }
  if (cfg.format === 'crores') { const cr = n / 10000000; return cr >= 1 ? fmt(cr, Math.max(dec, 2)) + 'Cr' : fmt(n, dec) }
  if (cfg.format === 'thousands') { const k = n / 1000; return k >= 1 ? fmt(k, Math.max(dec, 1)) + 'K' : fmt(n, dec) }
  if (cfg.format === 'auto') {
    if (Math.abs(n) >= 10000000) return fmt(n / 10000000, 2) + 'Cr'
    if (Math.abs(n) >= 100000)   return fmt(n / 100000, 2) + 'L'
    if (Math.abs(n) >= 1000)     return fmt(n / 1000, 1) + 'K'
    return fmt(n, dec)
  }
  if (cfg.format === 'accounting') { const d = cfg.decimals ?? 2; const t = fmt(Math.abs(n), d); return n < 0 ? '(' + t + ')' : t }
  if (cfg.format === 'full') return fmt(n, dec)
  if (cfg.format === 'decimal') return fmt(n, Math.max(dec, 1))
  return fmt(Math.round(n), 0)
}

function badgeColor(s: string) {
  const l = s.toLowerCase()
  if (['active','ok','shipped','success','yes'].includes(l)) return 'green'
  if (['hold','pending','review','warning'].includes(l))     return 'amber'
  if (['inactive','failed','cancelled','no'].includes(l))    return 'red'
  return 'blue'
}

/** Data Table widget → Excel: its original SQL rows (numbers stay numbers), one sheet. */
async function exportTableToExcel(rows: any[] | undefined, title: string) {
  if (!Array.isArray(rows) || !rows.length) { toast('No rows to export.'); return }
  try {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const sheet = (String(title || 'Data').replace(/[\\/?*[\]:]/g, ' ').trim() || 'Data').slice(0, 31)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), sheet)
    const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0')
    const name = `${String(title || 'table').replace(/[^\w\-]+/g, '_')}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.xlsx`
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
    const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  } catch (e: any) { toast.error('Excel export failed: ' + (e?.message ?? e)) }
}
function ExcelIcon({ color }: { color: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>
    </svg>
  )
}

function parseCompData(type: string, rows: any[]): any {
  if (!rows.length) {
    if (['list','trend','progress','scatter','heatmap'].includes(type)) return []
    if (type === 'table')    return { rows: [], headers: [], rawRows: [] }
    if (type === 'gauge')    return { value: 0, max: 100, label: '' }
    if (type === 'number')   return { value: 0, label: '' }
    if (type === 'text')     return { content: '' }
    if (type === 'mixed')    return { labels: [], bars: [], lines: [] }
    if (type === 'kpis')     return { rows: [], keys: [] }
    return { labels: [], values: [] }  // bar, line, area, donut, pie
  }

  // KPI Cards: rows kept as they are — the config decides at render time which
  // column is the title and which the value (see buildKpiCards).
  if (type === 'kpis') return { rows, keys: Object.keys(rows[0] ?? {}) }

  if (type === 'kpi') {
    const r = rows.length > 1 ? rows[rows.length - 1] : rows[0]
    const keys = Object.keys(r)
    const valKey = keys.find((k: string) => ['value','val','total_value','amount','qty'].includes(k.toLowerCase())) ?? keys[1] ?? keys[0]
    const sparkValues = rows.length > 1 ? rows.map((row: any) => parseFloat(row[valKey] ?? 0) || 0) : null
    // Case-insensitive column lookup — SQL aliases like "Value", "Desc", "Delta" all work
    const ci = (aliases: string[]) => {
      for (const a of aliases) {
        const found = keys.find(k => k.toLowerCase() === a.toLowerCase())
        if (found !== undefined && r[found] !== undefined && r[found] !== null) return r[found]
      }
      return undefined
    }
    const _rawVal = (() => {
      const vk = keys.find((k: string) => ['value','val','total_value','amount','qty'].includes(k.toLowerCase())) ?? keys[1] ?? keys[0]
      if (rows.length > 1) {
        // rows that form a time series (a spark / period column) — the KPI is the latest value;
        // adding up 12 monthly closing balances gave a meaningless total
        const series = keys.some((k: string) => ['spark','period','month','date','dt','week','year'].includes(k.toLowerCase()))
        if (series) return rows[rows.length - 1]?.[vk] ?? null
        return rows.reduce((acc: number, row: any) => acc + (parseFloat(row[vk] ?? 0) || 0), 0)
      }
      // Check raw null explicitly — ci() skips null values
      const rawDirect = r[vk]
      if (rawDirect === null || rawDirect === undefined) return null
      return rawDirect
    })()
    const _rawDesc = ci(['desc','label','description']) ?? (keys[2] ? r[keys[2]] : null) ?? null
    // If value is NULL but desc has text — promote desc to value (string KPI like "Pending 0/ Approved 0")
    const _finalVal  = (_rawVal === null || _rawVal === undefined) && _rawDesc ? _rawDesc : (_rawVal ?? 0)
    const _finalDesc = (_rawVal === null || _rawVal === undefined) && _rawDesc ? null : _rawDesc
    return {
      ...r,
      value:  _finalVal,
      delta:  ci(['delta','change']) ?? null,
      desc:   _finalDesc,
      prefix: ci(['prefix'])         ?? (keys[3] ? r[keys[3]] : null) ?? null,
      suffix: ci(['suffix'])         ?? (keys[4] ? r[keys[4]] : null) ?? null,
      sparkValues,
    }
  }

  // Pivot helper: month,buyer,value → series per buyer
  const pivotRows = (rows: any[], lk: string, col1: string, col2: string) => {
    const labelSet: string[] = []; const seriesMap: Record<string, Record<string,number>> = {}
    rows.forEach((r: any) => {
      const lbl = String(r[lk] ?? ''); const sname = String(r[col1] ?? ''); const val = parseFloat(r[col2]) || 0
      if (!labelSet.includes(lbl)) labelSet.push(lbl)
      if (!seriesMap[sname]) seriesMap[sname] = {}
      seriesMap[sname][lbl] = (seriesMap[sname][lbl] || 0) + val
    })
    const series = Object.keys(seriesMap).map(sname => ({ name: sname, values: labelSet.map(lbl => seriesMap[sname][lbl] || 0) }))
    return { labels: labelSet, series, values: series[0]?.values || [] }
  }
  if (type === 'bar' || type === 'donut') {
    const keys = Object.keys(rows[0]); const lk = keys[0]
    if (keys.length === 3) {
      const col1 = keys[1]; const col2 = keys[2]
      const firstVal1 = rows[0][col1]; const firstVal2 = rows[0][col2]
      if (typeof firstVal1 === 'string' && isNaN(Number(firstVal1)) && !isNaN(parseFloat(String(firstVal2)))) {
        return pivotRows(rows, lk, col1, col2)
      }
    }
    if (keys.length > 2) {
      const seriesKeys = keys.slice(1)
      return { labels: rows.map(r => String(r[lk] ?? '')), series: seriesKeys.map(sk => ({ name: sk, values: rows.map(r => parseFloat(r[sk]) || 0) })), values: rows.map(r => parseFloat(r[seriesKeys[0]]) || 0) }
    }
    const vk = keys[1] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  if (type === 'list') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r,
      name:  String(r['name']   ?? r[keys[0]] ?? ''),
      value: String(r['value']  ?? r['val']   ?? r['amount'] ?? r[keys[1]] ?? ''),
      badge: String(r['status'] ?? r['badge'] ?? r['state']  ?? ''),
      btype: badgeColor(String(r['status'] ?? r['badge'] ?? '')),
    }))
  }
  if (type === 'table') {
    const hdr = rows.length ? Object.keys(rows[0]) : []
    return { headers: hdr, rows: rows.map(r => Object.values(r).map(v => String(v ?? ''))), rawRows: rows }
  }
  if (type === 'trend') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r, label: String(r[keys[0]] ?? ''), val: parseFloat(r[keys[1]] || '0') || 0, spark: [parseFloat(r[keys[1]] || '0')] }))
  }
  if (type === 'progress') {
    const keys = Object.keys(rows[0]); const vals = rows.map(r => parseFloat(r[keys[1]]) || 0); const max = Math.max(...vals, 1)
    return rows.map((r, i) => ({ ...r, label: String(r[keys[0]] ?? ''), val: String(vals[i]), pct: Math.round((vals[i] / max) * 100) }))
  }
  // line chart / area chart — multi-series support
  if (type === 'line' || type === 'area') {
    const keys = Object.keys(rows[0]); const lk = keys[0]; const seriesKeys = keys.slice(1)
    if (keys.length === 3) {
      const col1 = keys[1]; const col2 = keys[2]
      if (typeof rows[0][col1] === 'string' && isNaN(Number(rows[0][col1])) && !isNaN(parseFloat(String(rows[0][col2])))) {
        return pivotRows(rows, lk, col1, col2)
      }
    }
    if (seriesKeys.length > 1) {
      return { labels: rows.map(r => String(r[lk] ?? '')), series: seriesKeys.map(sk => ({ name: sk, values: rows.map(r => parseFloat(r[sk]) || 0) })), values: rows.map(r => parseFloat(r[seriesKeys[0]]) || 0) }
    }
    const vk = seriesKeys[0] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  // pie — same as donut
  if (type === 'pie') {
    const keys = Object.keys(rows[0]); const lk = keys[0]; const vk = keys[1] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  // scatter — col0=x, col1=y, col2=label
  if (type === 'scatter') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r, x: parseFloat(r[keys[0]]) || 0, y: parseFloat(r[keys[1]] ?? keys[0]) || 0, label: String(r[keys[2]] ?? r[keys[0]] ?? '') }))
  }
  // gauge — single value 0-100
  if (type === 'gauge') {
    const r = rows[0]; const keys = Object.keys(r)
    return { value: parseFloat(r[keys[0]]) || 0, max: parseFloat(r[keys[1]] ?? '100') || 100, label: String(r[keys[2]] ?? '') }
  }
  // number — alias of kpi simplified
  if (type === 'number') {
    const r = rows[0]; const keys = Object.keys(r)
    return { value: r['value'] ?? r['val'] ?? r[keys[0]] ?? 0, label: r['label'] ?? r[keys[1]] ?? '' }
  }
  // heatmap — col0=row, col1=col, col2=value
  if (type === 'heatmap') {
    return rows.map(r => { const keys = Object.keys(r); return { ...r, row: String(r[keys[0]]??''), col: String(r[keys[1]]??''), val: parseFloat(r[keys[2]])||0 }})
  }
  // text/html — col0=content
  if (type === 'text') {
    return rows[0] ? { content: String(Object.values(rows[0])[0] ?? '') } : { content: '' }
  }
  // mixed bar+line — col0=label, col1=bar, col2=line
  if (type === 'mixed') {
    const keys = Object.keys(rows[0])
    return { labels: rows.map(r => String(r[keys[0]]??'')), bars: rows.map(r => parseFloat(r[keys[1]])||0), lines: rows.map(r => parseFloat(r[keys[2]]??keys[1])||0) }
  }
  return rows
}

// ── DashboardViewer ───────────────────────────────────────────────────────────
// ── DashboardViewer ───────────────────────────────────────────────────────────
export default function DashboardViewer({ dashboardId }: Props) {
  const { app, user } = useAuthStore()
  console.debug('[DashboardViewer:mount]', { app, dashboardId })
  const currentUser = user?.username ?? ''
  const svc = useAppService()
  // report / screen a KPI card click script placed into a container (hook kept above any early return)
  const [slots, setSlots] = useState<Record<string, { kind: 'report' | 'screen'; name: string; params: Record<string, any>; key: number }>>({})
  const navigate = (type: string, name: string, params?: Record<string,string>, popup?: boolean) => {
    if (!type || !name) return
    svc.onOpenPage?.(type.toLowerCase() as 'screen'|'report', name, params ?? {}, !!popup)
  }
  const [dashboards, setDashboards] = useState<Dashboard[]>([])
  const [exprApplied, setExprApplied] = useState(false)
  const [selectOpts, setSelectOpts] = useState<Record<string, {val:string;label:string}[]>>({})
  const [appVars, setAppVars] = useState<Record<string,any>>(() => svc.variables ?? {})
  const [overlayStack, setOverlayStack] = useState<{ comp: Component; label: string; srcId: string }[]>([])
  const overlay = overlayStack.length > 0 ? overlayStack[overlayStack.length - 1] : null
  // Drill into a widget itself: re-run its SQL with the clicked row's values as parameters
  // (the old code opened an overlay of the same widget with the same data — only a Back button)
  const runSelfDrill = (srcComp: Component, paramValues: Record<string, any>, extra: Record<string, any>) => {
    if (!app || !srcComp.sql?.trim()) return
    const label = Object.entries(extra).filter(([, v]) => v !== '' && v != null).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(', ')
    pushOverlay({ comp: { ...srcComp, loading: true, error: undefined }, label: `${srcComp.title ?? ''}${label ? ' · ' + label : ''}`, srcId: srcComp.id })
    runDashboardQuery(app, srcComp.sql, withAppVars(srcComp.sql, { ...paramValues, ...extra }, (svc as any)?.variables)).then(r => {
      const err = r.data?.status === false ? (r.data.message || 'Query error') : undefined
      const done: Component = { ...srcComp, loading: false, error: err, drillLabel: label || undefined,
        truncated: !!r.data?.truncated, data: err ? undefined : parseCompData(srcComp.type, r.data?.rows ?? []) }
      setOverlayStack((prev: any[]) => prev.map((o: any, i: number) => i === prev.length - 1 && o.srcId === srcComp.id ? { ...o, comp: done } : o))
    }).catch((e: any) => setOverlayStack((prev: any[]) => prev.map((o: any, i: number) => i === prev.length - 1 && o.srcId === srcComp.id ? { ...o, comp: { ...srcComp, loading: false, error: e?.message || 'Drill failed' } } : o)))
  }
  const pushOverlay = (item: { comp: Component; label: string; srcId: string }) =>
    setOverlayStack(prev => [...prev, item])
  const popOverlay = () => setOverlayStack(prev => prev.slice(0, -1))
  const clearOverlay = () => setOverlayStack([])
  useEffect(() => {
    setAppVars({ ...svc.variables })
    const unsub = svc.isLoginSubject.subscribe(() => setAppVars({ ...svc.variables }))
    return () => unsub()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const cleanId = dashboardId
    ? (dashboardId.match(/\(([^)]+)\)$/) ? dashboardId.match(/\(([^)]+)\)$/)![1] : dashboardId)
    : null
  const [activeId,   setActiveId]   = useState<string | null>(cleanId)
  const [expandComp, setExpandComp] = useState<Component | null>(null)
  const [loading,    setLoading]    = useState(true)
  const [error,      setError]      = useState<string | null>(null)
  const chartRefs = useRef<Record<string, any>>({})
  const activeDash = dashboards.find(d => d.id === activeId) ?? dashboards[0] ?? null
  const [activeDashCache, setActiveDashCache] = useState<Record<string, { rows: any[] }> | null>(null)
  const [lastRefreshTime, setLastRefreshTime] = useState<Date | null>(null)
  // Export (PDF / HTML / Image) — hooks must stay above the early returns below
  const canvasRef = useRef<HTMLDivElement>(null)
  // the canvas' real size: the grid used window.innerWidth, which ignores the menu sidebar —
  // the right-hand widgets spilled out and the page scrolled sideways
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  useEffect(() => {
    const el = canvasRef.current; if (!el) return
    const measure = () => setCanvasSize(s => (s.w === el.clientWidth && s.h === el.clientHeight) ? s : { w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure); ro.observe(el)
    return () => ro.disconnect()
  })
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting]   = useState<string | null>(null)
  const activeDashCacheRef = useRef<Record<string, { rows: any[] }> | null>(null)
  const runAllInProgress = useRef(false)
  const runGenRef = useRef(0)                 // latest runAll — an older (slower) one must not overwrite it
  const dashboardsRef = useRef<Dashboard[]>([])   // latest state for timers (auto-refresh)
  dashboardsRef.current = dashboards
  const paramChangedRef = useRef(false)       // filters changed since load → results are not the default cache
  const paramTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    console.debug('[DashboardViewer:useEffect:app]', { app })
    if (!app) return
    setLoading(true); setError(null)
    getDashboards(app)
      .then(r => {
        const data: Dashboard[] = r.data?.data ?? []
        const normalised = data.map((d: any) => {
          if (d.rows?.length) return d
          return { ...d, rows: [{ id: d.id+'_r0', components: d.components ?? [] }] }
        })
        const filtered = cleanId ? normalised.filter((d: any) => d.id === cleanId) : normalised
        setDashboards(filtered.length ? filtered : data)
        setActiveId(cleanId ?? data[0]?.id ?? null)
        setLoading(false)
      })
      .catch(e => { setError(e?.message ?? 'Failed to load dashboards'); setLoading(false) })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app])

  const runAll = useCallback(async (dash: Dashboard, forceRefresh = false, paramChanged = false) => {
    if (!app) return
    const gen = ++runGenRef.current
    runAllInProgress.current = true
    const paramValues: Record<string, any> = {}
    dash.params.forEach(p => { paramValues[p.key] = p.value })
    console.debug('[runAll:start]', { dashName: dash.name, forceRefresh, hasCacheRef: !!activeDashCacheRef.current, cacheKeys: Object.keys(activeDashCacheRef.current ?? {}) })
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      const markLoad = (c: Component) => ({ ...c, loading: true, error: undefined })
      return {
        ...d,
        components: d.components.map(markLoad),
        rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(markLoad) })),
        containers: (d.containers ?? []).map(ct => ({ ...ct, components: ct.components.map(markLoad) }))
      }
    }))
    const dashKey = _safeName(dash.name || dash.id)
    // 1 GET — load full dashboard cache file
    // useCache flag: if false, skip cache entirely — always re-query from DB
    const cacheEnabled = (dash as any).useCache !== false
    // Use ref (sync) to avoid duplicate GET on second runAll call
    let dashCache: { ts?: number; components?: Record<string, { rows: any[] }> } | null = null
    if (!forceRefresh && cacheEnabled) {
      if (activeDashCacheRef.current) {
        dashCache = { components: activeDashCacheRef.current }
      } else {
        dashCache = await getDashCache(app, dashKey)
        if (dashCache?.components) {
          activeDashCacheRef.current = dashCache.components
          setActiveDashCache(dashCache.components)
          // Restore last refresh time from cache timestamp
          if (dashCache.ts) setLastRefreshTime(new Date(dashCache.ts))
          // Restore param values that were active when cache was saved
          const savedParams = (dashCache.components as any)['__params__']
          if (savedParams && typeof savedParams === 'object') {
            setDashboards(prev => prev.map(d => {
              if (d.id !== dash.id) return d
              return {
                ...d,
                params: d.params.map(p =>
                  savedParams[p.key] !== undefined
                    ? { ...p, value: String(savedParams[p.key]) }
                    : p
                )
              }
            }))
          }
        }
      }
    } else {
      activeDashCacheRef.current = null
      setActiveDashCache(null)
    activeDashCacheRef.current = null
    runAllInProgress.current = false
    prevExprApplied.current = false
    }
    const freshComponents: Record<string, { rows: any[] }> = {}
    // widgets inside containers live only in containers[].components — they were marked loading
    // but never queried, so they spun forever
    const containerComps = (dash.containers ?? []).flatMap((ct: DashContainer) => ct.components)
      .filter((c: Component) => !dash.components.some((x: Component) => x.id === c.id))
    const results = await Promise.all([...dash.components, ...containerComps].map(async comp => {
      try {
        if ((comp.config as any)?.staticHtml || !comp.sql?.trim())
          return { ...comp, loading: false, data: comp.data ?? null }
        const compKey = _safeName(comp.title || comp.id)
        // Cache hit — no SQL
        const cacheHit = !forceRefresh && !!dashCache?.components?.[compKey]?.rows
        console.debug(cacheHit ? '[cache:hit]' : '[cache:miss]', { compKey, type: comp.type, dashCacheLoaded: !!dashCache, keys: Object.keys(dashCache?.components ?? {}) })
        if (cacheHit) {
          return { ...comp, loading: false, data: parseCompData(comp.type, dashCache!.components![compKey].rows) }
        }
        // Cache miss — fetch from DB
        const r = await runDashboardQuery(app, comp.sql, withAppVars(comp.sql, paramValues, (svc as any)?.variables))
        if (r.data?.status === false)
          return { ...comp, loading: false, error: r.data.message || 'Query error', data: undefined }
        const rows = r.data?.rows ?? []
        freshComponents[_safeName(compKey)] = { rows }   // collect for bulk save
        return { ...comp, loading: false, truncated: !!r.data?.truncated, data: parseCompData(comp.type, rows) }
      } catch (e: any) {
        return { ...comp, loading: false, error: e.message }
      }
    }))
    // a newer run (filter typed again, refresh) started meanwhile — its results win
    if (gen !== runGenRef.current) return
    // 1 POST — save all fresh components at once
    // Skip cache save when parameter changed — param-filtered data must not be cached
    // (cache is for default/initial load only; param changes always re-query)
    if (Object.keys(freshComponents).length > 0) setLastRefreshTime(new Date())
    if (Object.keys(freshComponents).length > 0 && !paramChanged && cacheEnabled) {
      // Merge with existing cache so partial refreshes don't wipe other components
      const existing = dashCache?.components ?? activeDashCacheRef.current ?? {}
      const merged = { ...existing, ...freshComponents }
      // Also save current param values so reopen restores the same param state
      const _cacheParamKey = '__params__'
      ;(merged as any)[_cacheParamKey] = paramValues
      activeDashCacheRef.current = merged
      setActiveDashCache(merged)
      setDashCacheBulk(app, dashKey, merged).catch(() => {})
    }
    // Tabs widgets wait for the cache before loading a tab. If none was set (cache disabled,
    // parameter changed, nothing fetched fresh) mark it as resolved-but-empty so they query.
    if (!activeDashCacheRef.current) { activeDashCacheRef.current = {}; setActiveDashCache({}) }
    runAllInProgress.current = false
    runAllInProgress.current = false
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      const compMap = new Map(results.map((c: Component) => [c.id, c]))
      const newRows = (d.rows ?? []).map(r => ({ ...r, components: r.components.map((c: Component) => compMap.get(c.id) ?? c) }))
      const newContainers = (d.containers ?? []).map((ct: DashContainer) => ({ ...ct, components: ct.components.map((c: Component) => compMap.get(c.id) ?? c) }))
      return { ...d, components: d.components.map((c: Component) => compMap.get(c.id) ?? c), rows: newRows, containers: newContainers }
    }))
  }, [app])

  useEffect(() => {
    console.debug('[DashboardViewer:useEffect:activeId]', { activeId, activeDash: activeDash?.name })
    if (activeDash && activeId && (activeDash as any).kind !== 'trace') runAll(activeDash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, dashboards.length])

  // ── Component Relations handler ──────────────────────────────────────────────
  const handleRelationClick = (sourceComp: Component, rowData: any, overrideSrcId?: string) => {
    const relations: CompRelation[] = sourceComp.config?.relations ?? []
    if (!relations.length || !app) return
    const dash = dashboards.find(d => d.id === activeId)
    if (!dash) return
    relations.forEach(rel => {
      if (!rel.targetId) return
      const overrides: Record<string,string> = {}
      const paramValues: Record<string,string> = {}
      dash.params.forEach(p => { paramValues[p.key] = p.value })
      rel.paramMap.split(',').forEach((entry: string) => {
        const e = entry.trim(); if (!e) return
        const arrowIdx = e.includes('→') ? e.indexOf('→') : e.includes('->') ? e.indexOf('->') : -1
        const colonIdx = e.indexOf(':')
        if (arrowIdx !== -1) {
          const sep = e.includes('→') ? '→' : '->'
          const [srcCol, targetParam] = e.split(sep).map((s: string) => s.trim())
          const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === srcCol.toLowerCase())
          const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
          overrides[targetParam] = dk ? String(rowData[dk] ?? '') : (srcCol === 'item' && rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : (paramValues[srcCol] ?? ''))
        } else if (colonIdx === -1) {
          const key = e
          const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === key.toLowerCase())
          if (dk) overrides[key] = String(rowData[dk] ?? '')
        } else {
          const key = e.slice(0, colonIdx).trim()
          const val = e.slice(colonIdx + 1).trim()
          if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
            overrides[key] = val.slice(1, -1)
          } else if (val.startsWith('item.')) {
            const col = val.slice(5)
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === col.toLowerCase())
            overrides[key] = dk ? String(rowData[dk] ?? '') : ''
          } else if (val === 'item') {
            const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === key.toLowerCase())
            overrides[key] = dk ? String(rowData[dk] ?? '') : (rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : '')
          } else if (val in appVars) {
            overrides[key] = String(appVars[val] ?? '')
          } else {
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === val.toLowerCase())
            const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
            overrides[key] = dk ? String(rowData[dk] ?? '') : (rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : (paramValues[val] ?? ''))
          }
        }
      })
      const merged: Record<string,string> = { ...paramValues, ...overrides }
      const drillLabel = Object.entries(overrides).filter(([,v]) => v !== '').map(([k,v]) => `${k}: ${v}`).join(', ') || undefined
      const targetCompDef = [...(dash.components ?? []), ...(dash.containers ?? []).flatMap((ct: DashContainer) => ct.components)]
        .find((c: Component) => c.id === rel.targetId)
      const wasHidden = targetCompDef?.config?.hidden ?? false
      if (!targetCompDef) return
      runDashboardQuery(app, targetCompDef.sql, withAppVars(targetCompDef.sql, merged, (svc as any)?.variables)).then(r => {
        const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
        const rows2: any[] = r.data?.rows ?? []
        if (wasHidden && targetCompDef) {
          // Show as inline overlay at source component position
          const overlayComp: Component = {
            ...targetCompDef, loading: false, error: errMsg||undefined,
            data: errMsg ? undefined : parseCompData(targetCompDef.type, rows2),
            drillLabel
          }
          pushOverlay({ comp: overlayComp, label: drillLabel ?? '', srcId: overrideSrcId ?? sourceComp.id })
          return
        }
        setDashboards(prev => prev.map(d => {
          if (d.id !== activeId) return d
          const upd = (cc: Component) => cc.id === rel.targetId
            ? { ...cc, loading: false, error: errMsg||undefined, data: errMsg ? undefined : parseCompData(cc.type, rows2), drillLabel }
            : cc
          return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
        }))
      }).catch(() => {})
    })
  }

  // ── Load select options + apply expressions ───────────────────────────────────
  const loadSelectOpts = async (params: DashParam[], resolvedValues: Record<string,string>) => {
    if (!app) return
    const newOpts: Record<string, {val:string;label:string}[]> = {}
    await Promise.all(params.map(async p => {
      if (p.type !== 'select' || !p.sql?.trim()) return
      try {
        const r = await runDashboardQuery(app, p.sql, withAppVars(p.sql, {}, (svc as any)?.variables))
        const rows: any[] = r.data?.rows ?? []
        if (!rows.length) return
        const keys = Object.keys(rows[0])
        newOpts[p.key] = rows.map(row => ({ val: String(row[keys[0]] ?? ''), label: String(row[keys[1]] ?? row[keys[0]] ?? '') }))
      } catch {}
    }))
    setSelectOpts(prev => ({ ...prev, ...newOpts }))
    setDashboards(prev => prev.map(d => ({
      ...d,
      params: d.params.map(p => {
        const resolved = resolvedValues[p.key]
        if (!resolved) return p
        const opts = newOpts[p.key]
        if (opts) return opts.find(o => o.val === resolved) ? { ...p, value: resolved } : p
        return { ...p, value: resolved }
      })
    })))
    setExprApplied(true)
  }

  const prevExprApplied = useRef(false)
  useEffect(() => {
    if (!exprApplied || prevExprApplied.current) return
    prevExprApplied.current = true
    const dash = dashboards.find(d => d.id === activeId) ?? dashboards[0]
    // Only re-run if dashboard has expression params (avoid duplicate with [activeId])
    const hasExpr = dash?.params?.some((p: DashParam) => p.expression?.trim())
    if (dash && hasExpr) runAll(dash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exprApplied])

  const appliedRef = useRef(false)
  useEffect(() => {
    appliedRef.current = false
    prevExprApplied.current = false
    setExprApplied(false)
    clearOverlay()
    setActiveDashCache(null)
  }, [activeId])

  useEffect(() => {
    if (!dashboards.length || appliedRef.current) return
    const vars = appVars
    const resolvedValues: Record<string,string> = {}
    dashboards.forEach(d => {
      d.params.forEach(p => {
        if (!p.expression?.trim()) return
        const expr = p.expression.trim()
        if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(expr)) {
          const val = expr.split('.').reduce((o: any, k) => (o && typeof o === 'object' ? o[k] : undefined), vars)
          if (val !== undefined && val !== null && val !== '') { resolvedValues[p.key] = String(val); return }
        }
        try {
          const keys = Object.keys(vars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
          const vals = keys.map(k => vars[k])
          // eslint-disable-next-line no-new-func
          const result = new Function(...keys, `"use strict"; try { return (${expr}) } catch(e) { return undefined }`)(...vals)
          if (result !== undefined && result !== null && result !== '') resolvedValues[p.key] = String(result)
        } catch {}
      })
    })
    appliedRef.current = true
    const allParams = dashboards.flatMap(d => d.params)
    void loadSelectOpts(allParams, resolvedValues)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboards.length, Object.keys(appVars).length])

  // ── Auto-refresh ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!activeDash) return
    const timers: ReturnType<typeof setInterval>[] = []
    activeDash.components.forEach(comp => {
      if (!comp.config.autoRefresh) return
      if ((comp.config as any)?.staticHtml || !comp.sql?.trim()) return
      const mins = Math.max(0.5, comp.config.refreshInterval ?? 5)
      const id = setInterval(async () => {
        if (!app) return
        // the filters as they are NOW (the timer was set up with the values of an older render)
        const cur = dashboardsRef.current.find(d => d.id === activeDash.id) ?? activeDash
        const paramValues: Record<string, any> = {}
        cur.params.forEach((p: DashParam) => { paramValues[p.key] = p.value })
        let next: Partial<Component>
        try {
          const r = await runDashboardQuery(app, comp.sql, withAppVars(comp.sql, paramValues, (svc as any)?.variables))
          next = r.data?.status === false
            ? { error: r.data.message || 'Query error', data: undefined }
            : { error: undefined, truncated: !!r.data?.truncated, data: parseCompData(comp.type, r.data?.rows ?? []) }
        } catch (e: any) { next = { error: e?.message || 'Refresh failed' } }
        setDashboards(prev => prev.map(d => {
          if (d.id !== activeDash.id) return d
          const upd = (c: Component) => c.id === comp.id ? { ...c, ...next } : c
          return { ...d, components: d.components.map(upd), rows: (d.rows ?? []).map(r2 => ({ ...r2, components: r2.components.map(upd) })),
            containers: (d.containers ?? []).map((ct: DashContainer) => ({ ...ct, components: ct.components.map(upd) })) }
        }))
      }, mins * 60 * 1000)
      timers.push(id)
    })
    return () => timers.forEach(clearInterval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, activeDash?.components.map((c: Component) => `${c.id}:${c.config.autoRefresh}:${c.config.refreshInterval}`).join(',')])

  const updateParam = (key: string, val: string) => {
    setDashboards(prev => {
      const next = prev.map(d => d.id === activeId
        ? { ...d, params: d.params.map(p => p.key === key ? { ...p, value: val } : p) }
        : d)
      paramChangedRef.current = true
      // forceRefresh=true, paramChanged=true — bypass cache + don't save param-filtered results.
      // Debounced: typing in a text filter used to start a full run per keystroke.
      if (paramTimerRef.current) clearTimeout(paramTimerRef.current)
      paramTimerRef.current = setTimeout(() => {
        const dash = dashboardsRef.current.find(d => d.id === activeId)
        if (dash) runAll(dash, true, true)
      }, 300)
      return next
    })
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  if (loading) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
      <div style={{ width: 28, height: 28, border: '3px solid #e5e7eb', borderTopColor: '#0747bd', borderRadius: '50%', animation: 'csspin .7s linear infinite' }} />
      <span style={{ fontSize: 13, color: '#9ca3af' }}>Loading dashboard…</span>
    </div>
  )
  if (error) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ca0c45', fontSize: 13 }}>{error}</div>
  )
  if (!dashboards.length || !activeDash) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#9ca3af' }}>
      <span style={{ fontSize: 32 }}>📊</span>
      <p style={{ fontSize: 13 }}>No dashboards configured for this app.</p>
    </div>
  )

  if ((activeDash as any).kind === 'trace') return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}><TraceViewer key={activeDash.id} def={(activeDash as any).trace ?? { stages: [] }} name={activeDash.name} /></div>
  )

  // ── Export: PDF / HTML / Image ─────────────────────────────────────────────
  const exportBase = () => {
    const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0')
    return `${String(activeDash?.name || 'dashboard').replace(/[^\w\-]+/g, '_')}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`
  }
  const download = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob); const a = document.createElement('a')
    a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  const layoutEl = () => (canvasRef.current?.querySelector('.layout') as HTMLElement | null) ?? canvasRef.current
  const paramText = () => (activeDash?.params ?? []).map((p: any) => `${p.label || p.key}: ${p.value ?? ''}`).filter((t: string) => !/: $/.test(t)).join('   ·   ')
  const capture = async () => {
    const el = layoutEl(); if (!el) throw new Error('Nothing to export')
    const { default: html2canvas } = await import('html2canvas')
    // full content size: the grid container can be a little shorter than its lowest widget
    let W = el.scrollWidth, H = el.scrollHeight
    const box = el.getBoundingClientRect()
    el.querySelectorAll<HTMLElement>('.react-grid-item').forEach(it => {
      const r = it.getBoundingClientRect()
      W = Math.max(W, Math.ceil(r.right - box.left)); H = Math.max(H, Math.ceil(r.bottom - box.top))
    })
    W += 8; H += 12
    return html2canvas(el, { backgroundColor: '#f0f2f7', scale: 2, useCORS: true, logging: false,
      width: W, height: H, windowWidth: W, windowHeight: H,
      // grid widgets are placed with transform: translate(x, y), which html2canvas mis-positions —
      // in the copy it renders (not on screen), place them with left / top instead
      onclone: (doc: Document) => {
        doc.querySelectorAll<HTMLElement>('.react-grid-item').forEach(it => {
          const m = (it.style.transform || '').match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/)
          if (m) { it.style.transform = 'none'; it.style.left = m[1] + 'px'; it.style.top = m[2] + 'px' }
        })
      } })
  }
  const runExport = async (kind: 'pdf' | 'html' | 'image') => {
    setExportOpen(false); setExporting(kind)
    try {
      if (kind === 'image') {
        const c = await capture()
        await new Promise<void>(res => c.toBlob(b => { if (b) download(b, exportBase() + '.png'); res() }, 'image/png'))
      } else if (kind === 'pdf') {
        const c = await capture()
        const { jsPDF } = await import('jspdf')
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
        const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight(), m = 8, head = 14
        pdf.setFontSize(13); pdf.text(String(activeDash?.name || 'Dashboard'), m, m + 4)
        pdf.setFontSize(8); pdf.setTextColor(110); pdf.text(`${paramText()}${paramText() ? '   ·   ' : ''}Exported ${new Date().toLocaleString()}`, m, m + 9); pdf.setTextColor(0)
        const imgW = pw - 2 * m, pxPerMm = c.width / imgW
        let y = 0, first = true
        while (y < c.height) {                       // slice the capture into A4 pages
          const avail = (first ? ph - m - head : ph - 2 * m) * pxPerMm
          const sliceH = Math.min(avail, c.height - y)
          const part = document.createElement('canvas'); part.width = c.width; part.height = Math.ceil(sliceH)
          part.getContext('2d')!.drawImage(c, 0, y, c.width, sliceH, 0, 0, c.width, sliceH)
          if (!first) pdf.addPage()
          pdf.addImage(part.toDataURL('image/jpeg', 0.92), 'JPEG', m, first ? m + head : m, imgW, sliceH / pxPerMm)
          y += sliceH; first = false
        }
        download(pdf.output('blob'), exportBase() + '.pdf')
      } else if (kind === 'html') {
        const el = layoutEl(); if (!el) throw new Error('Nothing to export')
        const clone = el.cloneNode(true) as HTMLElement
        // charts are <canvas> — replace each with an image of it
        const src = Array.from(el.querySelectorAll('canvas')), dst = Array.from(clone.querySelectorAll('canvas'))
        dst.forEach((cv, k) => { try { const img = document.createElement('img'); img.src = (src[k] as HTMLCanvasElement).toDataURL('image/png'); img.style.cssText = cv.getAttribute('style') || ''; img.style.width = (src[k] as HTMLElement).clientWidth + 'px'; img.style.height = (src[k] as HTMLElement).clientHeight + 'px'; cv.replaceWith(img) } catch { /* tainted canvas — leave as is */ } })
        clone.querySelectorAll('button, [data-export-hide]').forEach(b => b.remove())
        let css = ''
        for (const sh of Array.from(document.styleSheets)) { try { css += Array.from(sh.cssRules).map(r => r.cssText).join('\n') + '\n' } catch { /* cross-origin sheet */ } }
        const title = String(activeDash?.name || 'Dashboard').replace(/</g, '&lt;')
        const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}
body{margin:0;background:#f0f2f7;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}.css-exp-head{padding:14px 18px;background:#fff;border-bottom:1px solid #e5e7eb}
.css-exp-head h1{margin:0;font-size:18px;color:#0d1a3a}.css-exp-head div{font-size:12px;color:#6b7280;margin-top:4px}.css-exp-body{padding:16px;overflow:auto}</style></head>
<body><div class="css-exp-head"><h1>${title}</h1><div>${paramText().replace(/</g, '&lt;')}${paramText() ? ' · ' : ''}Exported ${new Date().toLocaleString()}</div></div>
<div class="css-exp-body"><div style="position:relative;width:${el.scrollWidth}px;height:${el.scrollHeight}px">${clone.outerHTML}</div></div></body></html>`
        download(new Blob([html], { type: 'text/html' }), exportBase() + '.html')
      }
    } catch (e: any) {
      toast.error('Export failed: ' + (e?.message ?? e))
    } finally { setExporting(null) }
  }

  // ── report / screen placed into a container by a KPI card click script ──
  const openInFn = (target: any, name: any, params?: any, kind?: string) => {
    const want = String(target ?? '').trim().toLowerCase()
    const ct = (activeDash?.containers ?? []).find((c: DashContainer) => String(c.title ?? '').trim().toLowerCase() === want || String(c.id).toLowerCase() === want)
    const k: 'report' | 'screen' = kind === 'report' ? 'report' : 'screen'
    if (!ct) { navigate(k, String(name ?? ''), Object.fromEntries(Object.entries(params ?? {}).map(([a, v]) => [a, String(v ?? '')]))); return }
    setSlots(prev => ({ ...prev, [ct.id]: { kind: k, name: String(name ?? '').trim(), params: params ?? {}, key: Date.now() } }))
  }
  return (
    <DashOpenInCtx.Provider value={openInFn}>
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', background: '#f3f4f6' }}>
      <style>{`@keyframes csspin{to{transform:rotate(360deg)}} @keyframes overlayPop{from{transform:scale(.95);opacity:0}to{transform:scale(1);opacity:1}}`}</style>

      {/* ── Expand Component Popup ── */}
      {expandComp && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
          onClick={() => setExpandComp(null)}>
          <div style={{ background: '#fff', borderRadius: 16, width: '90vw', height: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 32px 80px rgba(0,0,0,.35)' }}
            onClick={e => e.stopPropagation()}>
            {/* Popup header */}
            <div style={{ padding: '14px 20px', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
              <span style={{ fontWeight: 700, fontSize: 16, color: '#0d1a3a' }}>{expandComp.title}</span>
              <button onClick={() => setExpandComp(null)}
                style={{ border: 'none', background: 'none', fontSize: 22, cursor: 'pointer', color: '#6b7280', lineHeight: 1, padding: '0 4px' }}>✕</button>
            </div>
            {/* Popup content */}
            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '16px 20px', display: 'flex', flexDirection: 'column' }}>
              <CompCard comp={expandComp} onRefresh={() => {
                  const dash = dashboards.find(d => d.id === activeId)
                  if (dash && app) {
                    const pv: Record<string,any> = {}; dash.params.forEach(p => { pv[p.key] = p.value })
                    runDashboardQuery(app, expandComp.sql, withAppVars(expandComp.sql, pv, (svc as any)?.variables)).then(r => {
                      const updated = { ...expandComp, loading: false, data: parseCompData(expandComp.type, r.data?.rows ?? []) }
                      setExpandComp(updated)
                    }).catch(() => {})
                  }
                }}
                onNavigate={navigate} chartRefs={chartRefs}
                dashParams={activeDash?.params} currentUser={currentUser} appVars={appVars}
                // same cache props as the dashboard's own cards — a Tabs widget waits for the cache
                // before loading a tab, so without them the expanded view showed "No data"
                dashName={activeDash ? _safeName(activeDash.name || activeDash.id) : undefined}
                preloadedCache={activeDashCache ?? {}}
                onCacheUpdate={(data) => { activeDashCacheRef.current = { ...(activeDashCacheRef.current ?? {}), ...data }; setActiveDashCache(prev => ({ ...(prev ?? {}), ...data })) }}
                fullHeight
              />
            </div>
          </div>
        </div>
      )}

      {/* ── Top bar ── */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        {!cleanId && dashboards.length > 1 && dashboards.map(d => (
          <button key={d.id} onClick={() => setActiveId(d.id)} style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 500,
            background: d.id === activeId ? d.color : '#f3f4f6', color: d.id === activeId ? '#fff' : '#6b7280', transition: 'background .15s',
          }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: d.id === activeId ? 'rgba(255,255,255,.7)' : d.color, flexShrink: 0 }} />
            {d.name}
          </button>
        ))}
        {(cleanId || dashboards.length === 1) && (
          <span style={{ fontWeight: 600, fontSize: 14, color: '#0d1a3a', marginRight: 8 }}>{activeDash.name}</span>
        )}
        {activeDash.params.map(p => (
          <ParamPill key={`${p.key}-${exprApplied}`} param={p} loadedOpts={selectOpts[p.key]} onChange={(val: string) => updateParam(p.key, val)} />
        ))}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {lastRefreshTime && (
            <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap' }}>
              {(() => {
                const d = lastRefreshTime
                const dd = String(d.getDate()).padStart(2,'0')
                const mm = String(d.getMonth()+1).padStart(2,'0')
                const yy = String(d.getFullYear()).slice(-2)
                const hh = String(d.getHours()).padStart(2,'0')
                const min = String(d.getMinutes()).padStart(2,'0')
                const ss = String(d.getSeconds()).padStart(2,'0')
                return `Last: ${dd}-${mm}-${yy} ${hh}:${min}:${ss}`
              })()}
            </span>
          )}
          <button onClick={() => { if (app) clearDashCache(app, _safeName(activeDash.name||activeDash.id)).catch(()=>{}); runAll(activeDash, true) }} title="Refresh all (clear cache)" style={{
            display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', border: '1px solid #e5e7eb', borderRadius: 7,
            background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit',
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4"/>
            </svg>
            Refresh
          </button>
          {/* Export: PDF / HTML / Image */}
          <div style={{ position: 'relative' }}>
            <button onClick={() => setExportOpen(o => !o)} disabled={!!exporting} title="Export this dashboard" style={{
              display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', border: '1px solid #e5e7eb', borderRadius: 7,
              background: '#fff', color: '#374151', fontSize: 12, cursor: exporting ? 'wait' : 'pointer', fontFamily: 'inherit',
            }}>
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
                  {([['pdf', 'PDF', 'A4 landscape, all widgets'], ['html', 'HTML', 'Opens in any browser, offline'], ['image', 'Image (PNG)', 'Whole dashboard']] as const).map(([k, label, hint]) => (
                    <button key={k} role="menuitem" onClick={() => runExport(k)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none',
                      background: 'transparent', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}
                      onMouseEnter={e => (e.currentTarget.style.background = '#f3f4f6')} onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: '#111827' }}>{label}</div>
                      <div style={{ fontSize: 11, color: '#6b7280' }}>{hint}</div>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Canvas ── */}
      <div ref={canvasRef} style={{ flex: 1, overflow: 'auto', padding: 16, background: '#f0f2f7', position: 'relative' }}>
        <style>{`.react-grid-layout{background:transparent!important}.react-grid-item.react-grid-placeholder{background:#0747bd!important;opacity:.1;border-radius:8px}`}</style>
        {activeDash.components.length === 0 && (activeDash.containers ?? []).length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 200, color: '#9ca3af', fontSize: 13 }}>
            No components in this dashboard
          </div>
        ) : (
          (() => {
          const _cols = activeDash.gridCols ?? 12
          const _gap = activeDash.gridGap ?? 8
          const _layout = (() => {
              const cols = _cols
              const allItems = [
                ...(activeDash.components ?? []).map((c: Component, i: number) => ({
                  i: c.id,
                  x: c.x ?? (i * 8) % cols,
                  y: c.y ?? Math.floor(i * 8 / cols) * 4,
                  // same minimum as the designer — a KPI card saved 1-2 rows high stays that high
                  w: c.w ?? 8, h: c.h ?? 4, static: true, minW: 1, minH: ['kpi', 'kpis', 'number', 'text'].includes(c.type) ? 1 : 2,
                })),
                ...(activeDash.containers ?? []).map((ct: DashContainer) => ({
                  i: ct.id, x: ct.x ?? 0, y: ct.y ?? 0, w: ct.w ?? 4, h: ct.h ?? 6, static: true,
                })),
              ]
              // Compact vertically: sort by y,x and repack to remove gaps
              const sorted = [...allItems].sort((a, b) => a.y !== b.y ? a.y - b.y : a.x - b.x)
              const heights: number[] = new Array(cols).fill(0)
              return sorted.map(item => {
                const top = Math.max(...Array.from({ length: item.w }, (_, j) => heights[Math.min(item.x + j, cols - 1)] ?? 0))
                const packed = { ...item, y: top }
                for (let j = 0; j < item.w; j++) {
                  const col = Math.min(item.x + j, cols - 1)
                  heights[col] = top + item.h
                }
                return packed
              })
            })()
          // Fit to screen: rows share the canvas height, so the whole dashboard shows without a
          // vertical scroll (never below 30px a row — then it scrolls as before)
          const _rows = _layout.reduce((m, it) => Math.max(m, it.y + it.h), 0)
          const _fitH = activeDash.fitScreen && canvasSize.h > 0 && _rows > 0
            ? Math.max(30, Math.floor((canvasSize.h - 32 - _gap * (_rows - 1)) / _rows)) : 0
          return (
          <GridLayout
            className="layout"
            layout={_layout}
            width={canvasSize.w > 0 ? Math.max(320, canvasSize.w - 32) : (typeof window !== 'undefined' ? window.innerWidth - 32 : 1200)}
            gridConfig={{ cols: _cols, rowHeight: _fitH || (activeDash.gridRowHeight ?? 50), margin: [_gap, _gap] as [number, number], containerPadding: [0, 0] as [number, number] }}
            dragConfig={{ enabled: false }}
            resizeConfig={{ enabled: false }}
            autoSize
          >
            {/* Components */}
            {(activeDash.components ?? []).map((comp: Component) => {
              if (overlay?.srcId === comp.id) {
                const ov = overlay
                return (
                  <div key={comp.id} style={{ background: '#fff', border: '2px solid #0747bd', borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', animation: 'overlayPop .18s ease' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid #e5e7eb', background: '#eff6ff', flexShrink: 0 }}>
                      <button onClick={() => popOverlay()} style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 8px', border: '1px solid #0747bd', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 11, color: '#0747bd', fontFamily: 'inherit', fontWeight: 700 }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                        Back{overlayStack.length > 1 ? ` (${overlayStack.length - 1})` : ''}
                      </button>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#1e40af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ov.label || ov.comp.title}</div>
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                      <CompCard comp={ov.comp} onRefresh={() => {}} onNavigate={navigate} chartRefs={chartRefs}
                        dashParams={activeDash.params} currentUser={currentUser} appVars={appVars}
                        onRelationClick={handleRelationClick}
                        onDrilldown={(srcComp: Component, rowData: any) => {
                          if (!app) return
                          const dash = dashboards.find(d => d.id === activeId)
                          if (!dash) return
                          const paramValues: Record<string, any> = {}
                          dash.params.forEach(p => { paramValues[p.key] = p.value })
                          const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark','name','badge','btype','pct'].includes(k))
                          const extra: Record<string, any> = {}
                          rawKeys.forEach((k: string) => { extra[k] = rowData[k] })
                          runSelfDrill(srcComp, paramValues, extra)
                        }} />
                    </div>
                  </div>
                )
              }
              return (
                <div key={comp.id} style={{ overflow: 'hidden', borderRadius: 12, height: '100%' }}>
                  <CompCard comp={comp} onRefresh={() => {
                    const dash = dashboards.find(d => d.id === activeId)
                    if (dash && app) {
                      const pv: Record<string,any> = {}; dash.params.forEach(p => { pv[p.key] = p.value })
                      const dashKey = _safeName(dash.name || dash.id)
                      const compKey = _safeName(comp.title || comp.id)
                      const apply = (patch: Partial<Component>) => {
                        const upd = (c: Component) => c.id === comp.id ? { ...c, loading: false, ...patch } : c
                        setDashboards(prev => prev.map(d => d.id === activeId ? { ...d, components: d.components.map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })),
                          containers: (d.containers ?? []).map((ct: DashContainer) => ({ ...ct, components: ct.components.map(upd) })) } : d))
                      }
                      runDashboardQuery(app, comp.sql, withAppVars(comp.sql, pv, (svc as any)?.variables)).then(r => {
                        if (r.data?.status === false) { apply({ error: r.data.message || 'Query error', data: undefined }); return }
                        const rows = r.data?.rows ?? []
                        // Update only this component in the cache file (merge) — not when the filters have
                        // been changed: the cache is the dashboard's default view
                        if (!paramChangedRef.current) {
                          getDashCache(app, dashKey).then(existing => {
                            const merged = { ...(existing?.components ?? {}), [compKey]: { rows } }
                            setDashCacheBulk(app, dashKey, merged).catch(() => {})
                          }).catch(() => setDashCache(app, dashKey, compKey, rows).catch(() => {}))
                        }
                        apply({ error: undefined, truncated: !!r.data?.truncated, data: parseCompData(comp.type, rows) })
                      }).catch((e: any) => apply({ error: e?.message || 'Refresh failed' }))
                    }
                  }}
                  onExpand={() => setExpandComp(comp)}
                  onNavigate={navigate} chartRefs={chartRefs}
                  dashParams={activeDash.params} dashName={_safeName(activeDash.name || activeDash.id)} preloadedCache={activeDashCache} onCacheUpdate={(data) => { activeDashCacheRef.current = { ...(activeDashCacheRef.current??{}), ...data }; setActiveDashCache(prev => ({ ...(prev??{}), ...data })) }} currentUser={currentUser} appVars={appVars}
                  onRelationClick={handleRelationClick}
                  onDrilldown={(srcComp: Component, rowData: any) => {
                    if (!app) return
                    const dash = dashboards.find(d => d.id === activeId)
                    if (!dash) return
                    const paramValues: Record<string,any> = {}
                    dash.params.forEach(p => { paramValues[p.key] = p.value })
                    const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark','name','badge','btype','pct'].includes(k))
                    const extra: Record<string,any> = {}
                    rawKeys.forEach((k: string) => { extra[k] = rowData[k] })
                    runSelfDrill(srcComp, paramValues, extra)
                  }} />
                </div>
              )
            })}

            {/* Containers */}
            {(activeDash.containers ?? []).map((ct: DashContainer) => (
              <div key={ct.id} style={{ background: ct.background ?? '#fff', borderRadius: ct.borderRadius ?? 8, border: ct.border ?? '1px solid #e5e7eb', boxShadow: ct.boxShadow ?? '0 1px 4px rgba(0,0,0,.08)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                {ct.title && (
                  <div style={{ padding: '6px 12px', flexShrink: 0, borderBottom: '1px solid #f0f4ff', background: ct.titleBg ?? 'transparent' }}>
                    <span style={{ fontSize: ct.titleSize ?? 13, fontWeight: ct.titleBold ? 700 : 600, color: ct.titleColor ?? '#374151' }}>{ct.title}</span>
                  </div>
                )}
                {slots[ct.id] ? (
                  <div key={`slot-${slots[ct.id].key}`} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', background: '#f8fafc', borderBottom: '1px solid #eef0f3', fontSize: 11.5, color: '#6b7280', flexShrink: 0 }}>
                      <span style={{ fontWeight: 600, color: '#374151' }}>{slots[ct.id].name}</span>
                      <span style={{ marginLeft: 'auto', cursor: 'pointer', fontWeight: 700, color: '#6b7280' }} title="Close"
                        onClick={() => setSlots(prev => { const n = { ...prev }; delete n[ct.id]; return n })}>✕ Close</span>
                    </div>
                    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
                      <Pane kind={slots[ct.id].kind} name={slots[ct.id].name}
                        feed={{ mode: slots[ct.id].kind === 'report' ? 'load' : (slots[ct.id].params?._recid != null ? 'load' : 'new'), params: slots[ct.id].params, key: slots[ct.id].key }} />
                    </div>
                  </div>
                ) : (
                <div style={{ flex: 1, overflow: 'auto', padding: ct.padding ?? 12, display: 'flex', flexWrap: 'wrap', gap: ct.gap ?? 8, alignContent: 'flex-start' }}>
                  {(ct.components ?? []).map((comp: Component) => (
                    <div key={comp.id} style={{ flex: '1 1 200px', minWidth: 180 }}>
                      <CompCard comp={comp} onRefresh={() => {}} onNavigate={navigate} chartRefs={chartRefs}
                        dashParams={activeDash.params} currentUser={currentUser} appVars={appVars}
                        onRelationClick={handleRelationClick} />
                    </div>
                  ))}
                  {(ct.components ?? []).length === 0 && (
                    <div style={{ width: '100%', textAlign: 'center', padding: 24, color: '#94a3b8', fontSize: 13 }}>No components</div>
                  )}
                </div>
                )}
              </div>
            ))}
          </GridLayout>
          )
          })()
        )}
      </div>
    </div>
    </DashOpenInCtx.Provider>
  )
}

function CustomSelect({ value, opts, onChange }: {
  value: string; opts: {val:string;label:string}[]; onChange: (v: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const current = opts.find(o => o.val === value)

  useEffect(() => {
    if (!open) return
    // Use mousedown to close — but option items use onMouseDown with stopPropagation
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* Trigger */}
      <div onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', minWidth: 60, maxWidth: 180 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#0d1a3a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {current?.label || value || '—'}
        </span>
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ flexShrink: 0, color: '#9ca3af', transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none' }}>
          <path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
        </svg>
      </div>
      {/* Dropdown portal */}
      {open && createPortal(
        <div style={{
          position: 'fixed',
          top: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.bottom + 4 : 0 })(),
          left: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.left : 0 })(),
          minWidth: Math.max(140, ref.current?.getBoundingClientRect().width ?? 140),
          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
          boxShadow: '0 6px 20px rgba(0,0,0,.12)', zIndex: 9999,
          maxHeight: 240, overflowY: 'auto'
        }}>
          {opts.map((o, i) => (
            <div key={o.val}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); onChange(o.val); setOpen(false) }}
              style={{
                padding: '8px 12px', fontSize: 12, cursor: 'pointer',
                color: o.val === value ? '#0747bd' : '#0d1a3a',
                background: o.val === value ? '#eff6ff' : 'transparent',
                fontWeight: o.val === value ? 600 : 400,
                borderBottom: i < opts.length - 1 ? '1px solid #f3f4f6' : 'none',
              }}
              onMouseEnter={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = '#f8fafc' }}
              onMouseLeave={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}>
              {o.label}
            </div>
          ))}
        </div>,
        document.body
      )}
    </div>
  )
}

function ParamPill({ param, onChange, loadedOpts }: {
  param: DashParam; onChange: (v: string) => void
  loadedOpts?: {val:string;label:string}[]
}) {
  const s: React.CSSProperties = { border: 'none', background: 'transparent', fontSize: 12, color: '#0d1a3a', padding: 0, outline: 'none', fontFamily: 'inherit' }
  const staticOpts = (param.options || '').split(',').filter(Boolean).map(o => ({ val: o.trim(), label: o.trim() }))
  const selectOpts = loadedOpts?.length ? loadedOpts : staticOpts

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, padding: '3px 10px', height: 30, boxSizing: 'border-box' as const }}>
      <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap', fontWeight: 500 }}>{param.label}</span>
      <span style={{ color: '#e5e7eb' }}>|</span>
      {param.type === 'date' && (
        <input type="date" value={param.value} onChange={e => onChange(e.target.value)}
          style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, cursor: 'pointer' }} />
      )}
      {param.type === 'select' && (
        <CustomSelect value={param.value} opts={selectOpts} onChange={onChange} />
      )}
      {(param.type === 'text' || param.type === 'number') && (
        <input type={param.type} value={param.value} onChange={e => onChange(e.target.value)}
          style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, width: 90 }} />
      )}
    </div>
  )
}

// ── ActionMenu ────────────────────────────────────────────────────────────────
function ActionMenu({ actions, comp, darkBg, onNavigate, dashParams, currentUser, appVars }: {
  actions: ActionItem[]
  comp: Component
  darkBg: boolean
  onNavigate: (t: string, n: string, p?: Record<string,string>, popup?: boolean) => void
  dashParams?: DashParam[]
  currentUser?: string
  appVars?: Record<string,any>
}) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const btnRef  = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pos) return
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) &&
          btnRef.current  && !btnRef.current.contains(e.target as Node)) setPos(null)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [pos])

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (pos) { setPos(null); return }
    const rect = btnRef.current!.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const filtered = actions.filter(a => a.linkType && a.linkName)
    const menuH = filtered.length * 44
    if (spaceBelow > menuH + 10) {
      setPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
    } else {
      setPos({ top: rect.top - menuH - 4, right: window.innerWidth - rect.right })
    }
  }

  const buildParams = (linkParam: string): Record<string,string> | undefined => {
    if (!linkParam.trim()) return undefined
    const result: Record<string,string> = {}
    const data = comp.data as any ?? {}
    const pm: Record<string,string> = {}
    dashParams?.forEach(p => { pm[p.key] = p.value })
    const vars = appVars ?? {}
    const isUserCol = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())

    // Parse comma-separated entries — each entry is either:
    //   key              → look up in SQL result, then dashParams, then currentUser if user col
    //   key:'value'      → hardcoded string value
    //   key:"value"      → hardcoded string value
    //   key:item.col     → item.col means SQL result column named col
    //   key:varname      → app variable (svc.variables.varname)
    const entries = linkParam.split(',').map(s => s.trim()).filter(Boolean)
    entries.forEach(entry => {
      const colonIdx = entry.indexOf(':')
      if (colonIdx === -1) {
        // Plain column name — look up in SQL result, then dashParams, then user fallback
        const key = entry
        const dk = Object.keys(data).find(k => k.toLowerCase() === key.toLowerCase())
        const dataVal = dk ? String(data[dk] ?? '') : ''
        if (!dataVal && isUserCol(key)) result[key] = currentUser ?? ''
        else result[key] = dataVal || (pm[key] ?? '')
      } else {
        const key = entry.slice(0, colonIdx).trim()
        const val = entry.slice(colonIdx + 1).trim()
        // Quoted string literal: 'ALL' or "ALL"
        if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
          result[key] = val.slice(1, -1)
        }
        // item.colname — SQL result column
        else if (val.startsWith('item.')) {
          const col = val.slice(5)
          const dk = Object.keys(data).find(k => k.toLowerCase() === col.toLowerCase())
          result[key] = dk ? String(data[dk] ?? '') : ''
        }
        // App variable reference (e.g. username, login_branch)
        else if (val in vars) {
          result[key] = String(vars[val] ?? '')
        }
        // username/currentUser shorthand
        else if (['username','currentuser','uname'].includes(val.toLowerCase())) {
          result[key] = currentUser ?? ''
        }
        // Fallback: treat as column name in SQL result; 'item' = first raw SQL col
        else {
          const dk = Object.keys(data).find(k => k.toLowerCase() === val.toLowerCase())
          const rawKeys = Object.keys(data).filter(k => !['label','val','spark'].includes(k))
          const dkItem = val === 'item' ? rawKeys[0] : undefined
          result[key] = dk ? String(data[dk] ?? '') : (dkItem ? String(data[dkItem] ?? '') : (pm[val] ?? ''))
        }
      }
    })
    return Object.keys(result).length ? result : undefined
  }
  const getParamVal = (act: ActionItem) => buildParams(act.linkParam)

  const iconBg    = darkBg ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.05)'
  const iconColor = darkBg ? 'rgba(255,255,255,.85)' : '#6b7280'
  const filtered  = actions.filter(a => a.linkType && a.linkName)

  return (
    <div style={{ position: 'absolute', bottom: 10, right: 10 }}>
      <button ref={btnRef} onClick={toggle} title="Actions"
        style={{ width: 28, height: 28, borderRadius: 6, border: 'none',
          background: pos ? (darkBg ? 'rgba(255,255,255,.25)' : '#e5e8f0') : iconBg,
          color: iconColor, cursor: 'pointer', display: 'flex', alignItems: 'center',
          justifyContent: 'center', fontSize: 16, fontWeight: 700 }}>
        ⋮
      </button>
      {pos && createPortal(
        <div ref={menuRef} style={{ position: 'fixed', top: pos.top, right: pos.right,
          minWidth: 180, background: '#fff', border: '1px solid #e5e7eb',
          borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,.16)',
          zIndex: 9999, overflow: 'hidden' }}>
          {filtered.map((act, i) => (
            <button key={act.id}
              onClick={e => { e.stopPropagation(); setPos(null); onNavigate(act.linkType, act.linkName, getParamVal(act), act.popup) }}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#f8f9fc' }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                padding: '10px 14px', border: 'none', background: 'transparent',
                cursor: 'pointer', fontSize: 13, color: '#0d1a3a', textAlign: 'left',
                borderBottom: i < filtered.length - 1 ? '1px solid #f3f4f6' : 'none',
                fontFamily: 'inherit' }}>
              <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4,
                background: act.linkType === 'Report' ? '#fef3c7' : '#eff6ff',
                color: act.linkType === 'Report' ? '#b45309' : '#1d4ed8',
                fontWeight: 600, flexShrink: 0 }}>{act.linkType}</span>
              <span style={{ flex: 1 }}>{act.caption || act.linkName}</span>
              {act.popup && <span style={{ fontSize: 10, color: '#9ca3af',
                background: '#f3f4f6', padding: '1px 5px', borderRadius: 3 }}>popup</span>}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  )
}


// ── isDarkColor helper ────────────────────────────────────────────────────────
function isDarkColor(hex: string): boolean {
  const h = hex.replace('#', '')
  if (h.length !== 6) return false
  const r = parseInt(h.slice(0,2),16)/255
  const g = parseInt(h.slice(2,4),16)/255
  const b = parseInt(h.slice(4,6),16)/255
  return (0.2126*r + 0.7152*g + 0.0722*b) < 0.45
}

// ── CompCard ──────────────────────────────────────────────────────────────────
function CompCard({ comp, onRefresh, onReset, onNavigate, chartRefs, dashParams, dashName, preloadedCache, onCacheUpdate, currentUser, appVars, onRelationClick, onDrilldown, onExpand, fullHeight }: { comp: Component; onRefresh: () => void; onReset?: () => void; onNavigate: (type: string, name: string, params?: Record<string,string>, popup?: boolean) => void; chartRefs: React.MutableRefObject<Record<string, any>>; dashParams?: DashParam[]; dashName?: string; preloadedCache?: Record<string, { rows: any[] }> | null; onCacheUpdate?: (data: Record<string, { rows: any[] }>) => void; currentUser?: string; appVars?: Record<string,any>; onRelationClick?: (src: Component, row: any) => void; onDrilldown?: (comp: Component, rowData: any) => void; onExpand?: () => void; fullHeight?: boolean }) {
  const { app: _app } = useAuthStore()
  const openInCtx = React.useContext(DashOpenInCtx)
  const cardBg = comp.config?.cardBg || '#fff'
  const darkBg = isDarkColor(cardBg)
  const iconColor   = darkBg ? 'rgba(255,255,255,.7)' : '#9ca3af'
  const iconHoverBg = darkBg ? 'rgba(255,255,255,.15)' : '#f3f4f6'
  const defaultTitleColor = darkBg ? 'rgba(255,255,255,.7)' : '#9ca3af'

  const accentBorder = comp.config?.accentBorder
  const accentColor  = comp.config?.accentColor || '#0747bd'
  return (
    <div style={{ gridColumn: `span ${comp.span || 6}`, background: cardBg, border: darkBg ? 'none' : '1px solid #e5e7eb', borderRadius: 12, overflow: 'hidden', display: comp.config?.hidden ? 'none' : 'flex', flexDirection: 'column', height: '100%', position: 'relative',
      borderLeft: accentBorder ? `4px solid ${accentColor}` : (darkBg ? 'none' : '1px solid #e5e7eb') }}>
      <div style={{ padding: '12px 14px 6px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: comp.config?.titleFontSize ?? 12, color: comp.config?.titleColor || defaultTitleColor, fontWeight: comp.config?.titleBold ? 700 : 400 }}>{comp.title}</span>
          {comp.drillLabel && (
            <span style={{ fontSize: 10, background: '#fef3c7', color: '#b45309', padding: '1px 6px', borderRadius: 4, fontWeight: 600, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}
              title={comp.drillLabel}>⬇ {comp.drillLabel}</span>
          )}
          {comp.config?.autoRefresh && (
            <span title={`Auto-refresh every ${comp.config.refreshInterval ?? 5}m`}
              style={{ fontSize: 10, color: darkBg ? '#86efac' : '#16a34a', background: darkBg ? 'rgba(255,255,255,.15)' : '#dcfce7', padding: '1px 5px', borderRadius: 4, fontWeight: 600 }}>
              ↺{comp.config.refreshInterval ?? 5}m
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {comp.drillLabel && (
            <button onClick={e => { e.stopPropagation(); onReset?.() }} title="Reset drilldown"
              style={{ border: '1px solid #fca5a5', background: '#fff5f5', cursor: 'pointer', color: '#ca0c45', fontSize: 10, padding: '2px 6px', borderRadius: 5, fontWeight: 600, fontFamily: 'inherit' }}>
              ↩ Reset
            </button>
          )}
          {comp.type === 'table' && (
            <button onClick={e => { e.stopPropagation(); void exportTableToExcel((comp.data as any)?.rawRows, comp.title) }} title="Export to Excel"
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px 6px', borderRadius: 5, lineHeight: 1, display: 'flex', alignItems: 'center', transition: 'background .1s' }}>
              <ExcelIcon color={iconColor} />
            </button>
          )}
          {onExpand && <button onClick={e => { e.stopPropagation(); onExpand() }} title="Expand"
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: iconColor, fontSize: 13, padding: '2px 6px', borderRadius: 5, lineHeight: 1, transition: 'background .1s' }}>
            ↗
          </button>}
          <button onClick={onRefresh} title="Refresh"
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: iconColor, fontSize: 14, padding: '2px 6px', borderRadius: 5, lineHeight: 1, transition: 'background .1s' }}>
            ↺
          </button>
        </div>
      </div>
      <div
        onClick={comp.config?.linkType && comp.config?.linkName && !['trend','list','bar','donut','line','area','pie','scatter','mixed','progress','table','heatmap','gauge','number','text'].includes(comp.type)
          ? () => {
              let params: Record<string,string> | undefined = undefined
              if (comp.config.linkParam?.trim()) {
                const d2 = comp.data as any ?? {}
                const pm2: Record<string,string> = {}
                dashParams?.forEach((p: DashParam) => { pm2[p.key] = p.value })
                const vars2 = appVars ?? {}
                const isUC = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())
                params = {}
                comp.config.linkParam.split(',').map((s: string) => s.trim()).filter(Boolean).forEach((entry: string) => {
                  const ci = entry.indexOf(':')
                  if (ci === -1) {
                    const key = entry
                    const dk = Object.keys(d2).find(k => k.toLowerCase() === key.toLowerCase())
                    const dv = dk ? String(d2[dk] ?? '') : ''
                    params![key] = (!dv && isUC(key)) ? (currentUser ?? '') : (dv || (pm2[key] ?? ''))
                  } else {
                    const key = entry.slice(0, ci).trim()
                    const val = entry.slice(ci + 1).trim()
                    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
                      params![key] = val.slice(1, -1)
                    } else if (val.startsWith('item.')) {
                      const col = val.slice(5)
                      const dk = Object.keys(d2).find(k => k.toLowerCase() === col.toLowerCase())
                      params![key] = dk ? String(d2[dk] ?? '') : ''
                    } else if (val in vars2) {
                      params![key] = String(vars2[val] ?? '')
                    } else if (isUC(val)) {
                      params![key] = currentUser ?? ''
                    } else {
                      const dk = Object.keys(d2).find(k => k.toLowerCase() === val.toLowerCase())
                      params![key] = dk ? String(d2[dk] ?? '') : (pm2[val] ?? val)
                    }
                  }
                })
              }
              onNavigate(comp.config.linkType!, comp.config.linkName!, params, comp.config.linkPopup)
            }
          : undefined}
        style={{ padding: '4px 14px 14px', flex: 1, overflow: 'hidden', minHeight: 0, cursor: comp.config?.linkType && comp.config?.linkName ? 'pointer' : 'default', display: 'flex', flexDirection: 'column' }}>
        {comp.loading
          ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
          : comp.error
          ? <div style={{ color: '#ca0c45', fontSize: 11 }}>{comp.error}</div>
          : <>{comp.truncated && <div title="The query returned more rows than the dashboard row limit — totals and charts use only these rows"
              style={{ fontSize: 10.5, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 4, padding: '1px 6px', marginBottom: 4, alignSelf: 'flex-start' }}>⚠ First rows only (row limit reached)</div>}
            <CompBody comp={comp} chartRefs={chartRefs} appName={_app || ''} dashName={dashName} dashParams={dashParams} fullHeight={fullHeight} preloadedCache={preloadedCache} onCacheUpdate={onCacheUpdate}
            onRowClick={(rowData: any) => {
              // KPI Cards: a script action beats the link settings
              if ((comp.type as string) === 'kpis' && String((comp.config as any)?.kpisAction ?? '').trim()) {
                const dv: Record<string, any> = {}; dashParams?.forEach((p: DashParam) => { dv[p.key] = p.value })
                runKpiAction((comp.config as any).kpisAction, rowData, { openIn: openInCtx, onNavigate, vars: { ...(appVars ?? {}), ...(currentUser ? { username: currentUser } : {}) }, dashVars: dv })
                return
              }
              // Self-drilldown — re-run this component with clicked row params
              if (comp.config?.drilldown) { onDrilldown?.(comp, rowData); return }
              if (comp.config?.relations?.length) onRelationClick?.(comp, rowData)
              if (comp.config?.linkType && comp.config?.linkName) {
              // Build params using the clicked row's data instead of comp.data
              let params: Record<string,string> | undefined = undefined
              if (comp.config.linkParam?.trim()) {
                const pm2: Record<string,string> = {}
                dashParams?.forEach((p: DashParam) => { pm2[p.key] = p.value })
                const vars2 = appVars ?? {}
                const isUC2 = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())
                params = {}
                comp.config.linkParam.split(',').map((s: string) => s.trim()).filter(Boolean).forEach((entry: string) => {
                  const ci = entry.indexOf(':')
                  if (ci === -1) {
                    const key = entry
                    const dk = Object.keys(rowData).find(k => k.toLowerCase() === key.toLowerCase())
                    const dv = dk ? String(rowData[dk] ?? '') : ''
                    params![key] = (!dv && isUC2(key)) ? (currentUser ?? '') : (dv || (pm2[key] ?? ''))
                  } else {
                    const key = entry.slice(0, ci).trim()
                    const val = entry.slice(ci + 1).trim()
                    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
                      params![key] = val.slice(1, -1)
                    } else if (val.startsWith('item.')) {
                      const col = val.slice(5)
                      const dk = Object.keys(rowData).find(k => k.toLowerCase() === col.toLowerCase())
                      params![key] = dk ? String(rowData[dk] ?? '') : ''
                    } else if (val in vars2) {
                      params![key] = String(vars2[val] ?? '')
                    } else if (isUC2(val)) {
                      params![key] = currentUser ?? ''
                    } else {
                      const dk = Object.keys(rowData).find(k => k.toLowerCase() === val.toLowerCase())
                      // 'item' shorthand = first SQL col (skip label/val/spark which are derived)
                      const rawKeys = Object.keys(rowData).filter(k => !['label','val','spark'].includes(k))
                      const dkItem = val === 'item' ? rawKeys[0] : undefined
                      params![key] = dk ? String(rowData[dk] ?? '') : (dkItem ? String(rowData[dkItem] ?? '') : (pm2[val] ?? ''))
                    }
                  }
                })
              }
              onNavigate(comp.config.linkType!, comp.config.linkName!, params, comp.config.linkPopup)
            }
            }}
          /></>}
      </div>
      {comp.config?.actions && comp.config.actions.length > 0 && (
        <ActionMenu actions={comp.config.actions} comp={comp} darkBg={darkBg} onNavigate={onNavigate} dashParams={dashParams} currentUser={currentUser} appVars={appVars} />
      )}
    </div>
  )
}

// ── ChartCanvas: isolated component so unmount fully destroys canvas DOM node ──
function ChartCanvas({ comp, onRowClick }: { comp: Component; onRowClick?: (rowData: any) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { type, config, data } = comp
  const PALETTE = ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50']

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const win = window as any
    if (!win.Chart) return
    const color = config.color || '#0747bd'
    const d: any = data || { labels: [], values: [] }
    let chart: any = null
    const showLabels  = !!(config as any).showLabels
    const dualAxis    = !!(config as any).dualAxis
    const legendPos   = (config as any).legendPosition || 'top'
    const showLegend  = !!(config as any).showLegend
    const multiColor  = !!(config as any).multiColor
    const stacked     = !!(config as any).stacked
    const showGrid    = (config as any).showGrid    !== false
    const showTooltip = (config as any).showTooltip !== false
    const barColors   = multiColor ? PALETTE.slice(0, (d.values||[]).length) : color
    const gridColor   = showGrid ? 'rgba(0,0,0,.06)' : 'transparent'
    const ttPlugin    = showTooltip ? {} : { tooltip: { enabled: false } }
    const tickFmt  = (v: any) => fmtNum(v, config)
    const yAxis    = { grid: { display: showGrid, color: gridColor }, ticks: { font: { size: 10 }, color: '#0d1a3a', callback: tickFmt } }
    const xAxis    = { grid: { display: false }, offset: true, ticks: { font: { size: 10 }, color: '#0d1a3a', maxRotation: 0, minRotation: 0, autoSkip: true, autoSkipPadding: 20 } }
    const xLabelPlugin = { id: 'cssXLabelsNoop' }
        const chartLayout = { padding: { left: 0, right: 0, top: 20, bottom: 0 } }
    const ttFmt    = { callbacks: { label: (ctx: any) => `${ctx.dataset.label || ''} ${tickFmt(ctx.raw)}`.trim() } }
    const onClk = (labels: string[], values: number[]) => onRowClick ? (_: any, els: any[]) => { if (els.length) { const i = els[0].index; onRowClick({ item: labels[i]??'', label: labels[i]??'', value: String(values[i]??0), val: values[i]??0 }) } } : undefined

    const labelPlugin = showLabels ? {
      id: 'cssDataLabels',
      afterDatasetsDraw: (ch: any) => {
        const ctx = ch.ctx
        const chartType = ch.config.type  // 'bar' or 'line'
        // track placed labels for overlap avoidance on line charts
        const placed: { x: number; y: number; w: number }[] = []
        ch.data.datasets.forEach((_: any, di: number) => {
          const meta = ch.getDatasetMeta(di)
          meta.data.forEach((el: any, i: number) => {
            const rawVal = ch.data.datasets[di].data[i]
            if (rawVal == null) return
            const displayVal = fmtNum(rawVal, config)
            const props = el.getProps(['x','y','width','height'], true)
            ctx.save()
            ctx.font = 'bold 11px Outfit, sans-serif'
            ctx.textAlign = 'center'
            if (chartType === 'bar') {
              const barH = Math.abs(props.height ?? 0)
              const inside = barH > 30
              ctx.textBaseline = inside ? 'middle' : 'bottom'
              ctx.fillStyle = inside ? '#fff' : '#374151'
              ctx.fillText(displayVal, props.x, inside ? (props.y + barH / 2) : (props.y - 4))
            } else {
              // Line chart — place above/below alternating per dataset, avoid overlap
              const tw = ctx.measureText(displayVal).width
              const above = di % 2 === 0  // even datasets above, odd below
              let labelY = above ? props.y - 10 : props.y + 18
              // check overlap with already placed labels
              const overlaps = placed.some(p => Math.abs(p.x - props.x) < (tw / 2 + p.w / 2 + 4) && Math.abs(p.y - labelY) < 14)
              if (overlaps) labelY = above ? props.y + 18 : props.y - 10
              placed.push({ x: props.x, y: labelY, w: tw })
              ctx.textBaseline = 'middle'
              ctx.fillStyle = '#374151'
              ctx.fillText(displayVal, props.x, labelY)
            }
            ctx.restore()
          })
        })
      }
    } : { id: 'noop' }

    if (type === 'bar') {
      const barDS = d.series
        ? d.series.map((s: any, si: number) => ({ label: s.name, data: s.values, backgroundColor: PALETTE[si % PALETTE.length], borderRadius: stacked ? 0 : 4, borderSkipped: false, stack: stacked ? 'stack0' : `s${si}` }))
        : [{ data: d.values||[], backgroundColor: barColors, borderRadius: 4, borderSkipped: false }]
      chart = new win.Chart(canvas, {
        type: 'bar',
        data: { labels: d.labels||[], datasets: barDS },
        plugins: [...(showLabels ? [labelPlugin] : []), xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout,
          plugins: { legend: { display: d.series ? true : showLegend, position: legendPos as any }, ...ttPlugin, tooltip: { ...ttPlugin.tooltip, ...ttFmt, mode: 'index' as const, intersect: false } },
          scales: { x: { ...xAxis, stacked }, y: { ...yAxis, stacked } }, onClick: onClk(d.labels||[], d.values||[]) }
      })
    } else if (type === 'line' || type === 'area') {
      const lineDS = d.series
        ? d.series.map((s: any, si: number) => ({ label: s.name, data: s.values, borderColor: PALETTE[si % PALETTE.length], backgroundColor: type==='area' ? PALETTE[si % PALETTE.length]+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, pointBackgroundColor: PALETTE[si % PALETTE.length], yAxisID: dualAxis ? (si === 0 ? 'y' : 'y1') : 'y' }))
        : [{ label: undefined as any, data: d.values||[], borderColor: color, backgroundColor: type==='area' ? color+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color, yAxisID: 'y' }]
      const dualScales = dualAxis && d.series?.length > 1
        ? { x: xAxis, y: { ...yAxis, position: 'left' as const }, y1: { ...yAxis, position: 'right' as const, grid: { drawOnChartArea: false } } }
        : { x: xAxis, y: yAxis }
      chart = new win.Chart(canvas, {
        type: 'line',
        data: { labels: d.labels||[], datasets: lineDS },
        plugins: [...(showLabels ? [labelPlugin] : []), xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout, plugins: { legend: { display: d.series ? true : showLegend, position: legendPos as any }, ...ttPlugin, tooltip: { ...ttPlugin.tooltip, ...ttFmt } },
          scales: dualScales, onClick: onClk(d.labels||[], d.values||[]) }
      })
    } else if (type === 'donut' || type === 'pie') {
      const _lpos2 = (config as any).labelPosition || 'default'
      const __vArcLbl = _lpos2 === 'default' ? { id: 'noopArcV' } : {
        id: 'cssArcLblV',
        afterDatasetsDraw: (ch: any) => {
          const ctx2 = ch.ctx; const ds = ch.data.datasets[0]
          const total = (ds.data as number[]).reduce((a: number, b: number) => a + b, 0)
          ch.getDatasetMeta(0).data.forEach((el: any, i: number) => {
            const val = ds.data[i] as number; if (!val) return
            const pct = Math.round((val / total) * 100); if (pct <= 3) return
            const label = `${fmtNum(val, config)} (${pct}%)`
            if (_lpos2 === 'inside') {
              const pos = el.tooltipPosition()
              ctx2.save(); ctx2.font = 'bold 11px Outfit, sans-serif'; ctx2.fillStyle = '#fff'
              ctx2.textAlign = 'center' as const; ctx2.textBaseline = 'middle' as const
              ctx2.fillText(label, pos.x, pos.y); ctx2.restore()
            } else {
              const angle = (el.startAngle + el.endAngle) / 2
              const r = el.outerRadius; const x0 = ch.chartArea.left + ch.chartArea.width / 2; const y0 = ch.chartArea.top + ch.chartArea.height / 2
              const x1 = x0 + Math.cos(angle) * (r + 6); const y1 = y0 + Math.sin(angle) * (r + 6)
              const x2 = x0 + Math.cos(angle) * (r + 18); const y2 = y0 + Math.sin(angle) * (r + 18)
              const x3 = x2 + (Math.cos(angle) > 0 ? 10 : -10)
              ctx2.save(); ctx2.strokeStyle = '#6b7280'; ctx2.lineWidth = 1
              ctx2.beginPath(); ctx2.moveTo(x1, y1); ctx2.lineTo(x2, y2); ctx2.lineTo(x3, y2); ctx2.stroke()
              ctx2.font = '10px Outfit, sans-serif'; ctx2.fillStyle = '#0d1a3a'
              ctx2.textAlign = (Math.cos(angle) > 0 ? 'left' : 'right') as CanvasTextAlign; ctx2.textBaseline = 'middle' as const
              ctx2.fillText(label, x3 + (Math.cos(angle) > 0 ? 3 : -3), y2); ctx2.restore()
            }
          })
        }
      }
      chart = new win.Chart(canvas, {
        type: type === 'donut' ? 'doughnut' : 'pie',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] },
        plugins: _lpos2 !== 'default' ? [__vArcLbl] : [],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout, plugins: { legend: { display: showLegend !== false, position: legendPos as any, labels: { font: { size: 11 }, boxWidth: 10 } }, ...ttPlugin, tooltip: { ...ttPlugin.tooltip, ...ttFmt } }, onClick: onClk(d.labels||[], d.values||[]) }
      })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      chart = new win.Chart(canvas, {
        type: 'scatter',
        data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color+'cc', pointRadius: 5 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) onRowClick(rows2[els[0].index]??{}) } : undefined }
      })
    } else if (type === 'mixed') {
      const dm: any = data || { labels: [], bars: [], lines: [] }
      chart = new win.Chart(canvas, {
        type: 'bar',
        data: { labels: dm.labels||[], datasets: [
          { type: 'bar' as const, data: dm.bars||[], backgroundColor: color+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' },
          { type: 'line' as const, data: dm.lines||[], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }
        ]},
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } }, scales: { x: { grid: { display: false } }, y: { position: 'left' as const }, y1: { grid: { display: false }, position: 'right' as const } } }
      })
    }
    return () => { try { chart?.destroy() } catch {} }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <canvas ref={canvasRef} role="img" aria-label={comp.title} style={{ cursor: onRowClick ? 'pointer' : 'default', width: '100%', height: '100%' }} />
}

// ── CompBody ──────────────────────────────────────────────────────────────────
function CompBody({ comp, chartRefs, onRowClick, appName, dashName, dashParams, fullHeight, preloadedCache, onCacheUpdate }: { comp: Component; chartRefs: React.MutableRefObject<Record<string, any>>; onRowClick?: (rowData: any) => void; appName?: string; dashName?: string; dashParams?: DashParam[]; fullHeight?: boolean; preloadedCache?: Record<string, { rows: any[] }> | null; onCacheUpdate?: (data: Record<string, { rows: any[] }>) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const chartInstanceRef = useRef<any>(null)
  const { type, config, data } = comp

  const canvasId = `chart-canvas-${comp.id}`

  useLayoutEffect(() => {
    if (!['bar','donut','line','area','pie','scatter','mixed'].includes(type) || !canvasRef.current) return
    const win = window as any
    if (!win.Chart) return
    // Destroy via canvas id — most reliable method across Chart.js versions
    const destroyAll = () => {
      // Method 1: local instance ref
      try { chartInstanceRef.current?.destroy() } catch {}
      chartInstanceRef.current = null
      // Method 2: shared chartRefs
      try { chartRefs.current[comp.id]?.destroy() } catch {}
      delete chartRefs.current[comp.id]
      // Method 3: Chart.getChart by DOM id (most reliable in v3/v4)
      try { win.Chart?.getChart?.(canvasId)?.destroy() } catch {}
      // Method 4: Chart.getChart by canvas element
      try { win.Chart?.getChart?.(canvasRef.current)?.destroy() } catch {}
      // Method 5: iterate all instances
      try {
        Object.values(win.Chart?.instances ?? {}).forEach((inst: any) => {
          if (inst?.canvas === canvasRef.current || inst?.canvas?.id === canvasId) {
            try { inst.destroy() } catch {}
          }
        })
      } catch {}
    }
    destroyAll()
    const d = (data as any) || { labels: [], values: [] }
    const color = config.color || '#0747bd'
    if (type === 'bar') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d.labels || [], datasets: [{ data: d.values || [], backgroundColor: color, borderRadius: 4, borderSkipped: false }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d.labels || [])[idx] ?? ''
            const value = (d.values || [])[idx] ?? 0
            // Provide same shape as SQL row: item = label (first col), value = value
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined,
          ...(onRowClick ? { hover: { mode: 'nearest' as const } } : {})
        }
      })
    } else {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'doughnut',
        data: { labels: d.labels || [], datasets: [{ data: d.values || [], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517'], hoverOffset: 4 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d.labels||[])[idx] ?? ''
            const value = (d.values||[])[idx] ?? 0
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined
        }
      })
    }
    if (type === 'line' || type === 'area') {
      const d2 = (data as any) || { labels: [], values: [] }
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'line',
        data: { labels: d2.labels || [], datasets: [{ data: d2.values || [], borderColor: color2, backgroundColor: type === 'area' ? color2+'33' : 'transparent', fill: type === 'area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color2 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            onRowClick({ item: (d2.labels||[])[idx]??'', label: (d2.labels||[])[idx]??'', value: String((d2.values||[])[idx]??0), val: (d2.values||[])[idx]??0 })
          } : undefined
        }
      })
    } else if (type === 'pie') {
      const d2 = (data as any) || { labels: [], values: [] }
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'pie',
        data: { labels: d2.labels || [], datasets: [{ data: d2.values || [], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50'], hoverOffset: 4 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d2.labels||[])[idx]??''; const value = (d2.values||[])[idx]??0
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined
        }
      })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'scatter',
        data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color2+'cc', pointRadius: 5 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx: any) => { const r = rows2[ctx.dataIndex]; return `${r.label}: (${r.x}, ${r.y})` } } } },
          scales: { x: { grid: { color: 'rgba(0,0,0,.04)' } }, y: { grid: { color: 'rgba(0,0,0,.04)' } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            onRowClick(rows2[elements[0].index] ?? {})
          } : undefined
        }
      })
    } else if (type === 'mixed') {
      const d2 = (data as any) || { labels: [], bars: [], lines: [] }
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d2.labels || [], datasets: [
          { type: 'bar' as const, data: d2.bars || [], backgroundColor: color2+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' },
          { type: 'line' as const, data: d2.lines || [], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }
        ]},
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } },
          scales: { x: { grid: { display: false } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, position: 'left' }, y1: { grid: { display: false }, position: 'right' } }
        }
      })
    }
    // Track instance locally
    chartInstanceRef.current = chartRefs.current[comp.id] ?? null
    return () => { destroyAll() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, type, config.color])

  // ── Icon helper ─────────────────────────────────────────────────────────
  const _iconUrl = config.iconUrl ?? ''
  const _iconBg  = config.iconBg ?? '#f3f4f6'
  const _iconPos = config.iconPosition ?? 'none'
  const _iconSz  = config.iconSize ?? 40
  const iconEl = _iconUrl && _iconPos !== 'none' ? (
    <div style={{ width: _iconSz, height: _iconSz, borderRadius: '50%', background: _iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: _iconSz * 0.5 }}>
      {(_iconUrl.startsWith('http') || _iconUrl.startsWith('/') || _iconUrl.startsWith('data:'))
        ? <img src={_iconUrl} alt="" style={{ width: _iconSz * 0.6, height: _iconSz * 0.6, objectFit: 'contain' as const }} />
        : <span>{_iconUrl}</span>
      }
    </div>
  ) : null

  if ((type as string) === 'kpis') return <KpiCardsBody config={config} data={data} onRowClick={onRowClick} />
  if (type === 'kpi') {
    const d: any = data || {}; const val = d.value ?? null; const delta = d.delta
    const prefix  = d.prefix != null ? String(d.prefix) : (config.prefix  || '')
    const suffix  = d.suffix != null ? String(d.suffix) : (config.suffix  || '')
    const subText = d.desc   != null ? String(d.desc)   : (config.deltaLabel || '')
    // Only apply fmtNum if value is a pure number — strings like '4 / 6,20,141' should render as-is
    const strVal = String(val)
    const isNumeric = val !== null && val !== undefined && /^-?[\d.,]+$/.test(String(val).trim())
    const up = parseFloat(delta) >= 0
    const valueColor    = config.valueColor    || '#0d1a3a'
    const prefixColor   = config.prefixColor   || valueColor
    const suffixColor   = config.suffixColor   || valueColor
    const subLabelColor = config.subLabelColor || '#9ca3af'
    const titleAlign    = config.titleAlign    || 'left'
    const subLabelAlign = config.subLabelAlign || 'left'
    const subLabelBold  = config.subLabelBold  || false
    const kpiContent = (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: (!isNumeric && strVal.length > 10) ? Math.min(config.valueFontSize ?? 28, 18) : (config.valueFontSize ?? 28), fontWeight: 800, lineHeight: 1.2, textAlign: titleAlign as any, wordBreak: 'break-word' as const }}>
          {prefix && <span style={{ color: prefixColor }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{val === null || val === undefined ? '--' : isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor }}>{suffix}</span>}
        </div>
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, justifyContent: subLabelAlign === 'center' ? 'center' : subLabelAlign === 'right' ? 'flex-end' : 'flex-start' }}>
          {!config.hideDelta && delta !== null && delta !== undefined && (
            <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 10, background: up ? '#dcfce7' : '#fee2e2', color: up ? '#16a34a' : '#dc2626' }}>
              {up ? '▲' : '▼'} {Math.abs(parseFloat(delta)).toFixed(1)}%
            </span>
          )}
          {!config.hideSubLabel && subText && <span style={{ fontSize: config.subLabelFontSize ?? 11, color: subLabelColor, fontWeight: subLabelBold ? 700 : 400 }}>{subText}</span>}
        </div>
      </div>
    )
    // Sparkline
    const sparkVals: number[] = (d as any).sparkValues ?? []
    const sparklineEl = config.sparkline && sparkVals.length > 1 ? (() => {
      const W = 300; const H = 40
      const mn = Math.min(...sparkVals); const mx = Math.max(...sparkVals)
      const range = mx - mn || 1
      const pts = sparkVals.map((v, i) => {
        const x = (i / (sparkVals.length - 1)) * W
        const y = H - ((v - mn) / range) * (H - 4) - 2
        return `${x},${y}`
      }).join(' ')
      const lineColor = config.sparklineColor || config.valueColor || '#0747bd'
      return (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 40, display: 'block', marginTop: 4 }} preserveAspectRatio="none">
          <polyline points={pts} fill="none" stroke={lineColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
        </svg>
      )
    })() : null

    if (_iconPos === 'top') return <div style={{ display:'flex', flexDirection:'column', gap:8 }}>{iconEl}{kpiContent}{sparklineEl}</div>
    return (
      <div style={{ display:'flex', flexDirection:'column' }}>
        <div style={{ display:'flex', alignItems:'center', gap:12, flexDirection: _iconPos === 'right' ? 'row-reverse' : 'row' }}>
          {iconEl}{kpiContent}
        </div>
        {sparklineEl}
      </div>
    )
  }
  if (['bar','donut','line','area','pie','scatter','mixed'].includes(type)) {
    // Key on data identity + type forces ChartCanvas to fully unmount+remount,
    // giving Chart.js a brand-new canvas DOM node — no "canvas already in use" possible
    const chartKey = `${comp.id}-${type}-${JSON.stringify(data)?.length ?? 0}`
    return <div style={{ position: 'relative', flex: fullHeight ? 1 : undefined, height: fullHeight ? undefined : 180, minHeight: 0 }}>
      <ChartCanvas key={chartKey} comp={comp} onRowClick={onRowClick} />
    </div>
  }
  if (type === 'list') {
    const rows: any[] = Array.isArray(data) ? data : []
    const lblColor = config.labelColor || '#0d1a3a'
    const lblBold  = config.labelBold  ? 700 : 400
    const lblSize  = config.labelSize  || 12
    const valColor = config.valueColor2 || '#374151'
    const valBold  = config.valueBold  ? 700 : 400
    const valSize  = config.valueSize  || 12
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', padding: '6px 0', borderBottom: i < rows.length - 1 ? '1px solid #f3f4f6' : 'none', gap: 8 }}>
            <span style={{ width: 18, color: '#d1d5db', textAlign: 'right', flexShrink: 0, fontSize: 11 }}>{i + 1}</span>
            <span style={{ flex: 1, color: lblColor, fontWeight: lblBold, fontSize: lblSize }}>{r.name}</span>
            <span style={{ color: valColor, fontWeight: valBold, fontSize: valSize, fontVariantNumeric: 'tabular-nums' }}>{fmtNum(r.value, config)}</span>
            {r.badge && (
              <span style={{ padding: '2px 7px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: r.btype === 'green' ? '#dcfce7' : r.btype === 'amber' ? '#fef3c7' : r.btype === 'red' ? '#fee2e2' : '#dbeafe', color: r.btype === 'green' ? '#16a34a' : r.btype === 'amber' ? '#b45309' : r.btype === 'red' ? '#dc2626' : '#1d4ed8' }}>
                {r.badge}
              </span>
            )}
          </div>
        ))}
      </div>
    )
  }
  if (type === 'table') {
    const d: any = data || {}; const cfg: any = comp.config || {}
    const showCaption = cfg.showCaption !== false
    const cols: string[] = cfg.columns?.length ? cfg.columns : (d.headers?.length ? d.headers : Object.keys((d.rows || [[]])[0] || {}))
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          {showCaption && (
            <thead><tr>{cols.map((c: string) => <th key={c} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap' }}>{c}</th>)}</tr></thead>
          )}
          <tbody>{(d.rows || []).map((row: string[], i: number) => (
            <tr key={i} onClick={e => { e.stopPropagation(); onRowClick?.((d.rawRows||[])[i] ?? {}) }}
              style={{ cursor: onRowClick ? 'pointer' : 'default' }}
              onMouseEnter={e => { if (onRowClick) (e.currentTarget as HTMLTableRowElement).style.background='#f8fafc' }}
              onMouseLeave={e => { (e.currentTarget as HTMLTableRowElement).style.background='' }}>
              {row.map((cell, j) => <td key={j} style={{ padding: '5px 8px', borderBottom: '1px solid #f9fafb', color: '#374151' }}>{cell}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    )
  }
  if (type === 'progress') {
    const rows: any[] = Array.isArray(data) ? data : []; const color = config.color || '#0747bd'
    const lblColor2 = config.labelColor || '#6b7280'
    const lblBold2  = config.labelBold  ? 700 : 400
    const lblSize2  = config.labelSize  || 12
    const valColor2 = config.valueColor2 || '#374151'
    const valBold2  = config.valueBold  ? 700 : 400
    const valSize2  = config.valueSize  || 12
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 80, color: lblColor2, fontWeight: lblBold2, fontSize: lblSize2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0 }}>{r.label}</span>
            <div style={{ flex: 1, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${r.pct}%`, height: '100%', background: color, borderRadius: 3 }} />
            </div>
            <span style={{ width: 44, textAlign: 'right', color: valColor2, fontWeight: valBold2, fontSize: valSize2, fontVariantNumeric: 'tabular-nums' }}>{fmtNum(r.val, config)}</span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'trend') {
    const rows: any[] = Array.isArray(data) ? data : []; const color = config.color || '#0747bd'
    const maxVal = Math.max(...rows.map(r => r.val || 0), 1)
    const lblColor3 = config.labelColor || '#6b7280'
    const lblBold3  = config.labelBold  ? 700 : 400
    const lblSize3  = config.labelSize  || 12
    const valColor3 = config.valueColor2 || '#0d1a3a'
    const valBold3  = config.valueBold  ? 700 : 400
    const valSize3  = config.valueSize  || 12
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: i < rows.length - 1 ? '1px solid #f3f4f6' : 'none', cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: color, flexShrink: 0 }} />
            <span style={{ flex: 1, color: lblColor3, fontWeight: lblBold3, fontSize: lblSize3 }}>{r.label}</span>
            <div style={{ width: 60, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden', flexShrink: 0 }}>
              <div style={{ width: `${Math.max(2, Math.round((r.val / maxVal) * 100))}%`, height: '100%', background: color, borderRadius: 3 }} />
            </div>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: valColor3, fontWeight: valBold3, fontSize: valSize3, minWidth: 48, textAlign: 'right' }}>
              {fmtNum(r.val, config)}
            </span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'number') {
    const d: any = data || {}
    const val = d.value ?? null
    const labelText = d.label ?? ''
    const prefix  = d.prefix  != null ? String(d.prefix)  : (config.prefix  || '')
    const suffix  = d.suffix  != null ? String(d.suffix)  : (config.suffix  || '')
    const strVal  = String(val)
    const isNumeric = val !== null && val !== undefined && /^-?[\d.,]+$/.test(String(val).trim())
    const valueColor    = config.valueColor    || '#0d1a3a'
    const prefixColor   = config.prefixColor   || valueColor
    const suffixColor   = config.suffixColor   || valueColor
    const subLabelColor = config.subLabelColor || '#9ca3af'
    const titleAlign    = config.titleAlign    || 'left'
    const subLabelAlign = config.subLabelAlign || 'left'
    const subLabelBold  = config.subLabelBold  || false
    const numContent = (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: config.valueFontSize ?? 36, fontWeight: 800, lineHeight: 1, textAlign: titleAlign as any }}>
          {prefix && <span style={{ color: prefixColor, fontSize: (config.valueFontSize ?? 36) * 0.6 }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{val === null || val === undefined ? '--' : isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor, fontSize: (config.valueFontSize ?? 36) * 0.6 }}>{suffix}</span>}
        </div>
        {labelText && <div style={{ marginTop: 6, fontSize: config.subLabelFontSize ?? 11, color: subLabelColor, fontWeight: subLabelBold ? 700 : 400, textAlign: subLabelAlign as any }}>{labelText}</div>}
      </div>
    )
    if (_iconPos === 'top') return <div style={{ display:'flex', flexDirection:'column', gap:8 }}>{iconEl}{numContent}</div>
    return (
      <div style={{ display:'flex', alignItems:'center', gap:12, flexDirection: _iconPos === 'right' ? 'row-reverse' : 'row' }}>
        {iconEl}{numContent}
      </div>
    )
  }
  if (type === 'gauge') {
    const d: any = data || { value: 0, max: 100 }
    const pct = Math.min(100, Math.max(0, (d.value / (d.max || 100)) * 100))
    const color2 = config.color || '#0747bd'
    const r = 60; const cx = 80; const cy = 80
    const toXY = (deg: number, radius: number) => {
      const rad = (deg - 90) * Math.PI / 180
      return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) }
    }
    const startAngle = -135; const endAngle = startAngle + (pct / 100) * 270
    const largeArc = (pct / 100) * 270 > 180 ? 1 : 0
    const s = toXY(startAngle, r); const e = toXY(endAngle, r)
    const sAll = toXY(-135, r); const eAll = toXY(135, r)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <svg width="160" height="118" viewBox="0 0 160 128">
          <path d={`M ${sAll.x} ${sAll.y} A ${r} ${r} 0 1 1 ${eAll.x} ${eAll.y}`} fill="none" stroke="#f3f4f6" strokeWidth="12" strokeLinecap="round" />
          {pct > 0 && <path d={`M ${s.x} ${s.y} A ${r} ${r} 0 ${largeArc} 1 ${e.x} ${e.y}`} fill="none" stroke={color2} strokeWidth="12" strokeLinecap="round" />}
          <text x="80" y="85" textAnchor="middle" fontSize="18" fontWeight="800" fill={color2}>{Math.round(d.value)}</text>
          <text x="80" y="100" textAnchor="middle" fontSize="10" fill="#9ca3af">{d.label || ''}</text>
        </svg>
      </div>
    )
  }
  if (type === 'heatmap') {
    const rows2: any[] = Array.isArray(data) ? data : []
    const rowKeys = [...new Set(rows2.map(r => r.row))]
    const colKeys = [...new Set(rows2.map(r => r.col))]
    const maxV = Math.max(...rows2.map(r => r.val), 1)
    const color2 = config.color || '#0747bd'
    const lookup = (row: string, col: string) => rows2.find(r => r.row === row && r.col === col)?.val ?? 0
    const hex2rgb = (hex: string) => { const r2 = parseInt(hex.slice(1,3),16); const g = parseInt(hex.slice(3,5),16); const b = parseInt(hex.slice(5,7),16); return [r2,g,b] }
    const [r2,g,b] = hex2rgb(color2.startsWith('#') ? color2 : '#0747bd')
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 10 }}>
          <thead><tr>
            <th style={{ padding: '2px 6px' }} />
            {colKeys.map(col => <th key={col} style={{ padding: '2px 6px', color: '#6b7280', fontWeight: 500, whiteSpace: 'nowrap' }}>{col}</th>)}
          </tr></thead>
          <tbody>{rowKeys.map(row => (
            <tr key={row}>
              <td style={{ padding: '2px 6px', color: '#6b7280', fontWeight: 500, whiteSpace: 'nowrap' }}>{row}</td>
              {colKeys.map(col => {
                const v = lookup(row, col); const alpha = v / maxV
                return <td key={col} title={`${row} / ${col}: ${v}`}
                  style={{ padding: '4px 8px', textAlign: 'center', background: `rgba(${r2},${g},${b},${alpha.toFixed(2)})`, color: alpha > 0.5 ? '#fff' : '#374151', fontSize: 10 }}>
                  {v || ''}
                </td>
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
    )
  }
  if (type === 'text') {
    const d: any = data || { content: '' }
    // config.staticHtml takes priority over SQL data (for large static HTML stored in config)
    const cfg: any = comp.config || {}
    const html: string = cfg.staticHtml || d.content || ''
    // Full HTML page (has <html> or <!DOCTYPE or <script>) → iframe so scripts execute
    const isFullHtml = /<(!DOCTYPE|html|script)/i.test(html)
    if (isFullHtml) {
      return (
        <iframe
          srcDoc={html}
          style={{ width: '100%', height: '100%', minHeight: 0, border: 'none', display: 'block', flex: 1 }}
          sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          title="html-content"
        />
      )
    }
    return <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.6 }} dangerouslySetInnerHTML={{ __html: html }} />
  }
  if (type === 'tabs') {
    const resolvedParams: Record<string, any> = {}
    for (const p of (dashParams ?? [])) resolvedParams[p.key] = p.value
    return <TabsComp comp={comp} appName={appName ?? ''} dashName={dashName ?? ''} params={resolvedParams} dashParams={dashParams} preloadedCache={preloadedCache} onCacheUpdate={onCacheUpdate} />
  }
  return <div style={{ color: '#9ca3af', fontSize: 12 }}>No data</div>
}

// ── TabsComp — renders a tabs dashboard component ────────────────────────────
function TabsComp({ comp, appName, dashName, dashParams, preloadedCache, onCacheUpdate }: { comp: any; appName: string; dashName?: string; params: Record<string, any>; dashParams?: any[]; preloadedCache?: Record<string, { rows: any[] }> | null; onCacheUpdate?: (data: Record<string, { rows: any[] }>) => void }) {
  const _tabSvc = useAppService()
  const chartRefs = useRef<Record<string, any>>({})
  const [activeTab, setActiveTab] = useState(0)
  const [tabComps, setTabComps] = useState<Record<number, any>>({})
  const [loading, setLoading] = useState<Record<number, boolean>>({})

  const tabItems: { label: string; compType: string; sql: string; staticHtml: string; config: any }[] =
    (comp.config?.tabItems ?? [{ label: 'Tab 1', compType: 'table', sql: '', staticHtml: '', config: {} }])

  const paramsKey = JSON.stringify((dashParams ?? []).map((p: any) => `${p.key}=${p.value}`))
  const firstParamsKey = useRef(paramsKey)           // the filters the default cache belongs to
  const filtered = paramsKey !== firstParamsKey.current
  useEffect(() => { setTabComps({}) }, [paramsKey])

  useEffect(() => {
    const tab = tabItems[activeTab]
    if (!tab || tabComps[activeTab]) return
    if (!tab.sql?.trim()) {
      setTabComps(d => ({ ...d, [activeTab]: {
        id: `${comp.id}_tab_${activeTab}`, type: tab.compType || 'table',
        title: '', sql: '', config: tab.config || {}, data: parseCompData(tab.compType || 'table', []), loading: false
      }}))
      return
    }
    const bindParams: Record<string, any> = {}
    for (const p of (dashParams ?? [])) { bindParams[p.key] = p.value }
    const tabKey = _safeName(`${comp.title || comp.id}_tab_${tab.label || activeTab}`)

    const applyRows = (rows: any[]) => setTabComps(d => ({ ...d, [activeTab]: {
      id: `${comp.id}_tab_${activeTab}`, type: tab.compType || 'table',
      title: '', sql: tab.sql,
      config: Object.keys(tab.config || {}).length ? tab.config : comp.config || {},
      data: parseCompData(tab.compType || 'table', rows), loading: false
    }}))

    const fetchAndSave = () => {
      setLoading(l => ({ ...l, [activeTab]: true }))
      runDashboardQuery(appName, tab.sql, withAppVars(tab.sql, bindParams, (_tabSvc as any)?.variables))
        .then(res => {
          if (res.data?.status === false) {
            setTabComps(d => ({ ...d, [activeTab]: {
              id: `${comp.id}_tab_${activeTab}`, type: 'text', title: '', sql: '', config: {},
              data: { content: `<p style="color:#ef4444;font-size:12px;padding:8px">${String(res.data.message || 'Query error').replace(/</g, '&lt;')}</p>` }, loading: false
            }}))
            return
          }
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          applyRows(rows)
          // Save into dashboard cache — default filters only (filtered results must not be cached)
          if (dashName && appName && !filtered) {
            setDashCache(appName, dashName, tabKey, rows).catch(() => {})
            onCacheUpdate?.({ [tabKey]: { rows } })
          }
        })
        .catch(() => setTabComps(d => ({ ...d, [activeTab]: {
          id: `${comp.id}_tab_${activeTab}`, type: 'text', title: '', sql: '', config: {},
          data: { content: '<p style="color:#ef4444;font-size:12px;padding:8px">Query failed</p>' }, loading: false
        }})))
        .finally(() => setLoading(l => ({ ...l, [activeTab]: false })))
    }

    // Wait for preloadedCache to load (runAll async) before deciding to fetch
    // If preloadedCache is null, it means runAll hasn't completed yet — skip for now
    // When preloadedCache becomes available, useEffect re-runs (!! dependency)
    // filters changed → the cached rows are the default view: query instead
    if (filtered) { fetchAndSave(); return }
    // no cache given (a Tabs widget inside a container) → just query
    if (preloadedCache === undefined) { fetchAndSave(); return }
    if (preloadedCache === null) {
      // Cache not yet loaded — will retry when preloadedCache arrives
      return
    }
    // Check preloaded cache
    const cachedRows = preloadedCache[tabKey]?.rows
    if (cachedRows) {
      applyRows(cachedRows)
      setLoading(l => ({ ...l, [activeTab]: false }))
    } else {
      fetchAndSave()
    }
  // preloadedCache in deps — re-check cache when it becomes available after runAll
  }, [activeTab, paramsKey, JSON.stringify(tabItems.map(t => t.sql + t.compType)), !!preloadedCache])

  const activeComp = tabComps[activeTab]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e5e8f0', marginBottom: 8, flexShrink: 0 }}>
        {tabItems.map((tab, i) => (
          <button key={i} onClick={() => setActiveTab(i)}
            style={{ padding: '6px 16px', fontSize: 13, border: 'none', borderBottom: activeTab===i ? '2px solid #0747bd' : '2px solid transparent', marginBottom: -2,
              background: 'none', cursor: 'pointer', fontWeight: activeTab===i ? 600 : 400,
              color: activeTab===i ? '#0747bd' : '#6b7280', borderRadius: '4px 4px 0 0' }}>
            {tab.label || `Tab ${i+1}`}
          </button>
        ))}
        {activeComp?.type === 'table' && (
          <button onClick={() => void exportTableToExcel((activeComp.data as any)?.rawRows, `${comp.title || 'Data'} - ${tabItems[activeTab]?.label || `Tab ${activeTab + 1}`}`)}
            title="Export this tab to Excel"
            style={{ marginLeft: 'auto', alignSelf: 'center', border: 'none', background: 'transparent', cursor: 'pointer', padding: '2px 6px', borderRadius: 5, display: 'flex', alignItems: 'center' }}>
            <ExcelIcon color="#6b7280" />
          </button>
        )}
      </div>
      {/* Tab content — renders as a full CompBody */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        {loading[activeTab] ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af', fontSize: 13 }}>Loading...</div>
        ) : activeComp ? (
          <CompBody comp={activeComp as Component} chartRefs={chartRefs} appName={appName} dashParams={dashParams} />
        ) : (
          <div style={{ color: '#9ca3af', fontSize: 12, padding: 8 }}>No data</div>
        )}
      </div>
    </div>
  )
}