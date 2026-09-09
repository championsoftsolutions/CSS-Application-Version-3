// ReportViewer.tsx — css-app port of ExcelViewer architecture
// Mirrors: EnhancedExcelViewer + Header + TableHeader + TableBody + StatusBar + FilterModal
// Adapted: no antd/formily deps; uses css-app queryData/selectparam APIs

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../store/auth'
import { useAppService } from '../services/AppServiceContext'
import { dpdpService } from '../services/DPDPService'
import { queryData, selectparam, executeSQL, apiInstance, getFormData } from '../api'
import { ResizableTooltip } from '../form/components/ResizableTooltip'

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
  hidden?: boolean; colGroup?: string; colorPick?: string; fontPick?: string | null
  displayToatl?: boolean; runningTotal?: boolean
  condFormat?: CondFmtRule[]   // new full format from designer
  isManual?: boolean; colexpression?: string
  // interaction flags (new)
  allowSort?: boolean; allowFilter?: boolean; allowResize?: boolean; colAction?: string; noRepeat?: boolean; zeroOff?: boolean
  toolTip?: boolean; tooltipValue?: string; tooltipSql?: string
  // Tooltip stored by designer: expression=null→disabled, expression=string→enabled+value, colConditional=sql
  expression?: string | null; colConditional?: string | null
  editableCell?: boolean; cellEnterAction?: string; decimal?: number
  colLink?: {
    lname: string; lcolName: string; ltype: string; lstrName: string
    lcate: string; popUp: boolean; refOnClose: boolean; isdynamic: boolean
    openType?: 'Popup' | 'Tab' | 'DrillDown'
    mapFields: { lpname: string; lvalue?: string; lcol?: string }[]
  }
}
interface ParamDef {
  paramName: string; paramCaption: string; paramDataType: string
  paramModeOfEntry: 'Input' | 'Select' | 'MutiSelect'
  paramDefaultValue: string; paramWith: number; paramDecimal: number
  paramHidden: boolean; paramExpression: string
  listType: 'sql' | 'list'; paramSql: string; paramList: string
}
interface ExtraFooterItem { id: string; column: string; formula: string }
interface ExtraFooterRow  { id: string; caption: string; captionCol: string; items: ExtraFooterItem[] }
interface GroupDef { groupName: string; displayCol?: string; footerName?: string; footerCol?: string; showCount?: 'header' | 'footer' | 'both'; totalIn?: 'header' | 'footer' | 'both'; extraFooter?: boolean; extraFooterRows?: ExtraFooterRow[]; noRepeat?: boolean; defaultCollapse?: boolean }
interface ReportData {
  iviewId?: number; rname: string; rcaption: string; sqlData: string
  grandTotal: boolean; rowHeight?: number
  column: ColDef[]; paramData: ParamDef[]; groups: GroupDef[]
  actions?: any[]   // ReportAction[]
  tasks?: { key: string; caption: string; type: 'Group' | 'Task'; group?: string; action?: string }[]
  title1: string; title2: string; title3: string; hiddenCBox?: boolean
  exportExcel?: boolean   // show Excel export button (default false)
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
      return n.toLocaleString('en-IN', { minimumFractionDigits: col.colDecimal ?? 0, maximumFractionDigits: col.colDecimal ?? 2 })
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
      result.push({ __groupTotal: true, level, groupKey: gKey, groupValue: gvalue, footerName: groups[level].footerName ?? '', footerCol: groups[level].footerCol ?? '', showCount, totalIn, extraFooter, extraFooterRows, rows: grows })
    })
    return result
  }
  return build(sorted)
}

