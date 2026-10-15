// ReportViewer.tsx — css-app port of ExcelViewer architecture
// Mirrors: EnhancedExcelViewer + Header + TableHeader + TableBody + StatusBar + FilterModal
// Adapted: no antd/formily deps; uses css-app queryData/selectparam APIs

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { BarChart, Bar, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../store/auth'
import { useAppService } from '../services/AppServiceContext'
import { dpdpService } from '../services/DPDPService'
import { htmlToPdf } from '../form/print/printPdf'
import toast from 'react-hot-toast'
import { queryData, selectparam, executeSQL, apiInstance, getFormData } from '../api'
import { ResizableTooltip } from '../form/components/ResizableTooltip'
import { EXPR_BUILTINS } from '../form/service/FormService'

// ── Types ─────────────────────────────────────────────────────────────────────
// Conditional format rule — matches GroupCondFmt from designer
interface CondFmtRule {
  id?: string; condition: string
  foreColor: string; backColor: string
  fontSize: number; bold: boolean; italic: boolean; underline: boolean; indent: number
}

interface ColDef {
  cname: string; caption: string
  dataType?: 'numeric' | 'date' | 'image' | 'string' | 'character'
  colDecimal?: number; colWith?: number
  alignment?: 'left' | 'center' | 'right'
  applyComma?: boolean   // thousands separator for numbers (default true)
  hidden?: boolean; colGroup?: string; colorPick?: string; fontPick?: string | null
  stackCols?: string[]   // other columns shown below this column's value (smaller, grey)
  stackCaption?: boolean // CARD view, Next line: stacked values show their column caption ("Voucher Date: 04-10-2026")
  stackInline?: boolean  // stacked values on the same line as the value (default: next line)
  stackSep?: string      // split this column's value at this separator: first part main, the rest stacked below
  displayToatl?: boolean; runningTotal?: boolean
  condFormat?: CondFmtRule[]   // new full format from designer
  isManual?: boolean; colexpression?: string
  // interaction flags (new)
  allowSort?: boolean; allowFilter?: boolean; allowResize?: boolean; colAction?: string; noRepeat?: boolean; zeroOff?: boolean
  toolTip?: boolean; tooltipValue?: string; tooltipSql?: string
  // Tooltip stored by designer: expression=null→disabled, expression=string→enabled+value, colConditional=sql
  expression?: string | null; colConditional?: string | null
  editableCell?: boolean; cellEnterAction?: string; decimal?: number
  cellEditMode?: 'input' | 'select'; cellListType?: 'sql' | 'list'; cellSql?: string; cellList?: string
  colLink?: {
    lname: string; lcolName: string; ltype: string; lstrName: string
    lcate: string; popUp: boolean; refOnClose: boolean; isdynamic: boolean
    openType?: 'Popup' | 'Tab' | 'DrillDown'
    popupWidth?: number; popupHeight?: number
    mapFields: { lpname: string; lvalue?: string; lcol?: string }[]
  }
}
interface ParamDef {
  paramName: string; paramCaption: string; paramDataType: string
  paramModeOfEntry: 'Input' | 'Select' | 'MutiSelect' | 'Button'
  paramDefaultValue: string; paramWith: number; paramDecimal: number
  paramHidden: boolean; paramExpression: string
  listType: 'sql' | 'list'; paramSql: string; paramList: string
  paramButtonAction?: string
  paramButtonBg?: string
  paramButtonRules?: { condition: string; bg?: string; color?: string }[]   // first true rule sets the button colours
  paramButtonColor?: string
}
interface ExtraFooterItem { id: string; column: string; formula: string }
interface ExtraFooterRow  { id: string; caption: string; captionCol: string; items: ExtraFooterItem[] }
interface GroupDef { groupName: string; displayCol?: string; footerName?: string; footerCol?: string; showCount?: 'header' | 'footer' | 'both'; totalIn?: 'header' | 'footer' | 'both'; extraFooter?: boolean; extraFooterRows?: ExtraFooterRow[]; noRepeat?: boolean; defaultCollapse?: boolean }
interface ReportData {
  iviewId?: number; rname: string; rcaption: string; sqlData: string
  grandTotal: boolean; rowHeight?: number
  column: ColDef[]; paramData: ParamDef[]; groups: GroupDef[]
  summary?: SummaryRowDef[]   // Summary tab — rows under the Grand Total
  summaryColor?: string
  actions?: any[]   // ReportAction[]
  tasks?: { key: string; caption: string; type: 'Group' | 'Task'; group?: string; action?: string }[]
  title1: string; title2: string; title3: string; hiddenCBox?: boolean
  exportExcel?: boolean   // show Excel export button (default false)
  exportMenu?: boolean    // Export ▾ menu: Excel, CSV, PDF, JSON, XML, Image (default false)
  viewToggleHidden?: boolean       // hide the ☰ Table / ⊞ Cards button (default true)
  tableCardView?: 'table' | 'card' // opens as Table or Cards (default table)
  cardsPerRow?: number             // Card view on desktop: cards in one row (default 1; phones always 1)
  cardHideEmpty?: boolean          // Card view: leave out a field whose value is empty / null (default true)
  cardRowNo?: boolean              // Card view: row number in the card's corner (default false)
  cardCollapse?: 'none' | 'expanded' | 'collapsed'  // Card view: ▾/▸ per card; collapsed = first line only
  cardCollapseRow?: boolean        // ▾/▸ opens / closes all cards of that row together (default false)
  showColumn?: boolean    // show column visibility panel (default false)
  autoFitColumn?: boolean // auto-fit columns on first run (default true)
  /** First N columns exposed as param1…paramN in task/action scripts (0 = none) */
  paramColumn?: 0 | 1 | 2 | 3 | 4
  /** Enable pagination */
  pagination?: boolean
  /** Rows per page for pagination (default 20) */
  perPageCount?: 10 | 20 | 50 | 100
  /** Re-call SQL on every page change — server-side paging via :offset/:limit params */
  eachPageCall?: boolean
  /** Show dynamic grouping panel button in toolbar */
  grouping?: boolean; print?: boolean
  /** Show report params inline in header bar instead of popup modal */
  paraminheader?: boolean
  paramApplyHidden?: boolean   // Param In Header: no Apply button (runs on change)
  /** Label layout in header: 'left' (label left of input) or 'top' (label above input) */
  paramheaderlayout?: 'left' | 'top'
}

// ── Formatters ────────────────────────────────────────────────────────────────
function formatValue(v: any, col: ColDef): string {
  if (v === null || v === undefined || v === '') return ''
  const dt = col.dataType ?? 'string'
  if (dt === 'image') return ''  // image cells render <img> directly, not text
  if (dt === 'numeric' || dt === 'character' && typeof v === 'number') {
    const n = typeof v === 'number' ? v : parseFloat(v)
    if (!isNaN(n)) {
      if (n === 0 && col.zeroOff) return ''   // Zero Off — hide zero values
      return n.toLocaleString('en-IN', { minimumFractionDigits: col.colDecimal ?? 0, maximumFractionDigits: col.colDecimal ?? 2, useGrouping: col.applyComma !== false })
    }
    return String(v)
  }
  if (dt === 'date') {
    try {
      let d: Date
      if (v instanceof Date) d = v
      else { d = new Date(v); if (isNaN(d.getTime()) && String(v).includes('/')) { const [a,b,c] = String(v).split('/'); d = new Date(`${c}-${b}-${a}`) } }
      if (!isNaN(d.getTime())) return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`
    } catch {}
    return String(v)
  }
  return String(v)
}

function parseNum(v: any): number {
  if (typeof v === 'number') return v
  const n = parseFloat(String(v ?? '').replace(/[,\s]/g, ''))
  return isNaN(n) ? 0 : n
}

// Evaluate a column value for a row — uses colexpression if set, else raw field
function evalColVal(c: { cname: string; colexpression?: string }, r: any): number {
  if (c.colexpression?.trim()) {
    try {
      const keys = Object.keys(r).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
      // eslint-disable-next-line no-new-func
      return parseNum(new Function(...keys, `"use strict"; return (${c.colexpression})`)(...keys.map(k => r[k])))
    } catch { return 0 }
  }
  return parseNum(r[c.cname])
}

// Normalise a condFormat rule — handles both old format (fontBold/fontItalic/fontUnderline/colorPick)
// and new format (bold/italic/underline/foreColor/backColor) from designer
function normCondFmt(r: any): CondFmtRule {
  return {
    id:        r.id ?? '',
    condition: r.condition ?? '',
    foreColor: r.foreColor ?? r.colorPick ?? '#000000',
    backColor: r.backColor ?? '#ffffff',
    fontSize:  r.fontSize  ?? 0,
    bold:      r.bold      ?? r.fontBold      ?? false,
    italic:    r.italic    ?? r.fontItalic    ?? false,
    underline: r.underline ?? r.fontUnderline ?? false,
    indent:    r.indent    ?? 0,
  }
}

function evalCondFmt(col: ColDef, row: any): React.CSSProperties {
  if (!col.condFormat?.length) return {}
  for (const rawRule of col.condFormat) {
    try {
      const rule = normCondFmt(rawRule)

      // Single-pass regex: match string literals OR bare identifiers.
      // String literals are matched first (left-to-right alternation) → kept as-is.
      // Bare identifiers are replaced with row["name"].
      // This avoids any placeholder approach that could corrupt the identifiers inside placeholders.
      const SKIP = ['true','false','null','undefined','NaN','Infinity','row']
      const expr = rule.condition.replace(
        /'[^']*'|"[^"]*"|\b([A-Za-z_][A-Za-z0-9_]*)\b/g,
        (match: string, ident: string | undefined) => {
          if (ident === undefined) return match   // string literal — leave untouched
          return SKIP.includes(ident) ? ident : `row["${ident}"]`
        }
      )

      const ok = new Function('row', `"use strict"; try { return !!(${expr}) } catch(e){ return false }`)(row)

      if (ok) return {
        color:           rule.foreColor && rule.foreColor !== '#000000' ? rule.foreColor : undefined,
        backgroundColor: rule.backColor && rule.backColor !== '#ffffff' ? rule.backColor : undefined,
        fontWeight:      rule.bold      ? 'bold'      : undefined,
        fontStyle:       rule.italic    ? 'italic'    : undefined,
        textDecoration:  rule.underline ? 'underline' : undefined,
        fontSize:        rule.fontSize  ? rule.fontSize + 'px' : undefined,
        paddingLeft:     rule.indent    ? rule.indent * 12 + 'px' : undefined,
      }
    } catch { /* ignore bad expressions */ }
  }
  return {}
}

// ── Group footer (subtotal label + Extra Footer formulas) — shared by Table print and Card print ──
function groupFooterLabel(row: any): string {
  const grows: any[] = row.rows ?? row.__rows ?? []
  const showCnt = row.showCount === 'footer' || row.showCount === 'both' || !row.showCount
  const fn = String(row.footerName ?? '').trim()
  if (!fn) return showCnt ? `Subtotal (${grows.length})` : 'Subtotal'
  return fn.replace('{count}', showCnt ? String(grows.length) : '')
    .replace(/\{([^}]+)\}/g, (_: string, col: string) => col === row.groupColumn ? String(row.groupValue ?? '') : String(grows[0]?.[col] ?? ''))
    .trim()
}
function groupExtraFooter(row: any, visCols: ColDef[], allCols: ColDef[]): { efr: any; vals: Record<string, number> }[] {
  if (!row.extraFooter) return []
  const grows: any[] = row.rows ?? row.__rows ?? []
  const sumOf = (c: ColDef, useEval: boolean) => c.noRepeat
    ? (grows.length ? ((useEval ? evalColVal(c, grows[0]) : parseNum(grows[0][c.cname])) || 0) : 0)
    : grows.reduce((t: number, r: any) => t + ((useEval ? evalColVal(c, r) : parseNum(r[c.cname])) || 0), 0)
  const base: Record<string, number> = {}
  allCols.forEach(c => { if (c.dataType === 'numeric') base[c.cname] = sumOf(c, false) })
  visCols.forEach(c => { if (c.dataType === 'numeric') base[c.cname] = sumOf(c, true) })
  const prev: Record<string, number>[] = []
  return (row.extraFooterRows ?? []).map((efr: any) => {
    const scope: Record<string, number> = { ...base, count: grows.length }
    prev.forEach((pr, pi) => Object.entries(pr).forEach(([k, v]) => { scope[`et${pi + 1}${k}`] = v }))
    const vals: Record<string, number> = {}
    ;(efr.items ?? []).forEach((it: any) => {
      if (!it.column || !it.formula) return
      try {
        const ks = Object.keys(scope)
        const v = new Function(...ks, `"use strict";return (${it.formula})`)(...ks.map(k => scope[k]))
        if (typeof v === 'number' && isFinite(v)) vals[it.column] = v
      } catch { /* bad formula */ }
    })
    prev.push(vals)
    return { efr, vals }
  })
}

// ── Report Summary (css-dev "Summary" tab) — rows shown under the Grand Total ──────────
// report.summary = [{ id, cells: { <cname>: '<formula>' } }]. Formula per cell:
//   "Opening"                         → text
//   total(debit) / sum / avg / min / max / first / last (col)   → over the report rows
//   debit                             → Σ debit (same as total(debit)), count → number of rows
//   getRow(0,'OPBAL')                 → a value of data row 0 (any SQL column, hidden too)
//   f1.debit + f2.debit               → summary row 1 / 2 results (earlier cells of the current row too)
//   if(cond, a, b) · abs() · round(v, d) · nz(v) · Math.* · report params / app variables by name
export interface SummaryRowDef { id?: string; cells?: Record<string, string>; color?: string; bold?: boolean; position?: 'header' | 'footer' }
const SUM_AGG = ['total', 'sum', 'avg', 'min', 'max', 'first', 'last']
function prepSummaryFormula(f: string): string {
  // touch only the parts outside quotes: if( → iif(   total(debit) → total('debit')
  return f.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => i % 2 ? part : part
    .replace(/\bif\s*\(/g, 'iif(')
    .replace(new RegExp(`\\b(${SUM_AGG.join('|')})\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)`, 'g'), "$1('$2')")).join('')
}
function computeSummary(defs: SummaryRowDef[] | undefined, data: any[], visCols: ColDef[], allCols: ColDef[], vars: Record<string, any> = {}): Record<string, any>[] {
  const rows = (Array.isArray(defs) ? defs : []).filter(d => d && d.cells && Object.values(d.cells).some(v => String(v ?? '').trim()))
  if (!rows.length) return []
  const colMap = new Map<string, ColDef>()
  allCols.forEach(c => colMap.set(c.cname.toLowerCase(), c)); visCols.forEach(c => colMap.set(c.cname.toLowerCase(), c))
  const getCI = (r: any, k: string) => { if (!r) return undefined; if (k in r) return r[k]; const kk = Object.keys(r).find(x => x.toLowerCase() === String(k).toLowerCase()); return kk === undefined ? undefined : r[kk] }
  const valOf = (r: any, name: string) => { const c = colMap.get(String(name).toLowerCase()); return c?.colexpression?.trim() ? evalColVal(c, r) : parseNum(getCI(r, name)) }
  const vals = (name: string) => data.map(r => valOf(r, name))
  const fns: Record<string, any> = {
    iif: (c: any, a: any, b: any) => (c ? a : b),
    abs: (v: any) => Math.abs(parseNum(v)),
    round: (v: any, d = 0) => { const m = 10 ** d; return Math.round(parseNum(v) * m) / m },
    nz: (v: any, d: any = 0) => (v === null || v === undefined || v === '' || Number.isNaN(v) ? d : v),
    total: (n: string) => vals(n).reduce((a, b) => a + b, 0),
    sum:   (n: string) => vals(n).reduce((a, b) => a + b, 0),
    avg:   (n: string) => data.length ? vals(n).reduce((a, b) => a + b, 0) / data.length : 0,
    min:   (n: any, ...more: any[]) => more.length || typeof n === 'number' ? Math.min(parseNum(n), ...more.map(parseNum)) : (data.length ? Math.min(...vals(n)) : 0),
    max:   (n: any, ...more: any[]) => more.length || typeof n === 'number' ? Math.max(parseNum(n), ...more.map(parseNum)) : (data.length ? Math.max(...vals(n)) : 0),
    first: (n: string) => (data.length ? getCI(data[0], n) : ''),
    last:  (n: string) => (data.length ? getCI(data[data.length - 1], n) : ''),
    getRow: (i: number, n: string) => { const v = getCI(data[Number(i) || 0], n); const x = parseFloat(String(v ?? '').replace(/,/g, '')); return v !== null && v !== undefined && v !== '' && !isNaN(x) && /^-?[\d,.\s]+$/.test(String(v)) ? x : (v ?? 0) },
  }
  const okId = (k: string) => /^[A-Za-z_$][\w$]*$/.test(k) && !['if', 'in', 'do', 'for', 'new', 'var', 'let', 'try', 'case', 'else', 'this', 'void', 'with', 'enum', 'class', 'const', 'while', 'break', 'catch', 'throw', 'yield', 'super', 'delete', 'export', 'import', 'return', 'switch', 'typeof', 'default', 'finally', 'extends', 'function', 'continue', 'debugger', 'instanceof', 'eval', 'arguments', 'null', 'true', 'false'].includes(k)
  const base: Record<string, any> = {}
  Object.entries(vars ?? {}).forEach(([k, v]) => { if (okId(k)) base[k] = v && typeof v === 'object' && 'value' in v ? v.value : v })
  allCols.forEach(c => { if (c.dataType === 'numeric' && okId(c.cname)) base[c.cname] = fns.total(c.cname) })
  visCols.forEach(c => { if (c.dataType === 'numeric' && okId(c.cname)) base[c.cname] = fns.total(c.cname) })
  base.count = data.length
  const out: Record<string, any>[] = []
  rows.forEach((d, ri) => {
    const res: Record<string, any> = {}
    Object.defineProperty(res, '__style', { value: { color: d.color || '', bold: !!d.bold, pos: d.position === 'header' ? 'header' : 'footer' }, enumerable: false })
    out.push(res)
    const scope: Record<string, any> = { ...base, ...fns, Math }
    out.forEach((o, oi) => { scope[`f${oi + 1}`] = o })
    for (const [cname, raw] of Object.entries(d.cells ?? {})) {
      const f = String(raw ?? '').trim(); if (!f) continue
      try {
        const ks = Object.keys(scope)
        // eslint-disable-next-line no-new-func
        const v = new Function(...ks, `"use strict";return (${prepSummaryFormula(f)})`)(...ks.map(k => scope[k]))
        res[cname] = typeof v === 'number' && !isFinite(v) ? '' : v
      } catch (e) { console.warn(`[Report Summary] row ${ri + 1} ${cname}: ${f}`, e); res[cname] = '' }
    }
  })
  return out
}
/** Summary row placed at the top (Position = Header) — default is the footer */
const isHeadSum = (sv: any) => sv?.__style?.pos === 'header'
/** text of a summary cell — numbers in the column's number format */
function summaryCellText(v: any, c: ColDef): string {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'number') return formatValue(v, { ...c, dataType: 'numeric' as const, zeroOff: false, colDecimal: c.dataType === 'numeric' ? c.colDecimal : (c.colDecimal ?? 2) })
  return String(v)
}

// ── {token} values for link Map Fields: report params / action variables first, then application variables ──
// Case-insensitive keys; a select value object { value, label } gives its value; null / '' falls through to the next source.
// A value that is ONE token ("{edate}") keeps the raw value (number / date …); mixed text gets the string form.
function linkTokenValue(key: string, sources: (Record<string, any> | undefined | null)[]): any {
  const lo = key.toLowerCase()
  for (const src of sources) {
    if (!src) continue
    let v = src[key]
    if (v === undefined) { const k2 = Object.keys(src).find(x => x.toLowerCase() === lo); if (k2 !== undefined) v = src[k2] }
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && 'value' in v) v = (v as any).value
    if (typeof v === 'function') continue
    if (v !== undefined && v !== null && v !== '') return v
  }
  return undefined
}
function resolveLinkValue(lvalue: any, sources: (Record<string, any> | undefined | null)[]): any {
  if (typeof lvalue !== 'string' || !lvalue.includes('{')) return lvalue
  const one = lvalue.trim().match(/^\{(\w+)\}$/)
  if (one) { const v = linkTokenValue(one[1], sources); return v === undefined ? lvalue : v }
  return lvalue.replace(/\{(\w+)\}/g, (m: string, k: string) => { const v = linkTokenValue(k, sources); return v === undefined ? m : String(v instanceof Date ? v.toISOString().slice(0, 10) : v) })
}

// ── Grouping util ─────────────────────────────────────────────────────────────
function buildGroupRows(sorted: any[], groups: GroupDef[], collapsed: Set<string>): any[] {
  if (!groups.length) return sorted.map((r, i) => ({ ...r, __isDataRow: true, __originalIndex: i }))
  const idx = new Map(sorted.map((r, i) => [r, i]))
  const build = (rows: any[], level = 0, pKey = ''): any[] => {
    if (level >= groups.length) return rows.map(r => ({ ...r, __isDataRow: true, __originalIndex: idx.get(r) ?? -1 }))
    const gcol = groups[level].groupName
    const dcol = groups[level].displayCol  // Show In Group column
    const map = new Map<string, any[]>()
    rows.forEach(r => { const k = r[gcol] ?? 'EMPTY'; if (!map.has(k)) map.set(k, []); map.get(k)!.push(r) })
    const result: any[] = []
    map.forEach((grows, gvalue) => {
      const gKey = `${pKey}|${gcol}:${gvalue}`
      // labelCol = column POSITION where the header label is rendered.
      // Text is always groupValue — displayCol only controls WHERE it appears.
      const labelCol = (dcol && dcol.trim()) ? dcol : gcol
      const showCount = groups[level].showCount ?? 'both'
      const totalIn   = groups[level].totalIn   ?? 'footer'
      const extraFooter     = groups[level].extraFooter     ?? false
      const extraFooterRows = groups[level].extraFooterRows ?? []
      result.push({ __group: true, level, groupKey: gKey, groupColumn: gcol, labelCol, groupValue: gvalue, showCount, totalIn, rows: grows })
      if (!collapsed.has(gKey)) result.push(...build(grows, level + 1, gKey))
      result.push({ __groupTotal: true, level, groupKey: gKey, groupColumn: gcol, groupValue: gvalue, footerName: groups[level].footerName ?? '', footerCol: groups[level].footerCol ?? '', showCount, totalIn, extraFooter, extraFooterRows, rows: grows })
    })
    return result
  }
  return build(sorted)
}

// ── Excel export — UTF-8 BOM TSV saved as .xls (opens natively in Excel) ─────
// No external lib needed: Excel recognises BOM+TSV with the .xls extension.
// ── Styled print preview (matches Excel export layout) ───────────────────────
// Pivot "Split": a row whose split fields hold "A|B|C" becomes one row per part (parts paired by position;
// a field with fewer parts → empty in the extra rows; a single value is repeated)
function pvSplitRows(rows: any[], split?: Record<string, string>): any[] {
  const keys = Object.entries(split ?? {}).filter(([, d]) => !!d)
  if (!keys.length) return rows
  return rows.flatMap(r => {
    const parts = keys.map(([k, d]) => { const v = r[k]; return v === null || v === undefined || v === '' ? null : String(v).split(d).map(x => x.trim()) })
    const n = Math.max(1, ...parts.map(p => p?.length ?? 1))
    if (n === 1) return [r]
    return Array.from({ length: n }, (_, i) => {
      const o = { ...r }
      keys.forEach(([k], j) => { const p = parts[j]; o[k] = p === null ? null : p.length === 1 ? p[0] : (p[i] ?? null) })
      return o
    })
  })
}

// full-size image popup (card / table image cells): click or Esc closes
function showImagePopup(src: string) {
  if (!src) return
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.82);z-index:99999;display:flex;align-items:center;justify-content:center;cursor:zoom-out'
  const img = document.createElement('img')
  img.src = src
  img.style.cssText = 'max-width:92vw;max-height:90vh;object-fit:contain;border-radius:6px;box-shadow:0 8px 40px rgba(0,0,0,.6);background:#fff'
  overlay.appendChild(img)
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey) }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
  overlay.addEventListener('click', close)
  document.addEventListener('keydown', onKey)
  document.body.appendChild(overlay)
}

function printReport(
  data: any[], allCols: ColDef[],
  report: any, themeColor: string, groupedRows?: any[], groups?: any[],
  resolveStr?: (s: string) => string, allReportCols?: ColDef[]
): string {
  const cols = allCols  // include all columns (images rendered as <img>)
  const hiddenCols: ColDef[] = (allReportCols ?? []).filter(c => c.hidden && c.dataType === 'numeric')
  const tc   = themeColor
  const lighten = (hex: string, f: number) => {
    const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16)
    return `rgb(${Math.round(r+(255-r)*f)},${Math.round(g+(255-g)*f)},${Math.round(b+(255-b)*f)})`
  }
  // Format a number with column's decimal places
  const fmtNum = (v: number, c: ColDef) => {
    const dec = c.colDecimal ?? (c as any).decimal ?? 2
    return v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: c.applyComma !== false })
  }

  // Use module-level evalColVal which handles colexpression correctly
  const colSum = (c: ColDef, rows: any[]) => rows.reduce((s: number, r: any) => s + (evalColVal(c, r) || 0), 0)
  const thL1 = lighten(tc, 0.85), thL2 = lighten(tc, 0.65)

  // Build titles
  const titles: string[] = [
    report?.rcaption ?? report?.rname ?? '',
    ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map((t: string) => resolveStr ? resolveStr(t) : t),
  ].filter(Boolean)

  // Column groups
  const hasGroups = cols.some(c => c.colGroup)
  const groupMap = new Map<string, number[]>()
  cols.forEach((c, ci) => { if (c.colGroup) { if (!groupMap.has(c.colGroup)) groupMap.set(c.colGroup, []); groupMap.get(c.colGroup)!.push(ci) } })

  let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${titles[0] ?? 'Report'}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Calibri,Arial,sans-serif;font-size:11px;color:#222;padding:10px}
  table{border-collapse:collapse;width:100%}
  th,td{border:1px solid #e0e0e0;padding:5px 8px;vertical-align:middle}
  td{white-space:pre-wrap;tab-size:13em;font-variant-numeric:tabular-nums}  /* keep chr(9) tabs as on screen */
  .t0{background:${tc};color:#fff;font-size:14px;font-weight:bold;text-align:center;border:1px solid #fff}
  .ts{background:${thL1};color:${tc};font-size:11px;text-align:center;border:1px solid ${tc}}
  .gh{background:${tc};color:#fff;font-weight:bold;text-align:center;border:1px solid #fff}
  .g0{background:${tc};color:#fff;font-weight:bold;border:1px solid #fff}
  .g0-num{background:${tc};color:#fff;font-weight:bold;text-align:right;border:1px solid #fff}
  .g1{background:${thL2};color:${tc};font-weight:bold;border:1px solid ${tc}}
  .g1-num{background:${thL2};color:${tc};font-weight:bold;text-align:right;border:1px solid ${tc}}
  .sub{color:${tc};font-weight:bold;font-style:italic;border-bottom:1px solid ${tc}33}
  .sub-n{color:${tc};font-weight:bold;text-align:right;border-bottom:1px solid ${tc}33}
  .efr{color:${tc};font-style:italic;border-bottom:1px solid ${tc}22}
  .efr-n{color:${tc};font-style:italic;text-align:right;border-bottom:1px solid ${tc}22}
  .tot{background:${tc};color:#fff;font-weight:bold;font-style:italic;border:1px solid #fff}
  .tot-n{background:${tc};color:#fff;font-weight:bold;text-align:right;border:1px solid #fff}
  .dr{text-align:right}
  .stk{display:block;font-size:.92em;color:#374151;line-height:1.25;margin-top:1px}
  .stk.sps{padding-left:2ch}
  .stk.stki{display:inline;margin-left:8px;padding-left:0}
  .even{background:#fff}.odd{background:#faf9f8}
  .rwrap{width:100%;overflow:auto;-webkit-overflow-scrolling:touch}
  @media print{body{padding:0}button{display:none}}
</style></head><body>
<div class="rwrap"><table>`

  // Title rows
  titles.forEach((t, ti) => {
    html += `<tr><td colspan="${cols.length}" class="${ti===0?'t0':'ts'}">${t}</td></tr>`
  })

  // Column group header row
  if (hasGroups) {
    html += '<tr>'
    cols.forEach((c, ci) => {
      if (!c.colGroup) { html += `<th class="gh" rowspan="2">${c.caption||c.cname}</th>`; return }
      const idxs = groupMap.get(c.colGroup)!
      if (idxs[0] === ci) html += `<th class="gh" colspan="${idxs.length}">${c.colGroup}</th>`
    })
    html += '</tr><tr>'
    cols.forEach(c => { if (c.colGroup) html += `<th class="gh">${c.caption||c.cname}</th>` })
    html += '</tr>'
  } else {
    html += '<tr>' + cols.map(c => `<th class="gh">${c.caption||c.cname}</th>`).join('') + '</tr>'
  }
  // Report Summary rows (Summary tab) — Position = Header: first, above the data rows
  const sumVals: Record<string, any>[] = report?.__summaryVals ?? computeSummary(report?.summary, data, cols, allReportCols ?? cols)
  const sumCol = report?.summaryColor || '#8b1a1a'
  const sumRowHtml = (sv: any) => '<tr>' + cols.map(c => {
    const v = sv[c.cname]
    const right = typeof v === 'number' || c.dataType === 'numeric'
    return `<td style="color:${sv.__style?.color || sumCol};${sv.__style?.bold ? 'font-weight:700;' : ''}background:#fff;text-align:${right ? 'right' : 'left'};font-variant-numeric:tabular-nums">${String(summaryCellText(v, c)).replace(/&/g,'&amp;').replace(/</g,'&lt;')}</td>`
  }).join('') + '</tr>'
  sumVals.filter(isHeadSum).forEach(sv => { html += sumRowHtml(sv) })

  // Rows
  // ── Data row renderer — two-pass: collect rows, compute spans, emit HTML ─────
  let globalRi = 0
  // Buffer stores raw rows (objects); HTML emitted in flushDataRowBuffer
  const dataRowBuf: any[] = []
  const dataRowBufMark: boolean[] = []  // true = group boundary AFTER this row

  const renderDataRow = (row: any, _ri: number) => { dataRowBuf.push(row) }

  const emitRow = (row: any, localRi: number, globalRi2: number, spanMap: Map<string,number>) => {
    html += `<tr class="${globalRi2 % 2 === 0 ? 'even' : 'odd'}">`
    cols.forEach(c => {
      const sp = spanMap.get(`${localRi}:${c.cname}`)
      if (sp === 0) return  // covered — skip
      // Compute rowspan BEFORE any early returns
      const rsSpan = (sp !== undefined && sp > 1) ? sp : 1
      const rsAttr = rsSpan > 1 ? ` rowspan="${rsSpan}"` : ''
      if (c.dataType === 'image') {
        const imgPath = String(row[c.cname] ?? '')
        const fullUrl = imgPath ? (imgPath.startsWith('http') ? imgPath : `${window.location.origin}${imgPath}`) : ''
        html += `<td${rsAttr} style="text-align:center;padding:2px;vertical-align:top"><img src="${fullUrl}" style="max-height:60px;max-width:80px;object-fit:contain" onerror="this.style.display='none'" /></td>`
        return
      }
      const rawV = c.colexpression?.trim()
        ? (() => { try { const ks=Object.keys(row).filter(k=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)); return new Function(...ks,`return (${c.colexpression})`)(...ks.map(k=>row[k])) } catch { return row[c.cname] } })()
        : row[c.cname]
      const isNum = c.dataType === 'numeric'
      const numV  = isNum && rawV !== null && rawV !== undefined && rawV !== '' ? parseNum(rawV) : null
      const val   = isNum && numV !== null
        ? fmtNum(numV, c)
        : (rawV === null || rawV === undefined || rawV === '' ? '' : formatValue(rawV, c))
      // Conditional format
      let bg = '', fg = '', bld = '', itl = '', uln = '', fsz = '', ind = ''
      if (c.condFormat?.length) {
        for (const cf of c.condFormat) {
          if (!cf.condition?.trim()) continue
          try {
            const ks=Object.keys(row).filter(k=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
            if (new Function(...ks,`"use strict";return !!(${cf.condition})`)(...ks.map(k=>row[k]))) {
              const rule = normCondFmt(cf)
              if (rule.backColor && rule.backColor !== '#ffffff') bg=`background:${rule.backColor};`
              if (rule.foreColor && rule.foreColor !== '#000000') fg=`color:${rule.foreColor};`
              if (rule.bold)      bld='font-weight:bold;'
              if (rule.italic)    itl='font-style:italic;'
              if (rule.underline) uln='text-decoration:underline;'
              if (rule.fontSize)  fsz=`font-size:${rule.fontSize}px;`
              if (rule.indent)    ind=`padding-left:${rule.indent * 12}px;`
              break
            }
          } catch {}
        }
      }
      // Column colorPick (only if no condFormat override)
      if (!fg && c.colorPick && c.colorPick !== '#000000') fg=`color:${c.colorPick};`
      const style = bg||fg||bld||itl||uln||fsz||ind ? ` style="${bg}${fg}${bld}${itl}${uln}${fsz}${ind}"` : ''
      // Stacked values below the main value — each formatted and styled like its own column
      // (Color, Font Style, conditional formatting), as on screen
      let stackHtml = ''
      let mainHtml: any = val
      if (c.stackSep && val !== '' && String(val).includes(c.stackSep)) {      // Split by: first part main, the rest stacked
        const escT = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const parts = String(val).split(c.stackSep).map(t => t.trim())
        mainHtml = escT(parts[0])
        parts.slice(1).filter(t => t !== '').forEach(t => { stackHtml += `<span class="stk${c.stackInline ? ' stki' : ' sps'}">${escT(t)}</span>` })
      }
      for (const sc of (c.stackCols ?? [])) {
        const sd = (allReportCols ?? []).find(x => x.cname === sc)
        const sv = row[sc]
        if (sv === null || sv === undefined || sv === '') continue
        const txt = sd?.dataType === 'numeric' && Number.isFinite(parseNum(sv)) ? fmtNum(parseNum(sv), sd) : (sd ? formatValue(sv, sd) : String(sv))
        if (String(txt) === '') continue
        const cf: any = sd ? evalCondFmt(sd, row) : {}
        const own = sd?.colorPick && sd.colorPick !== '#000000' ? sd.colorPick : ''
        const st = [
          (cf.color || own) ? `color:${cf.color || own}` : '',
          (cf.fontWeight ?? (sd?.fontPick?.includes('bold') ? 'bold' : '')) ? `font-weight:${cf.fontWeight ?? 'bold'}` : '',
          (cf.fontStyle ?? (sd?.fontPick?.includes('italic') ? 'italic' : '')) ? `font-style:${cf.fontStyle ?? 'italic'}` : '',
          cf.backgroundColor ? `background:${cf.backgroundColor};padding:0 3px;border-radius:3px;display:inline-block` : '',
        ].filter(Boolean).join(';')
        const esc = String(txt).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        const capH = ''   // stacked captions: card view only
        stackHtml += `<span class="stk${c.stackInline ? ' stki' : ''}"${st ? ` style="${st}"` : ''}>${capH}${esc}</span>`
      }
      html += `<td${rsAttr}${style} class="${isNum?'dr':''}">${mainHtml}${stackHtml}</td>`
    })
    html += '</tr>'
  }

  const flushDataRowBuffer = () => {
    if (!dataRowBuf.length) return
    // Build span map from noRepeat columns
    const spanMap = new Map<string,number>()
    cols.filter(c => c.noRepeat).forEach(c => {
      const isNum = c.dataType === 'numeric'
      let start = -1, val = ''
      const flush2 = (end: number) => {
        const cnt = end - start
        if (cnt > 1) {
          spanMap.set(`${start}:${c.cname}`, cnt)
          for (let k = start + 1; k < end; k++) spanMap.set(`${k}:${c.cname}`, 0)
        }
      }
      dataRowBuf.forEach((row, ri) => {
        const rawV = c.colexpression?.trim()
          ? (() => { try { const ks = Object.keys(row).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)); return new Function(...ks, `return (${c.colexpression})`)(...ks.map(k => row[k])) } catch { return row[c.cname] } })()
          : row[c.cname]
        const v = String(rawV ?? '')
        // Numeric header-total columns carry the total on the group's first row and
        // 0/blank on the rest — absorb those zeros so the total spans the whole group
        // (mirrors the on-screen annotatedRows logic).
        const isZero = isNum && start >= 0 && (rawV === null || rawV === undefined || v === '' || parseNum(rawV) === 0)
        if (ri === 0 || dataRowBufMark[ri - 1] || (v !== val && !isZero)) {
          if (start >= 0) flush2(ri); start = ri; val = v
        }
      })
      if (start >= 0) flush2(dataRowBuf.length)
    })
    dataRowBuf.forEach((row, localRi) => emitRow(row, localRi, globalRi + localRi, spanMap))
    globalRi += dataRowBuf.length
    dataRowBuf.length = 0
    dataRowBufMark.length = 0
  }

  let dataRi = 0
  if (groupedRows?.length && groups?.length) {
    // Pre-build group index → data rows map
    const grpDataMap = new Map<number, any[]>()
    {
      const gStack: number[] = []
      groupedRows.forEach((row: any, i: number) => {
        if (row.__group) { gStack.push(i); grpDataMap.set(i, []) }
        else if (row.__isDataRow) gStack.forEach(gi => grpDataMap.get(gi)?.push(row))
        else if (row.__groupTotal) { while (gStack.length && (groupedRows[gStack[gStack.length-1]].level ?? 0) >= (row.level ?? 0)) gStack.pop() }
      })
    }
    groupedRows.forEach((row: any, rowIdx: number) => {
      if (row.__group) {
        if (dataRowBuf.length) dataRowBufMark[dataRowBuf.length - 1] = true  // mark boundary
        flushDataRowBuffer()  // flush noRepeat spans at group boundary
        const srcRows: any[] = row.rows ?? row.__rows ?? grpDataMap.get(rowIdx) ?? []
        const cnt = row.count ?? row.__count ?? srcRows.length ?? 0
        const ti = row.totalIn ?? 'header'
        const numTotals: Record<string,number> = {}
        if (ti === 'header' || ti === 'both') {
          cols.forEach(c => { if(c.displayToatl&&c.dataType==='numeric') numTotals[c.cname]=c.noRepeat?(srcRows.length?evalColVal(c,srcRows[0])||0:0):colSum(c, srcRows) })
        }
        const caption = row.groupCaption ?? (row.groupColumn||'').toUpperCase()
        const gLabel = `${caption}: ${row.groupValue??''} (${cnt})`
        const gCls = row.level===0 ? 'g0' : 'g1'
        const gNumCls = row.level===0 ? 'g0-num' : 'g1-num'
        const firstNumIdx2 = cols.findIndex(c => numTotals[c.cname] !== undefined)
        if (firstNumIdx2 > 0 && Object.keys(numTotals).length) {
          // Label spans up to first numeric col, then values in their positions
          html += '<tr>'
          html += `<td colspan="${firstNumIdx2}" class="${gCls}">${gLabel}</td>`
          cols.slice(firstNumIdx2).forEach(c => {
            if (numTotals[c.cname] !== undefined)
              html += `<td class="${gNumCls}">${fmtNum(numTotals[c.cname], c)}</td>`
            else
              html += `<td class="${gCls}"></td>`
          })
          html += '</tr>'
        } else {
          html += `<tr><td colspan="${cols.length}" class="${gCls}">${gLabel}</td></tr>`
        }
      } else if (row.__isDataRow) {
        renderDataRow(row, dataRi++)
      } else if (row.__groupTotal) {
        if (dataRowBuf.length) dataRowBufMark[dataRowBuf.length - 1] = true
        flushDataRowBuffer()  // flush pending data rows before subtotal/extra footers
        const srcRows2: any[] = row.rows ?? row.__rows ?? []
        const cnt2 = row.count ?? srcRows2.length ?? 0
        const ti2 = row.totalIn ?? 'header'
        if (ti2 !== 'header' && ti2 !== 'none') {
          const subs: Record<string,number> = {}
          cols.forEach(c => { if(c.displayToatl&&c.dataType==='numeric') subs[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):colSum(c, srcRows2) })
          // label column: Footer Column (if set), else the first column; if that column holds a subtotal → first free column
          let lblIdx = row.footerCol ? cols.findIndex(c => c.cname === row.footerCol) : 0
          if (lblIdx < 0) lblIdx = 0
          if (subs[cols[lblIdx]?.cname] !== undefined) { const free = cols.findIndex(c => subs[c.cname] === undefined); if (free >= 0) lblIdx = free }
          const fLabel = groupFooterLabel(row)
          html += '<tr>' + cols.map((c,ci) => {
            if (subs[c.cname]!==undefined) return `<td class="sub-n">${fmtNum(subs[c.cname], c)}</td>`
            if (ci===lblIdx) return `<td class="sub">${fLabel}</td>`
            return '<td class="sub"></td>'
          }).join('') + '</tr>'
        } else if (row.totalIn === 'header') {
          // totals already in the group header — still show the footer caption when one is set
          if (String(row.footerName ?? '').trim()) html += `<tr><td colspan="${cols.length}" class="sub">${groupFooterLabel(row)}</td></tr>`
        }
        // Extra footer rows
        const efRows: any[] = row.extraFooter ? (row.extraFooterRows ?? row.__extraFooterRows ?? []) : []
        if (efRows.length) {
          const colSums: Record<string,number> = {}
          cols.forEach(c => { if(c.displayToatl&&c.dataType==='numeric') colSums[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):colSum(c, srcRows2) })
          // Include hidden numeric cols so formulas like totrecval work even when col is hidden
          hiddenCols.forEach(c => { colSums[c.cname]=c.noRepeat?(srcRows2.length?srcRows2[0][c.cname]||0:0):srcRows2.reduce((s:number,r:any)=>s+(parseNum(r[c.cname])||0),0) })
          const prevResults: Record<string,number>[] = []
          efRows.forEach((efr: any) => {
            const scope: Record<string,number> = { ...colSums, count: cnt2 }
            prevResults.forEach((prev,pi) => Object.entries(prev).forEach(([col,val]) => { scope[`et${pi+1}${col}`]=val as number }))
            const efrVals: Record<string,number> = {}
            ;(efr.items??[]).forEach((it: any) => {
              if(it.column&&it.formula) try {
                const ks=Object.keys(scope); const v=new Function(...ks,`"use strict";return (${it.formula})`)(...ks.map(k=>scope[k]))
                if(typeof v==='number'&&isFinite(v)) efrVals[it.column]=v
              } catch{}
            })
            prevResults.push(efrVals)
            const capIdx = efr.captionCol ? cols.findIndex((c:ColDef)=>c.cname===efr.captionCol) : 0
            html += '<tr>' + cols.map((c,ci) => {
              if(ci===capIdx) return `<td class="efr">${efr.caption||''}</td>`
              if(efrVals[c.cname]!==undefined) return `<td class="efr-n">${fmtNum(efrVals[c.cname], c)}</td>`
              return '<td class="efr"></td>'
            }).join('') + '</tr>'
          })
        }
      }
    })
  } else {
    data.forEach((row, ri) => renderDataRow(row, ri))
  }

  flushDataRowBuffer()  // flush remaining rows
  // Grand total
  const grandTotals: Record<string,number> = {}
  cols.forEach(c => { if(c.displayToatl&&c.dataType==='numeric') grandTotals[c.cname]=colSum(c, data) })
  let lblDone = false
  html += '<tr>' + cols.map(c => {
    if(grandTotals[c.cname]!==undefined) return `<td class="tot-n">${grandTotals[c.cname].toLocaleString('en-IN',{minimumFractionDigits:2,useGrouping:c.applyComma!==false})}</td>`
    if(!lblDone){lblDone=true;return '<td class="tot">Grand Total</td>'}
    return '<td class="tot"></td>'
  }).join('') + '</tr>'
  // Report Summary rows (Summary tab) — Position = Footer
  sumVals.filter(sv => !isHeadSum(sv)).forEach(sv => { html += sumRowHtml(sv) })

  // Debug: find first __isDataRow with __skipCols to verify structure

  // (outer iframe modal has Print/Close — no inner buttons needed)
  html += '</table></div></body></html>'
  return html
}

// ── Print / PDF / Image of the Card view: one card per record, like the screen ─────────
function printCards(
  data: any[], cols: ColDef[], report: any, themeColor: string,
  resolveStr?: (s: string) => string, allReportCols?: ColDef[], perRow = 1, groupedRows?: any[],
): string {
  const tc = themeColor
  const esc = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const byName = new Map<string, ColDef>((allReportCols ?? cols).map(c => [c.cname, c]))
  const hideEmpty = report?.cardHideEmpty !== false
  const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === '' || /^(null|undefined)$/i.test(String(v).trim())
  const colStyle = (c: ColDef | undefined, row: any) => {
    if (!c) return ''
    const cf: any = evalCondFmt(c, row)
    const color = cf.color ?? (c.colorPick && c.colorPick !== '#000000' ? c.colorPick : '')
    const bold = cf.fontWeight ?? (c.fontPick?.includes('bold') ? 'bold' : '')
    const ital = cf.fontStyle ?? (c.fontPick?.includes('italic') ? 'italic' : '')
    return [color ? `color:${color}` : '', bold ? `font-weight:${bold}` : '', ital ? `font-style:${ital}` : '', cf.backgroundColor ? `background:${cf.backgroundColor}` : '',
      cf.textDecoration ? `text-decoration:${cf.textDecoration}` : '', cf.fontSize ? `font-size:${cf.fontSize}` : ''].filter(Boolean).join(';')
  }
  const titles: string[] = [
    report?.rcaption ?? report?.rname ?? '',
    ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map((t: string) => resolveStr ? resolveStr(t) : t),
  ].filter(Boolean)
  const altRows = report?.altRowColor === true
  const lighten8 = (hex: string) => { const h = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#106ebe'; const r = parseInt(h.slice(1,3),16), g = parseInt(h.slice(3,5),16), b = parseInt(h.slice(5,7),16); return `rgb(${Math.round(r+(255-r)*.92)},${Math.round(g+(255-g)*.92)},${Math.round(b+(255-b)*.92)})` }
  const cardHtml = (row: any, n: number, sp = n) => {   // sp: position in the current group (stripes restart per group)
    const parts: string[] = []
    cols.forEach((c, ci) => {
      const rawVal = c.colexpression?.trim() ? evalColVal(c, row) : row[c.cname]
      const val = formatValue(rawVal, c)
      const stacked = (c.stackCols ?? []).map(sc => ({ sd: byName.get(sc), v: row[sc] })).filter(x => !isBlank(x.v))
      const empty = isBlank(rawVal) || (c.dataType !== 'image' && val === '')
      if (empty && hideEmpty && !stacked.length) return
      let main: string
      if (c.dataType === 'image') {
        const img = empty ? '' : `<img src="${esc(rawVal)}" style="width:60px;height:60px;object-fit:cover;border-radius:6px;border:1px solid #e5e7eb;flex-shrink:0">`
        // photo with stacked values: photo on the left, the values beside it
        if (stacked.length) {
          const side = stacked.map((x, i) => `<span style="display:block;${i === 0 ? 'font-weight:700;color:#111827' : 'color:#374151;font-size:.92em'};${colStyle(x.sd, row)}">${esc(x.sd ? formatValue(x.v, x.sd) : x.v)}</span>`).join('')
          const block = `<div style="display:flex;align-items:center;gap:12px">${img}<div style="min-width:0">${side}</div></div>`
          if (ci === 0) parts.push(`<div class="ct">${block}</div>`)
          else parts.push(`<div class="cr"><span class="cv">${block}</span></div>`)
          return
        }
        main = img
      }
      else {
        const sp = c.stackSep && !empty && String(val).includes(c.stackSep) ? String(val).split(c.stackSep).map(t => t.trim()) : null
        main = `<span style="${colStyle(c, row)}">${esc(sp ? sp[0] : val)}</span>` +
          (sp ? sp.slice(1).filter(t => t).map(t => `<span class="stk${c.stackInline ? ' stki' : ' sps'}">${esc(t)}</span>`).join('') : '')
      }
      const capOwn = ci !== 0 && c.stackCaption && !c.stackInline                 // captioned stacked values → own rows
      const capStk = capOwn ? stacked.filter(x => String(x.sd?.caption ?? '').trim()) : []
      main += stacked.filter(x => !capStk.includes(x)).map(x => `<span class="stk${c.stackInline ? ' stki' : ''}" style="${colStyle(x.sd, row)}">${c.stackCaption && !c.stackInline && x.sd?.caption ? `<span style="color:#6b7280;font-weight:500;font-style:normal">${esc(x.sd.caption)}: </span>` : ''}${esc(x.sd ? formatValue(x.v, x.sd) : x.v)}</span>`).join('')
      const align = c.alignment || (c.dataType === 'numeric' ? 'right' : 'left')
      if (ci === 0) { parts.push(`<div class="ct">${main}</div>`); return }
      const cap = String(c.caption ?? '').trim()
      parts.push(`<div class="cr">${cap ? `<span class="cl">${esc(cap)}</span><span class="cc">:</span>` : ''}<span class="cv" style="text-align:${align}">${main}</span></div>`)
      capStk.forEach(x => parts.push(`<div class="cr"><span class="cl">${esc(x.sd!.caption)}</span><span class="cc">:</span><span class="cv" style="${colStyle(x.sd, row)}">${esc(x.sd ? formatValue(x.v, x.sd) : x.v)}</span></div>`))
    })
    const alt = altRows && (sp - 1) % 2 === 1   // every other card (1st plain, 2nd colored …), same as the screen
    return `<div class="card${alt ? ' alt' : ''}">${report?.cardRowNo === true ? `<span class="cn">${n}</span>` : ''}${parts.join('')}</div>`
  }
  // grand total card (numeric columns with Display Total)
  const totCols = cols.filter(c => c.displayToatl && c.dataType === 'numeric')
  const totals = report?.grandTotal && totCols.length
    ? `<div class="card tot"><div class="ct" style="color:${tc}">Total</div>${totCols.map(c => {
        const sum = data.reduce((t: number, r: any) => t + (evalColVal(c, r) || 0), 0)
        return `<div class="cr"><span class="cl">${esc(c.caption || c.cname)}</span><span class="cc">:</span><span class="cv" style="text-align:${c.alignment || 'right'};font-weight:700">${esc(formatValue(sum, { ...c, dataType: 'numeric' as const }))}</span></div>`
      }).join('')}</div>` : ''
  const n = Math.max(1, Math.min(6, Math.round(Number(perRow) || 1)))
  // grouped: group header → its cards → group footer (subtotal label + Display Total sums + Extra Footer rows)
  const fmtTot = (v: number, c: ColDef) => esc(formatValue(v, { ...c, dataType: 'numeric' as const }))
  const chip = (cap: string, val: string) => `<span class="gch"><span class="gcl">${esc(cap)}:</span> <b>${val}</b></span>`
  let body: string
  if (groupedRows?.length && groupedRows.some(r => r.__group)) {
    let out = '', buf: string[] = [], cn = 0, gp = 0
    const flush = () => { if (buf.length) out += `<div class="grid">${buf.join('')}</div>`; buf = [] }
    for (const row of groupedRows) {
      if (row.__group) {
        flush(); gp = 0
        const gc = byName.get(row.groupColumn)
        const cnt = (row.rows ?? []).length
        const showCnt = row.showCount === 'header' || row.showCount === 'both' || !row.showCount
        out += `<div class="gh l${Math.min(row.level ?? 0, 2)}"><span class="gcl">${esc(gc?.caption || row.groupColumn || '')}:</span> <b>${esc(row.groupValue ?? '')}</b>${showCnt ? ` <span class="gcl">(${cnt})</span>` : ''}</div>`
      } else if (row.__isDataRow) {
        buf.push(cardHtml(row, ++cn, ++gp))
      } else if (row.__groupTotal) {
        flush()
        const grows: any[] = row.rows ?? []
        const showTot = row.totalIn !== 'header'
        const tcs = cols.filter(c => c.displayToatl && c.dataType === 'numeric')
        const sum = (c: ColDef) => c.noRepeat ? (grows.length ? evalColVal(c, grows[0]) || 0 : 0) : grows.reduce((t: number, r: any) => t + (evalColVal(c, r) || 0), 0)
        let f = `<div class="gf l${Math.min(row.level ?? 0, 2)}"><div class="gfr"><span class="gft">${esc(groupFooterLabel(row))}</span>${showTot ? tcs.map(c => chip(c.caption || c.cname, fmtTot(sum(c), c))).join('') : ''}</div>`
        for (const { efr, vals } of groupExtraFooter(row, cols, allReportCols ?? cols)) {
          f += `<div class="gfr gfe"><span class="gft">${esc(efr.caption ?? '')}</span>${Object.entries(vals).map(([k, v]) => { const cd = byName.get(k); return chip(cd?.caption || k, cd ? fmtTot(v, cd) : esc(v)) }).join('')}</div>`
        }
        out += f + '</div>'
      }
    }
    flush()
    body = out + (totals ? `<div class="grid">${totals}</div>` : '')
  } else {
    body = `<div class="grid">${data.map((r, i) => cardHtml(r, i + 1)).join('')}${totals}</div>`
  }
  const sumVals: Record<string, any>[] = report?.__summaryVals ?? computeSummary(report?.summary, data, cols, allReportCols ?? cols)
  if (sumVals.length) {
    const sumCol = report?.summaryColor || '#8b1a1a'
    const sc = cols.filter(c => sumVals.some(sv => summaryCellText(sv[c.cname], c) !== ''))
    const sumTable = (list: any[]) => !list.length ? '' : `<table class="sumt"><tr>${sc.map(c => `<th style="${c.dataType === 'numeric' || list.some(sv => typeof sv[c.cname] === 'number') ? 'width:140px;text-align:right' : 'text-align:left'}">${esc(c.caption || c.cname)}</th>`).join('')}</tr>${list.map(sv => `<tr>${sc.map(c => { const v = sv[c.cname]; return `<td style="color:${sv.__style?.color || sumCol};${sv.__style?.bold ? 'font-weight:700;' : ''}text-align:${typeof v === 'number' || c.dataType === 'numeric' ? 'right' : 'left'}">${esc(summaryCellText(v, c))}</td>` }).join('')}</tr>`).join('')}</table>`
    body = sumTable(sumVals.filter(isHeadSum)).replace('class="sumt"', 'class="sumt top"') + body + sumTable(sumVals.filter(sv => !isHeadSum(sv)))
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(titles[0] ?? 'Report')}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Calibri,Arial,sans-serif;font-size:12px;color:#222;padding:10px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .t0{background:${tc};color:#fff;font-size:15px;font-weight:bold;text-align:center;padding:6px;border-radius:4px}
  .ts{color:${tc};font-size:12px;text-align:center;padding:3px}
  .grid{display:grid;grid-template-columns:repeat(${n},minmax(0,1fr));gap:8px;margin-top:8px;align-items:stretch}
  .card{border:1px solid #d1d5db;border-radius:8px;padding:8px 10px;position:relative;break-inside:avoid;page-break-inside:avoid;background:#fff}
  .card.alt{background:${lighten8(tc)}}
  .card.tot{grid-column:1 / -1;border-color:${tc}88;background:#f8fafc}
  .cn{position:absolute;top:6px;right:8px;font-size:9px;color:#9ca3af}
  .ct{font-size:14px;font-weight:700;margin-bottom:4px;padding-right:20px;white-space:pre-wrap;tab-size:13em}
  .card{display:grid;grid-template-columns:max-content auto minmax(0,1fr);column-gap:5px;row-gap:3px;align-content:start}
  .ct{grid-column:1 / -1}
  .cr{display:contents}
  .cl{font-size:10px;color:#6b7280;white-space:nowrap;align-self:baseline}
  .cc{font-size:10px;color:#6b7280;align-self:baseline}
  .cr>.cv:only-child{grid-column:1 / -1}
  .cv{align-self:baseline;min-width:0;word-break:break-word;white-space:pre-wrap;tab-size:13em;font-variant-numeric:tabular-nums}
  .stk{display:block;font-size:.92em;color:#374151;line-height:1.25}
  .stk.sps{padding-left:2ch}
  .stk.stki{display:inline;margin-left:8px;padding-left:0}
  .gh{margin-top:10px;padding:5px 10px;background:${tc}12;border-left:3px solid ${tc};border-radius:4px;font-size:13px;break-after:avoid;page-break-after:avoid}
  .gh.l1{margin-left:12px;font-size:12px}.gh.l2{margin-left:24px;font-size:12px}
  .gf{margin-top:6px;padding:4px 10px;background:${tc}0d;border-left:3px solid ${tc}88;border-radius:4px;break-inside:avoid;page-break-inside:avoid}
  .gf.l1{margin-left:12px}.gf.l2{margin-left:24px}
  .gfr{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:16px;row-gap:2px;padding:2px 0}
  .gfe{border-top:1px dashed ${tc}44}
  .gft{font-weight:700;color:${tc};font-size:12px}.gfe .gft{font-style:italic}
  .gcl{font-size:10px;color:#6b7280;font-weight:500}
  .sumt{width:100%;border-collapse:collapse;margin-top:8px;border:1px solid ${tc}55;border-radius:8px;font-size:12px;break-inside:avoid;page-break-inside:avoid}
  .sumt.top{margin:8px 0 0}
  .sumt th{padding:3px 8px;font-size:10px;font-weight:600;color:#6b7280;border-bottom:1px solid ${tc}33;white-space:nowrap}
  .sumt td{padding:4px 8px;border-top:1px solid #f1f5f9;white-space:nowrap;font-variant-numeric:tabular-nums}
  .gch b{color:${tc};font-variant-numeric:tabular-nums}
  @media print{body{padding:0}}
</style></head><body>
${titles.map((t, i) => `<div class="${i === 0 ? 't0' : 'ts'}">${esc(t)}</div>`).join('')}
${body}
</body></html>`
}

// ── Styled Excel export using xlsx-js-style ───────────────────────────────────
function loadXlsxStyle(): Promise<any> {
  return new Promise((resolve, reject) => {
    if ((window as any)._XLSXStyle) { resolve((window as any)._XLSXStyle); return }
    const ifr = document.createElement('iframe'); ifr.style.display = 'none'
    document.body.appendChild(ifr)
    const ifrDoc = (ifr as any).contentDocument || (ifr as any).contentWindow.document
    ifrDoc.open(); ifrDoc.write('<html><body></body></html>'); ifrDoc.close()
    const s = ifrDoc.createElement('script')
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js'
    s.onload = () => { (window as any)._XLSXStyle = (ifr as any).contentWindow.XLSX; document.body.removeChild(ifr); resolve((window as any)._XLSXStyle) }
    s.onerror = () => { document.body.removeChild(ifr); reject(new Error('Failed to load xlsx-js-style')) }
    ifrDoc.body.appendChild(s)
  })
}

async function exportExcel(data: any[], allCols: ColDef[], title: string, themeColor: string, titles: string[] = [], groupedRows?: any[], groups?: any[], allReportCols?: ColDef[], summaryVals: Record<string, any>[] = [], summaryColor = '#8b1a1a') {
  try {
    const XS = await loadXlsxStyle()
    if (!XS?.utils) throw new Error('xlsx-js-style did not load')
    const hiddenCols: ColDef[] = (allReportCols ?? []).filter(c => c.hidden && c.dataType === 'numeric')

    const toArgb = (hex: string) => {
      const h = hex.replace('#','').toUpperCase()
      return h.length === 8 ? h : 'FF' + h.padStart(6,'0')  // support AARRGGBB
    }
    const lighten = (hex: string, f: number) => {
      const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16)
      const lr=Math.round(r+(255-r)*f), lg=Math.round(g+(255-g)*f), lb=Math.round(b+(255-b)*f)
      return `#${lr.toString(16).padStart(2,'0')}${lg.toString(16).padStart(2,'0')}${lb.toString(16).padStart(2,'0')}`
    }
    const fill   = (hex: string) => (!hex || hex==='none') ? { patternType:'none' } : { patternType:'solid', fgColor:{ rgb: toArgb(hex) } }
    const border = (color='FFD1D1D1') => { const s = { style:'thin', color:{ rgb:color } }; return { top:s, bottom:s, left:s, right:s } }
    const tc     = toArgb(themeColor)
    const thLight1 = lighten(themeColor, 0.85)   // very light tint for title sub-rows
    const thLight2 = lighten(themeColor, 0.65)   // medium light tint for group level 1

    const HDR_S = { font:{ name:'Calibri', sz:11, bold:true, color:{ rgb:'FFFFFFFF' } }, fill:fill(themeColor), alignment:{ horizontal:'center', vertical:'center' }, border: border('FFFFFFFF') }
    const TOT_S = { font:{ name:'Calibri', sz:11, bold:true, color:{ rgb:'FFFFFFFF' } }, fill:fill(themeColor), alignment:{ horizontal:'right', vertical:'center' }, border: border('FFFFFFFF') }
    const TOT_L = { ...TOT_S, alignment:{ horizontal:'left', vertical:'center' }, font:{ name:'Calibri', sz:11, bold:true, italic:true, color:{ rgb:'FFFFFFFF' } }, border: border('FFFFFFFF') }
    const numFmtCode = (c: ColDef) => {
      const d = c.colDecimal ?? c.decimal ?? 2
      const g = c.applyComma === false ? '0' : '#,##0'
      return d === 0 ? g : `${g}.${'0'.repeat(d)}`
    }
    // Format a number as string with correct decimals (for total/footer cells)
    const xlsFmt = (v: number, c: ColDef) => {
      const d = c.colDecimal ?? c.decimal ?? 2
      return v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: c.applyComma !== false })
    }
    const DATA_S = (ri: number, c: ColDef, isNum: boolean) => ({
      font:{ name:'Calibri', sz:10, bold: c.fontPick?.includes('bold') ?? false, italic: c.fontPick?.includes('italic') ?? false, color:{ rgb: toArgb(c.colorPick || '#323130') } },
      fill: fill(ri % 2 === 0 ? '#ffffff' : '#faf9f8'),
      alignment:{ horizontal: c.alignment ?? (isNum ? 'right' : 'left'), vertical:'center' },
      border: border(),
      numFmt: isNum ? numFmtCode(c) : undefined
    })

    // Exclude image columns from Excel export
    const cols = allCols.filter(c => c.dataType !== 'image')

    // Detect column groups
    const hasGroups = cols.some(c => c.colGroup)
    const aoa: any[][] = [], styles: any[][] = [], aoaRowTypes: string[] = []

    // Title rows (report name + title1/2/3) merged across all cols
    const TITLE_S = { font:{ name:'Calibri', sz:14, bold:true, color:{ rgb:'FFFFFFFF' } }, fill: fill(themeColor), alignment:{ horizontal:'center', vertical:'center', wrapText:false }, border: border('FFFFFFFF') }
    const SUB_S   = { font:{ name:'Calibri', sz:11, bold:false, color:{ rgb:tc } }, fill: fill(thLight1), alignment:{ horizontal:'center', vertical:'center', wrapText:false }, border: border(tc) }
    const titleStyles = [TITLE_S, SUB_S, SUB_S, SUB_S]
    titles.filter(Boolean).forEach((t, ti) => {
      const tv = [t, ...Array(cols.length - 1).fill('')]
      aoa.push(tv); styles.push(tv.map(() => titleStyles[ti] ?? SUB_S)); aoaRowTypes.push(ti === 0 ? 'title0' : 'title')
    })
    const titleRowCount = titles.filter(Boolean).length

    if (hasGroups) {
      const r1v: any[] = [], r1s: any[] = []
      // (type added after push below)
      const seen = new Set<string>()
      cols.forEach(c => {
        if (c.colGroup && !seen.has(c.colGroup)) { seen.add(c.colGroup); r1v.push(c.colGroup) }
        else if (c.colGroup) r1v.push(null)
        else r1v.push(c.caption || c.cname)
        r1s.push(HDR_S)
      })
      aoa.push(r1v); styles.push(r1s); aoaRowTypes.push('header')
    }

    // Column headers row
    const r2v = cols.map(c => c.caption || c.cname)
    aoa.push(r2v); styles.push(cols.map(() => HDR_S)); aoaRowTypes.push('header')

    // Report Summary rows (Summary tab) — Header ones go here (above the data), Footer ones under the Grand Total
    const pushSummary = (list: Record<string, any>[]) => {
      if (!list.length) return
      const sc = (/^#?[0-9a-f]{6}$/i.test(summaryColor) ? summaryColor.replace('#', '') : '8B1A1A').toUpperCase()
      const SUM_S0 = { font:{ name:'Calibri', sz:11, color:{ rgb:'FF' + sc } }, fill: fill('#ffffff'), alignment:{ horizontal:'left', vertical:'center' }, border: border('FFD1D5DB') }
      list.forEach(sv => {
        const rv: any[] = [], rs: any[] = []
        const st: any = (sv as any).__style ?? {}
        const rc = /^#?[0-9a-f]{6}$/i.test(st.color || '') ? 'FF' + String(st.color).replace('#', '').toUpperCase() : 'FF' + sc
        const SUM_S = { ...SUM_S0, font: { ...SUM_S0.font, bold: !!st.bold, color: { rgb: rc } } }
        const SUM_N = { ...SUM_S, alignment:{ horizontal:'right', vertical:'center' } }
        cols.forEach(c => {
          const v = sv[c.cname]
          if (typeof v === 'number') { rv.push(Math.round(v * 1e6) / 1e6); rs.push(SUM_N) }
          else { rv.push(v === null || v === undefined ? '' : String(v)); rs.push(c.dataType === 'numeric' ? SUM_N : SUM_S) }
        })
        aoa.push(rv); styles.push(rs); aoaRowTypes.push('summary')
      })
    }
    pushSummary(summaryVals.filter(isHeadSum))

    // Helper: render one data row into aoa/styles
    let dataRowCount = 0
    const pushDataRow = (row: any, ri: number) => {
      const rv: any[] = [], rs: any[] = []
      cols.forEach(c => {
        const rawV = c.colexpression?.trim()
          ? (() => { try { const ks=Object.keys(row).filter(k=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)); return new Function(...ks,`return (${c.colexpression})`)(...ks.map(k=>row[k])) } catch { return row[c.cname] } })()
          : row[c.cname]
        const isNum = c.dataType === 'numeric'
        const numV  = isNum && rawV !== null && rawV !== undefined && rawV !== '' ? parseNum(rawV) : null
        const displayV = isNum ? (numV !== null ? numV : 0) : (rawV === null || rawV === undefined || rawV === '' ? '' : formatValue(rawV, c))
        rv.push(displayV)
        let cs = DATA_S(ri % 2, c, isNum)
        if (c.condFormat?.length) {
          for (const cf of c.condFormat) {
            if (!cf.condition?.trim()) continue
            try {
              const ks = Object.keys(row).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
              if (new Function(...ks, `"use strict"; return !!(${cf.condition})`)(...ks.map(k => row[k]))) {
                const rule = normCondFmt(cf)
                cs = {
                  ...cs,
                  font: {
                    ...cs.font,
                    bold:      rule.bold      ?? cs.font.bold,
                    italic:    rule.italic    ?? cs.font.italic,
                    underline: rule.underline ?? (cs.font as any).underline,
                    sz:        rule.fontSize  ? rule.fontSize   : cs.font.sz,
                    color:     rule.foreColor && rule.foreColor !== '#000000'
                                 ? { rgb: toArgb(rule.foreColor) }
                                 : cs.font.color,
                  } as any,
                  fill: rule.backColor && rule.backColor !== '#ffffff'
                          ? fill(rule.backColor)
                          : cs.fill,
                  alignment: {
                    ...cs.alignment,
                    ...(rule.indent ? { indent: rule.indent } : {}),
                  } as any,
                }
                break
              }
            } catch { /* skip */ }
          }
        }
        rs.push(cs)
      })
      const dataAoaIdx = aoa.length
      aoa.push(rv); styles.push(rs); aoaRowTypes.push('data'); dataRowCount++
      trackNoRepeat(dataAoaIdx, row)
    }

    const GRP_HDR_S = (level: number) => ({ font:{ name:'Calibri', sz:11, bold:true, color:{ rgb: level===0?'FFFFFFFF':tc } }, fill: level===0 ? fill(themeColor) : fill(thLight2), alignment:{ horizontal:'left', vertical:'center' }, border: level===0 ? border('FFFFFFFF') : border(tc) })
    const SUB_TOT_S = { font:{ name:'Calibri', sz:10, bold:true, color:{ rgb:tc } }, fill: fill('FFFFFF'), alignment:{ horizontal:'right', vertical:'center' }, border: border(tc) }
    const SUB_LBL_S = { font:{ name:'Calibri', sz:10, bold:true, italic:true, color:{ rgb:tc } }, fill: fill('FFFFFF'), alignment:{ horizontal:'left', vertical:'center' }, border: border(tc) }
    const EFR_S     = { font:{ name:'Calibri', sz:10, italic:true, color:{ rgb:tc } }, fill: fill('FFFFFF'), alignment:{ horizontal:'right', vertical:'center' }, border: border(tc) }
    const EFR_LBL_S = { ...EFR_S, alignment:{ horizontal:'left', vertical:'center' } }

    const deferredMerges: any[] = []
    // noRepeat merge tracking: { colIdx, startRow, endRow, value }
    const noRepeatCols = cols.map((c, ci) => ({ ci, cname: c.cname, noRepeat: c.noRepeat ?? false })).filter(x => x.noRepeat)
    const noRepeatRuns: Map<number, { startRow: number; val: any }> = new Map()

    const flushNoRepeat = (ci: number) => {
      const run = noRepeatRuns.get(ci)
      if (run && aoa.length - 1 > run.startRow) {
        deferredMerges.push({ s:{ r: run.startRow, c: ci }, e:{ r: aoa.length - 1, c: ci } })
      }
      noRepeatRuns.delete(ci)
    }
    const resetAllNoRepeat = () => noRepeatCols.forEach(({ ci }) => flushNoRepeat(ci))
    const trackNoRepeat = (rowAoaIdx: number, row: any) => {
      noRepeatCols.forEach(({ ci, cname }) => {
        const col = cols[ci]
        const val = col?.colexpression?.trim()
          ? (() => { try { const ks=Object.keys(row).filter(k=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)); return new Function(...ks,`return (${col.colexpression})`)(...ks.map(k=>row[k])) } catch { return row[cname] } })()
          : (row[cname] ?? '')
        const run = noRepeatRuns.get(ci)
        if (run && String(run.val) === String(val)) {
          // same value — extend run (endRow updated implicitly by aoa.length)
        } else {
          flushNoRepeat(ci)  // flush old run
          noRepeatRuns.set(ci, { startRow: rowAoaIdx, val })
        }
      })
    }

    if (groupedRows?.length && groups?.length) {
      // Pre-build group index → data rows map
      const deferredGrpRows = new Map<number, any[]>()
      const gStack: number[] = []
      groupedRows.forEach((row: any, i: number) => {
        if (row.__group) { gStack.push(i); deferredGrpRows.set(i, []) }
        else if (row.__isDataRow) gStack.forEach(gi => deferredGrpRows.get(gi)?.push(row))
        else if (row.__groupTotal) { while (gStack.length && (groupedRows[gStack[gStack.length-1]].level ?? 0) >= (row.level ?? 0)) gStack.pop() }
      })
      // Group-aware export
      let dataRi = 0
      groupedRows.forEach((row: any, rowIdx: number) => {
        if (row.__group) {
          const srcRows: any[] = row.rows ?? row.__rows ?? deferredGrpRows.get(rowIdx) ?? []
          const cnt = row.count ?? row.__count ?? srcRows.length ?? 0
          const grpCaption = row.groupCaption ?? (row.groupColumn||'').toUpperCase()
          const gLabel = `${grpCaption}: ${row.groupValue ?? ''} (${cnt})`
          const ti = (row.totalIn ?? 'header') as string

          // Compute numeric totals for this group
          const numTotals: Record<string,number> = {}
          if ((ti === 'header' || ti === 'both') && srcRows.length) {
            cols.forEach(c => {
              if (c.displayToatl && c.dataType==='numeric')
                numTotals[c.cname] = c.noRepeat ? (srcRows.length ? evalColVal(c,srcRows[0])||0 : 0) : srcRows.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0), 0)
            })
          }

          // Build header row: label in left cols, totals in numeric cols
          const rv: any[] = [], rs: any[] = []
          let labelSet = false
          const firstNumIdx = cols.findIndex(c => numTotals[c.cname] !== undefined)
          cols.forEach((c) => {
            if (numTotals[c.cname] !== undefined) {
              rv.push(xlsFmt(numTotals[c.cname], c))
              rs.push({ ...GRP_HDR_S(row.level), alignment:{ horizontal:'right', vertical:'center' } })
            } else if (!labelSet) {
              rv.push(gLabel); rs.push(GRP_HDR_S(row.level)); labelSet = true
            } else {
              rv.push(''); rs.push(GRP_HDR_S(row.level))
            }
          })
          resetAllNoRepeat()
          aoa.push(rv); styles.push(rs); aoaRowTypes.push('header')

          // Merge the label columns (col 0 → first numeric col - 1, or all if no numerics)
          const mergeEnd = firstNumIdx > 1 ? firstNumIdx - 1 : firstNumIdx === -1 ? cols.length - 1 : 0
          if (mergeEnd > 0) deferredMerges.push({ s:{ r: aoa.length-1, c:0 }, e:{ r: aoa.length-1, c: mergeEnd } })
        } else if (row.__isDataRow) {
          pushDataRow(row, dataRi++); 
        } else if (row.__groupTotal) {
          resetAllNoRepeat()  // flush noRepeat runs before subtotal/extra footer rows
          // Find the corresponding __group index for this total to get data rows
          const grpIdx = groupedRows?.findIndex((r:any, i:number) => r.__group && r.groupColumn===row.groupColumn && r.groupValue===row.groupValue && i < rowIdx) ?? -1
          const srcRows2: any[] = (grpIdx>=0 ? deferredGrpRows.get(grpIdx) : null) ?? row.rows ?? row.__rows ?? []
          const cnt2 = row.count ?? row.__count ?? srcRows2.length ?? 0
          const extraFooterRows2: any[] = row.extraFooter ? (row.extraFooterRows ?? row.__extraFooterRows ?? []) : []
          const ti2 = (row.totalIn ?? 'header') as string

          // Skip main subtotal row if totalIn==='header' but still process extra footers
          if (ti2 !== 'header' && ti2 !== 'none') {
          // Subtotal: use precomputed __sums if available, else compute from row.rows
          const rv: any[] = [], rs: any[] = []
          const subtotals: Record<string,number> = {}
          cols.forEach(c => {
            if (c.displayToatl && c.dataType==='numeric') {
              subtotals[c.cname] = row.__sums?.[c.cname]
                ?? (c.noRepeat ? (srcRows2.length ? evalColVal(c,srcRows2[0])||0 : 0) : srcRows2.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0), 0))
            }
          })
          // label column: Footer Column (if set), else the first column; if that column holds a subtotal → first free column
          let lblIdx = row.footerCol ? cols.findIndex(c => c.cname === row.footerCol) : 0
          if (lblIdx < 0) lblIdx = 0
          if (subtotals[cols[lblIdx]?.cname] !== undefined) { const free = cols.findIndex(c => subtotals[c.cname] === undefined); if (free >= 0) lblIdx = free }
          const fLabel = groupFooterLabel({ ...row, rows: srcRows2 })
          cols.forEach((c, ci) => {
            if (subtotals[c.cname] !== undefined) { rv.push(xlsFmt(subtotals[c.cname], c)); rs.push(SUB_TOT_S) }
            else if (ci === lblIdx) { rv.push(fLabel); rs.push(SUB_LBL_S) }
            else { rv.push(''); rs.push(SUB_TOT_S) }
          })
          aoa.push(rv); styles.push(rs); aoaRowTypes.push('grpTotal')

          } else if (ti2 === 'header' && String(row.footerName ?? '').trim()) {
            // totals already in the group header — still show the footer caption when one is set
            const fLabel = groupFooterLabel({ ...row, rows: srcRows2 })
            aoa.push(cols.map((_, ci) => ci === 0 ? fLabel : '')); styles.push(cols.map((_, ci) => ci === 0 ? SUB_LBL_S : SUB_TOT_S)); aoaRowTypes.push('grpTotal')
          } // end subtotal row

          // Extra footer rows (et-chaining) — always render regardless of totalIn
          if (extraFooterRows2.length) {
            // Compute col sums for et-chaining
            const colSums2: Record<string,number> = {}
            cols.forEach(c => { if(c.displayToatl && c.dataType==='numeric') colSums2[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):srcRows2.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0),0) })
            // Include hidden numeric cols so formulas like totrecval work even when col is hidden
            hiddenCols.forEach(c => { colSums2[c.cname]=c.noRepeat?(srcRows2.length?srcRows2[0][c.cname]||0:0):srcRows2.reduce((s:number,r:any)=>s+(parseNum(r[c.cname])||0),0) })
            const colSums: Record<string,number> = { ...colSums2 }
            const prevResults: Record<string,number>[] = []
            extraFooterRows2.forEach((efr: any) => {
              const scope: Record<string,number> = { ...colSums, count: cnt2 }
              prevResults.forEach((prev,pi) => Object.entries(prev).forEach(([col,val]) => { scope[`et${pi+1}${col}`] = val as number }))
              const efrVals: Record<string,number> = {}
              ;(efr.items??[]).forEach((it: any) => {
                if (it.column && it.formula) try {
                  const ks=Object.keys(scope)
                  const v = new Function(...ks,`"use strict";return (${it.formula})`)(...ks.map(k=>scope[k]))
                  if (typeof v==='number' && isFinite(v)) efrVals[it.column]=v
                } catch{}
              })
              prevResults.push(efrVals)
              const erv: any[] = [], ers: any[] = []
              const capIdx = efr.captionCol ? cols.findIndex((c:ColDef)=>c.cname===efr.captionCol) : 0
              cols.forEach((c,ci) => {
                if (ci===capIdx) { erv.push(efr.caption||''); ers.push(EFR_LBL_S) }
                else if (efrVals[c.cname] !== undefined) { erv.push(xlsFmt(efrVals[c.cname], c)); ers.push(EFR_S) }
                else { erv.push(''); ers.push(EFR_S) }
              })
              aoa.push(erv); styles.push(ers); aoaRowTypes.push('extra')
            })
          }
        }
      })
    } else {
      // Flat export (no groups)
      data.forEach((row, ri) => pushDataRow(row, ri))
    }
    resetAllNoRepeat()  // flush any remaining noRepeat runs

    // Grand total row — computed from raw data (group header rows would double-count)
    {
      const grandTotals: Record<string,number> = {}
      cols.forEach(c => {
        if (c.displayToatl && c.dataType==='numeric')
          grandTotals[c.cname] = data.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0), 0)
      })
      const gv: any[] = [], gs: any[] = []
      let labelDone = false
      cols.forEach(c => {
        if (grandTotals[c.cname] !== undefined) {
          gv.push(grandTotals[c.cname]); gs.push(TOT_S)
        } else if (!labelDone) {
          gv.push('Grand Total'); gs.push(TOT_L); labelDone = true
        } else {
          gv.push(''); gs.push(TOT_S)
        }
      })
      aoa.push(gv); styles.push(gs); aoaRowTypes.push('total')
    }
    // Report Summary rows (Summary tab) — Position = Footer: under the Grand Total
    pushSummary(summaryVals.filter(sv => !isHeadSum(sv)))

    const ws: any = XS.utils.aoa_to_sheet(aoa)
    ws['!merges'] = []
    // Apply deferred merges (group header rows) now that ws exists
    deferredMerges.forEach(m => ws['!merges'].push({ s:{r:m.s.r,c:m.s.c}, e:{r:m.e.r,c:m.e.c} }))
    aoa.forEach((row, ri) => row.forEach((_: any, ci: number) => {
      const addr = XS.utils.encode_cell({ r:ri, c:ci })
      if (!ws[addr]) ws[addr] = { t:'s', v:'' }
      ws[addr].s = styles[ri][ci]
      // Apply number format via z property for numeric data/total cells
      if (aoaRowTypes[ri] === 'data' || aoaRowTypes[ri] === 'total' || aoaRowTypes[ri] === 'summary') {
        const c = cols[ci]
        if (c?.dataType === 'numeric' || (aoaRowTypes[ri] === 'summary' && typeof aoa[ri][ci] === 'number')) ws[addr].z = numFmtCode({ ...c, dataType: 'numeric' as const, colDecimal: c?.colDecimal ?? 2 })
      }
    }))
    // Apply styles to all covered cells in merged ranges (fill + border)
    if (ws['!merges']) {
      ws['!merges'].forEach((m: any) => {
        const topLeftAddr = XS.utils.encode_cell({ r: m.s.r, c: m.s.c })
        const topLeftStyle = ws[topLeftAddr]?.s ?? HDR_S
        for (let r = m.s.r; r <= m.e.r; r++) {
          for (let c = m.s.c; c <= m.e.c; c++) {
            const addr = XS.utils.encode_cell({ r, c })
            if (!ws[addr]) ws[addr] = { t:'s', v:'' }
            // Use the top-left cell's style for all covered cells (same fill+font)
            // Only override border to ensure clean edges
            ws[addr].s = { ...topLeftStyle, border: topLeftStyle.border ?? HDR_S.border }
          }
        }
      })
    }

    // Merge title rows across all columns
    for (let ti = 0; ti < titleRowCount; ti++) {
      if (cols.length > 1) ws['!merges'].push({ s:{r:ti,c:0}, e:{r:ti,c:cols.length-1} })
    }

    // Column group merges
    if (hasGroups) {
      const groupMap = new Map<string, number[]>()
      cols.forEach((c, ci) => { if (c.colGroup) { if (!groupMap.has(c.colGroup)) groupMap.set(c.colGroup, []); groupMap.get(c.colGroup)!.push(ci) } })
      const grpRow = titleRowCount
      groupMap.forEach(indices => { if (indices.length > 1) ws['!merges'].push({ s:{r:grpRow,c:indices[0]}, e:{r:grpRow,c:indices[indices.length-1]} }) })
      cols.forEach((c, ci) => { if (!c.colGroup) ws['!merges'].push({ s:{r:grpRow,c:ci}, e:{r:grpRow+1,c:ci} }) })
    }

    // Column widths
    ws['!cols'] = cols.map((c) => {
      if (c.dataType === 'image') return { wch: 15 }  // wider for image cells
      let max = (c.caption || c.cname).length
      data.forEach(row => { const v = String(row[c.cname] ?? ''); if (v.length > max) max = v.length })
      return { wch: Math.min(50, Math.max(8, max + 2)) }
    })

    // Row heights
    const dataRowHpt = 18
    const rh: any[] = aoaRowTypes.map(type => {
      if (type === 'title0') return { hpt: 26 }
      if (type === 'title')  return { hpt: 18 }
      if (type === 'header') return { hpt: 22 }
      if (type === 'data')   return { hpt: dataRowHpt }
      if (type === 'total' || type === 'extra' || type === 'grpTotal' || type === 'summary') return { hpt: 22 }
      return { hpt: 18 }
    })
    ws['!rows'] = rh

    // Freeze header
    // Freeze panes via SheetViews (xlsx-js-style format)
    const freezeRow = titleRowCount + (hasGroups ? 2 : 1)
    ws['!sheetViews'] = [{ state: 'frozen', xSplit: 0, ySplit: freezeRow, topLeftCell: hasGroups ? 'A3' : 'A2', activePane: 'bottomLeft' }]

    const wb2 = XS.utils.book_new()
    const sn  = (title || 'Report').substring(0, 31)
    XS.utils.book_append_sheet(wb2, ws, sn)
    const wbout = XS.write(wb2, { bookType:'xlsx', type:'array' })
    const blob  = new Blob([wbout], { type:'application/octet-stream' })
    const url   = URL.createObjectURL(blob)
    const a     = document.createElement('a')
    a.href = url; a.download = `${sn}_${new Date().toISOString().slice(0,10)}.xlsx`
    document.body.appendChild(a); a.click()
    setTimeout(() => { URL.revokeObjectURL(url); document.body.removeChild(a) }, 1000)
  } catch (e: any) {
    alert('Export failed: ' + e.message)
  }
}


// ── Custom checkbox (native inputs inherit dark-theme CSS — use div instead) ──
function CssChk({ checked, onChange, size = 14, color = '#0747bd' }: { checked: boolean; onChange?: (v: boolean) => void; size?: number; color?: string }) {
  return (
    <div onClick={e => { e.stopPropagation(); onChange?.(!checked) }}
      style={{ width: size, height: size, borderRadius: 3, border: `2px solid ${checked ? color : '#d1d5db'}`, background: checked ? color : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, cursor: onChange ? 'pointer' : 'default', transition: 'all .12s', userSelect: 'none' }}>
      {checked && <svg width={size-4} height={size-5} viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    </div>
  )
}

// ── Param Filter Modal ────────────────────────────────────────────────────────
// Safe JSON stringify — skips DOM elements, React fibers, circular refs
function safeStringify(obj: any): string {
  try {
    return JSON.stringify(obj, (_key, val) => {
      if (val instanceof Element || val instanceof Node) {
        return undefined
      }
      if (typeof val === 'object' && val !== null && typeof (val as any).nodeType === 'number') {
        return undefined
      }
      return val
    })
  } catch (e) {
    return '{}'
  }
}

// In-flight parameter-list loads (selectparam). Param-In-Header auto-run waits until this is 0,
// so a cascade (Group → Company list → Branch list) runs the report once, not once per step.
const paramListLoads = { n: 0 }
const trackedSelectparam: typeof selectparam = (app, sql, params) => {
  paramListLoads.n++
  return selectparam(app, sql, params).finally(() => { paramListLoads.n = Math.max(0, paramListLoads.n - 1) })
}


// ── Live param caption ────────────────────────────────────────────────────────
// {rtype}                                   → the current value of param rtype (or an app variable)
// { rtype === 'Summary' ? 'Details' : 'Summary' } → a JS expression over the param values / variables
// Unresolved tokens stay as written.

// Card view: a stacked / split line "AMC CHARGES<TAB>1,500.00 Dr" → text on the left, amount pinned to the
// right edge (no wrapping of "Dr"), so amounts line up whatever the card width
function cardTabLine(text: any): React.ReactNode {
  const t = typeof text === 'string' ? text : null
  if (!t || !t.includes('\t')) return text
  const i = t.indexOf('\t')
  const left = t.slice(0, i), right = t.slice(i + 1).replace(/^[\s\u2007]+/, '')
  return <span style={{ display:'flex', gap:8, alignItems:'baseline' }}>
    <span style={{ flex:1, minWidth:0 }}>{left}</span>
    <span style={{ whiteSpace:'pre', textAlign:'right', fontVariantNumeric:'tabular-nums' }}>{right}</span>
  </span>
}
function liveCaption(cap: any, values?: Record<string, any>, vars?: Record<string, any>): string {
  const text = String(cap ?? '')
  if (!text.includes('{')) return text
  const plain = (v: any): any => v && typeof v === 'object' && !Array.isArray(v) ? (v.label ?? v.value) : Array.isArray(v) ? v.map(plain).join(', ') : v
  const scope: Record<string, any> = {}
  for (const src of [vars ?? {}, values ?? {}]) for (const [k, v] of Object.entries(src)) if (/^[A-Za-z_$][\w$]*$/.test(k)) scope[k] = plain(v)
  const getCI = (k: string) => { const kk = Object.keys(scope).find(x => x.toLowerCase() === k.toLowerCase()); return kk === undefined ? undefined : scope[kk] }
  return text.replace(/\{([^{}]+)\}/g, (m: string, inner: string) => {
    const k = inner.trim()
    if (/^\w+$/.test(k)) { const v = getCI(k); return v === undefined || v === null ? m : String(v) }
    try {
      const keys = Object.keys(scope)
      // eslint-disable-next-line no-new-func
      const v = new Function(...keys, `"use strict"; return (${k})`)(...keys.map(x => scope[x]))
      return v === undefined || v === null ? '' : String(v)
    } catch { return m }
  })
}
function ParamField({ p, value, onChange, app, allValues, appVars, onParamChange, onApplyParams, fed }: {
  p: ParamDef; value: any; onChange: (v: any) => void; app: string
  fed?: boolean   // value passed in by a link / report action (feedParams) — keep it when the list has it
  allValues?: Record<string, any>
  appVars?: Record<string, any>
  onParamChange?: (name: string, val: any) => void
  onApplyParams?: (overrides?: Record<string, any>) => void
}) {
  const [opts, setOpts] = useState<{ label: string; value: string }[]>([])
  const [loading, setLoading] = useState(false)
  // Live search: when opts exceed this threshold after first load, switch to
  // server-side search so the dropdown doesn't render thousands of rows.
  const LIVE_SEARCH_THRESHOLD = 500
  // liveSearch = true if explicitly set in designer OR auto-detected from large result set
  const [isLiveSearch, setIsLiveSearch] = useState(!!(p as any).liveSearch)
  const liveSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Store original label column name detected from first SQL result for live search subquery
  const labelColRef = useRef<string>('mname')
  // Track current value in a ref so the async SQL callback always sees the latest value,
  // not a stale closure — prevents onChange(o[0]) from firing when value was set
  // (e.g. 'ALL') before the async result resolved.
  const valueRef = useRef<any>(value)
  useEffect(() => { valueRef.current = value }, [value])

  // Extract only the :param tokens this field's SQL actually uses.
  // Depending on JSON.stringify(allValues) causes every field to re-fire whenever
  // ANY param changes — this limits re-queries to only the relevant dependencies.
  const sqlParamKeys: string[] = useMemo(() => {
    if (!p.paramSql?.trim()) return []
    const matches = p.paramSql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []
    return [...new Set(matches.map(m => m.slice(1)))]
  }, [p.paramSql])

  const relevantValues = safeStringify(
    sqlParamKeys.reduce<Record<string, any>>((acc, k) => {
      acc[k] = allValues?.[k] ?? appVars?.[k]
      return acc
    }, {})
  )

  useEffect(() => {
    if (p.paramModeOfEntry === 'Input') return

    // Evaluate paramExpression against app variables to get the preferred default
    const evalExpr = (expr: string): string | undefined => {
      if (!expr?.trim()) return undefined
      try {
        const vars = appVars ?? {}
        const keys = Object.keys(vars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
        const vals = keys.map(k => vars[k])
        // eslint-disable-next-line no-new-func
        const result = new Function(...keys, `"use strict"; try { return (${expr}) } catch(e) { return undefined }`)(...vals)
        return result !== undefined && result !== null ? String(result) : undefined
      } catch { return undefined }
    }
    const exprDefault = evalExpr(p.paramExpression)

    if (p.listType === 'list' && p.paramList) {
      const o = p.paramList.split(',').map(s => ({ label: s.trim(), value: s.trim() }))
      setOpts(o)
      // Use expression value if it matches an option, else first option, else keep current
      if (!value) {
        const preferred = exprDefault ? o.find(x => x.value === exprDefault) : null
        if (preferred) onChange(preferred.value)
        else if (o.length > 0) onChange(o[0].value)
      }
      return
    }
    if (p.listType === 'sql' && p.paramSql?.trim()) {
      setLoading(true)
      const params: Record<string, any> = {}
      // Pass all appVars (application variables) — server ignores unused params
      Object.entries(appVars ?? {}).forEach(([k, v]) => {
        params[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
      })
      // All current param values (always included — they take precedence)
      Object.entries(allValues ?? {}).forEach(([k, v]) => {
        params[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
      })
      trackedSelectparam(app, p.paramSql, params).then(res => {
        const rows: any[] = res.data?.Data?.[0] ?? []
        const meta: any[] = res.data?.Data?.[1] ?? []
        const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
        const k2 = meta[1]?.name ?? k1
        const o = rows.map(r => ({ label: String(r[k2] ?? ''), value: String(r[k1] ?? '') }))
        // If result exceeds threshold, switch to live/server-side search mode —
        // only show the first 100 records initially and re-query when user types.
        if (o.length > LIVE_SEARCH_THRESHOLD || (p as any).liveSearch) {
          setIsLiveSearch(true)
          labelColRef.current = k2  // store actual label column name for search subquery
          setOpts(o.slice(0, 100))   // show first 100 as initial options
        } else {
          setOpts(o)
        }
        if (o.length > 0) {
          const currentValue = valueRef.current
          const preferred = exprDefault ? o.find(x => x.value === exprDefault || x.label === exprDefault) : null
          const currentInOpts = currentValue !== undefined && currentValue !== null && currentValue !== ''
            ? o.find((x: any) => x.value === String(currentValue) || x.label === String(currentValue))
            : null
          if (fed && currentInOpts) {
            // passed in by the link → keep it (over the Parameter Expression / first option); label given → its value
            if (currentInOpts.value !== String(currentValue)) onChange(currentInOpts.value)
          } else if (preferred) {
            // Expression value found in options — use it
            onChange(preferred.value)
          } else if (exprDefault && !preferred) {
            // Expression set but not in options (param-dependent filtered) → first option
            onChange(o[0].value)
          } else if (!currentValue) {
            // No current value — auto-select first
            onChange(o[0].value)
          } else if (currentValue && !currentInOpts) {
            // Stale value (localStorage) not in options → first option
            onChange(o[0].value)
          }
          // Ensure the current value is always visible in opts for label display,
          // even if it didn't land in the first 100 of the sorted results.
          if (currentValue && !o.slice(0, 100).find((x: any) => x.value === currentValue)) {
            const found = o.find((x: any) => x.value === currentValue)
            if (found) setOpts(prev => [found, ...prev.filter((x: any) => x.value !== currentValue)])
          }
          // In live search mode, ensure the current value's label is visible in opts
          // even if it's not in the first 100 — add it so selectedLabel resolves correctly.
          if (isLiveSearch && currentValue && !o.slice(0, 100).find((x: any) => x.value === currentValue)) {
            const found = o.find((x: any) => x.value === currentValue)
            if (found) setOpts(prev => [found, ...prev.filter((x: any) => x.value !== currentValue)])
          }
        }
      }).catch(() => {}).finally(() => setLoading(false))
    }
  }, [p.paramSql, p.paramList, p.listType, p.paramModeOfEntry, app, relevantValues])

  const s: React.CSSProperties = { width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box', fontFamily: "'Outfit',sans-serif" }

  if (p.paramModeOfEntry === 'Select') {
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const listRef = useRef<HTMLDivElement>(null)
    const selRef  = useRef<HTMLDivElement>(null)

    // Server-side search for large param lists
    const doLiveSearch = (term: string) => {
      if (!isLiveSearch || !p.paramSql?.trim()) return
      if (liveSearchTimer.current) clearTimeout(liveSearchTimer.current)
      if (!term.trim()) {
        // Reset to first 100 from initial SQL on empty search
        const sqlTokens2 = new Set(
          (p.paramSql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1).toLowerCase())
        )
        const params2: Record<string, any> = {}
        Object.entries(appVars ?? {}).forEach(([k, v]) => {
          if (sqlTokens2.has(k.toLowerCase())) params2[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
        })
        Object.entries(allValues ?? {}).forEach(([k, v]) => {
          params2[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
        })
        setLoading(true)
        trackedSelectparam(app, p.paramSql, params2).then(res => {
          const rows: any[] = res.data?.Data?.[0] ?? []
          const meta: any[] = res.data?.Data?.[1] ?? []
          const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
          const k2 = meta[1]?.name ?? k1
          setOpts(rows.slice(0, 100).map(r => ({ label: String(r[k2] ?? ''), value: String(r[k1] ?? '') })))
        }).catch(() => {}).finally(() => setLoading(false))
        return
      }
      liveSearchTimer.current = setTimeout(() => {
        const sqlTokens3 = new Set(
          (p.paramSql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1).toLowerCase())
        )
        const params3: Record<string, any> = {}
        Object.entries(appVars ?? {}).forEach(([k, v]) => {
          if (sqlTokens3.has(k.toLowerCase())) params3[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
        })
        Object.entries(allValues ?? {}).forEach(([k, v]) => {
          params3[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
        })
        // Wrap original SQL to filter by search term on the label column.
        // Strip ORDER BY from the inner query first — Oracle disallows ORDER BY
        // inside a subquery (e.g. 'select ... union ... order by 1' wrapped in
        // 'select * from (...) where ...' causes ORA-00907 / invalid query).
        const innerSql = p.paramSql.replace(/\s+order\s+by\s+\S+(\s+(?:asc|desc))?/gi, '')
        const labelCol = labelColRef.current
        const searchSql = `select * from (${innerSql}) __t where upper(__t.${labelCol}) like upper(:__search) order by 1`
        const searchParams = { ...params3, __search: `%${term}%` }
        setLoading(true)
        trackedSelectparam(app, searchSql, searchParams).then(res => {
          const rows: any[] = res.data?.Data?.[0] ?? []
          const meta: any[] = res.data?.Data?.[1] ?? []
          const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
          const k2 = meta[1]?.name ?? k1
          setOpts(rows.map(r => ({ label: String(r[k2] ?? ''), value: String(r[k1] ?? '') })))
        }).catch(() => {}).finally(() => setLoading(false))
      }, 300)
    }
    // When (re)opened, scroll the currently-selected option into view (centered).
    useEffect(() => {
      if (!open) return
      const id = requestAnimationFrame(() => {
        const list = listRef.current, sel = selRef.current
        if (list && sel) list.scrollTop = Math.max(0, sel.offsetTop - list.clientHeight / 2 + sel.clientHeight / 2)
      })
      return () => cancelAnimationFrame(id)
    }, [open])
    // In live search mode, server already filtered — just show all opts returned
    const filtered = (isLiveSearch || !search) ? opts : opts.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    const selectedLabel = (value !== '' && value != null)
      ? (opts.find(o => String(o.value) === String(value))?.label ?? String(value))
      : ''
    const close = () => { setOpen(false); setSearch('') }
    return (
      <div style={{ position: 'relative', width: '100%' }}>
        {/* Trigger */}
        <div onClick={() => setOpen(o => !o)}
          style={{ ...s, display:'flex', alignItems:'center', justifyContent:'space-between', cursor: loading?'wait':'pointer', userSelect:'none', borderColor: open ? '#0747bd' : '#d1d5db' }}>
          <span style={{ color: selectedLabel ? '#111' : '#9ca3af', flex:1, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
            {selectedLabel || '— select —'}
          </span>
          <span style={{ fontSize:10, color:'#9ca3af', marginLeft:6, flexShrink:0 }}>{open ? '▲' : '▼'}</span>
        </div>
        {open && (
          <>
            <div style={{ position:'fixed', inset:0, zIndex:999 }} onClick={close} />
            <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:1000, background:'#fff', border:'1px solid #d1d5db', borderRadius:6, boxShadow:'0 6px 20px rgba(0,0,0,.12)', marginTop:3, maxHeight:280, display:'flex', flexDirection:'column', overflow:'hidden' }}>
              {(opts.length > 5 || isLiveSearch) && (
                <div style={{ padding:'7px 10px', borderBottom:'1px solid #f3f4f6', flexShrink:0 }}>
                  <input autoFocus value={search} onChange={e => { setSearch(e.target.value); doLiveSearch(e.target.value) }} placeholder={isLiveSearch ? 'Type to search...' : 'Search...'}
                    style={{ width:'100%', padding:'5px 8px', border:'1px solid #e5e7eb', borderRadius:4, fontSize:12, outline:'none', boxSizing:'border-box' as const, background:'#fff', color:'#111', fontFamily:"'Outfit',sans-serif" }}
                    onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor='#e5e7eb'} />
                </div>
              )}
              <div ref={listRef} style={{ overflowY:'auto', flex:1, position:'relative' }}>
                <div onClick={() => { onChange(''); close() }}
                  style={{ padding:'7px 12px', cursor:'pointer', fontSize:13, color:'#9ca3af' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f3f4f6'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.background='transparent'}>
                  — select —
                </div>
                {loading
                  ? <div style={{ padding:'16px', textAlign:'center', fontSize:12, color:'#9ca3af' }}>Loading…</div>
                  : filtered.length === 0
                    ? <div style={{ padding:'12px', textAlign:'center', fontSize:12, color:'#9ca3af' }}>No results</div>
                    : filtered.map(o => {
                        const isSel = String(o.value) === String(value)
                        return (
                          <div key={o.value} ref={isSel ? selRef : undefined} onClick={() => { onChange(o.value); close() }}
                            style={{ padding:'7px 12px', cursor:'pointer', fontSize:13, color: isSel?'#0747bd':'#374151', fontWeight: isSel?600:400, background: isSel?'rgba(7,71,189,.06)':'transparent' }}
                            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f3f4f6'}
                            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = isSel?'rgba(7,71,189,.06)':'transparent'}>
                            {o.label}
                          </div>
                        )
                      })
                }
              </div>
            </div>
          </>
        )}
      </div>
    )
  }

  if (p.paramModeOfEntry === 'MutiSelect') {
    const selected: string[] = Array.isArray(value) ? value : (value ? [value] : [])
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const [panelH, setPanelH] = useState(260)
    const filtered = search ? opts.filter(o => o.label.toLowerCase().includes(search.toLowerCase())) : opts
    const allSelected = opts.length > 0 && opts.every(o => selected.includes(o.value))
    const toggle = (v: string) => {
      const next = selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v]
      onChange(next)
    }
    const toggleAll = () => onChange(allSelected ? [] : opts.map(o => o.value))
    const label = selected.length === 0 ? '— select —'
      : selected.length === opts.length ? 'All selected'
      : selected.map(v => opts.find(o => o.value === v)?.label ?? v).join(', ')
    const rszRef = useRef<{oy:number;bh:number}|null>(null)
    const onRszDown = (e: React.MouseEvent) => {
      e.preventDefault(); e.stopPropagation()
      rszRef.current = { oy: e.clientY, bh: panelH }
      const move = (ev: MouseEvent) => {
        if (!rszRef.current) return
        setPanelH(Math.max(120, Math.min(600, rszRef.current.bh + ev.clientY - rszRef.current.oy)))
      }
      const up = () => { rszRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    }
    // Trigger box resize (height)
    const [triggerH, setTriggerH] = useState<number|null>(null)
    const trigRszRef = useRef<{oy:number;bh:number}|null>(null)
    const onTrigRszDown = (e: React.MouseEvent) => {
      e.preventDefault(); e.stopPropagation()
      const bh = triggerH ?? 38
      trigRszRef.current = { oy: e.clientY, bh }
      const move = (ev: MouseEvent) => {
        if (!trigRszRef.current) return
        setTriggerH(Math.max(38, Math.min(200, trigRszRef.current.bh + ev.clientY - trigRszRef.current.oy)))
      }
      const up = () => { trigRszRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    }
    return (
      <div style={{ position: 'relative', width: '100%' }}>
        {/* Trigger */}
        <div onClick={() => setOpen(o => !o)}
          style={{ ...s, display:'flex', alignItems:'flex-start', justifyContent:'space-between', cursor:'pointer', userSelect:'none', borderColor: open ? '#0747bd' : '#d1d5db', height: triggerH ?? undefined, minHeight:38, overflow:'hidden', paddingRight:6 }}>
          <span style={{ color: selected.length === 0 ? '#9ca3af' : '#111', flex:1, whiteSpace: triggerH && triggerH > 38 ? 'normal' : 'nowrap', overflow:'hidden', textOverflow: triggerH && triggerH > 38 ? 'clip' : 'ellipsis', lineHeight:'1.5', paddingTop:1 }}>{label}</span>
          <div style={{ display:'flex', alignItems:'center', gap:4, flexShrink:0, paddingTop:2 }}>
            {selected.length > 0 && (
              <span style={{ background:'#0747bd', color:'#fff', fontSize:10, fontWeight:700, borderRadius:10, padding:'1px 7px', flexShrink:0 }}>{selected.length}</span>
            )}
            <span style={{ fontSize:10, color:'#9ca3af' }}>{open ? '▲' : '▼'}</span>
          </div>
        </div>
        {/* Trigger resize handle */}
        <div onMouseDown={onTrigRszDown}
          style={{ height:5, background:'#f3f4f6', borderLeft:'1px solid #d1d5db', borderRight:'1px solid #d1d5db', borderBottom:'1px solid #d1d5db', borderRadius:'0 0 6px 6px', cursor:'ns-resize', display:'flex', alignItems:'center', justifyContent:'center' }}>
          <div style={{ width:24, height:2, borderRadius:1, background:'#d1d5db' }} />
        </div>
        {open && (
          <>
            <div style={{ position:'fixed', inset:0, zIndex:999 }} onClick={() => setOpen(false)} />
            <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:1000, background:'#fff', border:'1px solid #d1d5db', borderRadius:6, boxShadow:'0 6px 20px rgba(0,0,0,.12)', marginTop:3, height:panelH, display:'flex', flexDirection:'column', overflow:'hidden' }}>
              {opts.length > 5 && (
                <div style={{ padding:'7px 10px', borderBottom:'1px solid #f3f4f6', flexShrink:0 }}>
                  <input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Search..."
                    style={{ width:'100%', padding:'5px 8px', border:'1px solid #e5e7eb', borderRadius:4, fontSize:12, outline:'none', boxSizing:'border-box' as const, background:'#fff', color:'#111', fontFamily:"'Outfit',sans-serif" }}
                    onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor='#e5e7eb'} />
                </div>
              )}
              <div onClick={toggleAll}
                style={{ padding:'7px 12px', display:'flex', alignItems:'center', gap:8, cursor:'pointer', borderBottom:'1px solid #f3f4f6', background:'#f9fafb', flexShrink:0 }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f0f0f0'}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background='#f9fafb'}>
                <div style={{ width:14, height:14, borderRadius:3, border:`2px solid ${allSelected?'#0747bd':'#d1d5db'}`, background:allSelected?'#0747bd':'#fff', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  {allSelected && <svg width="8" height="6" viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                </div>
                <span style={{ fontSize:12, fontWeight:600, color:'#374151' }}>Select All ({opts.length})</span>
              </div>
              <div style={{ overflowY:'auto', flex:1 }}>
                {loading
                  ? <div style={{ padding:'16px', textAlign:'center', fontSize:12, color:'#9ca3af' }}>Loading…</div>
                  : filtered.length === 0
                    ? <div style={{ padding:'12px', textAlign:'center', fontSize:12, color:'#9ca3af' }}>No results</div>
                    : filtered.map(o => {
                        const chk = selected.includes(o.value)
                        return (
                          <div key={o.value} onClick={() => toggle(o.value)}
                            style={{ padding:'7px 12px', display:'flex', alignItems:'center', gap:8, cursor:'pointer' }}
                            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f3f4f6'}
                            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background='transparent'}>
                            <div style={{ width:14, height:14, borderRadius:3, border:`2px solid ${chk?'#0747bd':'#d1d5db'}`, background:chk?'#0747bd':'#fff', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, transition:'all .1s' }}>
                              {chk && <svg width="8" height="6" viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                            </div>
                            <span style={{ fontSize:13, color:'#374151' }}>{o.label}</span>
                          </div>
                        )
                      })
                }
              </div>
              {selected.length > 0 && (
                <div style={{ padding:'5px 10px', borderTop:'1px solid #f3f4f6', display:'flex', justifyContent:'space-between', alignItems:'center', background:'#f9fafb', flexShrink:0 }}>
                  <span style={{ fontSize:11, color:'#6b7280' }}>{selected.length} of {opts.length} selected</span>
                  <button onClick={e => { e.stopPropagation(); onChange([]) }}
                    style={{ fontSize:11, color:'#ca0c45', background:'none', border:'none', cursor:'pointer', padding:'2px 4px' }}>Clear all</button>
                </div>
              )}
              {/* Resize handle */}
              <div onMouseDown={onRszDown}
                style={{ height:7, background:'#f3f4f6', borderTop:'1px solid #e5e7eb', cursor:'ns-resize', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                <div style={{ width:30, height:3, borderRadius:2, background:'#d1d5db' }} />
              </div>
            </div>
          </>
        )}
      </div>
    )
  }

  if (p.paramDataType === 'date') {
    const iso = value ? (() => { const parts = String(value).split('/'); return parts.length === 3 ? `${parts[2]}-${parts[1].padStart(2,'0')}-${parts[0].padStart(2,'0')}` : value })() : ''
    return (
      <div style={{ position: 'relative' }}>
        <input type="date" value={iso}
          onChange={e => { const iso = e.target.value; if (!iso) { onChange(''); return }; const [y,m,d] = iso.split('-'); onChange(`${d}/${m}/${y}`) }}
          style={{ ...s, paddingRight: 36 }}
          onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor='#d1d5db'} />
        <svg style={{ position:'absolute', right:10, top:'50%', transform:'translateY(-50%)', pointerEvents:'none' }} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
      </div>
    )
  }
  if (p.paramModeOfEntry?.toLowerCase() === 'button') {
    const label = liveCaption(p.paramCaption, allValues, appVars) || p.paramName || 'Apply'
    const handleClick = async () => {
      if (!p.paramButtonAction?.trim()) return
      // Collect all setParamValue calls synchronously, then apply once
      const updates: Record<string, any> = {}
      const setParamValue = (name: string, val: any) => {
        updates[name] = val
        if (onParamChange) onParamChange(name, val)
        else if (name === p.paramName) onChange(val)
      }
      const getParamValue = (name: string) => allValues?.[name]
      const applyParams = () => {
        onApplyParams?.(updates)
      }
      try {
        // eslint-disable-next-line no-new-func
        const fn = new Function('setParamValue', 'getParamValue', 'applyParams', p.paramButtonAction)
        await fn(setParamValue, getParamValue, applyParams)
      } catch (e) { console.warn('[ParamButton] action error', e) }
    }
    // Colours: background = a colour or 'theme' (the user's theme colour, live); empty = #0747bd.
    // Conditional rules: the first whose condition is true sets the colours.
    const colour = (v?: string) => (v ?? '').trim().toLowerCase() === 'theme' ? 'var(--css-primary, #0d5eaa)' : (v ?? '').trim()
    let bg = colour(p.paramButtonBg) || '#0747bd'
    let fg = p.paramButtonColor || '#fff'
    const rules = p.paramButtonRules ?? []
    if (rules.length) {
      const scope: Record<string, any> = { ...EXPR_BUILTINS, ...(appVars ?? {}), ...(allValues ?? {}), getParamValue: (n: string) => allValues?.[n] }
      const keys = Object.keys(scope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
      for (const r of rules) {
        if (!r?.condition?.trim()) continue
        let hit = false
        try {
          // eslint-disable-next-line no-new-func
          hit = !!new Function(...keys, `"use strict"; return (${r.condition})`)(...keys.map(k => scope[k]))
        } catch { hit = false }
        if (hit) { if (r.bg) bg = colour(r.bg) || bg; if (r.color) fg = r.color; break }
      }
    }
    return (
      <button onClick={handleClick}
        style={{ padding:'6px 18px', background: bg, color: fg, border:'none', borderRadius:5, fontSize:13, fontWeight:600, cursor:'pointer', fontFamily:"'Outfit',sans-serif", whiteSpace:'nowrap', transition: 'filter .12s' }}
        onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.filter = 'brightness(0.88)'}
        onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.filter = 'none'}>
        {label}
      </button>
    )
  }
  return (
    <input type={p.paramDataType === 'numeric' ? 'number' : 'text'} value={value ?? ''}
      onChange={e => onChange(e.target.value)} style={s}
      onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
      onBlur={e => e.currentTarget.style.borderColor='#d1d5db'} />
  )
}

function ParamModal({ params, values, onChange, onApply, onCancel, cols = 1, appVars, fedNames }: {
  fedNames?: Set<string>
  params: ParamDef[]; values: Record<string,any>
  onChange: (k:string,v:any)=>void; onApply:()=>void; onCancel:()=>void
  cols?: 1 | 2 | 3 | 4
  appVars?: Record<string, any>
}) {
  const { app } = useAuthStore()
  const visible = params.filter(p => !p.paramHidden && p.paramModeOfEntry !== 'Button')
  const MIN_W = 320; const MIN_H = 260
  const [pos, setPos] = useState(() => {
    const w = Math.min(cols === 1 ? 480 : cols === 2 ? 760 : cols === 3 ? 1020 : 1200, window.innerWidth * 0.95)
    const h = Math.min(560, window.innerHeight * 0.82)
    return { x: Math.round((window.innerWidth - w) / 2), y: Math.round((window.innerHeight - h) / 2), w, h }
  })

  // ── Drag ──────────────────────────────────────────────────────────────────
  const dragRef = useRef<{ox:number;oy:number;bx:number;by:number}|null>(null)
  const onDragDown = (e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { ox: e.clientX, oy: e.clientY, bx: pos.x, by: pos.y }
    const move = (ev: MouseEvent) => {
      if (!dragRef.current) return
      setPos(p => ({ ...p,
        x: Math.max(0, Math.min(window.innerWidth  - p.w, dragRef.current!.bx + ev.clientX - dragRef.current!.ox)),
        y: Math.max(0, Math.min(window.innerHeight - 40,  dragRef.current!.by + ev.clientY - dragRef.current!.oy)),
      }))
    }
    const up = () => { dragRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }

  // ── Resize ─────────────────────────────────────────────────────────────────
  const resizeRef = useRef<{ox:number;oy:number;bx:number;by:number;bw:number;bh:number;dir:string}|null>(null)
  const onResizeDown = (e: React.MouseEvent, dir: string) => {
    e.preventDefault(); e.stopPropagation()
    resizeRef.current = { ox: e.clientX, oy: e.clientY, bx: pos.x, by: pos.y, bw: pos.w, bh: pos.h, dir }
    const move = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      const { ox, oy, bx, by, bw, bh, dir: d } = resizeRef.current
      const dx = ev.clientX - ox; const dy = ev.clientY - oy
      let nx = bx, ny = by, nw = bw, nh = bh
      if (d.includes('e'))  nw = Math.max(MIN_W, bw + dx)
      if (d.includes('s'))  nh = Math.max(MIN_H, bh + dy)
      if (d.includes('w'))  { nw = Math.max(MIN_W, bw - dx); nx = bx + bw - nw }
      if (d.includes('n'))  { nh = Math.max(MIN_H, bh - dy); ny = by + bh - nh }
      setPos({ x: nx, y: ny, w: nw, h: nh })
    }
    const up = () => { resizeRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }

  const resizeHandle = (dir: string, style: React.CSSProperties) => (
    <div key={dir} onMouseDown={e => onResizeDown(e, dir)}
      style={{ position:'absolute', zIndex:10, background:'transparent', ...style,
        cursor: dir==='n'||dir==='s' ? 'ns-resize' : dir==='e'||dir==='w' ? 'ew-resize' : `${dir}-resize` }} />
  )

  return (
    <div style={{ position:'fixed', inset:0, zIndex:1000, pointerEvents:'none' }}>
      <div style={{ position:'absolute', left:pos.x, top:pos.y, width:pos.w, height:pos.h,
        background:'#fff', borderRadius:10, boxShadow:'0 20px 60px rgba(0,0,0,.25)',
        display:'flex', flexDirection:'column', overflow:'hidden', pointerEvents:'all' }}>

        {/* Resize handles */}
        {resizeHandle('n',  { top:-4,    left:8,    right:8,   height:8  })}
        {resizeHandle('s',  { bottom:-4, left:8,    right:8,   height:8  })}
        {resizeHandle('e',  { right:-4,  top:8,     bottom:8,  width:8   })}
        {resizeHandle('w',  { left:-4,   top:8,     bottom:8,  width:8   })}
        {resizeHandle('nw', { top:-4,    left:-4,   width:14,  height:14 })}
        {resizeHandle('ne', { top:-4,    right:-4,  width:14,  height:14 })}
        {resizeHandle('se', { bottom:-4, right:-4,  width:14,  height:14 })}
        {resizeHandle('sw', { bottom:-4, left:-4,   width:14,  height:14 })}

        {/* Header — drag handle */}
        <div onMouseDown={onDragDown}
          style={{ padding:'11px 16px', borderBottom:'1px solid #f3f4f6', display:'flex', alignItems:'center', justifyContent:'space-between', cursor:'move', userSelect:'none', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <span style={{ fontSize:15, fontWeight:700, color:'#111827' }}>Filter</span>
            <span style={{ fontSize:10, color:'#c0c0c0' }}>⠿ drag · resize edges</span>
          </div>
          <button onMouseDown={e => e.stopPropagation()} onClick={onCancel}
            style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:16, padding:'0 2px', lineHeight:1 }}
            onMouseEnter={e => e.currentTarget.style.color='#374151'}
            onMouseLeave={e => e.currentTarget.style.color='#9ca3af'}>✕</button>
        </div>

        {/* Fields */}
        <div style={{ padding:'16px 18px', flex:1, overflowY:'auto',
          display:'grid', gridTemplateColumns:`repeat(${cols}, 1fr)`, gap:'14px 20px', alignContent:'start' }}>
          {visible.map(p => (
            <div key={p.paramName}>
              {p.paramModeOfEntry !== 'Button' && (
                <label style={{ display:'block', marginBottom:5, fontSize:12, fontWeight:600, color:'#374151' }}>
                  <span style={{ color:'#ca0c45', marginRight:3 }}>*</span>{liveCaption(p.paramCaption, values, appVars)||p.paramName}
                </label>
              )}
              <ParamField p={p} value={values[p.paramName]} onChange={v=>onChange(p.paramName,v)} app={app!} allValues={values} appVars={appVars} fed={fedNames?.has(String(p.paramName).toLowerCase())} onParamChange={(name, val) => onChange(name, val)} onApplyParams={(overrides) => { if (overrides) Object.entries(overrides).forEach(([k,v]) => onChange(k,v)); onApply() }} />
            </div>
          ))}
        </div>

        {/* Footer */}
        <div style={{ padding:'10px 18px', borderTop:'1px solid #f3f4f6', display:'flex', justifyContent:'flex-end', gap:8, flexShrink:0, background:'#f9fafb' }}>
          <button onMouseDown={e=>e.stopPropagation()} onClick={onCancel}
            style={{ padding:'7px 22px', borderRadius:6, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:13, fontWeight:600, color:'#374151', fontFamily:"'Outfit',sans-serif" }}
            onMouseEnter={e=>e.currentTarget.style.background='#f3f4f6'} onMouseLeave={e=>e.currentTarget.style.background='#fff'}>Cancel</button>
          <button onMouseDown={e=>e.stopPropagation()} onClick={() => onApply()}
            style={{ padding:'7px 26px', borderRadius:6, border:'none', background:'#0747bd', color:'#fff', cursor:'pointer', fontSize:13, fontWeight:700, fontFamily:"'Outfit',sans-serif" }}
            onMouseEnter={e=>e.currentTarget.style.background='#0636a0'} onMouseLeave={e=>e.currentTarget.style.background='#0747bd'}>Apply</button>
        </div>
      </div>
    </div>
  )
}

// ── Column filter popup (Excel-style: checkboxes + num range + date range) ────
function ColFilterPopup({ col, colIdx, data, colFilters, numFilters, dateFilters, pos, onClose, onApplyCol, onApplyNum, onApplyDate }: any) {
  const dt = col.dataType ?? 'string'
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set(colFilters.get(colIdx) ?? []))
  const [nMin, setNMin] = useState(numFilters.get(colIdx)?.min ?? '')
  const [nMax, setNMax] = useState(numFilters.get(colIdx)?.max ?? '')
  const [dFrom, setDFrom] = useState(dateFilters.get(colIdx)?.from ? dateFilters.get(colIdx).from.toISOString().slice(0,10) : '')
  const [dTo, setDTo]   = useState(dateFilters.get(colIdx)?.to   ? dateFilters.get(colIdx).to.toISOString().slice(0,10)   : '')
  const uniqueVals = useMemo(() => { const s = new Set<string>(); data.forEach((r: any) => { const v = r[col.cname]; if (v!==null&&v!==undefined&&v!=='') s.add(String(v)) }); return Array.from(s).sort() }, [data, col.cname])
  const filtered = search ? uniqueVals.filter(v=>v.toLowerCase().includes(search.toLowerCase())) : uniqueVals

  return (
    <>
      <div style={{ position:'fixed', inset:0, zIndex:999 }} onClick={onClose} />
      <div style={{ position:'fixed',
        top: Math.min(pos.top, window.innerHeight - 380),
        left: Math.min(Math.max(pos.left, 4), window.innerWidth - 292),
        background:'#fff', border:'1px solid #d1d1d1', borderRadius:6,
        boxShadow:'0 4px 16px rgba(0,0,0,.18)', zIndex:1000, width:280, padding:12 }}>
        {dt === 'numeric' ? (
          <>
            <div style={{ fontSize:12, fontWeight:700, color:'#374151', marginBottom:8 }}>Number Range</div>
            <div style={{ display:'flex', gap:8, marginBottom:10 }}>
              <input type="number" value={nMin} onChange={e=>setNMin(e.target.value)} placeholder="Min" style={{ flex:1, padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111' }} />
              <input type="number" value={nMax} onChange={e=>setNMax(e.target.value)} placeholder="Max" style={{ flex:1, padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111' }} />
            </div>
            <div style={{ display:'flex', gap:8 }}>
              <button onClick={() => onApplyNum(colIdx, nMin!==''?parseFloat(nMin):undefined, nMax!==''?parseFloat(nMax):undefined)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'none', background:'#0747bd', color:'#fff', cursor:'pointer', fontSize:12, fontWeight:600 }}>Apply</button>
              <button onClick={() => onApplyNum(colIdx, undefined, undefined)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:12 }}>Clear</button>
            </div>
          </>
        ) : dt === 'date' ? (
          <>
            <div style={{ fontSize:12, fontWeight:700, color:'#374151', marginBottom:8 }}>Date Range</div>
            <div style={{ display:'flex', flexDirection:'column', gap:6, marginBottom:10 }}>
              <input type="date" value={dFrom} onChange={e=>setDFrom(e.target.value)} style={{ padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111', colorScheme:'light' }} />
              <input type="date" value={dTo}   onChange={e=>setDTo(e.target.value)}   style={{ padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111', colorScheme:'light' }} />
            </div>
            <div style={{ display:'flex', gap:8 }}>
              <button onClick={() => onApplyDate(colIdx, dFrom?new Date(dFrom):undefined, dTo?new Date(dTo):undefined)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'none', background:'#0747bd', color:'#fff', cursor:'pointer', fontSize:12, fontWeight:600 }}>Apply</button>
              <button onClick={() => onApplyDate(colIdx, undefined, undefined)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:12 }}>Clear</button>
            </div>
          </>
        ) : (
          <>
            <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search..." style={{ width:'100%', padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', marginBottom:6, boxSizing:'border-box' as const, background:'#fff', color:'#111' }} />
            <div style={{ maxHeight:180, overflowY:'auto', marginBottom:8, border:'1px solid #e5e7eb', borderRadius:5 }}>
              <div onClick={() => setSelected(prev => prev.size === uniqueVals.length ? new Set() : new Set(uniqueVals))}
                style={{ padding:'5px 8px', display:'flex', alignItems:'center', gap:6, cursor:'pointer', borderBottom:'1px solid #f3f4f6', background:'#f9fafb' }}>
                <CssChk checked={selected.size === uniqueVals.length && uniqueVals.length > 0} />
                <span style={{ fontSize:11, fontWeight:600, color:'#374151' }}>Select All ({uniqueVals.length})</span>
              </div>
              {filtered.map(v => (
                <div key={v} onClick={() => setSelected(prev => { const s=new Set(prev); s.has(v)?s.delete(v):s.add(v); return s })}
                  style={{ padding:'4px 8px', display:'flex', alignItems:'center', gap:6, cursor:'pointer', fontSize:12, color:'#374151' }}
                  onMouseEnter={e=>(e.currentTarget as HTMLElement).style.background='#f3f4f6'}
                  onMouseLeave={e=>(e.currentTarget as HTMLElement).style.background='transparent'}>
                  <CssChk checked={selected.has(v)} />
                  {v || <em style={{ color:'#9ca3af' }}>(blank)</em>}
                </div>
              ))}
            </div>
            <div style={{ display:'flex', gap:8 }}>
              <button onClick={() => onApplyCol(colIdx, selected.size===uniqueVals.length?null:selected)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'none', background:'#0747bd', color:'#fff', cursor:'pointer', fontSize:12, fontWeight:600 }}>Apply</button>
              <button onClick={() => onApplyCol(colIdx, null)} style={{ flex:1, padding:'6px 0', borderRadius:5, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:12 }}>Clear</button>
            </div>
          </>
        )}
      </div>
    </>
  )
}

// ── Main ReportViewer ─────────────────────────────────────────────────────────
// ── DrillDown Panel — inline expansion below a data row ──────────────────────
// ── TaskDropdownBtn — matches old ExcelViewer TaskDropdown ────────────────────
function TaskDropdownBtn({ label, items, onItemClick, btnStyle }: {
  label: string; items: any[]
  onItemClick: (t: any) => void; btnStyle: React.CSSProperties
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h)
  }, [])
  return (
    <div ref={ref} style={{ position:'relative', display:'inline-block' }}>
      <button onClick={() => setOpen(v => !v)} style={{ ...btnStyle, display:'flex', alignItems:'center', gap:4 }}
        onMouseEnter={e => { e.currentTarget.style.background='#f9fafb'; e.currentTarget.style.borderColor='#0747bd'; (e.currentTarget as HTMLElement).style.color='#0747bd' }}
        onMouseLeave={e => { e.currentTarget.style.background='#fff'; e.currentTarget.style.borderColor='#d1d5db'; (e.currentTarget as HTMLElement).style.color='#374151' }}>
        {label} ▾
      </button>
      {open && (
        <div style={{ position:'absolute', top:'100%', left:0, zIndex:9999, background:'#fff', border:'1px solid #d1d5db', borderRadius:6, boxShadow:'0 4px 12px rgba(0,0,0,.12)', minWidth:160, marginTop:2 }}>
          {items.map((t: any) => (
            <div key={t.key} onClick={() => { onItemClick(t); setOpen(false) }}
              style={{ padding:'8px 14px', cursor:'pointer', fontSize:13, color:'#323130', whiteSpace:'nowrap' }}
              onMouseEnter={e => e.currentTarget.style.background='#f3f4f6'}
              onMouseLeave={e => e.currentTarget.style.background='transparent'}>
              {t.caption}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── DrillDown Panel ───────────────────────────────────────────────────────────
function DrillDownPanel({ info, onClose }: { info: LinkClickInfo; onClose: () => void }) {
  const svc = useAppService()
  const [page, setPage] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    svc.loadPage(info.name.trim(), info.ltype === 'report' ? 'report' : 'screen')
      .then(p => setPage(p))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [info.name, info.ltype])

  return (
    <div style={{ background: '#f5f3ff', borderLeft: '4px solid #7c3aed', minHeight: 200, maxHeight: 480, overflow: 'auto', position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 16px', background: '#7c3aed', color: '#fff' }}>
        <span style={{ fontWeight: 700, fontSize: 13 }}>⬇ {info.name}</span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 16 }}>✕</button>
      </div>
      {loading
        ? <div style={{ padding: 24, textAlign: 'center', color: '#7c3aed', fontSize: 13 }}>Loading…</div>
        : !page
          ? <div style={{ padding: 24, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Failed to load</div>
          : page._pageType === 'Report'
            ? <ReportViewer report={{ ...page, paramData: (page.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: info.params[p.paramName] ?? p.paramDefaultValue })) }} />
            : <div style={{ padding: 16 }}><span style={{ color: '#6b7280', fontSize: 12 }}>Form: {page.name}</span></div>
      }
    </div>
  )
}

export interface LinkClickInfo {
  ltype: string; name: string; lcate: string
  openType: 'Popup' | 'Tab' | 'DrillDown'
  popUp: boolean; refOnClose: boolean
  params: Record<string, any>
  rowIndex?: number
  popupWidth?: number; popupHeight?: number
}

// ── Editable cell input (Editable Cell = true) — follows the column's data type ──
//   numeric: digits / one decimal point / leading minus only, limited to the column's decimal
//            places; the Enter action receives a number
//   date:    a date picker; the value goes back in the format the data came in
//            (DD/MM/YYYY stays DD/MM/YYYY, ISO stays YYYY-MM-DD)
//   character: free text
// Enter saves (runs the cell's Enter action), Escape restores the original value.
const toIsoDate = (v: any): string => {
  const s = String(v ?? '').trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return ''
}
// Select-mode options: fixed list, or SQL (1st column = value, 2nd = label). :name placeholders are
// filled from app variables < report params < the current row. Cached per query + the values of the
// placeholders it uses, so a list that doesn't depend on the row is fetched once for the whole report.
const cellOptCache = new Map<string, Promise<{ value: string; label: string }[]>>()
// Display labels per report row (select → option label, date → DD/MM/YYYY), keyed by the row object;
// the action scope's { value, label } wrappers use them. Nothing is added to the row's columns.
const editedLabels = new WeakMap<object, Record<string, string>>()

function loadCellOptions(app: string, sql: string, values: Record<string, any>) {
  const names = Array.from(new Set((sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(m => m.slice(1).toLowerCase())))
  const lower: Record<string, any> = {}
  Object.entries(values).forEach(([k, v]) => { lower[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : (v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '' })
  const used: Record<string, any> = {}
  names.forEach(n => { used[n] = lower[n] ?? '' })
  const key = `${app}|${sql}|${JSON.stringify(used)}`
  if (!cellOptCache.has(key)) {
    cellOptCache.set(key, selectparam(app, sql, used).then(res => {
      const rows: any[] = res.data?.Data?.[0] ?? []
      const meta: any[] = res.data?.Data?.[1] ?? []
      const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
      const k2 = meta[1]?.name ?? k1
      return rows.map(r => ({ value: String(r[k1] ?? ''), label: String(r[k2] ?? '') }))
    }).catch(e => { cellOptCache.delete(key); console.warn('[editable cell] options SQL failed:', e?.response?.data?.message ?? e?.message); return [] }))
  }
  return cellOptCache.get(key)!
}

function SelectCell({ initialValue, onEnter, themeColor, alignment, listType, sql, list, app, values, onLabel }: {
  initialValue: string; onEnter: (val: any, label?: string) => void; themeColor: string; alignment?: string
  listType?: 'sql' | 'list'; sql?: string; list?: string; app: string; values: Record<string, any>
  onLabel?: (label: string) => void
}) {
  const [val, setVal] = useState(String(initialValue ?? ''))
  const [opts, setOpts] = useState<{ value: string; label: string }[] | null>(
    listType === 'sql' ? null : String(list ?? '').split(',').map(x => x.trim()).filter(Boolean).map(x => ({ value: x, label: x })))
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number } | null>(null)
  const cellRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const valuesKey = listType === 'sql' ? JSON.stringify(values) : ''
  useEffect(() => {
    if (listType !== 'sql' || !sql?.trim()) return
    let alive = true
    loadCellOptions(app, sql, values).then(o => { if (alive) setOpts(o) })
    return () => { alive = false }
  }, [listType, sql, app, valuesKey])  // eslint-disable-line react-hooks/exhaustive-deps

  // the current value stays selectable even when the list no longer contains it
  const all = opts && val && !opts.some(o => o.value === val) ? [{ value: val, label: val }, ...opts] : (opts ?? [])
  const label = all.find(o => o.value === val)?.label ?? val
  // the row's label for this column is known as soon as the options are — actions fired from any cell use it
  useEffect(() => { if (opts !== null && onLabel) onLabel(label) }, [opts, label])  // eslint-disable-line react-hooks/exhaustive-deps
  const ql = q.trim().toLowerCase()
  const shown = (ql ? all.filter(o => o.label.toLowerCase().includes(ql) || o.value.toLowerCase().includes(ql)) : all).slice(0, 300)

  const place = () => {
    const r = cellRef.current?.getBoundingClientRect(); if (!r) return
    const below = window.innerHeight - r.bottom - 8, above = r.top - 8
    const width = Math.max(r.width, 220)
    const left = Math.min(r.left, window.innerWidth - width - 8)
    setPos(below >= 220 || below >= above
      ? { left, top: r.bottom + 2, width, maxH: Math.min(320, below) }
      : { left, bottom: window.innerHeight - r.top + 2, width, maxH: Math.min(320, above) })
  }
  const openPopup = () => { place(); setQ(''); setHi(Math.max(0, all.findIndex(o => o.value === val))); setOpen(true) }
  const choose = (v: string) => { setVal(v); setOpen(false); onEnter(v, all.find(o => o.value === v)?.label ?? v) }   // choosing saves at once

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (cellRef.current?.contains(t) || listRef.current?.parentElement?.contains(t)) return
      setOpen(false)
    }
    const reposition = (e: Event) => { if (listRef.current && listRef.current.contains(e.target as Node)) return; setOpen(false) }
    document.addEventListener('mousedown', close, true)
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => { document.removeEventListener('mousedown', close, true); window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition) }
  }, [open])
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' }) }, [hi, open])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) choose(shown[hi].value) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); cellRef.current?.focus() }
  }

  return (
    <>
      <div ref={cellRef} tabIndex={0} role="combobox" aria-expanded={open} aria-haspopup="listbox"
        onClick={e => { e.stopPropagation(); open ? setOpen(false) : openPopup() }}
        onMouseDown={e => e.stopPropagation()}
        onKeyDown={e => { if (!open && (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === ' ')) { e.preventDefault(); openPopup() } }}
        style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', cursor: 'pointer', outline: 'none', fontSize: 13, minHeight: 18,
          justifyContent: alignment === 'right' ? 'flex-end' : alignment === 'center' ? 'center' : 'flex-start' }}
        onFocus={e => e.currentTarget.parentElement && (e.currentTarget.parentElement.style.outline = `2px solid ${themeColor}`)}
        onBlur={e => e.currentTarget.parentElement && (e.currentTarget.parentElement.style.outline = 'none')}>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: (alignment || 'left') as any, color: label ? 'inherit' : '#9ca3af' }}>
          {opts === null && !label ? 'Loading…' : label || '—'}
        </span>
        <span aria-hidden="true" style={{ fontSize: 9, color: '#6b7280', flexShrink: 0 }}>▼</span>
      </div>
      {open && pos && createPortal(
        <div onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
          style={{ position: 'fixed', left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, zIndex: 10000,
            background: '#fff', border: '1px solid #d1d5db', borderRadius: 8, boxShadow: '0 10px 28px rgba(0,0,0,.18)',
            display: 'flex', flexDirection: 'column', maxHeight: pos.maxH, overflow: 'hidden', fontFamily: 'inherit' }}>
          <div style={{ padding: 6, borderBottom: '1px solid #f1f5f9' }}>
            <input autoFocus value={q} placeholder="Search…" onKeyDown={onKey}
              onChange={e => { setQ(e.target.value); setHi(0) }}
              style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, outline: 'none' }} />
          </div>
          <div ref={listRef} role="listbox" style={{ overflowY: 'auto', padding: 4 }}>
            {opts === null ? <div style={{ padding: '8px 10px', fontSize: 12.5, color: '#6b7280' }}>Loading…</div>
              : shown.length === 0 ? <div style={{ padding: '8px 10px', fontSize: 12.5, color: '#6b7280' }}>No match</div>
              : shown.map((o, i) => (
                <div key={o.value + '|' + i} data-i={i} role="option" aria-selected={o.value === val}
                  onMouseEnter={() => setHi(i)} onClick={() => choose(o.value)}
                  style={{ padding: '6px 10px', fontSize: 13, borderRadius: 5, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
                    background: i === hi ? `${themeColor}18` : 'transparent', fontWeight: o.value === val ? 700 : 400, color: '#111827' }}>
                  <span style={{ width: 12, color: themeColor }}>{o.value === val ? '✓' : ''}</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.label}</span>
                </div>
              ))}
            {all.length > 300 && shown.length === 300 && <div style={{ padding: '6px 10px', fontSize: 11.5, color: '#9ca3af' }}>Showing 300 — type to narrow</div>}
          </div>
        </div>,
        document.body)}
    </>
  )
}

function EditableCell({ initialValue, onEnter, themeColor, dataType, alignment, decimal }: {
  initialValue: string
  onEnter: (val: any, label?: string) => void
  themeColor: string
  dataType?: string
  alignment?: string
  decimal?: number
}) {
  const isNum = dataType === 'numeric', isDate = dataType === 'date'
  const dmy = isDate && /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/.test(String(initialValue ?? '').trim())   // original format
  const dec = decimal !== undefined && decimal !== null && Number.isFinite(Number(decimal)) ? Math.max(0, Number(decimal)) : undefined
  // numbers start with the column's decimals (48 → 48.00) so they line up with the other rows
  const start = isDate ? toIsoDate(initialValue)
    : isNum && dec !== undefined && String(initialValue ?? '').trim() !== '' && Number.isFinite(Number(initialValue)) ? Number(initialValue).toFixed(dec)
    : String(initialValue ?? '')
  const [val, setVal] = useState(start)
  const [bad, setBad] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // numbers align right — a column left at the designer's default 'left' still shows right; 'center' is kept
  const align = isNum ? (String(alignment ?? '').toLowerCase() === 'center' ? 'center' : 'right') : (alignment || 'left')
  const numOk = (v: string) => {
    if (!/^-?\d*\.?\d*$/.test(v)) return false
    if (dec !== undefined) { const d = v.split('.')[1]; if (d && d.length > dec) return false; if (dec === 0 && v.includes('.')) return false }
    return true
  }
  const flash = () => { setBad(true); setTimeout(() => setBad(false), 450) }
  // date: the Enter action also fires after a date is picked — once the value is a complete date
  // (year ≥ 1900) and has settled (typing digit by digit passes through dates like 0002-…);
  // leaving the cell or Enter commits at once; the same date never fires twice
  const lastSent = useRef<string>(start)
  const dateTimer = useRef<number | undefined>(undefined)
  const cancelled = useRef(false)          // Escape: the blur that follows must not commit
  useEffect(() => () => window.clearTimeout(dateTimer.current), [])
  const dateReady = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1900
  const commitDate = (v: string) => {
    window.clearTimeout(dateTimer.current)
    if (v === lastSent.current) return
    if (v && !dateReady(v)) return
    lastSent.current = v
    if (!v) return onEnter('')
    const [y, m, d] = v.split('-')
    onEnter(dmy ? `${d}/${m}/${y}` : v, `${d}/${m}/${y}`)
  }
  // number / text: the Enter action fires only when the value really changed — Enter again with the
  // same value (or Enter without editing) does nothing. Numbers compare as numbers (12.5 = 12.50).
  const normNum = (v: string): string => {
    if (String(v).trim() === '') return ''
    const n = Number(v); if (!Number.isFinite(n)) return String(v)
    return String(dec !== undefined ? Number(n.toFixed(dec)) : n)
  }
  const lastValue = useRef<string>(isNum ? normNum(start) : start)
  const commit = () => {
    if (isNum) {
      if (val !== '' && (val === '-' || val === '.' || !Number.isFinite(Number(val)))) { flash(); return }
      const key = normNum(val)
      if (key === lastValue.current) return
      lastValue.current = key
      return onEnter(key === '' ? '' : Number(key))
    }
    if (isDate) return commitDate(val)
    if (val === lastValue.current) return
    lastValue.current = val
    onEnter(val)
  }
  return (
    <input
      ref={inputRef}
      type={isDate ? 'date' : 'text'}
      inputMode={isNum ? (dec === 0 ? 'numeric' : 'decimal') : undefined}
      value={val}
      title={isNum ? `Number${dec !== undefined ? ` · ${dec} decimal${dec === 1 ? '' : 's'}` : ''} — Enter to save` : 'Enter to save'}
      onChange={e => {
        const v = e.target.value
        if (isNum && !numOk(v)) { flash(); return }      // letters / extra decimals are refused
        setVal(v)
        if (isDate) {
          window.clearTimeout(dateTimer.current)
          if (dateReady(v)) dateTimer.current = window.setTimeout(() => commitDate(v), 500)
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); commit() }
        if (e.key === 'Escape') { window.clearTimeout(dateTimer.current); cancelled.current = true; setVal(start); inputRef.current?.blur() }
      }}
      onClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      style={{
        width: '100%', border: 'none', outline: 'none',
        background: bad ? '#fee2e2' : 'transparent', font: 'inherit', fontSize: 13,
        color: 'inherit', padding: '0 2px', transition: 'background .15s',
        textAlign: align as any,
        caretColor: themeColor,
        ...(isDate ? {} : { WebkitAppearance: 'none', appearance: 'none' }),
        boxShadow: 'none', borderRadius: 0,
      }}
      onFocus={e => e.currentTarget.parentElement && (e.currentTarget.parentElement.style.outline = `2px solid ${themeColor}`)}
      onBlur={e => {
        if (e.currentTarget.parentElement) e.currentTarget.parentElement.style.outline = 'none'
        if (cancelled.current) { cancelled.current = false; return }
        if (isDate) commitDate(e.currentTarget.value)
      }}
    />
  )
}

// ── Collapse/Expand dropdown button ──────────────────────────────────────────
function CollapseBtn({ isAllCollapsed, maxLevel, onCollapse, onExpand, btnS }: {
  isAllCollapsed: boolean; maxLevel: number
  onCollapse: (l: number) => void; onExpand: (l: number) => void
  btnS: React.CSSProperties
}) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{ position:'relative', display:'inline-block' }}>
      <button style={{ ...btnS, display:'flex', alignItems:'center', gap:5 }} onClick={() => setOpen(o => !o)}>
        {isAllCollapsed ? '➕' : '➖'} {isAllCollapsed ? 'Expand' : 'Collapse'}
        <span style={{ fontSize:9, opacity:.7 }}>▼</span>
      </button>
      {open && (
        <>
          <div style={{ position:'fixed', inset:0, zIndex:199 }} onClick={() => setOpen(false)} />
          <div style={{ position:'absolute', top:'100%', left:0, marginTop:3, background:'#fff', border:'1px solid #e5e7eb', borderRadius:6, boxShadow:'0 6px 20px rgba(0,0,0,.15)', zIndex:200, minWidth:170, overflow:'hidden' }}>
            <div style={{ padding:'4px 10px', fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.05em', borderBottom:'1px solid #f3f4f6' }}>Collapse</div>
            {Array.from({ length: maxLevel }, (_, l) => (
              <div key={`cl${l}`} onClick={() => { onCollapse(l); setOpen(false) }}
                style={{ padding:'7px 14px', fontSize:13, cursor:'pointer', color:'#374151', display:'flex', alignItems:'center', gap:8 }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f3f6ff'}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background='transparent'}>
                <span style={{ fontSize:11, color:'#9ca3af', minWidth:14 }}>➖</span>
                {l === 0 ? 'Collapse All' : `Level ${l + 1} & below`}
              </div>
            ))}
            <div style={{ padding:'4px 10px', fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.05em', borderTop:'1px solid #f3f4f6', borderBottom:'1px solid #f3f4f6', marginTop:2 }}>Expand</div>
            {Array.from({ length: maxLevel }, (_, l) => (
              <div key={`el${l}`} onClick={() => { onExpand(l); setOpen(false) }}
                style={{ padding:'7px 14px', fontSize:13, cursor:'pointer', color:'#374151', display:'flex', alignItems:'center', gap:8 }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.background='#f3f6ff'}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.background='transparent'}>
                <span style={{ fontSize:11, color:'#9ca3af', minWidth:14 }}>➕</span>
                {l === 0 ? 'Expand All' : `Level ${l + 1} & below`}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function ReportViewerInner({ report = {} as ReportData, onLinkClick, refreshSignal, autoRun, onBack, onCaptionChange, onRowSelect, onCellClick, feedParams, feedSignal, external }: {
  report: ReportData
  onLinkClick?: (info: LinkClickInfo) => void
  refreshSignal?: number
  autoRun?: boolean
  onBack?: () => void
  onCaptionChange?: (caption: string) => void
  onRowSelect?: (row: any) => void
  onCellClick?: (cname: string, row: any, isLink?: boolean) => boolean | void
  feedParams?: Record<string, any>   // param values pushed in from a master screen (composite page)
  feedSignal?: number                // bump to (re)run with feedParams
  external?: boolean                 // params come from outside — don't open the param modal / auto-run on mount
}) {
  const { app } = useAuthStore()
  const svc = useAppService()
  // Reactive themeColor — re-reads CSS var whenever it changes (e.g. user picks a theme)
  const [themeColor, setThemeColor] = useState<string>(() => {
    const css = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
    return css || (window as any).__cssAppPrimary || svc?.profile?.theme?.light?.primary || '#106ebe'
  })
  useEffect(() => {
    const update = () => {
      const c = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
      if (c) setThemeColor(c)
    }
    // MutationObserver — watches style attribute on <html> for --css-primary changes
    const obs = new MutationObserver(update)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    update() // run once on mount in case var already set
    return () => obs.disconnect()
  }, [svc?.profile?.theme?.light?.primary])
  // Safe read — report may be undefined despite types (race condition / tab restore)
  const rowH = Number((report as any)?.rowHeight ?? 28) || 28
  const storageKey = `css_rpt_params_${(report as any)?.rname ?? (report as any)?.iviewId ?? 'default'}`

  const initParams = useCallback((skipStorage = false) => {
    // Parameter Expression → its value. Same helper functions as form expressions (today(), now(),
    // year(), toDate() …) plus the app variables (username, finyear …). A parameter WITH an
    // expression always shows the expression's result — never the value remembered in localStorage.
    const scope: Record<string, any> = { ...EXPR_BUILTINS, ...(svc?.variables ?? {}) }
    const keys = Object.keys(scope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
    const evalExpr = (pd: any): any => {
      const expr = String(pd.paramExpression ?? '').trim()
      if (!expr) return undefined
      try {
        // eslint-disable-next-line no-new-func
        const result = new Function(...keys, `"use strict"; return (${expr})`)(...keys.map(k => scope[k]))
        if (result === undefined || result === null) return undefined
        let v = String(result)
        // date params hold DD/MM/YYYY — today() etc. return YYYY-MM-DD
        const iso = pd.paramDataType === 'date' ? v.match(/^(\d{4})-(\d{2})-(\d{2})/) : null
        if (iso) v = `${iso[3]}/${iso[2]}/${iso[1]}`
        return v
      } catch (e: any) {
        console.warn(`[report param] expression of "${pd.paramName}" failed:`, expr, '—', e?.message ?? e)
        return undefined
      }
    }
    const fallback = (pd: any): any => {
      const v = pd.paramDefaultValue ?? ''
      if (!v && pd.paramDataType === 'date') {
        const n = new Date(); return `${String(n.getDate()).padStart(2,'0')}/${String(n.getMonth()+1).padStart(2,'0')}/${n.getFullYear()}`
      }
      return v
    }
    const hasExpr = (pd: any) => !!String(pd.paramExpression ?? '').trim()

    // Restore from last session — skipped for drilldown (autoRun) so injected defaults win.
    // Only params WITHOUT an expression are restored; expression params are always re-evaluated.
    if (!skipStorage) {
      try {
        const saved = localStorage.getItem(storageKey)
        if (saved) {
          const parsed = JSON.parse(saved) as Record<string, any>
          const ok = (report?.paramData ?? []).every(pd =>
            pd.paramModeOfEntry?.toLowerCase() === 'button' || hasExpr(pd) || parsed[pd.paramName] !== undefined
          )
          if (ok) {
            const result = { ...parsed }
            ;(report?.paramData ?? []).forEach(pd => {
              if (hasExpr(pd)) result[pd.paramName] = evalExpr(pd) ?? fallback(pd)
            })
            return result
          }
        }
      } catch {}
    }
    // Fresh: expression → default value → (date) today
    const p: Record<string,any> = {}
    ;(report?.paramData ?? []).forEach(pd => {
      if (pd.paramModeOfEntry?.toLowerCase() === 'button') return  // Button params have no stored value
      p[pd.paramName] = (hasExpr(pd) ? evalExpr(pd) : undefined) ?? fallback(pd)
    })
    return p
  }, [report?.paramData, storageKey, svc?.variables])
  // autoRun + feedParams (link / report action / drilldown): the passed values from the start — the param bar and
  // its select lists see them at once (else the list loads with the expression / first value and keeps that)
  const withFeed = (base: Record<string, any>) => {
    if (!autoRun || !feedParams || !Object.keys(feedParams).length) return base
    const names = (report?.paramData ?? []).map((p: any) => p.paramName as string)
    const out = { ...base }
    Object.entries(feedParams).forEach(([k, v]) => { const m = k in out ? k : names.find(n => n.toLowerCase() === k.toLowerCase()); if (m) out[m] = v })
    return out
  }
  const [paramValues,    setParamValues]    = useState<Record<string,any>>(() => withFeed(initParams(autoRun)))
  // params passed in by a link / report action (feedParams + autoRun): their select lists keep that value
  const fedNames = useMemo(() => new Set(autoRun ? Object.keys(feedParams ?? {}).map(k => k.toLowerCase()) : []), [autoRun, feedParams])
  const [appliedParams,  setAppliedParams]  = useState<Record<string,any>>({})
  // prevParams: the appliedParams from the previous Apply — available in action scripts as prevParams / getPrevParam
  // Seeded synchronously from localStorage whenever storageKey is known — so even the very first auto-run has values
  const prevParamsRef = useRef<Record<string, any>>({})
  const prevParamsSeedKey = useRef<string>('')
  if (storageKey && !storageKey.endsWith('_default') && prevParamsSeedKey.current !== storageKey) {
    prevParamsSeedKey.current = storageKey
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) prevParamsRef.current = JSON.parse(saved) as Record<string, any>
    } catch {}
  }
  const [paramModalOpen, setParamModalOpen] = useState(false)

  // Sanitize param values — remove DOM/Window/circular objects
  const sanitizeParams = (p: Record<string, any>): Record<string, any> => {
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(p)) {
      try {
        if (v === null || v === undefined) { out[k] = v; continue }
        if (typeof v !== 'object') { out[k] = v; continue }
        if (v instanceof Element || v instanceof Node) continue
        if (v === globalThis || v === window) continue
        // Try to detect other circular/non-serializable objects
        JSON.stringify(v)
        out[k] = v
      } catch { /* skip circular */ }
    }
    return out
  }

  const safeSetParamValues = (updater: Record<string, any> | ((prev: Record<string, any>) => Record<string, any>)) => {
    if (typeof updater === 'function') {
      setParamValues(prev => sanitizeParams(updater(prev)))
    } else {
      setParamValues(sanitizeParams(updater))
    }
  }
  const [rows,     setRows]     = useState<any[]>([])
  useEffect(() => { setCardLimit(100) }, [rows])   // new data → card view starts at the first 100 again
  // Live snapshot of the inputs printReport() needs — refreshed every render so
  // reportHtml() (called from action scripts) always sees the current data.
  const summaryValsRef = useRef<Record<string, any>[]>([])   // Report Summary rows for print / Excel / reportHtml()
  const printArgsRef = useRef<{ data: any[]; cols: any[]; annotated: any[]; grps: any[] }>({ data: [], cols: [], annotated: [], grps: [] })
  const [running,  setRunning]  = useState(false)
  const [error,    setError]    = useState<string|null>(null)
  const [executed, setExecuted] = useState(false)

  // ── Pagination state ──
  const usePagination  = report?.pagination ?? false
  const eachPageCall   = report?.eachPageCall ?? false
  const [currentPage,  setCurrentPage]  = useState(1)
  const [pageSize,     setPageSize]     = useState<number>(report?.perPageCount ?? 20)
  // server-side: track whether more rows exist beyond current page
  const [hasMoreRows,  setHasMoreRows]  = useState(false)

  // ── Column state ──
  // Resolve {paramName} placeholders in column captions using current applied params
  // e.g. caption "Ledger {disname}" → "Ledger Expences"
  const resolveCaptions = useCallback((cols: ColDef[]): ColDef[] => {
    const appVars: Record<string, any> = (svc as any)?.variables ?? {}
    const hasData = Object.keys(appliedParams).length > 0 || Object.keys(appVars).length > 0
    if (!hasData) return cols
    return cols.map(c => {
      const cap = c.caption ?? c.cname
      if (!cap.includes('{')) return c
      const resolved = cap.replace(/\{(\w+)\}/g, (_m: string, k: string) => {
        // Priority: appliedParams (report param values) then appVars (application variables)
        if (appliedParams[k] !== undefined) return String(appliedParams[k])
        const av = appVars[k] ?? appVars[k.toLowerCase()] ?? appVars[k.toUpperCase()]
        if (av !== undefined) return String(av)
        return `{${k}}`
      })
      return resolved !== cap ? { ...c, caption: resolved } : c
    })
  }, [appliedParams, svc])

  const allCols = useMemo(() => {
    const base = (report?.column ?? []).filter(c => !c.hidden)
    // Enforce minimum column width (colWith < 60 treated as character-unit → convert to px)
    return base.map(c => ({
      ...c,
      colWith: c.colWith && c.colWith < 60 ? Math.max(60, c.colWith * 8) : c.colWith
    }))
  }, [report?.column])
  const [hiddenCols, setHiddenCols] = useState<Set<number>>(new Set())
  const visCols = useMemo(() => {
    const visible = allCols.filter((_, i) => !hiddenCols.has(i))
    return resolveCaptions(visible)
  }, [allCols, hiddenCols, resolveCaptions])

  // ── Column resize ──
  const [colWidths,        setColWidths]        = useState<Map<number,number>>(new Map())
  const [resizingCol,      setResizingCol]       = useState<number|null>(null)
  const [resizeStartX,     setResizeStartX]      = useState(0)
  const [resizeStartW,     setResizeStartW]      = useState(0)
  const [hoveredResize,    setHoveredResize]     = useState<number|null>(null)
  const getColW = (i: number) => colWidths.get(i) ?? visCols[i]?.colWith ?? 120

  useEffect(() => {
    if (resizingCol === null) return
    const onMove = (e: MouseEvent) => { const w = Math.max(40, resizeStartW + (e.clientX - resizeStartX)); setColWidths(p => new Map(p).set(resizingCol, w)) }
    const onUp = () => setResizingCol(null)
    document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
  }, [resizingCol, resizeStartX, resizeStartW])

  // ── Sorting ──
  const [sortCol, setSortCol] = useState<number|null>(null)
  const [sortDir, setSortDir] = useState<'asc'|'desc'|null>(null)
  const handleSort = (i: number) => {
    if (sortCol === i) { if (sortDir==='asc') setSortDir('desc'); else if (sortDir==='desc') { setSortCol(null); setSortDir(null) } else setSortDir('asc') }
    else { setSortCol(i); setSortDir('asc') }
  }

  // ── Filters ──
  const [colFilters,  setColFilters]  = useState<Map<number, Set<string>>>(new Map())
  const [numFilters,  setNumFilters]  = useState<Map<number, { min?: number; max?: number }>>(new Map())
  const [dateFilters, setDateFilters] = useState<Map<number, { from?: Date; to?: Date }>>(new Map())
  const [colSearchVals, setColSearchVals] = useState<Map<number, string>>(new Map())
  const [filterPopup, setFilterPopup] = useState<{ colIdx: number; pos: { top: number; left: number } }|null>(null)
  const [globalSearch, setGlobalSearch] = useState('')
  // Card view (like the form List View): always on phones / narrow screens; elsewhere the report's
  // Default View (Table unless set to Card). The ☰ Table / ⊞ Cards button shows only when the
  // report's "Table/Card Button Hidden" is off.
  const startCard = () => window.innerWidth <= 900 || (report as any)?.tableCardView === 'card'
  const [cardView, setCardView]   = useState(startCard)
  const viewToggle = (report as any)?.viewToggleHidden === false
  useEffect(() => { setCardView(startCard()) }, [(report as any)?.rname, (report as any)?.tableCardView])  // eslint-disable-line react-hooks/exhaustive-deps
  const [cardLimit, setCardLimit] = useState(100)
  // Card expand / collapse: rows whose state differs from the report's default (expanded / collapsed)
  const [cardFlip, setCardFlip] = useState<Set<string>>(new Set())   // keys: c<row> per card, r<seg>:<line> per row of cards
  // Narrow screens: one toolbar row (Filters, Refresh, ⋮); the other buttons in the ⋮ menu
  const [narrow, setNarrow]     = useState(() => window.innerWidth <= 640)
  const [moreOpen, setMoreOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)     // Export ▾ dropdown
  const [exporting, setExporting]   = useState('')
  // Param In Header: collapse / expand (remembered per report; collapsed by default on phones)
  const phdrKey = `css_rpt_phdr_${(report as any)?.rname ?? ''}`
  const [paramHdrOpen, setParamHdrOpen] = useState<boolean>(() => {
    try { const v = localStorage.getItem(phdrKey); if (v === '1' || v === '0') return v === '1' } catch {}
    return window.innerWidth > 640
  })
  const toggleParamHdr = () => setParamHdrOpen(o => { try { localStorage.setItem(phdrKey, o ? '0' : '1') } catch {} ; return !o })
  // Card view: cards per row on desktop (phones ≤ 640 px: always one)
  const cardCollapseMode: string = (report as any)?.cardCollapse ?? 'none'
  const cardCollapsible = cardCollapseMode === 'expanded' || cardCollapseMode === 'collapsed'
  const cardRowTogether = (report as any)?.cardCollapseRow === true   // cards of one grid row open / close together
  let cardClosedNow = false, cardShownOne = false     // scratch while rendering one card
  const cardCols = narrow ? 1 : Math.max(1, Math.min(6, Math.round(Number((report as any)?.cardsPerRow) || 1)))
  const moreRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = () => setNarrow(window.innerWidth <= 640)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  useEffect(() => {
    if (!moreOpen) return
    const close = (e: MouseEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false) }
    document.addEventListener('mousedown', close, true)
    return () => document.removeEventListener('mousedown', close, true)
  }, [moreOpen])
  // phones / narrow → cards; back to a wide screen → the report's Table/Card Default View again
  // (only when the width crosses 900px, so the ☰ Table / ⊞ Cards choice on a wide screen stays)
  const wasSmallRef = useRef(window.innerWidth <= 900)
  useEffect(() => {
    const h = () => {
      const small = window.innerWidth <= 900
      if (small && !wasSmallRef.current) setCardView(true)
      else if (!small && wasSmallRef.current) setCardView((report as any)?.tableCardView === 'card')
      wasSmallRef.current = small
    }
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [(report as any)?.tableCardView])  // eslint-disable-line react-hooks/exhaustive-deps


  const applyColFilter = (i: number, sel: Set<string>|null) => {
    setColFilters(p => { const m = new Map(p); sel ? m.set(i, sel) : m.delete(i); return m })
    setFilterPopup(null)
  }
  const applyNumFilter = (i: number, min?: number, max?: number) => {
    setNumFilters(p => { const m = new Map(p); (min!==undefined||max!==undefined) ? m.set(i,{min,max}) : m.delete(i); return m })
    setFilterPopup(null)
  }
  const applyDateFilter = (i: number, from?: Date, to?: Date) => {
    setDateFilters(p => { const m = new Map(p); (from||to) ? m.set(i,{from,to}) : m.delete(i); return m })
    setFilterPopup(null)
  }
  const clearAllFilters = () => { setColFilters(new Map()); setNumFilters(new Map()); setDateFilters(new Map()) }
  const hasFilters = colFilters.size > 0 || numFilters.size > 0 || dateFilters.size > 0 || !!globalSearch

  // ── Frozen columns ──
  const [frozen, setFrozen] = useState(0)
  const [colMenu, setColMenu] = useState<{col:number; x:number; y:number}|null>(null)
  // Global tooltip state — single instance for entire table
  const [activeTooltip, setActiveTooltip] = useState<{col:ColDef; row:any; x:number; y:number}|null>(null)
  const [tooltipContent, setTooltipContent] = useState('')
  const [tooltipTableData, setTooltipTableData] = useState<any[]|null>(null)
  const [tooltipTableTitle, setTooltipTableTitle] = useState('')
  const [tooltipFetched, setTooltipFetched] = useState(false)

  // ── Grouping ──
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const didDefaultCollapse = useRef(false)
  // Dynamic groups: overrides report.groups when user changes grouping at runtime
  const [dynGroups, setDynGroups] = useState<GroupDef[] | null>(null)
  const groups: GroupDef[] = dynGroups ?? report?.groups ?? []
  const toggleGroup = (key: string) => setCollapsedGroups(p => { const s=new Set(p); s.has(key)?s.delete(key):s.add(key); return s })
  const hasGroups = groups.length > 0

  // ── Cell selection ──
  const [selectedCells, setSelectedCells] = useState<Set<string>>(new Set())
  const [isDragging,  setIsDragging]  = useState(false)
  const dragOrigin  = useRef<{x:number;y:number}|null>(null)
  const dragRafRef  = useRef<number>(0)
  const selStartRef = useRef<{r:number;c:number}|null>(null)

  // Global mousemove: use elementFromPoint to find exact cell under cursor
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragOrigin.current || !selStartRef.current) return
      const dx = e.clientX - dragOrigin.current.x
      const dy = e.clientY - dragOrigin.current.y
      const moved = Math.sqrt(dx*dx + dy*dy) > 8
      if (!isDragging && !moved) return
      if (!isDragging && moved) setIsDragging(true)

      const el = document.elementFromPoint(e.clientX, e.clientY)
      const td = el?.closest('[data-cell-r]') as HTMLElement | null
      if (!td) return
      const r = parseInt(td.getAttribute('data-cell-r') ?? '-1')
      const c = parseInt(td.getAttribute('data-cell-c') ?? '-1')
      if (r < 0 || c < 0) return

      const start = selStartRef.current
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = requestAnimationFrame(() => {
        const cells = new Set<string>()
        const r1=Math.min(start.r, r), r2=Math.max(start.r, r)
        // Lock to start column — drag extends vertically only
        for (let rr=r1; rr<=r2; rr++) cells.add(`${rr}:${start.c}`)
        setSelectedCells(cells)
      })
    }
    const cancel = () => {
      dragOrigin.current = null; selStartRef.current = null
      cancelAnimationFrame(dragRafRef.current)
      setIsDragging(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', cancel)
    window.addEventListener('scroll', cancel, true)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', cancel)
      window.removeEventListener('scroll', cancel, true)
    }
  }, [isDragging])

  // Escape clears cell selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedCells(new Set()) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const showCheckbox = !(report?.hiddenCBox ?? false)   // hiddenCBox=false → show, hiddenCBox=true → hide
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set())

  // Report Properties: Pivot (showPivot) and Chart (showChart) — separate toolbar buttons / tabs.
  // Older reports: showPivotChart for both. Off → no toolbar button, but Default View still opens it.
  const legacyPivotChart = (report as any)?.showPivotChart !== false
  // View Switch (Report Properties): default = toolbar Pivot / Chart / Report buttons · onebyone = Table, then every
  // Pivot and Chart below it in one scroll · tabs = Table | Pivot | Chart tabs
  const viewSwitch: 'default' | 'onebyone' | 'tabs' = (report as any)?.viewSwitch === 'tabs' ? 'tabs' : (report as any)?.viewSwitch === 'onebyone' ? 'onebyone' : 'default'
  const showPivot = (report as any)?.showPivot ?? legacyPivotChart
  const showChart = (report as any)?.showChart ?? legacyPivotChart
  // Report Properties: Pivot / Chart User Config (default true) — false: the fixed design only, no
  // Show Fields / ⚙ Fields / Clear all in that view
  const pivotUserCfg = (report as any)?.pivotUserConfig !== false
  const chartUserCfg = (report as any)?.chartUserConfig !== false

  // a report action's setView (e.g. OnParameterDone, before the first run) wins over the Default View
  const viewByActionRef = useRef(false)
  // Auto-open on load when Default View = Pivot / Chart
  useEffect(() => {
    const dv = (report as any)?.defaultView
    if ((dv === 'pivot' || dv === 'chart') && executed && !pivotPanelOpen && viewSwitch !== 'onebyone' && !viewByActionRef.current) {
      // Default View decides — even when that view's toolbar button is hidden (Report Properties: Pivot / Chart off)
      const kind: 'pivot' | 'chart' = dv === 'chart' ? 'chart' : 'pivot'
      const hasMeas = hasMeasOf(kind)
      setPvView(kind)
      setPivotPanelOpen(true)
      setPivotTab(!hasMeas && (kind === 'chart' ? chartUserCfg : pivotUserCfg) ? 'fields' : kind)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executed])
  const [colVisOpen, setColVisOpen] = useState(false)
  const [groupPanelOpen, setGroupPanelOpen] = useState(false)
  const [pivotPanelOpen, setPivotPanelOpen] = useState(false)
  const [pvView, setPvView] = useState<'pivot' | 'chart'>('pivot')   // which toolbar button opened the panel (Pivot / Chart)
  const [pivotSidebarOpen, setPivotSidebarOpen] = useState(() => {
    // Hide sidebar by default when measures already pre-configured
    const hasMeas = ((report as any)?.pivot ?? []).some((p: any) => p.role === 'measure')
    return !hasMeas
  })
  // Pivot state — which cols are rows/columns/measures
  // Field used as Dimension / Measure regardless of its data type — starts from the report's Pivot tab (⇄),
  // the user can move fields here too
  // Aggregation per measure: sum (numeric default) · count · avg · min · max · value (text / date default:
  // the cell shows the value itself — e.g. plan / actual dates per process)
  const pivotBoxRef = useRef<HTMLDivElement>(null)
  const oboRef = useRef<HTMLDivElement>(null)   // View Switch One By One: the Pivot / Chart sections below the table   // the pivot table / chart box — Print / PDF / Image / Excel of the pivot
  // pivot report-group bands: collapsed per band (key) or per level (toolbar Collapse ▾); else the group's Default Collapse
  const [pvColl, setPvColl] = useState<{ lv: Record<number, boolean>; key: Record<string, boolean> }>(() => ({ lv: {}, key: {} }))
  const pvSetLevels = (from: number, val: boolean) => setPvColl(p => {
    const lv = { ...p.lv }; for (let l = from; l < Math.max(groups.length, 1); l++) lv[l] = val
    const key = Object.fromEntries(Object.entries(p.key).filter(([k]) => Number(k.split(':')[0]) < from))
    return { lv, key }
  })
  const [pivotBusy, setPivotBusy] = useState('')
  // the pivot's Print / PDF / Image / Excel — set while the pivot panel shows a pivot, used by the main toolbar's Print / Export
  const pivotExportRef = useRef<null | ((fmt: 'print' | 'pdf' | 'image' | 'excel') => Promise<void>)>(null)
  // Order By per ROWS / COLUMNS field: { by: column ('' = data order), dir } — starts from the report's Pivot tab
  // ── Field config (Rows / Columns / Measure / aggregation / Order By) — SEPARATE for the Pivot and the Chart ──
  // Pivot: the report's Pivot tab. Chart: the Chart config (X axis → Rows, Y axis → Measure), else empty.
  // The ⚙ Fields screen edits the config of the view that is open; pivotRows / setPivotRows … read and write that one.
  type PvCfg = { rows: string[]; cols: string[]; meas: string[]; agg: Record<string, string>; order: Record<string, { by: string; dir: 'asc' | 'desc' }>; kind: Record<string, 'dim' | 'measure'>; split?: Record<string, string> }
  // ── Several named configs per view (css-dev Pivot tab / Chart tab: name, caption, fields) — the user picks one ──
  type PvViewDef = { id: string; name?: string; caption?: string; fields?: any[]; defaultType?: string; title?: string }
  const pivotViewList: PvViewDef[] = Array.isArray((report as any)?.pivotViews) && (report as any).pivotViews.length
    ? (report as any).pivotViews : [{ id: 'default', caption: 'Pivot', fields: (report as any)?.pivot ?? [] }]
  const chartViewList: PvViewDef[] = Array.isArray((report as any)?.chartViews) && (report as any).chartViews.length
    ? (report as any).chartViews
    : [{ id: 'default', caption: 'Chart', fields: (report as any)?.chartConfig?.fields, defaultType: (report as any)?.chartConfig?.defaultType, title: (report as any)?.chartConfig?.title }]
  const viewListOf = (k: 'pivot' | 'chart') => k === 'chart' ? chartViewList : pivotViewList
  const [pvActive, setPvActive] = useState<{ pivot: string; chart: string }>(() => ({ pivot: pivotViewList[0].id, chart: chartViewList[0].id }))
  const cfgKey = (k: 'pivot' | 'chart') => `${k}:${pvActive[k]}`
  const [pvCfg, setPvCfg] = useState<Record<string, PvCfg>>(() => {
    // one PivotData[] list (css-dev Pivot tab / Chart tab fields) → a config
    const fromList = (pv: any[]): PvCfg => {
      const col = (role: string) => pv.filter((p: any) => p?.role === role).map((p: any) => p.column).filter(Boolean)
      return {
        rows: col('row'), cols: col('column'), meas: col('measure'),
        agg: Object.fromEntries(pv.filter((p: any) => p?.role === 'measure' && p.column && p.agg).map((p: any) => [p.column, p.agg])),
        order: Object.fromEntries(pv.filter((p: any) => (p?.role === 'row' || p?.role === 'column') && p.column && p.orderBy).map((p: any) => [p.column, { by: p.orderBy, dir: p.orderDir === 'desc' ? 'desc' : 'asc' }])),
        kind: Object.fromEntries(pv.filter((p: any) => p?.role === 'kind' && p.column).map((p: any) => [p.column, p.kind])),
        split: Object.fromEntries(pv.filter((p: any) => p?.role !== 'kind' && p.column && p.split).map((p: any) => [p.column, String(p.split)])),
      }
    }
    const out: Record<string, PvCfg> = {}
    pivotViewList.forEach(v => { out[`pivot:${v.id}`] = fromList(v.fields ?? []) })
    // Chart: only its own fields (X axis → Rows, Y axis → Measure for older reports) — never the Pivot's; none → empty
    const cc = (report as any)?.chartConfig ?? {}
    chartViewList.forEach(v => {
      out[`chart:${v.id}`] = Array.isArray(v.fields) ? fromList(v.fields)
        : { rows: cc.xAxis ? [cc.xAxis] : [], cols: [], meas: Array.isArray(cc.yAxis) ? cc.yAxis.filter(Boolean) : [], agg: {}, order: {}, kind: {} }
    })
    return out
  })
  const EMPTY_CFG: PvCfg = { rows: [], cols: [], meas: [], agg: {}, order: {}, kind: {} }
  const cfgOf = (k: 'pivot' | 'chart') => pvCfg[cfgKey(k)] ?? EMPTY_CFG
  const curCfg = cfgOf(pvView)
  const pvSetter = <K extends keyof PvCfg>(k: K) => (v: PvCfg[K] | ((prev: PvCfg[K]) => PvCfg[K])) => {
    const key = cfgKey(pvView)
    setPvCfg(all => { const cur = all[key] ?? EMPTY_CFG; const nv = typeof v === 'function' ? (v as (p: PvCfg[K]) => PvCfg[K])(cur[k]) : v; return { ...all, [key]: { ...cur, [k]: nv } } })
  }
  const setPivotRows = pvSetter('rows')
  const setPivotCols = pvSetter('cols')
  const setPivotMeasures = pvSetter('meas')
  const setPivotAgg = pvSetter('agg')
  const setPivotOrder = pvSetter('order')
  const setPivotKind = pvSetter('kind')   // ⇄ Dimension / Measure — per view too
  const activeChartView = chartViewList.find(v => v.id === pvActive.chart) ?? chartViewList[0]
  // pick another config of the open view (Pivot / Chart dropdown)
  const selectPvConfig = (id: string) => {
    setPvActive(a => ({ ...a, [pvView]: id }))
    if (pvView === 'chart') { const v = chartViewList.find(x => x.id === id); setChartType(((v?.defaultType as any) || 'bar')) }
    const has = id === '__all__' || (pvCfg[`${pvView}:${id}`]?.meas.length ?? 0) > 0
    setPivotTab(!has && (pvView === 'chart' ? chartUserCfg : pivotUserCfg) ? 'fields' : pvView)
  }
  const [pivotTab,     setPivotTab]     = useState<'fields'|'pivot'|'chart'>(() => {
    const hasPivot = ((report as any)?.pivot ?? []).some((p: any) => p.role === 'measure')
    return hasPivot ? 'pivot' : 'fields'
  })
  const [chartType,    setChartType]    = useState<'bar'|'line'|'area'|'pie'|'stacked'>(() =>
    ((((report as any)?.chartViews?.[0]?.defaultType) ?? (report as any)?.chartConfig?.defaultType) as any) || 'bar'
  )
  const chartTypeState = chartType, pivotTabState = pivotTab   // the panel function below shadows these per config
  const PV_ALL = '__all__'                                      // dropdown / tab "All": every config of the view, one below the other
  const showAllCfg = pivotPanelOpen && pvActive[pvView] === PV_ALL
  const hasMeasOf = (k: 'pivot' | 'chart') => pvActive[k] === PV_ALL || cfgOf(k).meas.length > 0
  // ── Report action: setView / getView / getViewConfig (script) and the View command ──
  // curViewRef: the view on screen — also updated at once by setView, so a getView() right after it reads the new one
  const cfgNameOf = (k: 'pivot' | 'chart', id: string) => id === PV_ALL ? 'All' : (() => { const d = viewListOf(k).find(x => x.id === id); return String(d?.name || d?.caption || id || '') })()
  const curViewRef = useRef<{ view: 'table' | 'card' | 'pivot' | 'chart'; config: string }>({ view: 'table', config: '' })
  curViewRef.current = pivotPanelOpen ? { view: pvView, config: cfgNameOf(pvView, pvActive[pvView]) } : { view: cardView ? 'card' : 'table', config: '' }
  const setViewRef = useRef<(view: any, config?: any) => boolean>(() => false)
  setViewRef.current = (view: any, config?: any): boolean => {
    const v = String(view ?? '').trim().toLowerCase()
    if (['table', 'report', 'rows', 'card', 'cards', 'pivot', 'chart'].includes(v)) viewByActionRef.current = true
    if (v === 'table' || v === 'report' || v === 'rows') { setPivotPanelOpen(false); setCardView(false); curViewRef.current = { view: 'table', config: '' }; return true }
    if (v === 'card' || v === 'cards') { setPivotPanelOpen(false); setCardView(true); curViewRef.current = { view: 'card', config: '' }; return true }
    if (v !== 'pivot' && v !== 'chart') { toast.error(`setView: unknown view '${view}' — use table / card / pivot / chart`); return false }
    const k: 'pivot' | 'chart' = v
    let id = pvActive[k]
    const c = String(config ?? '').trim().toLowerCase()
    if (c) {
      if (c === 'all') id = PV_ALL
      else {
        const f = viewListOf(k).find(x => [x.id, x.name, x.caption].some(s => String(s ?? '').trim().toLowerCase() === c))
        if (!f) { toast.error(`setView: no ${k} config '${config}'`); return false }
        id = f.id
      }
    }
    setPvActive(a => ({ ...a, [k]: id }))
    if (k === 'chart' && id !== PV_ALL && c) { const d = chartViewList.find(x => x.id === id); setChartType(((d?.defaultType as any) || 'bar')) }
    const has = id === PV_ALL || (pvCfg[`${k}:${id}`]?.meas.length ?? 0) > 0
    const toFields = !has && (k === 'chart' ? chartUserCfg : pivotUserCfg)
    if (toFields) setPivotSidebarOpen(true)
    setPvView(k); setPivotPanelOpen(true); setPivotTab(toFields ? 'fields' : k)
    curViewRef.current = { view: k, config: cfgNameOf(k, id) }
    return true
  }
  const [toastMsg, setToastMsg] = useState<{title:string; body:string} | null>(null)
  const [actionProgress, setActionProgress] = useState<{label:string; current:number; total:number; rowCurrent?:number; rowTotal?:number} | null>(null)
  const [printHtml, setPrintHtml] = useState<string | null>(null)
  // printPdf(...) from a report action → the screen print PDF in a popup
  const [pdfView, setPdfView] = useState<{ url?: string; title: string; err?: string; width?: number; height?: number; full?: boolean } | null>(null)
  const closePdfView = () => setPdfView(v => { if (v?.url) setTimeout(() => URL.revokeObjectURL(v.url!), 1000); return null })

  // ── Export format ──

  // ── Run report ──
  // Editable cells: edits and display labels per row (by its position in the report data). The grid
  // re-renders copies of the rows, so these survive re-renders; cleared when the data is reloaded.
  const cellEditsRef  = useRef(new Map<number, Record<string, any>>())
  const cellLabelsRef = useRef(new Map<number, Record<string, string>>())
  const editedRowFor = (row: any, idx: number, col?: string, val?: any, lbl?: string) => {
    const edits = { ...(cellEditsRef.current.get(idx) ?? {}) }
    const labels = { ...(cellLabelsRef.current.get(idx) ?? {}) }
    if (col !== undefined) { edits[col] = val; if (lbl !== undefined) labels[col] = lbl }
    cellEditsRef.current.set(idx, edits); cellLabelsRef.current.set(idx, labels)
    const out = { ...row, ...edits }
    editedLabels.set(out, labels)             // the action scope's { value, label } wrappers read these
    return out
  }
  const runReport = useCallback(async (params: Record<string,any>, page = 1) => {
    if (!app || !report.sqlData?.trim()) return
    setRunning(true); setError(null)
    try {
      const p: Record<string,any> = {}
      Object.entries(params).forEach(([k,v]) => {
        // Skip DOM elements, Window, React fiber, or any circular/non-serializable values
        if (v === null || v === undefined) { p[k] = v; return }
        if (typeof v !== 'object' && typeof v !== 'function') {
          // primitives — always safe
          if (typeof v==='string' && /^\d{2}\/\d{2}\/\d{4}$/.test(v)) { const [d,m,y]=v.split('/'); p[k]=`${y}-${m}-${d}` }
          else p[k] = Array.isArray(v) ? v.join(',') : v
          return
        }
        if (typeof v === 'function') return  // skip functions
        try {
          JSON.stringify(v)  // test for circular
          if (typeof v==='string' && /^\d{2}\/\d{2}\/\d{4}$/.test(v)) { const [d,m,y]=v.split('/'); p[k]=`${y}-${m}-${d}` }
          else p[k] = Array.isArray(v) ? v.join(',') : v
        } catch { /* circular — skip */ }
      })
      // Server-side paging: inject :offset and :limit so the SQL can use them
      const isPaged = (report?.pagination ?? false) && (report?.eachPageCall ?? false)
      const ps = pageSize
      if (isPaged) {
        p['offset'] = (page - 1) * ps
        p['limit']  = ps + 1   // fetch one extra to detect hasMore
      }
      // Auto-wrap the SQL with LIMIT/OFFSET when eachPageCall=true.
      // This means the designer's SQL does NOT need to manually add LIMIT/OFFSET —
      // the wrapper handles it. The inner query keeps its ORDER BY; PostgreSQL
      // honours ordering from derived tables when LIMIT/OFFSET is on the outer query.
      const baseSql = report.sqlData.replace(/;\s*$/, '').trim()
      const sql = isPaged
        ? `SELECT * FROM (\n${baseSql}\n) __paged__ LIMIT :limit OFFSET :offset`
        : baseSql
      const res = await queryData(app, sql, p)
      if (res.data?.status===false) { setError(res.data?.message||'Query failed'); return }
      let fetched: any[] = res.data?.rows ?? res.data?.Data?.[0] ?? []
      if (isPaged) {
        setHasMoreRows(fetched.length > ps)
        fetched = fetched.slice(0, ps)   // trim the extra probe row
      }
      cellEditsRef.current.clear(); cellLabelsRef.current.clear()   // fresh data → no pending cell edits
      setRows(fetched)
      setCurrentPage(page)
      setExecuted(true); setSelectedCells(new Set()); setSelectedRows(new Set())
      // Restore scroll position after data re-loads (e.g. after popup save + Ref On Close)
      if (savedScrollTop.current > 0) {
        const top = savedScrollTop.current
        requestAnimationFrame(() => {
          if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = top
          savedScrollTop.current = 0
        })
      }
      // Auto-fit columns on first run if autoFitColumn is true (default)
      if (report?.autoFitColumn !== false) {
        setTimeout(() => autoFitAll(), 50)
      }
    } catch (e: any) {
      setError(e.response?.data?.message||e.message||'Failed to run report')
    } finally { setRunning(false) }
  }, [app, report.sqlData, report.pagination, report.eachPageCall, pageSize])

  // ── Action executor ──────────────────────────────────────────────────────────
  // Runs all actions matching the given event.
  // Script context exposes: param vars, setColumnHidden, setColumnStyle, setParamValue, runQuery
  const executeActions = useCallback(async (
    event: 'OnParameterDone' | 'OnClick',
    params?: Record<string, any>,
    eventRow?: any,
    actionName?: string   // if set, run only this action (for task buttons)
  ): Promise<Record<string, any>> => {
    const actions: any[] = report?.actions ?? []
    const matching = actions.filter(a => actionName ? a.name === actionName : a.event === event)
    // liveParams is a mutable copy — scripts can update it via setParamValue
    // and runReport will receive the final version
    const liveParams: Record<string, any> = { ...(params ?? appliedParams) }
    if (!matching.length) return liveParams

    const AsyncFn = Object.getPrototypeOf(async function(){}).constructor

    // ── build script context (shared by expression, eachrow, variable) ─────────
    const buildCtx = (extraVars?: Record<string, any>): Record<string, any> => ({
      ...liveParams,
      setColumnHidden: (colNames: string | string[], hidden: boolean) => {
        const names = Array.isArray(colNames) ? colNames : [colNames]
        setHiddenCols(prev => {
          const s = new Set(prev)
          allCols.forEach((c, i) => { if (names.includes(c.cname)) hidden ? s.add(i) : s.delete(i) })
          return s
        })
      },
      setColumnStyle: (colName: string, style: Record<string, any>) => {
        setColStyleOverrides(prev => ({ ...prev, [colName]: style }))
      },
      setParamValue: (paramName: string, value: any) => {
        liveParams[paramName] = value
        safeSetParamValues(prev => ({ ...prev, [paramName]: value }))
        setAppliedParams(prev => ({ ...prev, [paramName]: value }))
      },
      setVariable: (paramName: string, value: any) => {
        liveParams[paramName] = value   // lightweight — does NOT update param UI state
      },
      runQuery: async (sql: string, queryParams?: Record<string, any>) => {
        const res = await queryData(app!, sql, queryParams ?? liveParams)
        return res.data?.rows ?? res.data?.Data?.[0] ?? []
      },
      runDDL: async (sql: string, queryParams?: Record<string, any>) => {
        const res = await executeSQL(app!, sql, queryParams ?? {})
        return res.data
      },
      execute: async (sql: string, queryParams?: Record<string, any>) => {
        const res = await executeSQL(app!, sql, queryParams ?? {})
        return res.data
      },
      // plugin(id, action, param, targetApp?) — call a server plugin from a report
      // script. Returns the parsed result ({ status, data, message }). The plugin
      // must be installed (Admin → Plugins) or the host rejects it.
      plugin: async (id: string, action: string, param: any = {}, targetApp?: string) => {
        try {
          const res = await apiInstance.post(`/api/plugins/${targetApp || app}/${encodeURIComponent(id)}/execute`, { action, param })
          return res.data
        } catch (e: any) {
          console.warn('[plugin]', e?.message ?? e)
          return { status: false, message: e?.response?.data?.message ?? e?.message ?? 'request failed' }
        }
      },
      username: svc?.currentUser ?? '',
      appname:  app ?? '',
      appName:  app ?? '',
      // api — mirrors FormService.buildEventScope's api object so report scripts
      // can call external endpoints the same way form action scripts do:
      //   const result = await api.post('https://...', { sql: '...', params: [...] })
      api: {
        get:   (url: string, config?: any) => apiInstance.get(url, config).then((r: any) => r.data).catch((e: any) => { console.warn('[api.get]', e?.message ?? e); return null }),
        post:  (url: string, body?: any, config?: any) => apiInstance.post(url, body, config).then((r: any) => r.data).catch((e: any) => { console.warn('[api.post]', e?.message ?? e); return null }),
        put:   (url: string, body?: any, config?: any) => apiInstance.put(url, body, config).then((r: any) => r.data).catch((e: any) => { console.warn('[api.put]', e?.message ?? e); return null }),
        patch: (url: string, body?: any, config?: any) => apiInstance.patch(url, body, config).then((r: any) => r.data).catch((e: any) => { console.warn('[api.patch]', e?.message ?? e); return null }),
        del:   (url: string, config?: any) => apiInstance.delete(url, config).then((r: any) => r.data).catch((e: any) => { console.warn('[api.del]', e?.message ?? e); return null }),
        raw:   (method: string, url: string, body?: any, config?: any) => apiInstance.request({ method, url, data: body, ...(config ?? {}) }),
      },
      // ── Form print as PDF ──────────────────────────────────────────────────
      // printPdf(screen, recid | { iono, styleno }, print?, target?, size?)
      //   print  : '' = the screen's first print · 'invoice' (Visual design, else invoice.frx) · 'invoice.frx'
      //   target : 'popup' (default) · 'full' (popup in full screen) · 'tab' · '<container>' when this report sits in a Page
      //   size   : { width, height } or { full: true } — the ⛶ button in the popup toggles full screen too
      // downloadPdf(screen, recid | { … }, print?) — save the .pdf file
      printPdf: (screen: any, recid: any, printName?: any, target?: any, size?: { width?: number; height?: number; full?: boolean } | 'full') => {
        const scr = String(screen ?? '').trim(), pn = printName ? String(printName).trim() : undefined
        if (!scr) { toast.error('printPdf: screen name missing'); return }
        const isParams = recid && typeof recid === 'object'
        if (!isParams && !(Number(recid) > 0)) { toast.error('printPdf: record id (or { param: value }) missing'); return }
        const t = String(target || 'popup').trim().toLowerCase()
        if (t !== 'popup' && t !== 'tab' && t !== 'full') {
          // a container of the Page this report sits in
          const detail: any = { screen: scr, recid, printName: pn, target: String(target).trim(), size, handled: false }
          window.dispatchEvent(new CustomEvent('css-page-print-pdf', { detail }))
          if (detail.handled) return
          toast(`printPdf: container "${target}" not found — showing a popup`, { icon: 'ℹ️' })
        }
        if (t === 'tab') {
          const w = window.open('', '_blank')
          if (w) w.document.write('<p style="font:14px sans-serif;color:#6b7280;padding:20px">Preparing print…</p>')
          import('../form/print/screenPdf').then(m => m.screenPrintPdf(svc, scr, recid, pn))
            .then(r => { if (w) w.location.href = r.url; else window.open(r.url, '_blank') })
            .catch(e => { w?.close(); toast.error('Print failed: ' + (e?.message || e)) })
          return
        }
        const ps: any = size === 'full' ? { full: true } : (size || {})
        setPdfView({ title: scr, width: ps.width, height: ps.height, full: t === 'full' || !!ps.full })
        import('../form/print/screenPdf').then(m => m.screenPrintPdf(svc, scr, recid, pn))
          .then(r => setPdfView(v => v ? { ...v, url: r.url, title: r.printName || scr } : (URL.revokeObjectURL(r.url), null)))
          .catch(e => setPdfView(v => v ? { ...v, err: String(e?.message || e) } : null))
      },
      downloadPdf: async (screen: any, recid: any, printName?: any) => {
        const id = toast.loading('Preparing PDF…')
        try {
          const m = await import('../form/print/screenPdf')
          const r = await m.screenPrintPdf(svc, String(screen ?? '').trim(), recid, printName ? String(printName).trim() : undefined)
          const a = document.createElement('a'); a.href = r.url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove()
          setTimeout(() => URL.revokeObjectURL(r.url), 5000)
          toast.success('PDF downloaded', { id })
        } catch (e: any) { toast.error('Print failed: ' + (e?.message || e), { id }) }
      },
      // View: setView('table' | 'card' | 'pivot' | 'chart', config?) — config = Pivot / Chart config name / caption, 'All'
      // getView() → 'table' | 'card' | 'pivot' | 'chart' · getViewConfig() → the open Pivot / Chart config ('' for table / card)
      setView: (view: any, config?: any) => setViewRef.current(view, config),
      getView: () => curViewRef.current.view,
      getViewConfig: () => curViewRef.current.config,
      // prevParams: param values from the PREVIOUS Apply (before current Apply)
      prevParams: { ...prevParamsRef.current },
      getPrevParam: (name: string) => prevParamsRef.current[name],
      callApi: (method: string, url: string, body?: any) =>
        apiInstance.request({ method: (method || 'GET').toUpperCase(), url, data: body })
          .then((r: any) => r.data).catch((e: any) => { console.warn('[callApi]', e?.message ?? e); return null }),
      // allrows — the full report dataset currently shown. Read from the live
      // ref (not the closed-over `rows` state) so action scripts always get the
      // current rows even if the handler closure was created on an earlier render.
      get allrows() { return printArgsRef.current.data },
      get allRows() { return printArgsRef.current.data },
      // reportHtml() — the full report Print HTML (same as the Download HTML
      // button), as a string. Useful as an email attachment:
      //   attachments: [{ filename: 'Report.html', content: reportHtml() }]
      reportHtml: () => {
        try {
          const a = printArgsRef.current
          return printReport(a.data, a.cols, { ...report, __summaryVals: summaryValsRef.current }, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
        } catch (e) { console.warn('[reportHtml]', e); return '' }
      },
      // reportPdf() — render the report Print HTML to a PDF, returned as a
      // base64 string (no data: prefix). Use as a mail attachment:
      //   attachments: [{ filename:'Report.pdf', content: await reportPdf(), encoding:'base64' }]
      // Requires css-app deps: jspdf + html2canvas.
      reportPdf: async (): Promise<string> => {
        let holder: HTMLDivElement | null = null
        try {
          const a = printArgsRef.current
          const full = printReport(a.data, a.cols, { ...report, __summaryVals: summaryValsRef.current }, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
          const styleM = full.match(/<style[^>]*>([\s\S]*?)<\/style>/i)
          const bodyM  = full.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
          holder = document.createElement('div')
          holder.style.cssText = 'position:fixed;left:-10000px;top:0;background:#fff;padding:10px'
          // Let the table take its natural width so all columns render, then scale to fit the page.
          holder.innerHTML = (styleM ? `<style>${styleM[1]} .rwrap{overflow:visible}</style>` : '') + (bodyM ? bodyM[1] : full)
          document.body.appendChild(holder)

          const html2canvas = (await import('html2canvas')).default
          const { jsPDF }   = await import('jspdf')
          const canvas = await html2canvas(holder, { scale: 2, backgroundColor: '#ffffff', windowWidth: holder.scrollWidth })

          const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
          const pw = pdf.internal.pageSize.getWidth()
          const ph = pdf.internal.pageSize.getHeight()
          const imgW = pw
          const imgH = canvas.height * (pw / canvas.width)
          const img  = canvas.toDataURL('image/png')
          if (imgH <= ph) {
            pdf.addImage(img, 'PNG', 0, 0, imgW, imgH)
          } else {
            let pos = 0
            while (pos < imgH) {
              pdf.addImage(img, 'PNG', 0, -pos, imgW, imgH)
              pos += ph
              if (pos < imgH) pdf.addPage()
            }
          }
          return String(pdf.output('datauristring')).split(',')[1] || ''
        } catch (e) { console.warn('[reportPdf]', e); return '' }
        finally { if (holder && holder.parentNode) holder.parentNode.removeChild(holder) }
      },
      ...(eventRow ? { row: eventRow } : {}),
      ...(params?.CURRENT_ROW   ? { currentrow: params.CURRENT_ROW, CURRENT_ROW: params.CURRENT_ROW } : {}),
      ...(params?.CURRENT_ROW   ? params.CURRENT_ROW : {}),
      // Proxy wrappers so scripts can use col.value syntax on row column values,
      // same as FormService field proxies. e.g. byarnid.value works even though
      // byarnid in a report action scope is a raw primitive from the row data.
      ...(params?.CURRENT_ROW ? Object.fromEntries(
        Object.entries(params.CURRENT_ROW).map(([k, v]) => [
          k,
          (v !== null && v !== undefined && typeof v !== 'object')
            ? Object.assign(Object.create({ valueOf() { return v }, toString() { return String(v) } }), { value: v, label: editedLabels.get(params.CURRENT_ROW)?.[k] ?? String(v ?? '') })
            : v
        ])
      ) : {}),
      ...(params?.SELECTED_ROWS ? { selectedrows: params.SELECTED_ROWS, SELECTED_ROWS: params.SELECTED_ROWS, selected_rows: params.SELECTED_ROWS } : {}),
      ...(() => {
        const n = report.paramColumn ?? 0
        if (!n) return {}
        const srcRow = eventRow ?? params?.CURRENT_ROW ?? null
        if (!srcRow) return {}
        const visCols = report.column.filter(c => !c.hidden)
        const out: Record<string, any> = {}
        for (let i = 0; i < n && i < visCols.length; i++) out[`param${i + 1}`] = srcRow[visCols[i].cname] ?? null
        return out
      })(),
      ...(extraVars ?? {}),
    })

    const runScript = async (script: string, extraVars?: Record<string, any>) => {
      const ctx = buildCtx(extraVars)
      const vars = Object.keys(ctx)
        .filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
        .map(k => `const ${k} = __ctx["${k}"]`)
        .join('\n')
      // Also expose liveParams keys that may have been set by setVariable AFTER buildCtx snapshot
      // Use var (not const) so they can be re-declared if already in ctx
      const liveVars = Object.keys(liveParams)
        .filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !(k in ctx))
        .map(k => `var ${k} = __lp["${k}"]`)
        .join('\n')
      const fn = new AsyncFn('__ctx', '__lp', `"use strict";\n${vars}\n${liveVars}\n${script}`)
      return fn(ctx, liveParams)
    }

    // ── recursive command executor (flat if/else model) ───────────────────────
    // The designer produces a FLAT command list. if/elseif/else are markers that
    // control whether the following commands (up to the next branch marker) run.
    // A null ifResult means "not inside an if block" → always run.
    const execCmds = async (cmds: any[]): Promise<void> => {
      let ifResult: boolean | null = null
      const total = cmds.length

      for (let ci = 0; ci < cmds.length; ci++) {
        const cmd = cmds[ci]

        // Update progress overlay
        const typeLabels: Record<string, string> = {
          if:'IF', elseif:'ELSE IF', else:'ELSE', end:'END',
          eachrow:'Each Row', variable:'Variable', message:'Message',
          expression:'Script', sql:'SQL', api:'API', link:'Link',
          post:'Post', refresh:'Refresh', plugin:'Plugin', view:'View',
        }
        setActionProgress({
          label: `${typeLabels[cmd.type] ?? cmd.type}${cmd.title && cmd.title !== cmd.type ? ': ' + cmd.title : ''}`,
          current: ci + 1,
          total,
        })

        // ── Branch markers ──────────────────────────────────────────────────
        if (cmd.type === 'if') {
          try {
            const cond = cmd.condition?.trim() ?? cmd.script?.trim() ?? ''
            ifResult = cond ? !!(await runScript(`return !!(${cond})`)) : false
          } catch (e: any) {
            // ReferenceError means the variable doesn't exist yet → treat as false
            if (e instanceof ReferenceError) { ifResult = false }
            else { console.error('[IF]', e); ifResult = false }
          }
          continue
        }

        if (cmd.type === 'elseif') {
          // Only evaluate if the previous branch was false
          if (ifResult === true) { ifResult = false; continue }   // prior branch ran → skip rest
          try {
            const cond = cmd.condition?.trim() ?? cmd.script?.trim() ?? ''
            ifResult = cond ? !!(await runScript(`return !!(${cond})`)) : false
          } catch (e: any) {
            if (e instanceof ReferenceError) { ifResult = false }
            else { console.error('[ELSE IF]', e); ifResult = false }
          }
          continue
        }

        if (cmd.type === 'else') {
          // Flip: run else block only when all prior branches were false
          ifResult = ifResult === false ? true : false
          continue
        }

        if (cmd.type === 'end') {
          // Close the if/elseif/else block — commands after END always run
          ifResult = null
          continue
        }

        // ── Skip non-branch commands when inside a false branch ─────────────
        if (ifResult === false) continue

        // ── Executable commands ─────────────────────────────────────────────

        if (cmd.type === 'message') {
          const body  = String(cmd.messageText ?? cmd.script ?? cmd.message ?? '')
          const title = String(cmd.title ?? 'Message')
          setToastMsg({ title, body })
          setTimeout(() => setToastMsg(null), 4000)
          continue
        }

        if (cmd.type === 'refresh') {
          const target = cmd.refreshTarget ?? 'page'
          if (target === 'data') {
            savedScrollTop.current = scrollContainerRef.current?.scrollTop ?? 0
            await runReport(liveParams, currentPage)
          } else {
            window.location.reload()
          }
          continue
        }

        // View command: Set View (Table / Card / Pivot / Chart + config) · Get View → variable (+ <var>_config)
        if (cmd.type === 'view') {
          if (cmd.viewMode === 'get') {
            const rv = String(cmd.viewResultVar ?? '').trim()
            if (rv) { liveParams[rv] = curViewRef.current.view; liveParams[rv + '_config'] = curViewRef.current.config }
          } else {
            setViewRef.current(cmd.viewName || 'table', cmd.viewConfig)
          }
          continue
        }

        if (cmd.type === 'variable') {
          if (cmd.varName) {
            try {
              let val: any = cmd.varValue ?? ''
              if (typeof val === 'string' && val.trim()) {
                try { val = await runScript(`return (${val})`) } catch { /* keep string */ }
              }
              liveParams[cmd.varName] = val
            } catch (e) { console.error('[VARIABLE]', e) }
          }
          continue
        }

        if (cmd.type === 'sql') {
          try {
            const sql = cmd.sqlScript?.trim() ?? ''
            if (sql) await executeSQL(app!, sql, liveParams)
          } catch (e) { console.error('[SQL cmd]', e) }
          continue
        }

        if (cmd.type === 'expression') {
          const script = (cmd.script ?? cmd.expression ?? '').trim()
          if (script) {
            try { await runScript(script) }
            catch (e) { console.error('[SCRIPT cmd]', e) }
          }
          continue
        }

        if (cmd.type === 'eachrow') {
          const script = cmd.eachRowTarget?.trim() ?? ''
          if (!script) continue
          const rowSet: any[] = params?.SELECTED_ROWS?.length ? params.SELECTED_ROWS : sortedData
          for (let ri = 0; ri < rowSet.length; ri++) {
            try {
              await runScript(script, {
                row:      rowSet[ri],
                rowIndex: ri,
                rowCount: rowSet.length,
                ...rowSet[ri],
              })
            } catch (e) { console.error(`[EACH ROW] row ${ri}:`, e) }
          }
          continue
        }

        if (cmd.type === 'api') {
          try {
            const method  = (cmd.apiMethod ?? 'GET').toUpperCase()
            const url     = cmd.apiUrl?.trim() ?? ''
            const bodyRaw = cmd.apiBody?.trim() ?? ''
            const resVar  = cmd.apiResultVar?.trim()
            if (!url) continue

            // Build full resolution context — same priority as buildCtx
            const srcRow = params?.CURRENT_ROW ?? eventRow ?? null
            const apiCtx: Record<string, any> = {
              ...(svc?.variables ?? {}),
              ...appliedParams,
              ...liveParams,
              ...(srcRow ?? {}),
              JSON,   // allow JSON.stringify(...) in template
            }

            // Resolve body: evaluate as JS template literal so both
            //   "${voucher_number}"   → string substitution
            //   ${JSON.stringify(x)}  → proper JSON encoding
            // work naturally.
            let resolvedBody = bodyRaw
            if (bodyRaw) {
              try {
                const keys = Object.keys(apiCtx).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
                const vals = keys.map(k => apiCtx[k])
                // eslint-disable-next-line no-new-func
                resolvedBody = new Function(...keys, `return \`${bodyRaw}\``)(...vals)
              } catch {
                // Fall back to simple ${key} string replacement
                resolvedBody = bodyRaw.replace(/\$\{(\w+)\}/g, (_: string, k: string) =>
                  apiCtx[k] !== undefined ? String(apiCtx[k]) : '')
              }
            }

            const fetchOpts: RequestInit = { method }
            if (method !== 'GET' && resolvedBody) {
              fetchOpts.headers = { 'Content-Type': 'application/json' }
              fetchOpts.body = resolvedBody
            }
            const res  = await fetch(url, fetchOpts)
            const data = await res.json().catch(() => null)
            if (resVar) liveParams[resVar] = data   // available to subsequent scripts
          } catch (e: any) {
            console.error(`[Action API] error:`, e?.message)
          }
          continue
        }

        if (cmd.type === 'plugin') {
          // Call a server plugin: POST /api/plugins/{app}/{id}/execute { action, param }.
          // pluginParam is a JSON template with ${expr}/{token} resolution (same
          // context as the api command). Result stored into pluginResultVar.
          try {
            const id     = cmd.pluginId?.trim() ?? ''
            const action = cmd.pluginAction?.trim() ?? ''
            const resVar = cmd.pluginResultVar?.trim()
            const tApp   = cmd.pluginApp?.trim() || app
            if (!id || !action) continue

            const srcRow = params?.CURRENT_ROW ?? eventRow ?? null
            const pCtx: Record<string, any> = {
              ...(svc?.variables ?? {}),
              ...appliedParams,
              ...liveParams,
              ...(srcRow ?? {}),
              JSON,
            }
            let param: any = {}
            const rawParam = cmd.pluginParam?.trim() ?? ''
            if (rawParam) {
              let resolved = rawParam
              try {
                const keys = Object.keys(pCtx).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
                const vals = keys.map(k => pCtx[k])
                // eslint-disable-next-line no-new-func
                resolved = new Function(...keys, `return \`${rawParam}\``)(...vals)
              } catch {
                resolved = rawParam.replace(/\$\{(\w+)\}/g, (_: string, k: string) =>
                  pCtx[k] !== undefined ? String(pCtx[k]) : '')
              }
              try { param = JSON.parse(resolved) }
              catch { console.warn('[Action Plugin] param is not valid JSON:', resolved); continue }
            }

            const res  = await apiInstance.post(`/api/plugins/${tApp}/${encodeURIComponent(id)}/execute`, { action, param })
            if (resVar) liveParams[resVar] = res.data
          } catch (e: any) {
            console.error('[Action Plugin] error:', e?.message)
          }
          continue
        }

        if (cmd.type === 'link') {
          const ltype      = cmd.linkLtype ?? ''
          const isDyn      = !!cmd.linkIsDynamic
          const openType   = (cmd.linkOpenType ?? 'Tab') as 'Popup' | 'Tab' | 'DrillDown'
          const srcRow     = params?.CURRENT_ROW ?? eventRow ?? null

          const targetName = (isDyn
            ? String(srcRow?.[cmd.linkScreen ?? ''] ?? '')
            : (cmd.linkScreen ?? '')).trim()   // trim trailing spaces saved by designer
          if (!targetName) continue

          // Resolve map fields — same logic as handleCellLink resolveVal
          // Case-insensitive column lookup: designer may store 'IONO' but DB returns 'iono'
          const findRowVal = (r: any, col: string): any => {
            if (!r || !col) return undefined
            if (r[col] !== undefined) return r[col]
            const lo = col.toLowerCase()
            const k  = Object.keys(r).find(k2 => k2.toLowerCase() === lo)
            return k !== undefined ? r[k] : undefined
          }
          const linkParams: Record<string, any> = {}
          ;(cmd.linkMapFields ?? []).forEach((mf: any) => {
            if (!mf.lpname) return
            const colVal = mf.lcol ? findRowVal(srcRow, mf.lcol) : undefined
            if (colVal !== undefined) {
              linkParams[mf.lpname] = colVal
            } else {
              // {token} → action variable / report param, else application variable (case-insensitive)
              linkParams[mf.lpname] = resolveLinkValue(String(mf.lvalue ?? ''), [liveParams, appliedParams, (svc as any)?.variables, (svc as any)?.appVars])
            }
          })

          const info: LinkClickInfo = {
            ltype,
            name:       targetName,
            lcate:      cmd.linkLcate ?? 'open',
            openType,
            popUp:      openType === 'Popup',
            refOnClose: !!cmd.linkRefOnClose,
            params:     linkParams,
            popupWidth:  cmd.linkPopupWidth,
            popupHeight: cmd.linkPopupHeight,
          }

          if (openType === 'DrillDown') {
            // Load page and open full DrillDown overlay — same as handleCellLink
            try {
              const page = await svc.loadPage(targetName, ltype === 'report' ? 'report' : 'screen')
              if (page) {
                if (page._pageType === 'Report') {
                  setDrillDownFull({ info, page })
                  setDrillDown(null)
                } else {
                  // Non-report fallback — inline panel with rowIndex 0
                  setDrillDown({ rowIndex: 0, info })
                  setDrillDownFull(null)
                }
              }
            } catch { /* ignore */ }
          } else if (onLinkClick) {
            onLinkClick(info)
          }
          continue
        }

        if (cmd.type === 'post') {
          const screenName  = cmd.postScreen?.trim() ?? ''
          const resultVar   = cmd.postResultVar?.trim()
          const errorVar    = cmd.postErrorVar?.trim()
          if (screenName) {
            if (resultVar) liveParams[resultVar] = null
            if (errorVar)  liveParams[errorVar]  = null

            // Determine row set:
            // 1. postSourceVar → iterate liveParams[varName] (API result array)
            // 2. SELECTED_ROWS → iterate selected report rows
            // 3. CURRENT_ROW  → single row
            const sourceVar = cmd.postSourceVar?.trim()
            let rowSet: any[]
            if (sourceVar && Array.isArray(liveParams[sourceVar])) {
              rowSet = liveParams[sourceVar]
            } else if (sourceVar && liveParams[sourceVar] && typeof liveParams[sourceVar] === 'object') {
              rowSet = [liveParams[sourceVar]]  // single object — wrap in array
            } else if (params?.SELECTED_ROWS?.length) {
              rowSet = params.SELECTED_ROWS
            } else if (params?.CURRENT_ROW) {
              rowSet = [params.CURRENT_ROW]
            } else if (eventRow) {
              rowSet = [eventRow]
            } else {
              rowSet = [{}]
            }

            // Load screen schema once for all rows
            let schemaFields: any[] = []
            try {
              const { data: fd } = await getFormData(app!, screenName)
              const rawSchema = fd?.data ?? fd ?? {}
              schemaFields = [
                ...(rawSchema.documents ?? []),
                ...(rawSchema.tables    ?? []),
              ].flatMap((t: any) => t.fields ?? [])
              console.log('[POST] schemaFields loaded:', schemaFields.length, 'fields for', screenName)
            } catch (e) {
              console.warn('[POST] getFormData failed for', screenName, e)
            }

            // ── Pre-resolve app variable → FK id mappings ─────────────────────────
            // App variables like login_company store display names (e.g. 'CHAMPIONS SOFT
            // SOLUTIONS') but DB FK columns need numeric ids. Build a lookup cache by
            // querying known variable→SQL mappings once before processing rows.
            const appVarFKCache: Record<string, any> = {}
            // login_company → companyid: query the company select field's SQL
            const companyField = schemaFields.find((f: any) =>
              f.isReference && f.sql?.sql?.trim() &&
              (f.name === 'ename' || f.name === 'company' || f.name === 'companyid') &&
              f.sql.sourceField?.toLowerCase().includes('company')
            )
            if (companyField && svc?.variables?.['login_company']) {
              try {
                const res = await queryData(app!, companyField.sql.sql, {})
                const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                const srcField = (companyField.sql.sourceField ?? '').toLowerCase()
                const loginComp = String(svc.variables['login_company']).toLowerCase().trim()
                const match = rows.find((r: any) =>
                  Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === loginComp)
                )
                if (match) {
                  const cols = Object.keys(match)
                  const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
                  appVarFKCache['login_company'] = match[valueCol]
                }
              } catch (e) {
                console.warn('[POST] Failed to resolve login_company FK:', e)
              }
            }

            // ── AutoGenerate fields — get current MAX once, increment per row ──
            // For each AutoGenerate field: query MAX from DB once, then assign
            // prefix+padded(N), prefix+padded(N+1), ... for each row in the batch.
            const autoGenFields = schemaFields.filter((f: any) => f.modeOfEntry === 'AutoGenerate' && f.name)
            // autoGenCounters: { fieldName → { prefix, nextNum, padLen, tableName, colName } }
            const autoGenCounters: Record<string, { prefix: string; nextNum: number; padLen: number }> = {}

            const resolveAutoGenPrefix = async (f: any, firstRowData: Record<string, any>): Promise<void> => {
              const sourceVal = f.sourceColumn ? (firstRowData[f.sourceColumn] ?? '') : ''
              const prefix = String(sourceVal ?? f.prefix ?? '')
              if (!prefix) return
              const tbl = (f.tableName ?? '').toUpperCase()
              const col = (f.name ?? '').toUpperCase()
              const prefixLen = prefix.length
              const wherePart = prefix ? `WHERE ${col} LIKE '${prefix.replace(/'/g, "''")}%'` : ''
              const sql = `SELECT COALESCE(MAX(CAST(NULLIF(REGEXP_REPLACE(SUBSTR(${col},${prefixLen+1}),'[^0-9]','','g'),'') AS INTEGER)),0)+1 AS maxno FROM ${tbl} ${wherePart}`
              try {
                const res = await queryData(app!, sql, {})
                const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                const next = rows.length ? Number(rows[0]['maxno'] ?? rows[0]['MAXNO'] ?? 1) : 1
                autoGenCounters[f.name] = { prefix, nextNum: next, padLen: f.agNumLength ?? 0 }
              } catch { /* skip autogen for this field */ }
            }

            // NOTE: autoGenCounters are resolved AFTER the first row's full data build
            // (step 2a-2d) so that sourceColumn fields like 'prefix' (which depends on
            // compcode+finyear) are available. Resolved lazily on first row below.

            // ── evalValidation helper (shared across rows) ────────────────
            const evalValidation = (expr: string, scope: Record<string, any>): string | null => {
              try {
                const keys = Object.keys(scope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
                const vals = keys.map(k => scope[k])
                // eslint-disable-next-line no-new-func
                const result = new Function(...keys, `return (${expr})`)(...vals)
                if (result === true) return null
                return typeof result === 'string' ? result : 'Validation failed'
              } catch { return null }
            }

            // per-row result tracking
            type RowResult = { rowIdx: number; rowLabel: string; status: 'ok' | 'error'; recid?: any; error?: string }
            const rowResults: RowResult[] = []

            // pick the first non-recid mapped field name as the row label key
            const labelCol = (cmd.postMapFields ?? []).find((mf: any) => mf.lcol)?.lcol ?? null

            // ── BULK mode: postSourceVar with multiple rows → single /bulk request ──
            const isBulk = !!(cmd.postSourceVar?.trim()) && rowSet.length > 1
            if (isBulk) {
              setActionProgress(prev => prev ? { ...prev, label: `Post: ${cmd.title || 'post'} — building ${rowSet.length} rows…`, rowCurrent: 0, rowTotal: rowSet.length } as any : prev)

              // Build all rows with expr evaluation
              const bulkRows: Record<string, any>[] = []
              for (let ri = 0; ri < rowSet.length; ri++) {
                const srcRow = rowSet[ri]
                setActionProgress(prev => prev ? { ...prev, label: `Post: ${cmd.title || 'post'} — preparing ${ri + 1} / ${rowSet.length}`, rowCurrent: ri + 1, rowTotal: rowSet.length } as any : prev)
                const data: Record<string, any> = {}
                ;(cmd.postMapFields ?? []).forEach((mf: any) => {
                  if (!mf.lpname) return
                  if (mf.lcol && srcRow?.[mf.lcol] !== undefined) {
                    data[mf.lpname] = srcRow[mf.lcol]
                  } else {
                    const lval = mf.lvalue ?? ''
                    data[mf.lpname] = String(lval).replace(/\{(\w+)\}/g, (_: string, key: string) =>
                      liveParams[key] !== undefined       ? String(liveParams[key])
                      : appliedParams[key] !== undefined  ? String(appliedParams[key])
                      : svc?.variables?.[key] !== undefined ? String(svc.variables[key])
                      : srcRow?.[key] !== undefined        ? String(srcRow[key])
                      : `{${key}}`
                    )
                  }
                })
                // 1b. Resolve isReference Select fields: label string → FK id
                const isRefResolveCacheBulk: Record<string, any> = {}
                for (const f of schemaFields) {
                  if (!f.isReference || !f.sql?.sql?.trim() || !f.name || !(f.name in data)) continue
                  const val = data[f.name]
                  if (val === null || val === undefined || val === '') continue
                  if (typeof val === 'number' || /^\d{6,}$/.test(String(val))) continue
                  const cacheKey = `ref:${f.name}:${val}`
                  if (isRefResolveCacheBulk[cacheKey] !== undefined) {
                    data[f.name] = isRefResolveCacheBulk[cacheKey]; continue
                  }
                  try {
                    const sqlParams: string[] = (f.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
                    const params: Record<string, any> = {}
                    sqlParams.forEach((p: string) => { params[p] = liveParams[p] ?? appliedParams[p] ?? (svc?.variables as any)?.[p] ?? null })
                    const res = await queryData(app!, f.sql.sql, params)
                    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                    const srcField = (f.sql.sourceField ?? '').toLowerCase()
                    const cols = Object.keys(rows[0] ?? {})
                    const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
                    const match = rows.find((r: any) =>
                      Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === String(val).toLowerCase().trim())
                    )
                    if (match && valueCol) {
                      const fkVal = match[valueCol]
                      data[f.name] = fkVal
                      isRefResolveCacheBulk[cacheKey] = fkVal
                    }
                  } catch { /* keep original value */ }
                }
                // expr fields
                const exprVars: Record<string, any> = { ...(svc?.variables ?? {}), ...liveParams, ...appliedParams, ...(srcRow ?? {}) }
                schemaFields.forEach((f: any) => {
                  const isExpr = f.exprMode === 'expr' || (f.expression?.trim() && f.exprMode !== 'none')
                  if (!isExpr || !f.expression?.trim() || !f.name || data[f.name] !== undefined) return
                  try {
                    const keys = Object.keys(exprVars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
                    const vals = keys.map(k => exprVars[k])
                    // eslint-disable-next-line no-new-func
                    const result = new Function(...keys, `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`)(...vals)
                    if (result !== undefined && result !== null) data[f.name] = result
                  } catch { /* skip */ }
                })
                // AutoSelect SQL Select fields — resolve FK id for fields not mapped
                // from the report row (e.g. ename with autoSelect:true fetches the single
                // company row and uses its PK id, same as the form does on newForm).
                // Without this, autoSelect fields are null → DB not-null constraint errors.
                for (const f of schemaFields) {
                  if (!f.autoSelect || f.modeOfEntry !== 'Select' || !f.sql?.sql?.trim() || !f.name) continue
                  if (data[f.name] !== undefined && data[f.name] !== null && data[f.name] !== '') continue
                  // Check autoSelectCache to avoid re-fetching same SQL per batch
                  const cacheKey = `autosel:${f.name}`
                  if ((autoGenCounters as any)[cacheKey] !== undefined) {
                    data[f.name] = (autoGenCounters as any)[cacheKey]
                    continue
                  }
                  try {
                    const params: Record<string, any> = {}
                    const sqlParamNames = (f.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
                    sqlParamNames.forEach((p: string) => { params[p] = exprVars[p] ?? data[p] ?? null })
                    const res = await queryData(app!, f.sql.sql, params)
                    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                    if (rows.length > 0) {
                      const srcField = (f.sql.sourceField ?? '').toLowerCase()
                      const cols = Object.keys(rows[0])
                      const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
                      const fkVal = rows[0][valueCol]
                      data[f.name] = fkVal
                      ;(autoGenCounters as any)[cacheKey] = fkVal  // cache for subsequent rows
                    }
                  } catch { /* skip on error */ }
                }
                // AutoGenerate fields — assign next sequence value
                autoGenFields.forEach((f: any) => {
                  if (data[f.name] !== undefined) return   // already mapped
                  const ctr = autoGenCounters[f.name]
                  if (!ctr) return
                  data[f.name] = `${ctr.prefix}${String(ctr.nextNum).padStart(ctr.padLen, '0')}`
                  ctr.nextNum++
                })
                bulkRows.push(data)
              }

              setActionProgress(prev => prev ? { ...prev, label: `Post: ${cmd.title || 'post'} — sending ${bulkRows.length} rows…`, rowCurrent: bulkRows.length, rowTotal: rowSet.length } as any : prev)

              try {
                const res = await apiInstance.post(
                  `/api/app-users/${app}/form/${screenName}/bulk`,
                  { rows: bulkRows }
                )
                if (!res.data?.status) {
                  const errMsg: string = res.data?.error?.errMessage ?? res.data?.error?.message ?? 'Bulk post failed'
                  if (errorVar) liveParams[errorVar] = errMsg
                  setToastMsg({ title: 'Post Error', body: errMsg })
                  setTimeout(() => setToastMsg(null), 8000)
                } else {
                  const { inserted, ids } = res.data.data ?? {}
                  if (resultVar) liveParams[resultVar] = ids ?? []
                  setToastMsg({ title: 'Post', body: `✓ ${inserted ?? bulkRows.length} records saved` })
                  setTimeout(() => setToastMsg(null), 4000)
                }
              } catch (e: any) {
                const errMsg: string = e?.response?.data?.error?.errMessage ?? e?.message ?? 'Bulk post failed'
                if (errorVar) liveParams[errorVar] = errMsg
                setToastMsg({ title: 'Post Error', body: errMsg })
                setTimeout(() => setToastMsg(null), 8000)
              }
              continue
            }

            // ── Single-row mode: SELECTED_ROWS / CURRENT_ROW ─────────────────────
            const batchSize = cmd.postBatchSize ?? 10
            const delayMs   = cmd.postDelay   ?? 300
            const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

            for (let ri = 0; ri < rowSet.length; ri++) {
              const srcRow = rowSet[ri]
              const rowLabel = labelCol && srcRow?.[labelCol] != null
                ? `Row ${ri + 1} (${srcRow[labelCol]})`
                : `Row ${ri + 1}`

              // Update progress per row
              setActionProgress(prev => prev ? {
                ...prev,
                label: `Post: ${cmd.title || 'post'} — ${ri + 1} / ${rowSet.length}`,
                rowCurrent: ri + 1,
                rowTotal: rowSet.length,
              } as any : prev)

              // Pause between batches to avoid "Too many writes"
              if (ri > 0 && ri % batchSize === 0) {
                await sleep(delayMs)
              }

              // ── 1. Build mapped fields ─────────────────────────────────
              const data: Record<string, any> = {}
              ;(cmd.postMapFields ?? []).forEach((mf: any) => {
                if (!mf.lpname) return
                if (mf.lcol && srcRow?.[mf.lcol] !== undefined) {
                  data[mf.lpname] = srcRow[mf.lcol]
                } else {
                  const lval = mf.lvalue ?? ''
                  data[mf.lpname] = String(lval).replace(/\{(\w+)\}/g, (_: string, key: string) =>
                    liveParams[key] !== undefined           ? String(liveParams[key])
                    : appliedParams[key] !== undefined       ? String(appliedParams[key])
                    // Use FK cache for app vars that resolve to display names not FK ids
                    : appVarFKCache[key] !== undefined       ? String(appVarFKCache[key])
                    : svc?.variables?.[key] !== undefined    ? String(svc.variables[key])
                    : srcRow?.[key] !== undefined            ? String(srcRow[key])
                    : `{${key}}`
                  )
                }
              })

              // ── 2. Resolve all non-mapped fields in dependency order ────────────
              // Build a working scope that accumulates resolved values step by step.
              // Order matters: autoSelect → sql-expr → fill → expr → autogenerate
              const scope: Record<string, any> = {
                ...(svc?.variables ?? {}),
                ...liveParams,
                ...appliedParams,
                ...(srcRow ?? {}),
                ...data,  // map fields take priority
              }

              // Helper: resolve an isReference Select field's FK and full option object
              const optCache: Record<string, any> = {}
              const resolveSelectFK = async (f: any, currentVal: any): Promise<any> => {
                if (!f.sql?.sql?.trim()) return currentVal
                const cacheKey = `${f.name}:${currentVal}`
                if (optCache[cacheKey]) return optCache[cacheKey]
                try {
                  const sqlParamNames: string[] = (f.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
                  const params: Record<string, any> = {}
                  sqlParamNames.forEach((p: string) => {
                    // For params that are isReference fields: use the LABEL (display string),
                    // not the FK id — SQL WHERE clauses compare against text (e.g. docid=:iono)
                    const pOpt = optCache[p]
                    params[p] = pOpt ? (pOpt.label ?? pOpt.value) : (scope[p] ?? null)
                  })
                  const res = await queryData(app!, f.sql.sql, params)
                  const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                  if (!rows.length) return currentVal
                  const srcField = (f.sql.sourceField ?? '').toLowerCase()
                  const cols = Object.keys(rows[0])
                  const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
                  // Match by FK value, label, or any column
                  const strVal = String(currentVal ?? '').toLowerCase().trim()
                  const match = rows.find((r: any) =>
                    String(r[valueCol] ?? '').toLowerCase().trim() === strVal ||
                    Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === strVal)
                  ) ?? (f.autoSelect && rows.length === 1 ? rows[0] : null)
                  if (!match) return currentVal
                  const opt: any = { value: match[valueCol], label: String(match[cols[1] ?? cols[0]] ?? '') }
                  cols.forEach(c => { opt[c] = match[c]; opt[c.toUpperCase()] = match[c] })
                  optCache[f.name] = opt
                  return opt
                } catch { return currentVal }
              }

              // Helper: resolve a single isReference field value → FK + option object
              const resolveAndStore = async (f: any, val: any) => {
                if (!f.isReference || !f.name || val === undefined) return
                const resolved = await resolveSelectFK(f, val)
                if (resolved && typeof resolved === 'object' && 'value' in resolved) {
                  const fkRaw = resolved.value
                  data[f.name] = typeof fkRaw === 'number' ? fkRaw : (isNaN(Number(fkRaw)) ? fkRaw : Number(fkRaw))
                  scope[f.name] = resolved.label ?? resolved.value
                  optCache[f.name] = resolved
                }
              }

              // Step A: resolve isReference Select fields already in data (from map fields)
              for (const f of schemaFields) {
                if (!f.isReference || !f.name || !(f.name in data)) continue
                await resolveAndStore(f, data[f.name])
              }

              // Step B: Fill fields from resolved option objects
              const applyFills = () => {
                for (const f of schemaFields) {
                  if (f.modeOfEntry !== 'Fill' || !f.fillSource || !f.fillTarget || !f.name) continue
                  const srcOpt = optCache[f.fillSource]
                  if (!srcOpt) continue
                  const targetCol = (f.fillTarget as string).toUpperCase()
                  const fillVal = srcOpt[targetCol] ?? srcOpt[targetCol.toLowerCase()] ??
                    Object.entries(srcOpt).find(([k]) => k.toUpperCase() === targetCol)?.[1]
                  if (fillVal !== undefined && fillVal !== null) {
                    data[f.name] = fillVal
                    scope[f.name] = fillVal
                  }
                }
              }
              applyFills()

              // Step C: exprMode:'sql' fields (e.g. finyear)
              const sqlExprResolved = new Set<string>()
              for (const f of schemaFields) {
                if (f.exprMode !== 'sql' || !f.name) continue
                if (sqlExprResolved.has(f.name)) continue
                if (data[f.name] !== undefined && data[f.name] !== null && data[f.name] !== '') {
                  sqlExprResolved.add(f.name); continue
                }
                // Check app variables first (finyear, login_finyear etc.) — faster than DB query
                const appVarVal = (svc?.variables as any)?.[f.name] ??
                  (svc?.variables as any)?.[`login_${f.name}`] ??
                  // Also check all variable keys case-insensitively
                  Object.entries(svc?.variables ?? {}).find(([k]) => k.toLowerCase() === f.name.toLowerCase())?.[1]
                if (appVarVal !== undefined && appVarVal !== null && appVarVal !== '') {
                  data[f.name] = appVarVal
                  scope[f.name] = appVarVal
                  continue
                }
                if (!f.sql?.sql?.trim()) continue
                // Simplified: just run the SQL directly, no variants needed
                // finyear SQL: select sfinyrcode from finyear where active=true
                let _sqlExprVal: any = undefined
                try { _sqlExprVal = (await queryData(app!, f.sql.sql.trim(), {}))?.data?.rows?.[0]?.[Object.keys((await queryData(app!, f.sql.sql.trim(), {}))?.data?.rows?.[0] ?? {})[0]] } catch { }
                if (_sqlExprVal === undefined || _sqlExprVal === null || String(_sqlExprVal) === '') {
                  // Fallback: query without WHERE
                  try {
                    const _tbl = (f.sql.sql.match(/from\s+(\w+)/i)?.[1] ?? '').toLowerCase()
                    const _col = (f.sql.sql.match(/select\s+(\w+)/i)?.[1] ?? '').toLowerCase()
                    if (_tbl && _col) {
                      const _res = await queryData(app!, `select ${_col} from ${_tbl} order by 1 desc limit 1`, {})
                      const _r = _res?.data?.rows?.[0]
                      if (_r) _sqlExprVal = _r[_col] ?? _r[Object.keys(_r)[0]]
                    }
                  } catch { }
                }
                console.log('[POST StepC]', f.name, '=', _sqlExprVal)
                if (_sqlExprVal !== undefined && _sqlExprVal !== null && String(_sqlExprVal) !== '') {
                  data[f.name] = _sqlExprVal
                  scope[f.name] = _sqlExprVal
                  sqlExprResolved.add(f.name)
                }
              }
              console.log('[POST StepC] after loop: data.finyear=', data['finyear'], 'scope.finyear=', scope['finyear'])

              // Step D: exprMode:'expr' fields (2 passes for chained deps like prefix→docid)
              // Inject EXPR_BUILTINS equivalents so today(), concat(), toNum() etc. work
              const postExprBuiltins: Record<string, any> = {
                today: () => new Date().toISOString().slice(0, 10),
                now: () => new Date().toISOString(),
                concat: (...args: any[]) => args.map(a => {
                  if (a === null || a === undefined) return ''
                  if (typeof a === 'object' && 'label' in a) return String(a.label ?? a.value ?? '')
                  return String(a)
                }).join(''),
                toNum: (v: any) => { const n = Number(v); return isNaN(n) ? 0 : n },
                toStr: (v: any) => (v === null || v === undefined) ? '' : String(v),
                padStart: (v: any, len: number, ch = '0') => String(v ?? '').padStart(len, ch),
                padEnd: (v: any, len: number, ch = ' ') => String(v ?? '').padEnd(len, ch),
                roundTo: (v: any, d = 2) => { const n = Number(v); return isNaN(n) ? 0 : parseFloat(n.toFixed(d)) },
                ifNull: (v: any, def: any) => (v === null || v === undefined || v === '') ? def : v,
                upper: (v: any) => String(v ?? '').toUpperCase(),
                lower: (v: any) => String(v ?? '').toLowerCase(),
                trim: (v: any) => String(v ?? '').trim(),
                Math, Number, String, Boolean, parseInt, parseFloat, isNaN, isFinite,
              }
              const evalExprField = (f: any) => {
                if (!f.expression?.trim() || !f.name) return
                if (data[f.name] !== undefined && data[f.name] !== null && data[f.name] !== '') return
                try {
                  const evalScope = { ...postExprBuiltins, ...scope, ...data }
                  const keys = Object.keys(evalScope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
                  const vals = keys.map(k => evalScope[k])
                  // eslint-disable-next-line no-new-func
                  const result = new Function(...keys,
                    `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`
                  )(...vals)
                  if (result !== undefined && result !== null) {
                    data[f.name] = result
                    scope[f.name] = result
                  }
                } catch { /* skip */ }
              }
              const exprFields = schemaFields.filter((f: any) => f.exprMode === 'expr' && f.expression?.trim())
              exprFields.forEach(evalExprField)  // pass 1
              exprFields.forEach(evalExprField)  // pass 2 for chained deps (e.g. prefix needs compcode+finyear)

              // Step E: re-resolve isReference fields set by expr evaluation
              // e.g. ename has exprMode:'expr' expression:'login_company' → sets ename='CHAMPIONS SOFT SOLUTIONS'
              // (company name string). Must convert to FK id via the field's SQL.
              for (const f of schemaFields) {
                if (!f.isReference || !f.name || optCache[f.name]) continue
                const val = data[f.name]
                if (!val || typeof val === 'number') continue
                // Non-numeric string — resolve to FK
                if (/^\d{6,}$/.test(String(val))) continue
                await resolveAndStore(f, val)
              }
              // Re-apply fills in case Step E resolved new option objects
              applyFills()
              // ── 2e. Resolve AutoGenerate prefix/seq (lazy, first row only) ──────
              // Must run after step 2a-2d so 'prefix' expr field has compcode+finyear resolved.
              if (autoGenFields.length && !Object.keys(autoGenCounters).length) {
                await Promise.all(autoGenFields.map((f: any) => resolveAutoGenPrefix(f, data)))
              }

              // AutoSelect SQL Select fields — resolve FK id for unmapped autoSelect fields
              // (e.g. ename with autoSelect:true, fetches single company row → companyid FK)
              for (const f of schemaFields) {
                if (!f.autoSelect || f.modeOfEntry !== 'Select' || !f.sql?.sql?.trim() || !f.name) continue
                if (data[f.name] !== undefined && data[f.name] !== null && data[f.name] !== '') continue
                const cacheKey = `autosel:${f.name}`
                if ((autoGenCounters as any)[cacheKey] !== undefined) {
                  data[f.name] = (autoGenCounters as any)[cacheKey]; continue
                }
                try {
                  const sqlParamNames = (f.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
                  const params: Record<string, any> = {}
                  sqlParamNames.forEach((p: string) => { params[p] = scope[p] ?? data[p] ?? null })
                  const res = await queryData(app!, f.sql.sql, params)
                  const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                  if (rows.length > 0) {
                    const srcField = (f.sql.sourceField ?? '').toLowerCase()
                    const cols = Object.keys(rows[0])
                    const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
                    const fkVal = rows[0][valueCol]
                    data[f.name] = fkVal
                    ;(autoGenCounters as any)[cacheKey] = fkVal
                  }
                } catch { /* skip */ }
              }
              // AutoGenerate fields — assign next sequence value
              console.log('[POST AutoGen] counters:', JSON.stringify(autoGenCounters), '| data.prefix:', data['prefix'], '| data.finyear:', data['finyear'], '| data.docid:', data['docid'])
              autoGenFields.forEach((f: any) => {
                console.log('[POST AutoGen] field:', f.name, '| data val:', data[f.name], '| ctr:', autoGenCounters[f.name])
                if (data[f.name] !== undefined) return
                const ctr = autoGenCounters[f.name]
                if (!ctr) return
                data[f.name] = `${ctr.prefix}${String(ctr.nextNum).padStart(ctr.padLen, '0')}`
                ctr.nextNum++
                console.log('[POST AutoGen] set', f.name, '=', data[f.name])
              })

              // ── 3. Client-side validation ──────────────────────────────
              const validationErrors: string[] = []
              const validationScope = { ...scope }  // scope already includes data
              // Deduplicate by field name — multiple DCs can define the same field
              // (e.g. dc1+dc3 on same table) causing duplicate validation errors.
              const seenValidationFields = new Set<string>()
              schemaFields.forEach((f: any) => {
                if (!f.name || f.name === 'recid') return
                if (f.hidden) return
                if (!(f.name in data)) return
                if (seenValidationFields.has(f.name)) return
                seenValidationFields.add(f.name)
                const value = data[f.name]
                const label = f.caption || f.name
                if (f.allowEmpty === false) {
                  if (value === null || value === undefined || value === '') {
                    validationErrors.push(`${label} is required`); return
                  }
                }
                const validators = Array.isArray(f.validation)
                  ? f.validation
                  : (typeof f.validation === 'string' && f.validation.trim())
                    ? [{ expression: f.validation }]
                    : []
                for (const v of validators) {
                  const expr = v.expression ?? v
                  if (!expr || typeof expr !== 'string' || !expr.trim()) continue
                  const err = evalValidation(expr, validationScope)
                  if (err) validationErrors.push(`${label}: ${err}`)
                }
              })
              if (validationErrors.length) {
                rowResults.push({ rowIdx: ri + 1, rowLabel, status: 'error', error: validationErrors.join(', ') })
                continue   // process remaining rows
              }

              // ── 4. POST with retry ───────────────────────────────────
              const maxRetries = 3
              let attempt = 0
              let posted = false
              while (attempt < maxRetries && !posted) {
                attempt++
                try {
                  const res = await apiInstance.post(
                    `/api/app-users/${app}/form/${screenName}`,
                    { data, mddata: [] }
                  )
                  if (!res.data?.status) {
                    const errMsg: string =
                      res.data?.error?.errMessage ??
                      res.data?.error?.message ??
                      res.data?.message ?? 'Post failed'
                    // Retry on rate limit errors
                    if (attempt < maxRetries && (errMsg.toLowerCase().includes('too many') || errMsg.toLowerCase().includes('rate'))) {
                      await sleep(delayMs * attempt * 2)
                      continue
                    }
                    rowResults.push({ rowIdx: ri + 1, rowLabel, status: 'error', error: errMsg })
                    posted = true
                  } else {
                    const recid = res.data?.data?.id ?? res.data?.data?.recid ?? null
                    rowResults.push({ rowIdx: ri + 1, rowLabel, status: 'ok', recid })
                    posted = true
                  }
                } catch (e: any) {
                  const errMsg: string = e?.response?.data?.error?.errMessage
                    ?? e?.response?.data?.message
                    ?? e?.message ?? 'Post failed'
                  if (attempt < maxRetries) {
                    await sleep(delayMs * attempt * 2)
                    continue
                  }
                  rowResults.push({ rowIdx: ri + 1, rowLabel, status: 'error', error: `[retry ${attempt}] ${errMsg}` })
                  posted = true
                }
              }
            }

            // ── 5. Summary toast + store variables ─────────────────────
            const doneRows  = rowResults.filter(r => r.status === 'ok')
            const errorRows = rowResults.filter(r => r.status === 'error')

            if (resultVar) {
              const ids = doneRows.map(r => r.recid)
              liveParams[resultVar] = ids.length === 1 ? ids[0] : ids
            }
            if (errorVar && errorRows.length) {
              liveParams[errorVar] = errorRows.map(r => `${r.rowLabel}: ${r.error}`).join('\n')
            }

            // Build summary message
            const lines: string[] = []
            if (rowSet.length > 1) {
              // Multi-row: show summary counts + per-error detail
              if (doneRows.length)  lines.push(`✓ ${doneRows.length} record${doneRows.length > 1 ? 's' : ''} saved`)
              if (errorRows.length) lines.push(`✗ ${errorRows.length} record${errorRows.length > 1 ? 's' : ''} failed`)
              errorRows.forEach(r => lines.push(`  ${r.rowLabel}: ${r.error}`))
            } else {
              // Single row: just show the message
              if (errorRows.length) lines.push(errorRows[0].error ?? 'Post failed')
              else lines.push(`Record saved successfully`)
            }

            const hasError = errorRows.length > 0
            const toastTitle = rowSet.length > 1
              ? `Post Results (${rowSet.length} rows)`
              : hasError ? 'Post Error' : 'Post'
            setToastMsg({ title: toastTitle, body: lines.join('\n') })
            // Keep error toasts longer so user can read row details
            setTimeout(() => setToastMsg(null), hasError ? 10000 : 4000)
          }
          continue
        }

        // ── expression / script (default) ────────────────────────────────────
        const script = cmd.script?.trim() ?? ''
        if (script) {
          try { await runScript(script) }
          catch (e) { console.error(`[Action script] error:`, e) }
        }
      } // end for cmd
    }   // end execCmds

    try {
      for (const action of matching) {
        await execCmds(action.commands ?? [])
      }
    } finally {
      setActionProgress(null)   // always close the "Running Action…" overlay
    }
    return liveParams  // return final params (may have been modified by setParamValue)
  }, [report?.actions, appliedParams, allCols, app, svc])

  // ── Scroll position preservation across refreshes ───────────────────────────
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  const savedScrollTop     = useRef<number>(0)

  // ── Re-run report when refreshSignal increments (Ref On Close from popup) ────
  useEffect(() => {
    if (!refreshSignal) return
    if (executed) {
      savedScrollTop.current = scrollContainerRef.current?.scrollTop ?? 0
      runReport(appliedParams, 1)
    }
  }, [refreshSignal])
  const [colStyleOverrides, setColStyleOverrides] = useState<Record<string, React.CSSProperties>>({})

  // ── DrillDown state — inline row panel (kept for non-report drilldowns)
  const [drillDown,     setDrillDown]     = useState<{ rowIndex: number; info: LinkClickInfo } | null>(null)
  // ── DrillDown full — full ReportViewer overlay replacing table view ────────
  const [drillDownFull, setDrillDownFull] = useState<{ info: LinkClickInfo; page: any } | null>(null)

  // ── Sync tab caption with current drilldown ───────────────────────────────
  const originalCaption = report?.rcaption || report?.rname || ''
  useEffect(() => {
    if (!onCaptionChange) return
    if (drillDownFull) {
      const ddCaption = drillDownFull.page?.rcaption || drillDownFull.page?.rname || drillDownFull.info.name
      onCaptionChange(`${originalCaption} › ${ddCaption}`)
    } else {
      onCaptionChange(originalCaption)
    }
  }, [drillDownFull, originalCaption])

  // ── Cell link click handler ──────────────────────────────────────────────────
  const handleCellLink = useCallback((col: ColDef, row: any, rowIndex: number) => {
    const link = col.colLink
    if (!link?.lname || !onLinkClick) return
    const targetName = (link.isdynamic ? String(row[link.lstrName] ?? '') : link.lstrName).trim()
    if (!targetName) return

    // Resolve a value string — supports:
    //   {paramName}  → appliedParams[paramName] ?? svc.variables[paramName]
    //   column value → row[lcol]
    //   static text  → mf.lvalue as-is
    const resolveVal = (lvalue: string, lcol?: string): any => {
      if (lcol) {
        // Case-insensitive column lookup: PostgreSQL returns lowercase column names
        // but the designer may have stored the column name in any case (e.g. 'IONO').
        // row['IONO'] is undefined when the DB returned 'iono' → param silently missing.
        if (row[lcol] !== undefined) return row[lcol]
        const lcolLower = lcol.toLowerCase()
        const matchKey  = Object.keys(row).find(k => k.toLowerCase() === lcolLower)
        if (matchKey !== undefined) return row[matchKey]
      }
      if (!lvalue) return lvalue
      // {token} → report param, else application variable (case-insensitive)
      return resolveLinkValue(lvalue, [appliedParams, (svc as any)?.variables, (svc as any)?.appVars])
    }

    const params: Record<string, any> = {}
    ;(link.mapFields ?? []).forEach(mf => {
      if (!mf.lpname) return
      params[mf.lpname] = resolveVal(mf.lvalue ?? '', mf.lcol)
    })

    const openType = link.openType ?? (link.popUp ? 'Popup' : 'Tab')
    const info: LinkClickInfo = { ltype: link.ltype, name: targetName, lcate: link.lcate, openType, popUp: openType === 'Popup', refOnClose: link.refOnClose, params, rowIndex,
      popupWidth: link.popupWidth, popupHeight: link.popupHeight }
    if (openType === 'DrillDown') {
      // Toggle off if same row clicked again
      if (drillDown?.rowIndex === rowIndex) { setDrillDown(null); setDrillDownFull(null); return }
      // Load page and show full ReportViewer inline
      svc.loadPage(targetName, link.ltype === 'report' ? 'report' : 'screen')
        .then(page => {
          if (!page) return
          if (page._pageType === 'Report') {
            setDrillDownFull({ info, page })
            setDrillDown(null)
          } else {
            // Non-report: fall back to inline panel
            setDrillDown({ rowIndex, info })
            setDrillDownFull(null)
          }
        })
        .catch(() => {})
    } else {
      onLinkClick(info)
    }
  }, [onLinkClick, svc, drillDown, appliedParams])

  const handleApply = (extraOverrides?: Record<string, any>) => {
    // Guard: if called directly as onClick handler, extraOverrides = SyntheticEvent — ignore it
    const overrides = (extraOverrides && typeof extraOverrides === 'object' && !('nativeEvent' in extraOverrides) && !('bubbles' in extraOverrides))
      ? extraOverrides : undefined
    const merged = { ...paramValues, ...(overrides ?? {}) }
    // Exclude Button-type params from localStorage (they hold no serializable value)
    const buttonParamNames = new Set(
      (report?.paramData ?? []).filter((p: any) => p.paramModeOfEntry?.toLowerCase() === 'button').map((p: any) => p.paramName)
    )
    const storable: Record<string, any> = {}
    for (const [k, v] of Object.entries(merged)) {
      if (!buttonParamNames.has(k)) storable[k] = v
    }
    try { localStorage.setItem(storageKey, safeStringify(storable)) } catch {}
    const newParams = { ...merged }
    // Remove Button params + any non-serializable values (DOM, Window, circular)
    const safeParams: Record<string, any> = {}
    for (const [k, v] of Object.entries(merged)) {
      if (buttonParamNames.has(k)) continue
      if (v instanceof Element || v instanceof Node) continue
      if (typeof v === 'object' && v !== null && (v === globalThis || v === window)) continue
      safeParams[k] = v
    }
    safeSetParamValues(safeParams)
    // Only overwrite prevParamsRef when appliedParams is non-empty (i.e. not the very first apply)
    // On the first apply appliedParams={} — keep the localStorage-seeded values intact
    if (Object.keys(appliedParams).length > 0) {
      prevParamsRef.current = { ...appliedParams }
    }
    setAppliedParams(safeParams)
    setParamModalOpen(false)
    setCurrentPage(1)
    executeActions('OnParameterDone', newParams).then((finalParams) => {
      runReport(finalParams, 1)
    })
  }

  // ── Param-In-Header auto-run: once, after the change has settled ──────────
  // A change can cascade (dependent lists reload and pick their first value). Wait until no
  // parameter list is loading and nothing changed for 350 ms, then run once with the final
  // values — and skip it if they equal what already ran. Apply runs at once.
  const paramValuesRef = useRef(paramValues); paramValuesRef.current = paramValues
  const appliedParamsRef = useRef(appliedParams); appliedParamsRef.current = appliedParams
  const handleApplyRef = useRef(handleApply); handleApplyRef.current = handleApply
  const autoRunTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastParamChange = useRef(0)
  const cancelAutoRun = () => { if (autoRunTimer.current) { clearTimeout(autoRunTimer.current); autoRunTimer.current = null } }
  const scheduleAutoRun = () => {
    lastParamChange.current = Date.now()
    cancelAutoRun()
    const tick = () => {
      if (paramListLoads.n > 0 || Date.now() - lastParamChange.current < 350) { autoRunTimer.current = setTimeout(tick, 120); return }
      autoRunTimer.current = null
      const now = paramValuesRef.current
      if (safeStringify(now) === safeStringify(appliedParamsRef.current)) return   // nothing new to run
      handleApplyRef.current({ ...now })
    }
    autoRunTimer.current = setTimeout(tick, 350)
  }
  useEffect(() => () => cancelAutoRun(), [])

  const visibleParams = (report?.paramData ?? []).filter(p =>
    !p.paramHidden && (report?.paraminheader || p.paramModeOfEntry !== 'Button')
  )
  useEffect(() => {
    // Detail of a page relation: params arrive via feedParams/feedSignal — wait for the master.
    // A report WITHOUT parameters has nothing to wait for → it runs at once like a normal report.
    if (external && (report?.paramData ?? []).length > 0) return
    if (autoRun) {
      // Merge feedParams into report params — match case-insensitively against paramName
      const base = initParams(true)
      safeSetParamValues(withFeed(base))   // the param bar shows the passed values
      if (feedParams && Object.keys(feedParams).length) {
        const paramNames = (report?.paramData ?? []).map((p: any) => p.paramName as string)
        Object.entries(feedParams).forEach(([k, v]) => {
          // Exact match first, then case-insensitive
          if (k in base) { base[k] = v }
          else {
            const match = paramNames.find(n => n.toLowerCase() === k.toLowerCase())
            if (match) base[match] = v
          }
        })
      }
      runReport(base, 1); return
    }
    if (visibleParams.length > 0) {
      if (report?.paraminheader) {
        // paraminheader mode — show inline params; run once when their lists have loaded and
        // auto-selected (a run with half-filled defaults would be thrown away a moment later)
        const p = initParams()
        safeSetParamValues(p)
        scheduleAutoRun()
      } else {
        setParamModalOpen(true)
      }
    } else {
      // All params hidden — initialise appliedParams so refresh/action commands use correct values
      const p = initParams()
      safeSetParamValues(p)
      setAppliedParams(p)
      runReport(p, 1)
    }
  }, [])

  // ── Run with params pushed in from a master screen (Screen → Report relation) ──
  useEffect(() => {
    if (!feedSignal) return
    const p = { ...initParams(true), ...(feedParams || {}) }
    safeSetParamValues(p); setAppliedParams(p)
    runReport(p, 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedSignal])

  // ── Filter + Sort data pipeline ──
  const filteredData = useMemo(() => {
    // Search text of a column in a row: its value as stored and as displayed (dates like 07/10/2026),
    // plus the same for each stacked column — used by the column search and Search All Records.
    const byName = new Map<string, ColDef>(((report as any)?.column ?? []).map((c: ColDef) => [c.cname, c]))
    const txt = (v: any, c?: ColDef) => {
      if (v === null || v === undefined || v === '') return ''
      let shown = ''
      try { shown = c ? String(formatValue(v, c) ?? '') : '' } catch { shown = '' }
      return String(v) + '\u0001' + shown
    }
    const searchText = (c: ColDef, row: any) =>
      [txt(row[c.cname], c), ...(c.stackCols ?? []).map(sc => txt(row[sc], byName.get(sc)))].join('\u0001').toLowerCase()
    return rows.filter(row => {
      if (globalSearch.trim()) { const q = globalSearch.toLowerCase(); if (!visCols.some((c) => searchText(c, row).includes(q))) return false }
      for (const [ci, allowed] of colFilters) { const col=visCols[ci]; if (col && !allowed.has(String(row[col.cname]??''))) return false }
      for (const [ci, q] of colSearchVals) { if (!q) continue; const col=visCols[ci]; if (!col) continue; if (!searchText(col, row).includes(q.toLowerCase())) return false }
      for (const [ci, f] of numFilters) { const col=visCols[ci]; if (col) { const n=parseNum(row[col.cname]); if (f.min!==undefined&&n<f.min) return false; if (f.max!==undefined&&n>f.max) return false } }
      for (const [ci, f] of dateFilters) { const col=visCols[ci]; if (col) { const d=new Date(row[col.cname]); if (!isNaN(d.getTime())) { if (f.from&&d<f.from) return false; if (f.to&&d>f.to) return false } } }
      return true
    })
  }, [rows, globalSearch, colFilters, numFilters, dateFilters, colSearchVals, visCols, report])

  const sortedData = useMemo(() => {
    if (sortCol===null||!sortDir) return filteredData
    const col = visCols[sortCol]; if (!col) return filteredData
    return [...filteredData].sort((a,b) => {
      const v1=a[col.cname], v2=b[col.cname]
      if (col.dataType==='numeric') return sortDir==='asc' ? parseNum(v1)-parseNum(v2) : parseNum(v2)-parseNum(v1)
      return sortDir==='asc' ? String(v1??'').localeCompare(String(v2??'')) : String(v2??'').localeCompare(String(v1??''))
    })
  }, [filteredData, sortCol, sortDir, visCols])

  // Default Collapse (report property) — collapse all top-level groups once when
  // data first loads. Re-arms when a new run clears the data, so a refresh
  // re-collapses; the user can still expand freely afterwards.
  useEffect(() => {
    if (!sortedData.length) { didDefaultCollapse.current = false; return }
    if (didDefaultCollapse.current) return
    // Collect keys to collapse — from report-level defaultCollapse (all top-level groups)
    // and/or per-group defaultCollapse on individual GroupDef entries.
    const keys = new Set<string>()
    const reportLevelCollapse = !!(report as any)?.defaultCollapse
    if (groups.length) {
      // Build full groupedRows to get all group keys
      const full = buildGroupRows(sortedData, groups, new Set<string>())
      for (const r of full) {
        if (!r.__group) continue
        const grpDef = groups[r.level]
        const collapse = reportLevelCollapse ? r.level === 0 : (grpDef?.defaultCollapse ?? false)
        if (collapse) keys.add(r.groupKey)
      }
    }
    if (keys.size) {
      setCollapsedGroups(keys)
      didDefaultCollapse.current = true
    }
  }, [sortedData, groups, report])

  // Execute tooltip SQL — replace :paramname placeholders from row values
  const openTooltip = useCallback(async (col: ColDef, row: any, x: number, y: number) => {
    setActiveTooltip({ col, row, x, y })
    setTooltipContent('')
    setTooltipTableData(null)
    setTooltipTableTitle('')
    setTooltipFetched(false)
    const tooltipValue = col.tooltipValue ?? (col.expression ?? '')
    const tooltipSql   = col.tooltipSql   ?? (col.colConditional ?? '')
    try {
      if (tooltipSql) {
        const params: Record<string,any> = { ...appliedParams, ...row }
        const result = await queryData(app ?? '', tooltipSql, params)
        const data: any[] = result?.data ?? result ?? []
        if (!data.length) {
          setTooltipContent('_No data found._')
        } else if (data.length === 1 && tooltipValue) {
          setTooltipContent(tooltipValue.replace(/\{(\w+)\}/g, (_: string, k: string) => String(data[0][k] ?? row[k] ?? '')))
        } else {
          if (tooltipValue) setTooltipTableTitle(tooltipValue.replace(/\{(\w+)\}/g, (_: string, k: string) => String(row[k] ?? '')))
          setTooltipTableData(data)
        }
      } else if (tooltipValue) {
        setTooltipContent(tooltipValue.replace(/\{(\w+)\}/g, (_: string, k: string) => String(row[k] ?? '')))
      }
    } catch { setTooltipContent('_Error loading tooltip._') }
    finally { setTooltipFetched(true) }
  }, [appliedParams, app])

  const runAction = useCallback(async (actionName: string, currentRow?: any) => {
    const action = (report?.actions ?? []).find((a: any) => a.name === actionName)
    if (!action) return
    const field = (action.field ?? 'None').toLowerCase()
    const sel   = currentRow
      ? [currentRow]
      : Array.from(selectedRows).map((i: any) => sortedData[i as number]).filter(Boolean)
    setActionProgress({ label: 'Starting…', current: 0, total: action.commands?.length ?? 1 })
    try {
      if (sel.length > 0) {
        if (field === 'currentrow' && sel.length > 1) { alert('Please select 1 Record only.'); return }
        await executeActions('OnClick', { ...appliedParams, SELECTED_ROWS: sel, CURRENT_ROW: sel[0] }, sel[0], actionName)
        if (action.refreshOnSave) runReport(appliedParams, 1)
      } else {
        if (field === 'none') {
          await executeActions('OnClick', appliedParams, undefined, actionName)
          if (action.refreshOnSave) runReport(appliedParams, 1)
        } else {
          alert('No Records Selected')
        }
      }
    } finally {
      setActionProgress(null)
    }
  }, [report?.actions, selectedRows, sortedData, appliedParams, executeActions, runReport])

  // ── Grouped rows ──
  const groupedRows = useMemo(() => buildGroupRows(sortedData, groups, collapsedGroups), [sortedData, groups, collapsedGroups])
  // Full uncollapsed groupedRows — used by groupDataIndices to determine page membership
  // independent of collapse state. Memoized separately to avoid recomputing on every collapse toggle.
  const fullGroupedRows = useMemo(() => groups.length ? buildGroupRows(sortedData, groups, new Set<string>()) : [], [sortedData, groups])

  // Pre-built groupKey → Set<originalIndex> from full uncollapsed rows.
  // Only recomputes when data or groups change, NOT on collapse/page changes.
  const groupDataIndices = useMemo(() => {
    const map = new Map<string, Set<number>>()
    if (!groups.length) return map
    const stack: string[] = []
    for (const r of fullGroupedRows) {
      if (r.__group) { stack.push(r.groupKey); map.set(r.groupKey, new Set()) }
      else if (r.__groupTotal) { stack.pop() }
      else if (r.__isDataRow) { for (const gk of stack) map.get(gk)?.add(r.__originalIndex) }
    }
    return map
  }, [fullGroupedRows, groups])

  // ── Annotate data rows with rowSpan for group columns ──────────────────────
  // Spans reset at EVERY non-data row (group header / total / extra footer) so
  // rowSpan never visually bleeds across group boundaries.
  const annotatedRows = useMemo(() => {
    const allGroupColNames = new Set(groups.map(g => g.groupName))

    // Group columns: BOTH group.noRepeat=true AND column.noRepeat=true required
    const noRepeatGroupCols = new Set(
      groups
        .filter(g => g.noRepeat)
        .map(g => g.groupName)
        .filter(name => {
          const col = (report?.column ?? []).find((c: ColDef) => c.cname === name)
          return col?.noRepeat === true
        })
    )

    // Non-group columns: only column.noRepeat=true (group flag not applicable)
    const noRepeatDataCols = new Set(
      (report?.column ?? [])
        .filter((c: ColDef) => c.noRepeat && !allGroupColNames.has(c.cname))
        .map((c: ColDef) => c.cname)
    )

    const allRepeatCols = [...noRepeatGroupCols, ...noRepeatDataCols]
    if (!allRepeatCols.length) return groupedRows

    const rows = [...groupedRows]

    allRepeatCols.forEach(gcol => {
      // Numeric "header-total" columns carry the total on the group's first data
      // row and 0/blank on the rest — detect them so those zeros get absorbed
      // into the first row's span (shows the total once instead of "3, 0, 0").
      const colDef = (report?.column ?? []).find((c: ColDef) => c.cname === gcol)
      const isNum  = colDef?.dataType === 'numeric'
      // Track actual rows-array indices of consecutive data rows with same value
      let spanDataIdxs: number[] = []
      let spanVal = ''

      const flush = () => {
        if (spanDataIdxs.length > 1) {
          // First data row in block gets rowSpan; rest get skipCols
          rows[spanDataIdxs[0]] = { ...rows[spanDataIdxs[0]], __rowSpan: { ...rows[spanDataIdxs[0]].__rowSpan, [gcol]: spanDataIdxs.length } }
          for (let k = 1; k < spanDataIdxs.length; k++) {
            rows[spanDataIdxs[k]] = { ...rows[spanDataIdxs[k]], __skipCols: new Set([...(rows[spanDataIdxs[k]].__skipCols ?? []), gcol]) }
          }
        }
        spanDataIdxs = []; spanVal = ''
      }

      rows.forEach((r, rowIdx) => {
        if (!r.__isDataRow) {
          // Group header / total / extra footer — reset span boundary
          flush(); return
        }
        const raw = r[gcol]
        const val = String(raw ?? '')
        // Numeric header-total columns: a 0/blank continues the current span so
        // the total (on the first row) spans the whole group.
        const absorbZero = isNum && spanDataIdxs.length > 0 &&
          (raw == null || val === '' || parseNum(raw) === 0)
        if (spanDataIdxs.length === 0) {
          spanVal = val; spanDataIdxs = [rowIdx]
        } else if (val === spanVal || absorbZero) {
          spanDataIdxs.push(rowIdx)
        } else {
          flush()
          spanVal = val; spanDataIdxs = [rowIdx]
        }
      })
      flush()
    })

    return rows
  }, [groupedRows, groups, report?.column])

  // Keep the print-args snapshot current (used by the reportHtml() script helper).
  printArgsRef.current = { data: sortedData, cols: visCols, annotated: annotatedRows, grps: groups }

  // ── Client-side pagination slice ──
  // When eachPageCall=false we already have all rows — just slice the grouped display.
  // When eachPageCall=true the server returns one page at a time, groupedRows IS the page.
  const pagedGroupedRows = useMemo(() => {
    if (!usePagination || eachPageCall) return annotatedRows

    // Page membership must be computed from ALL data rows (sortedData), not
    // annotatedRows — collapsed groups hide their children from annotatedRows,
    // which would make those groups disappear from the page entirely.
    const start   = (currentPage - 1) * pageSize
    const end     = start + pageSize
    // __originalIndex on data rows maps back to sortedData index
    const pageSet = new Set(
      sortedData.slice(start, end).map((_, i) => start + i)
    )

    // Build groupKey → Set<originalIndex> from the FULL (uncollapsed) groupedRows
    // so collapsed group headers still know whether their data is on this page.
    // (groupDataIndices is pre-memoized above — no rebuild needed here)

    const result: any[] = []
    for (const r of annotatedRows) {
      if (r.__isDataRow) {
        if (pageSet.has(r.__originalIndex)) result.push(r)
      } else if (r.__group) {
        const indices = groupDataIndices.get(r.groupKey)
        let hasPage = false
        if (indices) { for (const idx of indices) { if (pageSet.has(idx)) { hasPage = true; break } } }
        if (hasPage) result.push(r)
      } else if (r.__groupTotal) {
        if (result.some(x => x.__group && x.groupKey === r.groupKey)) result.push(r)
      } else {
        result.push(r)
      }
    }
    return result
  }, [annotatedRows, groupDataIndices, usePagination, eachPageCall, currentPage, pageSize])

  // ── Virtual scrolling — only render visible rows for large datasets ─────────
  // Placed here so pagedGroupedRows is already declared above.
  // Speeds up popup open: React reconciles ~35 rows instead of 750+.
  // Stacked values: columns by name (hidden ones included) + extra height per stacked line
  const colByName = useMemo(() => new Map(((report as any)?.column ?? []).map((c: ColDef) => [c.cname, c])), [report]) as Map<string, ColDef>
  const maxStack  = Math.max(0, ...visCols.map(c => (c.stackCols ?? []).length + (c.stackSep ? 2 : 0)))
  const ROW_H    = 34 + maxStack * 15   // estimated row height px (taller with stacked values)
  const OVERSCAN = 10   // extra rows above/below viewport

  const [scrollTop, _setScrollTop] = useState(0)
  const [vpHeight,  _setVpHeight]  = useState(800)

  // Sync scroll position → triggers virtualRows recompute
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const onScroll = () => _setScrollTop(el.scrollTop)
    const onResize = () => _setVpHeight(el.clientHeight)
    onResize()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize)
    return () => { el.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const vScrollEnabled = !usePagination && pagedGroupedRows.length > 80

  const virtualRows = useMemo(() => {
    if (!vScrollEnabled) return pagedGroupedRows
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
    const endIdx   = Math.min(pagedGroupedRows.length, Math.ceil((scrollTop + vpHeight) / ROW_H) + OVERSCAN)
    return pagedGroupedRows.slice(startIdx, endIdx).map((r, i) => ({ ...r, __vri: startIdx + i }))
  }, [vScrollEnabled, pagedGroupedRows, scrollTop, vpHeight])

  // Alternate Row Color (Report Property): stripe number of each data row by its position in
  // pagedGroupedRows (stable while virtual-scrolling); restarts after every group header.
  const altRows = !!(report as any)?.altRowColor
  const stripeOf = useMemo(() => {
    if (!altRows) return [] as number[]
    const out: number[] = []; let n = 0
    pagedGroupedRows.forEach((r: any, i: number) => {
      if (r.__group) { n = 0; out[i] = -1; return }
      if (r.__groupTotal) { out[i] = -1; return }
      out[i] = n++
    })
    return out
  }, [altRows, pagedGroupedRows])

  const vPaddingTop = vScrollEnabled
    ? Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN) * ROW_H : 0
  const vPaddingBottom = vScrollEnabled
    ? Math.max(0, (pagedGroupedRows.length - Math.min(pagedGroupedRows.length,
        Math.ceil((scrollTop + vpHeight) / ROW_H) + OVERSCAN)) * ROW_H) : 0

  // ── Cell selection stats ──
  const stats = useMemo(() => {
    if (!selectedCells.size) return null
    const nums: number[] = []
    selectedCells.forEach(key => {
      const [r,c] = key.split(':').map(Number)
      const row = sortedData[r]; const col = visCols[c]
      if (row && col && col.dataType==='numeric') { const n=parseNum(row[col.cname]); if (!isNaN(n)) nums.push(n) }
    })
    if (!nums.length) return { count: selectedCells.size }
    const sum = nums.reduce((a,b)=>a+b,0)
    return { count: selectedCells.size, sum, average: sum/nums.length }
  }, [selectedCells, sortedData, visCols])

  // ── Totals ──
  const totals = useMemo(() => {
    const t: Record<string,number> = {}
    if (report.grandTotal) visCols.forEach(c => { if (c.displayToatl && (c.dataType==='numeric'||c.dataType==='character')) { t[c.cname]=sortedData.reduce((s,r)=>s+(evalColVal(c,r)||0),0) } })
    return t
  }, [sortedData, visCols, report.grandTotal])

  // ── Report Summary rows (css-dev Summary tab) ──
  const summaryVals = useMemo(() => computeSummary(report?.summary, sortedData, visCols, report?.column ?? [], { ...((svc as any)?.variables ?? {}), ...appliedParams }),
    [report?.summary, sortedData, visCols, report?.column, appliedParams, svc])
  summaryValsRef.current = summaryVals
  const sumHead = summaryVals.filter(isHeadSum), sumFoot = summaryVals.filter(sv => !isHeadSum(sv))
  // card view: the Summary rows as one full-width card (Header ones above the cards, Footer ones below)
  const sumCard = (list: Record<string, any>[]) => { if (!list.length) return null
              const sc = visCols.filter((c: ColDef) => list.some(sv => summaryCellText(sv[c.cname], c) !== ''))
              return (
                <div style={{ gridColumn:'1 / -1', border:`1px solid ${themeColor}55`, borderRadius:8, padding:'8px 12px', background:'#fff', overflowX:'auto' }}>
                  <table style={{ borderCollapse:'collapse', width:'100%', fontSize:13 }}>
                    <thead>
                      <tr>
                        {sc.map((c: ColDef) => {
                          const num = c.dataType === 'numeric' || list.some(sv => typeof sv[c.cname] === 'number')
                          return <th key={c.cname} style={{ width: num ? 170 : undefined, padding:'2px 8px 4px', fontSize:11, fontWeight:600, color:'#6b7280', textAlign: (num ? 'right' : 'left') as any, borderBottom:`1px solid ${themeColor}33`, whiteSpace:'nowrap' }}>{c.caption || c.cname}</th>
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((sv, si) => (
                        <tr key={si} style={{ borderTop: si ? '1px solid #f1f5f9' : undefined }}>
                          {sc.map((c: ColDef) => (
                            <td key={c.cname} style={{ padding:'5px 8px', color: sv.__style?.color || sumColor, fontWeight: sv.__style?.bold ? 700 : 400, whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums',
                              textAlign: (typeof sv[c.cname] === 'number' || c.dataType === 'numeric' ? 'right' : 'left') as any }}>
                              {summaryCellText(sv[c.cname], c)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
  }
  const sumColor = report?.summaryColor || '#8b1a1a'
  // the Summary rows as columns of caption / value — for the Pivot / Chart view and its Print / PDF / Image / Excel
  const sumColsOf = (list: Record<string, any>[]) => visCols.filter((c: ColDef) => list.some(sv => summaryCellText(sv[c.cname], c) !== ''))
  const sumNum = (list: Record<string, any>[], c: ColDef) => c.dataType === 'numeric' || list.some(sv => typeof sv[c.cname] === 'number')
  const sumHtml = (list: Record<string, any>[]) => { if (!list.length) return ''
    const e = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const sc = sumColsOf(list); if (!sc.length) return ''
    return `<table class="pv-sum" style="border-collapse:collapse;width:100%;font-size:12px;margin:6px 0 8px;border:1px solid ${themeColor}55">
<thead><tr>${sc.map(c => `<th style="padding:3px 8px;font-size:11px;font-weight:600;color:#6b7280;background:#fff;border:none;border-bottom:1px solid ${themeColor}33;text-align:${sumNum(list, c) ? 'right' : 'left'};white-space:nowrap">${e(c.caption || c.cname)}</th>`).join('')}</tr></thead>
<tbody>${list.map(sv => `<tr>${sc.map(c => `<td style="padding:4px 8px;border:none;color:${sv.__style?.color || sumColor};${sv.__style?.bold ? 'font-weight:700;' : ''}text-align:${typeof sv[c.cname] === 'number' || c.dataType === 'numeric' ? 'right' : 'left'};white-space:nowrap;font-variant-numeric:tabular-nums">${e(summaryCellText(sv[c.cname], c))}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  }
  // on screen above (Header) / below (Footer) the pivot or chart
  const sumBar = (list: Record<string, any>[], pos: 'head' | 'foot') => list.length && sumColsOf(list).length ? (
    <div style={{ flexShrink:0, padding:'6px 10px', background:'#fff', [pos === 'head' ? 'borderBottom' : 'borderTop']: '1px solid #e5e7eb', maxHeight:'35%', overflow:'auto' }}>
      {sumCard(list)}
    </div>
  ) : null

  // Pivot / Chart panel showing a pivot table or chart → toolbar Print / Export act on the pivot
  const pivotActive = pivotPanelOpen && pivotTab !== 'fields'
  // ── Export (Report Property "Export"): Excel, CSV, PDF, JSON, XML, Image ──
  // Columns = the visible ones, plus stacked columns hidden in the grid right after their main column
  const exportCols = (): ColDef[] => {
    const out: ColDef[] = []; const seen = new Set(visCols.map(c => c.cname))
    visCols.forEach(c => {
      out.push(c)
      ;(c.stackCols ?? []).forEach(sc => { const sd = colByName.get(sc); if (sd && !seen.has(sc)) { seen.add(sc); out.push({ ...sd, hidden: false }) } })
    })
    return out.filter(c => c.dataType !== 'image')
  }
  const exportExcelNow = () => {
    dpdpService.logExport(report?.rname ?? 'report', 'Excel', sortedData.length)
    exportExcel(
      sortedData, exportCols(),
      report?.rcaption ?? report?.rname ?? 'Report',
      themeColor,
      [report?.rcaption ?? report?.rname ?? '', ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!))].filter(Boolean) as string[],
      annotatedRows, groups, report?.column, summaryVals, sumColor)
  }
  // View Switch One By One → Print / PDF / Image: the table print + every Pivot (table) and Chart (picture) below it
  // One By One without the table: a plain page (title + date) the sections go into
  const oboBaseHtml = () => {
    const e = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const cap = report?.rcaption ?? report?.rname ?? 'Report'
    const subs = [report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!))
    return `<!doctype html><html><head><meta charset="utf-8"><title>${e(cap)}</title><style>@page{size:297mm 210mm;margin:8mm 8mm 8mm 8mm}
body{margin:0;font-family:'Segoe UI',Arial,sans-serif;color:#111827;background:#fff}.t1{font-size:16px;font-weight:700;color:${themeColor};text-align:center;margin:0 0 3px}
.t2{font-size:12px;color:#4b5563;text-align:center;margin:0 0 2px}.meta{font-size:10px;color:#6b7280;text-align:right;margin:4px 0 4px}</style></head><body data-fit-width>
<div class="t1">${e(cap)}</div>${subs.map(t => `<div class="t2">${e(t)}</div>`).join('')}<div class="meta">${e(new Date().toLocaleString('en-GB'))}</div></body></html>`
  }
  const withOneByOne = async (htmlIn: string): Promise<string> => {
    const box = oboRef.current
    const html = viewSwitch === 'onebyone' && oboNoTable ? oboBaseHtml() : htmlIn
    if (viewSwitch !== 'onebyone' || !box || !html) return html
    const esc = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const landscape = /size:\s*(297mm\s+210mm|A4\s+landscape|landscape)/i.test(html)
    const pageW = landscape ? 1060 : 730
    const h2c = (await import('html2canvas')).default
    let out = ''
    for (const sec of Array.from(box.querySelectorAll<HTMLElement>('.pv-sec'))) {
      const cap = sec.dataset.caption || ''
      const t0 = sec.querySelector('table') as HTMLTableElement | null
      let part = ''
      if (t0) {
        const t = t0.cloneNode(true) as HTMLTableElement
        if (t.tHead) { t.tHead.style.position = 'static'; t.tHead.style.top = '' }
        t.querySelectorAll('.pv-tg').forEach(e => e.remove())
        t.style.width = 'auto'; t.style.minWidth = '0'
        // the table's natural width (on screen it is stretched to 100%) — zoom only when that is wider than the page
        const probe = document.createElement('div'); Object.assign(probe.style, { position: 'fixed', left: '-20000px', top: '0', width: 'max-content' })
        probe.appendChild(t.cloneNode(true)); document.body.appendChild(probe)
        const w = probe.offsetWidth; probe.remove()
        const z = w > pageW ? Math.max(0.35, pageW / w) : 1
        t.style.minWidth = w < pageW ? '100%' : '0'
        part = `<div style="${z < 1 ? `zoom:${z.toFixed(3)};` : ''}">${t.outerHTML}</div>`
      } else {
        const target = (sec.lastElementChild as HTMLElement) || sec
        const cv = await h2c(target, { backgroundColor: '#ffffff', scale: 2 })
        part = `<img src="${cv.toDataURL('image/png')}" style="width:100%;max-width:${Math.min(target.clientWidth, pageW)}px;display:block">`
      }
      out += `<div class="obo-sec"><div class="obo-h">${esc(cap)}</div>${part}</div>`
    }
    if (!out) return html
    if (oboNoTable && oboShowPivot) out = sumHtml(sumHead) + out + sumHtml(sumFoot)   // no table print → the Report Summary with the sections
    const css = `<style>.obo-sec{margin:18px 0 0;break-inside:auto}.obo-h{font-size:13px;font-weight:700;color:${themeColor};margin:0 0 6px;padding-bottom:3px;border-bottom:2px solid ${themeColor}33}
.obo-sec table{border-collapse:collapse}.obo-sec th,.obo-sec td{border:1px solid #d1d5db}.obo-sec thead th{border-color:rgba(255,255,255,.4)}
.obo-sec thead{display:table-header-group}.obo-sec tbody tr{break-inside:avoid}.obo-sec img{break-inside:avoid}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style>`
    const withCss = html.includes('</head>') ? html.replace('</head>', css + '</head>') : css + html
    return withCss.includes('</body>') ? withCss.replace(/<\/body>(?![\s\S]*<\/body>)/, `<div class="obo">${out}</div></body>`) : withCss + `<div class="obo">${out}</div>`
  }
  const exportAs = async (fmt: 'excel' | 'csv' | 'pdf' | 'json' | 'xml' | 'image') => {
    setExportOpen(false); setMoreOpen(false)
    // Pivot / Chart open → the toolbar's Export exports the pivot (as shown) instead of the rows
    if (pivotActive) {
      if (fmt === 'excel' || fmt === 'pdf' || fmt === 'image') {
        if (pivotExportRef.current) await pivotExportRef.current(fmt); else toast.error('Build the pivot first')
      }
      return
    }
    if (fmt === 'excel') { exportExcelNow(); return }
    const cols = exportCols()
    const base = `${(report?.rname ?? 'report').replace(/[^\w.-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}`
    const save = (blob: Blob, ext: string) => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${base}.${ext}`
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
    }
    // the value as data: numbers as numbers, everything else as shown on screen (dates DD/MM/YYYY)
    const cell = (row: any, c: ColDef) => {
      const v = c.colexpression?.trim() ? evalColVal(c, row) : row[c.cname]
      if (v === null || v === undefined || v === '') return ''
      if (c.dataType === 'numeric') { const n = parseNum(v); return Number.isFinite(n) ? n : v }
      const f = formatValue(v, c); return f === null || f === undefined ? '' : String(f)
    }
    dpdpService.logExport(report?.rname ?? 'report', fmt.toUpperCase(), sortedData.length)
    setExporting(fmt)
    try {
      if (fmt === 'csv') {
        const q = (x: any) => { const t = String(x ?? ''); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
        const lines = [cols.map(c => q(c.caption || c.cname)).join(','), ...sortedData.map(r => cols.map(c => q(cell(r, c))).join(','))]
        save(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'csv')
      } else if (fmt === 'json') {
        const data = sortedData.map(r => Object.fromEntries(cols.map(c => [c.cname, cell(r, c)])))
        save(new Blob([JSON.stringify({ report: report?.rname ?? '', caption: report?.rcaption ?? '', exportedAt: new Date().toISOString(), rows: data }, null, 2)], { type: 'application/json' }), 'json')
      } else if (fmt === 'xml') {
        const esc = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        const tag = (n: string) => { const t = n.replace(/[^A-Za-z0-9_.-]/g, '_'); return /^[A-Za-z_]/.test(t) ? t : '_' + t }
        const body = sortedData.map(r => `  <row>\n${cols.map(c => `    <${tag(c.cname)}>${esc(cell(r, c))}</${tag(c.cname)}>`).join('\n')}\n  </row>`).join('\n')
        save(new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<report name="${esc(report?.rname ?? '')}" caption="${esc(report?.rcaption ?? '')}">\n${body}\n</report>\n`], { type: 'application/xml' }), 'xml')
      } else {
        // PDF and Image use the report's print layout (same as 🖨 Print)
        // PDF / Image look like the screen: the on-screen columns, stacked values below their main column
        // Card view → the cards; Table view → the table
        let html = (cardView ? printCards(sortedData, visCols, { ...report, __summaryVals: summaryVals } as any, themeColor, resolveStr, report?.column, (report as any)?.cardsPerRow, groups.length ? annotatedRows : undefined) : printReport(sortedData, visCols, { ...report, __summaryVals: summaryVals } as any, themeColor, annotatedRows, groups, resolveStr, report?.column)) || ''
        if (!html) throw new Error('nothing to export')
        html = await withOneByOne(html)   // One By One: + every Pivot / Chart
        const widthPx = visCols.reduce((s, c) => s + (Number(c.colWith) || 100), 0)
        if (fmt === 'pdf') {
          const landscape = widthPx > 700          // wide reports on landscape pages
          html = html.replace('</head>', `<style>@page{size:${landscape ? '297mm 210mm' : '210mm 297mm'};margin:8mm 8mm 8mm 8mm}body{padding:0!important}</style></head>`)
          save(await htmlToPdf(html), 'pdf')
        } else {
          const html2canvas = (await import('html2canvas')).default
          const ifr = document.createElement('iframe')
          Object.assign(ifr.style, { position: 'fixed', left: '-10000px', top: '0', width: Math.max(800, widthPx + 40) + 'px', height: '200px', border: '0' })
          document.body.appendChild(ifr)
          try {
            const d = ifr.contentDocument!; d.open(); d.write(html); d.close()
            await new Promise(r => setTimeout(r, 300))
            const el = d.body
            ifr.style.height = el.scrollHeight + 'px'
            const canvas = await html2canvas(el, { backgroundColor: '#ffffff', scale: 2, windowWidth: el.scrollWidth, windowHeight: el.scrollHeight })
            const blob: Blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('image failed')), 'image/png'))
            save(blob, 'png')
          } finally { ifr.remove() }
        }
      }
    } catch (e: any) {
      toast.error(`Export failed: ${e?.message ?? e}`)
    } finally { setExporting('') }
  }
  const EXPORT_ITEMS_ALL: { fmt: 'excel' | 'csv' | 'pdf' | 'json' | 'xml' | 'image'; label: string; icon: string }[] = [
    { fmt: 'excel', label: 'Excel (.xlsx)', icon: '📊' }, { fmt: 'csv', label: 'CSV (.csv)', icon: '🧾' },
    { fmt: 'pdf', label: 'PDF (.pdf)', icon: '📄' },       { fmt: 'json', label: 'JSON (.json)', icon: '{ }' },
    { fmt: 'xml', label: 'XML (.xml)', icon: '</>' },      { fmt: 'image', label: 'Image (.png)', icon: '🖼' },
  ]
  // Pivot / Chart open: Excel (pivot table only), PDF, Image of the pivot
  const EXPORT_ITEMS = pivotActive
    ? EXPORT_ITEMS_ALL.filter(it => it.fmt === 'pdf' || it.fmt === 'image' || (it.fmt === 'excel' && pivotTab === 'pivot'))
    : EXPORT_ITEMS_ALL

  // ── Pagination derived ──
  const totalClientPages = usePagination && !eachPageCall
    ? Math.max(1, Math.ceil(filteredData.length / pageSize))
    : null   // server-side: unknown total

  // ── Merge groups ──
  const hasColGroups = visCols.some(c => c.colGroup)
  const grpRendered = new Set<string>()

  // ── Auto-fit all columns ──
  const autoFitAll = () => {
    const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d'); if (!ctx) return
    const newWidths = new Map<number,number>()
    visCols.forEach((col, i) => {
      // Skip image columns — keep their designer-set width unchanged
      if (col.dataType === 'image') { newWidths.set(i, col.colWith ?? 60); return }
      ctx.font = '700 11pt Outfit, sans-serif'
      let max = Math.max(60, ctx.measureText(col.caption || col.cname).width + 40)
      ctx.font = '400 11pt Outfit, sans-serif'
      const sample = Math.min(100, sortedData.length)
      for (let r = 0; r < sample; r++) {
        max = Math.max(max, ctx.measureText(String(sortedData[r][col.cname] ?? '')).width + 24)
      }
      // Never go below the stored colWith — respect designer-set widths as minimum
      const storedW = col.colWith ?? 60
      newWidths.set(i, Math.max(storedW, Math.min(max, 600)))
    })
    setColWidths(newWidths)
  }

  // ── Filter summary ──
  // Resolve {param} placeholders in any string
  const resolveStr = useCallback((s: string) => {
    const appVars: Record<string, any> = (svc as any)?.variables ?? {}
    return s.replace(/\{(\w+)\}/g, (_m: string, k: string) => {
      if (appliedParams[k] !== undefined) return String(appliedParams[k])
      const av = appVars[k] ?? appVars[k.toLowerCase()] ?? appVars[k.toUpperCase()]
      return av !== undefined ? String(av) : `{${k}}`
    })
  }, [appliedParams, svc])

  const filterSummary = visibleParams.length > 0
    ? visibleParams.map(p => `${liveCaption(p.paramCaption, appliedParams, svc?.variables)||p.paramName} :- ${appliedParams[p.paramName]??''}`).join('  ')
    : null

  const totalFilterCount = colFilters.size + numFilters.size + dateFilters.size

  // ── Report Theme from App Settings — reactive to profile load ──
  const getReportTheme = () =>
    (svc?.appProperties as any)?.themes?.report
    ?? (svc as any)?.profile?.theme?.report
    ?? (svc?.appProperties as any)?.general?.theme?.report
    ?? {}
  const [reportTheme, setReportTheme] = useState<Record<string,any>>(getReportTheme)
  useEffect(() => {
    const t = getReportTheme()
    if (t && Object.keys(t).length > 0) setReportTheme(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(svc as any)?.profile?.theme?.report, (svc?.appProperties as any)?.themes?.report])
  const isDefaultColor = (c?: string) => !c || c === '#ffffff' || c === '#fff' || c === 'white' || c === 'transparent'
  const rptHeaderBg    = !isDefaultColor(reportTheme.background) ? reportTheme.background : undefined
  const isDefaultText  = (c?: string) => !c || c === '#000000' || c === '#000' || c === 'black'
  const rptHeaderColor = !isDefaultText(reportTheme.color) ? reportTheme.color : undefined
  const rptFont       = reportTheme.font        || undefined
  const rptFontSize   = reportTheme.fontSize    || undefined

  // ── Styles ──
  const headerBg = themeColor   // blue report title bar — always app primary color
  const btnS: React.CSSProperties = { padding:'6px 14px', background:'rgba(255,255,255,.2)', color:'white', border:'1px solid rgba(255,255,255,.3)', borderRadius:4, fontSize:13, fontWeight:600, cursor:'pointer', whiteSpace:'nowrap', fontFamily:"'Outfit',sans-serif" }
  const DIVIDER = '1px solid rgba(255,255,255,.25)'
  const FREEZE_BORDER = '2px solid ' + (rptHeaderBg || 'var(--css-primary,#106ebe)') + '88'
  const thS = (i: number): React.CSSProperties => ({
    padding:'8px 10px', fontWeight:700, fontSize: rptFontSize || 12, color: rptHeaderColor || '#fff',
    fontFamily: rptFont || undefined,
    background: i < frozen ? (rptHeaderBg || 'var(--css-primary,#106ebe)') : (rptHeaderBg || 'var(--css-primary,#106ebe)'),
    borderTop: '2px solid rgba(255,255,255,0.3)',
    borderBottom:'2px solid rgba(255,255,255,0.4)',
    borderRight: i === frozen-1 ? FREEZE_BORDER : '1px solid rgba(255,255,255,0.2)',
    whiteSpace:'nowrap', cursor:'pointer', userSelect:'none',
    position: i < frozen ? 'sticky' : 'relative',
    left: i < frozen ? visCols.slice(0,i).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0) : 'auto',
    zIndex: i < frozen ? 12 : 2, minWidth: getColW(i), width: getColW(i), maxWidth: getColW(i),
    boxShadow: i===frozen-1 ? '4px 0 8px rgba(0,0,0,.18)' : 'none',
  })

  // ── View Switch One By One ──
  // Default View Table → the table, then every Pivot / Chart below it. Default View Pivot / Chart → no table: only those.
  // Sections: Pivots when the Pivot button is on or Default View = Pivot; Charts likewise.
  const oboDv = (report as any)?.defaultView
  const oboNoTable = viewSwitch === 'onebyone' && (oboDv === 'pivot' || oboDv === 'chart')
  const oboShowPivot = showPivot || oboDv === 'pivot', oboShowChart = showChart || oboDv === 'chart'
  // Pagination on → the Pivot / Chart use the rows of the current page, like the table (server paging: already so)
  const pvPageData = usePagination && !eachPageCall ? sortedData.slice((currentPage - 1) * pageSize, currentPage * pageSize) : sortedData
  const oboEl = viewSwitch === 'onebyone' && executed && (oboShowPivot || oboShowChart) ? (
    <div ref={oboRef} style={{ padding:'8px 0 24px', background:'#fff' }}>
      {/* no table → the Report Summary goes here (Header above the sections) */}
      {oboNoTable && oboShowPivot && sumHead.length > 0 && <div style={{ padding:'0 10px' }}>{sumCard(sumHead)}</div>}
      {([...(oboShowPivot ? pivotViewList.map(v => ({ k: 'pivot' as const, v })) : []), ...(oboShowChart ? chartViewList.map(v => ({ k: 'chart' as const, v })) : [])]).map(({ k, v }) => (
        <div key={k + v.id} className="pv-sec" data-caption={v.caption || v.name || v.id} style={{ margin:'14px 0 6px' }}>
          <div style={{ padding:'6px 12px', fontSize:14, fontWeight:700, color:themeColor, borderBottom:'2px solid '+themeColor+'33', marginBottom:6 }}>{v.caption || v.name || (k === 'chart' ? 'Chart' : 'Pivot')}</div>
          {pvPanel(pvCfg[`${k}:${v.id}`] ?? EMPTY_CFG, true, v, k)}
        </div>
      ))}
      {oboNoTable && oboShowPivot && sumFoot.length > 0 && <div style={{ padding:'10px 10px 0' }}>{sumCard(sumFoot)}</div>}
    </div>
  ) : null
  // pagination bar (table view: below the table · Pivot / Chart view: below the pivot)
  const paginationEl = usePagination && executed ? (

        <div style={{ background:'#f9fafb', borderTop:'1px solid #e5e7eb', padding:'7px 16px', display:'flex', alignItems:'center', gap:12, flexShrink:0, flexWrap:'wrap' }}>
          {/* Rows per page selector */}
          <div style={{ display:'flex', alignItems:'center', gap:6 }}>
            <span style={{ fontSize:12, color:'#6b7280', whiteSpace:'nowrap' }}>Rows per page:</span>
            <div style={{ position:'relative' }}>
              <select value={[10,20,50,100].includes(pageSize) ? String(pageSize) : 'all'}
                onChange={e => {
                  const ps = e.target.value === 'all' ? 99999 : Number(e.target.value) as 10|20|50|100
                  setPageSize(ps)
                  setCurrentPage(1)
                  if (eachPageCall) runReport(appliedParams, 1)
                }}
                style={{ fontSize:12, border:'1px solid #d1d5db', borderRadius:5, padding:'4px 24px 4px 8px', background:'#fff', cursor:'pointer', outline:'none', appearance:'none', color:'#374151', fontFamily:"'Outfit',sans-serif", fontWeight:500, minWidth:60 }}>
                {[10,20,50,100].map(n => <option key={n} value={String(n)}>{n}</option>)}
                <option value="all">All</option>
              </select>
              <span style={{ position:'absolute', right:6, top:'50%', transform:'translateY(-50%)', pointerEvents:'none', fontSize:9, color:'#9ca3af' }}>▼</span>
            </div>
          </div>

          <div style={{ flex:1 }} />

          {/* Page info */}
          {totalClientPages !== null && (
            <span style={{ fontSize:12, color:'#6b7280' }}>
              Page <strong>{currentPage}</strong> of <strong>{totalClientPages}</strong>
              {' '}·{' '}<strong>{filteredData.length}</strong> rows
            </span>
          )}
          {eachPageCall && (
            <span style={{ fontSize:12, color:'#6b7280' }}>
              Page <strong>{currentPage}</strong>{hasMoreRows ? '+' : ''}
              {' '}·{' '}<strong>{rows.length}</strong> rows
            </span>
          )}

          {/* Prev / page numbers / Next */}
          {/* Prev */}
          <button disabled={currentPage <= 1 || running}
            onClick={() => {
              const p = currentPage - 1
              setCurrentPage(p)
              if (eachPageCall) runReport(appliedParams, p)
            }}
            style={{ padding:'3px 10px', borderRadius:4, border:'1px solid #e5e7eb', background: currentPage <= 1 ? '#f3f4f6' : '#fff', color: currentPage <= 1 ? '#d1d5db' : '#374151', fontSize:12, cursor: currentPage <= 1 ? 'not-allowed' : 'pointer', fontWeight:600 }}>
            ‹ Prev
          </button>

          {/* Page number buttons — client-side shows all pages; server-side shows ±2 */}
          {(() => {
            const total = totalClientPages ?? (hasMoreRows ? currentPage + 1 : currentPage)
            const pages: number[] = []
            for (let p = Math.max(1, currentPage - 2); p <= Math.min(total, currentPage + 2); p++) pages.push(p)
            return pages.map(p => (
              <button key={p}
                onClick={() => {
                  setCurrentPage(p)
                  if (eachPageCall) runReport(appliedParams, p)
                }}
                style={{ minWidth:30, padding:'3px 8px', borderRadius:4, border:'1px solid', borderColor: p === currentPage ? themeColor : '#e5e7eb', background: p === currentPage ? themeColor : '#fff', color: p === currentPage ? '#fff' : '#374151', fontSize:12, cursor:'pointer', fontWeight: p === currentPage ? 700 : 400 }}>
                {p}
              </button>
            ))
          })()}

          {/* Next */}
          <button
            disabled={running || (totalClientPages !== null ? currentPage >= totalClientPages : !hasMoreRows)}
            onClick={() => {
              const p = currentPage + 1
              setCurrentPage(p)
              if (eachPageCall) runReport(appliedParams, p)
            }}
            style={{ padding:'3px 10px', borderRadius:4, border:'1px solid #e5e7eb', background: (totalClientPages !== null ? currentPage >= totalClientPages : !hasMoreRows) ? '#f3f4f6' : '#fff', color: (totalClientPages !== null ? currentPage >= totalClientPages : !hasMoreRows) ? '#d1d5db' : '#374151', fontSize:12, cursor: (totalClientPages !== null ? currentPage >= totalClientPages : !hasMoreRows) ? 'not-allowed' : 'pointer', fontWeight:600 }}>
            Next ›
          </button>
        </div>
  ) : null

  // ── Pivot / Chart panel for one config. bodyOnly → just that config's pivot table / chart (All, One By One);
  //    kindIn: which view's table / chart (default: the open view)
  function pvPanel(cfgIn: PvCfg, bodyOnly: boolean, vDef?: PvViewDef, kindIn?: 'pivot' | 'chart'): any {
        const kindV: 'pivot' | 'chart' = kindIn ?? pvView
        // every report column — hidden ones too (a pivot often uses hidden columns): caption, Data Type format, alignment
        const allCols: ColDef[] = (report?.column ?? []) as ColDef[]
        // column expressions (colexpression) give values the SQL row does not have — e.g. out1 / outval built from
        // the Particulars text — so the pivot computes the ones it uses (rows / columns / measures / order by)
        const usedCols = new Set([...cfgIn.rows, ...cfgIn.cols, ...cfgIn.meas, ...Object.values(cfgIn.order ?? {}).map(o => o.by)].map(x => String(x)))
        const exprCols = allCols.filter(c => c.colexpression?.trim() && usedCols.has(c.cname))
        const withExpr = !exprCols.length ? pvPageData : pvPageData.map(r => {
          const o = { ...r }
          const ks = Object.keys(r).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
          for (const c of exprCols) {
            // eslint-disable-next-line no-new-func
            try { o[c.cname] = new Function(...ks, `"use strict"; return (${c.colexpression})`)(...ks.map(k => r[k])) } catch { /* keep the raw value */ }
          }
          return o
        })
        // the current page's rows when paginated; fields with Split ("A|B|C") → one row per part, the parts of all
        // split fields of a row paired by position (out1 "AMC|CGST" + outval "1500|37.50" → 2 rows)
        const sortedData = pvSplitRows(withExpr, cfgIn.split)
        // one config's fields (the open one, or — for "All" — each config in turn, bodyOnly = just its table / chart)
        const pivotRows = cfgIn.rows, pivotCols = cfgIn.cols, pivotMeasures = cfgIn.meas, pivotAgg = cfgIn.agg, pivotOrder = cfgIn.order, pivotKind = cfgIn.kind
        const pivotTab = bodyOnly ? kindV : pivotTabState
        const chartType = bodyOnly ? (((vDef?.defaultType as any) || 'bar') as typeof chartTypeState) : chartTypeState
        // Classify cols: numeric → measure candidates, others → dimension
        // … unless the report's Pivot tab moved a field (⇄): role 'kind' entries
        const isMeas = (c: ColDef) => (pivotKind[c.cname] ?? (c.dataType === 'numeric' ? 'measure' : 'dim')) === 'measure'
        // ⇄ move a field between Dimension and Measure (taken out of Rows / Columns / Measures)
        const moveKind = (c: ColDef) => {
          const to: 'dim' | 'measure' = isMeas(c) ? 'dim' : 'measure'
          setPivotRows(p => p.filter(x => x !== c.cname)); setPivotCols(p => p.filter(x => x !== c.cname)); setPivotMeasures(p => p.filter(x => x !== c.cname))
          setPivotKind(k => { const n = { ...k }; if (to === (c.dataType === 'numeric' ? 'measure' : 'dim')) delete n[c.cname]; else n[c.cname] = to; return n })
        }
        const dimCols  = allCols.filter(c => !isMeas(c))
        const measCols = allCols.filter(c => isMeas(c))

        const toggleArr = (arr: string[], set: (v:string[])=>void, val: string) =>
          set(arr.includes(val) ? arr.filter(x=>x!==val) : [...arr, val])

        // Aggregation of a measure (see pivotAgg) — numeric columns sum, text / date columns show the value
        const aggOf = (m: string) => pivotAgg[m] ?? (allCols.find(c => c.cname === m)?.dataType === 'numeric' ? 'sum' : 'value')
        const addable = (m: string) => { const a = aggOf(m); return a === 'sum' || a === 'count' }   // totals only make sense for these
        // Build pivot table data
        // compare two Order By values: empty last, numbers numerically, ISO dates by time, text A→Z (natural)
        const pvCmp = (a: any, b: any) => {
          const ea = a === null || a === undefined || a === '', eb = b === null || b === undefined || b === ''
          if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1
          const na = typeof a === 'number' ? a : (/^-?\d+(\.\d+)?$/.test(String(a).trim()) ? Number(a) : NaN)
          const nb = typeof b === 'number' ? b : (/^-?\d+(\.\d+)?$/.test(String(b).trim()) ? Number(b) : NaN)
          if (!isNaN(na) && !isNaN(nb)) return na - nb
          const iso = /^\d{4}-\d{2}-\d{2}/
          if (iso.test(String(a)) && iso.test(String(b))) return new Date(a).getTime() - new Date(b).getTime()
          return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
        }
        const buildPivot = () => {
          if (!pivotMeasures.length) return null
          const rowKeys   = pivotRows
          const colKeys   = pivotCols
          const measKeys  = pivotMeasures

          // Unique combos (first row of each kept), then sorted by each field's Order By
          // (level by level: outer field first; a field without Order By keeps the data order of its values)
          const combosOf = (keys: string[], forceSort = false) => {
            const m = new Map<string, { c: any; r: any }>()
            sortedData.forEach(r => { const id = keys.map(k=>String(r[k]??'')).join('|'); if (!m.has(id)) m.set(id, { c: keys.reduce((o,k)=>({...o,[k]:r[k]}),{}), r }) })
            const list = [...m.values()]
            const withRow = (x: { c: any; r: any }) => Object.defineProperty(x.c, '__r', { value: x.r, enumerable: false })   // a source row (group display col …)
            if (!forceSort && !keys.some(k => pivotOrder[k]?.by)) return list.map(withRow)
            const firstAt = keys.map(k => { const f = new Map<string, number>(); list.forEach((x, i) => { const v = String(x.r[k] ?? ''); if (!f.has(v)) f.set(v, i) }); return f })
            const ov = (x: any, k: string) => x.r[pivotOrder[k].by]
            list.sort((a, b) => {
              for (let i = 0; i < keys.length; i++) {
                const k = keys[i], o = pivotOrder[k]
                const d = o?.by ? pvCmp(ov(a, k), ov(b, k)) * (o.dir === 'desc' ? -1 : 1)
                                : (firstAt[i].get(String(a.r[k] ?? '')) ?? 0) - (firstAt[i].get(String(b.r[k] ?? '')) ?? 0)
                if (d) return d
                // same order value but a different field value → keep them apart in data order
                const sa = String(a.r[k] ?? ''), sb = String(b.r[k] ?? '')
                if (sa !== sb) return (firstAt[i].get(sa) ?? 0) - (firstAt[i].get(sb) ?? 0)
              }
              return 0
            })
            return list.map(withRow)
          }
          // Report Groups (Group tab) group the pivot rows too: the group columns lead the row identity
          // (each group a block of consecutive rows), even when they are not pivot Rows themselves
          const grpKeys = groups.map(g => g.groupName).filter(k => !!k && sortedData.some(r => k in r))
          const rkKeys  = [...grpKeys, ...rowKeys.filter(k => !grpKeys.includes(k))]
          const rowCombos = combosOf(rkKeys, grpKeys.length > 0)
          const colCombos = colKeys.length ? combosOf(colKeys) : [{}]

          // Aggregate: for each (rowCombo, colCombo, measure) → sum / count / avg / min / max / value
          const agg = new Map<string, any>()
          const cnt = new Map<string, number>()
          const firstRow = new Map<string, any>()   // rk||ck → the first source row of that cell (column link / action on a pivot cell)
          const isEmpty = (v: any) => v === null || v === undefined || v === ''
          sortedData.forEach(r => {
            const rk = rkKeys.map(k=>String(r[k]??'')).join('|')
            const ck = colKeys.map(k=>String(r[k]??'')).join('|')
            if (!firstRow.has(`${rk}||${ck}`)) firstRow.set(`${rk}||${ck}`, r)
            measKeys.forEach(m => {
              const key = `${rk}||${ck}||${m}`
              const a = aggOf(m), v = r[m]
              if (a === 'value') { if (!agg.has(key) && !isEmpty(v)) agg.set(key, v); return }
              if (a === 'count') { if (!isEmpty(v)) agg.set(key, (agg.get(key) ?? 0) + 1); return }
              if (isEmpty(v)) return
              const n = parseNum(v)
              if (a === 'min') agg.set(key, agg.has(key) ? Math.min(agg.get(key), n) : n)
              else if (a === 'max') agg.set(key, agg.has(key) ? Math.max(agg.get(key), n) : n)
              else { agg.set(key, (agg.get(key) ?? 0) + n); cnt.set(key, (cnt.get(key) ?? 0) + 1) }
            })
          })
          // avg = sum / count of non-empty values
          agg.forEach((v, key) => { const m = key.slice(key.lastIndexOf('||') + 2); if (aggOf(m) === 'avg') agg.set(key, v / (cnt.get(key) || 1)) })

          return { rowCombos, colCombos, measKeys, agg, rowKeys, colKeys, rkKeys, grpKeys, firstRow }
        }
        // ── Column Link / OnClick Action on pivot cells (same as the table: action first, else the link) ──
        // Row / column field cell → its first source row · measure cell → the first source row of that cell,
        // with the measure set to the value shown (sum / count …)
        const pvLinkCol = (k: string): ColDef | null => { const c = allCols.find(x => x.cname === k); return c && (c.colAction || (c.colLink?.lname && onLinkClick)) ? c : null }
        const pvCellClick = (c: ColDef, row: any) => {
          if (!row) return
          if (onCellClick?.(c.cname, row, true)) return
          if (c.colAction) { runAction(c.colAction, row); return }
          if (c.colLink?.lname && onLinkClick) { const i = sortedData.indexOf(row); handleCellLink(c, row, -2 - (i < 0 ? 0 : i)) }
        }
        const pvLinkSt = (c: ColDef | null): React.CSSProperties => c ? { cursor: 'pointer', color: themeColor, textDecoration: c.colLink?.lname ? 'underline' : undefined } : {}

        const pivot = (pivotTab === 'pivot' || pivotTab === 'chart') ? buildPivot() : null
        const userCfg = (pvView === 'chart' ? chartUserCfg : pivotUserCfg) && !showAllCfg   // Show Fields / ⚙ Fields / Clear all (not for All)

        // ── Pivot Print / PDF / Image / Excel — exactly what is on screen (pivot table, or the chart as a picture) ──
        const pivotExport = async (fmt: 'print' | 'pdf' | 'image' | 'excel') => {
          const box = pivotBoxRef.current
          if ((!pivot && !showAllCfg) || !box) { toast.error('Build the pivot first'); return }
          // sections: All → every config (caption + its table / chart), else the one on screen
          const secs: { cap: string; el: HTMLElement }[] = showAllCfg
            ? Array.from(box.querySelectorAll<HTMLElement>('.pv-sec')).map(el => ({ cap: el.dataset.caption || '', el }))
            : [{ cap: '', el: box }]
          const table = pivotTab === 'pivot' ? secs.map(x => x.el.querySelector('table') as HTMLTableElement | null).find(Boolean) ?? null : null
          if (pivotTab === 'pivot' && !table) return
          const esc = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          const caption = report?.rcaption ?? report?.rname ?? 'Report'
          const subs = [report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!))
          const base = `${(report?.rname ?? 'report').replace(/[^\w.-]+/g, '_')}_pivot_${new Date().toISOString().slice(0, 10)}`
          const save = (blob: Blob, ext: string) => {
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${base}.${ext}`
            document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
          }
          setPivotBusy(fmt)
          try {
            dpdpService.logExport(report?.rname ?? 'report', 'PIVOT-' + fmt.toUpperCase(), sortedData.length)
            if (fmt === 'excel') {
              if (!table) { toast.error('Excel: open the Pivot table tab'); return }
              const tables = secs.map(x => ({ cap: x.cap, t: x.el.querySelector('table') as HTMLTableElement | null })).filter(x => x.t) as { cap: string; t: HTMLTableElement }[]
              const XS = await loadXlsxStyle()
              if (!XS?.utils) throw new Error('xlsx-js-style did not load')
              const argb = (css: string, dflt: string) => {
                const m = String(css || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
                if (m) { const a = m[4] === undefined ? 1 : Number(m[4]); if (a === 0) return dflt
                  const mix = (c: number, bg: number) => Math.round(c * a + bg * (1 - a))
                  const bg = parseInt(dflt.slice(2, 4), 16), bg2 = parseInt(dflt.slice(4, 6), 16), bg3 = parseInt(dflt.slice(6, 8), 16)
                  return 'FF' + [mix(+m[1], bg), mix(+m[2], bg2), mix(+m[3], bg3)].map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase() }
                return dflt
              }
              const theme = 'FF' + themeColor.replace('#', '').slice(0, 6).toUpperCase()
              const bd = (c: string) => { const x = { style: 'thin', color: { rgb: c } }; return { top: x, bottom: x, left: x, right: x } }
              // one sheet per table (All → one per config, named by its caption)
              const sheetOf = (table: HTMLTableElement, secCap: string) => {
              const aoa: any[][] = [], merges: any[] = [], styles: any[][] = []
              const nCols = (() => { const tr = table.tHead?.rows[0]; let n = 0; Array.from(tr?.cells ?? []).forEach(c => n += c.colSpan); return Math.max(n, 1) })()
              // titles
              ;[caption, ...subs, ...(secCap ? [secCap] : [])].forEach((t, i) => {
                aoa.push([t, ...Array(nCols - 1).fill('')]); merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: nCols - 1 } })
                styles.push([{ font: { name: 'Calibri', sz: i ? 11 : 14, bold: !i, color: { rgb: i ? 'FF4B5563' : theme } }, alignment: { horizontal: 'center' } }])
              })
              aoa.push([]); styles.push([])
              // Report Summary rows: a caption row, then one row of values per summary line
              const pushSum = (list: Record<string, any>[]) => {
                const sc = sumColsOf(list); if (!sc.length) return
                const r0 = aoa.length
                aoa[r0] = sc.map(c => c.caption || c.cname); styles[r0] = sc.map(c => ({ font: { name: 'Calibri', sz: 9, bold: true, color: { rgb: 'FF6B7280' } }, alignment: { horizontal: sumNum(list, c) ? 'right' : 'left' }, border: { bottom: { style: 'thin', color: { rgb: 'FFD1D5DB' } } } }))
                list.forEach(sv => {
                  const r = aoa.length
                  aoa[r] = sc.map(c => { const v = sv[c.cname]; return typeof v === 'number' ? v : summaryCellText(v, c) })
                  styles[r] = sc.map(c => { const v = sv[c.cname]; const col = String(sv.__style?.color || sumColor).replace('#', '').slice(0, 6).toUpperCase()
                    return { font: { name: 'Calibri', sz: 10, bold: !!sv.__style?.bold, color: { rgb: 'FF' + (/^[0-9A-F]{6}$/.test(col) ? col : '8B1A1A') } }, alignment: { horizontal: typeof v === 'number' || c.dataType === 'numeric' ? 'right' : 'left' },
                      ...(typeof v === 'number' ? { numFmt: (() => { const d = Number(c.dataType === 'numeric' ? (c.colDecimal ?? 0) : (c.colDecimal ?? 2)) || 0; return d > 0 ? '#,##0.' + '0'.repeat(d) : '#,##0' })() } : {}) } })
                  sc.forEach((c, i) => { widths[i] = Math.max(widths[i] ?? 8, Math.min(40, Math.max(String(summaryCellText(sv[c.cname], c)).length, String(c.caption || c.cname).length) + 2)) })
                })
                aoa.push([]); styles.push([])
              }
              const widths: number[] = Array(nCols).fill(8)
              pushSum(sumHead)
              const top = aoa.length
              const rows = [...Array.from(table.tHead?.rows ?? []), ...Array.from(table.tBodies[0]?.rows ?? [])]
              const taken = new Set<string>()
              rows.forEach((tr, ri) => {
                const r = top + ri; aoa[r] = aoa[r] ?? Array(nCols).fill(''); styles[r] = styles[r] ?? []
                let c = 0
                const totRow = tr.parentElement?.tagName === 'TBODY' && ((tr.cells[0]?.textContent ?? '').trim() === 'Total' || tr.style.fontWeight === '700')
                Array.from(tr.cells).forEach(cell => {
                  while (taken.has(`${r},${c}`)) c++
                  const isHead = cell.tagName === 'TH'
                  const tc = cell.cloneNode(true) as HTMLElement; tc.querySelectorAll('.pv-tg').forEach(e => e.remove())
                  const txt = (tc.textContent ?? '').replace(/\s+/g, ' ').replace(/\s+:/g, ' :').trim()
                  const st = (cell as HTMLElement).style
                  const numM = !isHead && /^-?[\d,]+(\.\d+)?$/.test(txt) && /\d/.test(txt)
                  const val: any = numM ? Number(txt.replace(/,/g, '')) : txt
                  const dec = numM ? (txt.split('.')[1]?.length ?? 0) : 0
                  const bold = isHead || st.fontWeight === '700' || st.fontWeight === 'bold'
                  const totalCell = !isHead && (totRow || (bold && (st.color || '') !== ''))
                  aoa[r][c] = val
                  styles[r][c] = {
                    font: { name: 'Calibri', sz: isHead ? 11 : 10, bold: bold || totalCell, color: { rgb: isHead ? 'FFFFFFFF' : totalCell ? theme : (typeof val === 'number' && val < 0 ? 'FFCA0C45' : 'FF111827') } },
                    fill: isHead ? { patternType: 'solid', fgColor: { rgb: argb(st.background || '', theme) === theme ? theme : argb(st.background, theme) } }
                                 : totalCell ? { patternType: 'solid', fgColor: { rgb: 'FFEEF2FF' } } : (ri % 2 === 0 ? { patternType: 'none' } : { patternType: 'solid', fgColor: { rgb: 'FFF9FAFB' } }),
                    alignment: { horizontal: (st.textAlign || (numM ? 'right' : 'left')) as any, vertical: 'center', wrapText: false },
                    border: bd(isHead ? 'FFFFFFFF' : 'FFD1D5DB'),
                    ...(numM ? { numFmt: dec ? '#,##0.' + '0'.repeat(dec) : '#,##0' } : {}),
                  }
                  const cs = cell.colSpan || 1, rs = cell.rowSpan || 1
                  if (cs > 1 || rs > 1) merges.push({ s: { r, c }, e: { r: r + rs - 1, c: c + cs - 1 } })
                  for (let y = 0; y < rs; y++) for (let x = 0; x < cs; x++) {
                    taken.add(`${r + y},${c + x}`)
                    if (y || x) { aoa[r + y] = aoa[r + y] ?? Array(nCols).fill(''); styles[r + y] = styles[r + y] ?? []; styles[r + y][c + x] = styles[r][c] }
                  }
                  if (cs === 1) widths[c] = Math.max(widths[c], Math.min(60, txt.length + 2))
                  c += cs
                })
              })
              if (sumFoot.length) { aoa.push([]); styles.push([]); pushSum(sumFoot) }
              const ws = XS.utils.aoa_to_sheet(aoa)
              aoa.forEach((row, r) => (row ?? []).forEach((_v: any, c: number) => {
                const ref = XS.utils.encode_cell({ r, c }); const sty = styles[r]?.[c]
                if (!ws[ref]) ws[ref] = { t: 's', v: '' }
                if (sty) { const { numFmt, ...rest } = sty; ws[ref].s = rest; if (numFmt) ws[ref].z = numFmt }
              }))
              ws['!merges'] = merges
              ws['!cols'] = widths.map(w => ({ wch: w }))
              const xs = Number(table.dataset.rk || 0)
              ws['!freeze'] = { xSplit: xs, ySplit: top + (table.tHead?.rows.length ?? 1) }
              ws['!views'] = [{ state: 'frozen', xSplit: xs, ySplit: top + (table.tHead?.rows.length ?? 1) }]
              return ws
              }
              const wb = XS.utils.book_new()
              const used = new Set<string>()
              tables.forEach((x, i) => {
                let nm = (x.cap || 'Pivot').replace(/[\\/?*\[\]:]/g, ' ').slice(0, 28).trim() || 'Pivot'
                if (used.has(nm)) nm = `${nm.slice(0, 25)} ${i + 1}`
                used.add(nm)
                XS.utils.book_append_sheet(wb, sheetOf(x.t, showAllCfg ? x.cap : ''), nm)
              })
              const out = XS.write(wb, { bookType: 'xlsx', type: 'array' })
              save(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx')
              return
            }
            // body: the pivot table (sticky header made static) or the chart as a picture
            let body = '', widthPx = 0
            for (const sec of secs) {
              let part = ''
              if (pivotTab === 'pivot') {
                const t0 = sec.el.querySelector('table') as HTMLTableElement | null
                if (!t0) continue
                const t = t0.cloneNode(true) as HTMLTableElement
                const th = t.tHead; if (th) { th.style.position = 'static'; th.style.top = '' }
                t.querySelectorAll('.pv-tg').forEach(e => e.remove())   // group band ▾ / ▸ — screen only
                t.style.width = 'auto'; t.style.minWidth = '100%'
                part = t.outerHTML; widthPx = Math.max(widthPx, t0.scrollWidth)
              } else {
                const h2c = (await import('html2canvas')).default
                const target = (showAllCfg ? sec.el.lastElementChild as HTMLElement : sec.el) || sec.el
                const cv = await h2c(target, { backgroundColor: '#ffffff', scale: 2 })
                part = `<img src="${cv.toDataURL('image/png')}" style="width:100%;max-width:${target.clientWidth}px;display:block">`; widthPx = Math.max(widthPx, target.clientWidth)
              }
              body += showAllCfg ? `<div class="sec"><div class="sh">${esc(sec.cap)}</div>${part}</div>` : part
            }
            if (pivotTab === 'pivot') body = sumHtml(sumHead) + body + sumHtml(sumFoot)   // Report Summary (Pivot only, not the Chart): Header above, Footer below
            const landscape = widthPx > 720
            const pageW = landscape ? 1060 : 730                     // printable px on A4 at 8mm margins
            const zoom = fmt !== 'image' && widthPx > pageW ? Math.max(0.35, pageW / widthPx) : 1   // fit wide pivots to the page width
            const rootCs = getComputedStyle(document.documentElement)
            const mono = rootCs.getPropertyValue('--mono').trim() || 'ui-monospace, Consolas, monospace'
            const font = (getComputedStyle(document.body).fontFamily || '').replace(/,?\s*(sans-)?serif\s*$/,'') + (getComputedStyle(document.body).fontFamily ? ', ' : '') + 'Segoe UI, Arial, sans-serif'
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(caption)}</title><style>
@page{size:${landscape ? '297mm 210mm' : '210mm 297mm'};margin:8mm 8mm 8mm 8mm}
:root{--mono:${mono}}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;padding:${fmt === 'print' ? '0' : '12px'};font-family:${font};color:#111827;background:#fff}
.t1{font-size:16px;font-weight:700;color:${themeColor};margin:0 0 3px;text-align:center}
.t2{font-size:12px;color:#4b5563;margin:0 0 2px;text-align:center}
.meta{font-size:10px;color:#6b7280;margin:4px 0 8px;text-align:right}
.sec{margin:0 0 16px}
.sh{font-size:13px;font-weight:700;color:${themeColor};margin:8px 0 4px}
.pv{${zoom < 1 ? `zoom:${zoom.toFixed(3)};` : ''}}
table{border-collapse:collapse}
thead{display:table-header-group}
tbody tr{page-break-inside:avoid;break-inside:avoid}
th,td{border:1px solid #d1d5db}
thead th{border-color:rgba(255,255,255,.4)}
</style></head><body data-fit-width>
<div class="t1">${esc(caption)}</div>${subs.map(t => `<div class="t2">${esc(t)}</div>`).join('')}
<div class="meta">${esc(new Date().toLocaleString('en-GB'))}</div>
<div class="pv">${body}</div></body></html>`
            if (fmt === 'print') { setPrintHtml(html); return }
            if (fmt === 'pdf') { save(await htmlToPdf(html, { filename: base + '.pdf' }), 'pdf'); return }
            // image
            const html2canvas = (await import('html2canvas')).default
            const ifr = document.createElement('iframe')
            Object.assign(ifr.style, { position: 'fixed', left: '-10000px', top: '0', width: Math.max(800, widthPx + 40) + 'px', height: '200px', border: '0' })
            document.body.appendChild(ifr)
            try {
              const d = ifr.contentDocument!; d.open(); d.write(html); d.close()
              await new Promise(r => setTimeout(r, 300))
              const el = d.body
              ifr.style.height = el.scrollHeight + 'px'
              const canvas = await html2canvas(el, { backgroundColor: '#ffffff', scale: 2, windowWidth: el.scrollWidth, windowHeight: el.scrollHeight })
              const blob: Blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('image failed')), 'image/png'))
              save(blob, 'png')
            } finally { ifr.remove() }
          } catch (e: any) {
            toast.error(`Pivot ${fmt} failed: ${e?.message ?? e}`)
          } finally { setPivotBusy('') }
        }
        if (!bodyOnly) pivotExportRef.current = (pivot || showAllCfg) && pivotTab !== 'fields' ? pivotExport : null
        const fmtNum = (n:number) => n.toLocaleString('en-IN', { minimumFractionDigits:2, maximumFractionDigits:2 })
        // one pivot cell: numbers formatted, 'value' cells as the column shows them (date → DD/MM/YYYY …)
        const pvGet = (rk: string, ck: string, m: string) => pivot?.agg.get(`${rk}||${ck}||${m}`)
        const pvNum = (rk: string, ck: string, m: string) => { const v = pvGet(rk, ck, m); return typeof v === 'number' ? v : 0 }
        const pvText = (m: string, v: any) => {
          const a = aggOf(m)
          if (v === null || v === undefined || v === '') return a === 'value' ? '' : fmtNum(0)
          if (a === 'count') return String(v)
          if (a === 'value') { const c = allCols.find(x => x.cname === m); return c ? formatValue(v, c) : String(v) }
          return fmtNum(Number(v) || 0)
        }
        const showTotals = !!pivot && pivot.measKeys.some(addable)
        // dimension values (row / column headers) in the column's format — date DD/MM/YYYY, numbers with decimals
        const pvDim = (k: string, v: any) => { const c = allCols.find(x => x.cname === k); return v === null || v === undefined ? '' : c ? formatValue(v, c) : String(v) }
        // alignment: the column's Alignment, else numbers right / text left
        const pvAlign = (k: string, v?: any): any => { const c = allCols.find(x => x.cname === k); return c?.alignment || (c?.dataType === 'numeric' || typeof v === 'number' ? 'right' : 'left') }

        // ── Report Groups in the pivot: a header band per group value (click ▾ to collapse) and a Sub Total
        //    row (when a measure adds up). Group props: displayCol, showCount, totalIn, footerName, defaultCollapse
        const pvBodyRows = (dataRow: (rc: any, ri: number, spans: Record<string, number>) => JSX.Element): JSX.Element[] => {
          if (!pivot) return []
          const gk = pivot.grpKeys
          const rcs = pivot.rowCombos
          // No Repeat (column property, or the Group's No Repeat): a Row field's same value on consecutive rows is
          // one merged cell. Like a pivot, an inner field never merges across a change of the fields to its left.
          const nrKeys = pivot.rowKeys.filter(k => (report?.column ?? []).find(c => c.cname === k)?.noRepeat || groups.find(g => g.groupName === k)?.noRepeat)
          const spansOf = (list: any[]) => {
            const res = list.map(() => ({} as Record<string, number>))
            nrKeys.forEach(k => {
              const pre = pivot.rowKeys.slice(0, pivot.rowKeys.indexOf(k) + 1)
              const sig = (rc: any) => pre.map(x => String(rc[x] ?? '')).join('\u0001')
              let st = 0
              for (let i = 1; i <= list.length; i++) {
                if (i === list.length || sig(list[i]) !== sig(list[st])) {
                  if (i - st > 1) { res[st][k] = i - st; for (let j = st + 1; j < i; j++) res[j][k] = 0 }
                  st = i
                }
              }
            })
            return res
          }
          if (!gk.length) { const sp = spansOf(rcs); return rcs.map((rc, ri) => dataRow(rc, ri, sp[ri])) }
          const nCols = pivot.rowKeys.length + pivot.colCombos.length * pivot.measKeys.length + (showTotals ? pivot.measKeys.length : 0)
          const rkOf = (rc: any) => pivot.rkKeys.map(k => String(rc[k] ?? '')).join('|')
          const ckOf = (cc: any) => pivot.colKeys.map(k => String(cc[k] ?? '')).join('|')
          const pathOf = (o: any, L: number) => gk.slice(0, L + 1).map(k => String(o[k] ?? '')).join('|')
          const recCount = new Map<string, number>()      // data rows per group path (the group's record count)
          sortedData.forEach(r => gk.forEach((_k, L) => { const p = L + ':' + pathOf(r, L); recCount.set(p, (recCount.get(p) ?? 0) + 1) }))
          const totSt: React.CSSProperties = { padding:'6px 12px', textAlign:'right', fontFamily:'var(--mono)', fontWeight:700, color:themeColor, whiteSpace:'nowrap', borderRight:'1px solid #e5e7eb', borderBottom:'1px solid #e5e7eb' }
          const totCells = (list: any[], kp: string) => [
            ...pivot.colCombos.flatMap((cc, ci) => pivot.measKeys.map(m => {
              const t = list.reduce((sum: number, rc: any) => sum + pvNum(rkOf(rc), ckOf(cc), m), 0)
              return <td key={`${kp}-${ci}-${m}`} style={totSt}>{addable(m) ? (aggOf(m) === 'count' ? String(t) : fmtNum(t)) : ''}</td>
            })),
            ...(showTotals ? pivot.measKeys.map(m => {
              const t = list.reduce((sum: number, rc: any) => sum + pivot.colCombos.reduce((s2: number, cc) => s2 + pvNum(rkOf(rc), ckOf(cc), m), 0), 0)
              return <td key={`${kp}-t-${m}`} style={{ ...totSt, borderLeft: m === pivot.measKeys[0] ? '4px solid ' + themeColor : undefined, background: themeColor + '14' }}>{addable(m) ? (aggOf(m) === 'count' ? String(t) : fmtNum(t)) : ''}</td>
            }) : []),
          ]
          const out: JSX.Element[] = []
          let shown = 0
          const walk = (from: number, to: number, L: number, hidden: boolean) => {
            if (L >= gk.length) { if (!hidden) { const sp = spansOf(rcs.slice(from, to)); for (let i = from; i < to; i++) out.push(dataRow(rcs[i], shown++, sp[i - from])) } return }
            let st = from
            while (st < to) {
              const p = pathOf(rcs[st], L); let en = st + 1
              while (en < to && pathOf(rcs[en], L) === p) en++
              const g = groups.find(x => x.groupName === gk[L])
              const key = L + ':' + p
              const collapsed = key in pvColl.key ? pvColl.key[key] : L in pvColl.lv ? pvColl.lv[L] : !!g?.defaultCollapse
              const list = rcs.slice(st, en), first = rcs[st]
              const dc = g?.displayCol && g.displayCol !== gk[L] ? g.displayCol : gk[L]
              const cap = allCols.find(c => c.cname === gk[L])?.caption || (report?.column ?? []).find(c => c.cname === gk[L])?.caption || gk[L]
              const val = dc === gk[L] ? pvDim(gk[L], first[gk[L]]) : pvDim(dc, first.__r?.[dc])
              const cnt = recCount.get(key) ?? 0
              const totHead = showTotals && (g?.totalIn === 'header' || g?.totalIn === 'both')
              const totFoot = showTotals && g?.totalIn !== 'header'
              if (!hidden) {
                const label = (
                  <span style={{ display:'inline-flex', alignItems:'center', gap:6 }}>
                    <span className="pv-tg" style={{ display:'inline-block', width:12, fontSize:10 }}>{collapsed ? '▸' : '▾'}</span>
                    <span style={{ opacity:.75, fontWeight:600 }}>{cap} :</span> {val}
                    {(g?.showCount === 'header' || g?.showCount === 'both') && <span style={{ fontWeight:500, opacity:.7 }}>{' '}({cnt})</span>}
                  </span>)
                const hSt: React.CSSProperties = { padding:'6px 12px', paddingLeft: 12 + L * 18, fontWeight:700, color:themeColor, background: themeColor + (L ? '0d' : '1a'), borderBottom:'1px solid ' + themeColor + '33', cursor:'pointer', whiteSpace:'nowrap', textAlign:'left' }
                const toggle = () => setPvColl(prev => ({ ...prev, key: { ...prev.key, [key]: !collapsed } }))
                out.push(totHead && pivot.rowKeys.length
                  ? <tr key={'gh' + key} onClick={toggle} style={{ background: themeColor + (L ? '0d' : '1a') }}><td colSpan={pivot.rowKeys.length} style={hSt}>{label}</td>{totCells(list, 'gh' + key)}</tr>
                  : <tr key={'gh' + key} onClick={toggle}><td colSpan={nCols} style={hSt}>{label}</td></tr>)
              }
              walk(st, en, L + 1, hidden || collapsed)
              if (!hidden && totFoot && pivot.rowKeys.length) {
                out.push(
                  <tr key={'gf' + key} style={{ background: themeColor + '0a' }}>
                    <td colSpan={pivot.rowKeys.length} style={{ padding:'6px 12px', paddingLeft: 30 + L * 18, fontWeight:700, color:themeColor, borderBottom:'1px solid #e5e7eb', whiteSpace:'nowrap' }}>
                      {g?.footerName ? resolveStr(g.footerName) : 'Sub Total'} : {val}{(g?.showCount === 'footer' || g?.showCount === 'both') ? ` (${cnt})` : ''}
                    </td>
                    {totCells(list, 'gf' + key)}
                  </tr>)
              }
              st = en
            }
          }
          walk(0, rcs.length, 0, false)
          return out
        }

        const Section = ({ title, items, selected, onToggle, rowItems, colItems }: { title:string; items:ColDef[]; selected:string[]; onToggle:(v:string)=>void; rowItems?:string[]; colItems?:string[] }) => (
          <div style={{ marginBottom:16 }}>
            <div style={{ fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:6 }}>{title}</div>
            {items.map(c => {
              const inRows = rowItems?.includes(c.cname)
              const inCols = colItems?.includes(c.cname)
              const isSelected = selected.includes(c.cname)
              return (
              <React.Fragment key={c.cname}>
              <div onClick={() => onToggle(c.cname)}
                style={{ display:'flex', alignItems:'center', gap:8, padding:'5px 8px', borderRadius:5, cursor:'pointer', background: isSelected ? themeColor+'15' : 'transparent', marginBottom:2 }}
                onMouseEnter={e=>(e.currentTarget as HTMLElement).style.background=isSelected?themeColor+'20':'#f3f4f6'}
                onMouseLeave={e=>(e.currentTarget as HTMLElement).style.background=isSelected?themeColor+'15':'transparent'}>
                <div style={{ width:14, height:14, borderRadius:3, border:`2px solid ${isSelected?themeColor:'#d1d5db'}`, background:isSelected?themeColor:'transparent', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                  {isSelected && <span style={{ color:'#fff', fontSize:9, lineHeight:1 }}>✓</span>}
                </div>
                <span style={{ fontSize:13, color:'#374151', flex:1 }}>{c.caption||c.cname}</span>
                <span onClick={e => { e.stopPropagation(); moveKind(c) }} title={title === 'Dimension' ? 'Move to Measure' : 'Move to Dimension'}
                  style={{ fontSize:11, fontWeight:700, color:'#9ca3af', padding:'0 4px', borderRadius:4, border:'1px solid #e5e7eb', background:'#fff', lineHeight:'15px', cursor:'pointer', flexShrink:0 }}
                  onMouseEnter={e => { e.currentTarget.style.color = themeColor; e.currentTarget.style.borderColor = themeColor }}
                  onMouseLeave={e => { e.currentTarget.style.color = '#9ca3af'; e.currentTarget.style.borderColor = '#e5e7eb' }}>⇄</span>
                {inRows && <span style={{ fontSize:9, fontWeight:700, padding:'1px 5px', borderRadius:8, background:themeColor+'22', color:themeColor }}>ROW</span>}
                {inCols && <span style={{ fontSize:9, fontWeight:700, padding:'1px 5px', borderRadius:8, background:'#f59e0b22', color:'#d97706' }}>COL</span>}
              </div>
              {(inRows || inCols) && (() => {
                // position (▲ ▼ inside ROWS / COLUMNS) + Order By + Asc / Desc of a Row / Column field
                const list = inRows ? pivotRows : pivotCols, i = list.indexOf(c.cname), o = pivotOrder[c.cname]
                const mv = inRows ? reorder(setPivotRows) : reorder(setPivotCols)
                const btn: React.CSSProperties = { fontSize:10, lineHeight:'16px', padding:'0 5px', border:'1px solid #e5e7eb', borderRadius:4, background:'#fff', color:'#6b7280', cursor:'pointer', flexShrink:0 }
                return (
                  <div onClick={e => e.stopPropagation()} style={{ display:'flex', alignItems:'center', gap:4, padding:'0 8px 4px 30px', marginTop:-1, marginBottom:3 }}>
                    <span title="Move up (outer)" onClick={() => mv(c.cname, -1)} style={{ ...btn, opacity: i > 0 ? 1 : .35, pointerEvents: i > 0 ? 'auto' : 'none' }}>▲</span>
                    <span title="Move down (inner)" onClick={() => mv(c.cname, 1)} style={{ ...btn, opacity: i < list.length - 1 ? 1 : .35, pointerEvents: i < list.length - 1 ? 'auto' : 'none' }}>▼</span>
                    <select value={o?.by ?? ''} title="Order By" onChange={e => setOrd(c.cname, e.target.value, o?.dir ?? 'asc')}
                      style={{ flex:1, minWidth:0, height:18, fontSize:10, padding:'0 2px', border:'1px solid #e5e7eb', borderRadius:4, background:'#fff', color:'#374151', cursor:'pointer' }}>
                      <option value="">Order: data</option>
                      {(report?.column ?? []).map(x => <option key={x.cname} value={x.cname}>Order: {x.caption || x.cname}{x.cname === c.cname ? ' (self)' : ''}{x.hidden ? ' (hidden)' : ''}</option>)}
                    </select>
                    {o?.by && <span title={o.dir === 'desc' ? 'Descending — click for Ascending' : 'Ascending — click for Descending'}
                      onClick={() => setOrd(c.cname, o.by, o.dir === 'desc' ? 'asc' : 'desc')} style={{ ...btn, color: themeColor, fontWeight:700 }}>{o.dir === 'desc' ? '↓' : '↑'}</span>}
                  </div>
                )
              })()}
              </React.Fragment>
            )})}
            {title === 'Dimension' && <div style={{ fontSize:10, color:'#9ca3af', marginTop:4, padding:'0 4px' }}>Click: add to Row → click again: move to Column → click again: remove</div>}
            {title === 'Measure' && <div style={{ fontSize:10, color:'#9ca3af', marginTop:4, padding:'0 4px' }}>⇄ moves a field between Dimension and Measure</div>}
          </div>
        )

        // ◀ ▶ change a field's position inside its zone (ROWS: outer → inner grouping order)
        const reorder = (set: (f:(p:string[])=>string[])=>void) => (v: string, dir: -1 | 1) => set(p => {
          const i = p.indexOf(v), j = i + dir
          if (i < 0 || j < 0 || j >= p.length) return p
          const n = [...p]; [n[i], n[j]] = [n[j], n[i]]; return n
        })
        const arrowSt: React.CSSProperties = { cursor:'pointer', fontSize:9, lineHeight:1, padding:'1px 2px', borderRadius:3, background:'rgba(255,255,255,.22)' }
        const ordSel: React.CSSProperties = { width:'auto', maxWidth:110, padding:'0 3px', height:18, fontSize:10, borderRadius:8, border:'none', background:'rgba(255,255,255,.25)', color:'#fff', cursor:'pointer' }
        const setOrd = (v: string, by: string, dir: 'asc'|'desc') => setPivotOrder(p => { const n = { ...p }; if (by) n[v] = { by, dir }; else delete n[v]; return n })
        const DropZone = ({ label, items, allCols: ac, onRemove, onMove, withOrder }: { label:string; items:string[]; allCols:ColDef[]; onRemove:(v:string)=>void; onMove?:(v:string, dir:-1|1)=>void; withOrder?: boolean }) => (
          <div style={{ marginBottom:10 }}>
            <div style={{ fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:4 }}>{label}</div>
            <div style={{ minHeight:32, background:'#f3f4f6', borderRadius:6, padding:'4px 8px', display:'flex', flexWrap:'wrap', gap:4 }}>
              {items.length === 0 && <span style={{ fontSize:11, color:'#9ca3af', lineHeight:'24px' }}>drag or select from left</span>}
              {items.map(v => { const col = ac.find(c=>c.cname===v); return (
                <span key={v} style={{ display:'inline-flex', alignItems:'center', gap:4, padding:'2px 8px', background:themeColor, color:'#fff', borderRadius:12, fontSize:11, fontWeight:600 }}>
                  {onMove && items.length > 1 && items.indexOf(v) > 0 && <span title="Move left (before)" onClick={()=>onMove(v,-1)} style={arrowSt}>◀</span>}
                  {col?.caption||v}
                  {onMove && items.length > 1 && items.indexOf(v) < items.length - 1 && <span title="Move right (after)" onClick={()=>onMove(v,1)} style={arrowSt}>▶</span>}
                  {withOrder && (() => { const o = pivotOrder[v]; return (<>
                    <select value={o?.by ?? ''} title="Order By" onChange={e => setOrd(v, e.target.value, o?.dir ?? 'asc')} style={ordSel}>
                      <option value="" style={{ color:'#111' }}>Order: data</option>
                      {(report?.column ?? []).map(c => <option key={c.cname} value={c.cname} style={{ color:'#111' }}>Order: {c.caption || c.cname}{c.cname === v ? ' (self)' : ''}{c.hidden ? ' (hidden)' : ''}</option>)}
                    </select>
                    {o?.by && <span title={o.dir === 'desc' ? 'Descending — click for Ascending' : 'Ascending — click for Descending'} onClick={() => setOrd(v, o.by, o.dir === 'desc' ? 'asc' : 'desc')} style={{ ...arrowSt, fontSize:10 }}>{o.dir === 'desc' ? '↓' : '↑'}</span>}
                  </>) })()}
                  <span onClick={()=>onRemove(v)} style={{ cursor:'pointer', opacity:.7, fontWeight:700 }}>✕</span>
                </span>
              )})}
            </div>
          </div>
        )

        // this config's pivot table / chart
        const pivotTabEl = (
                <div ref={bodyOnly ? undefined : pivotBoxRef} style={bodyOnly ? { overflowX:'auto' } : { flex:1, overflow:'auto', padding:'0 0 16px 0' }}>
                  {!pivot ? (
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', color:'#9ca3af', fontSize:13 }}>
                      Tick a Measure to build the pivot — Rows and Columns are optional.
                    </div>
                  ) : (
                    <table data-rk={pivot.rowKeys.length} style={{ borderCollapse:'collapse', fontSize:12, width:'100%' }}>
                      <thead style={{ position:'sticky', top:0, zIndex:2, background:themeColor }}>
                        {/* Row 1: dimension headers (rowSpan=2 when col dimension exists) + col combo group headers */}
                        <tr>
                          {pivot.rowKeys.map(k => { const c=allCols.find(x=>x.cname===k); return (
                            <th key={k} rowSpan={pivot.colKeys.length > 0 ? 2 : 1} style={{ padding:'7px 12px', color:'#fff', fontWeight:700, textAlign: pvAlign(k), whiteSpace:'nowrap', borderRight:'1px solid rgba(255,255,255,.2)', verticalAlign:'middle' }}>{c?.caption||k}</th>
                          )})}
                          {pivot.colKeys.length > 0 ? (
                            pivot.colCombos.map((cc,ci) => (
                              <th key={ci} colSpan={pivot.measKeys.length} style={{ padding:'7px 12px', color:'#fff', fontWeight:700, textAlign:'center', whiteSpace:'nowrap', borderRight:'1px solid rgba(255,255,255,.2)', borderBottom:'1px solid rgba(255,255,255,.3)' }}>
                                {pivot.colKeys.map((k, ki) => { const lc = pvLinkCol(k); return (
                                  <span key={k}>{ki ? ' / ' : ''}{lc && (cc as any).__r
                                    ? <span onClick={() => pvCellClick(lc, (cc as any).__r)} style={{ cursor:'pointer', textDecoration:'underline' }}>{pvDim(k, (cc as any)[k])}</span>
                                    : pvDim(k, (cc as any)[k])}</span>) })}
                              </th>
                            ))
                          ) : (
                            pivot.measKeys.map(m => { const c=allCols.find(x=>x.cname===m); return (
                              <th key={m} style={{ padding:'7px 12px', color:'#fff', fontWeight:700, textAlign: aggOf(m) === 'value' ? pvAlign(m) : 'right', whiteSpace:'nowrap', borderRight:'1px solid rgba(255,255,255,.2)' }}>{c?.caption||m}</th>
                            )})
                          )}
                          {/* Total column header */}
                          {showTotals && <th colSpan={pivot.measKeys.length} rowSpan={pivot.colKeys.length > 0 ? 1 : 1} style={{ padding:'7px 12px', color:'#fff', fontWeight:700, textAlign:'center', whiteSpace:'nowrap', background:'rgba(0,0,0,.25)', boxShadow:'-4px 0 0 0 rgba(255,255,255,0.8)', borderBottom:'1px solid rgba(255,255,255,.3)' }}>
                            Total
                          </th>}
                        </tr>
                        {pivot.colKeys.length > 0 && (
                          <tr>
                            {pivot.colCombos.map((_cc,ci) =>
                              pivot.measKeys.map(m => { const c=allCols.find(x=>x.cname===m); return (
                                <th key={`${ci}-${m}`} style={{ padding:'5px 12px', color:'rgba(255,255,255,.9)', fontWeight:600, textAlign: aggOf(m) === 'value' ? pvAlign(m) : 'right', whiteSpace:'nowrap', fontSize:11, borderRight:'1px solid rgba(255,255,255,.2)' }}>
                                  {c?.caption||m}
                                </th>
                              )})
                            )}
                            {/* Total sub-header for each measure */}
                            {showTotals && pivot.measKeys.map(m => { const c=allCols.find(x=>x.cname===m); return (
                              <th key={`total-${m}`} style={{ padding:'5px 12px', color:'rgba(255,255,255,.9)', fontWeight:600, textAlign:'right', whiteSpace:'nowrap', fontSize:11, boxShadow: m===pivot.measKeys[0]?'-4px 0 0 0 rgba(255,255,255,0.8)':'none', background:'rgba(0,0,0,.2)' }}>
                                {c?.caption||m}
                              </th>
                            )})}
                          </tr>
                        )}
                        {/* Total header — row 1 (when col dimension exists: rowSpan=2, else single) */}
                      </thead>
                      <tbody>
                        {pvBodyRows((rc,ri,spans) => (
                          <tr key={'r' + pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')} style={{ background: ri%2===0?'#fff':'#f9fafb' }}>
                            {pivot.rowKeys.map(k => spans[k] === 0 ? null : (
                              <td key={k} rowSpan={spans[k] > 1 ? spans[k] : undefined} style={{ padding:'6px 12px', borderRight:'1px solid #e5e7eb', borderBottom: spans[k] > 1 ? '1px solid #e5e7eb' : '1px solid #f0f0f0', fontWeight:500, whiteSpace:'nowrap', textAlign: pvAlign(k, (rc as any)[k]), fontVariantNumeric:'tabular-nums', verticalAlign:'middle', ...(spans[k] > 1 ? { background:'#fff' } : {}), ...pvLinkSt(pvLinkCol(k)) }}
                                onClick={pvLinkCol(k) ? () => pvCellClick(pvLinkCol(k)!, (rc as any).__r) : undefined}>{pvDim(k, (rc as any)[k])}</td>
                            ))}
                            {pivot.colCombos.map((cc,ci) =>
                              pivot.measKeys.map(m => {
                                const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                                const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                                const val = pvGet(rk, ck, m)
                                const isVal = aggOf(m) === 'value'
                                const lc = pvLinkCol(m), src = lc ? pivot.firstRow.get(`${rk}||${ck}`) : null
                                return (
                                  <td key={`${ci}-${m}`} onClick={lc && src ? () => pvCellClick(lc, { ...src, [m]: val }) : undefined}
                                    style={{ padding:'6px 12px', textAlign: isVal ? pvAlign(m, val) : 'right', whiteSpace:'nowrap', borderRight:'1px solid #e5e7eb', borderBottom:'1px solid #f0f0f0', fontFamily:'var(--mono)', ...(lc && src ? pvLinkSt(lc) : {}), color: typeof val === 'number' && val<0 ? '#ca0c45' : (lc && src ? themeColor : 'inherit') }}>
                                    {pvText(m, val)}
                                  </td>
                                )
                              })
                            )}
                            {/* Row total — per measure, sum across all col combos */}
                            {showTotals && pivot.measKeys.map(m => {
                              const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                              const rowMeasTotal = pivot.colCombos.reduce((s2: number,cc) => {
                                const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                                return s2 + pvNum(rk, ck, m)
                              }, 0)
                              return (
                                <td key={`rowtot-${m}`} style={{ padding:'6px 12px', textAlign:'right', borderLeft: m===pivot.measKeys[0]?'4px solid '+themeColor:'1px solid #e5e7eb', borderBottom:'1px solid #f0f0f0', fontFamily:'var(--mono)', fontWeight:700, color:themeColor, background:themeColor+'0d' }}>
                                  {addable(m) ? (aggOf(m) === 'count' ? String(rowMeasTotal) : fmtNum(rowMeasTotal)) : ''}
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                        {/* Grand total row */}
                        {showTotals && <tr style={{ background: themeColor+'15', fontWeight:700 }}>
                          <td colSpan={pivot.rowKeys.length} style={{ padding:'6px 12px', borderTop:'2px solid '+themeColor+'44', color:themeColor }}>Total</td>
                          {pivot.colCombos.map((cc,ci) =>
                            pivot.measKeys.map(m => {
                              const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                              const total = pivot.rowCombos.reduce((s: number, rc) => {
                                const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                                return s + pvNum(rk, ck, m)
                              }, 0)
                              return (
                                <td key={`${ci}-${m}`} style={{ padding:'6px 12px', textAlign:'right', borderTop:'2px solid '+themeColor+'44', color:themeColor, fontFamily:'var(--mono)' }}>
                                  {addable(m) ? (aggOf(m) === 'count' ? String(total) : fmtNum(total)) : ''}
                                </td>
                              )
                            })
                          )}
                          {/* Grand total corner — per measure */}
                          {pivot.measKeys.map(m => {
                            const grandTotal = pivot.rowCombos.reduce((s: number, rc) =>
                              s + pivot.colCombos.reduce((s2: number,cc) => {
                                const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                                const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                                return s2 + pvNum(rk, ck, m)
                              }, 0), 0)
                            return (
                              <td key={`gc-${m}`} style={{ padding:'6px 12px', textAlign:'right', borderTop:'2px solid '+themeColor+'44', borderLeft: m===pivot.measKeys[0]?'4px solid '+themeColor:'1px solid '+themeColor+'66', color:themeColor, fontFamily:'var(--mono)', background:themeColor+'20', fontWeight:700 }}>
                                {addable(m) ? (aggOf(m) === 'count' ? String(grandTotal) : fmtNum(grandTotal)) : ''}
                              </td>
                            )
                          })}
                        </tr>}
                      </tbody>
                    </table>
                  )}
                </div>
        )
        const chartTabEl = (
                <div ref={bodyOnly ? undefined : pivotBoxRef} style={bodyOnly ? { height:400, display:'flex', flexDirection:'column', padding:'8px 16px', background:'#fff' } : { flex:1, display:'flex', flexDirection:'column', overflow:'hidden', padding:'12px 16px', background:'#fff' }}>
                  {!pivot || !pivotMeasures.length ? (
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', color:'#9ca3af', fontSize:13 }}>
                      Select at least one Measure to build a chart.
                    </div>
                  ) : (() => {
                    // Build flat chart data — use yAxis config or all measures
                    const configYAxis = (report as any)?.chartConfig?.yAxis as string[] | undefined
                    const configXAxis = (report as any)?.chartConfig?.xAxis as string | undefined
                    const configTitle = ((bodyOnly ? vDef?.title : activeChartView?.title) || (bodyOnly ? '' : (report as any)?.chartConfig?.title)) as string | undefined
                    // the Chart's own fields (⚙ Fields on the Chart) decide the series — the Chart config only seeds them
                    void configYAxis
                    const activeMeasKeys = pivot.measKeys
                    const COLORS = [themeColor,'#f59e0b','#10b981','#8b5cf6','#ef4444','#06b6d4','#ec4899','#84cc16']
                    // X-axis: use configXAxis col if it's in rowKeys, else use raw data
                    const xAxisKey = (configXAxis && pivot.rowKeys.includes(configXAxis))
                      ? configXAxis : pivot.rowKeys[0]
                    // If configXAxis is set but not in pivot rows → build chart from raw data
                    const useRawData = false
                    const chartData = useRawData
                      ? sortedData.map(row => {
                          const point: Record<string,any> = { name: String(row[configXAxis!] ?? '') }
                          activeMeasKeys.forEach(m => {
                            const key = allCols.find(c=>c.cname===m)?.caption||m
                            point[key] = Number(row[m]) || 0
                          })
                          return point
                        })
                      : pivot.rowCombos.map(rc => {
                          // X label: every Row field of the Chart (formatted) joined — the Chart config's X axis only seeds the Rows
                          void xAxisKey
                          const label = pivot.rowKeys.map(k => pvDim(k, (rc as any)[k])).filter(Boolean).join(' / ') || 'Total'
                          const point: Record<string,any> = { name: label }
                          pivot.colCombos.forEach(cc => {
                            const colLabel = pivot.colKeys.length ? pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('/') : ''
                            activeMeasKeys.forEach(m => {
                              const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                              const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                              const key = colLabel ? `${colLabel} · ${allCols.find(c=>c.cname===m)?.caption||m}` : (allCols.find(c=>c.cname===m)?.caption||m)
                              { const v = pivot.agg.get(`${rk}||${ck}||${m}`); point[key] = typeof v === 'number' ? v : (parseNum(v) || 0) }
                            })
                          })
                          return point
                        })
                    const dataKeys = Object.keys(chartData[0] ?? {}).filter(k=>k!=='name')
                    const chartTypes: { key: 'bar'|'line'|'area'|'pie'|'stacked'; label: string }[] = [
                      { key:'bar',     label:'Bar'     },
                      { key:'stacked', label:'Stacked' },
                      { key:'line',    label:'Line'    },
                      { key:'area',    label:'Area'    },
                      { key:'pie',     label:'Pie'     },
                    ]
                    return (
                      <>
                        {/* Chart type selector */}
                        <div style={{ display:'flex', gap:6, marginBottom:12, flexShrink:0, alignItems:'center' }}>
                          {configTitle && <span style={{ fontSize:14, fontWeight:700, color:'#374151', marginRight:8 }}>{configTitle}</span>}
                          {!bodyOnly && chartTypes.map(ct => (
                            <button key={ct.key} onClick={()=>setChartType(ct.key)}
                              style={{ padding:'4px 14px', borderRadius:5, border:`1px solid ${chartType===ct.key?themeColor:'#d1d5db'}`, background:chartType===ct.key?themeColor:'#fff', color:chartType===ct.key?'#fff':'#374151', fontSize:12, fontWeight:600, cursor:'pointer' }}>
                              {ct.label}
                            </button>
                          ))}
                        </div>
                        {/* Chart */}
                        <div style={{ flex:1, minHeight:0 }}>
                          <ResponsiveContainer width="100%" height="100%">
                            {chartType === 'pie' ? (
                              <PieChart>
                                <Pie data={chartData} dataKey={dataKeys[0]} nameKey="name" cx="50%" cy="50%" outerRadius="70%" label={({name,percent})=> narrow ? `${(percent*100).toFixed(0)}%` : `${name} ${(percent*100).toFixed(0)}%`}>
                                  {chartData.map((_,i) => <Cell key={i} fill={COLORS[i%COLORS.length]} />)}
                                </Pie>
                                <Tooltip formatter={(v:any)=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:2})} />
                                <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12 }} />
                              </PieChart>
                            ) : chartType === 'line' ? (
                              <LineChart data={chartData} margin={{ top:5, right:20, left:10, bottom:60 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                                <XAxis dataKey="name" angle={-30} textAnchor="end" tick={{ fontSize:11 }} height={narrow ? 74 : 64} interval={0} tickFormatter={(v: any) => { const t = String(v ?? ''); return narrow && t.length > 12 ? t.slice(0, 11) + '…' : t }} />
                                <YAxis tick={{ fontSize:11 }} tickFormatter={v=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:0})} />
                                <Tooltip formatter={(v:any)=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:2})} />
                                <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12 }} />
                                {dataKeys.map((k,i) => <Line key={k} type="monotone" dataKey={k} stroke={COLORS[i%COLORS.length]} strokeWidth={2} dot={{ r:4 }} />)}
                              </LineChart>
                            ) : chartType === 'area' ? (
                              <AreaChart data={chartData} margin={{ top:5, right:20, left:10, bottom:60 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                                <XAxis dataKey="name" angle={-30} textAnchor="end" tick={{ fontSize:11 }} height={narrow ? 74 : 64} interval={0} tickFormatter={(v: any) => { const t = String(v ?? ''); return narrow && t.length > 12 ? t.slice(0, 11) + '…' : t }} />
                                <YAxis tick={{ fontSize:11 }} tickFormatter={v=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:0})} />
                                <Tooltip formatter={(v:any)=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:2})} />
                                <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12 }} />
                                {dataKeys.map((k,i) => <Area key={k} type="monotone" dataKey={k} stroke={COLORS[i%COLORS.length]} fill={COLORS[i%COLORS.length]+'33'} strokeWidth={2} />)}
                              </AreaChart>
                            ) : chartType === 'stacked' ? (
                              <BarChart data={chartData} margin={{ top:5, right:20, left:10, bottom:60 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                                <XAxis dataKey="name" angle={-30} textAnchor="end" tick={{ fontSize:11 }} height={narrow ? 74 : 64} interval={0} tickFormatter={(v: any) => { const t = String(v ?? ''); return narrow && t.length > 12 ? t.slice(0, 11) + '…' : t }} />
                                <YAxis tick={{ fontSize:11 }} tickFormatter={v=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:0})} />
                                <Tooltip formatter={(v:any)=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:2})} />
                                <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12 }} />
                                {dataKeys.map((k,i) => <Bar key={k} dataKey={k} fill={COLORS[i%COLORS.length]} stackId="a" radius={i===dataKeys.length-1?[3,3,0,0]:[0,0,0,0]} />)}
                              </BarChart>
                            ) : (
                              <BarChart data={chartData} margin={{ top:5, right:20, left:10, bottom:60 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                                <XAxis dataKey="name" angle={-30} textAnchor="end" tick={{ fontSize:11 }} height={narrow ? 74 : 64} interval={0} tickFormatter={(v: any) => { const t = String(v ?? ''); return narrow && t.length > 12 ? t.slice(0, 11) + '…' : t }} />
                                <YAxis tick={{ fontSize:11 }} tickFormatter={v=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:0})} />
                                <Tooltip formatter={(v:any)=>Number(v).toLocaleString('en-IN',{maximumFractionDigits:2})} />
                                <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12 }} />
                                {dataKeys.map((k,i) => <Bar key={k} dataKey={k} fill={COLORS[i%COLORS.length]} radius={[3,3,0,0]} />)}
                              </BarChart>
                            )}
                          </ResponsiveContainer>
                        </div>
                      </>
                    )
                  })()}
                </div>
        )
        if (bodyOnly) return kindV === 'chart' ? chartTabEl : pivotTabEl
        // All: every config of the open view — caption heading + its table / chart (export reads the .pv-sec sections)
        const allEl = showAllCfg ? (
          <div ref={pivotBoxRef} data-pv-all="1" style={{ flex:1, overflow:'auto', padding:'8px 0 24px', background:'#fff' }}>
            {viewListOf(pvView).map(v => (
              <div key={v.id} className="pv-sec" data-caption={v.caption || v.name || v.id} style={{ marginBottom:22 }}>
                <div style={{ padding:'6px 12px', fontSize:14, fontWeight:700, color:themeColor, borderBottom:'2px solid '+themeColor+'33', marginBottom:6 }}>{v.caption || v.name || v.id}</div>
                {pvPanel(pvCfg[`${pvView}:${v.id}`] ?? EMPTY_CFG, true, v)}
              </div>
            ))}
          </div>
        ) : null

        return (
          <div style={{ display:'flex', flexDirection:'column', background:'#fff', flex:1, overflow:'hidden' }}>
            {/* Pivot toolbar — only when the user may change the fields (Show Fields / ⚙ Fields / Clear all) */}
            {(userCfg || viewListOf(pvView).length > 1) && <div style={{ display:'flex', alignItems:'center', gap:6, padding: narrow ? '6px 8px' : '6px 12px', background:'#f8fafc', borderBottom:'1px solid #e5e7eb', flexShrink:0, whiteSpace:'nowrap', overflowX: narrow ? 'auto' : undefined }}>
              {!narrow && userCfg && <button onClick={()=>setPivotSidebarOpen(v=>!v)}
                style={{ padding:'5px 12px', border:'1px solid #d1d5db', borderRadius:5, background: pivotSidebarOpen?themeColor+'15':'#fff', cursor:'pointer', fontSize:12, color: pivotSidebarOpen?themeColor:'#374151', fontWeight:600 }}>
                {pivotSidebarOpen ? '◀ Hide Fields' : '▶ Show Fields'}
              </button>}
              {/* several Pivot / Chart configs (css-dev) → pick one by caption */}
              {viewListOf(pvView).length > 1 && (report as any)?.[pvView === 'chart' ? 'chartViewsMode' : 'pivotViewsMode'] === 'tabs' && (
                <div style={{ display:'flex', gap:4, flexWrap: narrow ? 'nowrap' : 'wrap', overflowX: narrow ? 'auto' : undefined }}>
                  {[{ id: PV_ALL, caption: 'All' } as PvViewDef, ...viewListOf(pvView)].map(v => {
                    const on = pvActive[pvView] === v.id
                    return (
                      <button key={v.id} onClick={() => selectPvConfig(v.id)}
                        style={{ padding:'5px 14px', borderRadius:5, border:`1px solid ${on ? themeColor : '#d1d5db'}`, background: on ? themeColor : '#fff', color: on ? '#fff' : '#374151', fontSize:12, fontWeight:600, cursor:'pointer', whiteSpace:'nowrap', flexShrink:0 }}>
                        {v.caption || v.name || v.id}
                      </button>)
                  })}
                </div>
              )}
              {viewListOf(pvView).length > 1 && (report as any)?.[pvView === 'chart' ? 'chartViewsMode' : 'pivotViewsMode'] !== 'tabs' && (
                <select value={pvActive[pvView]} onChange={e => selectPvConfig(e.target.value)} title={pvView === 'chart' ? 'Chart' : 'Pivot'}
                  style={{ padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, fontWeight:600, color:themeColor, background:'#fff', cursor:'pointer', maxWidth: narrow ? 150 : 260 }}>
                  <option value={PV_ALL}>All</option>
                  {viewListOf(pvView).map(v => <option key={v.id} value={v.id}>{v.caption || v.name || v.id}</option>)}
                </select>
              )}
              <div style={{ flex:1, minWidth: narrow ? 4 : undefined }}/>
              {/* Print / PDF / Image / Excel of the pivot / chart: the main toolbar's Print and Export ▾ */}
              {/* Fields ⇄ the Pivot / Chart (the toolbar's Pivot / Chart / Report buttons switch the view) */}
              {userCfg && <button onClick={() => setPivotTab(t => t === 'fields' ? pvView : 'fields')} title={pivotTab === 'fields' ? `Show the ${pvView === 'chart' ? 'chart' : 'pivot'}` : 'Rows / Columns / Measure'}
                style={{ padding: narrow ? '5px 10px' : '5px 16px', borderRadius:5, border:'none', cursor:'pointer', fontSize:12, fontWeight:600, flexShrink:0, whiteSpace:'nowrap',
                  background: pivotTab === 'fields' ? themeColor : '#f3f4f6', color: pivotTab === 'fields' ? '#fff' : '#374151' }}>
                {pivotTab === 'fields' ? (pvView === 'chart' ? '✓ Show Chart' : '✓ Show Pivot') : '⚙ Fields'}
              </button>}
              {userCfg && <button onClick={()=>{ setPivotRows([]); setPivotCols([]); setPivotMeasures([]) }}
                style={{ fontSize:11, color:'#9ca3af', background:'none', border:'none', cursor:'pointer', flexShrink:0, whiteSpace:'nowrap' }}>{narrow ? 'Clear' : 'Clear all'}</button>}
            </div>}
            {/* phones: the fields list only on the Fields tab (stacked above Rows / Columns / Measure),
                so Pivot table and Chart get the full width */}
            <div style={ narrow && pivotTab === 'fields' ? { display:'flex', flexDirection:'column', flex:1, overflowY:'auto' } : { display:'flex', flex:1, overflow:'hidden' }}>
              {/* Left: Field selector — toggleable */}
              {userCfg && (narrow ? pivotTab === 'fields' : pivotSidebarOpen) && (
              <div style={ narrow
                ? { padding:'12px 12px 4px', borderBottom:'1px solid #e5e7eb', flexShrink:0 }
                : { width:220, borderRight:'1px solid #e5e7eb', overflowY:'auto', padding:'14px 12px', flexShrink:0 }}>
              <Section title="Dimension" items={dimCols}  selected={[...pivotRows,...pivotCols]} rowItems={pivotRows} colItems={pivotCols} onToggle={v => {
                if (pivotRows.includes(v)) {
                  // Move from ROWS → COLUMNS
                  setPivotRows(p=>p.filter(x=>x!==v))
                  setPivotCols(p=>[...p,v])
                } else if (pivotCols.includes(v)) {
                  // Remove from COLUMNS
                  setPivotCols(p=>p.filter(x=>x!==v))
                } else {
                  // Add to ROWS
                  setPivotRows(p=>[...p,v])
                }
              }} />
              <Section title="Measure"   items={measCols} selected={pivotMeasures} onToggle={v=>toggleArr(pivotMeasures,setPivotMeasures,v)} />
            </div>
              )}

            {/* Right: content */}
            <div style={ narrow && pivotTab === 'fields' ? { display:'flex', flexDirection:'column', flexShrink:0 } : { flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>

              {/* Fields tab */}
              {pivotTab === 'fields' && (
                <div style={ narrow ? { padding:'12px 12px 16px' } : { flex:1, overflowY:'auto', padding:'14px 16px' }}>
                  <DropZone label="ROWS"    items={pivotRows}     allCols={allCols} onRemove={v=>setPivotRows(p=>p.filter(x=>x!==v))} onMove={reorder(setPivotRows)} withOrder />
                  <DropZone label="COLUMNS" items={pivotCols}     allCols={allCols} onRemove={v=>setPivotCols(p=>p.filter(x=>x!==v))} onMove={reorder(setPivotCols)} withOrder />
                  <DropZone label="MEASURE" items={pivotMeasures} allCols={allCols} onRemove={v=>setPivotMeasures(p=>p.filter(x=>x!==v))} onMove={reorder(setPivotMeasures)} />
                  {pivotMeasures.length > 0 && (
                    <div style={{ display:'flex', flexWrap:'wrap', gap:8, margin:'-2px 0 10px' }}>
                      {pivotMeasures.map(m => { const c = allCols.find(x => x.cname === m); return (
                        <label key={m} style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:11, color:'#6b7280' }}>
                          {c?.caption || m}
                          <select value={aggOf(m)} onChange={e => setPivotAgg(a => ({ ...a, [m]: e.target.value }))}
                            style={{ fontSize:11, padding:'2px 4px', border:'1px solid #d1d5db', borderRadius:4, background:'#fff', color:'#374151' }}>
                            <option value="sum">Sum</option><option value="count">Count</option><option value="avg">Average</option>
                            <option value="min">Min</option><option value="max">Max</option><option value="value">Value (as is)</option>
                          </select>
                        </label>
                      )})}
                    </div>
                  )}
                  {pivotMeasures.length > 0 && (
                    <div style={{ display:'flex', gap:8, marginTop:12, flexWrap:'wrap' }}>
                      {/* only the open view's button — Pivot fields → Build Pivot, Chart fields → Build Chart */}
                      {pvView === 'pivot' ? (
                      <button onClick={()=>setPivotTab('pivot')}
                        style={{ whiteSpace:'nowrap', padding:'7px 20px', background:themeColor, color:'#fff', border:'none', borderRadius:5, fontSize:12, fontWeight:700, cursor:'pointer' }}>
                        Build Pivot →
                      </button>
                      ) : (
                      <button onClick={()=>setPivotTab('chart')}
                        style={{ whiteSpace:'nowrap', padding:'7px 20px', background:themeColor, color:'#fff', border:'none', borderRadius:5, fontSize:12, fontWeight:700, cursor:'pointer' }}>
                        📊 Build Chart →
                      </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Pivot table tab / Chart tab — one config, or every config (All) one below the other */}
              {/* Report Summary (css-dev Summary tab): Header rows above, Footer rows below the pivot / chart */}
              {pivotTab === 'pivot' && sumBar(sumHead, 'head')}
              {pivotTab === 'pivot' && (showAllCfg ? allEl : pivotTabEl)}
              {pivotTab === 'chart' && (showAllCfg ? allEl : chartTabEl)}
              {pivotTab === 'pivot' && sumBar(sumFoot, 'foot')}
            </div>
            </div>
          </div>
        )
  }

  return (
    <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', background:'#fff', fontFamily: rptFont || "'Outfit',sans-serif", fontSize: rptFontSize || undefined, position:'relative' }}>

      {/* ── DrillDown full overlay — covers entire report area ─────────────── */}
      {drillDownFull && (
        <div style={{ position:'absolute', inset:0, zIndex:200, display:'flex', flexDirection:'column', background:'#fff' }}>
          {/* Full ReportViewer — ← in its own header acts as Back, autoRun skips param modal */}
          <ReportViewer
            autoRun
            onBack={() => setDrillDownFull(null)}
            report={{
              ...drillDownFull.page,
              paramData: (drillDownFull.page.paramData ?? []).map((p: any) => ({
                ...p,
                paramDefaultValue: drillDownFull.info.params[p.paramName] ?? p.paramDefaultValue,
              })),
            }}
            onLinkClick={onLinkClick}
            onCaptionChange={onCaptionChange
              ? (childCaption) => onCaptionChange(`${originalCaption} › ${childCaption}`)
              : undefined
            }
          />
        </div>
      )}

      {/* ── Blue Header ─────────────────────────────────────────────────────── */}
      <div className="css-report-no-print" style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'3px 8px', background:headerBg, borderBottom:`1px solid ${getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim() || '#0d5eaa'}`, color:'white', flexWrap:'wrap', gap:4, flexShrink:0 }}>
        <div style={{ fontSize:14, fontWeight:600, display:'flex', alignItems:'center', gap:8 }}>
          {onBack && (
            <button onClick={onBack} style={{ ...btnS, padding:'4px 8px', background:'transparent', border:'none' }}>←</button>
          )}
          {report?.rcaption || report?.rname}
          {executed && <span style={{ fontSize:12, opacity:.8 }}>— {filteredData.length} rows{hasFilters?` of ${rows.length}`:''} | {visCols.length} cols</span>}
          {showCheckbox && selectedRows.size>0 && <span style={{ fontSize:12, background:'rgba(255,255,255,.25)', borderRadius:10, padding:'2px 8px' }}>✓ {selectedRows.size} selected</span>}
        </div>
        <div ref={moreRef} style={narrow ? { display:'flex', gap:6, alignItems:'center', position:'relative', marginLeft:'auto' } : { display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
          {narrow && <>
            {visibleParams.length>0 && !report?.paraminheader && <button style={btnS} title="Filters" onClick={() => { safeSetParamValues({...appliedParams}); setParamModalOpen(true) }}>🔍</button>}
            <button style={btnS} title="Refresh" onClick={() => { setCurrentPage(1); runReport(appliedParams, 1) }}>↺</button>
            <button style={{ ...btnS, padding:'4px 10px', fontSize:16, lineHeight:1, background: moreOpen ? 'rgba(255,255,255,.35)' : btnS.background }} title="More" aria-label="More" aria-expanded={moreOpen}
              onClick={() => setMoreOpen(o => !o)}>⋮</button>
          </>}
          <style>{`
            .rv-more-menu { position:absolute; top:calc(100% + 6px); right:0; z-index:60; min-width:210px; background:#fff; border:1px solid #e5e7eb;
              border-radius:8px; box-shadow:0 10px 28px rgba(0,0,0,.18); padding:6px; display:flex; flex-direction:column; gap:2px }
            .rv-more-menu button { background:#fff !important; color:#374151 !important; border:none !important; box-shadow:none !important;
              width:100%; display:flex !important; align-items:center; gap:6px; justify-content:flex-start !important; text-align:left;
              padding:8px 10px !important; border-radius:6px !important; font-size:13px !important; font-weight:500 !important }
            .rv-more-menu button:hover { background:#f3f4f6 !important }
            .rv-more-menu > div { width:100% }
            .rv-more-menu [data-compact-hide] { display:none !important }
          `}</style>
          <div className={narrow ? 'rv-more-menu' : undefined} role={narrow ? 'menu' : undefined}
            style={narrow ? (moreOpen ? undefined : { display:'none' }) : { display:'contents' }}
            onClick={() => { if (narrow) setTimeout(() => setMoreOpen(false), 0) }}>
          {/* Toolbar order: Auto-fit · Refresh (Filters) · Columns · Collapse · Group · Cards · Pivot · Chart · Export · Excel · Print */}
          {report?.autoFitColumn !== false && <button style={btnS} onClick={autoFitAll} title="Auto-fit all columns">📏{narrow ? ' Auto-fit columns' : ''}</button>}
          <button data-compact-hide style={btnS} onClick={() => { setCurrentPage(1); runReport(appliedParams, 1) }}>↺ Refresh</button>
          {visibleParams.length>0 && !report?.paraminheader && <button data-compact-hide style={btnS} onClick={() => { safeSetParamValues({...appliedParams}); setParamModalOpen(true) }}>🔍 Filters</button>}
          {hasFilters && <button style={btnS} onClick={clearAllFilters}>🔄 Clear Filters</button>}
          {/* Show Column — toggle column visibility panel */}
          {report?.showColumn && (
            <button style={{ ...btnS, background: colVisOpen ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.2)' }}
              onClick={() => setColVisOpen(v=>!v)} title="Show/Hide Columns">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              Columns
            </button>
          )}
          {hasGroups ? (() => {
            const maxLevel = groups.length
            // Compute ALL possible group keys from sortedData (independent of collapse state)
            const allKeysByLevel: Record<number, string[]> = {}
            const computeKeys = (rows: any[], level: number, parentKey: string) => {
              if (level >= maxLevel) return
              const gcol = groups[level].groupName
              const seen = new Map<string, any[]>()
              rows.forEach(r => { const v = r[gcol] ?? 'EMPTY'; if (!seen.has(v)) seen.set(v, []); seen.get(v)!.push(r) })
              seen.forEach((childRows, gvalue) => {
                const gKey = `${parentKey}|${gcol}:${gvalue}`
                if (!allKeysByLevel[level]) allKeysByLevel[level] = []
                allKeysByLevel[level].push(gKey)
                computeKeys(childRows, level + 1, gKey)
              })
            }
            computeKeys(sortedData, 0, '')
            const collapseLevel = (level: number) => {
              const keys = new Set<string>()
              for (let l = level; l < maxLevel; l++) {
                ;(allKeysByLevel[l] ?? []).forEach(k => keys.add(k))
              }
              setCollapsedGroups(keys)
            }
            const expandLevel = (level: number) => {
              if (level === 0) { setCollapsedGroups(new Set()); return }
              // Keep only keys at levels shallower than `level` collapsed
              setCollapsedGroups(prev => {
                const next = new Set<string>()
                for (let l = 0; l < level; l++) {
                  ;(allKeysByLevel[l] ?? []).forEach(k => { if (prev.has(k)) next.add(k) })
                }
                return next
              })
            }
            const isAllCollapsed = (allKeysByLevel[0]?.length ?? 0) > 0 &&
              (allKeysByLevel[0] ?? []).every(k => collapsedGroups.has(k))
            return (
              <CollapseBtn
                // Pivot / Chart open → collapse / expand the pivot's group bands
                isAllCollapsed={pivotActive ? pvColl.lv[0] === true && !Object.entries(pvColl.key).some(([k, v]) => k.startsWith('0:') && !v) : isAllCollapsed}
                maxLevel={maxLevel}
                onCollapse={pivotActive ? (l: number) => pvSetLevels(l, true) : collapseLevel}
                onExpand={pivotActive ? (l: number) => pvSetLevels(l, false) : expandLevel}
                btnS={btnS}
              />
            )
          })() : null}
          {report?.grouping && (
          <button style={{ ...btnS, background: groupPanelOpen ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.2)' }}
            onClick={() => setGroupPanelOpen(v=>!v)} title="Dynamic Grouping">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><line x1="21" y1="10" x2="3" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
            Group{dynGroups && dynGroups.length > 0 ? ` (${dynGroups.length})` : ''}
          </button>
          )}
          {/* Card ⇄ Table — from the Pivot / Chart view too: closes it and shows the rows as the button says */}
          {viewToggle && <button style={btnS} onClick={() => { if (pivotPanelOpen) setPivotPanelOpen(false); setCardView(v => !v) }} title={cardView ? 'Table view' : 'Card view'}>{cardView ? '☰ Table' : '⊞ Cards'}</button>}
          {/* Pivot / Chart — separate buttons (Report Properties: Pivot, Chart) */}
          {([['pivot', showPivot, 'Pivot', <svg key="i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>],
             ['chart', showChart, 'Chart', <svg key="i" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><line x1="6" y1="20" x2="6" y2="12"/><line x1="12" y1="20" x2="12" y2="5"/><line x1="18" y1="20" x2="18" y2="9"/><line x1="3" y1="20" x2="21" y2="20"/></svg>]] as const)
            // Report Properties Pivot / Chart off → no button at all (not even "Report" while Default View shows it)
            // View Switch = Tabs → no toolbar buttons (the Table | Pivot | Chart tabs below the toolbar)
            .filter(([, on]) => on && viewSwitch === 'default')
            // on the Fields screen only the open view's button (Report) — no switching to the other view from there
            .filter(([kind]) => !(pivotPanelOpen && pivotTab === 'fields' && kind !== pvView))
            .map(([kind, , label, icon]) => {
              // the open view's button reads "Report" — click it to go back to the rows
              const active = pivotPanelOpen && pvView === kind
              return (
                <button key={kind} style={{ ...btnS, background: active ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.2)' }} title={active ? 'Back to the report rows' : label}
                  onClick={() => {
                    if (active) {
                      // "Report" = back to the report's Default View: Default View Pivot → from the Chart back to the Pivot;
                      // from the Default View itself (or Default View Table) → the rows
                      const dv = (report as any)?.defaultView
                      if ((dv === 'pivot' || dv === 'chart') && dv !== kind) {
                        const has = hasMeasOf(dv as 'pivot' | 'chart')
                        setPvView(dv); setPivotTab(!has && (dv === 'chart' ? chartUserCfg : pivotUserCfg) ? 'fields' : dv)
                        return
                      }
                      setPivotPanelOpen(false); return
                    }
                    const hasMeas = hasMeasOf(kind)   // each view has its own fields
                    setPvView(kind)
                    setPivotPanelOpen(true)
                    const toFields = !hasMeas && (kind === 'chart' ? chartUserCfg : pivotUserCfg)
                    if (toFields) setPivotSidebarOpen(true)   // nothing configured yet → the field list open to pick from
                    setPivotTab(toFields ? 'fields' : kind)
                  }}>
                  {active
                    ? <><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><rect x="3" y="4" width="18" height="16" rx="1"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="10" x2="9" y2="20"/></svg>Report</>
                    : <>{icon}{label}</>}
                </button>)
            })}
          {/* Export Excel — downloads .xls (UTF-8 BOM TSV, opens in Excel natively) */}
          {report?.exportMenu && (narrow
            ? EXPORT_ITEMS.map(it => (
                <button key={it.fmt} style={btnS} onClick={() => exportAs(it.fmt)} disabled={!!exporting}>
                  <span style={{ width:22, display:'inline-block', textAlign:'center', fontSize:11 }}>{it.icon}</span> Export {it.label}
                </button>))
            : (
            <div style={{ position:'relative' }}>
              <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }} title="Export"
                onClick={() => setExportOpen(o => !o)} aria-expanded={exportOpen} disabled={!!exporting || !!pivotBusy}>
                {exporting || pivotBusy ? `⏳ ${(exporting || pivotBusy).toUpperCase()}…` : '⬇ Export ▾'}
              </button>
              {exportOpen && <>
                <div onClick={() => setExportOpen(false)} style={{ position:'fixed', inset:0, zIndex:59 }} />
                <div role="menu" style={{ position:'absolute', top:'calc(100% + 6px)', right:0, zIndex:60, minWidth:190, background:'#fff', border:'1px solid #e5e7eb',
                  borderRadius:8, boxShadow:'0 10px 28px rgba(0,0,0,.18)', padding:6 }}>
                  {pivotActive && <div style={{ padding:'4px 10px 6px', fontSize:10, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.06em', borderBottom:'1px solid #f0f0f0', marginBottom:4 }}>{pivotTab === 'chart' ? 'Chart' : 'Pivot table'}</div>}
                  {EXPORT_ITEMS.map(it => (
                    <button key={it.fmt} role="menuitem" onClick={() => exportAs(it.fmt)}
                      style={{ display:'flex', alignItems:'center', gap:8, width:'100%', padding:'8px 10px', border:'none', borderRadius:6, background:'#fff',
                        color:'#374151', fontSize:13, fontWeight:500, cursor:'pointer', textAlign:'left' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'} onMouseLeave={e => e.currentTarget.style.background = '#fff'}>
                      <span style={{ width:24, textAlign:'center', fontSize:12, color: themeColor, fontWeight:700 }}>{it.icon}</span>{it.label}
                    </button>
                  ))}
                </div>
              </>}
            </div>
          ))}
          {report?.exportExcel && (
            <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }}
              onClick={() => {
                if (pivotActive) { if (pivotExportRef.current) pivotExportRef.current('excel'); return }
                dpdpService.logExport(report?.rname ?? 'report', 'Excel', sortedData.length)
                exportExcel(
                sortedData, (() => {
                  const out: ColDef[] = []; const seen = new Set(visCols.map(c => c.cname))
                  visCols.forEach(c => {
                    out.push(c)
                    ;(c.stackCols ?? []).forEach(sc => { const sd = colByName.get(sc); if (sd && !seen.has(sc)) { seen.add(sc); out.push({ ...sd, hidden: false }) } })
                  })
                  return out
                })(),
                report?.rcaption ?? report?.rname ?? 'Report',
                themeColor,
                [
                  report?.rcaption ?? report?.rname ?? '',
                  ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!)),
                ].filter(Boolean) as string[],
                  annotatedRows,
                  groups,
                  report?.column,
                  summaryVals, sumColor
              )}}
              title="Export to Excel (.xls)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
              Excel
            </button>
          )}
          {report?.print && (
            <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }}
              onClick={() => { if (pivotActive) { if (pivotExportRef.current) pivotExportRef.current('print'); else toast.error('Build the pivot first'); return }; const h = cardView ? printCards(sortedData, visCols, { ...report, __summaryVals: summaryVals } as any, themeColor, resolveStr, report?.column, (report as any)?.cardsPerRow, groups.length ? annotatedRows : undefined) : printReport(sortedData, visCols, { ...report, __summaryVals: summaryVals } as any, themeColor, annotatedRows, groups, resolveStr, report?.column); if(h) { if (viewSwitch === 'onebyone') withOneByOne(h).then(setPrintHtml).catch(() => setPrintHtml(h)); else setPrintHtml(h) } }}
              title={pivotActive ? 'Print the pivot' : 'Print report'}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:5 }}><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
              Print
            </button>
          )}
          </div>
        </div>
      </div>



      {/* Param In Header — inline editable params (paraminheader:true) */}
      {/* View Switch = Tabs (Report Properties): Table | Pivot | Chart */}
      {viewSwitch === 'tabs' && (showPivot || showChart) && (() => {
        const items: { k: 'table' | 'pivot' | 'chart'; label: string }[] = [
          { k: 'table', label: 'Table' }, ...(showPivot ? [{ k: 'pivot' as const, label: 'Pivot' }] : []), ...(showChart ? [{ k: 'chart' as const, label: 'Chart' }] : []),
        ]
        const cur = pivotPanelOpen ? pvView : 'table'
        const go = (k: 'table' | 'pivot' | 'chart') => {
          if (k === 'table') { setPivotPanelOpen(false); return }
          const toFields = !hasMeasOf(k) && (k === 'chart' ? chartUserCfg : pivotUserCfg)
          if (toFields) setPivotSidebarOpen(true)
          setPvView(k); setPivotPanelOpen(true); setPivotTab(toFields ? 'fields' : k)
        }
        return (
          <div style={{ display:'flex', gap:2, padding:'0 12px', background:'#fff', borderBottom:'1px solid #e5e7eb', flexShrink:0, overflowX:'auto' }}>
            {items.map(it => {
              const on = cur === it.k
              return (
                <button key={it.k} onClick={() => go(it.k)}
                  style={{ padding:'8px 18px', border:'none', borderBottom: on ? `3px solid ${themeColor}` : '3px solid transparent', background:'none', cursor:'pointer',
                    fontSize:13, fontWeight: on ? 700 : 500, color: on ? themeColor : '#4b5563', whiteSpace:'nowrap' }}>
                  {it.label}
                </button>)
            })}
          </div>
        )
      })()}

      {/* also in the Pivot / Chart view — the report's own parameters (no separate pivot parameter bar) */}
      {report?.paraminheader && visibleParams.length > 0 ? (() => {
        const isTop = report.paramheaderlayout === 'top'
        const buttonNames = new Set(visibleParams.filter(p => p.paramModeOfEntry?.toLowerCase() === 'button').map(p => p.paramName))
        const onParamChange = (name: string, val: any) => {
          // Never store Button param names or DOM/circular values in state
          if (buttonNames.has(name)) return
          if (val instanceof Element || val instanceof Node || val instanceof Window || (typeof val === 'object' && val !== null && val === globalThis)) return
          safeSetParamValues(prev => ({ ...prev, [name]: val }))
          // Auto-run once the change (and any dependent lists) has settled — not once per step
          scheduleAutoRun()
        }
        // summary of the current values, shown in the bar when collapsed
        const showVal = (v: any): string => {
          if (v === null || v === undefined || v === '') return ''
          if (Array.isArray(v)) return v.map(showVal).filter(Boolean).join(', ')
          if (typeof v === 'object') return String(v.label ?? v.value ?? '')
          const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/)
          return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v)
        }
        const summary = visibleParams.filter(p => p.paramModeOfEntry?.toLowerCase() !== 'button')
          .map(p => { const v = showVal(paramValues[p.paramName]); return v ? `${liveCaption(p.paramCaption, paramValues, svc?.variables) || p.paramName}: ${v}` : '' }).filter(Boolean).join('  ·  ')
        return (<>
          <div onClick={toggleParamHdr} role="button" aria-expanded={paramHdrOpen} title={paramHdrOpen ? 'Collapse parameters' : 'Expand parameters'}
            style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 12px', background:'#f1f5f9', borderBottom:'1px solid #e5e7eb', cursor:'pointer', userSelect:'none', flexShrink:0, minWidth:0 }}>
            <span style={{ fontSize:10, color: themeColor, width:10 }}>{paramHdrOpen ? '▼' : '▶'}</span>
            <span style={{ fontSize:12, fontWeight:700, color:'#374151', whiteSpace:'nowrap' }}>Parameters</span>
            {!paramHdrOpen && summary && (
              <span style={{ fontSize:12, color:'#6b7280', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', minWidth:0 }}>{summary}</span>
            )}
          </div>
          {paramHdrOpen && <div style={{ display:'flex', alignItems: isTop ? 'flex-end' : 'center', flexWrap:'wrap', gap: isTop ? 12 : 8, padding:'6px 12px', background:'#f8fafc', borderBottom:'1px solid #e5e7eb', flexShrink:0 }}>
            {visibleParams.map(p => (
              <div key={p.paramName} style={{ display:'flex', flexDirection: isTop ? 'column' : 'row', alignItems: isTop ? 'flex-start' : 'center', gap: isTop ? 4 : 6 }}>
                {/* Hide label for Button params */}
                {p.paramModeOfEntry !== 'Button' && (
                  <span style={{ fontSize: isTop ? 11 : 12, fontWeight:600, color:'#374151', whiteSpace:'nowrap' }}>{liveCaption(p.paramCaption, paramValues, svc?.variables) || p.paramName}</span>
                )}
                <div style={{ minWidth: p.paramDataType === 'date' ? 150 : p.paramModeOfEntry?.toLowerCase() === 'button' ? 'auto' : 130, maxWidth: p.paramModeOfEntry?.toLowerCase() === 'button' ? 'none' : 220 }}>
                  <ParamField p={p} value={paramValues[p.paramName] ?? ''} onChange={v => onParamChange(p.paramName, v)} appVars={svc?.variables ?? {}} fed={fedNames.has(String(p.paramName).toLowerCase())} app={app ?? ''} allValues={paramValues} onParamChange={onParamChange} onApplyParams={(overrides) => handleApply(overrides)} />
                </div>
              </div>
            ))}
            {!(report as any)?.paramApplyHidden && <button onClick={() => { cancelAutoRun(); handleApply() }}
              style={{ padding:'5px 14px', background:themeColor, color:'#fff', border:'none', borderRadius:5, fontSize:12, fontWeight:700, cursor:'pointer', whiteSpace:'nowrap', fontFamily:"'Outfit',sans-serif", flexShrink:0, alignSelf: isTop ? 'flex-end' : 'auto' }}>
              Apply
            </button>}
          </div>}
        </>)
      })() : null}

      {/* ── Task Toolbar (matches old ExcelViewer TaskButtons pattern) ───────── */}
      {/* Task bar — always shown: Search left, tasks right */}
      {(() => {
        const hasTasks = (report?.tasks ?? []).some((t: any) => t.type !== 'Group')
        const nodes: React.ReactNode[] = []

        const taskBtnS: React.CSSProperties = {
          padding:'5px 14px', background:'#fff', color:'#374151',
          border:'1px solid #d1d5db', borderRadius:5, fontSize:12,
          fontWeight:600, cursor:'pointer', whiteSpace:'nowrap',
          fontFamily:"'Outfit',sans-serif",
        }

        if (hasTasks) {
          const tasks  = (report!.tasks!).filter((t: any) => t.type !== 'Group')
          const groups = (report!.tasks!).filter((t: any) => t.type === 'Group')
          const grouped: Record<string, any[]> = {}
          tasks.forEach((t: any) => {
            const g = t.group ? t.group : '__ungrouped__'
            if (!grouped[g]) grouped[g] = []
            grouped[g].push(t)
          })
          Object.entries(grouped).forEach(([g, items]) => {
            if (g === '__ungrouped__') {
              items.forEach((t: any) => {
                // colours: a colour, or 'theme' = the user's theme colour (live); default white / grey text
                const tCol   = (v?: string) => (v ?? '').trim().toLowerCase() === 'theme' ? 'var(--css-primary, #0d5eaa)' : (v ?? '').trim()
                const tBg    = tCol(t.bg)    || '#fff'
                const tColor = tCol(t.color) || '#374151'
                const tStyle = { ...taskBtnS, background: tBg, color: tColor, borderColor: t.bg ? tBg : '#d1d5db' }
                nodes.push(
                  <button key={t.key} style={tStyle} onClick={() => runAction(t.action)}
                    onMouseEnter={e=>{e.currentTarget.style.opacity='0.85'}}
                    onMouseLeave={e=>{e.currentTarget.style.opacity='1'}}>
                    {t.caption}
                  </button>
                )
              })
            } else {
              const grp = groups.find((x: any) => x.caption === g)
              nodes.push(
                <TaskDropdownBtn key={g} label={grp?.caption ?? g} items={items}
                  onItemClick={(t: any) => runAction(t.action)} btnStyle={taskBtnS} />
              )
            }
          })
        }

        return (
          <div style={{ display:'flex', gap:6, padding:'5px 12px', background:'#f3f4f6', borderBottom:'1px solid #e5e7eb', flexShrink:0, flexWrap:'wrap', alignItems:'center' }}>
            {/* Search All Records — left — hidden in pivot mode */}
            {!pivotPanelOpen && (
            <div style={{ position:'relative', width:220 }}>
              <svg style={{ position:'absolute', left:7, top:'50%', transform:'translateY(-50%)', pointerEvents:'none' }} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input value={globalSearch} onChange={e=>setGlobalSearch(e.target.value)} placeholder="Search All Records"
                style={{ width:'100%', padding:'4px 8px 4px 26px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111', boxSizing:'border-box' as const }}
                onFocus={e=>e.currentTarget.style.borderColor=themeColor} onBlur={e=>e.currentTarget.style.borderColor='#d1d5db'} />
            </div>
            )}
            <div style={{ flex:1 }} />
            {/* Task buttons — right */}
            {nodes}
          </div>
        )
      })()}

      {/* Filter summary (param values only) — hidden when paraminheader is on */}
      {filterSummary && !report?.paraminheader && (
        <div style={{ padding:'4px 12px', background:'#f9fafb', borderBottom:'1px solid #e5e7eb', flexShrink:0 }}>
          <span style={{ fontSize:11, color:'#6b7280' }}>{filterSummary}</span>
        </div>
      )}

      {error && <div style={{ margin:'4px 12px', padding:'7px 12px', borderRadius:5, background:'#fff5f5', border:'1px solid #fca5a5', color:'#ca0c45', fontSize:12, fontFamily:'monospace', flexShrink:0 }}>⚠ {error}</div>}

      {/* ── Grid ─────────────────────────────────────────────────────────────── */}
      <div ref={scrollContainerRef} style={{ flex:1, overflow:'auto', position:'relative', display: pivotPanelOpen || oboNoTable ? 'none' : undefined }}>
        {running ? (
          <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', flexDirection:'column', gap:12, color:'#9ca3af' }}>
            <div style={{ width:30, height:30, border:'3px solid #e5e7eb', borderTopColor:'#0078d4', borderRadius:'50%', animation:'csspin .7s linear infinite' }} />
            <span style={{ fontSize:13 }}>Loading data...</span>
          </div>
        ) : !executed ? (
          <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%', flexDirection:'column', gap:10, color:'#9ca3af' }}>
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#e5e7eb" strokeWidth="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            <div style={{ fontSize:13 }}>Set filters and click Apply</div>
          </div>
        ) : cardView ? (
          /* ── Card view: one card per record (like the form List View on mobile) ── */
          <div style={{ padding:'8px 10px', gap:8, fontFamily: rptFont || undefined,
            // desktop: N cards in a row (report "Cards Per Row"); phones: one card per row
            ...(cardCols > 1 ? { display:'grid', gridTemplateColumns:`repeat(${cardCols}, minmax(0, 1fr))`, alignItems:'stretch' }   /* cards in a row: same height */ : { display:'flex', flexDirection:'column' }) }}>
            {sumCard(sumHead)}
            {pagedGroupedRows.length === 0 && <div style={{ padding:20, textAlign:'center', color:'#9ca3af', fontSize:13, gridColumn:'1 / -1' }}>No records</div>}
            {showCheckbox && sortedData.length > 0 && (
              <div style={{ gridColumn:'1 / -1', display:'flex', alignItems:'center', gap:8, padding:'2px 4px', fontSize:12, color:'#374151' }}>
                <CssChk checked={selectedRows.size === sortedData.length && sortedData.length > 0} color={themeColor}
                  onChange={v => setSelectedRows(v ? new Set(sortedData.map((_: any, i: number) => i)) : new Set())} />
                <span style={{ cursor:'pointer', userSelect:'none' }}
                  onClick={() => setSelectedRows(selectedRows.size === sortedData.length ? new Set() : new Set(sortedData.map((_: any, i: number) => i)))}>Select all</span>
                {selectedRows.size > 0 && <span style={{ color: themeColor, fontWeight:600 }}>· {selectedRows.size} selected</span>}
              </div>
            )}
            {(() => { let n = 0, seg = 0, pos = 0; return pagedGroupedRows.slice(0, cardLimit).map((row: any, ri: number) => {
              if (row.__groupTotal) {
                // Group footer in card view: subtotal (count + Σ of "Display Total" columns) and Extra Footer rows,
                // the same numbers as the table's footer rows
                if (collapsedGroups.has(row.groupKey)) return null
                const grows: any[] = row.rows ?? []
                const sumOf = (c: ColDef, useEval: boolean) => c.noRepeat
                  ? (grows.length ? ((useEval ? evalColVal(c, grows[0]) : parseNum(grows[0][c.cname])) || 0) : 0)
                  : grows.reduce((t: number, r: any) => t + ((useEval ? evalColVal(c, r) : parseNum(r[c.cname])) || 0), 0)
                const showCnt = row.showCount === 'footer' || row.showCount === 'both' || !row.showCount
                const showTot = row.totalIn === 'footer' || row.totalIn === 'both' || !row.totalIn
                const label = row.footerName
                  ? String(row.footerName).replace('{count}', showCnt ? String(grows.length) : '')
                      .replace(/\{([^}]+)\}/g, (_: string, col: string) => col === row.groupColumn ? (row.groupValue ?? '') : (grows[0]?.[col] ?? '')).trim()
                  : showCnt ? `Subtotal (${grows.length})` : 'Subtotal'
                const totCols = visCols.filter((c: ColDef) => c.displayToatl && (c.dataType === 'numeric' || c.dataType === 'character'))
                // extra footer rows: formulas over column sums, count and the previous rows' results (et1col…)
                const base: Record<string, number> = {}
                ;(report?.column ?? []).forEach((c: ColDef) => { if (c.dataType === 'numeric') base[c.cname] = sumOf(c, false) })
                visCols.forEach((c: ColDef) => { if (c.dataType === 'numeric') base[c.cname] = sumOf(c, true) })
                const prev: Record<string, number>[] = []
                const extra = row.extraFooter ? (row.extraFooterRows ?? []).map((efr: ExtraFooterRow) => {
                  const scope: Record<string, number> = { ...base, count: grows.length }
                  prev.forEach((pr, pi) => Object.entries(pr).forEach(([k, v]) => { scope[`et${pi + 1}${k}`] = v }))
                  const vals: Record<string, number> = {}
                  ;(efr.items ?? []).forEach((it: ExtraFooterItem) => {
                    if (!it.column || !it.formula) return
                    try {
                      // eslint-disable-next-line no-new-func
                      const v = new Function(...Object.keys(scope), `"use strict"; return (${it.formula})`)(...Object.values(scope))
                      if (typeof v === 'number' && isFinite(v)) vals[it.column] = v
                    } catch { /* bad formula */ }
                  })
                  prev.push(vals)
                  return { efr, vals }
                }) : []
                const colOf = (k: string) => visCols.find((c: ColDef) => c.cname === k) ?? (report?.column ?? []).find((c: ColDef) => c.cname === k)
                const chip = (cap: string, val: string, key: string) => (
                  <span key={key} style={{ display:'inline-flex', gap:4, alignItems:'baseline', whiteSpace:'nowrap' }}>
                    <span style={{ fontSize:11, color:'#6b7280', fontWeight:500 }}>{cap}:</span>
                    <span style={{ fontSize:13, fontWeight:700, color: themeColor, fontVariantNumeric:'tabular-nums' }}>{val}</span>
                  </span>)
                const showSub = row.totalIn !== 'header'
                if (!showSub && !extra.length) return null
                return (
                  <div key={`cgt-${ri}`} style={{ gridColumn:'1 / -1', marginLeft: (row.level ?? 0) * 14, padding:'6px 10px', borderRadius:6,
                    background: themeColor + '0d', borderLeft:`4px solid ${themeColor}55`, display:'flex', flexDirection:'column', gap:4 }}>
                    {showSub && (
                      <div style={{ display:'flex', flexWrap:'wrap', alignItems:'baseline', columnGap:16, rowGap:2 }}>
                        <span style={{ fontSize:12, fontWeight:700, color: themeColor }}>{label}</span>
                        {showTot && totCols.map((c: ColDef) => chip(c.caption || c.cname, formatValue(sumOf(c, true), { ...c, dataType:'numeric' as const }), c.cname))}
                      </div>
                    )}
                    {extra.map(({ efr, vals }: any) => (
                      <div key={efr.id} style={{ display:'flex', flexWrap:'wrap', alignItems:'baseline', columnGap:16, rowGap:2, borderTop:`1px dashed ${themeColor}44`, paddingTop:3 }}>
                        <span style={{ fontSize:12, fontStyle:'italic', fontWeight:600, color: themeColor }}>{efr.caption}</span>
                        {Object.entries(vals).map(([k, v]) => { const cd = colOf(k); return chip(cd?.caption || k, cd ? formatValue(v, { ...cd, dataType: 'numeric' as any }) : String(v), k) })}
                      </div>
                    ))}
                  </div>
                )
              }
              if (row.__group) {
                const gc = visCols.find((c: ColDef) => c.cname === (row.labelCol ?? row.groupColumn)) ?? (report?.column ?? []).find((c: ColDef) => c.cname === row.groupColumn)
                const collapsed = collapsedGroups.has(row.groupKey)
                seg++; pos = 0          // a group header starts a new run of card rows
                return (
                  <div key={`cg-${ri}`} onClick={() => toggleGroup(row.groupKey)}
                    style={{ gridColumn:'1 / -1', display:'flex', alignItems:'center', gap:6, padding:`6px 10px 6px ${10 + (row.level ?? 0) * 14}px`, marginTop: ri ? 4 : 0, cursor:'pointer',
                      borderLeft:`4px solid ${(row.level ?? 0) === 0 ? themeColor : '#aaa'}`, background:(row.level ?? 0) === 0 ? '#f1f5f9' : '#f8fafc', borderRadius:6 }}>
                    <span style={{ fontSize:10, color: themeColor }}>{collapsed ? '▶' : '▼'}</span>
                    <span style={{ fontSize:11, fontWeight:700, color:'#9ca3af' }}>{gc?.caption ?? row.groupColumn}:</span>
                    <span style={{ fontSize:13, fontWeight:700, color:'#111827', textTransform:'uppercase' }}>{formatValue(row.groupValue, gc ?? visCols[0])}</span>
                  </div>
                )
              }
              const origIdx = row.__originalIndex ?? ri
              n++; pos++
              // "Same row together": all cards on one line of the grid open / close as one
              const flipKey = cardRowTogether && cardCols > 1 ? `r${seg}:${Math.floor((pos - 1) / cardCols)}` : `c${origIdx}`
              return (
                <div key={`cr-${origIdx}`} onClick={() => { onRowSelect?.(row); onCellClick?.('__card__', { ...row, __card: true }, false) }}
                  style={{ background: showCheckbox && selectedRows.has(origIdx) ? '#eef3ff'
                      // Alternate Row Color: every other card — 1st plain, 2nd colored, 3rd plain … (any Cards Per Row; restarts after a group header)
                      : altRows && (pos - 1) % 2 === 1 ? 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #ffffff)' : '#fff',
                    border:`1px solid ${showCheckbox && selectedRows.has(origIdx) ? themeColor : '#e5e7eb'}`, borderRadius:8,
                    padding: showCheckbox ? '10px 12px 10px 36px' : '10px 12px', position:'relative',
                    // label | : | value grid → every value starts at the same position (longest caption sets the width)
                    display:'grid', gridTemplateColumns:'max-content auto minmax(0,1fr)', columnGap:6, rowGap:4, alignContent:'start',
                    boxShadow:'0 1px 3px rgba(0,0,0,.06)', cursor: onRowSelect ? 'pointer' : 'default',
                    // a collapsed card keeps its own (short) height instead of stretching to the row
                    ...(cardCollapsible && ((cardCollapseMode === 'collapsed') !== cardFlip.has(flipKey)) ? { alignSelf:'start' } : {}) }}>
                  {/* row checkbox (same selection as the table's checkbox column) */}
                  {showCheckbox && <div style={{ position:'absolute', top:12, left:12 }}>
                    <CssChk checked={selectedRows.has(origIdx)} color={themeColor}
                      onChange={v => setSelectedRows(p => { const s = new Set(p); v ? s.add(origIdx) : s.delete(origIdx); return s })} />
                  </div>}
                  {(report as any)?.cardRowNo === true && <span style={{ position:'absolute', top:8, right: cardCollapsible ? 30 : 10, fontSize:10, color:'#9ca3af', fontFamily:'var(--mono, monospace)' }}>{n}</span>}
                  {cardCollapsible && (() => {
                    const closed = (cardCollapseMode === 'collapsed') !== cardFlip.has(flipKey)
                    return <button title={closed ? 'Expand' : 'Collapse'} aria-label={closed ? 'Expand' : 'Collapse'}
                      onClick={e => { e.stopPropagation(); setCardFlip(prev => { const s = new Set(prev); s.has(flipKey) ? s.delete(flipKey) : s.add(flipKey); return s }) }}
                      style={{ position:'absolute', top:6, right:6, width:22, height:22, border:'none', borderRadius:5, background:'#f3f4f6', color: themeColor,
                        cursor:'pointer', fontSize:12, lineHeight:'22px', padding:0, zIndex:1 }}>{closed ? '▸' : '▾'}</button>
                  })()}
                  {(() => { cardClosedNow = cardCollapsible && ((cardCollapseMode === 'collapsed') !== cardFlip.has(flipKey)); cardShownOne = false; return null })()}
                  {visCols.map((c: ColDef, ci: number) => {
                    const rawVal = c.colexpression?.trim() ? evalColVal(c, row) : row[c.cname]
                    // empty = null / blank / the text "null" (some DBs return it), or nothing left after formatting (Zero Off)
                    const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === '' || /^(null|undefined)$/i.test(String(v).trim())
                    const empty = isBlank(rawVal) || (c.dataType !== 'image' && formatValue(rawVal, c) === '')
                    const editable = !!c.editableCell
                    // "Card: Hide Empty Fields" (default on): a field with no value is not shown at all
                    if (empty && !editable && (report as any)?.cardHideEmpty !== false && !(c.stackCols ?? []).some(sc => !isBlank(row[sc]))) return null
                    if (cardClosedNow) { if (cardShownOne) return null; cardShownOne = true }
                    const isNum = c.dataType === 'numeric'
                    const val = formatValue(rawVal, c)
                    const cf: any = evalCondFmt(c, row)
                    const colColor = c.colorPick && c.colorPick !== '#000000' ? c.colorPick : undefined
                    const hasLink = !!(c.colLink?.lname && onLinkClick)
                    // split + stacked lines, each in its own column's style (same rules as the table)
                    const parts = c.stackSep && !empty && String(val).includes(c.stackSep) ? String(val).split(c.stackSep).map(t => t.trim()) : null
                    const mainVal = parts ? parts[0] : val
                    const cClickable = (cd?: ColDef) => !!cd && (!!(cd.colLink?.lname && onLinkClick) || !!cd.colAction)
                    const cClick = (cd: ColDef, r: any) => {
                      if (onCellClick?.(cd.cname, r, true)) return
                      if (cd.colAction) { runAction(cd.colAction, r); return }
                      if (cd.colLink?.lname && onLinkClick) handleCellLink(cd, r, origIdx)
                    }
                    let lines: { text: any; style: React.CSSProperties; click?: () => void; plain?: () => void; cf?: any; cap?: string }[] = [
                      ...(parts ?? []).map((t, pi) => ({ t, pi })).slice(1).filter(x => x.t !== '').map(({ t, pi }) => ({ text: t, style: { color:'#374151', ...(c.stackInline ? {} : { paddingLeft: '2ch' }) } as React.CSSProperties,
                        click: cClickable(c) ? () => cClick(c, { ...row, splitValue: t, splitIndex: pi }) : undefined,
                        plain: () => { onRowSelect?.(row); onCellClick?.(c.cname, { ...row, splitValue: t, splitIndex: pi, __card: true }, false) } })),
                      ...(c.stackCols ?? []).map(sc => {
                        const sd = colByName.get(sc); const v = row[sc]
                        const sf: any = sd ? evalCondFmt(sd, row) : {}
                        const own = sd?.colorPick && sd.colorPick !== '#000000' ? sd.colorPick : undefined
                        return { text: sd ? formatValue(v, sd) : (v ?? ''), click: sd && cClickable(sd) ? () => cClick(sd, { ...row, __stackedIn: c.cname }) : undefined, plain: () => { onRowSelect?.(row); onCellClick?.(sc, { ...row, __stackedIn: c.cname, __card: true }, false) }, style: { color: sf.color ?? own ?? '#374151',
                          fontWeight: sf.fontWeight ?? (sd?.fontPick?.includes('bold') ? 'bold' : 400), fontStyle: sf.fontStyle ?? (sd?.fontPick?.includes('italic') ? 'italic' : 'normal'),
                          ...(sf.fontSize ? { fontSize: sf.fontSize } : {}), ...(sf.backgroundColor ? { background: sf.backgroundColor } : {}),
                          ...(sf.textDecoration ? { textDecoration: sf.textDecoration } : {}) } as React.CSSProperties, cf: sf, cap: c.stackCaption && !c.stackInline ? String(sd?.caption ?? '').trim() : '' }   // caption: card + next line only
                      }).filter(x => x.text !== null && x.text !== undefined && String(x.text) !== ''),
                    ]
                    // Show caption (Next line): captioned stacked values become their own rows — caption in the label
                    // column, value in the value column — like the card's other fields (the title field keeps them inline)
                    let capRows: typeof lines = []
                    if (ci !== 0 && lines.some(l => l.cap)) { capRows = lines.filter(l => l.cap); lines = lines.filter(l => !l.cap) }
                    // a clickable stacked value keeps its conditional format (color / underline) instead of the link look
                    const clickLook = (l: { cf?: any }): React.CSSProperties => ({ cursor:'pointer', color: l.cf?.color ?? themeColor, textDecoration: l.cf?.color ? (l.cf?.textDecoration ?? 'none') : 'underline' })
                    const valueStyle: React.CSSProperties = {
                      color: cf.color ?? (hasLink ? themeColor : (colColor ?? (ci === 0 ? '#111' : '#374151'))),
                      background: cf.backgroundColor, fontWeight: cf.fontWeight ?? (c.fontPick?.includes('bold') ? 'bold' : (ci === 0 ? 600 : 400)),
                      fontStyle: cf.fontStyle ?? (c.fontPick?.includes('italic') ? 'italic' : undefined), textDecoration: hasLink ? 'underline' : cf.textDecoration,
                      // conditional Size / Indent — same as the table cell
                      ...(cf.fontSize ? { fontSize: cf.fontSize, lineHeight: 1.25 } : {}), ...(cf.paddingLeft ? { paddingLeft: cf.paddingLeft } : {}),
                    }
                    let content: React.ReactNode
                    if (c.dataType === 'image') {
                      // click → the photo full size (same popup as the table view); Esc / click closes
                      const img = empty ? null : <img src={String(rawVal)} alt="" title="Click to enlarge"
                        style={{ width:60, height:60, objectFit:'cover', borderRadius:6, border:'1px solid #e5e7eb', flexShrink:0, cursor:'zoom-in' }}
                        onClick={e => { e.stopPropagation(); showImagePopup(String(rawVal)) }}
                        onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
                      // photo with stacked values (e.g. empid, empname): photo on the left, the values beside it
                      content = lines.length
                        ? <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                            {img}
                            <div style={{ minWidth:0, display:'flex', flexDirection:'column', gap:2 }}>
                              {lines.map((l, li) => <span key={li} onClick={e => { e.stopPropagation(); if (l.click) l.click(); else l.plain?.() }}
                                style={{ display:'block', fontSize: li === 0 ? '1em' : '0.92em', ...l.style,
                                  ...(l.style.color === '#374151' && li === 0 ? { color: '#111827' } : {}),
                                  ...(li === 0 && (!l.style.fontWeight || l.style.fontWeight === 400) ? { fontWeight:700 } : {}),
                                  ...(l.click ? clickLook(l) : {}) }}>{l.cap ? <span style={{ color:'#6b7280', fontWeight:500, fontStyle:'normal', textDecoration:'none' }}>{l.cap}: </span> : null}{l.text}</span>)}
                            </div>
                          </div>
                        : img
                    } else if (editable && c.cellEditMode === 'select') {
                      content = <div onClick={e => e.stopPropagation()} style={{ border:'1px solid #e5e7eb', borderRadius:6, padding:'4px 8px', background:'#fff' }}>
                        <SelectCell initialValue={String(rawVal ?? '')} themeColor={themeColor} alignment={c.alignment as string}
                          listType={c.cellListType ?? 'list'} sql={c.cellSql} list={c.cellList} app={app ?? ''}
                          values={{ ...(svc?.variables ?? {}), ...appliedParams, ...row }}
                          onLabel={lbl => { const m = cellLabelsRef.current.get(origIdx) ?? {}; m[c.cname] = lbl; cellLabelsRef.current.set(origIdx, m) }}
                          onEnter={(newVal, lbl) => { const ur = editedRowFor(row, origIdx, c.cname, newVal, lbl); if (c.cellEnterAction) runAction(c.cellEnterAction, ur) }} /></div>
                    } else if (editable) {
                      content = <div onClick={e => e.stopPropagation()} style={{ border:'1px solid #e5e7eb', borderRadius:6, padding:'4px 8px', background:'#fff' }}>
                        <EditableCell initialValue={String(rawVal ?? '')} themeColor={themeColor} dataType={c.dataType} alignment={c.alignment as string} decimal={c.decimal}
                          onEnter={(newVal, lbl) => { const ur = editedRowFor(row, origIdx, c.cname, newVal, lbl); if (c.cellEnterAction) runAction(c.cellEnterAction, ur) }} /></div>
                    } else {
                      const mainClick = lines.length && cClickable(c) ? () => cClick(c, parts ? { ...row, splitValue: parts[0], splitIndex: 0 } : row) : undefined
                      const inner = <>
                        <span style={{ ...valueStyle, ...(mainClick ? { cursor:'pointer' } : {}) }} onClick={mainClick ? (e => { e.stopPropagation(); mainClick() })
                          : parts ? (e => { e.stopPropagation(); onRowSelect?.(row); onCellClick?.(c.cname, { ...row, splitValue: parts[0], splitIndex: 0, __card: true }, false) }) : undefined}>{mainVal}</span>
                        {lines.map((l, li) => <span key={li} onClick={e => { e.stopPropagation(); if (l.click) l.click(); else l.plain?.() }}
                          style={{ display: c.stackInline ? 'inline' : 'block', ...(c.stackInline ? { marginLeft: 8 } : {}), fontSize:'0.92em', ...l.style, ...(l.click ? clickLook(l) : {}) }}>{l.cap ? <span style={{ color:'#6b7280', fontWeight:500, fontStyle:'normal', textDecoration:'none' }}>{l.cap}: </span> : null}{c.stackInline ? l.text : cardTabLine(l.text)}</span>)}
                      </>
                      content = (hasLink || c.colAction) && !lines.length
                        ? <span onClick={e => { e.stopPropagation(); if (onCellClick?.(c.cname, row, true)) return; if (c.colAction) { runAction(c.colAction, row); return } if (hasLink) handleCellLink(c, row, origIdx) }} style={{ cursor:'pointer' }}>{inner}</span>
                        : inner
                    }
                    // a click on this field = a click on this column (relations "Related To" it); stacked / split / link
                    // values handle their own clicks (stopPropagation) before this
                    const fieldClick = (e: React.MouseEvent) => { e.stopPropagation(); onRowSelect?.(row); onCellClick?.(c.cname, { ...row, __card: true }, false) }
                    if (ci === 0) return (
                      <div key={c.cname} onClick={fieldClick} style={{ gridColumn:'1 / -1', fontSize:14, paddingRight: ((report as any)?.cardRowNo === true ? 28 : 0) + (cardCollapsible ? 26 : 0), marginBottom:4, whiteSpace:'pre-wrap', tabSize:'13em' as any }}>{content}</div>
                    )
                    return (
                      <React.Fragment key={c.cname}>
                      <div onClick={fieldClick} style={{ display:'contents' }}>
                        {/* no caption → no label / colon: the value uses the whole width */}
                        {String(c.caption ?? '').trim() !== '' && <><span onClick={fieldClick} style={{ fontSize:11, color:'#6b7280', fontWeight:500, whiteSpace:'nowrap', alignSelf:'baseline' }}>{c.caption}</span><span onClick={fieldClick} style={{ alignSelf:'baseline',  fontSize:11, color:'#6b7280', fontWeight:500 }}>:</span></>}
                        <span onClick={fieldClick} style={{ ...(String(c.caption ?? '').trim() === '' ? { gridColumn:'1 / -1' } : {}), alignSelf:'baseline', fontSize:13, minWidth:0, textAlign: (c.alignment || (isNum ? 'right' : 'left')) as any, wordBreak:'break-word', whiteSpace:'pre-wrap', tabSize:'13em' as any, fontVariantNumeric:'tabular-nums' }}>{content}</span>
                      </div>
                      {capRows.map((l, li) => (
                        <div key={`cap${li}`} style={{ display:'contents' }}>
                          <span style={{ fontSize:11, color:'#6b7280', fontWeight:500, whiteSpace:'nowrap', alignSelf:'baseline' }}>{l.cap}</span>
                          <span style={{ alignSelf:'baseline',  fontSize:11, color:'#6b7280', fontWeight:500 }}>:</span>
                          <span onClick={e => { e.stopPropagation(); if (l.click) l.click(); else l.plain?.() }} style={{ alignSelf:'baseline', fontSize:13, minWidth:0, wordBreak:'break-word', whiteSpace:'pre-wrap', tabSize:'13em' as any, fontVariantNumeric:'tabular-nums', ...l.style, ...(l.click ? clickLook(l) : {}) }}>{l.text}</span>
                        </div>
                      ))}
                      </React.Fragment>
                    )
                  })}
                </div>
              )
            }) })()}
            {pagedGroupedRows.length > cardLimit && (
              <button onClick={() => setCardLimit(l => l + 100)}
                style={{ gridColumn:'1 / -1', padding:'9px', border:`1px solid ${themeColor}`, borderRadius:8, background:'#fff', color: themeColor, fontWeight:600, fontSize:13, cursor:'pointer' }}>
                Show more ({pagedGroupedRows.length - cardLimit} more)
              </button>
            )}
            {report.grandTotal && Object.keys(totals).length > 0 && (
              <div style={{ gridColumn:'1 / -1', border:`1px solid ${themeColor}55`, borderRadius:8, padding:'10px 12px', background:'#f8fafc' }}>
                <div style={{ fontSize:13, fontWeight:700, color: themeColor, marginBottom:4 }}>Total</div>
                {visCols.filter((c: ColDef) => totals[c.cname] !== undefined).map((c: ColDef) => (
                  <div key={c.cname} style={{ display:'flex', gap:8, alignItems:'baseline', marginTop:2 }}>
                    <span style={{ fontSize:11, color:'#6b7280', minWidth:90 }}>{c.caption}</span>
                    <span style={{ fontSize:13, fontWeight:700, flex:1, textAlign:(c.alignment || 'right') as any }}>{formatValue(totals[c.cname], { ...c, dataType:'numeric' as const })}</span>
                  </div>
                ))}
              </div>
            )}
            {sumCard(sumFoot)}
          </div>
        ) : (
          <table style={{ borderCollapse:'collapse', fontSize: rptFontSize || 13, tableLayout:'fixed', fontFamily: rptFont || undefined }}>
            <thead style={{ position:'sticky', top:0, zIndex:11, background: rptHeaderBg || 'var(--css-primary,#106ebe)' }}>
              {/* Merge group header */}
              {/* Group header row — non-grouped cols get rowSpan=2 and show caption inline */}
              {hasColGroups ? (() => { grpRendered.clear(); return (
                <tr>
                  {/* checkbox header — same theme colour as without Merge Group (was a light tint here) */}
                  {showCheckbox && <th rowSpan={2} style={{ width:50, minWidth:50, padding:'8px 6px', background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderRight:'1px solid rgba(255,255,255,.3)', textAlign:'center', verticalAlign:'middle', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
                    <CssChk checked={selectedRows.size===sortedData.length&&sortedData.length>0} onChange={v=>setSelectedRows(v?new Set(sortedData.map((_,i)=>i)):new Set())} color={themeColor} />
                  </th>}
                  {(() => {
                    const cells: React.ReactNode[] = []
                    let i = 0
                    while (i < visCols.length) {
                      const c   = visCols[i]
                      const grp = c.colGroup
                      if (grp && !grpRendered.has(grp)) {
                        grpRendered.add(grp)
                        const span = visCols.filter(v => v.colGroup === grp).length
                        const grpStartIdx = visCols.findIndex(v => v.colGroup === grp)
                        const grpEndIdx = grpStartIdx + span - 1
                        const isFrozenGrp = grpStartIdx < frozen
                        const grpLeft = isFrozenGrp
                          ? visCols.slice(0, grpStartIdx).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0)
                          : undefined
                        cells.push(
                          <th key={`g-${grp}`} colSpan={span}
                            style={{ padding:'5px 10px', background: themeColor, color:'#fff', fontSize:11, fontWeight:700, textAlign:'center', textTransform:'uppercase', letterSpacing:'.08em', borderLeft:'2px solid rgba(255,255,255,.3)', borderRight:'2px solid rgba(255,255,255,.3)', borderBottom:'2px solid rgba(255,255,255,.4)', verticalAlign:'middle',
                              position: isFrozenGrp ? 'sticky' : 'relative',
                              left: isFrozenGrp ? grpLeft : undefined,
                              zIndex: isFrozenGrp ? 13 : 2,
                              boxShadow: grpEndIdx===frozen-1 ? '4px 0 8px rgba(0,0,0,.18)' : 'none',
                            }}>
                            {grp}
                          </th>
                        )
                        i += span
                      } else if (!grp) {
                        // Non-grouped column: rowSpan=2, shows caption + menu like normal header
                        // IMPORTANT: capture i as const ci to avoid closure-over-loop-variable bug
                        const ci = i
                        const isSorted  = sortCol===ci
                        const fIcon     = colFilters.has(ci)||numFilters.has(ci)||dateFilters.has(ci)
                        const canSort   = c.allowSort   !== false
                        const canResize = c.allowResize !== false
                        cells.push(
                          <th key={`ng-${ci}`} rowSpan={2}
                            style={{ ...thS(ci), verticalAlign:'middle', cursor:'default', borderBottom:'none', borderRight: ci===frozen-1 ? FREEZE_BORDER : DIVIDER }}>
                            <div style={{ display:'flex', alignItems:'center', gap:3, position:'relative', paddingRight:22 }}>
                              <span style={{ overflow:'hidden', textOverflow:'ellipsis', flex:1, cursor: canSort?'pointer':'default' }}
                                onClick={() => canSort && handleSort(ci)}>
                                {c.caption||c.cname}
                              </span>
                              {canSort && isSorted && <span style={{ fontSize:10, color:themeColor }}>{sortDir==='asc'?'↑':'↓'}</span>}
                              {fIcon && <span style={{ fontSize:9, color:'#fbbf24', textShadow:'0 0 4px rgba(0,0,0,0.5)' }}>●</span>}
                              <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===ci?null:{col:ci,x:r.left,y:r.bottom+4})}}
                                style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color: rptHeaderColor || '#fff', fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700, opacity:0.7 }}
                                title="Column Options">⋮</span>
                              {canResize && (
                                <div onMouseDown={e=>{e.preventDefault();e.stopPropagation();setResizingCol(ci);setResizeStartX(e.clientX);setResizeStartW(getColW(ci))}}
                                  onMouseEnter={()=>setHoveredResize(ci)} onMouseLeave={()=>setHoveredResize(null)}
                                  style={{ position:'absolute', right:-8, top:0, bottom:0, width:8, cursor:'col-resize', background: resizingCol===ci?themeColor+'66':hoveredResize===ci?themeColor+'33':'transparent', borderRight: hoveredResize===ci||resizingCol===ci?'2px solid '+themeColor:'none', zIndex:20 }} />
                              )}
                            </div>
                          </th>
                        )
                        i++
                      } else {
                        i++
                      }
                    }
                    return cells
                  })()}
                </tr>
              )})() : null}
              {/* Caption row — skip non-grouped cols (already rendered with rowSpan=2) and checkbox */}
              <tr>
                {!hasColGroups && showCheckbox && (
                  <th style={{ width:50, minWidth:50, padding:'8px 6px', background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderBottom:'2px solid '+(rptHeaderBg||'var(--css-primary,#106ebe)')+'66', borderRight:'1px solid '+(rptHeaderBg||'var(--css-primary,#106ebe)')+'33', textAlign:'center', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
                    <CssChk checked={selectedRows.size===sortedData.length&&sortedData.length>0} onChange={v=>setSelectedRows(v?new Set(sortedData.map((_,i)=>i)):new Set())} color={themeColor} />
                  </th>
                )}
                {visCols.map((c,i) => {
                  // Skip non-grouped columns — already rendered with rowSpan=2 above
                  if (hasColGroups && !c.colGroup) return null
                  const isSorted  = sortCol===i
                  const fIcon     = colFilters.has(i)||numFilters.has(i)||dateFilters.has(i)
                  const canSort   = c.allowSort   !== false
                  const canResize = c.allowResize !== false
                  return (
                    <th key={c.cname} style={{ ...thS(i), cursor:'default', ...(fIcon ? { outline:'2px solid #fbbf24', outlineOffset:'-2px' } : {}) }}>
                      <div style={{ display:'flex', alignItems:'center', gap:3, position:'relative', paddingRight:22 }}>
                        <span style={{ overflow:'hidden', textOverflow:'ellipsis', flex:1, cursor: canSort?'pointer':'default' }}
                          onClick={() => canSort && handleSort(i)}>
                          {c.caption||c.cname}
                        </span>
                        {canSort && isSorted && <span style={{ fontSize:10, color:themeColor }}>{sortDir==='asc'?'↑':'↓'}</span>}
                        {fIcon && <span style={{ fontSize:9, color:'#fbbf24', textShadow:'0 0 4px rgba(0,0,0,0.5)' }}>●</span>}
                        <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===i?null:{col:i,x:r.left,y:r.bottom+4})}}
                          style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color: rptHeaderColor || '#fff', fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700, opacity: colMenu?.col===i ? 1 : 0.6 }}
                          title="Column Options">⋮</span>
                        {canResize && (
                          <div onMouseDown={e=>{e.preventDefault();e.stopPropagation();setResizingCol(i);setResizeStartX(e.clientX);setResizeStartW(getColW(i))}}
                            onMouseEnter={()=>setHoveredResize(i)} onMouseLeave={()=>setHoveredResize(null)}
                            style={{ position:'absolute', right:-8, top:0, bottom:0, width:8, cursor:'col-resize', background: resizingCol===i?themeColor+'66':hoveredResize===i?themeColor+'33':'transparent', borderRight: hoveredResize===i||resizingCol===i?'2px solid '+themeColor:'none', zIndex:20 }} />
                        )}
                      </div>
                    </th>
                  )
                })}
              </tr>
              {/* Column search row — hidden when columnSearch=false */}
              {(report as any)?.columnSearch !== false && (
              <tr style={{ background:'#f5f7fa' }}>
                {showCheckbox && <td style={{ borderRight:'1px solid '+themeColor+'33', borderBottom:'1px solid #d1d1d1', background:'#f5f7fa', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?12:2 }} />}
                {visCols.map((c,i) => (
                  <td key={c.cname} style={{ padding:'3px 5px', borderRight:'1px solid '+themeColor+'22', borderBottom:'2px solid #d1d1d1', background:'#f5f7fa', minWidth:getColW(i), width:getColW(i), position:i<frozen?'sticky':'static', left:i<frozen?visCols.slice(0,i).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0):0, zIndex:i<frozen?11:1 }}>
                    <input
                      value={colSearchVals.get(i) ?? ''}
                      placeholder="Search"
                      onChange={e => {
                        const v = e.target.value
                        setColSearchVals(prev => { const m = new Map(prev); if (v) m.set(i, v); else m.delete(i); return m })
                      }}
                      style={{ width:'100%', padding:'3px 6px', border:`1px solid ${colSearchVals.has(i) ? themeColor : '#e5e7eb'}`, borderRadius:4, fontSize:11, outline:'none', background:'#fff', color:'#111', minWidth:0, boxSizing:'border-box' as const }}
                      onFocus={e=>e.currentTarget.style.borderColor=themeColor}
                      onBlur={e=>e.currentTarget.style.borderColor=colSearchVals.has(i)?themeColor:'#e5e7eb'} />
                  </td>
                ))}
              </tr>
              )}
              {/* Report Summary rows — Position = Header: first, fixed with the column header */}
              {sumHead.map((sv, si) => (
                <tr key={'sumh' + si}>
                  {showCheckbox && <td style={{ background:'#fff', boxShadow:'inset 0 -1px 0 #e5e7eb' }} />}
                  {visCols.map((c: ColDef) => (
                    <td key={c.cname} style={{ padding:'7px 10px', background:'#fff', boxShadow:'inset 0 -1px 0 #e5e7eb', color: sv.__style?.color || sumColor, fontWeight: sv.__style?.bold ? 700 : 500, fontSize: rptFontSize || 13, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', fontVariantNumeric:'tabular-nums',
                      textAlign: (c.alignment as any) ?? (typeof sv[c.cname] === 'number' || c.dataType === 'numeric' ? 'right' : 'left') }}>
                      {summaryCellText(sv[c.cname], c)}
                    </td>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody style={{ background:'#fff' }}>
              {vPaddingTop > 0 && <tr style={{ height: vPaddingTop }}><td colSpan={visCols.length + (showCheckbox ? 1 : 0) + 1} /></tr>}
              {(vScrollEnabled ? virtualRows : pagedGroupedRows).map((row, _origRi) => {
                const ri = (row.__vri !== undefined ? row.__vri : _origRi) as number
                if (row.__group) {
                  const isCollapsed = collapsedGroups.has(row.groupKey)
                  const showTotInHeader = row.totalIn === 'header' || row.totalIn === 'both'
                  // Pre-compute totals for header if needed
                  const hdrTotRow: Record<string,number> = {}
                  if (showTotInHeader) {
                    visCols.forEach((c: ColDef) => {
                      if (!(c.displayToatl && (c.dataType==='numeric'||c.dataType==='character'))) return
                      hdrTotRow[c.cname] = c.noRepeat
                        ? (row.rows.length ? (evalColVal(c, row.rows[0]) || 0) : 0)
                        : row.rows.reduce((s: number, r: any) => s + (evalColVal(c, r) || 0), 0)
                    })
                  }
                  // labelIdx: where merged label cell starts (from displayCol / Show In Group)
                  const labelColIdx = visCols.findIndex((c: ColDef) => c.cname === (row.labelCol ?? row.groupColumn))
                  const labelIdx    = labelColIdx >= 0 ? labelColIdx : 0
                  // firstTotalIdx: where individual numeric total cells begin
                  const totalColIndices: number[] = showTotInHeader
                    ? visCols.map((_: ColDef, i: number) => i).filter((i: number) => hdrTotRow[visCols[i].cname] !== undefined)
                    : []
                  const firstTotalIdx = totalColIndices.length > 0 ? Math.min(...totalColIndices) : visCols.length
                  // Label cell spans from labelIdx to firstTotalIdx (exclusive)
                  const labelSpan     = Math.max(1, firstTotalIdx - labelIdx)
                  const groupColCaption = (visCols.find((c: ColDef) => c.cname === row.groupColumn)?.caption || row.groupColumn || '').toUpperCase()
                  const displayVal    = formatValue(row.groupValue, visCols[labelIdx] ?? visCols[0])
                  const showCount     = row.showCount === 'header' || row.showCount === 'both' || !row.showCount
                  const grpBg = row.level===0 ? '#f8f9fa' : '#edf2fb'
                  return (
                    <tr key={`g-${ri}`} style={{ background: row.level===0?'linear-gradient(90deg,#f8f9fa,#fff)':'linear-gradient(90deg,#edf2fb,#f9fbfe)', borderTop:row.level===0?'2px solid #dee2e6':'1px solid #e9ecef', cursor:'pointer' }} onClick={()=>toggleGroup(row.groupKey)}>
                      {showCheckbox && <td style={{ padding:'10px 6px', borderBottom:'1px solid #e0e0e0', background:grpBg, textAlign:'center', position:frozen>0?'sticky':'static', left:0, zIndex:5 }} />}
                      {/* Empty individual cells BEFORE labelIdx — no arrow, just spacer */}
                      {visCols.slice(0, labelIdx).map((c: ColDef, ii: number) => {
                        const ci = ii
                        const leftOff = visCols.slice(0,ci).reduce((s: number,_: ColDef,j: number)=>s+getColW(j),0)+(showCheckbox?50:0)
                        return (
                          <td key={c.cname} style={{ padding:'10px 8px', borderBottom:'1px solid #e0e0e0', borderRight:'1px solid #f0f0f0', background:grpBg, position:ci<frozen?'sticky':'static', left:ci<frozen?leftOff:0, zIndex:ci<frozen?6:1 }} />
                        )
                      })}
                      {/* Merged label cell */}
                      <td colSpan={labelSpan}
                        style={{ padding:`9px 14px 9px ${14+row.level*24}px`, fontWeight:row.level===0?700:600, fontSize:13, borderBottom:'1px solid #e0e0e0', borderRight:'1px solid #f0f0f0', borderLeft:row.level===0?`4px solid ${themeColor}`:'4px solid #aaa', color:'#1a1a1a', background:grpBg, position:labelIdx<frozen?'sticky':'static', left:labelIdx<frozen?visCols.slice(0,labelIdx).reduce((s: number,_: ColDef,j: number)=>s+getColW(j),0)+(showCheckbox?50:0):0, zIndex:labelIdx<frozen?6:1 }}>
                        <span style={{ fontSize:11, color:row.level===0?themeColor:'#888', marginRight:7 }}>{isCollapsed?'▶':'▼'}</span>
                        <span style={{ fontSize:row.level===0?11:10, fontWeight:700, color:'#9ca3af', marginRight:4, letterSpacing:'.03em' }}>{groupColCaption}:</span>
                        <span style={{ textTransform:'uppercase', fontSize:row.level===0?13:12 }}>{displayVal}</span>
                        {showCount && <>{' '}<span style={{ color:'#888', fontWeight:400 }}>({row.rows.length})</span></>}
                      </td>
                      {/* Numeric total cells (right side, from firstTotalIdx) */}
                      {visCols.slice(firstTotalIdx).map((c: ColDef, ii: number) => {
                        const ci = firstTotalIdx + ii
                        const leftOff = visCols.slice(0,ci).reduce((s: number,_: ColDef,j: number)=>s+getColW(j),0)+(showCheckbox?50:0)
                        const val = hdrTotRow[c.cname]
                        return (
                          <td key={c.cname} style={{ padding:'9px 10px', fontWeight:row.level===0?700:600, fontSize:13, borderBottom:'1px solid #e0e0e0', borderRight:'1px solid #f0f0f0', textAlign:'right', background:grpBg, position:ci<frozen?'sticky':'static', left:ci<frozen?leftOff:0, zIndex:ci<frozen?6:1, boxShadow:ci===frozen-1?'4px 0 8px rgba(0,0,0,.08)':'none' }}>
                            {val!==undefined ? <span style={{ color:themeColor }}>{formatValue(val,{...c,dataType:'numeric' as const})}</span> : ''}
                          </td>
                        )
                      })}
                    </tr>
                  )
                }
                if (row.__groupTotal) {
                  const totRow: Record<string,number> = {}
                  visCols.forEach((c: ColDef) => {
                    if (!(c.displayToatl && (c.dataType==='numeric'||c.dataType==='character'))) return
                    if (c.noRepeat) {
                      // noRepeat column — same value across all rows, show first-row value not sum
                      const firstVal = row.rows.length ? (evalColVal(c, row.rows[0]) || 0) : 0
                      totRow[c.cname] = firstVal
                    } else {
                      totRow[c.cname] = row.rows.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0),0)
                    }
                  })
                  const footerLabelIdx = row.footerCol
                    ? visCols.findIndex((c: ColDef) => c.cname === row.footerCol)
                    : 0
                  const labelIdx = footerLabelIdx >= 0 ? footerLabelIdx : 0
                  const showCountInFooter = (row.showCount === 'footer' || row.showCount === 'both' || !row.showCount)
                  const showTotInFooter = (row.totalIn === 'footer' || row.totalIn === 'both' || !row.totalIn)
                  const skipSubtotalRow = row.totalIn === 'header'
                  const footerLabel = row.footerName
                    ? row.footerName
                        .replace('{count}', showCountInFooter ? String(row.rows.length) : '')
                        .replace(/\{([^}]+)\}/g, (_: string, col: string) => {
                          if (col === row.groupColumn) return row.groupValue ?? ''
                          const firstRow = row.rows?.[0]
                          return firstRow ? (firstRow[col] ?? '') : ''
                        })
                        .trim()
                    : showCountInFooter
                      ? `Subtotal (${row.rows.length})`
                      : 'Subtotal'

                  // Extra footer rows renderer (shared)
                  // Build sums from ALL report columns (including hidden) so formulas can reference
                  // hidden numeric columns like totrecval even when not shown in visCols.
                  const colSumsBase: Record<string,number> = {}
                  const allReportCols: ColDef[] = report?.column ?? []
                  allReportCols.forEach((c: ColDef) => {
                    if (c.dataType !== 'numeric') return
                    colSumsBase[c.cname] = c.noRepeat
                      ? (row.rows.length ? (parseNum(row.rows[0][c.cname]) || 0) : 0)
                      : row.rows.reduce((s:number,r:any)=>s+(parseNum(r[c.cname])||0),0)
                  })
                  visCols.forEach((c: ColDef) => {
                    if (c.dataType !== 'numeric') return
                    colSumsBase[c.cname] = c.noRepeat
                      ? (row.rows.length ? (evalColVal(c, row.rows[0]) || 0) : 0)
                      : row.rows.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0),0)
                  })
                  const count = row.rows.length

                  // Accumulate previous rows' results so et1col, et2col… are in scope
                  const prevResults: Record<string, number>[] = []

                  const extraRows = row.extraFooter ? (row.extraFooterRows ?? []).map((efr: ExtraFooterRow) => {
                    // Build scope: base col sums + count + et1col…etNcol from previous rows
                    const scope: Record<string, number> = { ...colSumsBase, count }
                    prevResults.forEach((prev, pi) => {
                      Object.entries(prev).forEach(([col, val]) => {
                        scope[`et${pi + 1}${col}`] = val
                      })
                    })

                    const evalFormula = (formula: string): number | null => {
                      try {
                        const keys = Object.keys(scope)
                        const vals = Object.values(scope)
                        // eslint-disable-next-line no-new-func
                        const res = new Function(...keys, `"use strict"; return (${formula})`)(...vals)
                        return typeof res === 'number' && isFinite(res) ? res : null
                      } catch { return null }
                    }

                    const captionColIdx = efr.captionCol ? visCols.findIndex((c: ColDef) => c.cname === efr.captionCol) : 0
                    const capIdx = captionColIdx >= 0 ? captionColIdx : 0
                    const efrVals: Record<string, number> = {}
                    ;(efr.items ?? []).forEach((it: ExtraFooterItem) => {
                      if (it.column && it.formula) {
                        const v = evalFormula(it.formula)
                        if (v !== null) efrVals[it.column] = v
                      }
                    })

                    // Store this row's results for subsequent rows
                    prevResults.push(efrVals)

                    return (
                      <tr key={efr.id} style={{ background: themeColor + '0d', fontWeight: 600, fontSize: 12, borderTop: '1px dashed ' + themeColor + '44' }}>
                        {showCheckbox && <td style={{ borderBottom: '1px solid #e0e0e0', background: 'transparent', position:frozen>0?'sticky':'static', left:0, zIndex:5 }} />}
                        {visCols.map((c: ColDef, ci: number) => {
                          const val = efrVals[c.cname]
                          const colDef = visCols.find((x: ColDef) => x.cname === c.cname)
                          const leftOff = visCols.slice(0,ci).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0)
                          return (
                            <td key={c.cname} style={{ padding: '4px 10px', textAlign: ci === capIdx ? 'left' : (c.alignment as any ?? (c.dataType==='numeric'?'right':'left')), borderBottom: '1px solid #e0e0e0', background: 'transparent', position:ci<frozen?'sticky':'static', left:ci<frozen?leftOff:0, zIndex:ci<frozen?5:1 }}>
                              {ci === capIdx
                                ? <span style={{ color: themeColor, fontStyle: 'italic' }}>{efr.caption}</span>
                                : val !== undefined
                                  ? <span style={{ color: themeColor }}>{formatValue(val, {...(colDef ?? c), dataType:'numeric' as const})}</span>
                                  : ''
                              }
                            </td>
                          )
                        })}
                      </tr>
                    )
                  }) : []

                  return (
                    <React.Fragment key={`gt-${ri}`}>
                      {!skipSubtotalRow && (
                        <tr style={{ fontWeight:700, fontSize:12 }}>
                          {showCheckbox && <td style={{ borderBottom:'1px solid #e0e0e0', background:'transparent', position:frozen>0?'sticky':'static', left:0, zIndex:5 }} />}
                          {visCols.map((c: ColDef, ci: number) => {
                            const leftOff = visCols.slice(0,ci).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0)
                            return (
                            <td key={c.cname} style={{ padding:'5px 10px', textAlign: c.alignment as any ?? (c.dataType==='numeric'?'right':'left'), borderBottom:'1px solid #e0e0e0', borderRight:'1px solid #f0f0f0', background:'transparent', position:ci<frozen?'sticky':'static', left:ci<frozen?leftOff:0, zIndex:ci<frozen?5:1, boxShadow:ci===frozen-1?'4px 0 8px rgba(0,0,0,.08)':'none' }}>
                              {ci === labelIdx
                                ? <span style={{ color:'var(--css-primary,#106ebe)', fontWeight:700 }}>{footerLabel}</span>
                                : showTotInFooter && totRow[c.cname] !== undefined
                                  ? <span style={{ color:'var(--css-primary,#106ebe)', fontWeight:700 }}>{formatValue(totRow[c.cname], {...c, dataType:'numeric' as const})}</span>
                                  : ''
                              }
                            </td>
                            )
                          })}
                        </tr>
                      )}
                      {extraRows}
                    </React.Fragment>
                  )
                }
                // Data row
                const origIdx = row.__originalIndex ?? ri
                const isSel = selectedRows.has(origIdx)
                const bgRow = isSel ? '#eef3ff'
                  : altRows ? ((stripeOf[ri] ?? ri) % 2 === 1 ? 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #ffffff)' : '#fff')
                  : origIdx%2===0?'#fff':'#fafafa'
                return (
                  <React.Fragment key={ri}>
                  <tr style={{ background: bgRow, cursor: onRowSelect ? 'pointer' : undefined }}
                    onClick={() => onRowSelect?.(row)}
                    onMouseEnter={e=>{ if(!isSel)(e.currentTarget as HTMLElement).style.background='#f3f6fb' }}
                    onMouseLeave={e=>{ if(!isSel)(e.currentTarget as HTMLElement).style.background=bgRow }}>
                    {showCheckbox && (
                      <td style={{ padding:'0 6px', textAlign:'center', borderBottom:'1px solid #f0f0f0', borderRight:'1px solid #f3f4f6', background:'inherit', width:50, position:frozen>0?'sticky':'static', left:0, zIndex:5 }}>
                        <CssChk checked={isSel} onChange={v=>{setSelectedRows(p=>{const s=new Set(p);v?s.add(origIdx):s.delete(origIdx);return s})}} color={themeColor} />
                      </td>
                    )}
                    {visCols.map((c,ci) => {
                      // Skip this cell if it's covered by a rowSpan from a previous row
                      if (row.__skipCols?.has(c.cname)) return null
                      const rowSpanVal = row.__rowSpan?.[c.cname] ?? 1
                      // Evaluate colexpression if present (e.g. "billvalue - dramount")
                      const rawVal = c.colexpression?.trim() ? evalColVal(c, row) : row[c.cname]
                      const val       = formatValue(rawVal, c)
                      const condSt    = evalCondFmt(c, row)
                      const isNumNeg  = (c.dataType==='numeric'||c.dataType==='character') && parseNum(row[c.cname])<0
                      const isCellSel = selectedCells.has(`${origIdx}:${ci}`)
                      const leftOff   = visCols.slice(0,ci).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0)
                      // Column-level base styles from designer (colorPick + fontPick)
                      const colColor  = c.colorPick && c.colorPick !== '#000000' ? c.colorPick : undefined
                      const colFontW  = c.fontPick?.includes('bold')   ? 'bold'   : undefined
                      const colFontSt = c.fontPick?.includes('italic') ? 'italic' : undefined
                      const baseColor  = condSt.color ?? colColor ?? (isNumNeg ? '#ca0c45' : '#323130')
                      const baseBg     = condSt.backgroundColor ?? 'inherit'
                      const baseFontW  = condSt.fontWeight ?? colFontW
                      const baseFontSt = condSt.fontStyle  ?? colFontSt
                      const styleOverride = colStyleOverrides[c.cname] ?? {}
                      // stacked values below the main value (each formatted like its own column)
                      // Split by (stackSep): "A~B~C" → A, with B and C stacked below (before any stacked columns)
                      const splitParts = c.stackSep && val !== null && val !== undefined && String(val).includes(c.stackSep)
                        ? String(val).split(c.stackSep).map(t => t.trim()) : null
                      const mainVal = splitParts ? splitParts[0] : val
                      // Click on a stacked value: a split part runs THIS column's link / action (row.splitValue,
                      // row.splitIndex tell which part); a stacked column runs ITS OWN column's link / action.
                      const hasLink   = !!(c.colLink?.lname && onLinkClick)
                      const colClickable = (cd?: ColDef) => !!cd && (!!(cd.colLink?.lname && onLinkClick) || !!cd.colAction)
                      const clickCol = (cd: ColDef, r: any) => {
                        if (isDragging) return
                        if (onCellClick?.(cd.cname, r, true)) return
                        if (cd.colAction) { runAction(cd.colAction, r); return }
                        if (cd.colLink?.lname && onLinkClick) handleCellLink(cd, r, origIdx)
                      }
                      const splitVals = (splitParts ?? []).map((t, pi) => ({ t, pi })).slice(1).filter(x => x.t !== '').map(({ t, pi }) => ({ text: t,
                        click: colClickable(c) ? () => clickCol(c, { ...row, splitValue: t, splitIndex: pi }) : undefined,
                        plain: () => onCellClick?.(c.cname, { ...row, splitValue: t, splitIndex: pi }, false),
                        style: { color: '#374151', fontWeight: 400, fontStyle: 'normal', ...(c.stackInline ? {} : { paddingLeft: '2ch' }) } as React.CSSProperties }))   // Split by: 2-space indent
                      // each in its own column's style: Color, Font Style (bold / italic) and conditional formatting
                      const stackColVals = (c.stackCols ?? []).map(sc => {
                        const sd = colByName.get(sc); const v = row[sc]
                        const text = sd ? formatValue(v, sd) : (v ?? '')
                        const cf: any = sd ? evalCondFmt(sd, row) : {}
                        const ownColor = sd?.colorPick && sd.colorPick !== '#000000' ? sd.colorPick : undefined
                        const hostRow = { ...row, __stackedIn: c.cname }
                        return { text, click: sd && colClickable(sd) ? () => clickCol(sd, hostRow) : undefined, plain: () => onCellClick?.(sc, hostRow, false), style: {
                          color:           cf.color ?? ownColor ?? '#374151',
                          fontWeight:      cf.fontWeight ?? (sd?.fontPick?.includes('bold') ? 'bold' : 400),
                          fontStyle:       cf.fontStyle ?? (sd?.fontPick?.includes('italic') ? 'italic' : 'normal'),
                          backgroundColor: cf.backgroundColor,
                          ...(cf.fontSize ? { fontSize: cf.fontSize } : {}), ...(cf.textDecoration ? { textDecoration: cf.textDecoration } : {}),
                        } as React.CSSProperties, cf, cap: '' }   // captions: card view only
                      }).filter(x => x.text !== null && x.text !== undefined && String(x.text) !== '')
                      const stackVals: { text: any; style: React.CSSProperties; click?: () => void; plain?: () => void; cap?: string }[] = [...splitVals, ...stackColVals]
                      const mainRow = splitParts ? { ...row, splitValue: splitParts[0], splitIndex: 0 } : row
                      const mainClick = stackVals.length && colClickable(c) ? () => clickCol(c, mainRow) : undefined
                      const mainPlain = stackVals.length && splitParts ? () => onCellClick?.(c.cname, mainRow, false) : undefined
                      const display: React.ReactNode = stackVals.length
                        ? <span style={{ display: 'inline-flex', flexDirection: c.stackInline ? 'row' : 'column', ...(c.stackInline ? { flexWrap: 'wrap', columnGap: 8, alignItems: 'baseline' } : {}), lineHeight: 1.3, verticalAlign: 'middle', maxWidth: '100%', textAlign: 'inherit', padding: '2px 0' }}>
                            <span onClick={mainClick ? (e => { e.stopPropagation(); mainClick() }) : mainPlain ? (e => { e.stopPropagation(); mainPlain() }) : undefined}
                              style={{ overflow: 'hidden', textOverflow: 'ellipsis', ...(mainClick ? { cursor: 'pointer' } : {}), ...(hasLink ? { textDecoration: 'underline' } : {}) }}>{mainVal}</span>
                            {stackVals.map((sv, si) => <span key={si}
                              onClick={e => { e.stopPropagation(); if (sv.click) sv.click(); else sv.plain?.() }}
                              title={sv.click ? 'Click' : undefined}
                              style={{ fontSize: '0.9em', overflow: 'hidden', textOverflow: 'ellipsis', ...sv.style,
                                ...(sv.click ? { cursor: 'pointer', color: (sv as any).cf?.color ?? themeColor, textDecoration: (sv as any).cf?.color ? ((sv as any).cf?.textDecoration ?? 'none') : 'underline' } : {}),
                                ...(sv.style.backgroundColor ? { padding: '0 3px', borderRadius: 3, alignSelf: 'flex-start' } : {}) }}>{sv.cap ? <span style={{ color: '#9ca3af', fontWeight: 400, fontStyle: 'normal', textDecoration: 'none' }}>{sv.cap}: </span> : null}{sv.text}</span>)}
                          </span>
                        : val
                      const isClickable = hasLink || !!c.colAction
                      return (
                        <td key={c.cname}
                          rowSpan={rowSpanVal > 1 ? rowSpanVal : undefined}
                          data-cell-r={origIdx}
                          data-cell-c={ci}
                          onClick={() => onCellClick?.(c.cname, row, false)}
                          onMouseDown={(e)=>{
                            e.stopPropagation()
                            const _key = `${origIdx}:${ci}`
                            if (e.ctrlKey || e.metaKey) {
                              // Ctrl/Cmd+click: toggle cell, no drag
                              dragOrigin.current = null
                              selStartRef.current = null
                              setSelectedCells(prev => { const s=new Set(prev); s.has(_key)?s.delete(_key):s.add(_key); return s })
                            } else {
                              dragOrigin.current = { x: e.clientX, y: e.clientY }
                              selStartRef.current = { r: origIdx, c: ci }
                              setSelectedCells(new Set([_key]))
                            }
                            setSelectedRows(new Set())
                          }}
                          style={{
                            padding: c.dataType === 'image' && rowSpanVal > 1 ? '0' : '3px 10px 3px 12px',
                            textAlign: c.alignment as any ?? (c.dataType==='numeric'?'right':'left'),
                            borderBottom: '1px solid #e2e8f0', borderRight: '1px solid #e8edf2',
                            height: c.dataType === 'image' && rowSpanVal > 1 ? undefined : rowH+'px',
                            maxWidth: getColW(ci),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            // chr(9) tabs are kept (white-space: pre keeps one line like nowrap, but doesn't collapse tabs)
                            whiteSpace: c.dataType === 'image' ? 'normal' : (String(rawVal ?? '').includes('\t') || (c.stackCols ?? []).some(sc => String(row[sc] ?? '').includes('\t')) ? 'pre' : 'nowrap'),
                            tabSize: '13em' as any,   // same tab stops as the card view → columns line up
                            fontVariantNumeric: 'tabular-nums',   // equal-width digits → amounts padded with figure spaces (chr(8199)) line up
                            verticalAlign: c.dataType === 'image' && rowSpanVal > 1 ? 'top' : 'middle',
                            color:          condSt.color ?? (hasLink ? themeColor : baseColor),   // conditional color wins over the link color
                            background:     baseBg,
                            fontWeight:     baseFontW,
                            fontStyle:      baseFontSt,
                            textDecoration: hasLink && !stackVals.length ? 'underline' : condSt.textDecoration,
                            fontSize:       condSt.fontSize,
                            paddingLeft:    condSt.paddingLeft,
                            cursor: 'default',
                            boxShadow: isCellSel
                              ? `inset 0 0 0 2px ${themeColor}`
                              : ci === frozen-1 ? '3px 0 6px rgba(0,0,0,.07)' : 'none',
                            position:  ci < frozen ? 'sticky' : 'relative',
                            left:      ci < frozen ? leftOff : 0,
                            zIndex:    ci < frozen ? 4 : (isCellSel ? 3 : 1),
                            ...styleOverride,
                          }}>
                          {/* Corner triangle indicator — click to open tooltip */}
                          {((c.expression !== null && c.expression !== undefined) || c.toolTip) && (
                            <span
                              onClick={e => {
                                e.stopPropagation()
                                const rect = (e.currentTarget as HTMLElement).closest('td')!.getBoundingClientRect()
                                openTooltip(c, row, rect.right + 6, rect.top)
                              }}
                              style={{ position:'absolute', top:0, right:0, width:0, height:0, borderStyle:'solid', borderWidth:'0 8px 8px 0', borderColor:`transparent ${themeColor} transparent transparent`, cursor:'pointer', pointerEvents:'all' }}
                              title="Show tooltip"
                            />
                          )}
                          {c.dataType === 'image' && row[c.cname]
                            ? <img
                                src={String(row[c.cname])}
                                alt=""
                                style={{
                                  height: rowSpanVal > 1 ? '100%' : `${rowH - 4}px`,
                                  width: '100%',
                                  objectFit: 'contain',
                                  objectPosition: 'top center',
                                  display: 'block',
                                  cursor: 'zoom-in',
                                }}
                                onClick={e => {
                                  e.stopPropagation()
                                  const src = String(row[c.cname])
                                  const overlay = document.createElement('div')
                                  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.82);z-index:99999;display:flex;align-items:center;justify-content:center;cursor:zoom-out'
                                  const img = document.createElement('img')
                                  img.src = src
                                  img.style.cssText = 'max-width:90vw;max-height:90vh;object-fit:contain;border-radius:6px;box-shadow:0 8px 40px rgba(0,0,0,.6)'
                                  overlay.appendChild(img)
                                  overlay.addEventListener('click', () => document.body.removeChild(overlay))
                                  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { document.body.removeChild(overlay); document.removeEventListener('keydown', esc) } })
                                  document.body.appendChild(overlay)
                                }}
                                onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                              />
                            : c.editableCell && c.cellEditMode === 'select'
                              ? <SelectCell
                                  initialValue={String(rawVal ?? '')}
                                  themeColor={themeColor}
                                  alignment={c.alignment as string}
                                  listType={c.cellListType ?? 'list'} sql={c.cellSql} list={c.cellList}
                                  app={app ?? ''}
                                  values={{ ...(svc?.variables ?? {}), ...appliedParams, ...row }}
                                  onLabel={lbl => { const m = cellLabelsRef.current.get(origIdx) ?? {}; m[c.cname] = lbl; cellLabelsRef.current.set(origIdx, m) }}
                                  onEnter={(newVal, lbl) => {
                                    // edits of this row are kept, so later actions of the row see them too
                                    const updatedRow = editedRowFor(row, origIdx, c.cname, newVal, lbl)
                                    if (c.cellEnterAction) runAction(c.cellEnterAction, updatedRow)
                                  }}
                                />
                            : c.editableCell
                              ? <EditableCell
                                  initialValue={String(rawVal ?? '')}
                                  themeColor={themeColor}
                                  dataType={c.dataType}
                                  alignment={c.alignment as string}
                                  decimal={c.decimal}
                                  onEnter={(newVal, lbl) => {
                                    // edits of this row are kept, so later actions of the row see them too
                                    const updatedRow = editedRowFor(row, origIdx, c.cname, newVal, lbl)
                                    if (c.cellEnterAction) runAction(c.cellEnterAction, updatedRow)
                                  }}
                                />
                              : isClickable && !stackVals.length
                                ? <span
                                    onClick={e => {
                                      if (isDragging) return
                                      if ((e.target as HTMLElement).closest('[data-tooltip-trigger]')) return
                                      e.stopPropagation()
                                      if (onCellClick?.(c.cname, row, true)) return
                                      if (c.colAction) { runAction(c.colAction, row); return }
                                      if (hasLink) handleCellLink(c, row, origIdx)
                                    }}
                                    style={{ cursor:'pointer', display:'inline' }}>
                                    {display}
                                  </span>
                                : display}
                        </td>
                      )
                    })}
                  </tr>

                  {/* DrillDown expanded panel — shown below the clicked row */}
                  {drillDown?.rowIndex === origIdx && drillDown && (
                    <tr key={`dd_${origIdx}`}>
                      <td colSpan={visCols.length + (showCheckbox ? 1 : 0)}
                        style={{ padding: 0, borderBottom: '2px solid #7c3aed20' }}>
                        <DrillDownPanel info={drillDown.info} onClose={() => setDrillDown(null)} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              )
              })}
              {vPaddingBottom > 0 && <tr style={{ height: vPaddingBottom }}><td colSpan={visCols.length + (showCheckbox ? 1 : 0) + 1} /></tr>}
            </tbody>
            {/* Grand total */}
            {((report.grandTotal && Object.keys(totals).length>0) || sumFoot.length > 0) && (
              <tfoot style={{ position:'sticky', bottom:0, zIndex:10, background:'#fff', boxShadow:'0 -2px 6px rgba(0,0,0,.08)' }}>
                {/* the whole footer (Total + Report Summary rows) stays fixed at the bottom while the rows scroll */}
                {report.grandTotal && Object.keys(totals).length>0 && <tr style={{ background: 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #fff)', fontWeight:700 }}>
                  {showCheckbox && <td style={{ borderTop:'none', boxShadow:'inset 0 2px 0 color-mix(in srgb, var(--css-primary,#106ebe) 27%, #fff)', padding:'7px 6px', background: 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #fff)' }} />}
                  {visCols.map((c,ci) => (
                    <td key={c.cname} style={{ padding:'7px 10px', background: 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #fff)', textAlign: c.alignment as any ?? (c.dataType==='numeric'?'right':'left'), borderTop:'none', boxShadow:'inset 0 2px 0 color-mix(in srgb, var(--css-primary,#106ebe) 27%, #fff)', color: rptHeaderBg || 'var(--css-primary,#106ebe)', fontWeight:700, fontSize:13 }}>
                      {ci===0?'Total':totals[c.cname]!==undefined?formatValue(totals[c.cname],{...c,dataType:'numeric' as const}):''}
                    </td>
                  ))}
                </tr>}
                {/* Report Summary rows */}
                {sumFoot.map((sv, si) => (
                  <tr key={'sum' + si} style={{ background:'#fff' }}>
                    {showCheckbox && <td style={{ borderTop:'none', boxShadow:'inset 0 1px 0 #e5e7eb', background:'#fff' }} />}
                    {visCols.map((c: ColDef) => (
                      <td key={c.cname} style={{ padding:'7px 10px', background:'#fff', borderTop:'none', boxShadow:'inset 0 1px 0 #e5e7eb', color: sv.__style?.color || sumColor, fontWeight: sv.__style?.bold ? 700 : 500, fontSize: rptFontSize || 13, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', fontVariantNumeric:'tabular-nums',
                        textAlign: (c.alignment as any) ?? (typeof sv[c.cname] === 'number' || c.dataType === 'numeric' ? 'right' : 'left') }}>
                        {summaryCellText(sv[c.cname], c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
        )}
        {/* View Switch = One By One (Default View Table): every Pivot / Chart below the table, same scroll */}
        {!oboNoTable && oboEl}
      </div>

      {/* One By One with Default View Pivot / Chart: no table — only the Pivots / Charts */}
      {oboNoTable && <div style={{ flex:1, overflow:'auto', position:'relative' }}>{oboEl}</div>}

      {/* ── Pagination Bar — below the table; in the Pivot / Chart view below the pivot (after the panel) ── */}
      {!pivotPanelOpen && paginationEl}

      {/* ── Status Bar ───────────────────────────────────────────────────────── */}
      {!pivotPanelOpen && <div style={{ background:'#f3f2f1', borderTop:'1px solid #d1d1d1', padding:'5px 20px', display:'flex', gap:24, alignItems:'center', fontSize:12, color:'#323130', flexShrink:0 }}>
        {stats ? (
          <>
            {/* Cell position: Column Name · Row N */}
            {selectedCells.size >= 1 ? (() => {
              const keys = Array.from(selectedCells)
              const [r0, c0] = keys[0].split(':').map(Number)
              const col = visCols[c0]
              if (selectedCells.size === 1) {
                return <span style={{ color:'#6b7280', marginRight: 8 }}>
                  <strong>{col?.caption || col?.cname}</strong> · Row {r0 + 1}
                </span>
              }
              // Multi-cell: show range
              const rows = keys.map(k => +k.split(':')[0])
              const cols = keys.map(k => +k.split(':')[1])
              const r1=Math.min(...rows), r2=Math.max(...rows)
              const c1=Math.min(...cols), c2=Math.max(...cols)
              const colStart = visCols[c1]?.caption || visCols[c1]?.cname
              const colEnd   = visCols[c2]?.caption || visCols[c2]?.cname
              return <span style={{ color:'#6b7280', marginRight: 8 }}>
                <strong>{c1===c2 ? colStart : `${colStart} → ${colEnd}`}</strong> · Rows {r1+1}–{r2+1}
              </span>
            })() : null}
            {stats.average!==undefined && <span style={{ fontWeight:600 }}>Average: <span style={{ color:themeColor }}>{stats.average.toLocaleString('en-IN',{maximumFractionDigits:2})}</span></span>}
            <span style={{ fontWeight:600 }}>Count: <span style={{ color:themeColor }}>{stats.count}</span></span>
            {stats.sum!==undefined && <span style={{ fontWeight:600 }}>Sum: <span style={{ color:themeColor }}>{stats.sum.toLocaleString('en-IN',{maximumFractionDigits:2})}</span></span>}
          </>
        ) : (
          <>
            <span>Showing <strong>{usePagination && !eachPageCall ? Math.min(pageSize, filteredData.length - (currentPage-1)*pageSize) : filteredData.length}</strong> of <strong>{filteredData.length}</strong></span>
            {showCheckbox && selectedRows.size>0 && <span style={{ color:themeColor, fontWeight:600 }}>({selectedRows.size} selected)</span>}
            {totalFilterCount>0 && <span style={{ color:themeColor, fontWeight:600 }}>{totalFilterCount} filter(s) active</span>}
            {frozen>0 && <span style={{ color:themeColor, fontWeight:600 }}>{frozen} column(s) frozen</span>}
            {Object.keys(totals).length>0 && (
              <span style={{ color:'#0747bd', fontWeight:600 }}>
                {Object.entries(totals).map(([k,v])=>{ const col=visCols.find(c=>c.cname===k); return `${col?.caption||k}: ${v.toLocaleString('en-IN',{minimumFractionDigits:col?.colDecimal??0,maximumFractionDigits:col?.colDecimal??2,useGrouping:col?.applyComma!==false})}` }).join('  ·  ')}
              </span>
            )}
            <div style={{ flex:1 }} />
            <span style={{ color:'#a19f9d', fontFamily:'monospace' }}>{report?.rname}</span>
          </>
        )}
      </div>}

      {/* ── Column visibility modal ───────────────────────────────────────────── */}
      {colVisOpen && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.3)', zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center' }} onClick={()=>setColVisOpen(false)}>
          <div style={{ background:'#fff', borderRadius:8, width:320, maxHeight:'70vh', overflow:'hidden', boxShadow:'0 8px 32px rgba(0,0,0,.18)', display:'flex', flexDirection:'column' }} onClick={e=>e.stopPropagation()}>
            <div style={{ padding:'12px 16px', borderBottom:'1px solid #e5e7eb', fontWeight:700, fontSize:14, color:'#111' }}>Column Visibility</div>
            <div style={{ flex:1, overflowY:'auto', padding:'8px 0' }}>
              {allCols.map((c,i) => {
                const realIdx = i
                return (
                  <div key={c.cname} onClick={()=>setHiddenCols(p=>{const s=new Set(p);s.has(realIdx)?s.delete(realIdx):s.add(realIdx);return s})}
                    style={{ padding:'7px 16px', display:'flex', alignItems:'center', gap:10, cursor:'pointer', fontSize:13, color:'#374151' }}
                    onMouseEnter={e=>(e.currentTarget as HTMLElement).style.background='#f9fafb'}
                    onMouseLeave={e=>(e.currentTarget as HTMLElement).style.background='transparent'}>
                    <div style={{ width:14, height:14, borderRadius:3, border:`2px solid ${!hiddenCols.has(realIdx)?themeColor:'#d1d5db'}`, background:!hiddenCols.has(realIdx)?themeColor:'#fff', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                      {!hiddenCols.has(realIdx)&&<svg width="8" height="6" viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                    {c.caption||c.cname}
                  </div>
                )
              })}
            </div>
            <div style={{ padding:'10px 16px', borderTop:'1px solid #e5e7eb', display:'flex', gap:8 }}>
              <button onClick={()=>setHiddenCols(new Set())} style={{ flex:1, padding:'7px 0', borderRadius:5, border:'none', background:'#0747bd', color:'#fff', cursor:'pointer', fontSize:12, fontWeight:600 }}>Show All</button>
              <button onClick={()=>setColVisOpen(false)} style={{ flex:1, padding:'7px 0', borderRadius:5, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:12 }}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Dynamic Group Panel ───────────────────────────────────────────────── */}
      {groupPanelOpen ? (() => {
        const activeGroups: GroupDef[] = dynGroups ?? (report?.groups ?? [])
        const setGroups = (g: GroupDef[]) => { setDynGroups(g); setCollapsedGroups(new Set()) }
        const addGroup = (cname: string) => {
          if (!cname || activeGroups.find(g => g.groupName === cname)) return
          setGroups([...activeGroups, { groupName: cname }])
        }
        const removeGroup = (idx: number) => setGroups(activeGroups.filter((_,i) => i !== idx))
        const moveUp   = (idx: number) => { if (idx===0) return; const a=[...activeGroups]; [a[idx-1],a[idx]]=[a[idx],a[idx-1]]; setGroups(a) }
        const moveDown = (idx: number) => { if (idx===activeGroups.length-1) return; const a=[...activeGroups]; [a[idx],a[idx+1]]=[a[idx+1],a[idx]]; setGroups(a) }
        return (
          <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.3)', zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center' }} onClick={()=>setGroupPanelOpen(false)}>
            <div style={{ background:'#fff', borderRadius:8, width:400, maxHeight:'75vh', overflow:'hidden', boxShadow:'0 8px 32px rgba(0,0,0,.18)', display:'flex', flexDirection:'column' }} onClick={e=>e.stopPropagation()}>
              {/* Header */}
              <div style={{ padding:'12px 16px', borderBottom:'1px solid #e5e7eb', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                <span style={{ fontWeight:700, fontSize:14, color:'#111' }}>Dynamic Grouping</span>
                {dynGroups && <button onClick={() => { setDynGroups(null); setCollapsedGroups(new Set()) }} style={{ fontSize:11, color:'#ca0c45', background:'none', border:'none', cursor:'pointer' }}>Reset to default</button>}
              </div>

              {/* Active groups */}
              <div style={{ padding:'10px 14px', borderBottom:'1px solid #f3f4f6' }}>
                <div style={{ fontSize:11, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.04em', marginBottom:6 }}>Active Groups ({activeGroups.length})</div>
                {activeGroups.length === 0
                  ? <div style={{ fontSize:12, color:'#9ca3af', padding:'6px 0' }}>No groups — click a column below to add</div>
                  : activeGroups.map((g, idx) => {
                    const col = allCols.find(c => c.cname === g.groupName)
                    return (
                      <div key={g.groupName+idx} style={{ display:'flex', alignItems:'center', gap:6, padding:'5px 8px', marginBottom:4, background:'#f3f6ff', borderRadius:5, border:'1px solid #dde6fb' }}>
                        <span style={{ fontSize:11, fontWeight:700, color:themeColor, minWidth:18, textAlign:'center' }}>{idx+1}</span>
                        <span style={{ flex:1, fontSize:13, color:'#374151', fontWeight:500 }}>{col?.caption || g.groupName}</span>
                        <button onClick={() => moveUp(idx)} disabled={idx===0}
                          style={{ background:'none', border:'none', cursor: idx===0?'not-allowed':'pointer', color: idx===0?'#d1d5db':themeColor, fontSize:12, padding:'0 3px' }}>▲</button>
                        <button onClick={() => moveDown(idx)} disabled={idx===activeGroups.length-1}
                          style={{ background:'none', border:'none', cursor: idx===activeGroups.length-1?'not-allowed':'pointer', color: idx===activeGroups.length-1?'#d1d5db':themeColor, fontSize:12, padding:'0 3px' }}>▼</button>
                        <button onClick={() => removeGroup(idx)}
                          style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:13, padding:'0 3px' }}
                          onMouseEnter={e=>e.currentTarget.style.color='#ca0c45'} onMouseLeave={e=>e.currentTarget.style.color='#9ca3af'}>✕</button>
                      </div>
                    )
                  })}
              </div>

              {/* Column list to add */}
              <div style={{ flex:1, overflowY:'auto', padding:'10px 14px' }}>
                <div style={{ fontSize:11, fontWeight:700, color:'#9ca3af', textTransform:'uppercase', letterSpacing:'.04em', marginBottom:6 }}>Available Columns</div>
                {allCols.filter(c => !activeGroups.find(g => g.groupName === c.cname)).map(c => (
                  <div key={c.cname} onClick={() => addGroup(c.cname)}
                    style={{ padding:'6px 10px', display:'flex', alignItems:'center', gap:8, cursor:'pointer', borderRadius:4, fontSize:13, color:'#374151', marginBottom:2 }}
                    onMouseEnter={e=>{(e.currentTarget as HTMLElement).style.background='#f3f6ff';(e.currentTarget as HTMLElement).style.color=themeColor}}
                    onMouseLeave={e=>{(e.currentTarget as HTMLElement).style.background='transparent';(e.currentTarget as HTMLElement).style.color='#374151'}}>
                    <span style={{ fontSize:12, color:'#9ca3af' }}>+</span>
                    {c.caption || c.cname}
                    <span style={{ fontSize:10, color:'#d1d5db', marginLeft:'auto' }}>{c.cname}</span>
                  </div>
                ))}
              </div>

              {/* Footer */}
              <div style={{ padding:'10px 16px', borderTop:'1px solid #e5e7eb', display:'flex', gap:8 }}>
                <button onClick={() => setGroups([])} style={{ padding:'7px 14px', borderRadius:5, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:12, color:'#374151' }}>Clear All</button>
                <div style={{ flex:1 }} />
                <button onClick={() => setGroupPanelOpen(false)} style={{ padding:'7px 20px', borderRadius:5, border:'none', background:themeColor, color:'#fff', cursor:'pointer', fontSize:12, fontWeight:600 }}>Apply</button>
              </div>
            </div>
          </div>
        )
      })() : null}

      {/* ── Pivot / Chart Panel ────────────────────────────────────────────── */}
      {pivotPanelOpen ? pvPanel(curCfg, false) : null}
      {pivotPanelOpen && paginationEl}

      {/* ── Per-column Excel filter popup ──────────────────────────────────────── */}
      {filterPopup && createPortal(
        <ColFilterPopup
          col={visCols[filterPopup.colIdx]} colIdx={filterPopup.colIdx}
          data={rows} colFilters={colFilters} numFilters={numFilters} dateFilters={dateFilters}
          pos={filterPopup.pos} onClose={()=>setFilterPopup(null)}
          onApplyCol={applyColFilter} onApplyNum={applyNumFilter} onApplyDate={applyDateFilter}
        />,
        document.body
      )}

      {/* ── Column Options popup ──────────────────────────────────────────────── */}
      {colMenu ? (() => {
        const ci = colMenu.col
        const c  = visCols[ci]
        const canSort   = c?.allowSort   !== false
        const canFilter = c?.allowFilter !== false
        const isSortedAsc  = sortCol===ci && sortDir==='asc'
        const isSortedDesc = sortCol===ci && sortDir==='desc'
        const menuItem = (icon: string, label: string, active: boolean, disabled: boolean, onClick: ()=>void) => (
          <div onClick={disabled ? undefined : () => { onClick(); setColMenu(null) }}
            style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 16px', cursor: disabled?'not-allowed':'pointer', opacity: disabled?0.4:1, color: active?themeColor:'#374151', background:'transparent' }}
            onMouseEnter={e => { if(!disabled)(e.currentTarget as HTMLElement).style.background='#f3f6ff' }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background='transparent' }}>
            <span style={{ fontSize:14, width:18, textAlign:'center', flexShrink:0 }}>{icon}</span>
            <span style={{ fontSize:13, fontWeight: active?600:400 }}>{label}</span>
          </div>
        )
        return (
          <>
            <div style={{ position:'fixed', inset:0, zIndex:1099 }} onClick={() => setColMenu(null)} />
            <div style={{ position:'fixed', left: Math.min(colMenu.x, window.innerWidth-220), top: colMenu.y, width:220, background:'#fff', borderRadius:8, boxShadow:'0 8px 28px rgba(0,0,0,.18)', zIndex:1100, overflow:'hidden', border:'1px solid #e5e7eb' }}>
              <div style={{ padding:'10px 16px 8px', borderBottom:'1px solid #f3f4f6', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                <span style={{ fontSize:13, fontWeight:700, color:'#111' }}>Column Options</span>
                <span onClick={()=>setColMenu(null)} style={{ cursor:'pointer', color:'#9ca3af', fontSize:16 }}>✕</span>
              </div>
              {menuItem('▲', 'Sort Ascending',  isSortedAsc,  !canSort,   () => { setSortCol(ci); setSortDir('asc')  })}
              {menuItem('▼', 'Sort Descending', isSortedDesc, !canSort,   () => { setSortCol(ci); setSortDir('desc') })}
              {(isSortedAsc || isSortedDesc) && menuItem('✕', 'Clear Sort', false, false, () => { setSortCol(null); setSortDir(null) })}
              <div style={{ borderTop:'1px solid #f3f4f6', margin:'2px 0' }} />
              {menuItem('☰', 'Filter', colFilters.has(ci)||numFilters.has(ci)||dateFilters.has(ci), !canFilter, () => {
                setColMenu(null)
                setFilterPopup({ colIdx: ci, pos: { top: colMenu.y + 8, left: colMenu.x } })
              })}
              <div style={{ borderTop:'1px solid #f3f4f6', margin:'2px 0' }} />
              {menuItem('📌', 'Freeze up to here', ci < frozen, false, () => setFrozen(ci + 1))}
              {menuItem('📌', 'Unfreeze All',       frozen > 0,  frozen===0, () => setFrozen(0))}
            </div>
          </>
        )
      })() : null}

      {/* ── Global Tooltip ───────────────────────────────────────────────────── */}
      {activeTooltip && (
        <ResizableTooltip
          content    ={tooltipContent}
          tableData  ={tooltipTableData}
          tableTitle ={tooltipTableTitle}
          themeColor ={themeColor}
          initWidth  ={460}
          initHeight ={300}
          externalVisible
          externalPos={{ x: Math.min(activeTooltip.x, window.innerWidth - 470), y: Math.min(activeTooltip.y, window.innerHeight - 310) }}
          onClose    ={() => setActiveTooltip(null)}
          isLoading  ={!tooltipFetched}
        >
          {null}
        </ResizableTooltip>
      )}
      {/* ── Action Progress Overlay ──────────────────────────────────────────── */}
      {actionProgress && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:99998, display:'flex', alignItems:'center', justifyContent:'center' }}>
          <div style={{ background:'#fff', borderRadius:12, boxShadow:'0 16px 48px rgba(0,0,0,.25)', width:380, overflow:'hidden', fontFamily:"'Outfit',sans-serif" }}>
            {/* Header */}
            <div style={{ background:themeColor, padding:'14px 20px', display:'flex', alignItems:'center', gap:10 }}>
              <svg width="20" height="20" viewBox="0 0 24 24" style={{ animation:'csspin .8s linear infinite', flexShrink:0 }}>
                <circle cx="12" cy="12" r="10" fill="none" stroke="rgba(255,255,255,.3)" strokeWidth="3"/>
                <path d="M12 2a10 10 0 0 1 10 10" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round"/>
              </svg>
              <span style={{ color:'#fff', fontWeight:700, fontSize:14 }}>Running Action…</span>
              <span style={{ color:'rgba(255,255,255,.7)', fontSize:12, marginLeft:'auto' }}>
                {actionProgress.current} / {actionProgress.total}
              </span>
            </div>

            {/* Command progress bar */}
            <div style={{ height:4, background:'#e5e7eb' }}>
              <div style={{
                height:'100%', background:themeColor,
                width:`${Math.round((actionProgress.current / Math.max(actionProgress.total,1)) * 100)}%`,
                transition:'width .25s ease',
              }}/>
            </div>

            <div style={{ padding:'14px 20px 18px' }}>
              {/* Current step */}
              <div style={{ fontSize:11, color:'#9ca3af', fontWeight:600, textTransform:'uppercase', letterSpacing:'0.05em', marginBottom:4 }}>Current Step</div>
              <div style={{ fontSize:13, color:'#374151', fontWeight:500, marginBottom: actionProgress.rowTotal ? 14 : 0 }}>
                {actionProgress.label}
              </div>

              {/* Row sub-progress — shown only during POST with multiple rows */}
              {actionProgress.rowTotal != null && actionProgress.rowTotal > 1 && (
                <>
                  <div style={{ display:'flex', justifyContent:'space-between', marginBottom:6 }}>
                    <span style={{ fontSize:11, color:'#9ca3af', fontWeight:600, textTransform:'uppercase', letterSpacing:'0.05em' }}>Records</span>
                    <span style={{ fontSize:12, color:themeColor, fontWeight:700 }}>
                      {actionProgress.rowCurrent} / {actionProgress.rowTotal}
                    </span>
                  </div>
                  {/* Row progress bar */}
                  <div style={{ height:8, background:'#e5e7eb', borderRadius:4, overflow:'hidden' }}>
                    <div style={{
                      height:'100%', borderRadius:4,
                      background:`linear-gradient(90deg, ${themeColor}, ${themeColor}cc)`,
                      width:`${Math.round(((actionProgress.rowCurrent ?? 0) / Math.max(actionProgress.rowTotal,1)) * 100)}%`,
                      transition:'width .15s ease',
                    }}/>
                  </div>
                  <div style={{ marginTop:6, fontSize:11, color:'#9ca3af', textAlign:'right' }}>
                    {Math.round(((actionProgress.rowCurrent ?? 0) / Math.max(actionProgress.rowTotal,1)) * 100)}% complete
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Toast message ────────────────────────────────────────────────────── */}
      {toastMsg && (
        <div style={{ position:'fixed', top:24, right:24, minWidth:260, maxWidth:380, background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, boxShadow:'0 8px 24px rgba(0,0,0,.15)', zIndex:99999, overflow:'hidden' }}>
          <div style={{ background:themeColor, padding:'8px 14px', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <span style={{ color:'#fff', fontWeight:600, fontSize:13 }}>{toastMsg.title}</span>
            <span onClick={() => setToastMsg(null)} style={{ color:'rgba(255,255,255,.8)', cursor:'pointer', fontSize:15, lineHeight:1 }}>✕</span>
          </div>
          <div style={{ padding:'12px 14px', fontSize:13, color:'#374151', lineHeight:1.5, whiteSpace:'pre-line' }}>{toastMsg.body}</div>
        </div>
      )}

      {report?.print && (
        <style>{`@media print{
          .css-report-no-print{display:none!important}
          .css-report-table-wrap{overflow:visible!important;max-height:none!important}
          table{page-break-inside:auto}
          tr{page-break-inside:avoid;page-break-after:auto}
        }`}</style>
      )}
      {/* ── Screen print PDF (report action printPdf) ─────────────────────────── */}
      {pdfView && createPortal(
        <div onClick={closePdfView} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:99999, display:'flex', alignItems:'center', justifyContent:'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ width: pdfView.full ? '100vw' : pdfView.width ? Math.min(pdfView.width, window.innerWidth - 24) : 'min(1100px, 96vw)', height: pdfView.full ? '100vh' : pdfView.height ? Math.min(pdfView.height, window.innerHeight - 24) : '90vh',
            background:'#fff', borderRadius: pdfView.full ? 0 : 10, overflow:'hidden', display:'flex', flexDirection:'column', boxShadow:'0 20px 60px rgba(0,0,0,.3)' }}>
            <div onDoubleClick={() => setPdfView(v => v ? { ...v, full: !v.full } : v)} style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 14px', background: themeColor, color:'#fff', flexShrink:0, userSelect:'none' }}>
              <span style={{ fontWeight:700, fontSize:14, flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>🖨 {pdfView.title}</span>
              <button onClick={() => setPdfView(v => v ? { ...v, full: !v.full } : v)} title={pdfView.full ? 'Exit full screen' : 'Full screen'}
                style={{ border:'none', background:'rgba(255,255,255,.2)', color:'#fff', borderRadius:5, width:28, height:28, cursor:'pointer', fontSize:15 }}>{pdfView.full ? '🗗' : '⛶'}</button>
              <button onClick={closePdfView} style={{ border:'none', background:'rgba(255,255,255,.2)', color:'#fff', borderRadius:5, width:28, height:28, cursor:'pointer', fontSize:16 }}>✕</button>
            </div>
            {pdfView.url
              ? <iframe src={`${pdfView.url}#navpanes=0&view=FitH`} title="Print PDF" style={{ flex:1, border:'none', width:'100%' }} />
              : <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', color: pdfView.err ? '#b91c1c' : '#6b7280', fontSize:14, padding:20, textAlign:'center' }}>
                  {pdfView.err ? `Print failed: ${pdfView.err}` : 'Preparing print…'}
                </div>}
          </div>
        </div>, document.body)}
      {/* ── Print Preview (iframe modal) ─────────────────────────────────────── */}
      {printHtml && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.6)', zIndex:99998, display:'flex', flexDirection:'column' }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'8px 16px', background:'#1a1a2e', color:'#fff', flexShrink:0 }}>
            <span style={{ fontWeight:700, fontSize:15 }}>🖨 Print Preview</span>
            <div style={{ display:'flex', gap:8 }}>
              <button onClick={() => { const ifr = document.getElementById('print-ifr') as HTMLIFrameElement; ifr?.contentWindow?.print() }}
                style={{ padding:'7px 18px', background:themeColor, color:'#fff', border:'none', borderRadius:5, fontWeight:700, cursor:'pointer', fontSize:13 }}>
                🖨 Print
              </button>
              <button onClick={() => {
                  const blob = new Blob([printHtml!], { type:'text/html;charset=utf-8' })
                  const url  = URL.createObjectURL(blob)
                  const tab  = window.open(url, '_blank')
                  // Revoke after the new tab has had time to load
                  if (tab) setTimeout(() => URL.revokeObjectURL(url), 10000)
                  else URL.revokeObjectURL(url)
                }}
                style={{ padding:'7px 14px', background:'#7c3aed', color:'#fff', border:'none', borderRadius:5, fontWeight:700, cursor:'pointer', fontSize:13 }}>
                ⧉ New Tab
              </button>
              <button onClick={() => {
                  const blob = new Blob([printHtml!], { type:'text/html;charset=utf-8' })
                  const url  = URL.createObjectURL(blob)
                  const a    = document.createElement('a')
                  a.href = url
                  a.download = `${report?.rcaption ?? report?.rname ?? 'report'}_${new Date().toISOString().slice(0,10)}.html`
                  a.click(); URL.revokeObjectURL(url)
                }}
                style={{ padding:'7px 14px', background:'#059669', color:'#fff', border:'none', borderRadius:5, fontWeight:700, cursor:'pointer', fontSize:13 }}>
                ⬇ HTML
              </button>
              <button onClick={() => setPrintHtml(null)}
                style={{ padding:'7px 14px', background:'#6b7280', color:'#fff', border:'none', borderRadius:5, fontWeight:700, cursor:'pointer', fontSize:13 }}>
                ✕ Close
              </button>
            </div>
          </div>
          <iframe id="print-ifr" srcDoc={printHtml}
            style={{ flex:1, border:'none', background:'#fff' }} title="Print Preview" />
        </div>
      )}

      {paramModalOpen && (
        <ParamModal params={visibleParams} values={paramValues}
          onChange={(k,v)=>safeSetParamValues(p=>({...p,[k]:v}))}
          onApply={() => handleApply()}
          onCancel={()=>{ setParamModalOpen(false); if(!executed) safeSetParamValues(initParams()) }}
          cols={(report.paramColumn || 1) as 1|2|3|4}
          appVars={svc?.variables ?? {}} fedNames={fedNames}
        />
      )}
    </div>
  )
}

// ── Public export — guards against undefined report (tab restore / race condition) ──
export default function ReportViewer(props: {
  report: ReportData | null | undefined
  onLinkClick?: (info: LinkClickInfo) => void
  refreshSignal?: number
  autoRun?: boolean
  onBack?: () => void
  onCaptionChange?: (caption: string) => void
  onRowSelect?: (row: any) => void
  onCellClick?: (cname: string, row: any, isLink?: boolean) => boolean | void
  feedParams?: Record<string, any>
  feedSignal?: number
  external?: boolean
}) {
  // Param captions may hold application variables: {io_caption} → its value (resolved once here,
  // so the header, Filters popup, summary and pivot bar all show the same text)
  const svc = useAppService()
  const vars: Record<string, any> = (svc as any)?.variables ?? {}
  const pd: any[] = Array.isArray((props.report as any)?.paramData) ? (props.report as any).paramData : []
  const resolveCap = (cap: any) => String(cap ?? '').replace(/\{(\w+)\}/g, (m: string, k: string) => {
    const v = vars[k] ?? vars[k.toLowerCase()] ?? vars[k.toUpperCase()]
    return v !== undefined && v !== null ? String(v) : m
  })
  const needs = pd.some(p => /\{\w+\}/.test(String(p?.paramCaption ?? '')))
  const capKey = needs ? pd.map(p => resolveCap(p?.paramCaption)).join('\u0001') : ''
  const report = useMemo(() => !needs || !props.report ? props.report
    : { ...(props.report as any), paramData: pd.map(p => ({ ...p, paramCaption: resolveCap(p?.paramCaption) })) },
    [props.report, capKey])   // eslint-disable-line react-hooks/exhaustive-deps
  if (!report) return null
  return <ReportViewerInner {...(props as any)} report={report} />
}