// ── Excel export — UTF-8 BOM TSV saved as .xls (opens natively in Excel) ─────
// No external lib needed: Excel recognises BOM+TSV with the .xls extension.
// ── Styled print preview (matches Excel export layout) ───────────────────────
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
    return v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec })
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
      html += `<td${rsAttr}${style} class="${isNum?'dr':''}">${val}</td>`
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
          html += '<tr>' + cols.map((c,ci) => {
            if (subs[c.cname]!==undefined) return `<td class="sub-n">${fmtNum(subs[c.cname], c)}</td>`
            if (ci===0) return `<td class="sub">${row.footerName??`Subtotal (${cnt2})`}</td>`
            return '<td class="sub"></td>'
          }).join('') + '</tr>'
        }
        // Extra footer rows
        const efRows: any[] = row.extraFooterRows ?? row.__extraFooterRows ?? []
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
    if(grandTotals[c.cname]!==undefined) return `<td class="tot-n">${grandTotals[c.cname].toLocaleString('en-IN',{minimumFractionDigits:2})}</td>`
    if(!lblDone){lblDone=true;return '<td class="tot">Grand Total</td>'}
    return '<td class="tot"></td>'
  }).join('') + '</tr>'

  // Debug: find first __isDataRow with __skipCols to verify structure

  // (outer iframe modal has Print/Close — no inner buttons needed)
  html += '</table></div></body></html>'
  return html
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

async function exportExcel(data: any[], allCols: ColDef[], title: string, themeColor: string, titles: string[] = [], groupedRows?: any[], groups?: any[], allReportCols?: ColDef[]) {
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
      return d === 0 ? '#,##0' : `#,##0.${'0'.repeat(d)}`
    }
    // Format a number as string with correct decimals (for total/footer cells)
    const xlsFmt = (v: number, c: ColDef) => {
      const d = c.colDecimal ?? c.decimal ?? 2
      return v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })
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
          const extraFooterRows2: any[] = row.extraFooterRows ?? row.__extraFooterRows ?? []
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
          let lblDone = false
          cols.forEach(c => {
            if (subtotals[c.cname] !== undefined) { rv.push(xlsFmt(subtotals[c.cname], c)); rs.push(SUB_TOT_S) }
            else if (!lblDone) { rv.push(row.footerName ?? `Subtotal (${cnt2})`); rs.push(SUB_LBL_S); lblDone = true }
            else { rv.push(''); rs.push(SUB_TOT_S) }
          })
          aoa.push(rv); styles.push(rs)

          } // end subtotal row (totalIn !== header)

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

    const ws: any = XS.utils.aoa_to_sheet(aoa)
    ws['!merges'] = []
    // Apply deferred merges (group header rows) now that ws exists
    deferredMerges.forEach(m => ws['!merges'].push({ s:{r:m.s.r,c:m.s.c}, e:{r:m.e.r,c:m.e.c} }))
    aoa.forEach((row, ri) => row.forEach((_: any, ci: number) => {
      const addr = XS.utils.encode_cell({ r:ri, c:ci })
      if (!ws[addr]) ws[addr] = { t:'s', v:'' }
      ws[addr].s = styles[ri][ci]
      // Apply number format via z property for numeric data/total cells
      if (aoaRowTypes[ri] === 'data' || aoaRowTypes[ri] === 'total') {
        const c = cols[ci]
        if (c?.dataType === 'numeric') ws[addr].z = numFmtCode(c)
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
      if (type === 'total' || type === 'extra' || type === 'grpTotal') return { hpt: 22 }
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
function ParamField({ p, value, onChange, app, allValues, appVars }: {
  p: ParamDef; value: any; onChange: (v: any) => void; app: string
  allValues?: Record<string, any>
  appVars?: Record<string, any>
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

  const relevantValues = JSON.stringify(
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
      // Bind values: only include appVars that are actually referenced in the SQL
      // as :param tokens, plus the other param values. This prevents noisy session
      // flags (captcha, chat, sms, pwdchgdt etc.) from polluting the payload.
      const sqlTokens = new Set(
        (p.paramSql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(m => m.slice(1).toLowerCase())
      )
      const params: Record<string, any> = {}
      // From appVars: only add keys that appear as :tokens in the SQL
      Object.entries(appVars ?? {}).forEach(([k, v]) => {
        if (sqlTokens.has(k.toLowerCase())) {
          params[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
        }
      })
      // All current param values (always included — they take precedence)
      Object.entries(allValues ?? {}).forEach(([k, v]) => {
        params[k] = Array.isArray(v) ? v.join(',') : (v ?? '')
      })
      selectparam(app, p.paramSql, params).then(res => {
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
          if (preferred) {
            onChange(preferred.value)
          } else if (!currentValue) {
            // Only auto-select first option when field is truly empty —
            // NEVER override an existing value even if it's not found in the
            // current opts slice (e.g. 'ALL' may not be in first 100 results
            // if special-char entries like '(USE FOR COTTON)' sort before 'A').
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
        selectparam(app, p.paramSql, params2).then(res => {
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
        selectparam(app, searchSql, searchParams).then(res => {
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
  return (
    <input type={p.paramDataType === 'numeric' ? 'number' : 'text'} value={value ?? ''}
      onChange={e => onChange(e.target.value)} style={s}
      onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
      onBlur={e => e.currentTarget.style.borderColor='#d1d5db'} />
  )
}

function ParamModal({ params, values, onChange, onApply, onCancel, cols = 1, appVars }: {
  params: ParamDef[]; values: Record<string,any>
  onChange: (k:string,v:any)=>void; onApply:()=>void; onCancel:()=>void
  cols?: 1 | 2 | 3 | 4
  appVars?: Record<string, any>
}) {
  const { app } = useAuthStore()
  const visible = params.filter(p => !p.paramHidden)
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
              <label style={{ display:'block', marginBottom:5, fontSize:12, fontWeight:600, color:'#374151' }}>
                <span style={{ color:'#ca0c45', marginRight:3 }}>*</span>{p.paramCaption||p.paramName}
              </label>
              <ParamField p={p} value={values[p.paramName]} onChange={v=>onChange(p.paramName,v)} app={app!} allValues={values} appVars={appVars} />
            </div>
          ))}
        </div>

        {/* Footer */}
        <div style={{ padding:'10px 18px', borderTop:'1px solid #f3f4f6', display:'flex', justifyContent:'flex-end', gap:8, flexShrink:0, background:'#f9fafb' }}>
          <button onMouseDown={e=>e.stopPropagation()} onClick={onCancel}
            style={{ padding:'7px 22px', borderRadius:6, border:'1px solid #e5e7eb', background:'#fff', cursor:'pointer', fontSize:13, fontWeight:600, color:'#374151', fontFamily:"'Outfit',sans-serif" }}
            onMouseEnter={e=>e.currentTarget.style.background='#f3f4f6'} onMouseLeave={e=>e.currentTarget.style.background='#fff'}>Cancel</button>
          <button onMouseDown={e=>e.stopPropagation()} onClick={onApply}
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
  rowIndex?: number   // for DrillDown — which row triggered it
}

// ── Editable cell input (manual columns only) ────────────────────────────────
function EditableCell({ initialValue, onEnter, themeColor, dataType, alignment }: {
  initialValue: string
  onEnter: (val: string) => void
  themeColor: string
  dataType?: string
  alignment?: string
}) {
  const [val, setVal] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <input
      ref={inputRef}
      value={val}
      onChange={e => setVal(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); onEnter(val) }
        if (e.key === 'Escape') { setVal(initialValue); inputRef.current?.blur() }
      }}
      onClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      style={{
        width: '100%', border: 'none', outline: 'none',
        background: 'transparent', font: 'inherit', fontSize: 13,
        color: 'inherit', padding: '0 2px',
        textAlign: (alignment ?? (dataType === 'numeric' ? 'right' : 'left')) as any,
        caretColor: themeColor,
        WebkitAppearance: 'none', appearance: 'none',
        boxShadow: 'none', borderRadius: 0,
      }}
      onFocus={e => e.currentTarget.parentElement && (e.currentTarget.parentElement.style.outline = `2px solid ${themeColor}`)}
      onBlur={e => e.currentTarget.parentElement && (e.currentTarget.parentElement.style.outline = 'none')}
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
  const themeColor = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim() || (window as any).__cssAppPrimary || svc?.profile?.theme?.light?.primary || '#106ebe'
  // Solid light tint of themeColor for column headers (opaque — required for sticky to work)
  const lightenHex = (hex: string, f: number) => {
    const h = hex.replace('#',''); const r=parseInt(h.slice(0,2),16),g=parseInt(h.slice(2,4),16),b=parseInt(h.slice(4,6),16)
    return `rgb(${Math.round(r+(255-r)*f)},${Math.round(g+(255-g)*f)},${Math.round(b+(255-b)*f)})`
  }
  const thHdr  = lightenHex(themeColor, 0.88)   // very light solid tint for header bg
  const thHdr2 = lightenHex(themeColor, 0.75)   // slightly darker for frozen cols
  // Safe read — report may be undefined despite types (race condition / tab restore)
  const rowH = Number((report as any)?.rowHeight ?? 28) || 28
  const storageKey = `css_rpt_params_${(report as any)?.rname ?? (report as any)?.iviewId ?? 'default'}`

  const initParams = useCallback((skipStorage = false) => {
    // Helper: evaluate a paramExpression string against app variables.
    const evalExpr = (expr: string): any => {
      if (!expr?.trim()) return undefined
      try {
        const vars = svc?.variables ?? {}
        const keys = Object.keys(vars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
        const vals = keys.map(k => vars[k])
        // eslint-disable-next-line no-new-func
        const result = new Function(...keys, `"use strict"; try { return (${expr}) } catch(e) { return undefined }`)(...vals)
        return result !== undefined && result !== null ? String(result) : undefined
      } catch { return undefined }
    }

    // Restore from last session — skipped for drilldown (autoRun) so injected defaults win
    if (!skipStorage) {
      try {
        const saved = localStorage.getItem(storageKey)
        if (saved) {
          const parsed = JSON.parse(saved) as Record<string, any>
          const ok = (report?.paramData ?? []).every(pd => parsed[pd.paramName] !== undefined)
          if (ok) return parsed
        }
      } catch {}
    }
    // Fall back to expression → then defaultValue → then date
    const p: Record<string,any> = {}
    ;(report?.paramData ?? []).forEach(pd => {
      const exprVal = pd.paramExpression?.trim()
        ? evalExpr(pd.paramExpression)
        : undefined
      p[pd.paramName] = exprVal ?? pd.paramDefaultValue ?? ''
      if (!p[pd.paramName] && pd.paramDataType === 'date') {
        const n = new Date(); p[pd.paramName] = `${String(n.getDate()).padStart(2,'0')}/${String(n.getMonth()+1).padStart(2,'0')}/${n.getFullYear()}`
      }
    })
    return p
  }, [report?.paramData, storageKey, svc?.variables])
  const [paramValues,    setParamValues]    = useState<Record<string,any>>(() => initParams(autoRun))
  const [appliedParams,  setAppliedParams]  = useState<Record<string,any>>({})
  const [paramModalOpen, setParamModalOpen] = useState(false)

  // ── Data state ──
  const [rows,     setRows]     = useState<any[]>([])
  // Live snapshot of the inputs printReport() needs — refreshed every render so
  // reportHtml() (called from action scripts) always sees the current data.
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

  // ── Column visibility modal ──
  const [colVisOpen, setColVisOpen] = useState(false)
  const [groupPanelOpen, setGroupPanelOpen] = useState(false)
  const [toastMsg, setToastMsg] = useState<{title:string; body:string} | null>(null)
  const [actionProgress, setActionProgress] = useState<{label:string; current:number; total:number; rowCurrent?:number; rowTotal?:number} | null>(null)
  const [printHtml, setPrintHtml] = useState<string | null>(null)

  // ── Export format ──

  // ── Run report ──
  const runReport = useCallback(async (params: Record<string,any>, page = 1) => {
    if (!app || !report.sqlData?.trim()) return
    setRunning(true); setError(null)
    try {
      const p: Record<string,any> = {}
      Object.entries(params).forEach(([k,v]) => {
        if (typeof v==='string' && /^\d{2}\/\d{2}\/\d{4}$/.test(v)) { const [d,m,y]=v.split('/'); p[k]=`${y}-${m}-${d}` }
        else p[k] = Array.isArray(v) ? v.join(',') : v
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
        setParamValues(prev => ({ ...prev, [paramName]: value }))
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
          return printReport(a.data, a.cols, report, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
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
          const full = printReport(a.data, a.cols, report, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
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
            ? Object.assign(Object.create({ valueOf() { return v }, toString() { return String(v) } }), { value: v, label: String(v ?? '') })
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
          post:'Post', refresh:'Refresh', plugin:'Plugin',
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
              const lval = mf.lvalue ?? ''
              linkParams[mf.lpname] = String(lval).replace(/\{(\w+)\}/g, (_: string, key: string) =>
                liveParams[key] !== undefined     ? String(liveParams[key])
                : appliedParams[key] !== undefined ? String(appliedParams[key])
                : svc?.variables?.[key] !== undefined ? String(svc.variables[key])
                : `{${key}}`
              )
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
      // Replace all {token} placeholders
      return lvalue.replace(/\{(\w+)\}/g, (_: string, key: string) =>
        appliedParams[key] !== undefined
          ? String(appliedParams[key])
          : svc?.variables?.[key] !== undefined
            ? String(svc.variables[key])
            : `{${key}}`
      )
    }

    const params: Record<string, any> = {}
    ;(link.mapFields ?? []).forEach(mf => {
      if (!mf.lpname) return
      params[mf.lpname] = resolveVal(mf.lvalue ?? '', mf.lcol)
    })

    const openType = link.openType ?? (link.popUp ? 'Popup' : 'Tab')
    const info: LinkClickInfo = { ltype: link.ltype, name: targetName, lcate: link.lcate, openType, popUp: openType === 'Popup', refOnClose: link.refOnClose, params, rowIndex }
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

  const handleApply = () => {
    try { localStorage.setItem(storageKey, JSON.stringify(paramValues)) } catch {}
    const newParams = { ...paramValues }
    setAppliedParams(newParams)
    setParamModalOpen(false)
    setCurrentPage(1)
    // 1. Fire OnParameterDone actions first (may hide columns, set styles, modify params)
    // 2. runReport receives the FINAL params (including any setParamValue changes)
    executeActions('OnParameterDone', newParams).then((finalParams) => {
      runReport(finalParams, 1)
    })
  }

  const visibleParams = (report?.paramData ?? []).filter(p => !p.paramHidden)
  useEffect(() => {
    if (external) return   // params arrive via feedParams/feedSignal — wait for the master
    if (autoRun) {
      // Merge feedParams into report params — match case-insensitively against paramName
      const base = initParams(true)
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
      setParamModalOpen(true)
    } else {
      // All params hidden — initialise appliedParams so refresh/action commands use correct values
      const p = initParams()
      setParamValues(p)
      setAppliedParams(p)
      runReport(p, 1)
    }
  }, [])

  // ── Run with params pushed in from a master screen (Screen → Report relation) ──
  useEffect(() => {
    if (!feedSignal) return
    const p = { ...initParams(true), ...(feedParams || {}) }
    setParamValues(p); setAppliedParams(p)
    runReport(p, 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedSignal])

  // ── Filter + Sort data pipeline ──
  const filteredData = useMemo(() => {
    return rows.filter(row => {
      if (globalSearch.trim()) { if (!visCols.some((c) => String(row[c.cname]??'').toLowerCase().includes(globalSearch.toLowerCase()))) return false }
      for (const [ci, allowed] of colFilters) { const col=visCols[ci]; if (col && !allowed.has(String(row[col.cname]??''))) return false }
      for (const [ci, q] of colSearchVals) { if (!q) continue; const col=visCols[ci]; if (!col) continue; const v=String(row[col.cname]??'').toLowerCase(); if (!v.includes(q.toLowerCase())) return false }
      for (const [ci, f] of numFilters) { const col=visCols[ci]; if (col) { const n=parseNum(row[col.cname]); if (f.min!==undefined&&n<f.min) return false; if (f.max!==undefined&&n>f.max) return false } }
      for (const [ci, f] of dateFilters) { const col=visCols[ci]; if (col) { const d=new Date(row[col.cname]); if (!isNaN(d.getTime())) { if (f.from&&d<f.from) return false; if (f.to&&d>f.to) return false } } }
      return true
    })
  }, [rows, globalSearch, colFilters, numFilters, dateFilters, colSearchVals, visCols])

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
  const ROW_H    = 34   // estimated row height px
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
    ? visibleParams.map(p => `${p.paramCaption||p.paramName} :- ${appliedParams[p.paramName]??''}`).join('  ')
    : null

  const totalFilterCount = colFilters.size + numFilters.size + dateFilters.size

  // ── Styles ──
  const headerBg = themeColor
  const btnS: React.CSSProperties = { padding:'6px 14px', background:'rgba(255,255,255,.2)', color:'white', border:'1px solid rgba(255,255,255,.3)', borderRadius:4, fontSize:13, fontWeight:600, cursor:'pointer', whiteSpace:'nowrap', fontFamily:"'Outfit',sans-serif" }
  const DIVIDER = '1px solid rgba(255,255,255,.25)'
  const FREEZE_BORDER = '2px solid ' + themeColor + '88'
  const thS = (i: number): React.CSSProperties => ({
    padding:'8px 10px', fontWeight:700, fontSize:12, color: themeColor,
    background: i < frozen ? thHdr2 : thHdr,
    borderBottom:'2px solid ' + themeColor + '66',
    borderRight: i === frozen-1 ? FREEZE_BORDER : DIVIDER,
    whiteSpace:'nowrap', cursor:'pointer', userSelect:'none',
    position: i < frozen ? 'sticky' : 'relative',
    left: i < frozen ? visCols.slice(0,i).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0) : 'auto',
    zIndex: i < frozen ? 12 : 2, minWidth: getColW(i), width: getColW(i), maxWidth: getColW(i),
    boxShadow: i===frozen-1 ? '4px 0 8px rgba(0,0,0,.18)' : 'none',
  })

  return (
    <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', background:'#fff', fontFamily:"'Outfit',sans-serif", position:'relative' }}>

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
        <div style={{ display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
          {hasGroups && (() => {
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
                isAllCollapsed={isAllCollapsed}
                maxLevel={maxLevel}
                onCollapse={collapseLevel}
                onExpand={expandLevel}
                btnS={btnS}
              />
            )
          })()}
          {report?.autoFitColumn !== false && <button style={btnS} onClick={autoFitAll} title="Auto-fit all columns">📏</button>}
          {hasFilters && <button style={btnS} onClick={clearAllFilters}>🔄 Clear Filters</button>}
          {/* Show Column — toggle column visibility panel */}
          {report?.showColumn && (
            <button style={{ ...btnS, background: colVisOpen ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.2)' }}
              onClick={() => setColVisOpen(v=>!v)} title="Show/Hide Columns">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              Columns
            </button>
          )}
          {report?.grouping && (
          <button style={{ ...btnS, background: groupPanelOpen ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.2)' }}
            onClick={() => setGroupPanelOpen(v=>!v)} title="Dynamic Grouping">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><line x1="21" y1="10" x2="3" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
            Group{dynGroups && dynGroups.length > 0 ? ` (${dynGroups.length})` : ''}
          </button>
          )}
          {visibleParams.length>0 && <button style={btnS} onClick={() => { setParamValues({...appliedParams}); setParamModalOpen(true) }}>🔍 Filters</button>}
          <button style={btnS} onClick={() => { setCurrentPage(1); runReport(appliedParams, 1) }}>↺ Refresh</button>
          {/* Export Excel — downloads .xls (UTF-8 BOM TSV, opens in Excel natively) */}
          {report?.exportExcel && (
            <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }}
              onClick={() => {
                dpdpService.logExport(report?.rname ?? 'report', 'Excel', sortedData.length)
                exportExcel(
                sortedData, visCols,
                report?.rcaption ?? report?.rname ?? 'Report',
                themeColor,
                [
                  report?.rcaption ?? report?.rname ?? '',
                  ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!)),
                ].filter(Boolean) as string[],
                  annotatedRows,
                  groups,
                  report?.column
              )}}
              title="Export to Excel (.xls)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
              Excel
            </button>
          )}
          {report?.print && (
            <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }}
              onClick={() => { const h = printReport(sortedData, visCols, report, themeColor, annotatedRows, groups, resolveStr, report?.column); if(h) setPrintHtml(h) }}
              title="Print report">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:5 }}><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
              🖨 Print
            </button>
          )}
        </div>
      </div>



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
                nodes.push(
                  <button key={t.key} style={taskBtnS} onClick={() => runAction(t.action)}
                    onMouseEnter={e=>{e.currentTarget.style.background='#eef3ff';e.currentTarget.style.borderColor=themeColor;e.currentTarget.style.color=themeColor}}
                    onMouseLeave={e=>{e.currentTarget.style.background='#fff';e.currentTarget.style.borderColor='#d1d5db';e.currentTarget.style.color='#374151'}}>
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
            {/* Search All Records — left */}
            <div style={{ position:'relative', width:220 }}>
              <svg style={{ position:'absolute', left:7, top:'50%', transform:'translateY(-50%)', pointerEvents:'none' }} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input value={globalSearch} onChange={e=>setGlobalSearch(e.target.value)} placeholder="Search All Records"
                style={{ width:'100%', padding:'4px 8px 4px 26px', border:'1px solid #d1d5db', borderRadius:5, fontSize:12, outline:'none', background:'#fff', color:'#111', boxSizing:'border-box' as const }}
                onFocus={e=>e.currentTarget.style.borderColor=themeColor} onBlur={e=>e.currentTarget.style.borderColor='#d1d5db'} />
            </div>
            <div style={{ flex:1 }} />
            {/* Task buttons — right */}
            {nodes}
          </div>
        )
      })()}

      {/* Filter summary (param values only) */}
      {filterSummary && (
        <div style={{ padding:'4px 12px', background:'#f9fafb', borderBottom:'1px solid #e5e7eb', flexShrink:0 }}>
          <span style={{ fontSize:11, color:'#6b7280' }}>{filterSummary}</span>
        </div>
      )}

      {error && <div style={{ margin:'4px 12px', padding:'7px 12px', borderRadius:5, background:'#fff5f5', border:'1px solid #fca5a5', color:'#ca0c45', fontSize:12, fontFamily:'monospace', flexShrink:0 }}>⚠ {error}</div>}

      {/* ── Grid ─────────────────────────────────────────────────────────────── */}
      <div ref={scrollContainerRef} style={{ flex:1, overflow:'auto', position:'relative' }}>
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
        ) : (
          <table style={{ borderCollapse:'collapse', fontSize:13, tableLayout:'fixed' }}>
            <thead style={{ position:'sticky', top:0, zIndex:11, background:thHdr }}>
              {/* Merge group header */}
              {/* Group header row — non-grouped cols get rowSpan=2 and show caption inline */}
              {hasColGroups && (() => { grpRendered.clear(); return (
                <tr>
                  {showCheckbox && <th rowSpan={2} style={{ width:50, minWidth:50, padding:'8px 6px', background:thHdr2, borderRight:'1px solid '+themeColor+'44', textAlign:'center', verticalAlign:'middle', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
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
                              {fIcon && <span style={{ fontSize:9, color:themeColor }}>●</span>}
                              <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===ci?null:{col:ci,x:r.left,y:r.bottom+4})}}
                                style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color:themeColor, fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700 }}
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
              )})()}
              {/* Caption row — skip non-grouped cols (already rendered with rowSpan=2) and checkbox */}
              <tr>
                {!hasColGroups && showCheckbox && (
                  <th style={{ width:50, minWidth:50, padding:'8px 6px', background:thHdr, borderBottom:'2px solid '+themeColor+'66', borderRight:'1px solid '+themeColor+'33', textAlign:'center', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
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
                    <th key={c.cname} style={{ ...thS(i), cursor:'default' }}>
                      <div style={{ display:'flex', alignItems:'center', gap:3, position:'relative', paddingRight:22 }}>
                        <span style={{ overflow:'hidden', textOverflow:'ellipsis', flex:1, cursor: canSort?'pointer':'default' }}
                          onClick={() => canSort && handleSort(i)}>
                          {c.caption||c.cname}
                        </span>
                        {canSort && isSorted && <span style={{ fontSize:10, color:themeColor }}>{sortDir==='asc'?'↑':'↓'}</span>}
                        {fIcon && <span style={{ fontSize:9, color:themeColor }}>●</span>}
                        <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===i?null:{col:i,x:r.left,y:r.bottom+4})}}
                          style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color: colMenu?.col===i?themeColor:themeColor+'aa', fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700 }}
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
              {/* Column search row */}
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
                                ? <span style={{ color:themeColor, fontWeight:700 }}>{footerLabel}</span>
                                : showTotInFooter && totRow[c.cname] !== undefined
                                  ? <span style={{ color:themeColor, fontWeight:700 }}>{formatValue(totRow[c.cname], {...c, dataType:'numeric' as const})}</span>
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
                const bgRow = isSel?'#eef3ff':origIdx%2===0?'#fff':'#fafafa'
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
                      const display   = val
                      const hasLink   = !!(c.colLink?.lname && onLinkClick)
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
                            borderBottom: '1px solid #e8e8e8', borderRight: '1px solid #f0f0f0',
                            height: c.dataType === 'image' && rowSpanVal > 1 ? undefined : rowH+'px',
                            maxWidth: getColW(ci),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: c.dataType === 'image' ? 'normal' : 'nowrap',
                            verticalAlign: c.dataType === 'image' && rowSpanVal > 1 ? 'top' : 'middle',
                            color:          hasLink ? themeColor : baseColor,
                            background:     baseBg,
                            fontWeight:     baseFontW,
                            fontStyle:      baseFontSt,
                            textDecoration: hasLink ? 'underline' : condSt.textDecoration,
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
                            : c.editableCell
                              ? <EditableCell
                                  initialValue={String(rawVal ?? '')}
                                  themeColor={themeColor}
                                  dataType={c.dataType}
                                  alignment={c.alignment as string}
                                  onEnter={newVal => {
                                    const updatedRow = { ...row, [c.cname]: newVal }
                                    if (c.cellEnterAction) runAction(c.cellEnterAction, updatedRow)
                                  }}
                                />
                              : isClickable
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
            {report.grandTotal && Object.keys(totals).length>0 && (
              <tfoot>
                <tr style={{ background:thHdr, fontWeight:700, position:'sticky', bottom:0 }}>
                  {showCheckbox && <td style={{ borderTop:`2px solid ${themeColor}`, padding:'7px 6px', background:thHdr }} />}
                  {visCols.map((c,ci) => (
                    <td key={c.cname} style={{ padding:'7px 10px', textAlign: c.alignment as any ?? (c.dataType==='numeric'?'right':'left'), borderTop:`2px solid ${themeColor}`, color:themeColor, fontWeight:700, fontSize:13 }}>
                      {ci===0?'Total':totals[c.cname]!==undefined?formatValue(totals[c.cname],{...c,dataType:'numeric' as const}):''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        )}
      </div>

      {/* ── Pagination Bar ───────────────────────────────────────────────────── */}
      {usePagination && executed && (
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
      )}

      {/* ── Status Bar ───────────────────────────────────────────────────────── */}
      <div style={{ background:'#f3f2f1', borderTop:'1px solid #d1d1d1', padding:'5px 20px', display:'flex', gap:24, alignItems:'center', fontSize:12, color:'#323130', flexShrink:0 }}>
        {stats ? (
          <>
            {/* Cell position: Column Name · Row N */}
            {selectedCells.size >= 1 && (() => {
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
            })()}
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
                {Object.entries(totals).map(([k,v])=>{ const col=visCols.find(c=>c.cname===k); return `${col?.caption||k}: ${v.toLocaleString('en-IN',{minimumFractionDigits:col?.colDecimal??0,maximumFractionDigits:col?.colDecimal??2})}` }).join('  ·  ')}
              </span>
            )}
            <div style={{ flex:1 }} />
            <span style={{ color:'#a19f9d', fontFamily:'monospace' }}>{report?.rname}</span>
          </>
        )}
      </div>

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
      {groupPanelOpen && (() => {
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
      })()}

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
      {colMenu && (() => {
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
      })()}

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
          onChange={(k,v)=>setParamValues(p=>({...p,[k]:v}))}
          onApply={handleApply}
          onCancel={()=>{ setParamModalOpen(false); if(!executed) setParamValues(initParams()) }}
          cols={(report.paramColumn || 1) as 1|2|3|4}
          appVars={svc?.variables ?? {}}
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
  if (!props.report) return null
  return <ReportViewerInner {...(props as any)} report={props.report} />
}