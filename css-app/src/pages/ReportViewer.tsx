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
import ColumnFilterPopup, { type ColFilter, makeEmptyFilter, FunnelIcon, isFilterActive, applyColFilter as applyModeFilter, compareFormatted } from '../form/components/ColumnFilterPopup'
import { EXPR_BUILTINS, rewriteIfExpr } from '../form/service/FormService'

// ── Types ─────────────────────────────────────────────────────────────────────
// Conditional format rule — matches GroupCondFmt from designer
interface CondFmtRule {
  id?: string; condition: string
  foreColor: string; backColor: string
  fontSize: number; bold: boolean; italic: boolean; underline: boolean; indent: number
  fontFamily?: string; textCase?: 'upper' | 'lower' | 'capitalize'
}

interface ColDef {
  cname: string; caption: string
  dataType?: 'numeric' | 'date' | 'image' | 'string' | 'character' | 'attachment'
  imageShape?: 'fit' | 'square' | 'round'   // image column look (default fit)
  tag?: boolean; tagColor?: string; tagColors?: Record<string, string>   // value shown as a coloured pill
  colDecimal?: number; colWith?: number
  alignment?: 'left' | 'center' | 'right'
  applyComma?: boolean   // thousands separator for numbers (default true)
  hidden?: boolean; colGroup?: string; colorPick?: string; fontPick?: string | null
  /** css-dev cell text style: Font Size (px) / Font Family / Background / Text Case / Decoration */
  colFontSize?: number; colFontFamily?: string; colBgColor?: string
  colTextCase?: 'upper' | 'lower' | 'capitalize'; colTextDeco?: 'underline' | 'line-through'
  stackCols?: string[]   // other columns shown below this column's value (smaller, grey)
  stackCaption?: boolean // CARD view, Next line: stacked values show their column caption ("Voucher Date: 04-10-2026")
  stackInline?: boolean  // stacked values on the same line as the value (default: next line)
  stackSep?: string      // split this column's value at this separator: first part main, the rest stacked below
  displayToatl?: boolean; runningTotal?: boolean
  condFormat?: CondFmtRule[]   // new full format from designer
  isManual?: boolean; colexpression?: string
  freeze?: boolean        // freeze this column (and all to its left) when report opens
  // interaction flags (new)
  searchBox?: boolean   // false: no search box for this column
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
  // Column progress-bar indicator: fills cell background left-to-right (value/max ratio)
  colIndValue?: string   // expression for filled amount (e.g. grnqty)
  colIndMax?: string     // expression for total amount   (e.g. qty)
  colIndColor?: string   // filled color   (default #22c55e green)
  colIndBgColor?: string // balance color  (default #fca5a5 red)
  // Prefix / Suffix — static text or JS expression using row columns + rowNo
  colPrefix?: string     // static prefix  e.g. '₹'
  colPrefixExpr?: string // conditional    e.g. "amount < 0 ? '(' : ''"
  colSuffix?: string     // static suffix  e.g. 'kg'
  colSuffixExpr?: string // conditional    e.g. "runb < 0 ? 'Cr' : 'Dr'"
  /** Clicking this cell opens the sub report of this name (grid Allow Sub Button). */
  subReport?: string
  // Sign display for numeric columns
  signDisplay?: 'default' | 'always' | 'never' | 'accounting'
  // 'default'    — normal  (+ve: no sign,  -ve: minus)
  // 'always'     — always  (+ve: + prefix, -ve: minus)
  // 'never'      — no sign (absolute value shown)
  // 'accounting' — +ve: normal,  -ve: wrapped in (brackets)
}
// ── Sub Report ────────────────────────────────────────────────────────────────
// A second query shown as an indented table under every master row (an order
// and its lines). It runs ONCE for the whole page, not once per row: the rows
// come back together and are bucketed by the link column on the client.
/**
 * Is a cell empty for display purposes? A column that stores a path only when
 * there is a file often comes back as the TEXT 'null' or a blank, and an <img>
 * built from that still goes to the network and comes back 404.
 */
const isBlankVal = (v: any) =>
  v === null || v === undefined || String(v).trim() === '' || /^(null|undefined)$/i.test(String(v).trim())

/**
 * The image paths held in one cell. A column can carry several, separated by
 * a comma, a semicolon or a newline — one order with two photos, say. Used as
 * a single src the whole string is requested verbatim and comes back 404, so
 * it is split and each path rendered on its own.
 */
const imgList = (v: any): string[] => {
  if (isBlankVal(v)) return []
  const s = String(v).trim()
  if (s.startsWith('data:')) return [s]          // a base64 image may itself contain commas
  return s.split(/[,;\n]+/).map(x => x.trim()).filter(x => x && !isBlankVal(x))
}

/** Comparison used by one Sub Report link pair. Absent = '='. */
type SubLinkOp = '=' | '<>' | 'like' | '>=' | '>' | '<=' | '<'

/**
 * Does one link pair hold between a master value and a detail value?
 * Reads left to right: master <op> sub.
 *   '='  '<>'          — text compare, as the bucket keys do
 *   '>' '>=' '<' '<='  — numeric when both sides are numbers, else text
 *                        (ISO dates sort correctly as text)
 *   'like'             — the sub value is the pattern, % and _ as in SQL,
 *                        case-insensitive; a pattern with no wildcard is
 *                        treated as "contains"
 */
function subLinkMatch(mv: any, sv: any, op: SubLinkOp): boolean {
  const ms = mv === null || mv === undefined ? '' : String(mv)
  const ss = sv === null || sv === undefined ? '' : String(sv)
  if (op === '=')  return ms === ss
  if (op === '<>') return ms !== ss
  if (op === 'like') {
    if (!ss) return false
    const v = ms.toLowerCase(), p = ss.toLowerCase()
    if (!/[%_]/.test(p)) return v.includes(p)
    // escape the regex specials first — % and _ are not among them
    const rx = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$')
    return rx.test(v)
  }
  const mn = Number(ms), sn = Number(ss)
  const numeric = ms.trim() !== '' && ss.trim() !== '' && !isNaN(mn) && !isNaN(sn)
  const c = numeric ? (mn < sn ? -1 : mn > sn ? 1 : 0) : ms.localeCompare(ss)
  if (op === '>')  return c > 0
  if (op === '>=') return c >= 0
  if (op === '<')  return c < 0
  if (op === '<=') return c <= 0
  return false
}

/**
 * A link pair whose sub side is written `:name` feeds the master value into
 * the sub query as a parameter. It is never compared to a column of the
 * result — the result has no such column — so it takes no part in bucketing
 * or in the match filters.
 */
const isFeedPair = (p: { sub?: string }) => p?.sub?.[0] === ':'

/** Does this sub report fetch per opened row rather than once for the page? */
// A sub report chip on a number cell is only worth showing when the cell holds something to break down
const subChipWorthy = (v: any) => !(v === null || v === undefined || String(v).trim() === '' || parseNum(v) === 0)
const isLazySub = (d: { loadOnClick?: boolean; sourceReport?: string }) =>
  !!d.loadOnClick || !!d.sourceReport?.trim()
/**
 * Sub Report "Show When": a condition on the master row (Conditional Format syntax, e.g. `punches > 2`).
 * False → no chip and no detail for that row. Empty, or a condition that does not compile → every row.
 */
const subShowFor = (d: { showWhen?: string }, row: any): boolean => {
  const c = String(d?.showWhen ?? '').trim()
  if (!c || !row) return true
  if (!compileCond(c)) return true
  try { return condMatch(c, row) } catch { return true }
}

interface SubReportDef {
  /** Identifies this sub report; a column points at it by this name. */
  name?: string
  /** Child sub reports opened from a row of this one (level 2, 3 …) — always load on click. */
  children?: SubReportDef[]
  enabled?: boolean
  sqlData?: string
  column?: ColDef[]
  /**
   * Column pairs that tie a detail row to its master row. Several are normal:
   * a sub-grid needs the voucher key AND the row link, because subkey/subno
   * values restart in every voucher.
   */
  /**
   * The sub side is normally a column of the detail result. Written `:name` it
   * is instead a PARAMETER OF THE SUB QUERY: the master value is sent into the
   * query under that name rather than compared to a column afterwards. That
   * needs `loadOnClick`, since one page-level query cannot carry a different
   * value for each master row.
   */
  links?: { master: string; sub: string; op?: SubLinkOp }[]
  /** Legacy single pair — read when `links` is absent. */
  linkMaster?: string
  linkSub?: string
  caption?: string
  /** Footer row totalling the sub columns that have Display Total on. */
  showTotals?: boolean
  /**
   * true  — opens when the user clicks the column that carries it (the report
   *         equivalent of a grid's Allow Sub Button field).
   * false — always shown under every master row.
   */
  collapsed?: boolean
  /** Hide the whole block for a master row with no detail rows. */
  hideEmpty?: boolean
  /**
   * Show When — condition on the master row (e.g. `punches > 2`). False: the row gets no chip and no
   * detail. Works with Load on click too, where the detail count is unknown until the row is opened.
   */
  showWhen?: string
  /** false hides the detail table's column header row. Absent = shown. */
  showHeader?: boolean
  /**
   * Load On Click — run the query when a row is opened instead of once for the
   * whole page. Only meaningful with `collapsed`. Each opened row gets its own
   * request and its own cached result; the master row's link values are passed
   * as parameters named after both the master and the sub column, so the SQL
   * can narrow itself with `WHERE ... = :<column>`.
   */
  loadOnClick?: boolean
  /**
   * Instead of its own SQL, run an existing report as the detail: its query,
   * its columns and its parameters. Always loads per row (one query cannot
   * carry a different value for each master row), so it behaves as if
   * `loadOnClick` were on whether or not it is set.
   */
  sourceReport?: string
  /**
   * One open at a time: opening this sub report under a row closes it under
   * whichever row had it open before. Applies to opening a single row — an
   * "all rows" action command still expands every row.
   */
  accordion?: boolean
  /**
   * Name of the main-report column the detail table lines up under. Empty =
   * the left edge. Usually the column that opens it, but any column works.
   */
  startAtColumn?: string
  /**
   * Tallest the detail table may be, in px (Sub Report → Height). Past it the
   * table scrolls inside itself rather than pushing the master rows apart.
   * Absent / 0 = as tall as its rows need, the long-standing behaviour.
   */
  maxHeight?: number
}

// ── Sub Report table — the indented detail grid under a master row ───────────
function SubTable({ cols, rows, themeColor, def, onClose, indent = 22, ctx, level = 1 }: {
  cols: ColDef[]; rows: any[]; themeColor: string; def: SubReportDef
  /** Set for a click-to-open sub report, so it can be shut again. */
  onClose?: () => void
  /** Left offset in px — lines the table up with the column that opens it. */
  indent?: number
  /** What child sub reports need to run their query: the app, the report parameters, app variables. */
  ctx?: { app: string; params: Record<string, any>; vars?: Record<string, any> }
  /** Nesting depth of this table (1 = under a main row). */
  level?: number
}) {
  // ── Child sub reports (multi-level) ─────────────────────────────────────────
  // A child opens under one row of THIS table, from the column that carries it (its
  // subReport) or a chip in the first cell. Always fetched for that row (load on click):
  // the row's link values go out as parameters named after both the master and the sub column.
  const kidDefs = (def.children ?? []).filter(k => k.enabled !== false && k.sqlData?.trim() && (k.links?.length ?? 0) > 0)
  const [kidOpen, setKidOpen] = useState<Set<string>>(new Set())
  const [kidData, setKidData] = useState<Record<string, { rows: any[]; cols: ColDef[]; busy: boolean; error: string }>>({})
  const kidMasterVal = (row: any, master: string) =>
    master?.[0] === ':' ? (ctx?.params?.[master.slice(1)] ?? ctx?.vars?.[master.slice(1)]) : row?.[master]
  const kidKey = (ri: number, k: SubReportDef) => `${ri}\u0001${k.name}`
  const toggleKid = (ri: number, k: SubReportDef, row: any) => {
    const key = kidKey(ri, k)
    setKidOpen(prev => {
      const n = new Set(prev)
      if (n.has(key)) { n.delete(key); return n }
      if (k.accordion) for (const e of prev) if (e.endsWith('\u0001' + k.name)) n.delete(e)
      n.add(key); return n
    })
    if (kidData[key] || !ctx?.app) return
    setKidData(p => ({ ...p, [key]: { rows: [], cols: [], busy: true, error: '' } }))
    const linkParams: Record<string, any> = {}
    for (const l of k.links ?? []) {
      const v = paramForSql(kidMasterVal(row, l.master))
      if (l.master?.[0] !== ':') linkParams[l.master] = v
      linkParams[isFeedPair(l) ? l.sub.slice(1) : l.sub] = v
    }
    selectparam(ctx.app, k.sqlData!, isoDateParams({ ...ctx.params, ...linkParams }), SUB_ROW_LIMIT)
      .then(res => {
        const body: any = res?.data ?? res
        if (body?.status === false) { setKidData(p => ({ ...p, [key]: { rows: [], cols: [], busy: false, error: body?.message || 'Sub report query failed' } })); return }
        let rws: any[] = body?.Data?.[0] ?? body?.rows ?? []
        const meta: any[] = body?.Data?.[1] ?? []
        // safety net: the link pairs whose sub column is in the result narrow it to this row
        if (rws.length) {
          const usable = (k.links ?? []).filter(l => !isFeedPair(l) && Object.prototype.hasOwnProperty.call(rws[0], l.sub))
          if (usable.length) rws = rws.filter(r => usable.every(l => subLinkMatch(kidMasterVal(row, l.master), r?.[l.sub], l.op ?? '=')))
        }
        const defined = (k.column ?? []).filter(c => !c.hidden)
        const kc: ColDef[] = defined.length ? defined
          : (meta.length ? meta.map((m: any) => ({ cname: String(m.name), caption: String(m.name) }))
            : Object.keys(rws[0] ?? {}).map(kk => ({ cname: kk, caption: kk })))
        setKidData(p => ({ ...p, [key]: { rows: rws, cols: kc, busy: false, error: '' } }))
      })
      .catch((e: any) => setKidData(p => ({ ...p, [key]: { rows: [], cols: [], busy: false, error: e?.response?.data?.message || e?.message || 'Sub report failed' } })))
  }
  // children no column opens get their chips in the first cell
  const orphanKids = kidDefs.filter(k => !cols.some(c => c.subReport === k.name))
  const KidChip = ({ ri, k, row }: { ri: number; k: SubReportDef; row: any }) => {
    if (!subShowFor(k, row)) return null          // Show When is false for this row
    const open = kidOpen.has(kidKey(ri, k))
    const st = kidData[kidKey(ri, k)]
    const n = st && !st.busy ? st.rows.length : -1
    return (
      <span onClick={e => { e.stopPropagation(); toggleKid(ri, k, row) }}
        title={open ? `Hide ${k.caption || 'detail'}` : `Show ${k.caption || 'detail'}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginRight: 6, padding: '0 6px', height: 17,
          borderRadius: 9, border: `1px solid ${themeColor}55`, background: open ? themeColor + '1a' : '#fff',
          color: themeColor, fontSize: 10.5, fontWeight: 700, cursor: 'pointer', userSelect: 'none', verticalAlign: 'middle' }}>
        {open ? '▾' : '▸'}{n > 0 ? n : ''}
      </span>
    )
  }
  const totals: Record<string, number> = {}
  if (def.showTotals) {
    for (const c of cols) {
      if (!c.displayToatl || (c.dataType !== 'numeric' && c.dataType !== 'character')) continue
      totals[c.cname] = rows.reduce((s, r) => s + parseNum(c.colexpression?.trim() ? evalColVal(c, r) : r[c.cname]), 0)
    }
  }
  const hasTotals = Object.keys(totals).length > 0
  // Sub Report → Height. 0 / absent keeps the table as tall as its rows need.
  const capH = Math.max(0, Math.round(Number(def.maxHeight) || 0))
  const th: React.CSSProperties = {
    padding: '6px 10px', textAlign: 'left', fontSize: 12, fontWeight: 700, color: '#374151',
    background: '#eef1f6', borderBottom: '1px solid #d9dee8', whiteSpace: 'nowrap',
  }
  return (
    <div style={{ marginLeft: indent, border: '1px solid #e2e6ee', borderRadius: 6, overflow: 'hidden', background: '#fff', width: 'fit-content', minWidth: 320, maxWidth: '100%' }}>
      {(def.caption || onClose) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: '5px 10px', fontSize: 11.5, fontWeight: 700, color: themeColor,
          background: themeColor + '0e', borderBottom: '1px solid #e2e6ee' }}>
          <span>{def.caption}{rows.length ? ` · ${rows.length}` : ''}</span>
          {onClose && (
            <span onClick={onClose} title="Close"
              style={{ cursor: 'pointer', color: '#6b7280', fontSize: 13, lineHeight: 1, padding: '0 2px' }}>✕</span>
          )}
        </div>
      )}
      {/* Height (Sub Report → Height): past it the detail scrolls inside itself
          instead of pushing the master rows apart. The caption bar stays above
          the scroller, and the header / total rows stick inside it. */}
      {/* Always scrolls sideways: a detail wider than the room it gets (a card, a narrow
          main table, a phone) would otherwise have its right-hand columns cut off. */}
      <div style={capH > 0
        ? { maxHeight: capH, overflowY: 'auto', overflowX: 'auto', overscrollBehavior: 'contain' }
        : { overflowX: 'auto' }}>
      {/* Widths come from the Sub Report Columns grid. The table hugs its
          content instead of stretching across the whole report, so a two-column
          detail does not end up with one column metres wide. */}
      <table style={{ width: 'auto', minWidth: 320, maxWidth: '100%', borderCollapse: 'collapse', fontSize: 12.5,
        tableLayout: cols.some(c => c.colWith) ? 'fixed' : 'auto' }}>
        <colgroup>
          {cols.map(c => <col key={c.cname} style={c.colWith ? { width: c.colWith } : undefined} />)}
        </colgroup>
        {/* Header row — off when Show Header is cleared, for a detail table
            that reads as a continuation of the master row. */}
        {def.showHeader !== false && (
          <thead style={capH > 0 ? { position: 'sticky', top: 0, zIndex: 2 } : undefined}>
            <tr>{cols.map(c => (
              <th key={c.cname} style={{ ...th, textAlign: c.alignment ?? (c.dataType === 'numeric' ? 'right' : 'left') }}>
                {c.caption || c.cname}
              </th>
            ))}</tr>
          </thead>
        )}
        <tbody>
          {rows.map((r, i) => (
            <React.Fragment key={i}>
            <tr style={{ background: i % 2 ? '#fafbfd' : '#fff' }}>
              {cols.map((c, ci) => {
                const raw = cellExprVal(c, { ...r, rowNo: i })
                const txt = formatValue(raw, c)
                const num = c.dataType === 'numeric'
                return (
                  <td key={c.cname} style={{ padding: '5px 10px', borderBottom: '1px solid #f1f3f7',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    textAlign: c.alignment ?? (num ? 'right' : 'left'),
                    color: c.colorPick && c.colorPick !== '#000000' ? c.colorPick : '#1f2937',
                    fontVariantNumeric: 'tabular-nums' }}>
                    {ci === 0 && orphanKids.map(k => <KidChip key={k.name} ri={i} k={k} row={r} />)}
                    {(() => { const k = kidDefs.find(x => x.name === c.subReport); return k ? <KidChip ri={i} k={k} row={r} /> : null })()}
                    {c.dataType === 'image' && imgList(raw).length
                      ? <span style={{ display: 'inline-flex', gap: 3 }}>
                          {imgList(raw).map((sv, si) => (
                            <img key={si} src={sv} alt="" style={c.imageShape === 'square' || c.imageShape === 'round'
                              ? { width: 28, height: 28, objectFit: 'cover', borderRadius: c.imageShape === 'round' ? '50%' : 5, border: '1px solid #e5e7eb', cursor: 'zoom-in' }
                              : { height: 28, maxWidth: 48, objectFit: 'contain', borderRadius: 4, cursor: 'zoom-in' }}
                              onClick={e => { e.stopPropagation(); showImagePopup(sv, imgList(raw)) }}
                              onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
                          ))}
                        </span>
                      : c.tag && String(raw ?? '').trim() !== ''
                        ? <TagPill color={tagColorOf(c, raw)}>{txt}</TagPill>
                        : <span title={txt.length > 28 ? txt : undefined}>{txt}</span>}
                  </td>
                )
              })}
            </tr>
            {(() => {
              // the open child sub reports of this row sit SIDE BY SIDE when they fit (Size
              // Details next to Combo), and wrap to the next line when they do not — each one
              // used to take a full row of its own, stacked under each other
              const open = kidDefs.filter(k => kidOpen.has(kidKey(i, k)))
              if (!open.length) return null
              return (
                <tr key="kids">
                  <td colSpan={cols.length} style={{ padding: '4px 8px 8px', background: '#f7f9fc', borderBottom: '1px solid #e5e8f0' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '8px 0' }}>
                      {open.map(k => {
                        const st = kidData[kidKey(i, k)]
                        return (
                          <div key={'k_' + k.name} style={{ minWidth: 0, maxWidth: '100%' }}>
                            {!st || st.busy
                              ? <span style={{ fontSize: 12, color: '#9ca3af', marginLeft: 14 }}>Loading {k.caption || 'detail'}…</span>
                              : st.error
                                ? <span style={{ fontSize: 12, color: '#b91c1c', marginLeft: 14 }}>{st.error}</span>
                                : <SubTable cols={st.cols} rows={st.rows} themeColor={themeColor} def={{ ...k, collapsed: true }}
                                    indent={14} ctx={ctx} level={level + 1} onClose={() => toggleKid(i, k, r)} />}
                          </div>
                        )
                      })}
                    </div>
                  </td>
                </tr>
              )
            })()}
            </React.Fragment>
          ))}
          {!rows.length && (
            <tr><td colSpan={cols.length} style={{ padding: '8px 10px', color: '#9ca3af', fontStyle: 'italic' }}>No detail rows</td></tr>
          )}
        </tbody>
        {hasTotals && (
          <tfoot style={capH > 0 ? { position: 'sticky', bottom: 0, zIndex: 2 } : undefined}>
            <tr style={{ background: '#eef1f6' }}>
              {cols.map((c, i) => (
                <td key={c.cname} style={{ padding: '6px 10px', fontWeight: 700, borderTop: '1px solid #d9dee8', background: '#eef1f6',
                  textAlign: totals[c.cname] !== undefined ? 'right' : 'left', color: totals[c.cname] !== undefined ? themeColor : '#374151' }}>
                  {totals[c.cname] !== undefined
                    ? formatValue(totals[c.cname], { ...c, dataType: 'numeric' as const })
                    : (i === 0 ? (def.caption ? `Total ${def.caption}` : 'Total') : '')}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
      </div>
    </div>
  )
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
  /** shown in the ⚙ Configure screen (Tally F12) instead of the Filter popup / header */
  paramConfig?: boolean
}
interface ExtraFooterItem { id: string; column: string; formula: string }
interface ExtraFooterRow  { id: string; caption: string; captionCol: string; items: ExtraFooterItem[] }
interface GroupDef { groupName: string; displayCol?: string; footerName?: string; footerCol?: string; showCount?: 'header' | 'footer' | 'both'; totalIn?: 'header' | 'footer' | 'both'; extraFooter?: boolean; extraFooterRows?: ExtraFooterRow[]; noRepeat?: boolean; defaultCollapse?: boolean }
interface ReportData {
  iviewId?: number; rname: string; rcaption: string; sqlData: string
  grandTotal: boolean
  /** Where the Grand Total (Σ) row sits. Absent = 'footer', as it has always been. */
  grandTotalPos?: 'header' | 'footer'
  rowHeight?: number
  column: ColDef[]; paramData: ParamDef[]; groups: GroupDef[]
  summary?: SummaryRowDef[]   // Summary tab — rows under the Grand Total
  summaryColor?: string
  subReports?: SubReportDef[] // Sub Report tab — detail tables under a row
  subReport?: SubReportDef    // legacy single sub report (still read)
  actions?: any[]   // ReportAction[]
  tasks?: { key: string; caption: string; type: 'Group' | 'Task'; group?: string; action?: string; bg?: string; color?: string
    /** Show Condition — the button appears only while this expression is true. */
    showCond?: string }[]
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
  cardsPerRowExpr?: string         // Card view: expression → cards per row (1–6), overrides cardsPerRow; e.g. rowCount <= 4 ? 1 : 4
  cardFullRowExpr?: string         // Card view: per-record condition; true → that card takes the full row; e.g. status == 'Pending'
  cardMergeDir?: 'row' | 'column'  // Card Merge Rows layout: row = one record below the other (default), column = side by side
  cardIndicatorValue?: string       // Card left-border indicator: expression for the current value (e.g. grnqty)
  cardIndicatorMax?: string         // Card left-border indicator: expression for the maximum value (e.g. poqty)
  cardIndicatorColor?: string       // Card left-border indicator: filled / received color (default #22c55e)
  cardIndicatorBgColor?: string     // Card left-border indicator: balance / remaining color (default #fca5a5)
  cardMergeExpr?: string           // Card view: per-record condition / key; next records with the same result share one card; e.g. rowNo in (2,3) || rowNo in (6,7,8)
  showColumn?: boolean    // show column visibility panel (default false)
  autoFitColumn?: boolean // auto-fit columns on first run (default true)
  filterButton?: boolean  // show the Filters button in the toolbar (default true)
  /** First N columns exposed as param1…paramN in task/action scripts (0 = none) */
  paramColumn?: 0 | 1 | 2 | 3 | 4
  /** Tree View: the numeric column holding each row's depth (1 = top). Empty = off. */
  treeLevelCol?: string
  /** Tree View: open down to this depth when the report runs (0 / empty = all). */
  treeDefaultLevel?: number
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
  if (dt === 'image' || dt === 'attachment') return ''  // rendered directly, not as text
  if (dt === 'numeric' || dt === 'character' && typeof v === 'number') {
    const n = typeof v === 'number' ? v : parseFloat(v)
    if (!isNaN(n)) {
      if (n === 0 && col.zeroOff) return ''   // Zero Off — hide zero values
      const absStr = Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: col.colDecimal ?? 0, maximumFractionDigits: col.colDecimal ?? 2, useGrouping: col.applyComma !== false })
      const sign = col.signDisplay ?? 'default'
      if (sign === 'never')      return absStr
      if (sign === 'always')     return n < 0 ? `-${absStr}` : `+${absStr}`
      if (sign === 'accounting') return n < 0 ? `(${absStr})` : absStr
      // default
      return n < 0 ? `-${absStr}` : absStr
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
// Evaluate a string expression against a row (returns string result)
function evalStrExpr(expr: string, r: any): string {
  try {
    const sc = exprRowScope(r)
    const keys = Object.keys(sc).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
    // eslint-disable-next-line no-new-func
    return String(new Function(...keys, `"use strict"; return (${expr})`)(...keys.map(k => sc[k])) ?? '')
  } catch { return '' }
}
// Apply colPrefix/colPrefixExpr + colSuffix/colSuffixExpr to a formatted value string
function applyColFix(c: ColDef, formatted: string, row: any): string {
  if (!formatted && formatted !== '0') return formatted
  const pre  = c.colPrefixExpr?.trim() ? evalStrExpr(c.colPrefixExpr, row) : (c.colPrefix ?? '')
  const suf  = c.colSuffixExpr?.trim() ? evalStrExpr(c.colSuffixExpr, row) : (c.colSuffix ?? '')
  return `${pre}${formatted}${suf}`
}

/**
 * The scope a column Expression is evaluated in: the report's parameters and the
 * application variables underneath, the row's own columns on top — so a column
 * named the same as a parameter still wins, and an expression like "pledger"
 * (a report parameter) resolves instead of throwing a ReferenceError and
 * falling back to an empty cell.
 *
 * The parameter half lives in a module-level slot rather than being threaded
 * through every caller: expressions are evaluated from dozens of places (cells,
 * group totals, grand totals, sub-tables, the print builders) and all of them
 * run synchronously underneath one report viewer, which refreshes the slot on
 * each render. printReport/printCards run from click handlers instead, so they
 * carry the scope on the report object as __exprScope and restore it themselves.
 */
let defaultExprScope: Record<string, any> = {}
function setExprScope(s?: Record<string, any> | null) { defaultExprScope = s ?? {} }

function exprRowScope(r: any, extra?: Record<string, any>): Record<string, any> {
  const base = extra ?? defaultExprScope
  const keys = Object.keys(base)
  if (!keys.length) return r
  return { ...base, ...r }
}

function evalColVal(c: { cname: string; colexpression?: string }, r: any, extra?: Record<string, any>): number {
  if (c.colexpression?.trim()) {
    try {
      const sc = exprRowScope(r, extra)
      const keys = Object.keys(sc).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
      // eslint-disable-next-line no-new-func
      return parseNum(new Function(...keys, `"use strict"; return (${c.colexpression})`)(...keys.map(k => sc[k])))
    } catch { return 0 }
  }
  return parseNum(r[c.cname])
}

/**
 * A column's value the way the table shows it: the expression result when the
 * column has one, otherwise the raw cell. evalColVal is the numeric sibling of
 * this — it forces a number for totals, which is wrong for a character column.
 */
function colRawVal(c: { cname: string; colexpression?: string }, r: any, extra?: Record<string, any>): any {
  if (!c.colexpression?.trim()) return r[c.cname]
  try {
    const sc = exprRowScope(r, extra)
    const keys = Object.keys(sc).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
    // eslint-disable-next-line no-new-func
    return new Function(...keys, `"use strict"; return (${c.colexpression})`)(...keys.map(k => sc[k]))
  } catch { return r[c.cname] }
}

/**
 * A cell's value for display or export. A numeric column goes through
 * evalColVal, which forces a number so formatting and running totals behave;
 * every other column goes through colRawVal, because forcing a number there
 * turned a text Expression — a parameter name such as `pledger`, say — into 0.
 */
function cellExprVal(c: ColDef, r: any, extra?: Record<string, any>): any {
  if (!c.colexpression?.trim()) return r[c.cname]
  return c.dataType === 'numeric' ? evalColVal(c, r, extra) : colRawVal(c, r, extra)
}

/** a font this PC does not have must not fall to the browser's serif default: add a generic family */
function cssFontFamily(fam: string): string {
  const f = fam.trim()
  return /,|\b(serif|sans-serif|monospace|cursive|system-ui)\s*$/i.test(f) ? f
    : `${/\s/.test(f) && !/^['"]/.test(f) ? `'${f}'` : f}, ${/mono|courier|consol/i.test(f) ? 'monospace' : /times|georgia|serif|garamond/i.test(f) ? 'serif' : 'sans-serif'}`
}
const cssTextCase = (t: string): React.CSSProperties['textTransform'] =>
  t === 'upper' ? 'uppercase' : t === 'lower' ? 'lowercase' : t === 'capitalize' ? 'capitalize' : undefined
/** css-dev column text style (Font Size / Font Family / Text Case / Decoration) as React CSS; the
 *  background is separate (colBgColor) since each view layers it under conditional formatting */
function colTextStyle(c: ColDef | undefined | null): React.CSSProperties {
  if (!c) return {}
  const s: React.CSSProperties = {}
  if (c.colFontSize && c.colFontSize > 0) s.fontSize = c.colFontSize
  if (c.colFontFamily?.trim()) s.fontFamily = cssFontFamily(c.colFontFamily)
  if (c.colTextCase) s.textTransform = cssTextCase(c.colTextCase)
  if (c.colTextDeco) s.textDecoration = c.colTextDeco
  return s
}
/** the same as inline CSS text, for the print / HTML export */
function colTextCss(c: ColDef | undefined | null): string {
  const s = colTextStyle(c)
  return [s.fontSize ? `font-size:${s.fontSize}px` : '', s.fontFamily ? `font-family:${String(s.fontFamily).replace(/"/g, "'")}` : '',
    s.textTransform ? `text-transform:${s.textTransform}` : '', s.textDecoration ? `text-decoration:${s.textDecoration}` : '',
    c?.colBgColor ? `background:${c.colBgColor}` : ''].filter(Boolean).join(';')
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
    fontFamily: r.fontFamily || undefined,
    textCase:   r.textCase   || undefined,
  }
}

// ── Conditional Format condition → one shared, cached evaluator ───────────────
// Used by the screen, print and Excel so the three always agree. Accepts both JS and
// SQL-ish writing:  status = 'PAID'  ·  qty <> 0  ·  amt > 1000 AND type == 'X'  ·  NOT paid
// Column names are matched ignoring case (LVL finds lvl on Postgres, AMOUNT on Oracle);
// report parameters resolve too. A method / property after a dot (name.includes('A'))
// and Math / Number / Date … are left alone.
const COND_KEEP = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'typeof', 'instanceof',
  'in', 'new', 'Math', 'Number', 'String', 'Date', 'Boolean', 'JSON', 'parseFloat', 'parseInt', 'isNaN', 'isFinite'])
const condCache = new Map<string, ((v: (n: string) => any) => boolean) | null>()
function compileCond(cond: string): ((v: (n: string) => any) => boolean) | null {
  if (condCache.has(cond)) return condCache.get(cond)!
  let fn: ((v: (n: string) => any) => boolean) | null = null
  try {
    const parts = cond.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/)
    const js = parts.map((part, i) => i % 2 ? part : part
      .replace(/<>/g, '!=')
      .replace(/(^|[^=!<>])=(?![=>])/g, '$1==')                 // single = (SQL) → ==
      .replace(/\bAND\b/gi, '&&').replace(/\bOR\b/gi, '||').replace(/\bNOT\b/gi, '!')
      .replace(/(\.\s*)?\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g, (m: string, dot: string | undefined, id: string) =>
        dot ? m : COND_KEEP.has(id) ? id : `__v(${JSON.stringify(id)})`)
    ).join('')
    // eslint-disable-next-line no-new-func
    fn = new Function('__v', `"use strict"; try { return !!(${js}) } catch (e) { return false }`) as any
  } catch { fn = null }
  if (condCache.size > 500) condCache.clear()
  condCache.set(cond, fn)
  return fn
}
function condMatch(cond: string | undefined, row: any): boolean {
  if (!cond?.trim()) return false
  const fn = compileCond(cond.trim())
  if (!fn) return false
  const sc = exprRowScope(row ?? {})
  return fn((name: string) => {
    if (name in sc) return sc[name]
    const lk = name.toLowerCase()
    for (const k in sc) if (k.toLowerCase() === lk) return sc[k]
    return undefined
  })
}

function evalCondFmt(col: ColDef, row: any): React.CSSProperties {
  if (!col.condFormat?.length) return {}
  for (const rawRule of col.condFormat) {
    try {
      const rule = normCondFmt(rawRule)
      // shared evaluator (screen = print = Excel); report parameters resolve as well
      const ok = condMatch(rule.condition, row)

      if (ok) return {
        color:           rule.foreColor && rule.foreColor !== '#000000' ? rule.foreColor : undefined,
        backgroundColor: rule.backColor && rule.backColor !== '#ffffff' ? rule.backColor : undefined,
        fontWeight:      rule.bold      ? 'bold'      : undefined,
        fontStyle:       rule.italic    ? 'italic'    : undefined,
        textDecoration:  rule.underline ? 'underline' : undefined,
        fontSize:        rule.fontSize  ? rule.fontSize + 'px' : undefined,
        paddingLeft:     rule.indent    ? rule.indent * 12 + 'px' : undefined,
        fontFamily:      rule.fontFamily?.trim() ? cssFontFamily(rule.fontFamily) : undefined,
        textTransform:   rule.textCase ? cssTextCase(rule.textCase) : undefined,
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
    // a row whose group value is NULL belongs to no group: it is shown as a plain row (no header / subtotal) at
    // its own place — e.g. Trial Balance "Difference in Opening Balance" under the groups (Tally)
    const order: ({ k: string } | { r: any })[] = []
    rows.forEach(r => {
      const v = r[gcol]
      if (v === null || v === undefined) { order.push({ r }); return }
      if (!map.has(v)) { map.set(v, []); order.push({ k: v }) }
      map.get(v)!.push(r)
    })
    const result: any[] = []
    order.forEach(o => {
      if ('r' in o) { result.push({ ...o.r, __isDataRow: true, __originalIndex: idx.get(o.r) ?? -1 }); return }
      const gvalue = o.k, grows = map.get(gvalue)!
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

// Open a single attachment file with auth token (fetch → blob URL → new tab)
async function openAttachment(apiUrl: string) {
  const token = sessionStorage.getItem('css-app-token') ?? ''
  try {
    const res = await fetch(apiUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!res.ok) { alert(`Attachment error: ${res.status} ${res.statusText}`); return }
    const blob = await res.blob()
    const blobUrl = URL.createObjectURL(blob)
    const win = window.open(blobUrl, '_blank')
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000)
    if (!win) {
      const a = document.createElement('a')
      a.href = blobUrl; a.download = apiUrl.split('/').pop() ?? 'attachment'
      a.click()
    }
  } catch (e) { alert(`Failed to open attachment: ${e}`) }
}

// Show attachment list popup: fetch folder listing → render files → click to open
async function showAttachmentList(folderApiUrl: string, themeColor: string) {
  const token = sessionStorage.getItem('css-app-token') ?? ''
  // Remove existing popup if any
  document.getElementById('__att_popup')?.remove()

  // Loading indicator
  const popup = document.createElement('div')
  popup.id = '__att_popup'
  popup.style.cssText = `position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)`
  popup.innerHTML = `<div style="background:#fff;border-radius:10px;padding:28px 32px;min-width:340px;max-width:520px;box-shadow:0 8px 40px rgba(0,0,0,.22);font-family:'Outfit',sans-serif">
    <div style="font-weight:700;font-size:15px;color:#111;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between">
      <span>📎 Attachments</span>
      <span id="__att_close" style="cursor:pointer;font-size:20px;color:#9ca3af;line-height:1">×</span>
    </div>
    <div id="__att_body" style="color:#6b7280;font-size:13px">Loading…</div>
  </div>`
  document.body.appendChild(popup)
  popup.addEventListener('click', e => { if (e.target === popup) popup.remove() })
  document.getElementById('__att_close')?.addEventListener('click', () => popup.remove())

  try {
    const res = await fetch(folderApiUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    const body = await res.json()
    const files: { filename: string; size: number; url: string }[] = body?.files ?? []
    const el = document.getElementById('__att_body')
    if (!el) return
    if (!files.length) { el.textContent = 'No attachments found.'; return }
    el.innerHTML = files.map(f => {
      const isPdf = /\.pdf$/i.test(f.filename)
      const isImg = /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(f.filename)
      const icon  = isPdf ? '📄' : isImg ? '🖼️' : '📎'
      const kb    = f.size ? ` (${Math.round(f.size / 1024)} KB)` : ''
      return `<div class="__att_row" data-url="${f.url}"
        style="display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:6px;cursor:pointer;border:1px solid #e5e7eb;margin-bottom:8px;transition:background .12s"
        onmouseenter="this.style.background='${themeColor}11'" onmouseleave="this.style.background=''"
      >
        <span style="font-size:22px;flex-shrink:0">${icon}</span>
        <div style="min-width:0;flex:1">
          <div style="font-weight:600;color:#111;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${f.filename}</div>
          <div style="font-size:11px;color:#9ca3af">${kb}</div>
        </div>
        <span style="font-size:11px;color:${themeColor};font-weight:600;flex-shrink:0">Open ↗</span>
      </div>`
    }).join('')
    el.querySelectorAll('.__att_row').forEach(row => {
      row.addEventListener('click', () => {
        const url = (row as HTMLElement).dataset.url ?? ''
        openAttachment(url)
      })
    })
  } catch (e) {
    const el = document.getElementById('__att_body')
    if (el) el.textContent = `Error: ${e}`
  }
}

// full-size image popup (card / table image cells): click or Esc closes
/**
 * Full-size view of a cell's image. When the cell holds several, `all` carries
 * them and the overlay steps through with ← → (or the on-screen arrows),
 * opening on the one that was clicked.
 */
/**
 * Selected Row Validation (css-dev → Actions → Selected Row Validation).
 *
 * Runs once per selected row BEFORE any command, so a bad selection stops the
 * whole action instead of half of it. Shaped like a pop-grid's Ok Validation:
 *   true          → that row is fine
 *   "some text"   → that text is the message, and the action stops
 *   anything else → a default message
 *
 * In scope for each row: its own columns by name, plus
 *   rowNo      1-based position in the selection
 *   rowCount   how many rows are selected
 *   rows       every selected row
 *   same(col)  true when all selected rows share that column's value
 *
 * Returns the message to show, or null when the selection passes. An expression
 * that throws is reported rather than silently letting the action through — a
 * validation nobody can see is worse than one that complains.
 */
export function checkSelValidation(expr: string | undefined, sel: any[]): string | null {
  const text = String(expr ?? '').trim()
  if (!text || !sel.length) return null

  const colOf = (r: any, col: string) => {
    if (!r || !col) return undefined
    if (r[col] !== undefined) return r[col]
    const lo = col.toLowerCase()
    const k = Object.keys(r).find(k2 => k2.toLowerCase() === lo)
    return k !== undefined ? r[k] : undefined
  }
  const same = (col: string) => {
    if (sel.length < 2) return true
    const first = colOf(sel[0], String(col))
    return sel.every(r => String(colOf(r, String(col)) ?? '') === String(first ?? ''))
  }

  const body = rewriteIfExpr(text)
  for (let i = 0; i < sel.length; i++) {
    const scope: Record<string, any> = {
      ...EXPR_BUILTINS, ...(sel[i] ?? {}),
      rowNo: i + 1, rowCount: sel.length, rows: sel, row: sel[i], same,
    }
    const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
    let result: any
    try {
      // eslint-disable-next-line no-new-func
      result = new Function(...keys, `"use strict"; return (${body})`)(...keys.map(k => scope[k]))
    } catch (e: any) {
      return `Selected Row Validation could not be evaluated: ${e?.message ?? e}`
    }
    if (result === true) continue
    if (typeof result === 'string' && result.trim()) return result
    if (!result) return `Row ${i + 1} failed the Selected Row Validation.`
  }
  return null
}

function showImagePopup(src: string, all?: string[]) {
  if (!src) return
  const list = (all ?? []).filter(Boolean)
  const srcs = list.length ? list : [src]
  let i = Math.max(0, srcs.indexOf(src))

  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.82);z-index:99999;display:flex;align-items:center;justify-content:center;cursor:zoom-out'
  const img = document.createElement('img')
  img.style.cssText = 'max-width:92vw;max-height:90vh;object-fit:contain;border-radius:6px;box-shadow:0 8px 40px rgba(0,0,0,.6);background:#fff'
  overlay.appendChild(img)

  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey) }
  let show = () => { img.src = srcs[i] }

  if (srcs.length > 1) {
    const counter = document.createElement('div')
    counter.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);color:#fff;font:600 13px Outfit,sans-serif;background:rgba(0,0,0,.45);padding:4px 12px;border-radius:99px'
    const arrow = (left: boolean) => {
      const b = document.createElement('div')
      b.textContent = left ? '‹' : '›'
      b.style.cssText = `position:absolute;top:50%;${left ? 'left' : 'right'}:18px;transform:translateY(-50%);color:#fff;font-size:44px;line-height:1;cursor:pointer;padding:6px 16px;border-radius:8px;background:rgba(0,0,0,.35);user-select:none`
      b.addEventListener('click', e => { e.stopPropagation(); step(left ? -1 : 1) })
      return b
    }
    const prev = arrow(true), next = arrow(false)
    overlay.append(counter, prev, next)
    const base = show
    show = () => { base(); counter.textContent = `${i + 1} / ${srcs.length}` }
  }
  const step = (d: number) => { i = (i + d + srcs.length) % srcs.length; show() }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowLeft') step(-1)
    else if (e.key === 'ArrowRight') step(1)
  }
  overlay.addEventListener('click', close)
  document.addEventListener('keydown', onKey)
  show()
  document.body.appendChild(overlay)
}

function printReport(
  data: any[], allCols: ColDef[],
  report: any, themeColor: string, groupedRows?: any[], groups?: any[],
  resolveStr?: (s: string) => string, allReportCols?: ColDef[]
): string {
  // Called from a click handler, long after the viewer's render published the
  // scope — take it back off the report so printed Expressions see the same
  // parameters the screen did.
  if (report?.__exprScope) setExprScope(report.__exprScope)
  const cols = allCols  // include all columns (images rendered as <img>)
  const hiddenCols: ColDef[] = (allReportCols ?? []).filter(c => c.hidden && c.dataType === 'numeric')
  const tc   = themeColor
  const lighten = (hex: string, f: number) => {
    const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16)
    return `rgb(${Math.round(r+(255-r)*f)},${Math.round(g+(255-g)*f)},${Math.round(b+(255-b)*f)})`
  }
  // Format a number with column's decimal places + Sign Display (default / always / never / accounting)
  const fmtNum = (v: number, c: ColDef) => {
    const dec = c.colDecimal ?? (c as any).decimal ?? 2
    const absStr = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: c.applyComma !== false })
    const sign = c.signDisplay ?? 'default'
    if (sign === 'never')      return absStr
    if (sign === 'always')     return v < 0 ? `-${absStr}` : `+${absStr}`
    if (sign === 'accounting') return v < 0 ? `(${absStr})` : absStr
    return v < 0 ? `-${absStr}` : absStr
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

  // ── Grand total ──────────────────────────────────────────────────────────
  // Built once here so Σ Position = Header can emit it above the data rows;
  // Footer (the default) emits the same markup after them.
  // Report Properties → Grand Total (Σ) governs the printed row as well as the
  // screen's. Without this check a report with it switched off still printed a
  // Grand Total, because the row was built from the columns' Display Total alone.
  const wantGrand = !!report?.grandTotal
  const grandTotals: Record<string, number> = {}
  if (wantGrand) cols.forEach(c => { if (isTotalCol(c)) grandTotals[c.cname] = colSum(c, data) })
  const grandTotalHtml = !wantGrand ? '' : (() => {
    let lblDone = false
    return '<tr>' + cols.map(c => {
      if (grandTotals[c.cname] !== undefined) return `<td class="tot-n">${grandTotals[c.cname].toLocaleString('en-IN', { minimumFractionDigits: 2, useGrouping: c.applyComma !== false })}</td>`
      if (!lblDone) { lblDone = true; return '<td class="tot">Grand Total</td>' }
      return '<td class="tot"></td>'
    }).join('') + '</tr>'
  })()
  const totAtHead = report?.grandTotalPos === 'header'
  if (totAtHead) html += grandTotalHtml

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
        // a cell may hold several paths — print them side by side
        const tags = imgList(row[c.cname]).map(pth => {
          const full = pth.startsWith('http') || pth.startsWith('data:') ? pth : `${window.location.origin}${pth}`
          return c.imageShape === 'square' || c.imageShape === 'round'
            ? `<img src="${full}" style="width:44px;height:44px;object-fit:cover;border-radius:${c.imageShape === 'round' ? '50%' : '6px'}" onerror="this.style.display='none'" />`
            : `<img src="${full}" style="max-height:60px;max-width:80px;object-fit:contain" onerror="this.style.display='none'" />`
        }).join('')
        html += `<td${rsAttr} style="text-align:center;padding:2px;vertical-align:top;white-space:nowrap">${tags}</td>`
        return
      }
      const rawV = c.colexpression?.trim()
        ? (() => { try { const ks=Object.keys(row).filter(k=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)); return new Function(...ks,`return (${c.colexpression})`)(...ks.map(k=>row[k])) } catch { return row[c.cname] } })()
        : row[c.cname]
      const isNum = c.dataType === 'numeric'
      const numV  = isNum && rawV !== null && rawV !== undefined && rawV !== '' ? parseNum(rawV) : null
      const valRaw = isNum && numV !== null
        ? fmtNum(numV, c)
        : (rawV === null || rawV === undefined || rawV === '' ? '' : formatValue(rawV, c))
      // Apply prefix / suffix (static or expression)
      const val = (c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr)
        ? applyColFix(c, valRaw, { ...row, rowNo: localRi, [c.cname]: rawV })
        : valRaw
      // Conditional format
      let bg = '', fg = '', bld = '', itl = '', uln = '', fsz = '', ind = ''
      if (c.condFormat?.length) {
        for (const cf of c.condFormat) {
          if (!cf.condition?.trim()) continue
          try {
            if (condMatch(cf.condition, row)) {
              const rule = normCondFmt(cf)
              if (rule.backColor && rule.backColor !== '#ffffff') bg=`background:${rule.backColor};`
              if (rule.foreColor && rule.foreColor !== '#000000') fg=`color:${rule.foreColor};`
              if (rule.bold)      bld='font-weight:bold;'
              if (rule.italic)    itl='font-style:italic;'
              if (rule.underline) uln='text-decoration:underline;'
              if (rule.fontSize)  fsz=`font-size:${rule.fontSize}px;`
              if (rule.indent)    ind=`padding-left:${rule.indent * 12}px;`
              if (rule.fontFamily?.trim()) ind += `font-family:${cssFontFamily(rule.fontFamily).replace(/"/g, "'")};`
              if (rule.textCase)  ind += `text-transform:${cssTextCase(rule.textCase)};`
              break
            }
          } catch {}
        }
      }
      // Column colorPick (only if no condFormat override)
      if (!fg && c.colorPick && c.colorPick !== '#000000') fg=`color:${c.colorPick};`
      // css-dev Font Size / Family / Background / Case / Decoration first — conditional formatting after it wins
      const colCss = colTextCss(c); const colPre = colCss ? colCss + ';' : ''
      const style = colPre||bg||fg||bld||itl||uln||fsz||ind ? ` style="${colPre}${bg}${fg}${bld}${itl}${uln}${fsz}${ind}"` : ''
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
          cols.forEach(c => { if(isTotalCol(c)) numTotals[c.cname]=c.noRepeat?(srcRows.length?evalColVal(c,srcRows[0])||0:0):colSum(c, srcRows) })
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
          cols.forEach(c => { if(isTotalCol(c)) subs[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):colSum(c, srcRows2) })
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
          cols.forEach(c => { if(isTotalCol(c)) colSums[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):colSum(c, srcRows2) })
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
  // Grand total — unless Σ Position already put it above the rows
  if (!totAtHead) html += grandTotalHtml
  // Report Summary rows (Summary tab) — Position = Footer
  sumVals.filter(sv => !isHeadSum(sv)).forEach(sv => { html += sumRowHtml(sv) })

  // Debug: find first __isDataRow with __skipCols to verify structure

  // (outer iframe modal has Print/Close — no inner buttons needed)
  html += '</table></div></body></html>'
  return html
}

// ── Card view conditions (report "Cards Per Row Condition" / "Full Row Card Condition") ─────────
// scope: EXPR_BUILTINS + app variables + report parameters + rowCount / width; the full-row test adds the record's columns
const CARD_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/
// "rowNo in (2,3)" / "type in ('A','B')" → [2,3].includes(rowNo) (JS "in" on a number would throw)
const cardInList = (expr: string) => expr.replace(/([A-Za-z_$][A-Za-z0-9_$.]*)\s+in\s*\(([^()]*)\)/g, '[$2].includes($1)')
function cardEval(expr: string, scope: Record<string, any>): any {
  const ks = Object.keys(scope).filter(k => CARD_IDENT.test(k))
  try { return new Function(...ks, `"use strict"; return (${cardInList(expr)})`)(...ks.map(k => scope[k])) } catch { return undefined }   // eslint-disable-line no-new-func
}
// per record: how many cards share its row (1–6). Full Row Card Condition true → 1; else the Cards Per Row
// Condition (can use the record's columns, rowNo = card position 1, 2, 3 …, rowCount, width, parameters); else
// the fixed Cards Per Row. null when the report has neither condition.
function cardPerRowFn(report: any, scope: Record<string, any>): ((row: any, rowNo: number) => number) | null {
  const base = Math.max(1, Math.min(6, Math.round(Number(report?.cardsPerRow) || 1)))
  const expr = String(report?.cardsPerRowExpr ?? '').trim()
  const full = String(report?.cardFullRowExpr ?? '').trim()
  if (!expr && !full) return null
  return (row: any, rowNo: number) => {
    const r: Record<string, any> = {}
    for (const k of Object.keys(row ?? {})) if (!k.startsWith('__')) r[k] = row[k]
    const sc = { ...scope, ...r, row: r, rowNo }
    if (full && cardEval(full, sc)) return 1
    if (expr) { const v = Number(cardEval(expr, sc)); if (Number.isFinite(v) && v >= 1) return Math.min(6, Math.round(v)) }
    return base
  }
}
// grid tracks that fit every per-row count used (1 & 2 → 2, 2 & 3 → 6 …); a card spans tracks / its count
// Card Merge Rows Condition: key per record (null = own card). true → one key, so a run of consecutive "true"
// records shares one card (rowNo in (2,3) || rowNo in (6,7,8) → 2+3 one card, 6+7+8 one card); a text / number
// result merges consecutive records with the same value. null when the report has no condition.
function cardMergeKeyFn(report: any, scope: Record<string, any>): ((row: any, rowNo: number) => string | null) | null {
  const expr = String(report?.cardMergeExpr ?? '').trim()
  if (!expr) return null
  return (row: any, rowNo: number) => {
    const r: Record<string, any> = {}
    for (const k of Object.keys(row ?? {})) if (!k.startsWith('__')) r[k] = row[k]
    const v = cardEval(expr, { ...scope, ...r, row: r, rowNo })
    if (v === null || v === undefined || v === false || v === '' || v === 0) return null
    return v === true ? '\u0001' : 'v:' + String(v)
  }
}
// Table Row Condition: true → the record is shown as a normal table row inside the Card view
// (consecutive ones share one table). null when the report has no condition.
function cardTableRowFn(report: any, scope: Record<string, any>): ((row: any, rowNo: number) => boolean) | null {
  const expr = String(report?.cardTableRowExpr ?? '').trim()
  if (!expr) return null
  return (row: any, rowNo: number) => {
    const r: Record<string, any> = {}
    for (const k of Object.keys(row ?? {})) if (!k.startsWith('__')) r[k] = row[k]
    return !!cardEval(expr, { ...scope, ...r, row: r, rowNo })
  }
}
// Table Row Captions: "type=Item, column1=Qty, column6=" → header text per column for the Table Row
// Condition tables only (the cards keep the column captions). An empty caption hides that column there.
function cardTableCapsOf(report: any): Map<string, string> {
  const m = new Map<string, string>()
  for (const part of String(report?.cardTableCaptions ?? '').split(/[,\n;]/)) {
    const i = part.search(/[=:]/)
    if (i <= 0) continue
    const k = part.slice(0, i).trim()
    if (k) m.set(k, part.slice(i + 1).trim())
  }
  return m
}
// The Table Row Condition table's columns in the order the Table Row Captions list them; columns
// not listed follow in their report order.
function cardTableOrder<T extends { cname: string }>(cols: T[], caps: Map<string, string>): T[] {
  if (!caps.size) return cols
  const pos = new Map([...caps.keys()].map((k, i) => [k, i]))
  return cols.map((c, i) => ({ c, i })).sort((a, b) =>
    ((pos.get(a.c.cname) ?? caps.size + a.i) - (pos.get(b.c.cname) ?? caps.size + b.i))).map(x => x.c)
}
function cardLcm(ks: number[]): number {
  const g = (a: number, b: number): number => b ? g(b, a % b) : a
  return Math.min(60, ks.reduce((l, k) => k > 0 ? l * k / g(l, k) : l, 1))
}

// ── Print / PDF / Image of the Card view: one card per record, like the screen ─────────
function printCards(
  data: any[], cols: ColDef[], report: any, themeColor: string,
  resolveStr?: (s: string) => string, allReportCols?: ColDef[], perRow = 1, groupedRows?: any[],
): string {
  if (report?.__exprScope) setExprScope(report.__exprScope)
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
    return [colTextCss(c), color ? `color:${color}` : '', bold ? `font-weight:${bold}` : '', ital ? `font-style:${ital}` : '', cf.backgroundColor ? `background:${cf.backgroundColor}` : '',
      cf.textDecoration ? `text-decoration:${cf.textDecoration}` : '', cf.fontSize ? `font-size:${cf.fontSize}` : '',
      cf.fontFamily ? `font-family:${String(cf.fontFamily).replace(/"/g, "'")}` : '', cf.textTransform ? `text-transform:${cf.textTransform}` : ''].filter(Boolean).join(';')
  }
  const titles: string[] = [
    report?.rcaption ?? report?.rname ?? '',
    ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map((t: string) => resolveStr ? resolveStr(t) : t),
  ].filter(Boolean)
  const altRows = report?.altRowColor === true
  const lighten8 = (hex: string) => { const h = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#106ebe'; const r = parseInt(h.slice(1,3),16), g = parseInt(h.slice(3,5),16), b = parseInt(h.slice(5,7),16); return `rgb(${Math.round(r+(255-r)*.92)},${Math.round(g+(255-g)*.92)},${Math.round(b+(255-b)*.92)})` }
  const cardKs: number[] = []
  // Card Merge Rows: consecutive records with the same merge key → one card (pend = the card being collected)
  const mergeKey: ((row: any, rowNo: number) => string | null) | null = typeof report?.__cardMerge === 'function' ? report.__cardMerge : null
  let pend: { rows: any[]; n: number; key: string | null } | null = null
  // Table Row Condition: consecutive "true" records print as one table across the full width, like the screen
  const tableRow: ((row: any, rowNo: number) => boolean) | null = typeof report?.__cardTable === 'function' ? report.__cardTable : null
  const tCaps = cardTableCapsOf(report)
  let tpend: any[] = []
  const tableHtml = (rows: any[]) => {
    const tcols = cardTableOrder(cols, tCaps).filter(c => {
      if (tCaps.has(c.cname) && tCaps.get(c.cname) === '') return false
      return !hideEmpty || rows.some(r => !isBlank(cellExprVal(c, r)))
    })
    const numLike = (c: ColDef) => c.dataType === 'numeric' || rows.every(r => { const v = cellExprVal(c, r); return isBlank(v) || /^-?[\d,]*\.?\d+$/.test(String(v).trim()) })
    const al = (c: ColDef) => numLike(c) && (!c.alignment || (c.alignment === 'left' && c.dataType !== 'numeric')) ? 'right' : (c.alignment || 'left')
    const head = (c: ColDef) => tCaps.get(c.cname) ?? String(c.caption ?? '').trim()
    const showHead = tcols.some(c => head(c) !== '')
    return `<div class="ctbl"><table class="ctb">${showHead ? `<tr>${tcols.map(c => `<th style="text-align:${al(c)}">${esc(head(c))}</th>`).join('')}</tr>` : ''}${
      rows.map(r => `<tr>${tcols.map(c => `<td style="text-align:${al(c)};${colStyle(c, r)}">${esc(formatValue(cellExprVal(c, r), c))}</td>`).join('')}</tr>`).join('')}</table></div>`
  }
  const tFlush = (into: string[]) => { if (tpend.length) { into.push(tableHtml(tpend)); tpend = [] } }
  const cardPush = (into: string[], sp: () => number) => { if (pend) { into.push(cardHtml(pend.rows[0], pend.n, sp(), pend.rows.slice(1))); pend = null } }
  const runPush = (into: string[], sp: () => number) => { cardPush(into, sp); tFlush(into) }
  const addRow = (row: any, rowNo: number, into: string[], sp: () => number) => {
    if (tableRow?.(row, rowNo)) { cardPush(into, sp); tpend.push(row); return }
    tFlush(into)
    const key = mergeKey ? mergeKey(row, rowNo) : null
    if (key !== null && pend && pend.key === key) { pend.rows.push(row); return }
    runPush(into, sp); pend = { rows: [row], n: rowNo, key }
  }
  const cardHtml = (row: any, n: number, sp = n, more: any[] = []) => {   // sp: position in the current group (stripes restart per group); more: merged records
    const recParts: string[][] = []   // one list per record (Card Merge Rows: several records in this card)
    ;[row, ...more].forEach((row: any) => {
    const parts: string[] = []
    recParts.push(parts)
    cols.forEach((c, ci) => {
      const rawVal = cellExprVal(c, row)
      const valRawFmt = formatValue(rawVal, c)
      const val = (c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr)
        ? applyColFix(c, valRawFmt, { ...row, rowNo: n, [c.cname]: rawVal })
        : valRawFmt
      const stacked = (c.stackCols ?? []).map(sc => ({ sd: byName.get(sc), v: row[sc] })).filter(x => !isBlank(x.v))
      const empty = isBlank(rawVal) || (c.dataType !== 'image' && valRawFmt === '')
      if (empty && hideEmpty && !stacked.length) return
      let main: string
      if (c.dataType === 'image') {
        const img = empty ? '' : imgList(rawVal)
          .map(sv => `<img src="${esc(sv)}" style="width:60px;height:60px;object-fit:cover;border-radius:${c.imageShape === 'round' ? '50%' : '6px'};border:1px solid #e5e7eb;flex-shrink:0">`)
          .join('')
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
        const mainTxt = String(sp ? sp[0] : val)
        main = `<span style="${colStyle(c, row)}${cardNumTabHtml(mainTxt, esc) ? ';display:block' : ''}">${cardNumTabHtml(mainTxt, esc) ?? esc(mainTxt)}</span>` +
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
    })
    const alt = altRows && (sp - 1) % 2 === 1   // every other card (1st plain, 2nd colored …), same as the screen
    // Cards Per Row / Full Row Card Condition per record → span placeholder, filled in once all counts are known
    const k = typeof report?.__cardPer === 'function' ? report.__cardPer(row, n) : 0
    if (k) cardKs.push(k)
    // merged records: Merge Layout "column" → side by side (one column each); "row" → one below the other, dashed line between
    const mCols = report?.cardMergeDir === 'column' && recParts.length > 1
    const inner = mCols ? recParts.map(p => `<div class="cmc">${p.join('')}</div>`).join('') : recParts.map(p => p.join('')).join('<div class="cm"></div>')
    const st = [k ? `grid-column:span {{K${k}}}` : '', mCols ? `grid-template-columns:repeat(${recParts.length},minmax(0,1fr));column-gap:10px` : ''].filter(Boolean).join(';')
    return `<div class="card${alt ? ' alt' : ''}"${st ? ` style="${st}"` : ''}>${report?.cardRowNo === true ? `<span class="cn">${n}</span>` : ''}${inner}</div>`
  }
  // grand total card (numeric columns with Display Total)
  const totCols = cols.filter(c => isTotalCol(c))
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
        runPush(buf, () => ++gp); flush(); gp = 0
        const gc = byName.get(row.groupColumn)
        const cnt = (row.rows ?? []).length
        const showCnt = row.showCount === 'header' || row.showCount === 'both' || !row.showCount
        out += `<div class="gh l${Math.min(row.level ?? 0, 2)}"><span class="gcl">${esc(gc?.caption || row.groupColumn || '')}:</span> <b>${esc(row.groupValue ?? '')}</b>${showCnt ? ` <span class="gcl">(${cnt})</span>` : ''}</div>`
      } else if (row.__isDataRow) {
        addRow(row, ++cn, buf, () => ++gp)
      } else if (row.__groupTotal) {
        runPush(buf, () => ++gp); flush()
        const grows: any[] = row.rows ?? []
        const showTot = row.totalIn !== 'header'
        const tcs = cols.filter(c => isTotalCol(c))
        const sum = (c: ColDef) => c.noRepeat ? (grows.length ? evalColVal(c, grows[0]) || 0 : 0) : grows.reduce((t: number, r: any) => t + (evalColVal(c, r) || 0), 0)
        let f = `<div class="gf l${Math.min(row.level ?? 0, 2)}"><div class="gfr"><span class="gft">${esc(groupFooterLabel(row))}</span>${showTot ? tcs.map(c => chip(c.caption || c.cname, fmtTot(sum(c), c))).join('') : ''}</div>`
        for (const { efr, vals } of groupExtraFooter(row, cols, allReportCols ?? cols)) {
          f += `<div class="gfr gfe"><span class="gft">${esc(efr.caption ?? '')}</span>${Object.entries(vals).map(([k, v]) => { const cd = byName.get(k); return chip(cd?.caption || k, cd ? fmtTot(v, cd) : esc(v)) }).join('')}</div>`
        }
        out += f + '</div>'
      }
    }
    runPush(buf, () => ++gp); flush()
    body = out + (totals ? `<div class="grid">${totals}</div>` : '')
  } else {
    const fl: string[] = []; let fsp = 0
    data.forEach((r, i) => addRow(r, i + 1, fl, () => ++fsp))
    runPush(fl, () => ++fsp)
    body = `<div class="grid">${fl.join('')}${totals}</div>`
  }
  let gridN = n
  if (cardKs.length) { gridN = cardLcm(cardKs); body = body.replace(/\{\{K(\d)\}\}/g, (_m, k) => String(gridN / Number(k))) }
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
  .grid{display:grid;grid-template-columns:repeat(${gridN},minmax(0,1fr));gap:8px;margin-top:8px;align-items:stretch}
  .card{border:1px solid #d1d5db;border-radius:8px;padding:8px 10px;position:relative;break-inside:avoid;page-break-inside:avoid;background:#fff}
  .card.alt{background:${lighten8(tc)}}
  .cm{grid-column:1 / -1;border-top:1px dashed #d1d5db;margin:5px 0 3px}
  .cmc{display:grid;grid-template-columns:max-content auto minmax(0,1fr);column-gap:5px;row-gap:3px;align-content:start;min-width:0}
  .cmc+.cmc{border-left:1px dashed #d1d5db;padding-left:8px}
  .card.tot{grid-column:1 / -1;border-color:${tc}88;background:#f8fafc}
  .ctbl{grid-column:1 / -1;border:1px solid #d1d5db;border-radius:8px;overflow:hidden;background:#fff}
  .ctb{width:100%;border-collapse:collapse;font-size:12px}
  .ctb th{background:${tc};color:#fff;font-weight:700;padding:4px 8px;white-space:nowrap}
  .ctb td{padding:4px 8px;border-top:1px solid #eef0f4;font-variant-numeric:tabular-nums}
  .ctb tr{break-inside:avoid;page-break-inside:avoid}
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

async function exportExcel(data: any[], allCols: ColDef[], title: string, themeColor: string, titles: string[] = [], groupedRows?: any[], groups?: any[], allReportCols?: ColDef[], summaryVals: Record<string, any>[] = [], summaryColor = '#8b1a1a',
  /** Report Properties → Grand Total (Σ). Off: the sheet has no Grand Total row. */
  grandTotal = true) {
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
        // signDisplay for numeric — accounting mode exports as string with brackets; others export raw number
        const signMode = c.signDisplay ?? 'default'
        const hasColFix = !!(c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr)
        // If prefix/suffix set OR sign mode forces string → export as string (not raw number)
        const excelIsNum = isNum && !hasColFix && signMode !== 'accounting' && signMode !== 'always' && signMode !== 'never'
        // stackSep: split value by separator → join with newline for Excel multi-line cell
        const hasStack = !isNum && c.stackSep && rawV !== null && rawV !== undefined && rawV !== '' && String(rawV).includes(c.stackSep)
        const displayVBase = excelIsNum
          ? (numV !== null ? numV : 0)
          : isNum && numV !== null
            ? formatValue(rawV, c)   // always/never/accounting → formatted string
            : isNum
              ? 0
              : hasStack
                ? String(rawV).split(c.stackSep!).map(t => t.trim()).join('\n')
                : (rawV === null || rawV === undefined || rawV === '' ? '' : formatValue(rawV, c))
        // Apply prefix/suffix for string cells (numeric raw-number cells keep as number for Excel formatting)
        const displayV = !excelIsNum && (c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr) && displayVBase !== '' && displayVBase !== 0
          ? applyColFix(c, String(displayVBase), { ...row, rowNo: ri, [c.cname]: rawV })
          : displayVBase
        rv.push(displayV)
        let cs = DATA_S(ri % 2, c, excelIsNum)
        if (hasStack) cs = { ...cs, alignment: { ...cs.alignment, wrapText: true } as any }
        if (c.condFormat?.length) {
          for (const cf of c.condFormat) {
            if (!cf.condition?.trim()) continue
            try {
              if (condMatch(cf.condition, row)) {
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
              if (isTotalCol(c))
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
            if (isTotalCol(c)) {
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
            cols.forEach(c => { if(isTotalCol(c)) colSums2[c.cname]=c.noRepeat?(srcRows2.length?evalColVal(c,srcRows2[0])||0:0):srcRows2.reduce((s:number,r:any)=>s+(evalColVal(c,r)||0),0) })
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

    // Grand total row — computed from raw data (group header rows would double-count).
    // Skipped entirely when Report Properties → Grand Total (Σ) is off, the same
    // as the screen and the print.
    if (grandTotal) {
      const grandTotals: Record<string,number> = {}
      cols.forEach(c => {
        if (isTotalCol(c))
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
// Sub reports load every detail row at once (eager: one query for the whole report) — the
// server's default 500-row cap meant later masters showed no details
// Columns that get a total — the screen grand total takes Display Total columns of numeric OR
// character type (Oracle / text SQL often types amounts as character); Excel, print and card
// export took numeric only, so those amounts had a total on screen and a blank in the export.
/** Tag (pill) colour of a value: its own colour, else the column's default, else the theme. */
function tagColorOf(c: { tagColor?: string; tagColors?: Record<string, string> }, raw: any, _theme?: string): string {
  // match ignoring case and surrounding spaces / tabs on BOTH sides — a value pasted into the
  // designer was saved as "\tARAVIND" and never matched the cell's "ARAVIND"
  const v = String(raw ?? '').trim().toLowerCase()
  for (const [k, col] of Object.entries(c.tagColors || {})) if (col && k.trim().toLowerCase() === v) return col
  // same default the designer shows (its Default swatch is #0747bd when nothing was picked)
  return c.tagColor || '#0747bd'
}
function TagPill({ color, children }: { color: string; children: React.ReactNode }) {
  return <span style={{ display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'middle',
    padding: '1px 10px', borderRadius: 999, fontSize: '0.88em', fontWeight: 600, lineHeight: 1.6,
    color, background: color + '1f', border: `1px solid ${color}55`, whiteSpace: 'nowrap' }}>{children}</span>
}
function isTotalCol(c: { displayToatl?: boolean; dataType?: string }): boolean {
  return !!c.displayToatl && (c.dataType === 'numeric' || c.dataType === 'character')
}
const SUB_ROW_LIMIT = 100000
// runReport sends dates as YYYY-MM-DD; sub reports and tooltips passed the raw DD/MM/YYYY
// parameter values, which Postgres (month-first) read as 05/03 → 3 May, 25/03 → error.
const isoDateParams = (p: Record<string, any>): Record<string, any> => {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(p || {})) {
    if (typeof v === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(v)) { const [d, m, y] = v.split('/'); out[k] = `${y}-${m}-${d}` }
    else out[k] = v
  }
  return out
}
const trackedSelectparam: typeof selectparam = (app, sql, params) => {
  paramListLoads.n++
  return selectparam(app, sql, params).finally(() => { paramListLoads.n = Math.max(0, paramListLoads.n - 1) })
}

/**
 * A report parameter value as the database wants it. Dates are held as
 * DD/MM/YYYY on screen; PostgreSQL reads an unqualified date by DateStyle, so
 * '01/04/2026' is either rejected or read as a different day. The main report
 * SQL already converts them — a parameter's OWN SQL has to do the same, or a
 * `:sdate` inside a Select or Input query goes out in the wrong format.
 */
function paramForSql(v: any): any {
  if (Array.isArray(v)) return v.join(',')
  if (typeof v === 'string') {
    const dmy = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`
  }
  return v ?? ''
}

/**
 * A date parameter holds DD/MM/YYYY. Turn what the database sent into that.
 *
 * A DATE column arrives as a bare 'YYYY-MM-DD' and is taken exactly as
 * written — reading it through Date() would make it UTC midnight and shift it
 * a day west of Greenwich.
 *
 * A timestamp arrives in UTC: node-pg builds the Date in the server's own zone
 * and res.json() then writes it as UTC, so midnight on 01-04-2026 in IST goes
 * out as '2026-03-31T18:30:00.000Z'. Slicing the first ten characters off that
 * gives the day before, so it is parsed and re-read in the browser's zone.
 *
 * Anything else (already DD/MM/YYYY, or free text) returns null — leave it be.
 */
function toParamDate(v: any): string | null {
  const s = String(v ?? '').trim()
  if (!s) return null
  const bare = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (bare) return `${bare[3]}/${bare[2]}/${bare[1]}`
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(s)) {
    const d = new Date(s)
    if (!isNaN(d.getTime()))
      return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
  }
  return null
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
// Card field value "📦 Total Quantity<TAB>: 16.000" (label, tab, optional colon, a number) → the label and
// colon stay on the tab stop and the number is pinned to the card's right edge, so amounts line up at any
// card width without LPAD padding. Text values ("🏢 Company<TAB>: BEST SOFT") are left as they are.
const CARD_NUM_TAB = /^([^\t]*)\t[\s ]*(:)?[\s ]*(-?[\d,]*\.?\d+(?:\s*(?:Dr|Cr|%))?)[\s ]*$/
function cardNumTab(text: any): React.ReactNode | null {
  const m = typeof text === 'string' ? CARD_NUM_TAB.exec(text) : null
  if (!m) return null
  return <span style={{ display:'flex', alignItems:'baseline', gap:8 }}>
    <span style={{ whiteSpace:'pre', tabSize:'13em' as any, minWidth:0 }}>{m[1]}{m[2] ? '\t:' : ''}</span>
    <span style={{ flex:1, textAlign:'right', whiteSpace:'pre', fontVariantNumeric:'tabular-nums' }}>{m[3]}</span>
  </span>
}
function cardNumTabHtml(text: string, esc: (x: any) => string): string | null {
  const m = CARD_NUM_TAB.exec(text)
  if (!m) return null
  return `<span style="display:flex;align-items:baseline;gap:8px"><span style="white-space:pre;tab-size:13em">${esc(m[1])}${m[2] ? '\t:' : ''}</span><span style="flex:1;text-align:right;white-space:pre;font-variant-numeric:tabular-nums">${esc(m[3])}</span></span>`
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

/**
 * Date parameter with its own calendar popup — Clear · Today · Apply. Picking a day only marks it;
 * the value is set (and, for header params, the report runs) when Apply is pressed (or a day is
 * double-clicked). The browser's own picker has no Apply, so every click ran the report. A date
 * typed into the box is set on Enter or when the box is left — not on each digit.
 */
function ParamDateInput({ iso, baseStyle, onCommit }: {
  iso: string                      // YYYY-MM-DD or ''
  baseStyle: React.CSSProperties
  onCommit: (iso: string) => void  // '' = cleared
}) {
  const primary = 'var(--css-primary, #0d5eaa)'
  const [typed, setTyped] = useState(iso)
  useEffect(() => { setTyped(iso) }, [iso])
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(iso)
  const [view, setView] = useState(() => { const d = iso ? new Date(iso + 'T00:00:00') : new Date(); return { y: d.getFullYear(), m: d.getMonth() } })
  const wrapRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const pad = (n: number) => String(n).padStart(2, '0')
  const toIso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
  const todayIso = (() => { const t = new Date(); return toIso(t.getFullYear(), t.getMonth(), t.getDate()) })()
  const validIso = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1900
  const commitTyped = () => {
    if (typed === iso) return
    if (!typed) { onCommit(''); return }
    if (validIso(typed)) onCommit(typed); else setTyped(iso)
  }
  const openPicker = () => {
    const base = validIso(typed) ? typed : iso
    setPending(base)
    const d = base ? new Date(base + 'T00:00:00') : new Date()
    setView({ y: d.getFullYear(), m: d.getMonth() })
    const r = wrapRef.current?.getBoundingClientRect()
    if (r) {
      const W = 264, H = 330
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - W - 8)), top: r.bottom + 4 + H > window.innerHeight ? Math.max(8, r.top - H - 4) : r.bottom + 4 })
    }
    setOpen(true)
  }
  const apply = (v = pending) => { setOpen(false); if (v !== iso) onCommit(v) }
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (popRef.current?.contains(e.target as Node) || wrapRef.current?.contains(e.target as Node)) return
      setOpen(false)                       // outside click: close without applying
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply() }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [open, pending])   // eslint-disable-line react-hooks/exhaustive-deps

  // the month grid: 6 weeks from the Sunday on / before the 1st
  const first = new Date(view.y, view.m, 1)
  const start = new Date(view.y, view.m, 1 - first.getDay())
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
  const monthName = first.toLocaleString(undefined, { month: 'long', year: 'numeric' })
  const navBtn: React.CSSProperties = { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, color: '#374151', padding: '2px 8px', borderRadius: 4 }

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <style>{`.css-pdate::-webkit-calendar-picker-indicator{display:none}`}</style>
      <input type="date" className="css-pdate" value={typed}
        onChange={e => setTyped(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); commitTyped() }
          else if ((e.key === 'ArrowDown' && e.altKey) || e.key === 'F4') { e.preventDefault(); openPicker() }
        }}
        style={{ ...baseStyle, paddingRight: 36 }}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => { e.currentTarget.style.borderColor = '#d1d5db'; commitTyped() }} />
      <button type="button" aria-label="Open calendar" title="Calendar (Alt+↓)"
        onMouseDown={e => e.preventDefault()}
        onClick={() => (open ? setOpen(false) : openPicker())}
        style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'transparent', cursor: 'pointer', padding: 4, lineHeight: 0 }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={open ? '#0747bd' : '#6b7280'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
      </button>
      {open && pos && createPortal(
        <div ref={popRef} role="dialog" aria-label="Choose date"
          style={{ position: 'fixed', left: pos.left, top: pos.top, width: 264, zIndex: 10000, background: '#fff', border: '1px solid #e2e8f0',
            borderRadius: 8, boxShadow: '0 10px 28px rgba(15,23,42,.18)', padding: 10, fontFamily: "'Outfit',sans-serif", userSelect: 'none' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <button type="button" style={navBtn} aria-label="Previous month" onClick={() => setView(v => v.m === 0 ? { y: v.y - 1, m: 11 } : { y: v.y, m: v.m - 1 })}>‹</button>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>{monthName}</span>
            <button type="button" style={navBtn} aria-label="Next month" onClick={() => setView(v => v.m === 11 ? { y: v.y + 1, m: 0 } : { y: v.y, m: v.m + 1 })}>›</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(d => <div key={d} style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', padding: '4px 0' }}>{d}</div>)}
            {days.map(d => {
              const di = toIso(d.getFullYear(), d.getMonth(), d.getDate())
              const inMonth = d.getMonth() === view.m
              const sel = di === pending, today = di === todayIso
              return (
                <button key={di} type="button" aria-label={di} aria-pressed={sel}
                  onClick={() => setPending(di)} onDoubleClick={() => apply(di)}
                  style={{ border: today && !sel ? `1px solid ${primary}` : '1px solid transparent', borderRadius: 4, padding: '5px 0', fontSize: 12, cursor: 'pointer',
                    background: sel ? primary : 'transparent', color: sel ? '#fff' : inMonth ? '#111827' : '#9ca3af', fontWeight: sel ? 700 : 400 }}>
                  {d.getDate()}
                </button>
              )
            })}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 8, borderTop: '1px solid #f1f5f9', paddingTop: 8 }}>
            <button type="button" onClick={() => setPending('')}
              style={{ border: 'none', background: 'transparent', color: '#6b7280', fontSize: 12, cursor: 'pointer', padding: '4px 6px' }}>Clear</button>
            <button type="button" onClick={() => { setPending(todayIso); const t = new Date(); setView({ y: t.getFullYear(), m: t.getMonth() }) }}
              style={{ border: 'none', background: 'transparent', color: primary, fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: '4px 6px' }}>Today</button>
            <button type="button" onClick={() => apply()}
              style={{ border: 'none', background: primary, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: '5px 16px', borderRadius: 5 }}>Apply</button>
          </div>
        </div>, document.body)}
    </div>
  )
}

function ParamField({ p, value, onChange, app, allValues, appVars, onParamChange, onApplyParams, onParamHidden, fed }: {
  p: ParamDef; value: any; onChange: (v: any) => void; app: string
  /** setParamHidden(name | [names], hidden) for the Button Action script */
  onParamHidden?: (names: string | string[], hidden?: boolean) => void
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
    const matches = p.paramSql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []
    return [...new Set(matches.map(m => m.slice(1)))]
  }, [p.paramSql])

  const relevantValues = safeStringify(
    sqlParamKeys.reduce<Record<string, any>>((acc, k) => {
      acc[k] = allValues?.[k] ?? appVars?.[k]
      return acc
    }, {})
  )

  useEffect(() => {
    // Input has no list to fill, so its SQL supplies the box's VALUE — a
    // default straight from the database, which a Parameter Expression cannot
    // reach (that one only sees app variables and the built-ins). The first
    // column of the first row is taken, and it re-runs whenever a `:param` the
    // SQL refers to changes, exactly like a Select list does.
    if (p.paramModeOfEntry === 'Input') {
      if (!p.paramSql?.trim()) return
      let dead = false
      setLoading(true)
      const params: Record<string, any> = {}
      Object.entries(appVars ?? {}).forEach(([k, v]) => { params[k] = paramForSql(v) })
      Object.entries(allValues ?? {}).forEach(([k, v]) => { params[k] = paramForSql(v) })
      trackedSelectparam(app, p.paramSql, params).then(res => {
        if (dead) return
        const rows: any[] = res.data?.Data?.[0] ?? []
        const meta: any[] = res.data?.Data?.[1] ?? []
        if (!rows.length) return                       // no row — leave what is in the box
        const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
        const raw = rows[0]?.[k1]
        if (raw === undefined || raw === null) return
        if (fed) return                                // a value passed in by a link wins
        let v = String(raw)
        // date params hold DD/MM/YYYY — and a timestamp has to be read in the
        // browser's zone, not sliced, or it lands a day early
        if (p.paramDataType === 'date') v = toParamDate(raw) ?? v
        if (String(valueRef.current ?? '') === v) return
        onChange(v)
      }).catch((e: any) => {
        console.warn(`[report param] SQL of "${p.paramName}" failed:`, e?.response?.data?.message ?? e?.message ?? e)
      }).finally(() => { if (!dead) setLoading(false) })
      return () => { dead = true }
    }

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
      // a value passed in by a link that the list does not hold is still shown,
      // so the box carries what the report will actually run with
      setOpts(fed && value && !o.some(x => x.value === String(value))
        ? [{ label: String(value), value: String(value) }, ...o]
        : o)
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
        params[k] = paramForSql(v)
      })
      // All current param values (always included — they take precedence)
      Object.entries(allValues ?? {}).forEach(([k, v]) => {
        params[k] = paramForSql(v)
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
          if (fed && currentValue !== undefined && currentValue !== null && currentValue !== '') {
            // Passed in by a link / report action — it wins over the Parameter
            // Expression and over the first option. A value the list does not
            // hold is still kept: the list may be filtered by another parameter
            // that has not settled, or paged by live search. It is added to the
            // options so the box can show it rather than going blank.
            if (currentInOpts) {
              if (currentInOpts.value !== String(currentValue)) onChange(currentInOpts.value)   // label given → its value
            } else {
              setOpts(prev => prev.some((x: any) => x.value === String(currentValue))
                ? prev
                : [{ label: String(currentValue), value: String(currentValue) }, ...prev])
            }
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
          (p.paramSql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1).toLowerCase())
        )
        const params2: Record<string, any> = {}
        Object.entries(appVars ?? {}).forEach(([k, v]) => {
          if (sqlTokens2.has(k.toLowerCase())) params2[k] = paramForSql(v)
        })
        Object.entries(allValues ?? {}).forEach(([k, v]) => {
          params2[k] = paramForSql(v)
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
          (p.paramSql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1).toLowerCase())
        )
        const params3: Record<string, any> = {}
        Object.entries(appVars ?? {}).forEach(([k, v]) => {
          if (sqlTokens3.has(k.toLowerCase())) params3[k] = paramForSql(v)
        })
        Object.entries(allValues ?? {}).forEach(([k, v]) => {
          params3[k] = paramForSql(v)
        })
        // Wrap original SQL to filter by search term on the label column.
        // Strip ORDER BY from the inner query first — Oracle disallows ORDER BY
        // inside a subquery (e.g. 'select ... union ... order by 1' wrapped in
        // 'select * from (...) where ...' causes ORA-00907 / invalid query).
        // Only the query's own (last, top-level) ORDER BY goes, all of it — 'order by o, mname'
        // used to lose just its first key, leaving '... t mname' and a broken query.
        const innerSql = (() => {
          const sql = p.paramSql.trim().replace(/;+\s*$/, '')
          const all = [...sql.matchAll(/\border\s+by\b/gi)]
          const last = all[all.length - 1]
          if (!last || last.index === undefined) return sql
          const tail = sql.slice(last.index)
          let depth = 0
          for (const ch of tail) { if (ch === '(') depth++; else if (ch === ')' && --depth < 0) return sql }   // inside a sub-query
          return depth === 0 ? sql.slice(0, last.index).trimEnd() : sql
        })()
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
    return <ParamDateInput iso={String(iso)} baseStyle={s}
      onCommit={v => { if (!v) { onChange(''); return }; const [y, m, d] = v.split('-'); onChange(`${d}/${m}/${y}`) }} />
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
      // show / hide parameters: setParamHidden('name', true) · setParamHidden(['a', 'b'], false)
      const setParamHidden = (names: string | string[], hidden: boolean = true) => onParamHidden?.(names, hidden)
      try {
        // eslint-disable-next-line no-new-func
        const fn = new Function('setParamValue', 'getParamValue', 'applyParams', 'setParamHidden', p.paramButtonAction)
        await fn(setParamValue, getParamValue, applyParams, setParamHidden)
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

/**
 * ⚙ Configure (Tally F12): the parameters marked "Config Screen". A Yes/No list is a switch, a short
 * list (≤ 4 options) is a row of option buttons, anything else the usual parameter field. Apply re-runs
 * the report with the new values (OnParameterDone fires, so an action can show / hide columns).
 */
function ConfigModal({ params, values, onApply, onCancel, app, appVars }: {
  params: ParamDef[]; values: Record<string, any>
  onApply: (vals: Record<string, any>) => void; onCancel: () => void
  app: string; appVars?: Record<string, any>
}) {
  const [vals, setVals] = useState<Record<string, any>>(() => {
    const o: Record<string, any> = {}
    params.forEach(p => { o[p.paramName] = values[p.paramName] ?? '' })
    return o
  })
  const set = (k: string, v: any) => setVals(prev => ({ ...prev, [k]: v }))
  const optsOf = (p: ParamDef) => p.listType === 'list' && p.paramList
    ? String(p.paramList).split(',').map(x => x.trim()).filter(Boolean) : []
  const isYesNo = (o: string[]) => o.length === 2 && o.every(x => /^(yes|no)$/i.test(x))
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel() }
      else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); onApply(vals) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [vals, onApply, onCancel])
  const primary = 'var(--css-primary, #0d5eaa)'
  return (
    <div role="dialog" aria-modal="true" aria-label="Configure"
      style={{ position:'fixed', inset:0, zIndex:1000, background:'rgba(15,23,42,.35)', display:'flex', alignItems:'center', justifyContent:'center', padding:16, fontFamily:"'Outfit',sans-serif" }}
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div style={{ width:'min(440px, 100%)', maxHeight:'85vh', background:'#fff', borderRadius:10, boxShadow:'0 20px 60px rgba(0,0,0,.25)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
        <div style={{ padding:'12px 16px', borderBottom:'1px solid #f3f4f6', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
          <span style={{ fontSize:15, fontWeight:700, color:'#111827' }}>⚙ Configure</span>
          <button onClick={onCancel} aria-label="Close" title="Close (Esc)"
            style={{ background:'none', border:'none', cursor:'pointer', color:'#9ca3af', fontSize:16, lineHeight:1 }}>✕</button>
        </div>
        <div style={{ padding:'4px 16px', overflowY:'auto', flex:1 }}>
          {params.map(p => {
            const o = optsOf(p)
            const v = String(vals[p.paramName] ?? '')
            const label = liveCaption(p.paramCaption, { ...values, ...vals }, appVars) || p.paramName
            let ctl: React.ReactNode
            if (isYesNo(o)) {
              const on = /^yes$/i.test(v)
              const yes = o.find(x => /^yes$/i.test(x))!, no = o.find(x => /^no$/i.test(x))!
              ctl = (
                <button role="switch" aria-checked={on} aria-label={label} onClick={() => set(p.paramName, on ? no : yes)}
                  style={{ width:42, height:24, borderRadius:12, border:'none', cursor:'pointer', position:'relative', flexShrink:0,
                    background: on ? primary : '#d1d5db', transition:'background .15s' }}>
                  <span style={{ position:'absolute', top:3, left: on ? 21 : 3, width:18, height:18, borderRadius:'50%', background:'#fff',
                    boxShadow:'0 1px 3px rgba(0,0,0,.3)', transition:'left .15s' }} />
                </button>
              )
            } else if (o.length > 1 && o.length <= 4) {
              ctl = (
                <div role="radiogroup" aria-label={label} style={{ display:'inline-flex', border:'1px solid #d1d5db', borderRadius:6, overflow:'hidden', flexShrink:0 }}>
                  {o.map((x, i) => {
                    const act = x === v
                    return (
                      <button key={x} role="radio" aria-checked={act} onClick={() => set(p.paramName, x)}
                        style={{ padding:'5px 12px', fontSize:13, fontWeight: act ? 600 : 500, cursor:'pointer', border:'none',
                          borderLeft: i ? '1px solid #d1d5db' : 'none', background: act ? primary : '#fff', color: act ? '#fff' : '#374151' }}>{x}</button>
                    )
                  })}
                </div>
              )
            } else {
              ctl = (
                <div style={{ width:180, flexShrink:0 }}>
                  <ParamField p={p} value={vals[p.paramName] ?? ''} onChange={x => set(p.paramName, x)} app={app}
                    allValues={{ ...values, ...vals }} appVars={appVars} onParamChange={set} />
                </div>
              )
            }
            return (
              <div key={p.paramName} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:16, padding:'11px 0', borderBottom:'1px solid #f3f4f6' }}>
                <span style={{ fontSize:13, fontWeight:500, color:'#374151' }}>{label}</span>
                {ctl}
              </div>
            )
          })}
        </div>
        <div style={{ padding:'10px 16px', borderTop:'1px solid #f3f4f6', display:'flex', justifyContent:'flex-end', gap:8 }}>
          <button onClick={onCancel}
            style={{ padding:'7px 16px', background:'#fff', color:'#374151', border:'1px solid #d1d5db', borderRadius:6, fontSize:13, fontWeight:500, cursor:'pointer' }}>Cancel</button>
          <button onClick={() => onApply(vals)}
            style={{ padding:'7px 18px', background:primary, color:'#fff', border:'none', borderRadius:6, fontSize:13, fontWeight:600, cursor:'pointer' }}>Apply</button>
        </div>
      </div>
    </div>
  )
}

function ParamModal({ params, values, onChange, onApply, onCancel, cols = 1, appVars, fedNames, onParamHidden }: {
  fedNames?: Set<string>
  onParamHidden?: (names: string | string[], hidden?: boolean) => void
  params: ParamDef[]; values: Record<string,any>
  onChange: (k:string,v:any)=>void; onApply:()=>void; onCancel:()=>void
  cols?: 1 | 2 | 3 | 4
  appVars?: Record<string, any>
}) {
  const { app } = useAuthStore()
  const visible = params.filter(p => !p.paramHidden && !p.paramConfig && p.paramModeOfEntry !== 'Button')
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
              <ParamField p={p} value={values[p.paramName]} onChange={v=>onChange(p.paramName,v)} app={app!} allValues={values} appVars={appVars} fed={fedNames?.has(String(p.paramName).toLowerCase())} onParamChange={(name, val) => onChange(name, val)} onParamHidden={onParamHidden} onApplyParams={(overrides) => { if (overrides) Object.entries(overrides).forEach(([k,v]) => onChange(k,v)); onApply() }} />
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
function TaskDropdownBtn({ label, items, onItemClick, btnStyle, captionOf }: {
  label: string; items: any[]
  onItemClick: (t: any) => void; btnStyle: React.CSSProperties
  /** A task's caption may be an expression — resolved by the caller. */
  captionOf?: (t: any) => string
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
              {captionOf ? captionOf(t) : t.caption}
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
            ? <ReportViewer
                autoRun
                feedParams={info.params}
                report={{ ...page, paramData: (page.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: info.params[p.paramName] ?? p.paramDefaultValue })) }} />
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
const cellOptCache = new Map<string, Promise<CellOption[]>>()
// Display labels per report row (select → option label, date → DD/MM/YYYY), keyed by the row object;
// the action scope's { value, label } wrappers use them. Nothing is added to the row's columns.
const editedLabels = new WeakMap<object, Record<string, string>>()
/**
 * The selected option of each editable Select cell, keyed by the row object an
 * action received. The row's own column keeps the id — changing it to an object
 * would reach SQL commands and saved values — so the option is published beside
 * it as `<column>_option`, with `value`, `label` and every column of the
 * options SQL on it.
 */
const selectedOptions = new WeakMap<object, Record<string, CellOption>>()
function addCellOptions(row: any, opts?: Record<string, CellOption>) {
  if (!row || !opts || !Object.keys(opts).length) return row
  selectedOptions.set(row, { ...opts })
  for (const [col, o] of Object.entries(opts)) {
    const k = `${col}_option`
    if (!(k in row)) row[k] = o
  }
  return row
}

/**
 * One row of an editable Select cell's option list: the id and the display
 * label a cell needs, plus every column the options SQL returned so an action
 * can read the whole selected option.
 */
type CellOption = { value: string; label: string; [col: string]: any }

function loadCellOptions(app: string, sql: string, values: Record<string, any>) {
  const names = Array.from(new Set((sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(m => m.slice(1).toLowerCase())))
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
      // Every column of the options SQL is kept on the option, in both cases,
      // so an action can read the whole selected row — the same shape a form's
      // reference field hands a script. value/label are written last so they
      // keep their meaning even if the SQL has columns of those names.
      return rows.map(r => {
        const o: CellOption = { value: '', label: '' }
        Object.keys(r).forEach(c => { o[c] = r[c]; o[c.toUpperCase()] = r[c] })
        o.value = String(r[k1] ?? ''); o.label = String(r[k2] ?? '')
        return o
      })
    }).catch(e => { cellOptCache.delete(key); console.warn('[editable cell] options SQL failed:', e?.response?.data?.message ?? e?.message); return [] }))
  }
  return cellOptCache.get(key)!
}

function SelectCell({ initialValue, onEnter, themeColor, alignment, listType, sql, list, app, values, onLabel, onResolve, onOption }: {
  initialValue: string
  /** `option` is the whole selected row of the options SQL — actions read it. */
  onEnter: (val: any, label?: string, option?: CellOption) => void
  themeColor: string; alignment?: string
  listType?: 'sql' | 'list'; sql?: string; list?: string; app: string; values: Record<string, any>
  onLabel?: (label: string) => void
  /**
   * The cell's value arrived as a label rather than an id and the option list
   * identified it — a column Expression yielding a parameter's text, say.
   * Reports the id so the row an action receives carries the same value a
   * chosen option would, instead of the label text.
   */
  onResolve?: (value: string, label: string, option?: CellOption) => void
  /** The option matching the cell's value, as soon as the list has loaded. */
  onOption?: (option: CellOption | null) => void
}) {
  const [val, setVal] = useState(String(initialValue ?? ''))
  const [opts, setOpts] = useState<CellOption[] | null>(
    listType === 'sql' ? null : String(list ?? '').split(',').map(x => x.trim()).filter(Boolean).map(x => ({ value: x, label: x })))
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number } | null>(null)
  const cellRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // React keeps a row's components alive and hands them the next row when the
  // table re-sorts, filters or recycles a row, and useState only reads its
  // argument on the first render — so without this the cell went on showing the
  // party belonging to whichever row used to be in that slot.
  const seenInit = useRef(String(initialValue ?? ''))
  useEffect(() => {
    const next = String(initialValue ?? '')
    if (next === seenInit.current) return
    seenInit.current = next
    setVal(next)
  }, [initialValue])

  const valuesKey = listType === 'sql' ? JSON.stringify(values) : ''
  useEffect(() => {
    if (listType !== 'sql' || !sql?.trim()) return
    let alive = true
    loadCellOptions(app, sql, values).then(o => { if (alive) setOpts(o) })
    return () => { alive = false }
  }, [listType, sql, app, valuesKey])  // eslint-disable-line react-hooks/exhaustive-deps

  // A value that is not an option id may still name one: an Expression column
  // set from a report parameter holds the party's name, while a cell the user
  // picked holds its masterid. Matching by label pins both rows to the id, so
  // the cell shows the right option and an action script reads one value shape.
  const byLabel = useMemo(() => {
    const v = String(val ?? '').trim()
    if (!opts?.length || !v || opts.some(o => o.value === val)) return null
    const hit = opts.filter(o => String(o.label ?? '').trim().toLowerCase() === v.toLowerCase())
    return hit.length === 1 ? hit[0] : null      // ambiguous labels are left alone
  }, [opts, val])
  useEffect(() => {
    if (!byLabel) return
    setVal(byLabel.value)
    onResolve?.(byLabel.value, byLabel.label, byLabel)
  }, [byLabel?.value])   // eslint-disable-line react-hooks/exhaustive-deps

  // the current value stays selectable even when the list no longer contains it
  const all = opts && val && !opts.some(o => o.value === val) ? [{ value: val, label: val }, ...opts] : (opts ?? [])
  const label = all.find(o => o.value === val)?.label ?? val
  // the row's label for this column is known as soon as the options are — actions fired from any cell use it
  useEffect(() => { if (opts !== null && onLabel) onLabel(label) }, [opts, label])  // eslint-disable-line react-hooks/exhaustive-deps
  // and so is the option itself, which is what an action reads as <column>_option
  const option = opts?.find(o => o.value === val) ?? null
  useEffect(() => { if (opts !== null && onOption) onOption(option) }, [opts, option?.value])  // eslint-disable-line react-hooks/exhaustive-deps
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
  // choosing saves at once, and hands the action the whole option
  const choose = (v: string) => { setVal(v); setOpen(false); onEnter(v, all.find(o => o.value === v)?.label ?? v, opts?.find(o => o.value === v)) }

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

function EditableCell({ initialValue, onEnter, onSave, themeColor, dataType, alignment, decimal, caption }: {
  initialValue: string
  /** the column caption — title of the double-click entry popup */
  caption?: string
  onEnter: (val: any, label?: string) => void
  /** Leaving the cell keeps what was typed (no Enter action). Without it a value typed and then
   *  left by clicking a row / an action button was lost — Yarn GRN Pending's Party Dc No never
   *  reached the Yarn GRN screen. */
  onSave?: (val: any) => void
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
  // the row under this cell can change when the table re-sorts or filters; the
  // value follows it, instead of keeping the one it was first mounted with
  const seenInit = useRef(start)
  useEffect(() => {
    if (start === seenInit.current) return
    seenInit.current = start
    if (document.activeElement !== inputRef.current) setVal(start)   // never while it is being typed in
  }, [start])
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
  /** Enter (or OK in the entry popup): returns false when the number is not valid */
  const commit = (v: string = val): boolean => {
    if (isNum) {
      if (v !== '' && (v === '-' || v === '.' || !Number.isFinite(Number(v)))) { flash(); return false }
      const key = normNum(v)
      if (key === lastValue.current) return true
      lastValue.current = key
      onEnter(key === '' ? '' : Number(key)); return true
    }
    if (isDate) { commitDate(v); return true }
    if (v === lastValue.current) return true
    lastValue.current = v
    onEnter(v); return true
  }
  // Double-click → entry popup: type the value in a bigger box, OK puts it in the cell and runs the
  // Enter action (same as Enter in the cell); Cancel / Esc leaves the cell as it was
  const [pop, setPop] = useState<string | null>(null)
  const [popBad, setPopBad] = useState(false)
  const popRef = useRef<any>(null)
  // text (Remarks …): a big wrapping box the user can drag to resize; its size is kept per column
  const isText = !isNum && !isDate
  const sizeKey = `css-cellpop:${caption || 'value'}`
  const popSize = (() => { try { const s = JSON.parse(localStorage.getItem(sizeKey) || 'null'); return s && s.w > 0 ? s : null } catch { return null } })()
  // dragging the ◢ corner: the size is saved as it changes (the corner's mouse-up never reaches the box)
  useEffect(() => {
    if (pop === null || !isText) return
    const el = popRef.current as HTMLElement | null
    if (!el || typeof ResizeObserver === 'undefined') return
    const start = `${el.offsetWidth}x${el.offsetHeight}`
    const ro = new ResizeObserver(() => {
      if (`${el.offsetWidth}x${el.offsetHeight}` === start) return
      try { localStorage.setItem(sizeKey, JSON.stringify({ w: el.offsetWidth, h: el.offsetHeight })) } catch { /* private mode */ }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [pop !== null, isText, sizeKey])
  useEffect(() => { if (pop !== null) setTimeout(() => { popRef.current?.focus(); popRef.current?.select?.() }, 30) }, [pop !== null])
  const popOk = () => {
    if (pop === null) return
    if (isNum && pop !== '' && (pop === '-' || pop === '.' || !Number.isFinite(Number(pop)))) { setPopBad(true); setTimeout(() => setPopBad(false), 450); return }
    setVal(pop)
    if (commit(pop)) setPop(null)
  }
  // blur: keep the typed value in the row (Enter still runs the Enter action — lastValue is untouched)
  const lastSaved = useRef<string>(isNum ? normNum(start) : start)
  const saveOnly = (v: string) => {
    if (!onSave || isDate) return
    if (isNum) {
      if (v !== '' && (v === '-' || v === '.' || !Number.isFinite(Number(v)))) return
      const key = normNum(v)
      if (key === lastSaved.current || key === lastValue.current) return
      lastSaved.current = key
      return onSave(key === '' ? '' : Number(key))
    }
    if (v === lastSaved.current || v === lastValue.current) return
    lastSaved.current = v
    onSave(v)
  }
  return (
    <>
    <input
      ref={inputRef}
      type={isDate ? 'date' : 'text'}
      inputMode={isNum ? (dec === 0 ? 'numeric' : 'decimal') : undefined}
      value={val}
      title={isNum ? `Number${dec !== undefined ? ` · ${dec} decimal${dec === 1 ? '' : 's'}` : ''} — Enter to save · double-click to enter in a popup` : 'Enter to save · double-click to enter in a popup'}
      onDoubleClick={e => {
        e.preventDefault(); e.stopPropagation()
        window.clearTimeout(dateTimer.current)
        cancelled.current = true          // the blur caused by the popup taking the focus must not save
        setPop(val)
      }}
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
        else saveOnly(e.currentTarget.value)
      }}
    />
    {pop !== null && createPortal(
      <div role="dialog" aria-modal="true" aria-label={`Enter ${caption || 'value'}`}
        onMouseDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) setPop(null) }}
        onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Escape') { e.preventDefault(); setPop(null) }
          else if (e.key === 'Enter') { e.preventDefault(); popOk() }
        }}
        style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <div style={{ ...(isText ? { width: 'fit-content', minWidth: 380 } : { width: 380 }), maxWidth: '100%', background: '#fff', borderRadius: 10, boxShadow: '0 24px 64px rgba(0,0,0,.28)', overflow: 'hidden', fontFamily: 'inherit' }}>
          <div style={{ padding: '10px 16px', background: themeColor, color: '#fff', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{caption || 'Enter value'}</span>
            <button type="button" onClick={() => setPop(null)} aria-label="Close (Esc)" title="Close (Esc)"
              style={{ border: 'none', background: 'transparent', color: '#fff', fontSize: 16, cursor: 'pointer', lineHeight: 1 }}>✕</button>
          </div>
          <div style={{ padding: 16 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 6 }}>
              {caption || 'Value'}{isNum && dec !== undefined && <span style={{ fontWeight: 400, color: '#9ca3af' }}> · {dec} decimal{dec === 1 ? '' : 's'}</span>}
            </label>
            {isText ? (
              <textarea ref={popRef}
                value={pop}
                // one line in the cell: a pasted line break becomes a space; Enter is OK
                onChange={e => setPop(e.target.value.replace(/\r?\n/g, ' '))}
                title="Drag the corner ◢ to resize"
                style={{ display: 'block', boxSizing: 'border-box', width: popSize?.w ?? 348, height: popSize?.h ?? 110,
                  minWidth: 240, minHeight: 60, maxWidth: 'calc(100vw - 64px)', maxHeight: 'calc(100vh - 220px)', resize: 'both',
                  padding: '9px 12px', fontSize: 14, lineHeight: 1.45, borderRadius: 7, outline: 'none',
                  border: `1.5px solid ${themeColor}`, background: '#fff', fontFamily: 'inherit', color: '#111827' }} />
            ) : (
            <input ref={popRef}
              type={isDate ? 'date' : 'text'}
              inputMode={isNum ? (dec === 0 ? 'numeric' : 'decimal') : undefined}
              value={pop}
              onChange={e => { const v = e.target.value; if (isNum && !numOk(v)) { setPopBad(true); setTimeout(() => setPopBad(false), 450); return } setPop(v) }}
              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', fontSize: 15, borderRadius: 7, outline: 'none',
                border: `1.5px solid ${popBad ? '#dc2626' : themeColor}`, background: popBad ? '#fee2e2' : '#fff',
                textAlign: (isNum ? 'right' : 'left') as any, fontVariantNumeric: 'tabular-nums', fontFamily: 'inherit', color: '#111827' }} />
            )}
          </div>
          <div style={{ padding: '10px 16px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 11, color: '#9ca3af' }}>Enter = OK · Esc = Cancel{isText ? ' · ◢ resize' : ''}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => setPop(null)}
                style={{ padding: '7px 16px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button type="button" onClick={popOk}
                style={{ padding: '7px 22px', borderRadius: 6, border: 'none', background: themeColor, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>OK</button>
            </div>
          </div>
        </div>
      </div>,
      document.body)}
    </>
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
  const exprScopeRef = useRef<Record<string, any>>({})       // parameters + app variables for column Expressions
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
    // colWith is always stored in px by the designer (decodePgTypeModifier converts
    // DB char-count / precision to px at design time). Use as-is for all dataTypes.
    return base
  }, [report?.column])
  const [hiddenCols, setHiddenCols] = useState<Set<number>>(new Set())
  // parameters shown / hidden at run time by setParamHidden() — name → hidden (overrides the designer's Hidden)
  const [paramHiddenOv, setParamHiddenOv] = useState<Record<string, boolean>>({})
  const setParamHidden = useCallback((names: string | string[], hidden: boolean = true) => {
    const list = (Array.isArray(names) ? names : [names]).map(n => String(n ?? '').trim()).filter(Boolean)
    if (list.length) setParamHiddenOv(prev => { const n = { ...prev }; list.forEach(k => { n[k] = hidden !== false }); return n })
  }, [])
  // ref to autoFitAll — set after the function is defined below; used by setColumnHidden
  const autoFitAllRef = React.useRef<(() => void) | null>(null)
  // ── Column reorder (runtime, viewer-only) — cnames in display order; null = designer order
  const [colOrder, setColOrder] = useState<string[] | null>(null)
  const visCols = useMemo(() => {
    const visible = allCols.filter((_, i) => !hiddenCols.has(i))
    if (!colOrder?.length) return resolveCaptions(visible)
    // Columns not in colOrder (e.g. unhidden later) keep their designer order at the end
    const pos = new Map<string, number>(colOrder.map((n, i) => [n, i] as [string, number]))
    const ordered = [...visible].sort((a, b) => (pos.get(a.cname) ?? 1e6) - (pos.get(b.cname) ?? 1e6))
    return resolveCaptions(ordered)
  }, [allCols, hiddenCols, colOrder, resolveCaptions])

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
  // column filter popup (same as the form list view): mode + value + picked values, by column name
  const [modeFilters, setModeFilters] = useState<Record<string, ColFilter>>({})
  // the row the user clicked last — highlighted so it is easy to keep your place
  const [curRowRid, setCurRowRid] = useState<any>(null)
  const selAnchorRef = useRef<{ r: number; c: number } | null>(null)   // last plain-clicked cell (Shift+click range start)
  const [openModeFilter, setOpenModeFilter] = useState<string | null>(null)
  const modeFilterAnchors = useRef<Record<string, HTMLElement | null>>({})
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
  // Opened from a link / report action with its parameters already filled in.
  // The bar then starts collapsed — the values came from the click, so the
  // controls are only in the way — and it remembers that choice separately
  // from how the same report is left when opened on its own.
  const fedOpen = !!autoRun && !!feedParams && Object.keys(feedParams).length > 0
  const phdrKey = `css_rpt_phdr_${(report as any)?.rname ?? ''}${fedOpen ? '_fed' : ''}`
  const [paramHdrOpen, setParamHdrOpen] = useState<boolean>(() => {
    try { const v = localStorage.getItem(phdrKey); if (v === '1' || v === '0') return v === '1' } catch {}
    if (fedOpen) return false
    return window.innerWidth > 640
  })
  const toggleParamHdr = () => setParamHdrOpen(o => { try { localStorage.setItem(phdrKey, o ? '0' : '1') } catch {} ; return !o })
  // Card view: cards per row on desktop (phones ≤ 640 px: always one)
  const cardCollapseMode: string = (report as any)?.cardCollapse ?? 'none'
  const cardCollapsible = cardCollapseMode === 'expanded' || cardCollapseMode === 'collapsed'
  const cardMergeCol = (report as any)?.cardMergeDir === 'column'   // Card Merge Rows: merged records side by side
  const cardIndValExpr  = ((report as any)?.cardIndicatorValue   ?? '').trim()
  const cardIndMaxExpr  = ((report as any)?.cardIndicatorMax     ?? '').trim()
  const cardIndColor    = ((report as any)?.cardIndicatorColor   ?? '').trim() || '#22c55e'
  const cardIndBgColor  = ((report as any)?.cardIndicatorBgColor ?? '').trim() || '#fca5a5'
  const cardIndWidth    = Math.max(2, Math.min(20, Number((report as any)?.cardIndicatorWidth) || 6))  // indicator column width px (default 6)
  // Row Color Rules: [{ condition: expr, color: hex }] — evaluated per row; first match wins
  const rowColorRules: { condition: string; color: string }[] =
    Array.isArray((report as any)?.rowColorRules)
      ? (report as any).rowColorRules.filter((r: any) => r?.condition?.trim() && r?.color?.trim())
      : []
  const cardRowTogether = (report as any)?.cardCollapseRow === true   // cards of one grid row open / close together
  let cardClosedNow = false, cardShownOne = false     // scratch while rendering one card
  const cardCols = narrow ? 1 : Math.max(1, Math.min(6, Math.round(Number((report as any)?.cardsPerRow) || 1)))   // Cards Per Row / Full Row conditions: cardSpans below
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
  const clearAllFilters = () => { setColFilters(new Map()); setNumFilters(new Map()); setDateFilters(new Map()); setModeFilters({}) }
  const hasFilters = colFilters.size > 0 || numFilters.size > 0 || dateFilters.size > 0 || !!globalSearch || Object.values(modeFilters).some(isFilterActive)
  /** Report Properties → Grid Line (default on). Off: data rows have no border lines. */
  const gridOn = (report as any)?.gridLine !== false

  // ── Frozen columns ──
  const [frozen, setFrozen] = useState(0)
  // Set initial freeze from column designer property (last column with freeze:true → freeze up to that index)
  // didInitFreeze prevents the auto-freeze from re-firing on every visCols change (e.g. filter/reorder).
  // Reset it whenever the report identity changes so a freshly-saved report re-applies its freeze setting.
  const didInitFreeze = useRef(false)
  const prevReportKey = useRef<string | undefined>(undefined)
  useEffect(() => {
    const key = (report as any)?.rname ?? (report as any)?.iviewId
    if (key !== prevReportKey.current) { didInitFreeze.current = false; prevReportKey.current = key }
  }, [(report as any)?.rname, (report as any)?.iviewId])
  useEffect(() => {
    if (didInitFreeze.current || !visCols.length) return
    const lastFreezeIdx = visCols.reduce((last, c, i) => c.freeze ? i : last, -1)
    // Always mark init done (even when no freeze column) so right-click freeze isn't overwritten
    didInitFreeze.current = true
    if (lastFreezeIdx >= 0) setFrozen(lastFreezeIdx + 1)
  }, [visCols])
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

  // ── Column reorder: move a column and carry its index-keyed state with it ──
  // Widths, filters, search text, sort and cell selection are all keyed by the
  // column's visible index, so every one of them is remapped by the same permutation.
  const [dragCol, setDragCol] = useState<number|null>(null)   // header being dragged
  const [dropCol, setDropCol] = useState<number|null>(null)   // header hovered while dragging
  const mapIdx = useCallback((i: number, from: number, to: number) => {
    if (i === from) return to
    if (from < to)  return (i > from && i <= to) ? i - 1 : i
    return (i >= to && i < from) ? i + 1 : i
  }, [])
  // Column filters / search / width / sort are kept by visible-column position. Hiding or
  // showing a column (column menu, setColumnHidden action) shifts those positions, so the
  // filter on "Party" ended up on the next column. Re-key everything by column name whenever
  // the visible columns change; moveCol re-keys itself and marks the new order as done.
  const prevVisNamesRef = useRef<string[] | null>(null)
  useEffect(() => {
    const now = visCols.map(c => c.cname)
    const prev = prevVisNamesRef.current
    prevVisNamesRef.current = now
    if (!prev || (prev.length === now.length && prev.every((n, i) => n === now[i]))) return
    const newIdx = new Map(now.map((n, i) => [n, i] as [string, number]))
    const remap = <T,>(p: Map<number, T>) => {
      if (!p.size) return p
      const o = new Map<number, T>()
      p.forEach((v, k) => { const ni = prev[k] !== undefined ? newIdx.get(prev[k]) : undefined; if (ni !== undefined) o.set(ni, v) })
      return o
    }
    setColWidths(remap); setColFilters(remap); setNumFilters(remap); setDateFilters(remap); setColSearchVals(remap)
    setSortCol(sc => { if (sc === null) return sc; const ni = newIdx.get(prev[sc]); return ni === undefined ? null : ni })
    setSelectedCells(new Set())
  }, [visCols])
  const moveCol = useCallback((from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return
    const names = visCols.map(c => c.cname)
    if (from >= names.length || to >= names.length) return
    const [m] = names.splice(from, 1); names.splice(to, 0, m)
    prevVisNamesRef.current = names   // re-keyed below — the effect above must not do it again
    setColOrder(names)
    const remap = <T,>(p: Map<number, T>) => { const o = new Map<number, T>(); p.forEach((v, k) => o.set(mapIdx(k, from, to), v)); return o }
    setColWidths(remap); setColFilters(remap); setNumFilters(remap); setDateFilters(remap); setColSearchVals(remap)
    setSortCol(s => (s === null ? s : mapIdx(s, from, to)))
    setSelectedCells(p => { const o = new Set<string>(); p.forEach(k => { const x = k.lastIndexOf(':'); o.add(`${k.slice(0, x)}:${mapIdx(+k.slice(x + 1), from, to)}`) }); return o })
    setColMenu(null)
  }, [visCols, mapIdx])
  const resetColOrder = useCallback(() => {
    setColOrder(null); setColWidths(new Map()); setColFilters(new Map()); setNumFilters(new Map())
    setDateFilters(new Map()); setColSearchVals(new Map()); setSortCol(null); setSelectedCells(new Set()); setColMenu(null)
  }, [])

  // Global mousemove: use elementFromPoint to find exact cell under cursor
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragOrigin.current || !selStartRef.current) return
      const dx = e.clientX - dragOrigin.current.x
      const dy = e.clientY - dragOrigin.current.y
      const moved = Math.sqrt(dx*dx + dy*dy) > 8
      if (!isDragging && !moved) return
      if (!isDragging && moved) setIsDragging(true)
      // a cell drag selects cells, not text: without this the browser also highlighted the row
      // text (grey) across every row the mouse passed over
      if (moved) { window.getSelection()?.removeAllRanges(); document.body.style.userSelect = 'none' }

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
      document.body.style.userSelect = ''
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
  const showIndCol   = !!(cardIndValExpr && cardIndMaxExpr)  // show dedicated 6px indicator column in table view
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
  // Sub Report expand / collapse, for the action command. The real handler is
  // assigned further down, once subDefs and sortedData exist.
  const subActionRef = useRef<(cmd: any, eventRow?: any) => void>(() => {})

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
  // Select-cell values resolved from a label to the option's id (see SelectCell
  // → onResolve). Not user edits: they never mark the row dirty and a real edit
  // always wins over them.
  const cellResolvedRef = useRef(new Map<number, Record<string, any>>())
  // The option each editable Select cell currently holds — the whole row of its
  // options SQL. Actions read it as <column>_option.
  const cellOptionsRef = useRef(new Map<number, Record<string, CellOption>>())
  // Cell edits live in refs, which do not re-render. A cell whose options SQL
  // names another cell (":test1") would therefore keep its first option list
  // for ever. Bumping this on every edit re-renders the row, the SQL values are
  // rebuilt, and the dependent list reloads.
  const [cellTick, setCellTick] = useState(0)
  const editedRowFor = (row: any, idx: number, col?: string, val?: any, lbl?: string, opt?: CellOption) => {
    const key = ridOf(row, idx)
    const edits = { ...(cellEditsRef.current.get(key) ?? {}) }
    const labels = { ...(cellLabelsRef.current.get(key) ?? {}) }
    if (col !== undefined) { edits[col] = val; if (lbl !== undefined) labels[col] = lbl }
    cellEditsRef.current.set(key, edits); cellLabelsRef.current.set(key, labels)
    if (col !== undefined && opt) {
      const opts = { ...(cellOptionsRef.current.get(key) ?? {}) }; opts[col] = opt
      cellOptionsRef.current.set(key, opts)
    }
    setCellTick(t => t + 1)   // dependent cells re-read their options SQL
    // label-resolved Select cells underneath, so the other cells of this row
    // carry ids here too — a real edit on top
    const out = { ...row, ...(cellResolvedRef.current.get(key) ?? {}), ...edits }
    editedLabels.set(out, labels)             // the action scope's { value, label } wrappers read these
    addCellOptions(out, cellOptionsRef.current.get(idx))
    return out
  }
  const runSeqRef = useRef(0)   // latest runReport call — an older, slower response must not overwrite it
  const pagedSortRef = useRef<{ cname: string; dir: 'asc' | 'desc' } | null>(null)   // server ORDER BY (paged mode)
  const runReport = useCallback(async (params: Record<string,any>, page = 1) => {
    if (!app || !report.sqlData?.trim()) return
    const runSeq = ++runSeqRef.current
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
      // Server paging + a column sort: order the whole result on the server, not just this page
      const ps0 = pagedSortRef.current
      const orderBy = isPaged && ps0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ps0.cname) ? ` ORDER BY ${ps0.cname} ${ps0.dir === 'desc' ? 'DESC' : 'ASC'}` : ''
      const sql = isPaged
        ? `SELECT * FROM (\n${baseSql}\n) paged_q${orderBy} LIMIT :limit OFFSET :offset`   /* no leading _: Oracle rejects __paged__ (ORA-00911) */
        : baseSql
      const pTypes: Record<string, string> = {}
      for (const pd of (report.paramData || [])) {
        const t = String((pd as any).paramDataType || '').toLowerCase()
        // only for a real YYYY-MM-DD value: an empty date typed as date would be ''::date on Postgres
        if (pd.paramName && (t === 'date' || t === 'datetime') && /^\d{4}-\d{2}-\d{2}/.test(String(p[pd.paramName] ?? ''))) pTypes[pd.paramName] = t
      }
      const res = await queryData(app, sql, p, Object.keys(pTypes).length ? pTypes : undefined)
      if (runSeq !== runSeqRef.current) return   // Apply / page clicked again meanwhile — that run wins
      if (res.data?.status===false) { setError(res.data?.message||'Query failed'); return }
      let fetched: any[] = res.data?.rows ?? res.data?.Data?.[0] ?? []
      if (isPaged) {
        setHasMoreRows(fetched.length > ps)
        fetched = fetched.slice(0, ps)   // trim the extra probe row
      }
      cellEditsRef.current.clear(); cellLabelsRef.current.clear(); cellResolvedRef.current.clear(); cellOptionsRef.current.clear()   // fresh data → no pending cell edits
      // Every row gets an identity of its own. A cell edit used to be filed
      // under the row's position in the sorted list, so typing in the column
      // search re-ordered the list and the edit landed on whichever row had
      // moved into that slot. __rid rides along through grouping, sorting and
      // filtering because those all copy or reorder the row, never renumber it.
      fetched = fetched.map((r, i) => (r && typeof r === 'object' && !Array.isArray(r)) ? { ...r, __rid: i } : r)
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
        // through the ref: runReport's closure holds an older autoFitAll that still sees the
        // previous rows (empty on the first run), so it fitted the headers only
        setTimeout(() => autoFitAllRef.current?.(), 80)
      }
    } catch (e: any) {
      if (runSeq === runSeqRef.current) setError(e.response?.data?.message||e.message||'Failed to run report')
    } finally { if (runSeq === runSeqRef.current) setRunning(false) }
  }, [app, report.sqlData, report.pagination, report.eachPageCall, pageSize])

  // ── Action executor ──────────────────────────────────────────────────────────
  // Runs all actions matching the given event.
  // Script context exposes: param vars, setColumnHidden, setColumnStyle, setParamValue, runQuery
  const executeActions = useCallback(async (
    event: 'OnParameterDone' | 'OnClick' | 'OnPivotOpen' | 'OnPivotClose' | 'OnChartOpen' | 'OnChartClose' | 'OnRefresh' | 'OnExcel' | 'OnPrint' | 'OnCollapse' | 'OnExpand',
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
        // Re-fit after column visibility change (if autoFitColumn is on)
        if (report?.autoFitColumn !== false) {
          setTimeout(() => autoFitAllRef.current?.(), 60)
        }
      },
      setColumnStyle: (colName: string, style: Record<string, any>) => {
        if (colName === '*') {
          // Apply to all visible (hidden=false) columns
          setColStyleOverrides(prev => {
            const next = { ...prev }
            allCols.forEach(c => { next[c.cname] = { ...(next[c.cname] ?? {}), ...style } })
            return next
          })
        } else {
          setColStyleOverrides(prev => ({ ...prev, [colName]: style }))
        }
      },
      // ── Grouping helpers ─────────────────────────────────────────────────────
      // setGroup(colName)          — add a group on colName (if not already grouped)
      // setGroup(colName, options) — add with options: { displayCol (Show In Group), footerName, footerCol, showCount, totalIn, noRepeat, defaultCollapse }
      // removeGroup(colName)       — remove the group for colName
      // clearGroups()              — remove all dynamic groups
      setGroup: (colName: string, opts?: Partial<GroupDef>) => {
        setDynGroups(prev => {
          const base = prev ?? (report?.groups ?? [])
          // Don't add duplicate
          if (base.some((g: GroupDef) => g.groupName === colName)) return base
          return [...base, { groupName: colName, ...(opts ?? {}) }]
        })
        setCollapsedGroups(new Set())
      },
      removeGroup: (colName: string) => {
        setDynGroups(prev => {
          const base = prev ?? (report?.groups ?? [])
          return base.filter((g: GroupDef) => g.groupName !== colName)
        })
        setCollapsedGroups(new Set())
      },
      clearGroups: () => {
        setDynGroups([])
        setCollapsedGroups(new Set())
      },
      setParamValue: (paramName: string, value: any) => {
        liveParams[paramName] = value
        safeSetParamValues(prev => ({ ...prev, [paramName]: value }))
        setAppliedParams(prev => ({ ...prev, [paramName]: value }))
      },
      // setParamHidden('name', true) / setParamHidden(['a', 'b'], false) — show / hide parameters
      setParamHidden,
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
      // ── Popup window ──────────────────────────────────────────────────────
      // closePopup() — close the popup this report is shown in. When the link
      // that opened it had "Refresh On Close", the parent report reruns its SQL.
      // Harmless when the report is not in a popup (nothing listens).
      closePopup: () => { window.dispatchEvent(new CustomEvent('css:closePopup')); if (onBack) onBack() },
      // refreshParent('data' | 'page') — reload the report/form behind this popup
      refreshParent: (mode?: any) => window.dispatchEvent(new CustomEvent('css:refreshParent', { detail: { mode: String(mode ?? 'data') } })),
      // prevParams: param values from the PREVIOUS Apply (before current Apply)
      prevParams: { ...prevParamsRef.current },
      getPrevParam: (name: string) => prevParamsRef.current[name],
      // formatDate(v) — a date value as the report shows it, DD/MM/YYYY, read in
      // the viewer's own time zone. formatDate(v, 'iso') gives YYYY-MM-DD for a
      // SQL comparison; both avoid the day-early trap of slicing the timestamp.
      formatDate: (v: any, mode?: string) => {
        if (v === null || v === undefined || v === '') return ''
        const d = v instanceof Date ? v : new Date(v)
        if (isNaN(d.getTime())) return String(v)
        const dd = String(d.getDate()).padStart(2, '0'), mm = String(d.getMonth() + 1).padStart(2, '0')
        return mode === 'iso' ? `${d.getFullYear()}-${mm}-${dd}` : `${dd}/${mm}/${d.getFullYear()}`
      },
      // selectedOption(row, 'test1') — the option an editable Select cell holds:
      // { value, label, …every column of its options SQL }. The same object the
      // row carries as test1_option; null when the cell has no option.
      selectedOption: (row: any, col: string) =>
        (row && (selectedOptions.get(row)?.[col] ?? row[`${col}_option`])) ?? null,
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
          return printReport(a.data, a.cols, { ...report, __summaryVals: summaryValsRef.current, __exprScope: exprScopeRef.current }, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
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
          const full = printReport(a.data, a.cols, { ...report, __summaryVals: summaryValsRef.current, __exprScope: exprScopeRef.current }, themeColor, a.annotated, a.grps, resolveStr, report?.column) || ''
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
            // An editable Select cell also carries its selected option, so the
            // wrapper gets that option's columns too: col.label, col.mname and
            // the rest, while the wrapper itself still reads as the id.
            ? Object.assign(
                Object.create({ valueOf() { return v }, toString() { return String(v) } }),
                selectedOptions.get(params.CURRENT_ROW)?.[k] ?? {},
                { value: v, label: editedLabels.get(params.CURRENT_ROW)?.[k]
                    ?? selectedOptions.get(params.CURRENT_ROW)?.[k]?.label
                    ?? String(v ?? '') })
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
          close:'Close Popup',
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

        // Close command: close the popup this report is shown in,
        // optionally refreshing the report / form behind it first.
        if (cmd.type === 'close') {
          const refresh = cmd.closeRefresh ?? 'none'   // 'none' | 'data' | 'page'
          if (refresh !== 'none') {
            window.dispatchEvent(new CustomEvent('css:refreshParent', { detail: { mode: refresh } }))
          }
          // css:closePopup — Home.tsx closes the tab-level popup (and honours Refresh On Close)
          window.dispatchEvent(new CustomEvent('css:closePopup'))
          // onBack — this report sits in its own page / drill-down overlay
          if (onBack) onBack()
          continue
        }

        // Sub Report command: expand / collapse a sub report — under the row
        // that fired the action, or under every row on the page.
        if (cmd.type === 'subreport') {
          subActionRef.current(cmd, eventRow)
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
          // Target Field = SelectedRow with several rows ticked: a map field that
          // names a GRID field ("<table>.<field>") takes one value per selected
          // row, so three selected rows open the form with three grid rows. A
          // header param has no dot and still takes the first row's value — a
          // form has one header. A static value stays scalar and repeats on
          // every row. One selected row behaves exactly as before.
          const rowSet: any[] = params?.SELECTED_ROWS?.length
            ? params.SELECTED_ROWS
            : (srcRow ? [srcRow] : [])
          const linkParams: Record<string, any> = {}
          ;(cmd.linkMapFields ?? []).forEach((mf: any) => {
            if (!mf.lpname) return
            if (mf.lcol && String(mf.lpname).includes('.') && rowSet.length > 1) {
              linkParams[mf.lpname] = rowSet.map(r => findRowVal(r, mf.lcol) ?? null)
              return
            }
            const colVal = mf.lcol ? findRowVal(srcRow, mf.lcol) : undefined
            if (colVal !== undefined) {
              linkParams[mf.lpname] = colVal
            } else {
              // {token} → action variable / report param, else application variable (case-insensitive)
              linkParams[mf.lpname] = resolveLinkValue(String(mf.lvalue ?? ''), [liveParams, appliedParams, (svc as any)?.variables, (svc as any)?.appVars])
            }
          })

          // lcate === 'load': FormPreview looks for _recid to load an existing record.
          // If the designer did not explicitly map a field named _recid, use the first
          // map-field value so the form opens the correct record without forcing the
          // designer to add a redundant _recid mapping.
          if ((cmd.linkLcate ?? 'open') === 'load' && !('_recid' in linkParams)) {
            const firstMf = (cmd.linkMapFields ?? []).find((mf: any) => mf.lpname && !String(mf.lpname).includes('.'))
            if (firstMf) linkParams['_recid'] = linkParams[firstMf.lpname]
          }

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
                    const sqlParams: string[] = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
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
                    const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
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
                  const sqlParamNames: string[] = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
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
                today: () => ((d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date()),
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
                  const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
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

    // lcate === 'load': FormPreview looks for params._recid.
    // If the designer did not map a _recid field explicitly, use the first
    // non-grid (no dot) map-field value so the form loads the correct record.
    if (link.lcate === 'load' && !('_recid' in params)) {
      const firstMf = (link.mapFields ?? []).find(mf => mf.lpname && !String(mf.lpname).includes('.'))
      if (firstMf) params['_recid'] = params[firstMf.lpname]
    }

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

  /**
   * Hidden Input parameters whose value comes from SQL.
   *
   * A visible Input runs its SQL inside the parameter's own component, which a
   * hidden parameter never renders — so its SQL never ran and the box kept the
   * Parameter Expression's value, or nothing. The same query runs here instead,
   * before the report does, so the first run already has the right value.
   *
   * Parameters fed in by a link or a report action keep the value they were
   * given, exactly as the visible path leaves a fed value alone. Each query is
   * given the values resolved so far, so one hidden parameter can depend on
   * another declared before it.
   */
  const resolveHiddenSqlParams = useCallback(async (base: Record<string, any>) => {
    const hidden = (report?.paramData ?? []).filter((p: ParamDef) =>
      p.paramHidden && p.paramModeOfEntry === 'Input' && String(p.paramSql ?? '').trim())
    // no app yet (a tab restored before the session settles) → nothing to query
    if (!hidden.length || !app) return base
    const appName: string = app     // narrowed once, so the await loop keeps it
    const fed = new Set(Object.keys(feedParams ?? {}).map(k => k.toLowerCase()))
    const out = { ...base }
    for (const p of hidden) {
      if (fed.has(String(p.paramName).toLowerCase())) continue
      try {
        const sqlParams: Record<string, any> = {}
        Object.entries(svc?.variables ?? {}).forEach(([k, v]) => { sqlParams[k] = paramForSql(v) })
        Object.entries(out).forEach(([k, v]) => { sqlParams[k] = paramForSql(v) })
        const res = await trackedSelectparam(appName, p.paramSql, sqlParams)
        const rows: any[] = res.data?.Data?.[0] ?? []
        const meta: any[] = res.data?.Data?.[1] ?? []
        if (!rows.length) continue                    // no row — leave what is there
        const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
        const raw = rows[0]?.[k1]
        if (raw === undefined || raw === null) continue
        // a date param holds DD/MM/YYYY, and a timestamp is read in the
        // browser's zone rather than sliced, or it lands a day early
        out[p.paramName] = p.paramDataType === 'date'
          ? (toParamDate(raw) ?? String(raw))
          : String(raw)
      } catch (e: any) {
        console.warn(`[param] hidden Input SQL for "${p.paramName}" failed:`, e?.message ?? e)
      }
    }
    return out
  }, [report?.paramData, app, svc?.variables, feedParams])

  /**
   * A visible Select parameter left empty takes its FIRST option — that is what its dropdown
   * does once it is on screen. With the parameter bar collapsed (the default when a report is
   * opened from a notification / link) the dropdown is never rendered, so the report ran with
   * the select empty: vocapp's Voucher Type '' matched nothing and showed 0 rows. Values passed
   * in (feedParams) and values already set are left alone.
   */
  const resolveSelectDefaults = useCallback(async (base: Record<string, any>) => {
    const sel = (report?.paramData ?? []).filter((p: ParamDef) => (!p.paramHidden || p.paramConfig) && p.paramModeOfEntry === 'Select')
    if (!sel.length || !app) return base
    const appName: string = app
    const fed = new Set(Object.keys(feedParams ?? {}).map(k => k.toLowerCase()))
    const out = { ...base }
    const empty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)
    for (const p of sel) {
      if (fed.has(String(p.paramName).toLowerCase()) || !empty(out[p.paramName])) continue
      try {
        if ((p as any).listType === 'list' && (p as any).paramList) {
          const first = String((p as any).paramList).split(',').map((x: string) => x.trim()).find(Boolean)
          if (first) out[p.paramName] = first
        } else if (String(p.paramSql ?? '').trim()) {
          const sqlParams: Record<string, any> = {}
          Object.entries(svc?.variables ?? {}).forEach(([k, v]) => { sqlParams[k] = paramForSql(v) })
          Object.entries(out).forEach(([k, v]) => { sqlParams[k] = paramForSql(v) })
          const res = await trackedSelectparam(appName, p.paramSql!, sqlParams)
          const rows: any[] = res.data?.Data?.[0] ?? []
          const meta: any[] = res.data?.Data?.[1] ?? []
          const k1 = meta[0]?.name ?? Object.keys(rows[0] ?? {})[0]
          const raw = rows[0]?.[k1]
          if (raw !== undefined && raw !== null) out[p.paramName] = String(raw)
        }
      } catch (e: any) {
        console.warn(`[param] default for "${p.paramName}" failed:`, e?.message ?? e)
      }
    }
    return out
  }, [report?.paramData, app, svc?.variables, feedParams])

  const handleApply = async (extraOverrides?: Record<string, any>) => {
    // Guard: if called directly as onClick handler, extraOverrides = SyntheticEvent — ignore it
    const overrides = (extraOverrides && typeof extraOverrides === 'object' && !('nativeEvent' in extraOverrides) && !('bubbles' in extraOverrides))
      ? extraOverrides : undefined
    // A hidden Input's SQL usually reads the visible parameters — "select
    // companyid from company where companyname = :comp". It has to run again
    // on every Apply, or it would keep the value worked out when the report
    // opened while :comp has since changed.
    const merged = await resolveHiddenSqlParams({ ...paramValues, ...(overrides ?? {}) })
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

  /**
   * The parameters are settled without the user pressing Apply — opened from a
   * link / report action, pushed in by a master screen, or every parameter
   * hidden. Does what Apply does: record them as the applied set (sub reports
   * and `:param` links read that), fire OnParameterDone, and run with whatever
   * the actions left behind. Without this an OnParameterDone action never
   * fired on these paths, and a link-opened report ran its sub reports with no
   * parameters at all.
   */
  const startWithParams = useCallback((p: Record<string, any>) => {
    setAppliedParams(p)
    setCurrentPage(1)
    executeActions('OnParameterDone', p)
      .then(finalParams => {
        const out = finalParams && Object.keys(finalParams).length ? finalParams : p
        // an action may have changed a parameter — keep the bar and the applied
        // set in step with what actually runs
        if (safeStringify(out) !== safeStringify(p)) { safeSetParamValues(out); setAppliedParams(out) }
        runReport(out, 1)
      })
      .catch(() => runReport(p, 1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executeActions, runReport])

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

  // Hidden: the designer's setting, unless setParamHidden() changed it while the report is open
  const isParamHidden = (p: ParamDef) => paramHiddenOv[p.paramName] ?? !!p.paramHidden
  const visibleParams = (report?.paramData ?? []).filter(p =>
    !isParamHidden(p) && !p.paramConfig && (report?.paraminheader || p.paramModeOfEntry !== 'Button')
  )
  // ⚙ Configure screen (Tally F12): the parameters marked Config Screen
  const configParams = (report?.paramData ?? []).filter(p => p.paramConfig && paramHiddenOv[p.paramName] !== true && p.paramModeOfEntry?.toLowerCase() !== 'button')
  const [configOpen, setConfigOpen] = useState(false)

  /**
   * The toolbar's Filters button, which reopens the parameter dialog. There has
   * to be something to show in it, and a report whose parameters already sit in
   * a bar of their own does not need it — on top of that the designer can turn
   * it off (Report Properties → Filter Button), for a report meant to be read
   * exactly as its parameters were set. Absent means on, so every report that
   * predates the property keeps its button.
   */
  const showFilterBtn =
    visibleParams.length > 0 && !report?.paraminheader && (report as any)?.filterButton !== false

  useEffect(() => {
    // Detail of a page relation: params arrive via feedParams/feedSignal — wait for the master.
    // A report WITHOUT parameters has nothing to wait for → it runs at once like a normal report.
    if (external && (report?.paramData ?? []).length > 0) return
    let dead = false
    // async: a hidden Input parameter's SQL has to come back before the report
    // runs, or the first run would use a value that is about to change
    ;(async () => {
      if (autoRun) {
        // Merge feedParams into report params — match case-insensitively against paramName
        let base = initParams(true)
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
        base = await resolveHiddenSqlParams(base)
        base = await resolveSelectDefaults(base)   // collapsed bar: selects never auto-picked their first option
        if (dead) return
        safeSetParamValues(base)   // the param bar shows the passed values
        startWithParams(base)
        return
      }
      if (visibleParams.length > 0) {
        if (report?.paraminheader) {
          // paraminheader mode — show inline params; run once when their lists have loaded and
          // auto-selected (a run with half-filled defaults would be thrown away a moment later)
          const p = await resolveSelectDefaults(await resolveHiddenSqlParams(initParams()))
          if (dead) return
          safeSetParamValues(p)
          scheduleAutoRun()
        } else {
          // the modal only shows the visible ones, so the hidden SQL still has
          // to run — its value is what Apply will send along with them
          const p = await resolveHiddenSqlParams(initParams())
          if (dead) return
          safeSetParamValues(p)
          setParamModalOpen(true)
        }
      } else {
        // All params hidden — initialise appliedParams so refresh/action commands use correct values
        const p = await resolveHiddenSqlParams(initParams())
        if (dead) return
        safeSetParamValues(p)
        startWithParams(p)
      }
    })()
    return () => { dead = true }
  }, [])

  // ── Run with params pushed in from a master screen (Screen → Report relation) ──
  useEffect(() => {
    if (!feedSignal) return
    let dead = false
    ;(async () => {
      const p = await resolveSelectDefaults(await resolveHiddenSqlParams({ ...initParams(true), ...(feedParams || {}) }))
      if (dead) return
      safeSetParamValues(p)
      startWithParams(p)
    })()
    return () => { dead = true }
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
      for (const [cn, f] of Object.entries(modeFilters)) { if (!isFilterActive(f)) continue; const col = byName.get(cn) ?? visCols.find(c => c.cname === cn); if (!col) continue
        let shown = ''; try { shown = String(formatValue(row[cn], col) ?? '') } catch { shown = String(row[cn] ?? '') }
        if (!applyModeFilter(shown, f, { isNum: col.dataType === 'numeric', isDate: col.dataType === 'date' })) return false }
      for (const [ci, f] of numFilters) { const col=visCols[ci]; if (col) { const n=parseNum(row[col.cname]); if (f.min!==undefined&&n<f.min) return false; if (f.max!==undefined&&n>f.max) return false } }
      // compare calendar days, not instants: a DATE arrives as '2026-03-31T18:30:00.000Z' (IST midnight)
      // while From/To come from <input type=date> as UTC midnight — From 01/04 dropped 1 April rows and
      // To cut off later times on the To day. A row with no date fails an active date filter.
      for (const [ci, f] of dateFilters) { const col=visCols[ci]; if (col) {
        const rv = row[col.cname]; const d = new Date(rv)
        if (rv == null || rv === '' || isNaN(d.getTime())) return false
        const dk = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
        if (f.from && dk < f.from.toISOString().slice(0,10)) return false
        if (f.to   && dk > f.to.toISOString().slice(0,10))   return false
      } }
      return true
    })
  }, [rows, globalSearch, colFilters, numFilters, dateFilters, colSearchVals, modeFilters, visCols, report])

  // ── Sub Reports ──────────────────────────────────────────────────────────
  // Detail queries shown under a master row. Each runs ONCE for the whole page
  // and its rows are bucketed by the link column, so a report with 200 orders
  // still costs one query per sub report, not 200.
  const subDefs: SubReportDef[] = useMemo(() => {
    const list = (report as any)?.subReports as SubReportDef[] | undefined
    const legacy = (report as any)?.subReport as SubReportDef | undefined
    const all = list?.length ? list : (legacy ? [legacy] : [])
    return all
      .map((d, i) => {
        const pairs = (d.links?.length ? d.links : (d.linkMaster && d.linkSub ? [{ master: d.linkMaster, sub: d.linkSub }] : []))
          .filter(p => p?.master && p?.sub)
        return { ...d, name: d.name || `sub${i + 1}`, links: pairs }
      })
      .filter(d => d.enabled && (d.sqlData?.trim() || d.sourceReport?.trim()) && d.links.length)
  }, [report])
  const subOn = subDefs.length > 0

  // name → { rows, cols, byKey, busy, error }
  const [subData, setSubData] = useState<Record<string, {
    rows: any[]; cols: ColDef[]; byKey: Map<string, any[]>; busy: boolean; error: string
  }>>({})
  // which (row, sub report) pairs the user has opened
  const [subOpen, setSubOpen] = useState<Set<string>>(new Set())
  /**
   * Sub reports opened for EVERY row by the action command's All Rows. Held by
   * name, not by row index, so it survives a re-run — an OnParameterDone action
   * fires before the new data arrives, so an index-keyed set would be wiped by
   * the rows it was meant to expand.
   */
  const [subOpenAll, setSubOpenAll] = useState<Set<string>>(new Set())
  /** Rows closed by hand while their sub report is open for all rows. */
  const [subClosed, setSubClosed] = useState<Set<string>>(new Set())
  /** The sub report name an open-key belongs to — keys are `<rowId>:<name>`. */
  const subKeyName = (k: string) => k.slice(k.indexOf(':') + 1)
  // Callers pass the sortedData index; the key uses that row's __rid so an opened detail stays
  // with its record after a sort / filter / search (it used to jump to whatever row moved into
  // that position). A ref, because sortedData is computed further down.
  const sortedRowsRef = useRef<any[]>([])
  const subOpenKey = (origIdx: number, d: SubReportDef) =>
    `${sortedRowsRef.current[origIdx]?.__rid ?? `i${origIdx}`}:${d.name}`
  /** Is this row's sub report showing? All Rows wins unless the row was closed by hand. */
  const subIsOpen = useCallback((origIdx: number, d: SubReportDef) => {
    if (!subShowFor(d, sortedRowsRef.current[origIdx])) return false   // Show When is false for this row
    const k = subOpenKey(origIdx, d)
    return subOpenAll.has(d.name!) ? !subClosed.has(k) : subOpen.has(k)
  }, [subOpen, subOpenAll, subClosed])
  /**
   * Open / close one row's sub report. `want` = true / false / 'toggle'.
   * With Accordion on, opening also closes the same sub report wherever else
   * it was open, so only one row shows its detail at a time.
   */
  const setSubRowOpen = useCallback((origIdx: number, d: SubReportDef, want: boolean | 'toggle') => {
    const k = subOpenKey(origIdx, d)
    // While All Rows is on, a click records an exception for this row instead
    // of adding to the per-row set, so the rest stay open.
    if (subOpenAll.has(d.name!)) {
      setSubClosed(prev => {
        const open = want === 'toggle' ? prev.has(k) : want
        const next = new Set(prev)
        if (open) next.delete(k); else next.add(k)
        return next
      })
      return
    }
    setSubOpen(prev => {
      const open = want === 'toggle' ? !prev.has(k) : want
      const next = new Set(prev)
      if (!open) { next.delete(k); return next }
      // Accordion: one detail open at a time — opening it closes every other Accordion sub report, under any
      // row and on any column (Payable Ageing: 91-180 then 61-90 of the same party → only 61-90 stays open)
      if (d.accordion) {
        const acc = new Set(subDefs.filter(x => x.accordion).map(x => x.name))
        for (const e of prev) if (acc.has(subKeyName(e))) next.delete(e)
      }
      next.add(k)
      return next
    })
  }, [subOpenAll, subDefs])
  /**
   * The master side of a link pair. A name written `:like_this` is a report
   * parameter (falling back to an app variable), so a sub report can be tied
   * to the date range or the company the user picked, not only to a column of
   * the row. Anything else is a column of the master row.
   */
  const linkMasterVal = useCallback((row: any, master: string) =>
    master?.[0] === ':'
      ? (appliedParams?.[master.slice(1)] ?? svc?.variables?.[master.slice(1)])
      : row?.[master], [appliedParams, svc?.variables])
  /** The bucket key of a master row — its '=' link pairs joined, matching the buckets built above. */
  const masterKey = useCallback((row: any, d: SubReportDef) =>
    (d.links ?? []).filter(p => (p.op ?? '=') === '=' && !isFeedPair(p))
      .map(p => String(linkMasterVal(row, p.master) ?? '')).join('\u0001'), [linkMasterVal])
  /**
   * Cache key for a Load On Click result: the sub report plus the link values
   * sent as its parameters — that is exactly what makes the query unique.
   * Keying by row index instead would show one record's details under another
   * as soon as the report is sorted or filtered.
   */
  const subRowKey = useCallback((row: any, d: SubReportDef) =>
    `${d.name}\u0001` + (d.links ?? []).map(p => String(linkMasterVal(row, p.master) ?? '')).join('\u0001'), [linkMasterVal])
  /**
   * The detail rows of one master row: its bucket, then narrowed by the link
   * pairs that use an operator other than '=' (those cannot be bucketed).
   */
  const subMatch = useCallback((cand: any[], row: any, d: SubReportDef) => {
    const cmp = (d.links ?? []).filter(p => (p.op ?? '=') !== '=' && !isFeedPair(p))
    if (!cmp.length) return cand
    return cand.filter(r => cmp.every(p => subLinkMatch(linkMasterVal(row, p.master), r?.[p.sub], p.op!)))
  }, [linkMasterVal])
  /**
   * Load On Click rows are fetched for one master row, so the query has
   * normally narrowed them already. The links are still applied as a safety
   * net — but only the pairs whose sub column is actually in the result, so a
   * SQL that does not select its key column is left alone rather than emptied.
   */
  const subRowMatch = useCallback((cand: any[], row: any, d: SubReportDef) => {
    if (!cand.length) return cand
    const usable = (d.links ?? []).filter(p => Object.prototype.hasOwnProperty.call(cand[0], p.sub))
    if (!usable.length) return cand
    return cand.filter(r => usable.every(p => subLinkMatch(linkMasterVal(row, p.master), r?.[p.sub], p.op ?? '=')))
  }, [linkMasterVal])

  // ── Load On Click ────────────────────────────────────────────────────────
  // Per-row results for sub reports that do not fetch with the page.
  // Keyed `<rowIndex>:<name>`, like subOpen.
  const [subRowData, setSubRowData] = useState<Record<string, {
    rows: any[]; cols: ColDef[]; busy: boolean; error: string
  }>>({})
  const subLazy = subDefs.some(isLazySub)

  // ── Source report ────────────────────────────────────────────────────────
  // A sub report can borrow an existing report instead of carrying its own
  // SQL: its query, its columns and its parameters. Loaded once per report
  // name and shared by every row.
  const [subSrc, setSubSrc] = useState<Record<string, {
    sqlData: string; column: ColDef[]; busy: boolean; error: string
  }>>({})
  useEffect(() => {
    const names = [...new Set(subDefs.map(d => d.sourceReport?.trim()).filter(Boolean) as string[])]
    const todo = names.filter(n => !subSrc[n])
    if (!todo.length || !svc) return
    setSubSrc(p => { const n = { ...p }; for (const r of todo) n[r] = { sqlData: '', column: [], busy: true, error: '' }; return n })
    for (const r of todo) {
      Promise.resolve(svc.loadPageData(r, 'report'))
        .then((rep: any) => setSubSrc(p => ({ ...p, [r]: {
          sqlData: String(rep?.sqlData ?? ''),
          column: (rep?.column ?? []) as ColDef[],
          busy: false,
          error: rep?.sqlData ? '' : `Report "${r}" has no SQL`,
        } })))
        .catch((e: any) => setSubSrc(p => ({ ...p, [r]: {
          sqlData: '', column: [], busy: false,
          error: e?.response?.data?.message || e?.message || `Report "${r}" could not be loaded`,
        } })))
    }
  }, [subDefs, subSrc, svc])
  /** The SQL and columns a sub report runs with — its own, or the report it borrows. */
  const subSource = useCallback((d: SubReportDef) => {
    const r = d.sourceReport?.trim()
    if (!r) return { sql: d.sqlData ?? '', cols: d.column ?? [], busy: false, error: '' }
    const src = subSrc[r]
    return {
      sql: src?.sqlData ?? '',
      // columns defined on the sub report win, so captions can be overridden
      cols: (d.column?.length ? d.column : src?.column) ?? [],
      busy: !src || !!src.busy,
      error: src?.error ?? '',
    }
  }, [subSrc])
  /**
   * Bumped whenever a new run invalidates the per-row results. A reply is kept
   * only while its generation is still current. This is NOT an effect-cleanup
   * flag: the fetch effect watches the very state it writes, so it re-runs (and
   * would "clean up") the instant a request is launched — a cleanup flag would
   * throw away every reply and leave the row loading for ever.
   */
  const subGenRef = useRef(0)

  useEffect(() => {
    if (!subOn || !app || !rows.length) { setSubData({}); return }
    let dead = false
    // Load On Click sub reports are left out — they fetch per row, on opening.
    const eager = subDefs.filter(d => !isLazySub(d))
    if (!eager.length) { setSubData({}); return }
    setSubData(prev => {
      const next = { ...prev }
      for (const d of eager) next[d.name!] = { rows: [], cols: [], byKey: new Map(), busy: true, error: '' }
      return next
    })
    for (const d of eager) {
      selectparam(app, d.sqlData!, isoDateParams(appliedParams), SUB_ROW_LIMIT)   // all detail rows, not the 500 list cap
        .then(res => {
          if (dead) return
          const body: any = res?.data ?? res
          if (body?.status === false) {
            setSubData(p => ({ ...p, [d.name!]: { rows: [], cols: [], byKey: new Map(), busy: false, error: body?.message || 'Sub report query failed' } }))
            return
          }
          const rws: any[] = body?.Data?.[0] ?? body?.rows ?? []
          const meta: any[] = body?.Data?.[1] ?? []
          const defined = (d.column ?? []).filter(c => !c.hidden)
          const cols: ColDef[] = defined.length
            ? defined
            : (meta.length
                ? meta.map((m: any) => ({ cname: String(m.name), caption: String(m.name) }))
                : Object.keys(rws[0] ?? {}).map(k => ({ cname: k, caption: k })))
          // Composite key over the '=' pairs — every one takes part, so detail
          // rows of one voucher never leak into another voucher's row. Pairs
          // with any other operator cannot be keyed; they are applied per row
          // at render (subMatch). With no '=' pair at all every row lands in
          // one bucket and the operators do all the work.
          const eq = d.links!.filter(l => (l.op ?? '=') === '=' && !isFeedPair(l))
          const byKey = new Map<string, any[]>()
          for (const r of rws) {
            let k = ''
            if (eq.length) {
              const parts = eq.map(l => String(r?.[l.sub] ?? ''))
              if (parts.some(v => !v)) continue   // a row missing a link value belongs nowhere
              k = parts.join('\u0001')
            }
            const b = byKey.get(k); if (b) b.push(r); else byKey.set(k, [r])
          }
          setSubData(p => ({ ...p, [d.name!]: { rows: rws, cols, byKey, busy: false, error: '' } }))
        })
        .catch((e: any) => {
          if (dead) return
          setSubData(p => ({ ...p, [d.name!]: { rows: [], cols: [], byKey: new Map(), busy: false, error: e?.response?.data?.message || e?.message || 'Sub report failed' } }))
        })
    }
    return () => { dead = true }
  }, [subOn, app, subDefs, appliedParams, rows])

  // A new run / new parameters invalidate every per-row result, and the row
  // indices the open set is keyed by no longer mean the same rows.
  useEffect(() => {
    if (!subLazy) return
    subGenRef.current++          // anything still in flight belongs to the old run
    setSubRowData(p => Object.keys(p).length ? {} : p)
    // the per-row sets are keyed by row index, which no longer means the same
    // records; subOpenAll is by name, so it carries over on purpose
    setSubOpen(p => p.size ? new Set() : p)
    setSubClosed(p => p.size ? new Set() : p)
  }, [subLazy, app, subDefs, appliedParams, rows])

  const sortedData = useMemo(() => {
    if (sortCol===null||!sortDir) return filteredData
    const col = visCols[sortCol]; if (!col) return filteredData
    const cmp = (a: any, b: any) => {
      const v1=a[col.cname], v2=b[col.cname]
      if (col.dataType==='numeric') return sortDir==='asc' ? parseNum(v1)-parseNum(v2) : parseNum(v2)-parseNum(v1)
      return sortDir==='asc' ? String(v1??'').localeCompare(String(v2??'')) : String(v2??'').localeCompare(String(v1??''))
    }
    // Tree View (Tree Level Column): a top-level row and the deeper rows under it move as one block, sorted by
    // the top row's value — the Ledger's Detailed lines (ledgers, narration) stay under their voucher
    const tlc = String((report as any)?.treeLevelCol ?? '').trim()
    let sorted: any[]
    if (tlc && filteredData.some((r: any) => tlc in (r ?? {}))) {
      const lvOf = (r: any) => Math.max(0, Math.round(Number(r?.[tlc]) || 0))
      const top = Math.min(...filteredData.map(lvOf))
      const blocks: any[][] = []
      filteredData.forEach((r: any) => { if (lvOf(r) <= top || !blocks.length) blocks.push([r]); else blocks[blocks.length - 1].push(r) })
      sorted = blocks.map((b, i) => ({ b, i })).sort((x, y) => cmp(x.b[0], y.b[0]) || x.i - y.i).flatMap(x => x.b)
    } else {
      sorted = [...filteredData].sort(cmp)
    }
    // Row Freeze Condition rows (Ledger Opening Balance) are never sorted in among the others: they stay first,
    // in their own order — so running totals (a Balance column) still start from them
    const fExpr = String((report as any)?.freezeRowExpr ?? '').trim()
    if (!fExpr) return sorted
    const pinned = new Set(filteredData.filter((r: any, i: number) => {
      const rec: Record<string, any> = {}
      for (const k of Object.keys(r ?? {})) if (!k.startsWith('__')) rec[k] = r[k]
      return !!cardEval(fExpr, { ...EXPR_BUILTINS, ...(svc?.variables ?? {}), ...(paramValues ?? {}), ...rec, row: rec, rowNo: i + 1 })
    }))
    return pinned.size ? [...filteredData.filter(r => pinned.has(r)), ...sorted.filter(r => !pinned.has(r))] : sorted
  }, [filteredData, sortCol, sortDir, visCols, report, svc?.variables, paramValues])
  sortedRowsRef.current = sortedData   // sub report open-keys read the row ids through this
  // Server paging: a sort is sent to the server (ORDER BY over the whole result) and page 1 reloads
  useEffect(() => {
    if (!(usePagination && eachPageCall) || !executed) return
    const c = sortCol !== null ? visCols[sortCol] : undefined
    const next = c && sortDir ? { cname: c.cname, dir: sortDir } : null
    const cur = pagedSortRef.current
    if ((cur?.cname ?? '') === (next?.cname ?? '') && (cur?.dir ?? '') === (next?.dir ?? '')) return
    pagedSortRef.current = next
    runReport(appliedParams, 1)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortCol, sortDir])

  // Fetch the sub reports that load on click. Watching the open set covers
  // every way a row can be opened — the chip, the action command, Expand All —
  // without each of them having to know about loading. A key that already has
  // an entry (busy, loaded or failed) is never fetched twice, so opening a row
  // again is free; at most 20 go out per pass, so Expand All on a long report
  // drains over a few passes instead of firing hundreds of requests at once.
  useEffect(() => {
    if (!subLazy || !app) return
    if (!subOpen.size && !subOpenAll.size) return
    // Walk the rows that are open rather than the open-key set, so All Rows is
    // covered too. Results are keyed by their link values, so two rows that
    // ask the same question share one request.
    const pending: { k: string; d: SubReportDef; row: any }[] = []
    const seen = new Set<string>()
    outer: for (const d of subDefs) {
      if (!isLazySub(d)) continue
      // a borrowed report has to arrive before anything can be asked of it
      if (d.sourceReport?.trim() && !subSource(d).sql) continue
      for (let i = 0; i < sortedData.length; i++) {
        const row = sortedData[i]
        if (!row || !subIsOpen(i, d)) continue
        const k = subRowKey(row, d)
        if (subRowData[k] || seen.has(k)) continue
        seen.add(k)
        pending.push({ k, d, row })
        if (pending.length >= 20) break outer
      }
    }
    if (!pending.length) return
    const gen = subGenRef.current
    setSubRowData(p => {
      const n = { ...p }
      for (const x of pending) n[x.k] = { rows: [], cols: [], busy: true, error: '' }
      return n
    })
    for (const { k, d, row } of pending) {
      // the master row's link values, under both column names, so the SQL can
      // narrow itself with `WHERE ordmasid = :ordmasid` either way round
      const linkParams: Record<string, any> = {}
      for (const l of d.links ?? []) {
        const v = paramForSql(linkMasterVal(row, l.master))
        // a `:param` master is already in appliedParams under its bare name
        if (l.master?.[0] !== ':') linkParams[l.master] = v
        // the sub side names the parameter the query reads — `:pledger` binds pledger
        linkParams[isFeedPair(l) ? l.sub.slice(1) : l.sub] = v
      }
      const src = subSource(d)
      selectparam(app, src.sql, isoDateParams({ ...appliedParams, ...linkParams }), SUB_ROW_LIMIT)
        .then(res => {
          if (gen !== subGenRef.current) return   // a newer run replaced this one
          const body: any = res?.data ?? res
          if (body?.status === false) {
            setSubRowData(p => ({ ...p, [k]: { rows: [], cols: [], busy: false, error: body?.message || 'Sub report query failed' } }))
            return
          }
          const rws: any[] = body?.Data?.[0] ?? body?.rows ?? []
          const meta: any[] = body?.Data?.[1] ?? []
          const defined = (src.cols ?? []).filter(c => !c.hidden)
          const cols: ColDef[] = defined.length
            ? defined
            : (meta.length
                ? meta.map((m: any) => ({ cname: String(m.name), caption: String(m.name) }))
                : Object.keys(rws[0] ?? {}).map(kk => ({ cname: kk, caption: kk })))
          setSubRowData(p => ({ ...p, [k]: { rows: rws, cols, busy: false, error: '' } }))
        })
        .catch((e: any) => {
          if (gen !== subGenRef.current) return
          setSubRowData(p => ({ ...p, [k]: { rows: [], cols: [], busy: false, error: e?.response?.data?.message || e?.message || 'Sub report failed' } }))
        })
    }
    // no cleanup flag here — see subGenRef
  }, [subLazy, app, subDefs, subOpen, subOpenAll, subIsOpen, subRowKey, linkMasterVal, subSource, subRowData, sortedData, appliedParams])

  // ── Sub Report action command ─────────────────────────────────────────────
  // Expand / Collapse / Toggle a sub report (or all of them) for the row that
  // fired the action, or for every row on the page.
  //   cmd.subName  — sub report name · '' or '*' = all sub reports
  //   cmd.subMode  — 'expand' | 'collapse' | 'toggle'   (default 'toggle')
  //   cmd.subScope — 'row' | 'all'                      (default 'row')
  // Accordion is honoured on the single-row path; an explicit "All rows"
  // expand beats it, since the user asked for every row.
  subActionRef.current = (cmd: any, eventRow?: any) => {
    const target = String(cmd?.subName ?? '').trim()
    const mode: 'expand' | 'collapse' | 'toggle' = cmd?.subMode ?? 'toggle'
    const scope: 'row' | 'all' = cmd?.subScope ?? 'row'
    const defs = subDefs.filter(d => !target || target === '*' || d.name === target)
    if (!defs.length) return

    if (scope === 'row') {
      // The row index the open-keys use is the sortedData index, carried as
      // __originalIndex on grouped rows and found by identity otherwise.
      const oi = eventRow?.__originalIndex
      const idx = typeof oi === 'number' && oi >= 0 ? oi : sortedData.indexOf(eventRow)
      if (idx < 0) return
      for (const d of defs) setSubRowOpen(idx, d, mode === 'toggle' ? 'toggle' : mode === 'expand')
      return
    }

    // All Rows is held by name, so it keeps working across a re-run and does
    // not depend on how many rows the next run brings back.
    const names = defs.map(d => d.name!)
    setSubOpenAll(prev => {
      const next = new Set(prev)
      for (const n of names) {
        const open = mode === 'toggle' ? !prev.has(n) : mode === 'expand'
        if (open) next.add(n); else next.delete(n)
      }
      return next
    })
    // the per-row state for those sub reports is replaced by the All Rows one
    const ofNames = (k: string) => names.includes(subKeyName(k))
    setSubOpen(prev => {
      if (![...prev].some(ofNames)) return prev
      return new Set([...prev].filter(k => !ofNames(k)))
    })
    setSubClosed(prev => {
      if (![...prev].some(ofNames)) return prev
      return new Set([...prev].filter(k => !ofNames(k)))
    })
  }

  // Card view conditions: "Cards Per Row Condition" (rowCount / width / parameters → 1–6) and
  // "Full Row Card Condition" (per record → that card alone in its row). Phones stay at one card per row.
  // What a column Expression can see besides the row: the applied parameters and
  // the application variables. Built once per change, not per cell.
  const exprScope = useMemo(
    () => ({ ...(svc?.variables ?? {}), ...(appliedParams ?? {}) }),
    [svc?.variables, appliedParams])
  // Published for every column-Expression evaluator in this module (cells, group
  // and grand totals, sub tables, conditional formatting). Set on each render,
  // not only when the memo changes, so a second report tab re-rendering in
  // between cannot leave its parameters behind in the slot.
  setExprScope(exprScope)
  exprScopeRef.current = exprScope

  const cardScope = useMemo(() => ({
    ...EXPR_BUILTINS, ...(svc?.variables ?? {}), ...(paramValues ?? {}),
    getParamValue: (n: string) => paramValues?.[n],
    rowCount: sortedData.length, width: window.innerWidth,
  }), [sortedData, paramValues, svc?.variables, narrow])   // eslint-disable-line react-hooks/exhaustive-deps
  const cardPerRow = useMemo(() => cardPerRowFn(report, cardScope), [report, cardScope])
  const cardMergeKey = useMemo(() => cardMergeKeyFn(report, cardScope), [report, cardScope])
  const cardTableRow = useMemo(() => cardTableRowFn(report, cardScope), [report, cardScope])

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
  // rowNo     = 0-based row number of the clicked row (same as column expressions)
  // colValue  = the tooltip-enabled column's own computed value (colexpression / running total applied)
  // colText   = that value as shown on screen (formatted + prefix/suffix)
  // The column's own cname is also overridden with colValue, so :mycolumn in the SQL
  // gets the computed value even for manual / expression / running-total columns.
  const openTooltip = useCallback(async (
    col: ColDef, row: any, x: number, y: number, rowNo?: number, colValue?: any, colText?: string,
  ) => {
    setActiveTooltip({ col, row, x, y })
    setTooltipContent('')
    setTooltipTableData(null)
    setTooltipTableTitle('')
    setTooltipFetched(false)
    const tooltipValue = col.tooltipValue ?? (col.expression ?? '')
    const tooltipSql   = col.tooltipSql   ?? (col.colConditional ?? '')
    // Row context shared by the SQL params and the {placeholder} template
    const ctx: Record<string, any> = {
      ...row,
      rowNo:    rowNo ?? 0,
      colValue: colValue !== undefined ? colValue : row[col.cname],
      colText:  colText  !== undefined ? colText  : formatValue(row[col.cname], col),
      colName:  col.cname,
      ...(colValue !== undefined ? { [col.cname]: colValue } : {}),
    }
    // Line breaks in the template: chr(13) / chr(10) (SQL style), literal \n, or <br>
    const fill = (tpl: string, extra?: Record<string, any>) =>
      tpl
        .replace(/\bchr\s*\(\s*(?:13|10)\s*\)/gi, '\n')   // chr(13) / chr(10) → new line
        .replace(/\\n/g, '\n')                             // literal \n     → new line
        .replace(/<br\s*\/?>/gi, '\n')                     // <br>           → new line
        .replace(/\{(\w+)\}/g, (_: string, k: string) => String((extra?.[k] ?? ctx[k]) ?? ''))
        .replace(/\r\n?/g, '\n')                           // CR inside a value (SQL chr(13)) → new line
        .replace(/[ \t]*\n[ \t]*/g, '\n')                  // tidy spaces around each break
    try {
      if (tooltipSql) {
        const params: Record<string,any> = isoDateParams({ ...appliedParams, ...ctx })
        const result = await queryData(app ?? '', tooltipSql, params)
        // API shape: { status, rows, rowCount } inside the axios `data` envelope — same as every other queryData call
        const body: any = result?.data ?? result
        if (body?.status === false) { setTooltipContent(`_${body?.message || 'Query failed'}_`); return }
        const data: any[] = body?.rows ?? body?.Data?.[0] ?? body?.data ?? (Array.isArray(body) ? body : [])
        if (!data.length) {
          setTooltipContent('_No data found._')
        } else if (data.length === 1 && tooltipValue) {
          setTooltipContent(fill(tooltipValue, data[0]))
        } else {
          if (tooltipValue) setTooltipTableTitle(fill(tooltipValue))
          setTooltipTableData(data)
        }
      } else if (tooltipValue) {
        setTooltipContent(fill(tooltipValue))
      }
    } catch { setTooltipContent('_Error loading tooltip._') }
    finally { setTooltipFetched(true) }
  }, [appliedParams, app])

  /**
   * A row's identity: stable while the user sorts, filters or searches, unlike
   * its position. Falls back to the position for a row that predates it (a
   * synthetic group row, say) so nothing breaks.
   */
  const ridOf = useCallback((row: any, fallback: number): number =>
    (row && typeof row.__rid === 'number') ? row.__rid : fallback, [])

  /** Checked rows, by identity — so a sort or a column search cannot move a tick. */
  const allRids = useCallback(() => new Set(sortedData.map((r: any, i: number) => ridOf(r, i))), [sortedData, ridOf])
  const allSelected = useMemo(
    () => sortedData.length > 0 && sortedData.every((r: any, i: number) => selectedRows.has(ridOf(r, i))),
    [sortedData, selectedRows, ridOf])

  /**
   * The row an action receives, and the scope its column Expressions are
   * evaluated in — built together, because one feeds the other.
   *
   * `out` is the row: the raw SQL columns, anything typed or picked in an
   * editable cell, every manual / Expression column computed, and every
   * remaining report column as null so an expression can test it instead of
   * failing on an unknown name. A Select column holds the option's id there,
   * because that is what a SQL command or a saved value needs.
   *
   * `view` is the same row seen the way the user sees it, and is what the
   * Expressions read: a Select column is its LABEL, with the id still at
   * <column>_value. That is what makes `mname == test1` compare a party name
   * with a party name, and it matches the rest of the platform, where an
   * expression reads a reference field's label first.
   */
  const buildActionRow = useCallback((row: any, idx: number) => {
    const key = ridOf(row, idx)
    const edits    = key >= 0 ? cellEditsRef.current.get(key) : undefined
    const resolved = key >= 0 ? cellResolvedRef.current.get(key) : undefined
    const cLabels  = key >= 0 ? cellLabelsRef.current.get(key) : undefined
    const cOpts    = key >= 0 ? cellOptionsRef.current.get(key) : undefined
    const cols: any[] = report?.column ?? []

    const out: any = { ...row, ...(edits ?? {}) }
    // the ids a Select cell resolved from a label go in before the Expressions
    // run, so both halves of the row agree from the start
    if (resolved) for (const [k, v] of Object.entries(resolved)) if (!edits || !(k in edits)) out[k] = v

    const view: any = { ...out }
    const relabel = (c: any) => {
      if (!c?.cname || !c.editableCell || c.cellEditMode !== 'select') return
      const lbl = cLabels?.[c.cname] ?? cOpts?.[c.cname]?.label
      if (lbl === undefined || lbl === null || lbl === '') return
      view[`${c.cname}_value`] = out[c.cname]
      out[`${c.cname}_value`]  = out[c.cname]
      view[c.cname] = lbl
    }
    cols.forEach(relabel)

    // Manual / Expression columns, in designer order, each visible to the next —
    // so an Expression may name a column added by hand earlier in the list.
    for (const c of cols) {
      if (!c?.cname || c.cname in out) continue
      const v = colRawVal(c, view, exprScope) ?? null
      out[c.cname] = v
      view[c.cname] = v
      relabel(c)
    }

    // A date column arrives from the server as a full timestamp, and it is the
    // UTC one: "2025-04-20T18:30:00.000Z" is 21/04/2025 here, so a script that
    // slices the first ten characters lands a day early. The reading on screen
    // is published beside it as <column>_text, and as the column's label.
    const dateLabels: Record<string, string> = {}
    for (const c of cols) {
      if (c?.dataType !== 'date' || !c.cname) continue
      const dv = out[c.cname]
      if (dv === null || dv === undefined || dv === '') continue
      const txt = formatValue(dv, c)
      if (!txt) continue
      dateLabels[c.cname] = txt
      const k = `${c.cname}_text`
      if (!(k in out))  out[k]  = txt
      if (!(k in view)) view[k] = txt
    }
    const labels = { ...dateLabels, ...(cLabels ?? undefined) }
    if (Object.keys(labels).length) editedLabels.set(out, labels)   // action scopes read these for {value,label}
    addCellOptions(out, cOpts)
    addCellOptions(view, cOpts)
    delete out.__rid; delete view.__rid   // internal only — never in a script's row
    return { out, view }
  }, [report?.column, exprScope, ridOf])

  /**
   * One build per row per render pass: a cell asks for the view, the options SQL
   * of a Select cell asks for the row, and an action asks again — all of which
   * would otherwise re-evaluate every Expression of the row each time.
   */
  const actionRowCache = useMemo(
    () => new Map<number, { out: any; view: any; src: any }>(),
    [sortedData, report?.column, exprScope, cellTick])

  const actionRowPair = useCallback((row: any, idx: number) => {
    const key = ridOf(row, idx)
    if (key < 0) return buildActionRow(row, idx)
    const hit = actionRowCache.get(key)
    if (hit && hit.src === row) return hit
    const pair = { ...buildActionRow(row, idx), src: row }
    actionRowCache.set(key, pair)
    return pair
  }, [buildActionRow, actionRowCache, ridOf])

  const enrichActionRow = useCallback((row: any, idx: number) =>
    row ? actionRowPair(row, idx).out : row, [actionRowPair])

  /** The row as a column Expression should read it — Select cells as labels. */
  const exprRowFor = useCallback((row: any, idx: number) =>
    row ? actionRowPair(row, idx).view : row, [actionRowPair])

  /**
   * What a cell shows.
   *
   * A value the user typed or picked wins over the column's Expression. Without
   * that the Expression was re-evaluated on every render, so scrolling a row out
   * of the window and back threw the edit away and the cell snapped back to the
   * Expression's value.
   */
  const cellValueFor = useCallback((c: ColDef, row: any, idx: number, rowNo: number) => {
    const key = ridOf(row, idx)
    const edits = key >= 0 ? cellEditsRef.current.get(key) : undefined
    if (edits && c.cname in edits) return edits[c.cname]
    return cellExprVal(c, { ...exprRowFor(row, idx), rowNo }, exprScope)
  }, [exprRowFor, exprScope, cellTick, ridOf])   // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The values an editable cell's options SQL binds its `:name` parameters to.
   *
   * A Select cell holds the option's id, but a WHERE clause written against
   * another cell compares against what the user sees — `b.mname = :test1` —
   * which is the rule the rest of the platform follows for reference fields.
   * So a Select column binds its LABEL here, and its id stays available as
   * `:<column>_value` (and `:<column>_option`, the whole option).
   */
  const cellSqlValues = useCallback((row: any, idx: number) =>
    ({ ...(svc?.variables ?? {}), ...appliedParams, ...exprRowFor(row, idx) }),
    [svc?.variables, appliedParams, exprRowFor])

  const runAction = useCallback(async (actionName: string, currentRow?: any) => {
    const action = (report?.actions ?? []).find((a: any) => a.name === actionName)
    if (!action) return
    const field = (action.field ?? 'None').toLowerCase()
    const sel   = (currentRow
      ? [currentRow]
      : sortedData.filter((r: any, i: number) => selectedRows.has(ridOf(r, i)))
    ).map((r: any) => enrichActionRow(r, r?.__originalIndex ?? -1))
    setActionProgress({ label: 'Starting…', current: 0, total: action.commands?.length ?? 1 })
    try {
      if (sel.length > 0) {
        if (field === 'currentrow' && sel.length > 1) { alert('Please select 1 Record only.'); return }
        // Selected Row Validation — checked before any command runs, so a bad
        // selection stops the whole action rather than half of it.
        if (field === 'selectedrow') {
          const msg = checkSelValidation(action.selValidation, sel)
          if (msg) { toast.error(msg); return }
        }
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
  }, [report?.actions, selectedRows, sortedData, appliedParams, executeActions, runReport, enrichActionRow, ridOf])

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

  // ── Tree view ─────────────────────────────────────────────────────────────
  // A report whose SQL already returns the rows in tree order, each carrying
  // its depth in a numeric column (Report Properties → Tree Level Column).
  // Nothing is re-sorted or re-grouped here: a row has children when the row
  // after it is one level deeper, and collapsing one hides everything under it
  // until a row at its own level or shallower comes along.
  const treeLevelCol = String((report as any)?.treeLevelCol ?? '').trim()
  const treeOn = !!treeLevelCol && (report?.column ?? []).some((c: ColDef) => c.cname === treeLevelCol)
  const [treeClosed, setTreeClosed] = useState<Set<number>>(new Set())
  const treeLevelOf = useCallback(
    (r: any) => (treeOn ? Math.max(0, Math.round(Number(r?.[treeLevelCol]) || 0)) : 0),
    [treeOn, treeLevelCol])

  /** Every depth present, for the level buttons. */
  const treeDepths = useMemo(() => {
    if (!treeOn) return [] as number[]
    const s = new Set<number>()
    for (const r of sortedData) { const l = treeLevelOf(r); if (l > 0) s.add(l) }
    return [...s].sort((a, b) => a - b)
  }, [treeOn, sortedData, treeLevelOf])

  /** Close every row at or below `level` (0 / undefined opens everything). */
  const treeToLevel = useCallback((level: number) => {
    if (!treeOn || level <= 0) { setTreeClosed(new Set()); return }
    const next = new Set<number>()
    sortedData.forEach((r, i) => { if (treeLevelOf(r) >= level) next.add(i) })
    setTreeClosed(next)
  }, [treeOn, sortedData, treeLevelOf])

  // Report Properties → Tree Default Level, applied to each fresh result set
  const treeSeeded = useRef<any>(null)
  useEffect(() => {
    if (!treeOn || treeSeeded.current === sortedData) return
    treeSeeded.current = sortedData
    const lv = Math.max(0, Math.round(Number((report as any)?.treeDefaultLevel) || 0))
    treeToLevel(lv)
  }, [treeOn, sortedData, treeToLevel, report])

  /** rows kept, plus which of them can be opened and which are closed */
  const treeRows = useMemo(() => {
    if (!treeOn) return annotatedRows
    // a data row has children when the next data row sits one level deeper
    const levels = annotatedRows.map((r: any) => (r.__isDataRow ? treeLevelOf(r) : -1))
    const out: any[] = []
    let hideBelow = -1            // hide rows deeper than this level; -1 = nothing hidden
    for (let i = 0; i < annotatedRows.length; i++) {
      const r = annotatedRows[i]
      const lv = levels[i]
      if (lv < 0) { out.push(r); continue }           // group header / total — always kept
      if (hideBelow >= 0 && lv > hideBelow) continue  // under a closed parent
      hideBelow = -1
      let kids = false
      for (let j = i + 1; j < annotatedRows.length; j++) {
        if (levels[j] < 0) continue
        kids = levels[j] > lv
        break
      }
      const closed = treeClosed.has(r.__originalIndex)
      out.push(kids ? { ...r, __treeKids: true, __treeLv: lv, __treeClosed: closed } : { ...r, __treeLv: lv })
      if (kids && closed) hideBelow = lv
    }
    return out
  }, [treeOn, annotatedRows, treeClosed, treeLevelOf])

  const toggleTreeRow = useCallback((originalIndex: number) => {
    setTreeClosed(prev => {
      const next = new Set(prev)
      next.has(originalIndex) ? next.delete(originalIndex) : next.add(originalIndex)
      return next
    })
  }, [])

  // printArgsRef updated after runningTotals (see below)

  // ── Client-side pagination slice ──
  // When eachPageCall=false we already have all rows — just slice the grouped display.
  // When eachPageCall=true the server returns one page at a time, groupedRows IS the page.
  const pagedGroupedRows = useMemo(() => {
    if (!usePagination || eachPageCall) return treeRows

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
    for (const r of treeRows) {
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
  }, [treeRows, annotatedRows, groupDataIndices, usePagination, eachPageCall, currentPage, pageSize])

  // ── Keyboard: ↑ ↓ ← → move the selected cell (and the current row) instead of scrolling the page ──
  // Works on the rows as shown (sort, filters, collapsed groups), once the table was clicked — so a
  // second report on the same page does not move along. Shift + arrows extend the selection like
  // Shift+click; PageUp / PageDown jump 10 rows. The cell is kept in view below the sticky header and
  // right of frozen columns. The current row follows (as on click) so a linked panel updates.
  const kbOnRef = useRef(false)
  const kbCursorRef = useRef<{ r: number; c: number } | null>(null)
  const kbRowSelTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    const onDown = (e: MouseEvent) => { kbOnRef.current = !!scrollContainerRef.current?.contains(e.target as Node) }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dirs: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-10, 0], PageDown: [10, 0] }
      const d = dirs[e.key]
      if (!d || e.ctrlKey || e.metaKey || e.altKey || !kbOnRef.current) return
      const t = e.target as HTMLElement
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      const box = scrollContainerRef.current
      if (!box || box.offsetParent === null) return                       // hidden tab / card view
      const cells = [...box.querySelectorAll<HTMLElement>('td[data-cell-r][data-cell-c]')]
      if (!cells.length) return
      // rows in screen order (a merged / rowSpan cell belongs to its first row)
      const order: number[] = []
      for (const td of cells) { const r = Number(td.dataset.cellR); if (!order.includes(r)) order.push(r) }
      const nCols = visCols.length
      const anchor = selAnchorRef.current
      const cur = (e.shiftKey ? kbCursorRef.current : null) ?? anchor ?? { r: order[0], c: 0 }
      e.preventDefault()
      const pos = Math.max(0, order.indexOf(cur.r))
      const r = order[Math.max(0, Math.min(order.length - 1, pos + d[0]))]
      const c = Math.max(0, Math.min(nCols - 1, cur.c + d[1]))
      if (e.shiftKey && anchor) {
        // range from the anchor to the moved cursor (rows in screen order)
        const a = order.indexOf(anchor.r), b = order.indexOf(r)
        const [r1, r2] = a <= b ? [a, b] : [b, a], [c1, c2] = anchor.c <= c ? [anchor.c, c] : [c, anchor.c]
        const next = new Set<string>()
        for (let i = r1; i <= r2; i++) for (let cc = c1; cc <= c2; cc++) next.add(`${order[i]}:${cc}`)
        kbCursorRef.current = { r, c }
        setSelectedCells(next)
      } else {
        selAnchorRef.current = { r, c }; kbCursorRef.current = null
        setSelectedCells(new Set([`${r}:${c}`]))
      }
      // the current row follows; a linked panel (onRowSelect) is told once the key stops repeating
      const row = pagedGroupedRows.find((x: any) => !x.__group && !x.__groupTotal && (x.__originalIndex ?? -1) === r) ?? sortedData[r]
      if (row && r !== cur.r) {
        setCurRowRid(ridOf(row, r))
        window.clearTimeout(kbRowSelTimer.current)
        kbRowSelTimer.current = window.setTimeout(() => onRowSelect?.(row), 180)
      }
      // keep the cell in view: below the sticky header, right of the frozen columns
      const el = box.querySelector<HTMLElement>(`td[data-cell-r="${r}"][data-cell-c="${c}"]`)
        ?? box.querySelector<HTMLElement>(`td[data-cell-r="${r}"]`)
      if (el) {
        const br = box.getBoundingClientRect(), er = el.getBoundingClientRect()
        const headH = box.querySelector('thead')?.getBoundingClientRect().height ?? 0
        if (er.top < br.top + headH) box.scrollTop -= (br.top + headH - er.top)
        else if (er.bottom > br.bottom) box.scrollTop += (er.bottom - br.bottom)
        const frozenW = [...box.querySelectorAll<HTMLElement>(`td[data-cell-r="${r}"]`)].filter(td => getComputedStyle(td).position === 'sticky' && td !== el)
          .reduce((s, td) => s + td.getBoundingClientRect().width, 0) + (showCheckbox ? 50 : 0)
        const isFrozen = getComputedStyle(el).position === 'sticky'
        if (!isFrozen && er.left < br.left + frozenW) box.scrollLeft -= (br.left + frozenW - er.left)
        else if (er.right > br.right) box.scrollLeft += (er.right - br.right)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); window.clearTimeout(kbRowSelTimer.current) }
  })

  // Card Merge Rows: runs of consecutive records with the same merge key (rowNo = 1, 2, 3 … in screen order);
  // runs: leader index → its records · skip: the merged records after the leader (no card of their own)
  const cardMerge = useMemo(() => {
    if (!cardMergeKey) return null
    const runs = new Map<number, any[]>(), skip = new Set<number>()
    let m = 0, lead = -1, leadKey: string | null = null
    pagedGroupedRows.slice(0, cardLimit).forEach((r: any, i: number) => {
      if (r.__group || r.__groupTotal) { lead = -1; leadKey = null; return }
      ++m
      if (cardTableRow?.(r, m)) { lead = -1; leadKey = null; return }   // a table row (Table Row Condition) is never merged
      const key = cardMergeKey(r, m)
      if (key !== null && lead >= 0 && key === leadKey) { runs.get(lead)!.push(r); skip.add(i) }
      else { lead = i; leadKey = key; runs.set(i, [r]) }
    })
    return { runs, skip }
  }, [cardMergeKey, cardTableRow, pagedGroupedRows, cardLimit])
  // Table Row Condition: runs of consecutive "true" records (rowNo = 1, 2, 3 … in screen order) shown as one
  // normal table. runs: leader index → indices of its records · skip: the records after the leader
  const cardTableRuns = useMemo(() => {
    if (!cardTableRow) return null
    const runs = new Map<number, number[]>(), skip = new Set<number>()
    let m = 0, lead = -1
    pagedGroupedRows.slice(0, cardLimit).forEach((r: any, i: number) => {
      if (r.__group || r.__groupTotal) { lead = -1; return }
      if (!cardTableRow(r, ++m)) { lead = -1; return }
      if (lead >= 0) { runs.get(lead)!.push(i); skip.add(i) } else { lead = i; runs.set(i, [i]) }
    })
    return runs.size ? { runs, skip } : null
  }, [cardTableRow, pagedGroupedRows, cardLimit])
  // Card view: cards per row of every shown card (rowNo = 1, 2, 3 … in screen order) → grid tracks = LCM of the counts
  const cardSpans = useMemo(() => {
    if (narrow || !cardPerRow) return null
    let m = 0
    const ks: number[] = pagedGroupedRows.slice(0, cardLimit).map((r: any, i: number) => {
      if (r.__group || r.__groupTotal) return 0
      ++m
      return cardMerge?.skip.has(i) ? 0 : cardPerRow(r, m)
    })
    return { L: cardLcm(ks), ks }
  }, [narrow, cardPerRow, pagedGroupedRows, cardLimit, cardMerge])
  const cardGridN = cardSpans ? cardSpans.L : cardCols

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
  // Card view: height of the scrolling area. The frozen cards (top) and the Total / Summary (bottom) are only held
  // in place when there is room left between them for the other cards to scroll (a short window / phone: no).
  const [cardVpH, setCardVpH] = useState(0)
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setCardVpH(el.clientHeight))
    ro.observe(el); setCardVpH(el.clientHeight)
    return () => ro.disconnect()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardView, executed])
  const cardStickyOk = cardVpH >= 420

  // Row Freeze Condition (Report Property): records for which it is true stay fixed under the column header while
  // the rows scroll (e.g. Ledger "ord == 0" → the Opening Balance). Index set into pagedGroupedRows (rowNo = 1, 2, 3 …)
  const frozenRowIdx = useMemo(() => {
    const expr = String((report as any)?.freezeRowExpr ?? '').trim()
    const out: number[] = []
    if (!expr) return out
    let m = 0
    pagedGroupedRows.forEach((r: any, i: number) => {
      if (r.__group || r.__groupTotal) return
      const rec: Record<string, any> = {}
      for (const k of Object.keys(r)) if (!k.startsWith('__')) rec[k] = r[k]
      if (cardEval(expr, { ...cardScope, ...rec, row: rec, rowNo: ++m })) out.push(i)
    })
    return out
  }, [report, cardScope, pagedGroupedRows])
  const frozenRowSet = useMemo(() => new Set(frozenRowIdx), [frozenRowIdx])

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
  // ── Totals ──
  const totals = useMemo(() => {
    const t: Record<string,number> = {}
    if (report.grandTotal) visCols.forEach(c => { if (c.displayToatl && (c.dataType==='numeric'||c.dataType==='character')) { t[c.cname]=sortedData.reduce((s,r)=>s+(evalColVal(c,r)||0),0) } })
    return t
  }, [sortedData, visCols, report.grandTotal])

  /**
   * Totals of the rows the user has ticked, for the status bar. Picking a few
   * bills then reading their value off the footer is the whole point, so these
   * use the value each cell actually shows — an edited cell counts as what is
   * on screen, not as the number that came back from the server.
   *
   * The columns are the ones marked Display Total in the designer, the same set
   * the grand total uses, whether or not the Grand Total row itself is on.
   */
  const selTotals = useMemo(() => {
    const t: Record<string, number> = {}
    if (!showCheckbox || selectedRows.size === 0) return t
    const cols = visCols.filter(c => c.displayToatl && (c.dataType === 'numeric' || c.dataType === 'character'))
    if (!cols.length) return t
    sortedData.forEach((r: any, i: number) => {
      if (!selectedRows.has(ridOf(r, i))) return
      cols.forEach(c => { t[c.cname] = (t[c.cname] ?? 0) + parseNum(cellValueFor(c, r, i, i)) })
    })
    return t
  }, [sortedData, visCols, selectedRows, showCheckbox, cellValueFor, ridOf])

  const fmtTotal = useCallback((k: string, v: number) => {
    const col = visCols.find(c => c.cname === k)
    // a column under a group header carries the group's name — "Opening Debit", not three "Debit"s
    const cap = String(col?.caption || k).replace(/~/g, ' ').trim()
    let grp = String(col?.colGroup ?? '').replace(/~/g, ' ').trim()
    // an all-caps group (OPENING) reads as "Opening" next to the column caption
    if (grp && grp === grp.toUpperCase() && /[A-Z]/.test(grp)) grp = grp.toLowerCase().replace(/\b\w/g, ch => ch.toUpperCase())
    const label = grp && !cap.toLowerCase().startsWith(grp.toLowerCase()) ? `${grp} ${cap}` : cap
    return `${label}: ${v.toLocaleString('en-IN', {
      minimumFractionDigits: col?.colDecimal ?? 0,
      maximumFractionDigits: col?.colDecimal ?? 2,
      useGrouping: col?.applyComma !== false })}`
  }, [visCols])

  // ── Report Summary rows (css-dev Summary tab) ──
  const summaryVals = useMemo(() => computeSummary(report?.summary, sortedData, visCols, report?.column ?? [], { ...((svc as any)?.variables ?? {}), ...appliedParams }),
    [report?.summary, sortedData, visCols, report?.column, appliedParams, svc])
  summaryValsRef.current = summaryVals
  const sumHead = summaryVals.filter(isHeadSum), sumFoot = summaryVals.filter(sv => !isHeadSum(sv))

  // ── Running Total: pre-compute per-row cumulative sums ──────────────────────
  // runningTotal columns: accumulate value row-by-row; if groups exist → reset per group
  const runningTotals = useMemo(() => {
    const rtCols = visCols.filter(c => c.runningTotal && (c.dataType === 'numeric' || c.dataType === 'character'))
    if (!rtCols.length) return new Map<number, Record<string, any>>()
    // map: originalIndex → { cname: cumulativeValue }
    const result = new Map<number, Record<string, any>>()
    const acc: Record<string, number> = {}
    rtCols.forEach(c => { acc[c.cname] = 0 })
    const rows = groups.length ? fullGroupedRows : sortedData.map((r, i) => ({ ...r, __isDataRow: true, __originalIndex: i }))
    for (const row of rows) {
      if (row.__group) {
        // new group → reset accumulators
        if (groups.length) rtCols.forEach(c => { acc[c.cname] = 0 })
        continue
      }
      if (row.__groupTotal || row.__extraFooter) continue
      if (!row.__isDataRow) continue
      const rowIdx = row.__originalIndex as number
      const snap: Record<string, any> = {}
      rtCols.forEach(c => {
        // a row whose own value is empty (expression gives '' / null, e.g. lvl == 1 ? debit - credit : '') adds
        // nothing and shows no running figure ('' → blank cell) — detail / narration lines under a voucher stay blank.
        // The raw result is read un-coerced: a numeric column's evalColVal would turn '' into 0.
        const raw = c.colexpression?.trim() ? colRawVal(c, { ...row, rowNo: rowIdx }, exprScope) : row[c.cname]
        if (raw === null || raw === undefined || raw === '') { snap[c.cname] = ''; return }
        const v = parseNum(c.colexpression?.trim() ? evalColVal(c, { ...row, rowNo: rowIdx }, exprScope) : row[c.cname])
        acc[c.cname] = (acc[c.cname] ?? 0) + (isNaN(v) ? 0 : v)
        snap[c.cname] = acc[c.cname]
      })
      result.set(rowIdx, snap)
    }
    return result
  }, [sortedData, visCols, groups, fullGroupedRows])

  // Status bar Count / Sum / Average of the selected cells — the value each cell SHOWS: an expression / manual
  // column (bal = debit - credit) and a Running Total column count as on screen, not the empty SQL field
  const stats = useMemo(() => {
    if (!selectedCells.size) return null
    const nums: number[] = []
    selectedCells.forEach(key => {
      const [r,c] = key.split(':').map(Number)
      const row = sortedData[r]; const col = visCols[c]
      if (!row || !col || col.dataType !== 'numeric') return
      const base = cellValueFor(col, row, r, r)
      const v = col.runningTotal ? (runningTotals.get(r)?.[col.cname] ?? base) : base
      if (v === null || v === undefined || v === '') return
      const n = parseNum(v); if (!isNaN(n)) nums.push(n)
    })
    if (!nums.length) return { count: selectedCells.size }
    const sum = nums.reduce((a,b)=>a+b,0)
    // all cells in one column → Sum / Average in that column's own format (decimals, Accounting "(25,400.00)" …)
    const cs = new Set([...selectedCells].map(k => +k.slice(k.lastIndexOf(':') + 1)))
    const col = cs.size === 1 ? visCols[[...cs][0]] : undefined
    return { count: selectedCells.size, sum, average: sum/nums.length, col: col?.dataType === 'numeric' ? col : undefined }
  }, [selectedCells, sortedData, visCols, cellValueFor, runningTotals])

  // Keep the print-args snapshot current (used by the reportHtml() script helper).
  // Inject running total values so print / PDF see the same computed values as the table view
  // MUST be after runningTotals declaration (useMemo dependency)
  /**
   * Tree View: a closed branch is closed everywhere, not only on screen — what
   * is printed or sent to Excel is the set the table is showing. Without this a
   * collapsed trial balance printed every leaf under every group it had hidden.
   *
   * Held as the sortedData indices that survive, because the running totals are
   * keyed by those indices and have to be read before anything is dropped.
   */
  const treeVisible = useMemo(() => {
    if (!treeOn) return null
    const keep = new Set<number>()
    for (const r of treeRows) {
      const oi = (r as any)?.__originalIndex
      if (typeof oi === 'number' && oi >= 0) keep.add(oi)
    }
    return keep
  }, [treeOn, treeRows])

  /** The annotated rows print and Excel group by — tree-filtered when it is on. */
  const printAnnotated = treeOn ? treeRows : annotatedRows

  const printData = useMemo(() => {
    const rtPrintCols = visCols.filter(c => c.runningTotal)
    const base = !rtPrintCols.length ? sortedData : sortedData.map((row, i) => {
      const snap = runningTotals.get(i)
      if (!snap) return row
      const patch: any = {}
      rtPrintCols.forEach(c => { if (snap[c.cname] !== undefined) patch[c.cname] = snap[c.cname] })
      return { ...row, ...patch }
    })
    return treeVisible ? base.filter((_, i) => treeVisible.has(i)) : base
  }, [sortedData, visCols, runningTotals, treeVisible])
  printArgsRef.current = { data: printData, cols: visCols, annotated: printAnnotated, grps: groups }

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
    return out.filter(c => c.dataType !== 'image' && c.dataType !== 'attachment')
  }
  // Server paging holds one page in `rows`; an export must carry the whole result
  const fetchAllRows = async (): Promise<any[]> => {
    const p: Record<string, any> = {}
    for (const [k, v] of Object.entries(appliedParams || {})) {
      if (v === null || v === undefined) { p[k] = v; continue }
      if (typeof v === 'function') continue
      if (typeof v === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(v)) { const [d, m, y] = v.split('/'); p[k] = `${y}-${m}-${d}`; continue }
      if (Array.isArray(v)) { p[k] = v.join(','); continue }
      if (typeof v === 'object') { try { JSON.stringify(v); p[k] = v } catch { /* circular — skip */ } continue }
      p[k] = v
    }
    const ps0 = pagedSortRef.current
    const base = (report.sqlData || '').replace(/;\s*$/, '').trim()
    const sql = ps0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ps0.cname) ? `SELECT * FROM (\n${base}\n) all_q ORDER BY ${ps0.cname} ${ps0.dir === 'desc' ? 'DESC' : 'ASC'}` : base
    const res = await queryData(app ?? '', sql, p, undefined, { noCache: true })
    if (res.data?.status === false) throw new Error(res.data?.message || 'Query failed')
    return res.data?.rows ?? res.data?.Data?.[0] ?? []
  }
  const exportExcelNow = async () => {
    if (usePagination && eachPageCall) {
      try {
        const all = await fetchAllRows()
        dpdpService.logExport(report?.rname ?? 'report', 'Excel', all.length)
        exportExcel(all, exportCols(), report?.rcaption ?? report?.rname ?? 'Report', themeColor,
          [report?.rcaption ?? report?.rname ?? '', ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!))].filter(Boolean) as string[],
          printAnnotated, groups, report?.column, summaryVals, sumColor, !!report?.grandTotal)
      } catch (e: any) { toast.error(e?.message || 'Export failed') }
      return
    }
    dpdpService.logExport(report?.rname ?? 'report', 'Excel', treeVisible ? treeVisible.size : sortedData.length)
    // Inject running total values into data rows for export
    const rtCols = exportCols().filter(c => c.runningTotal)
    const withRt = rtCols.length
      ? sortedData.map((row, i) => {
          const snap = runningTotals.get(i)
          if (!snap) return row
          const patch: any = {}
          rtCols.forEach(c => { if (snap[c.cname] !== undefined) patch[c.cname] = snap[c.cname] })
          return { ...row, ...patch }
        })
      : sortedData
    // Tree View: only the rows the table is showing
    const exportData = treeVisible ? withRt.filter((_, i) => treeVisible.has(i)) : withRt
    exportExcel(
      exportData, exportCols(),
      report?.rcaption ?? report?.rname ?? 'Report',
      themeColor,
      [report?.rcaption ?? report?.rname ?? '', ...[report?.title1, report?.title2, report?.title3].filter(Boolean).map(t => resolveStr(t!))].filter(Boolean) as string[],
      printAnnotated, groups, report?.column, summaryVals, sumColor, !!report?.grandTotal)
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
      const v = cellExprVal(c, exprRowFor(row, (row as any)?.__originalIndex ?? -1), exprScope)
      if (v === null || v === undefined || v === '') return ''
      if (c.dataType === 'numeric') { const n = parseNum(v); return Number.isFinite(n) ? n : v }
      const f = formatValue(v, c); return f === null || f === undefined ? '' : String(f)
    }
    // Tree View: a closed branch stays closed in the file too
    const dataRows = treeVisible ? sortedData.filter((_, i) => treeVisible.has(i)) : sortedData
    dpdpService.logExport(report?.rname ?? 'report', fmt.toUpperCase(), dataRows.length)
    setExporting(fmt)
    try {
      if (fmt === 'csv') {
        const q = (x: any) => { const t = String(x ?? ''); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
        const lines = [cols.map(c => q(c.caption || c.cname)).join(','), ...dataRows.map(r => cols.map(c => q(cell(r, c))).join(','))]
        save(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), 'csv')
      } else if (fmt === 'json') {
        const data = dataRows.map(r => Object.fromEntries(cols.map(c => [c.cname, cell(r, c)])))
        save(new Blob([JSON.stringify({ report: report?.rname ?? '', caption: report?.rcaption ?? '', exportedAt: new Date().toISOString(), rows: data }, null, 2)], { type: 'application/json' }), 'json')
      } else if (fmt === 'xml') {
        const esc = (x: any) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        const tag = (n: string) => { const t = n.replace(/[^A-Za-z0-9_.-]/g, '_'); return /^[A-Za-z_]/.test(t) ? t : '_' + t }
        const body = dataRows.map(r => `  <row>\n${cols.map(c => `    <${tag(c.cname)}>${esc(cell(r, c))}</${tag(c.cname)}>`).join('\n')}\n  </row>`).join('\n')
        save(new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<report name="${esc(report?.rname ?? '')}" caption="${esc(report?.rcaption ?? '')}">\n${body}\n</report>\n`], { type: 'application/xml' }), 'xml')
      } else {
        // PDF and Image use the report's print layout (same as 🖨 Print)
        // PDF / Image look like the screen: the on-screen columns, stacked values below their main column
        // Card view → the cards; Table view → the table
        let html = (cardView ? printCards(printData, visCols, { ...report, __summaryVals: summaryVals, __exprScope: exprScope, __cardPer: cardPerRow, __cardMerge: cardMergeKey, __cardTable: cardTableRow } as any, themeColor, resolveStr, report?.column, (report as any)?.cardsPerRow, groups.length ? printAnnotated : undefined) : printReport(printData, visCols, { ...report, __summaryVals: summaryVals, __exprScope: exprScope } as any, themeColor, printAnnotated, groups, resolveStr, report?.column)) || ''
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
    // measure with the fonts the table really uses (report theme font / size), read from the DOM
    const box = scrollContainerRef.current
    const fontOf = (el: Element | null | undefined, fb: string) => {
      if (!el) return fb
      const cs = getComputedStyle(el)
      return `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    }
    const baseFam = rptFont || getComputedStyle(document.body).fontFamily || 'sans-serif'
    const headFont = fontOf(box?.querySelector('thead th'), `700 ${rptFontSize || 12}px ${baseFam}`)
    const cellFont = fontOf(box?.querySelector('tbody td'), `400 ${rptFontSize || 13}px ${baseFam}`)
    const tagFont  = cellFont.replace(/^\S+/, '600')
    const headLs   = parseFloat(getComputedStyle(box?.querySelector('thead th') ?? document.body).letterSpacing) || 0
    // ref kept in sync so setColumnHidden (defined earlier) can schedule a re-fit
    const newWidths = new Map<number,number>()
    visCols.forEach((col, i) => {
      // Skip image columns — keep their designer-set width unchanged
      if (col.dataType === 'image') {
        // widen for a cell that carries several photos, so they are not squeezed
        const most = sortedData.reduce((m, r) => Math.max(m, imgList(r?.[col.cname]).length), 1)
        newWidths.set(i, col.colWith ?? Math.min(240, 60 * most))
        return
      }
      // Header: caption in the header's own font + room for the sort / menu icons
      ctx.font = headFont
      // + letter-spacing (canvas ignores it: 'Season' wrapped to 'Seaso n') + padding 20, menu ⋮, sort icon
      const cap = String(col.caption || col.cname)
      let max = Math.max(60, ctx.measureText(cap).width + cap.length * headLs + 60)
      // Cells: the text the cell SHOWS (formatted dates / numbers, prefix-less), in the cell
      // font — raw values made dates as wide as '2026-03-31T18:30:00.000Z' and numbers short
      const sample = Math.min(300, sortedData.length)
      // the text a cell shows: formatted value + Prefix / Suffix ("45,000.00 Cr")
      const hasFix = !!(col.colPrefix || col.colPrefixExpr || col.colSuffix || col.colSuffixExpr)
      // value the cell shows: a manual / expression column has nothing in the SQL row (bal = debit - credit),
      // a Running Total column shows the running sum (runningTotals is keyed by the row's place in sortedData)
      const valOf = (row: any, r: number) => {
        const base = cellValueFor(col, row, r, r)
        return col.runningTotal ? (runningTotals.get(r)?.[col.cname] ?? base) : base
      }
      const shownOf = (row: any, r: number) => { const v = valOf(row, r); const f = formatValue(v, col); return hasFix ? applyColFix(col, f, { ...row, rowNo: r, [col.cname]: v }) : f }
      // Tree view: the first column also holds the open / close chevron (18 px + 5 px gap)
      const treePad = treeOn && i === 0 ? 23 : 0
      const treeTopLevel = treeOn && sortedData.length ? Math.min(...sortedData.slice(0, 2000).map(treeLevelOf)) : 0
      for (let r = 0; r < sample; r++) {
        const row = sortedData[r]; if (!row) continue
        // Conditional Format of this cell: its indent replaces the 12 px left padding (Tree levels are
        // indented this way — Trial Balance - Tree), and bold / a bigger font are wider too
        const cs: any = (col.condFormat?.length ? evalCondFmt(col, row) : {}) ?? {}
        const indentExtra = cs.paddingLeft ? Math.max(0, parseFloat(String(cs.paddingLeft)) - 12) : 0
        let font = col.tag ? tagFont : cellFont
        // css-dev column Font Size / Family / Bold (conditional formatting below still wins)
        if (col.colFontFamily?.trim()) font = font.replace(/^(\S+\s+\S+)\s.*$/, `$1 ${colTextStyle(col).fontFamily}`)
        if (col.colFontSize && col.colFontSize > 0) font = font.replace(/\d+(\.\d+)?px/, `${col.colFontSize}px`)
        if (col.fontPick?.includes('bold')) font = font.replace(/^\S+/, '700')
        if (cs.fontWeight === 'bold') font = font.replace(/^\S+/, '700')
        if (cs.fontSize) font = font.replace(/\d+(\.\d+)?px/, String(cs.fontSize))
        if (cs.fontFamily) font = font.replace(/^(\S+\s+\S+)\s.*$/, `$1 ${cs.fontFamily}`)
        ctx.font = font
        const shown = shownOf(row, r)
        let w = ctx.measureText(String(shown ?? '')).width + (col.tag ? 22 : 0) + treePad + indentExtra
        // stacked values (shown below the main value) need their own width too
        ctx.font = cellFont
        for (const sc of (col.stackCols ?? [])) {
          const sd = colByName.get(sc)
          w = Math.max(w, ctx.measureText(String(sd ? formatValue(row[sc], sd) : (row[sc] ?? ''))).width * 0.92)
        }
        // Tree View: a detail line under a parent (narration, a long description) widens the column only so far —
        // a column sized to one long narration pushed the amounts off the screen
        if (treeOn && treeLevelOf(row) > treeTopLevel) w = Math.min(w, 300)
        max = Math.max(max, w + 26)   // cell padding 12 + 10, plus a little air
      }
      // Row Freeze Condition rows are drawn bold under the header — measure them in the bold font
      ctx.font = cellFont.replace(/^\S+/, '700')
      for (const fi of frozenRowIdx) {
        const row = pagedGroupedRows[fi]; if (!row) continue
        max = Math.max(max, ctx.measureText(String(shownOf(row, row.__originalIndex ?? fi) ?? '')).width + 26)
      }
      // Fit to the content (60–600 px). The designer width used to be a minimum, so a column
      // saved at 400 px never shrank and Auto-fit looked like it did nothing.
      newWidths.set(i, Math.round(Math.max(60, Math.min(max, 600))))
    })
    setColWidths(newWidths)
    // Second pass on what is actually drawn: a cell whose own style differs from the sampled one
    // (Conditional Format indent / bold / font size — Trial Balance - Tree's Particulars in Verdana
    // bold with a 36 px indent) can still be clipped. Widen each column to its widest drawn cell.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const host = box ?? document
      const grow = new Map<number, number>()
      visCols.forEach((col, i) => {
        if (col.dataType === 'image') return
        let need = 0
        host.querySelectorAll<HTMLElement>(`td[data-cname="${CSS.escape(col.cname)}"]`).forEach(td => {
          if (td.offsetParent === null) return
          const over = td.scrollWidth - td.clientWidth
          if (over > 0) need = Math.max(need, over)
        })
        if (need > 0) grow.set(i, need)
      })
      if (!grow.size) return
      setColWidths(prev => {
        const next = new Map(prev)
        grow.forEach((extra, i) => next.set(i, Math.round(Math.min(600, (next.get(i) ?? newWidths.get(i) ?? 120) + extra + 4))))
        return next
      })
    }))
  }
  // keep ref in sync so earlier-defined callbacks (setColumnHidden) can call it
  autoFitAllRef.current = autoFitAll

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

  // ── Grand total (Σ) row ──────────────────────────────────────────────────
  // Report Properties → Σ Position: 'footer' (the default, and how every report
  // behaved before the setting existed) or 'header'. One row definition serves
  // both; only the divider flips side, so the Σ always sits against the data.
  const hasGrandTotal = !!report.grandTotal && Object.keys(totals).length > 0
  const totalPos: 'header' | 'footer' = (report as any).grandTotalPos === 'header' ? 'header' : 'footer'
  // the footer also carries the Report Summary rows, so it renders for those alone
  const showTotalRow = (hasGrandTotal && totalPos === 'footer') || sumFoot.length > 0
  const grandTotalTr = (where: 'header' | 'footer') => {
    const tint = 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #fff)'
    const line = `inset 0 ${where === 'footer' ? '2px' : '-2px'} 0 color-mix(in srgb, var(--css-primary,#106ebe) 27%, #fff)`
    return (
      <tr style={{ background: tint, fontWeight: 700 }}>
        {showIndCol && <td style={{ width: cardIndWidth, minWidth: cardIndWidth, padding: 0, boxShadow: line, background: tint }} />}
        {showCheckbox && <td style={{ borderTop: 'none', boxShadow: line, padding: '7px 6px', background: tint }} />}
        {visCols.map((c, ci) => (
          <td key={c.cname} style={{ padding: '7px 10px', background: tint, textAlign: c.alignment as any ?? (c.dataType === 'numeric' ? 'right' : 'left'), borderTop: 'none', boxShadow: line, color: rptHeaderBg || 'var(--css-primary,#106ebe)', fontWeight: 700, fontSize: 13 }}>
            {ci === 0 ? (usePagination && eachPageCall ? 'Page Total' : 'Total') : totals[c.cname] !== undefined ? formatValue(totals[c.cname], { ...c, dataType: 'numeric' as const }) : ''}
          </td>
        ))}
      </tr>
    )
  }

  /** The same Σ block for Card view — first card or last, by the same setting. */
  const grandTotalCard = (
    <div style={{ gridColumn: '1 / -1', border: `1px solid ${themeColor}55`, borderRadius: 8, padding: '10px 12px', background: '#f8fafc' }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: themeColor, marginBottom: 4 }}>Total</div>
      {visCols.filter((c: ColDef) => totals[c.cname] !== undefined).map((c: ColDef) => (
        <div key={c.cname} style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginTop: 2 }}>
          <span style={{ fontSize: 11, color: '#6b7280', minWidth: 90 }}>{c.caption}</span>
          <span style={{ fontSize: 13, fontWeight: 700, flex: 1, textAlign: (c.alignment || 'right') as any }}>{formatValue(totals[c.cname], { ...c, dataType: 'numeric' as const })}</span>
        </div>
      ))}
    </div>
  )

  // ── Styles ──
  const headerBg = themeColor   // blue report title bar — always app primary color
  const btnS: React.CSSProperties = { padding:'6px 14px', background:'rgba(255,255,255,.2)', color:'white', border:'1px solid rgba(255,255,255,.3)', borderRadius:4, fontSize:13, fontWeight:600, cursor:'pointer', whiteSpace:'nowrap', fontFamily:"'Outfit',sans-serif" }
  const DIVIDER = '1px solid rgba(255,255,255,.25)'
  const FREEZE_BORDER = '2px solid ' + (rptHeaderBg || 'var(--css-primary,#106ebe)') + '88'
  const fmtCaption = (cap: string): React.ReactNode => {
    if (!cap.includes('~')) return cap
    const parts = cap.split('~')
    return parts.map((s, i) => i === 0 ? <React.Fragment key={i}>{s}</React.Fragment> : <React.Fragment key={i}><br/>{s}</React.Fragment>)
  }
  const thS = (i: number): React.CSSProperties => ({
    padding:'8px 10px', fontWeight:700, fontSize: rptFontSize || 12, color: rptHeaderColor || '#fff',
    fontFamily: rptFont || undefined,
    background: i < frozen ? (rptHeaderBg || 'var(--css-primary,#106ebe)') : (rptHeaderBg || 'var(--css-primary,#106ebe)'),
    borderTop: '2px solid rgba(255,255,255,0.3)',
    borderBottom:'2px solid rgba(255,255,255,0.4)',
    borderRight: i === frozen-1 ? FREEZE_BORDER : '1px solid rgba(255,255,255,0.2)',
    whiteSpace:'normal', cursor:'pointer', userSelect:'none',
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
        // the Pivot config on show (its own, or the one picked in the dropdown / tab) — its "Use Report Groups"
        const pvDefNow: any = bodyOnly ? vDef : (kindV === 'pivot' ? (pivotViewList.find(v => v.id === pvActive.pivot) ?? pivotViewList[0]) : null)
        const useReportGroups = pvDefNow?.noGroups !== true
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
          // Not for a Chart: its points are labelled by the Chart's own Rows only, so a group column there would split
          // one label into several points (Age Wise pie: "91-180" once per party)
          // Pivot config "Use Report Groups" off (css-dev Pivot configs) → the pivot leaves the report groups out too,
          // while the table keeps them (View Switch One By One shows both at once)
          const grpKeys = pivotTab === 'chart' || !useReportGroups ? [] : groups.map(g => g.groupName).filter(k => !!k && sortedData.some(r => k in r))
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
                    // Chart Options of this chart config (css-dev Chart tab → Chart Options); empty = defaults
                    const co: any = ((bodyOnly ? vDef : activeChartView) as any)?.opts ?? (bodyOnly ? {} : (report as any)?.chartConfig?.opts) ?? {}
                    const userColors = String(co.colors ?? '').split(',').map((s: string) => s.trim()).filter(Boolean)
                    const COLORS = userColors.length ? userColors : [themeColor,'#f59e0b','#10b981','#8b5cf6','#ef4444','#06b6d4','#ec4899','#84cc16']
                    void configXAxis
                    const measCap = (m: string) => allCols.find(c=>c.cname===m)?.caption||m
                    let chartData: Record<string, any>[] = pivot.rowCombos.map(rc => {
                          // X label: every Row field of the Chart (formatted) joined — the Chart config's X axis only seeds the Rows
                          const label = pivot.rowKeys.map(k => pvDim(k, (rc as any)[k])).filter(Boolean).join(' / ') || 'Total'
                          const point: Record<string,any> = { name: label }
                          pivot.colCombos.forEach(cc => {
                            const colLabel = pivot.colKeys.length ? pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('/') : ''
                            activeMeasKeys.forEach(m => {
                              const rk = pivot.rkKeys.map(k=>String((rc as any)[k]??'')).join('|')
                              const ck = pivot.colKeys.map(k=>String((cc as any)[k]??'')).join('|')
                              // one measure → the series is named by its column value alone ("31-60", not "31-60 · Payable")
                              const key = colLabel ? (activeMeasKeys.length > 1 ? `${colLabel} · ${measCap(m)}` : colLabel) : measCap(m)
                              const v = pivot.agg.get(`${rk}||${ck}||${m}`)
                              let n = typeof v === 'number' ? v : (parseNum(v) || 0)
                              if (co.hideNegative && n < 0) n = 0
                              point[key] = n
                            })
                          })
                          return point
                        })
                    let dataKeys = Object.keys(chartData[0] ?? {}).filter(k=>k!=='name')
                    // Hide Negative: a series that is now zero everywhere (On Account …) leaves the legend too
                    if (co.hideNegative) dataKeys = dataKeys.filter(k => chartData.some(p => Number(p[k]) !== 0))
                    const totOf = (p: Record<string, any>) => dataKeys.reduce((t, k) => t + (Number(p[k]) || 0), 0)
                    if (co.sortBy === 'valueDesc' || co.sortBy === 'valueAsc') chartData = [...chartData].sort((a, b) => (totOf(a) - totOf(b)) * (co.sortBy === 'valueDesc' ? -1 : 1))
                    // Top N: the N largest X values keep their place; the rest are summed into "Others" at the end
                    const topN = Math.floor(Number(co.topN) || 0)
                    if (topN > 0 && chartData.length > topN) {
                      const keep = new Set([...chartData].sort((a, b) => totOf(b) - totOf(a)).slice(0, topN))
                      const others: Record<string, any> = { name: 'Others' }
                      dataKeys.forEach(k => { others[k] = 0 })
                      chartData.filter(p => !keep.has(p)).forEach(p => dataKeys.forEach(k => { others[k] += Number(p[k]) || 0 }))
                      chartData = [...chartData.filter(p => keep.has(p)), others]
                    }
                    // Compact Numbers: Indian K / L / Cr
                    const fmtN = (v: any, dec = 2) => {
                      const n = Number(v) || 0
                      if (co.compact) {
                        const a = Math.abs(n)
                        if (a >= 1e7) return (n / 1e7).toFixed(2).replace(/\.?0+$/, '') + ' Cr'
                        if (a >= 1e5) return (n / 1e5).toFixed(2).replace(/\.?0+$/, '') + ' L'
                        if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.?0+$/, '') + ' K'
                      }
                      return n.toLocaleString('en-IN', { maximumFractionDigits: dec })
                    }
                    const labelsMode: string = co.labels ?? 'auto'
                    const angle = Number.isFinite(Number(co.xAngle)) && co.xAngle !== undefined && co.xAngle !== '' ? Number(co.xAngle) : -30
                    // X axis height from the longest label and the angle, so rotated names never run into the legend
                    const maxLen = Math.min(narrow ? 12 : 28, Math.max(0, ...chartData.map(p => String(p.name ?? '').length)))
                    const xH = angle === 0 ? 30 : Math.min(160, Math.round(16 + maxLen * 6.2 * Math.abs(Math.sin(angle * Math.PI / 180))))
                    const xTick = (v: any) => { const t = String(v ?? ''); return t.length > maxLen ? t.slice(0, maxLen - 1) + '…' : t }
                    const legendEl = co.legend === 'none' ? null
                      : co.legend === 'right' ? <Legend layout="vertical" align="right" verticalAlign="middle" wrapperStyle={{ fontSize: narrow ? 11 : 12, paddingLeft: 12 }} />
                      : co.legend === 'top' ? <Legend verticalAlign="top" wrapperStyle={{ fontSize: narrow ? 11 : 12, paddingBottom: 8 }} />
                      : <Legend wrapperStyle={{ fontSize: narrow ? 11 : 12, paddingTop: 6 }} />
                    const gridEl = co.grid === false ? null : <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                    const tipEl = <Tooltip formatter={(v:any)=>fmtN(v)} />
                    const horiz = !!co.horizontal && (chartType === 'bar' || chartType === 'stacked')
                    const catW = Math.min(220, Math.max(60, Math.round(maxLen * 6.6)))
                    const axesEl = horiz ? <>
                        <XAxis type="number" tick={{ fontSize:11 }} tickFormatter={v=>fmtN(v, 0)} />
                        <YAxis type="category" dataKey="name" width={catW} tick={{ fontSize:11 }} interval={0} tickFormatter={xTick} />
                      </> : <>
                        <XAxis dataKey="name" angle={angle} textAnchor={angle === 0 ? 'middle' : 'end'} tick={{ fontSize:11 }} height={xH} interval={0} tickFormatter={xTick} />
                        <YAxis tick={{ fontSize:11 }} tickFormatter={v=>fmtN(v, 0)} />
                      </>
                    const barLabel = labelsMode === 'value' ? { position: (horiz ? 'right' : 'top') as any, fontSize: 10, formatter: (v: any) => (Number(v) ? fmtN(v) : '') } : undefined
                    const stackLabel = labelsMode === 'value' ? { position: 'center' as any, fontSize: 10, fill: '#fff', formatter: (v: any) => (Number(v) ? fmtN(v) : '') } : undefined
                    const margin = { top: 8, right: 20, left: 10, bottom: 4 }
                    // Pie: positive slices only; labels per Data Labels, none under Min Label % (default 3)
                    const pieData = chartData.filter(p => Number(p[dataKeys[0]]) > 0)
                    const pieTotal = pieData.reduce((t, p) => t + (Number(p[dataKeys[0]]) || 0), 0)
                    const minPct = co.minLabelPct === undefined || co.minLabelPct === '' ? 3 : Number(co.minLabelPct) || 0
                    const pieLabel = labelsMode === 'none' ? false : ({ name, percent, value }: any) => {
                      if (percent * 100 < minPct) return ''
                      const pct = `${(percent * 100).toFixed(0)}%`
                      if (labelsMode === 'value') return fmtN(value)
                      if (labelsMode === 'percent' || (labelsMode === 'auto' && narrow)) return pct
                      if (labelsMode === 'name') return name
                      return `${name} ${pct}`
                    }
                    const chartTypes: { key: 'bar'|'line'|'area'|'pie'|'stacked'; label: string }[] = [
                      { key:'bar',     label:'Bar'     },
                      { key:'stacked', label:'Stacked' },
                      { key:'line',    label:'Line'    },
                      { key:'area',    label:'Area'    },
                      { key:'pie',     label:'Pie'     },
                    ]
                    const h = Number(co.height) > 0 ? Number(co.height) : 0
                    return (
                      <>
                        {/* Chart type selector */}
                        <div style={{ display:'flex', gap:6, marginBottom:12, flexShrink:0, alignItems:'center', flexWrap:'wrap' }}>
                          {configTitle && <span style={{ fontSize:14, fontWeight:700, color:'#374151', marginRight:8 }}>{configTitle}</span>}
                          {!bodyOnly && chartTypes.map(ct => (
                            <button key={ct.key} onClick={()=>setChartType(ct.key)}
                              style={{ padding:'4px 14px', borderRadius:5, border:`1px solid ${chartType===ct.key?themeColor:'#d1d5db'}`, background:chartType===ct.key?themeColor:'#fff', color:chartType===ct.key?'#fff':'#374151', fontSize:12, fontWeight:600, cursor:'pointer' }}>
                              {ct.label}
                            </button>
                          ))}
                        </div>
                        {/* Chart */}
                        <div style={h ? { height: h, flexShrink: 0 } : { flex:1, minHeight:0 }}>
                          <ResponsiveContainer width="100%" height="100%">
                            {chartType === 'pie' ? (
                              <PieChart>
                                {/* a pie can only show shares of a positive total: zero / negative slices (credits,
                                    on-account) are left out instead of breaking the angles and percentages */}
                                <Pie data={pieData} dataKey={dataKeys[0]} nameKey="name" cx="50%" cy="50%" outerRadius="70%" innerRadius={co.donut ? '45%' : 0}
                                  label={pieLabel as any} labelLine={labelsMode !== 'none' ? ((p: any) => p.percent * 100 < minPct ? <g /> : <path d={`M${p.points?.[0]?.x},${p.points?.[0]?.y}L${p.points?.[1]?.x},${p.points?.[1]?.y}`} stroke={p.stroke} fill="none" />) as any : false}>
                                  {pieData.map((_,i) => <Cell key={i} fill={COLORS[i%COLORS.length]} />)}
                                </Pie>
                                {co.donut && <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle" style={{ fontSize: narrow ? 12 : 15, fontWeight: 700, fill: '#374151' }}>{fmtN(pieTotal)}</text>}
                                {tipEl}
                                {legendEl}
                              </PieChart>
                            ) : chartType === 'line' ? (
                              <LineChart data={chartData} margin={margin}>
                                {gridEl}{axesEl}{tipEl}{legendEl}
                                {dataKeys.map((k,i) => <Line key={k} type="monotone" dataKey={k} stroke={COLORS[i%COLORS.length]} strokeWidth={2} dot={{ r:4 }} label={barLabel as any} />)}
                              </LineChart>
                            ) : chartType === 'area' ? (
                              <AreaChart data={chartData} margin={margin}>
                                {gridEl}{axesEl}{tipEl}{legendEl}
                                {dataKeys.map((k,i) => <Area key={k} type="monotone" dataKey={k} stroke={COLORS[i%COLORS.length]} fill={COLORS[i%COLORS.length]+'33'} strokeWidth={2} label={barLabel as any} />)}
                              </AreaChart>
                            ) : chartType === 'stacked' ? (
                              <BarChart data={chartData} margin={margin} layout={horiz ? 'vertical' : 'horizontal'}>
                                {gridEl}{axesEl}{tipEl}{legendEl}
                                {dataKeys.map((k,i) => <Bar key={k} dataKey={k} fill={COLORS[i%COLORS.length]} stackId="a" label={stackLabel as any}
                                  radius={i===dataKeys.length-1 ? (horiz ? [0,3,3,0] : [3,3,0,0]) : [0,0,0,0]} />)}
                              </BarChart>
                            ) : (
                              <BarChart data={chartData} margin={margin} layout={horiz ? 'vertical' : 'horizontal'}>
                                {gridEl}{axesEl}{tipEl}{legendEl}
                                {dataKeys.map((k,i) => <Bar key={k} dataKey={k} fill={COLORS[i%COLORS.length]} label={barLabel as any} radius={horiz ? [0,3,3,0] : [3,3,0,0]} />)}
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
            // The link's values go in as feedParams, not only as defaults: a
            // default loses to a Parameter Expression on the target report, so
            // a drill-down into a report whose Branch has an expression would
            // quietly run for that branch instead of the one clicked.
            feedParams={drillDownFull.info.params}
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
            {showFilterBtn && <button style={btnS} title="Filters" onClick={() => { safeSetParamValues({...appliedParams}); setParamModalOpen(true) }}>🔍</button>}
            {configParams.length > 0 && <button style={btnS} title="Configure" aria-label="Configure" onClick={() => setConfigOpen(true)}>⚙</button>}
            <button style={btnS} title="Refresh" onClick={() => { executeActions('OnRefresh', appliedParams); setCurrentPage(1); runReport(appliedParams, 1) }}>↺</button>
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
          {/* css-dev "Auto Fit Column" On: columns fit by themselves on load, so no button.
              Off: the designer's widths are kept and the button fits them on demand */}
          {report?.autoFitColumn === false && (
            <button style={btnS} onClick={autoFitAll} title="Auto-fit all columns">📏{narrow ? ' Auto-fit columns' : ''}</button>
          )}
          <button data-compact-hide style={btnS} onClick={() => { executeActions('OnRefresh', appliedParams); setCurrentPage(1); runReport(appliedParams, 1) }}>↺ Refresh</button>
          {showFilterBtn && <button data-compact-hide style={btnS} onClick={() => { safeSetParamValues({...appliedParams}); setParamModalOpen(true) }}>🔍 Filters</button>}
          {configParams.length > 0 && <button data-compact-hide style={btnS} title="Configure" onClick={() => setConfigOpen(true)}>⚙ Configure</button>}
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
                onCollapse={pivotActive ? (l: number) => pvSetLevels(l, true) : (l: number) => { executeActions('OnCollapse', appliedParams); collapseLevel(l) }}
                onExpand={pivotActive ? (l: number) => pvSetLevels(l, false) : (l: number) => { executeActions('OnExpand', appliedParams); expandLevel(l) }}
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
                      setPivotPanelOpen(false)
                      executeActions(kind === 'chart' ? 'OnChartClose' : 'OnPivotClose', appliedParams)
                      return
                    }
                    const hasMeas = hasMeasOf(kind)   // each view has its own fields
                    setPvView(kind)
                    setPivotPanelOpen(true)
                    const toFields = !hasMeas && (kind === 'chart' ? chartUserCfg : pivotUserCfg)
                    if (toFields) setPivotSidebarOpen(true)   // nothing configured yet → the field list open to pick from
                    setPivotTab(toFields ? 'fields' : kind)
                    executeActions(kind === 'chart' ? 'OnChartOpen' : 'OnPivotOpen', appliedParams)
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
                executeActions('OnExcel', appliedParams)
                if (pivotActive) { if (pivotExportRef.current) pivotExportRef.current('excel'); return }
                dpdpService.logExport(report?.rname ?? 'report', 'Excel', treeVisible ? treeVisible.size : sortedData.length)
                exportExcel(
                // Tree View: only the rows the table is showing
                treeVisible ? sortedData.filter((_, i) => treeVisible.has(i)) : sortedData, (() => {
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
                  printAnnotated,
                  groups,
                  report?.column,
                  summaryVals, sumColor, !!report?.grandTotal
              )}}
              title="Export to Excel (.xls)">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight:4 }}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
              Excel
            </button>
          )}
          {report?.print && (
            <button style={{ ...btnS, background:'rgba(255,255,255,.25)', borderColor:'rgba(255,255,255,.5)' }}
              onClick={() => { executeActions('OnPrint', appliedParams); if (pivotActive) { if (pivotExportRef.current) pivotExportRef.current('print'); else toast.error('Build the pivot first'); return }; const h = cardView ? printCards(printData, visCols, { ...report, __summaryVals: summaryVals, __exprScope: exprScope, __cardPer: cardPerRow, __cardMerge: cardMergeKey, __cardTable: cardTableRow } as any, themeColor, resolveStr, report?.column, (report as any)?.cardsPerRow, groups.length ? printAnnotated : undefined) : printReport(printData, visCols, { ...report, __summaryVals: summaryVals, __exprScope: exprScope } as any, themeColor, printAnnotated, groups, resolveStr, report?.column); if(h) { if (viewSwitch === 'onebyone') withOneByOne(h).then(setPrintHtml).catch(() => setPrintHtml(h)); else setPrintHtml(h) } }}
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
        // the same report actions as the toolbar buttons: leaving a Pivot / Chart tab → OnPivotClose / OnChartClose,
        // opening one → OnPivotOpen / OnChartOpen (Pivot → Chart fires both)
        const go = (k: 'table' | 'pivot' | 'chart') => {
          if (k === cur) return
          if (cur !== 'table') executeActions(cur === 'chart' ? 'OnChartClose' : 'OnPivotClose', appliedParams)
          if (k === 'table') { setPivotPanelOpen(false); return }
          const toFields = !hasMeasOf(k) && (k === 'chart' ? chartUserCfg : pivotUserCfg)
          if (toFields) setPivotSidebarOpen(true)
          setPvView(k); setPivotPanelOpen(true); setPivotTab(toFields ? 'fields' : k)
          executeActions(k === 'chart' ? 'OnChartOpen' : 'OnPivotOpen', appliedParams)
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
                  <ParamField p={p} value={paramValues[p.paramName] ?? ''} onChange={v => onParamChange(p.paramName, v)} appVars={svc?.variables ?? {}} fed={fedNames.has(String(p.paramName).toLowerCase())} app={app ?? ''} allValues={paramValues} onParamChange={onParamChange} onParamHidden={setParamHidden} onApplyParams={(overrides) => handleApply(overrides)} />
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
        // Show Condition (css-dev → Task → Show Condition). Re-read on every
        // render, so ticking rows or re-running the report can bring a button
        // in or out. An empty condition always shows; one that cannot be
        // evaluated is reported once and the button is left visible, because a
        // button nobody can see is harder to diagnose than a stray one.
        const taskScope: Record<string, any> = {
          ...EXPR_BUILTINS,
          ...((svc as any)?.variables ?? {}), ...((svc as any)?.appVars ?? {}),
          ...appliedParams,
          rowCount: sortedData.length,
          selCount: selectedRows.size,
          rows: sortedData,
        }
        const taskVisible = (t: any): boolean => {
          const expr = String(t?.showCond ?? '').trim()
          if (!expr) return true
          try {
            const keys = Object.keys(taskScope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
            // eslint-disable-next-line no-new-func
            return !!new Function(...keys, `"use strict"; return (${expr})`)(...keys.map(k => taskScope[k]))
          } catch (e: any) {
            console.warn(`[task] "${t?.caption}" Show Condition — ${expr}:`, e?.message ?? e)
            return true
          }
        }
        /**
         * A task's caption, with {…} resolved against the same scope the Show
         * Condition uses. So a caption can simply name a report parameter —
         * "{rtype}" — or decide for itself:
         *   { rtype === 'Summary' ? 'Detailed' : 'Summary' }
         * A caption with no braces is returned untouched, and a piece that
         * cannot be evaluated is left as written rather than blanking the
         * button, which would leave nothing to click and nothing to diagnose.
         */
        const capScope: Record<string, any> = Object.fromEntries(Object.entries(taskScope).map(([k, v]) =>
          [k, (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) ? ((v as any).label ?? (v as any).value) : v]))
        const capKeys = Object.keys(capScope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
        const taskCaption = (t: any): string => {
          const text = String(t?.caption ?? '')
          if (!text.includes('{')) return text
          // Braces are matched by counting, not by a regex, so a caption may use
          // a template literal: { selCount ? `Cancel ${selCount}` : 'Cancel all' }.
          // An unbalanced brace is left exactly as written.
          let out = '', i = 0
          while (i < text.length) {
            const open = text.indexOf('{', i)
            if (open < 0) { out += text.slice(i); break }
            out += text.slice(i, open)
            let depth = 0, j = open
            for (; j < text.length; j++) {
              if (text[j] === '{') depth++
              else if (text[j] === '}') { depth--; if (depth === 0) break }
            }
            if (j >= text.length) { out += text.slice(open); break }
            const k = text.slice(open + 1, j).trim()
            const raw = text.slice(open, j + 1)
            if (/^\w+$/.test(k)) {
              const kk = capKeys.find(x => x.toLowerCase() === k.toLowerCase())
              const v = kk === undefined ? undefined : capScope[kk]
              out += (v === undefined || v === null) ? raw : String(v)
            } else {
              try {
                // eslint-disable-next-line no-new-func
                const v = new Function(...capKeys, `"use strict"; return (${k})`)(...capKeys.map(x => capScope[x]))
                // an object would print as [object Object] — show its label, or
                // leave the caption as written so the mistake is visible
                out += (v === undefined || v === null) ? ''
                  : (typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v))
                    ? String((v as any).label ?? (v as any).value ?? raw)
                    : String(v)
              } catch (e: any) {
                console.warn(`[task] caption "${text}" — ${k}:`, e?.message ?? e)
                out += raw
              }
            }
            i = j + 1
          }
          return out
        }

        const visibleTasks = (report?.tasks ?? []).filter(taskVisible)
        const hasTasks = visibleTasks.some((t: any) => t.type !== 'Group')
        const nodes: React.ReactNode[] = []

        const taskBtnS: React.CSSProperties = {
          padding:'5px 14px', background:'#fff', color:'#374151',
          border:'1px solid #d1d5db', borderRadius:5, fontSize:12,
          fontWeight:600, cursor:'pointer', whiteSpace:'nowrap',
          fontFamily:"'Outfit',sans-serif",
        }

        if (hasTasks) {
          // a hidden Group takes its tasks with it — they have nowhere to live
          const shownGroups = new Set(visibleTasks.filter((t: any) => t.type === 'Group').map((t: any) => t.caption))
          const tasks  = visibleTasks.filter((t: any) => t.type !== 'Group' && (!t.group || shownGroups.has(t.group)))
          const groups = visibleTasks.filter((t: any) => t.type === 'Group')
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
                    {taskCaption(t)}
                  </button>
                )
              })
            } else {
              const grp = groups.find((x: any) => x.caption === g)
              nodes.push(
                <TaskDropdownBtn key={g} label={grp ? taskCaption(grp) : g} items={items}
                  onItemClick={(t: any) => runAction(t.action)} btnStyle={taskBtnS} captionOf={taskCaption} />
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
            {/* Tree view: open the whole report down to a chosen depth */}
            {treeOn && treeDepths.length > 1 && (
              <div style={{ display:'flex', alignItems:'center', gap:4, marginLeft:4 }}>
                <span style={{ fontSize:11, color:'#6b7280', fontWeight:600 }}>Level</span>
                {treeDepths.slice(0, -1).map(l => (
                  <button key={l} onClick={() => treeToLevel(l)} title={`Show down to level ${l}`}
                    style={{ ...taskBtnS, padding:'3px 9px', fontSize:11 }}>{l}</button>
                ))}
                <button onClick={() => treeToLevel(0)} title="Expand everything"
                  style={{ ...taskBtnS, padding:'3px 9px', fontSize:11 }}>All</button>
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
            ...(cardGridN > 1 ? { display:'grid', gridTemplateColumns:`repeat(${cardGridN}, minmax(0, 1fr))`, alignItems:'stretch' }   /* cards in a row: same height */ : { display:'flex', flexDirection:'column' }) }}>
            {sumCard(sumHead)}
            {hasGrandTotal && totalPos === 'header' && grandTotalCard}
            {pagedGroupedRows.length === 0 && <div style={{ padding:20, textAlign:'center', color:'#9ca3af', fontSize:13, gridColumn:'1 / -1' }}>No records</div>}
            {showCheckbox && sortedData.length > 0 && (
              <div style={{ gridColumn:'1 / -1', display:'flex', alignItems:'center', gap:8, padding:'2px 4px', fontSize:12, color:'#374151' }}>
                <CssChk checked={allSelected} color={themeColor}
                  onChange={v => setSelectedRows(v ? allRids() : new Set())} />
                <span style={{ cursor:'pointer', userSelect:'none' }}
                  onClick={() => setSelectedRows(allSelected ? new Set() : allRids())}>Select all</span>
                {selectedRows.size > 0 && <span style={{ color: themeColor, fontWeight:600 }}>· {selectedRows.size} selected</span>}
              </div>
            )}
            {(() => { let n = 0, seg = 0, sp = 0, line = 0, used = 0
              // Sub Reports in a card — the same ▸ chip on the column that carries the sub report
              // and the same detail tables as the table view, under the card's fields
              const cardSubChip = (c: ColDef, row: any, origIdx: number) => {
                if (!subOn || !c.subReport) return null
                if (c.dataType === 'numeric' && !subChipWorthy(cellValueFor(c, row, origIdx, origIdx))) return null   // 0 / empty: nothing to break down
                const d = subDefs.find(x => x.name === c.subReport)
                if (!d || !d.collapsed) return null
                if (!subShowFor(d, row)) return null   // Show When is false for this row
                const open = subIsOpen(origIdx, d)
                const lz = isLazySub(d) ? subRowData[subRowKey(row, d)] : undefined
                const cnt = isLazySub(d)
                  ? (lz && !lz.busy ? subRowMatch(lz.rows, row, d).length : -1)
                  : subMatch(subData[d.name!]?.byKey.get(masterKey(row, d)) ?? [], row, d).length
                if (d.hideEmpty && cnt === 0) return null
                return (
                  <span onClick={e => { e.stopPropagation(); setSubRowOpen(origIdx, d, 'toggle') }}
                    title={open ? `Hide ${d.caption || 'detail'}` : `Show ${d.caption || 'detail'}${cnt > 0 ? ` (${cnt})` : ''}`}
                    style={{ display:'inline-flex', alignItems:'center', gap:3, marginRight:6, padding:'0 7px', height:20,
                      borderRadius:10, border:`1px solid ${themeColor}55`, background: open ? themeColor + '1a' : '#fff',
                      color: themeColor, fontSize:11, fontWeight:700, cursor:'pointer', userSelect:'none', verticalAlign:'middle' }}>
                    {open ? '▾' : '▸'}{cnt > 0 ? cnt : ''}
                  </span>
                )
              }
              const cardSubs = (row: any, origIdx: number) => {
                if (!subOn) return null
                const items = subDefs.map(d => {
                  if (!subShowFor(d, row)) return null
                  if (d.collapsed && !subIsOpen(origIdx, d)) return null
                  const st = isLazySub(d) ? subRowData[subRowKey(row, d)] : subData[d.name!]
                  const kids = isLazySub(d)
                    ? subRowMatch(st?.rows ?? [], row, d)
                    : subMatch((st as any)?.byKey?.get(masterKey(row, d)) ?? [], row, d)
                  const srcSt = d.sourceReport?.trim() ? subSource(d) : null
                  const busy = !!srcSt?.busy || !!st?.busy || (isLazySub(d) && !st)
                  const err = srcSt?.error || st?.error || ''
                  if (d.hideEmpty && !kids.length && !busy) return null
                  return (
                    <div key={d.name} style={{ minWidth:0, overflowX:'auto' }}>
                      {busy
                        ? <span style={{ fontSize:12, color:'#9ca3af' }}>Loading {d.caption || 'detail'}…</span>
                        : err
                          ? <span style={{ fontSize:12, color:'#b91c1c' }}>{err}</span>
                          : <SubTable cols={st?.cols ?? []} rows={kids} themeColor={themeColor} def={d} indent={0}
                              ctx={{ app: app ?? '', params: appliedParams, vars: svc?.variables }}
                              onClose={d.collapsed ? () => setSubRowOpen(origIdx, d, false) : undefined} />}
                    </div>
                  )
                }).filter(Boolean)
                if (!items.length) return null
                return (
                  <div onClick={e => e.stopPropagation()} style={{ gridColumn:'1 / -1', minWidth:0, marginTop:6, paddingTop:6,
                    borderTop:'1px dashed #d1d5db', display:'flex', flexDirection:'column', gap:8, cursor:'default' }}>
                    {items}
                  </div>
                )
              }
              const cardOne = (row: any, ri: number): React.ReactNode => {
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
                seg++; sp = 0; line = 0; used = 0   // a group header starts a new run of card rows
                // same as the table's group header: count (Show Count header / both) and the
                // "Display Total" sums when the group's Total In is header / both
                const grows: any[] = row.rows ?? []
                const hShowCnt = row.showCount === 'header' || row.showCount === 'both' || !row.showCount
                const hTotCols = row.totalIn === 'header' || row.totalIn === 'both'
                  ? visCols.filter((c: ColDef) => c.displayToatl && (c.dataType === 'numeric' || c.dataType === 'character')) : []
                const hSum = (c: ColDef) => c.noRepeat
                  ? (grows.length ? (evalColVal(c, grows[0]) || 0) : 0)
                  : grows.reduce((s: number, r: any) => s + (evalColVal(c, r) || 0), 0)
                return (
                  <div key={`cg-${ri}`} onClick={() => toggleGroup(row.groupKey)}
                    style={{ gridColumn:'1 / -1', display:'flex', flexWrap:'wrap', alignItems:'center', columnGap:6, rowGap:3, padding:`6px 10px 6px ${10 + (row.level ?? 0) * 14}px`, marginTop: ri ? 4 : 0, cursor:'pointer',
                      borderLeft:`4px solid ${(row.level ?? 0) === 0 ? themeColor : '#aaa'}`, background:(row.level ?? 0) === 0 ? '#f1f5f9' : '#f8fafc', borderRadius:6 }}>
                    <span style={{ fontSize:10, color: themeColor }}>{collapsed ? '▶' : '▼'}</span>
                    <span style={{ fontSize:11, fontWeight:700, color:'#9ca3af' }}>{gc?.caption ?? row.groupColumn}:</span>
                    <span style={{ fontSize:13, fontWeight:700, color:'#111827', textTransform:'uppercase' }}>{formatValue(row.groupValue, gc ?? visCols[0])}</span>
                    {hShowCnt && <span style={{ fontSize:12, color:'#888' }}>({grows.length})</span>}
                    {hTotCols.length > 0 && (
                      <span style={{ display:'flex', flexWrap:'wrap', columnGap:14, rowGap:2, marginLeft:'auto', paddingLeft:8 }}>
                        {hTotCols.map((c: ColDef) => (
                          <span key={c.cname} style={{ display:'inline-flex', gap:4, alignItems:'baseline', whiteSpace:'nowrap' }}>
                            <span style={{ fontSize:11, color:'#6b7280', fontWeight:500 }}>{c.caption || c.cname}:</span>
                            <span style={{ fontSize:13, fontWeight:700, color: themeColor, fontVariantNumeric:'tabular-nums' }}>{formatValue(hSum(c), { ...c, dataType:'numeric' as const })}</span>
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                )
              }
              const origIdx = row.__originalIndex ?? ri
              n++
              // Table Row Condition: this record (and the "true" ones right after it) as a normal table
              if (cardTableRuns?.skip.has(ri)) return null   // shown in the run's table
              const tRun = cardTableRuns?.runs.get(ri)
              if (tRun) {
                n += tRun.length - 1
                line++; used = cardGridN   // the table takes a whole line; the next card starts a new one
                // which columns this table shows: a column given an empty Table Row Caption is left out; with
                // "Card: Hide Empty Fields" (default on) so is a column empty in every record of this table
                const tCaps = cardTableCapsOf(report)
                const tRows = tRun.map(ix => ({ r: pagedGroupedRows[ix], oi: pagedGroupedRows[ix].__originalIndex ?? ix }))
                const tBlank = (v: any) => v === null || v === undefined || String(v).trim() === '' || /^(null|undefined)$/i.test(String(v).trim())
                const tCols = cardTableOrder(visCols as ColDef[], tCaps).filter(c => {
                  if (tCaps.has(c.cname) && tCaps.get(c.cname) === '') return false
                  if ((report as any)?.cardHideEmpty === false) return true
                  return tRows.some(({ r, oi }) => !tBlank(cellValueFor(c, r, oi, oi)))
                })
                // text that holds numbers in every record (qty::text …) lines up on the right like a number column
                const tNumLike = new Set(tCols.filter(c => c.dataType === 'numeric' || tRows.every(({ r, oi }) => {
                  const v = cellValueFor(c, r, oi, oi); return tBlank(v) || /^-?[\d,]*\.?\d+$/.test(String(v).trim())
                })).map(c => c.cname))
                // a text column's alignment is "left" by default in the designer, so that one does not count
                // against a number-only column; centre / right set by the designer are kept
                const tAlign = (c: ColDef) => (tNumLike.has(c.cname) && (!c.alignment || (c.alignment === 'left' && c.dataType !== 'numeric'))
                  ? 'right' : (c.alignment || 'left')) as any
                const tHead = (c: ColDef) => tCaps.get(c.cname) ?? String(c.caption ?? '').trim()
                const tShowHead = tCols.some(c => tHead(c) !== '')   // no caption at all → no header row
                const extraCols = (showCheckbox ? 1 : 0)
                const thS: React.CSSProperties = { padding:'6px 10px', fontSize:12, fontWeight:700, color:'#fff', whiteSpace:'nowrap',
                  background: rptHeaderBg || themeColor, borderRight:'1px solid rgba(255,255,255,.18)', position:'sticky', top:0 }
                return (
                  <div key={`ct-${origIdx}`} style={{ gridColumn:'1 / -1', border:'1px solid #e5e7eb', borderRadius:8, background:'#fff',
                    overflowX:'auto', boxShadow:'0 1px 3px rgba(0,0,0,.06)' }}>
                    <table style={{ width:'100%', borderCollapse:'collapse', fontSize: rptFontSize || 13, fontFamily: rptFont || undefined }}>
                      {tShowHead && <thead><tr>
                        {showCheckbox && <th style={{ ...thS, width:36 }} />}
                        {tCols.map((c: ColDef) => <th key={c.cname} style={{ ...thS, textAlign: tAlign(c) }}>{tHead(c)}</th>)}
                      </tr></thead>}
                      <tbody>
                        {tRun.map((ix, k) => {
                          const r = pagedGroupedRows[ix]
                          const oi = r.__originalIndex ?? ix
                          const sel = showCheckbox && selectedRows.has(ridOf(r, oi))
                          const subs = cardSubs(r, oi)
                          return (
                            <React.Fragment key={`ctr-${oi}`}>
                              <tr onClick={() => { onRowSelect?.(r); onCellClick?.('__card__', { ...r, __card: true }, false) }}
                                style={{ background: sel ? '#eef3ff' : altRows && k % 2 === 1 ? 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #ffffff)' : '#fff',
                                  cursor: onRowSelect ? 'pointer' : 'default' }}>
                                {showCheckbox && <td style={{ padding:'5px 10px', borderBottom:'1px solid #eef0f4' }} onClick={e => e.stopPropagation()}>
                                  <CssChk checked={selectedRows.has(ridOf(r, oi))} color={themeColor}
                                    onChange={v => setSelectedRows(p => { const s = new Set(p); const kk = ridOf(r, oi); v ? s.add(kk) : s.delete(kk); return s })} />
                                </td>}
                                {tCols.map((c: ColDef) => {
                                  const base = cellValueFor(c, r, oi, oi)
                                  const v = c.runningTotal ? (runningTotals.get(oi)?.[c.cname] ?? base) : base
                                  const cf: any = evalCondFmt(c, r)
                                  const own = c.colorPick && c.colorPick !== '#000000' ? c.colorPick : undefined
                                  const hasLink = !!(c.colLink?.lname && onLinkClick)
                                  const clickable = hasLink || !!c.colAction
                                  return (
                                    <td key={c.cname} onClick={clickable ? (e => { e.stopPropagation(); if (onCellClick?.(c.cname, r, true)) return; if (c.colAction) { runAction(c.colAction, r); return } handleCellLink(c, r, oi) }) : undefined}
                                      style={{ padding:'5px 10px', borderBottom:'1px solid #eef0f4', whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums',
                                        textAlign: tAlign(c), ...colTextStyle(c),
                                        ...(c.colBgColor ? { background: c.colBgColor } : {}),
                                        color: cf.color ?? (clickable ? themeColor : own), fontWeight: cf.fontWeight ?? (c.fontPick?.includes('bold') ? 'bold' : undefined),
                                        fontStyle: cf.fontStyle ?? (c.fontPick?.includes('italic') ? 'italic' : undefined),
                                        ...(cf.backgroundColor ? { background: cf.backgroundColor } : {}),
                                        ...(cf.fontSize ? { fontSize: cf.fontSize } : {}), ...(cf.fontFamily ? { fontFamily: cf.fontFamily } : {}),
                                        ...(cf.textTransform ? { textTransform: cf.textTransform } : {}),
                                        ...(clickable ? { cursor:'pointer', textDecoration:'underline' } : {}) }}>
                                      {cardSubChip(c, r, oi)}{formatValue(v, c)}
                                    </td>
                                  )
                                })}
                              </tr>
                              {subs && <tr><td colSpan={tCols.length + extraCols} style={{ padding:'0 10px 8px', background:'#f7f9fc' }}>{subs}</td></tr>}
                            </React.Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              }
              if (cardMerge?.skip.has(ri)) return null   // Card Merge Rows: shown inside the run's first card
              sp++
              // Cards Per Row / Full Row Card Condition: this card spans cardGridN / (its cards per row) tracks
              // a card whose sub report the user opened takes the whole line, so the detail table
              // gets the same width it has in the table view (always-on sub reports keep the layout)
              const subWide = cardGridN > 1 && subOn && subDefs.some(d => d.collapsed && subIsOpen(origIdx, d))
              const span = subWide ? cardGridN : cardSpans ? cardGridN / (cardSpans.ks[ri] || 1) : 1
              if (used + span > cardGridN) { line++; used = 0 }   // no room left on this line → the card starts the next one
              used += span
              // "Same row together": all cards on one line of the grid open / close as one
              const flipKey = cardRowTogether && cardGridN > 1 ? `r${seg}:${line}` : `c${origIdx}`
              // Card Merge Rows: this card's records; Merge Layout "column" (desktop) → side by side
              const runRows: any[] = cardMerge?.runs.get(ri) ?? [row]
              const mergeCols = cardMergeCol && !narrow && runRows.length > 1
              // Row Colour Rules for the card as a whole. A merged card holds several records,
              // each of which paints itself below (see runRows.map) — colouring the card from its
              // first record as well would put that record's colour behind all the others.
              const cardRuleColor = (() => {
                if (!rowColorRules.length || runRows.length > 1) return undefined
                const sc2 = { ...cardScope, ...row, rowNo: origIdx + 1 }
                for (const rule of rowColorRules) {
                  try { if (cardEval(rule.condition, sc2)) return rule.color } catch { /* skip */ }
                }
                return undefined
              })()
              return (
                <div key={`cr-${origIdx}`} onClick={() => { onRowSelect?.(row); onCellClick?.('__card__', { ...row, __card: true }, false) }}
                  style={{ background: showCheckbox && selectedRows.has(ridOf(row, origIdx)) ? '#eef3ff'
                      : cardRuleColor ? cardRuleColor
                      // Alternate Row Color: every other card — 1st plain, 2nd colored, 3rd plain … (any Cards Per Row; restarts after a group header)
                      : altRows && (sp - 1) % 2 === 1 ? 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #ffffff)' : '#fff',
                    border:`1px solid ${showCheckbox && selectedRows.has(ridOf(row, origIdx)) ? themeColor : '#e5e7eb'}`, borderRadius:8,
                    overflow: cardIndValExpr && cardIndMaxExpr ? 'hidden' : undefined,
                    padding: showCheckbox ? '10px 12px 10px 36px' : (cardIndValExpr && cardIndMaxExpr ? '10px 12px 10px 16px' : '10px 12px'), position:'relative',
                    // label | : | value grid → every value starts at the same position (longest caption sets the width)
                    display:'grid', gridTemplateColumns: mergeCols ? `repeat(${runRows.length}, minmax(0, 1fr))` : 'max-content auto minmax(0,1fr)', columnGap: mergeCols ? 12 : 6, rowGap:4, alignContent:'start',
                    boxShadow:'0 1px 3px rgba(0,0,0,.06)', cursor: onRowSelect ? 'pointer' : 'default',
                    ...(span > 1 ? { gridColumn:`span ${span}` } : {}),
                    // a collapsed card keeps its own (short) height instead of stretching to the row
                    ...(cardCollapsible && ((cardCollapseMode === 'collapsed') !== cardFlip.has(flipKey)) ? { alignSelf:'start' } : {}) }}>
                  {/* row checkbox (same selection as the table's checkbox column) */}
                  {showCheckbox && <div style={{ position:'absolute', top:12, left:12 }}>
                    <CssChk checked={selectedRows.has(ridOf(row, origIdx))} color={themeColor}
                      onChange={v => setSelectedRows(p => { const s = new Set(p); const k = ridOf(row, origIdx); v ? s.add(k) : s.delete(k); return s })} />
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
                  {/* Card Left-Border Indicator — absolute, clipped by overflow:hidden */}
                  {cardIndValExpr && cardIndMaxExpr && (() => {
                    const sc3 = { ...cardScope, ...row, rowNo: n }
                    const v3 = Number(cardEval(cardIndValExpr, sc3)) || 0
                    const m3 = Number(cardEval(cardIndMaxExpr, sc3)) || 0
                    const p3 = m3 > 0 ? Math.min(100, Math.max(0, (v3 / m3) * 100)) : 0
                    return <div style={{ position:'absolute', top:0, left:0, bottom:0, width:5,
                      background:`linear-gradient(to bottom, ${cardIndColor} ${p3}%, ${cardIndBgColor} ${p3}%)` }} />
                  })()}
                  {runRows.map((row: any, mi: number) => {
                    // Card Merge Rows: every merged record of this card, a dashed line before each one after the first
                    const origIdx = row.__originalIndex ?? (ri + mi)
                    // Row Colour Rules inside a merged card: a rule is tested against EVERY merged
                    // record, not only the one the card is built from — otherwise a rule such as
                    // "ord == 22" never fires once rows 20-26 are merged into one card.
                    const mergeRuleColor = (() => {
                      if (!rowColorRules.length || runRows.length < 2) return undefined
                      const scm = { ...cardScope, ...row, rowNo: origIdx + 1 }
                      for (const rule of rowColorRules) {
                        try { if (cardEval(rule.condition, scm)) return rule.color } catch { /* skip */ }
                      }
                      return undefined
                    })()
                    const tint = mergeRuleColor
                      ? { background: mergeRuleColor, borderRadius: 6, padding: mergeCols ? '6px 8px' : '4px 8px' }
                      : null
                    // An image column with Stack Columns shows those fields BESIDE the photo — on a record
                    // that has a photo they are not shown a second time on their own (Order Details:
                    // photo + column1..4 listed every value twice). Without a photo the image column
                    // shows nothing and the fields keep their own place and look.
                    const imgStacked = new Set<string>()
                    for (const ic of visCols as ColDef[]) {
                      if (ic.dataType !== 'image' || !(ic.stackCols ?? []).length) continue
                      if (imgList(cellValueFor(ic, row, origIdx, origIdx)).length) (ic.stackCols ?? []).forEach(s => imgStacked.add(s))
                    }
                    // column layout: each record its own label | : | value grid; row layout: display contents → the card's grid
                    // (a coloured record cannot use display:contents — it needs a box of its own to paint)
                    return <div key={`m${mi}`} style={mergeCols
                      ? { display:'grid', gridTemplateColumns:'max-content auto minmax(0,1fr)', columnGap:6, rowGap:4, alignContent:'start', minWidth:0, ...(mi > 0 ? { borderLeft:'1px dashed #d1d5db', paddingLeft:10 } : {}), ...tint }
                      : tint
                        ? { gridColumn:'1 / -1', display:'grid', gridTemplateColumns:'max-content auto minmax(0,1fr)', columnGap:6, rowGap:4, alignContent:'start', minWidth:0, ...tint }
                        : { display:'contents' }}>
                  {mi > 0 && !mergeCols && !cardClosedNow && <div style={{ gridColumn:'1 / -1', borderTop:'1px dashed #d1d5db', margin:'6px 0 2px' }} />}
                  {visCols.map((c: ColDef, ci: number) => {
                    const rawValBase2 = cellValueFor(c, row, origIdx, origIdx)
                    const rawVal = c.runningTotal ? (runningTotals.get(origIdx)?.[c.cname] ?? rawValBase2) : rawValBase2
                    // empty = null / blank / the text "null" (some DBs return it), or nothing left after formatting (Zero Off)
                    const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === '' || /^(null|undefined)$/i.test(String(v).trim())
                    const empty = isBlank(rawVal) || (c.dataType !== 'image' && formatValue(rawVal, c) === '')
                    const editable = !!c.editableCell
                    if (imgStacked.has(c.cname)) return null                       // shown beside the photo
                    // no photo here: the stacked fields show in their own place — but only the ones that ARE in the
                    // card. Hidden stacked columns (Budget Preparation: ordqty, uom, ystatus1 … all hidden) would then
                    // show nowhere, so the image column keeps listing them (without the photo), like the PDF / export.
                    if (c.dataType === 'image' && (c.stackCols ?? []).length && !imgList(rawVal).length
                      && (c.stackCols ?? []).every(sc => (visCols as ColDef[]).some(vc => vc.cname === sc))) return null
                    // "Card: Hide Empty Fields" (default on): a field with no value is not shown at all
                    if (empty && !editable && (report as any)?.cardHideEmpty !== false && !(c.stackCols ?? []).some(sc => !isBlank(row[sc]))) return null
                    if (cardClosedNow) { if (cardShownOne) return null; cardShownOne = true }
                    const isNum = c.dataType === 'numeric'
                    const valRaw2 = formatValue(rawVal, c)
                    const val = (c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr) ? applyColFix(c, valRaw2, { ...row, rowNo: origIdx, [c.cname]: rawVal }) : valRaw2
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
                          ...(sf.textDecoration ? { textDecoration: sf.textDecoration } : {}),
                          ...(sf.fontFamily ? { fontFamily: sf.fontFamily } : {}), ...(sf.textTransform ? { textTransform: sf.textTransform } : {}) } as React.CSSProperties, cf: sf, cap: c.stackCaption && !c.stackInline ? String(sd?.caption ?? '').trim() : '' }   // caption: card + next line only
                      }).filter(x => x.text !== null && x.text !== undefined && String(x.text) !== ''),
                    ]
                    // Show caption (Next line): captioned stacked values become their own rows — caption in the label
                    // column, value in the value column — like the card's other fields (the title field keeps them inline)
                    let capRows: typeof lines = []
                    if (ci !== 0 && lines.some(l => l.cap)) { capRows = lines.filter(l => l.cap); lines = lines.filter(l => !l.cap) }
                    // a clickable stacked value keeps its conditional format (color / underline) instead of the link look
                    const clickLook = (l: { cf?: any }): React.CSSProperties => ({ cursor:'pointer', color: l.cf?.color ?? themeColor, textDecoration: l.cf?.color ? (l.cf?.textDecoration ?? 'none') : 'underline' })
                    const cTxt = colTextStyle(c)
                    const valueStyle: React.CSSProperties = {
                      ...cTxt,
                      ...(cTxt.fontSize ? { lineHeight: 1.25 } : {}),
                      color: cf.color ?? (hasLink ? themeColor : (colColor ?? (ci === 0 ? '#111' : '#374151'))),
                      background: cf.backgroundColor ?? c.colBgColor, ...(!cf.backgroundColor && c.colBgColor ? { padding: '0 4px', borderRadius: 3 } : {}),
                      fontWeight: cf.fontWeight ?? (c.fontPick?.includes('bold') ? 'bold' : (ci === 0 ? 600 : 400)),
                      fontStyle: cf.fontStyle ?? (c.fontPick?.includes('italic') ? 'italic' : undefined), textDecoration: hasLink ? 'underline' : (cf.textDecoration ?? cTxt.textDecoration),
                      // conditional Size / Indent — same as the table cell
                      ...(cf.fontSize ? { fontSize: cf.fontSize, lineHeight: 1.25 } : {}), ...(cf.paddingLeft ? { paddingLeft: cf.paddingLeft } : {}),
                      ...(cf.fontFamily ? { fontFamily: cf.fontFamily } : {}), ...(cf.textTransform ? { textTransform: cf.textTransform } : {}),
                    }
                    let content: React.ReactNode
                    if (c.dataType === 'attachment') {
                      const attPath = empty ? '' : String(rawVal)
                      const attUrl  = attPath ? `/api/app-users/${app ?? ''}/forms/${attPath}` : ''
                      const isFolder2 = attPath.endsWith('/attachments') || attPath.endsWith('/attachments/')
                      const attLabel2 = isFolder2 ? 'Attachments' : (attPath.split('/').pop() ?? attPath)
                      content = empty ? null : (
                        <span onClick={e => { e.stopPropagation(); isFolder2 ? showAttachmentList(attUrl, themeColor) : openAttachment(attUrl) }}
                          style={{ display:'flex', alignItems:'center', gap:5, color: themeColor, fontSize:12, fontWeight:500, cursor:'pointer' }}
                          title={isFolder2 ? 'Click to view attachments' : attLabel2}>
                          <span style={{ fontSize:15 }}>📎</span>
                          <span style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{attLabel2}</span>
                        </span>
                      )
                    } else if (c.dataType === 'image') {
                      // click → the photo full size (same popup as the table view); Esc / click closes
                      const srcs = empty ? [] : imgList(rawVal)
                      const img = !srcs.length ? null : (
                        <span style={{ display:'flex', gap:4, flexShrink:0 }}>
                          {srcs.map((sv, si) => (
                            <img key={si} src={sv} alt="" title={srcs.length > 1 ? `Click to enlarge (${si + 1}/${srcs.length})` : 'Click to enlarge'}
                              style={{ width:60, height:60, objectFit:'cover', borderRadius: c.imageShape === 'round' ? '50%' : 6, border:'1px solid #e5e7eb', flexShrink:0, cursor:'zoom-in' }}
                              onClick={e => { e.stopPropagation(); showImagePopup(sv, srcs) }}
                              onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
                          ))}
                        </span>
                      )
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
                          // enriched: a manual / expression column, and anything typed into an
                          // editable cell, are not on the raw SQL row — without this a ":param"
                          // naming one resolved to empty
                          values={cellSqlValues(row, origIdx)}
                          onLabel={lbl => { const m = cellLabelsRef.current.get(ridOf(row, origIdx)) ?? {}; m[c.cname] = lbl; cellLabelsRef.current.set(ridOf(row, origIdx), m) }}
                          onResolve={(v, lbl) => { const m = cellResolvedRef.current.get(ridOf(row, origIdx)) ?? {}; m[c.cname] = v; cellResolvedRef.current.set(ridOf(row, origIdx), m)
                                                   const l = cellLabelsRef.current.get(ridOf(row, origIdx)) ?? {}; l[c.cname] = lbl; cellLabelsRef.current.set(ridOf(row, origIdx), l)
                                                   setCellTick(t => t + 1) }}
                          onOption={o => { const m = cellOptionsRef.current.get(ridOf(row, origIdx)) ?? {}
                                           if ((m[c.cname]?.value ?? null) === (o?.value ?? null)) return
                                           if (o) m[c.cname] = o; else delete m[c.cname]
                                           cellOptionsRef.current.set(ridOf(row, origIdx), m); setCellTick(t => t + 1) }}
                          onEnter={(newVal, lbl, opt) => { const ur = editedRowFor(row, origIdx, c.cname, newVal, lbl, opt); if (c.cellEnterAction) runAction(c.cellEnterAction, ur) }} /></div>
                    } else if (editable) {
                      content = <div onClick={e => e.stopPropagation()} style={{ border:'1px solid #e5e7eb', borderRadius:6, padding:'4px 8px', background:'#fff' }}>
                        <EditableCell initialValue={String(rawVal ?? '')} themeColor={themeColor} dataType={c.dataType} alignment={c.alignment as string} decimal={c.decimal}
                          caption={String(c.caption || c.cname).replace(/~/g, ' ')}
                          onSave={v => { editedRowFor(row, origIdx, c.cname, v) }}
                          onEnter={(newVal, lbl) => { const ur = editedRowFor(row, origIdx, c.cname, newVal, lbl); if (c.cellEnterAction) runAction(c.cellEnterAction, ur) }} /></div>
                    } else {
                      const mainClick = lines.length && cClickable(c) ? () => cClick(c, parts ? { ...row, splitValue: parts[0], splitIndex: 0 } : row) : undefined
                      const inner = <>
                        <span style={{ ...valueStyle, ...(mainClick ? { cursor:'pointer' } : {}) }} onClick={mainClick ? (e => { e.stopPropagation(); mainClick() })
                          : parts ? (e => { e.stopPropagation(); onRowSelect?.(row); onCellClick?.(c.cname, { ...row, splitValue: parts[0], splitIndex: 0, __card: true }, false) }) : undefined}>{cardNumTab(mainVal) ?? mainVal}</span>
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
                    const chip = cardSubChip(c, row, origIdx)
                    if (ci === 0) return (
                      <div key={c.cname} onClick={fieldClick} style={{ gridColumn:'1 / -1', fontSize:14, paddingRight: ((report as any)?.cardRowNo === true ? 28 : 0) + (cardCollapsible ? 26 : 0), marginBottom:4, whiteSpace:'pre-wrap', tabSize:'13em' as any }}>{chip}{content}</div>
                    )
                    return (
                      <React.Fragment key={c.cname}>
                      <div onClick={fieldClick} style={{ display:'contents' }}>
                        {/* no caption → no label / colon: the value uses the whole width */}
                        {String(c.caption ?? '').trim() !== '' && <><span onClick={fieldClick} style={{ fontSize:11, color:'#6b7280', fontWeight:500, whiteSpace:'nowrap', alignSelf:'baseline' }}>{c.caption}</span><span onClick={fieldClick} style={{ alignSelf:'baseline',  fontSize:11, color:'#6b7280', fontWeight:500 }}>:</span></>}
                        <span onClick={fieldClick} style={{ ...(String(c.caption ?? '').trim() === '' ? { gridColumn:'1 / -1' } : {}), alignSelf:'baseline', fontSize:13, minWidth:0, textAlign: (c.alignment || (isNum ? 'right' : 'left')) as any, wordBreak:'break-word', whiteSpace:'pre-wrap', tabSize:'13em' as any, fontVariantNumeric:'tabular-nums' }}>{chip}{content}</span>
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
                  })}
                  {!cardClosedNow && cardSubs(row, origIdx)}
                </div>
              )
              }
              // Row Freeze Condition: those records' cards stay fixed at the top while the other cards scroll
              const frozenEls: React.ReactNode[] = []
              const els = pagedGroupedRows.slice(0, cardLimit).map((row: any, ri: number) => {
                const el = cardOne(row, ri)
                if (el && frozenRowSet.has(ri)) { frozenEls.push(el); return null }
                return el
              })
              return [
                frozenEls.length ? (
                  <div key="__frozen_cards" style={{ gridColumn:'1 / -1', display:'flex', flexDirection:'column', gap:6,
                    ...(cardStickyOk ? { position:'sticky' as const, top:0, zIndex:6, padding:'4px 0 6px', margin:'-4px 0 0', background:'var(--pf-page-bg, #f3f5f8)', boxShadow:'0 4px 6px -4px rgba(0,0,0,.25)' } : {}) }}>
                    {frozenEls.map((el, k) => <div key={k} style={{ borderLeft:'4px solid #f59e0b', borderRadius:8, background:'#fffbeb' }}>{el}</div>)}
                  </div>
                ) : null,
                ...els,
              ]
            })()}
            {pagedGroupedRows.length > cardLimit && (
              <button onClick={() => setCardLimit(l => l + 100)}
                style={{ gridColumn:'1 / -1', padding:'9px', border:`1px solid ${themeColor}`, borderRadius:8, background:'#fff', color: themeColor, fontWeight:600, fontSize:13, cursor:'pointer' }}>
                Show more ({pagedGroupedRows.length - cardLimit} more)
              </button>
            )}
            {/* footer Total + Report Summary stay at the bottom while the cards scroll — like the table's sticky tfoot */}
            {((hasGrandTotal && totalPos === 'footer') || sumFoot.length > 0) && (
              <div style={{ gridColumn:'1 / -1', display:'flex', flexDirection:'column', gap:6,
                ...(cardStickyOk ? { position:'sticky' as const, bottom:0, zIndex:6, padding:'6px 0 4px', margin:'0 0 -8px', background:'var(--pf-page-bg, #f3f5f8)', boxShadow:'0 -4px 6px -4px rgba(0,0,0,.25)' } : {}) }}>
                {hasGrandTotal && totalPos === 'footer' && grandTotalCard}
                {sumCard(sumFoot)}
              </div>
            )}
          </div>
        ) : (
          <table style={{ borderCollapse:'separate', borderSpacing:0, fontSize: rptFontSize || 13, tableLayout:'fixed', fontFamily: rptFont || undefined }}>
            <thead style={{ position:'sticky', top:0, zIndex:11, background: rptHeaderBg || 'var(--css-primary,#106ebe)' }}>
              {/* Merge group header */}
              {/* Group header row — non-grouped cols get rowSpan=2 and show caption inline */}
              {hasColGroups ? (() => { grpRendered.clear(); return (
                <tr>
                  {/* checkbox header — same theme colour as without Merge Group (was a light tint here) */}
                  {showIndCol && <th rowSpan={2} style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderRight:'1px solid rgba(255,255,255,.2)' }} />}
                  {showCheckbox && <th rowSpan={2} style={{ width:50, minWidth:50, padding:'8px 6px', background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderRight:'1px solid rgba(255,255,255,.3)', textAlign:'center', verticalAlign:'middle', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
                    <CssChk checked={allSelected} onChange={v=>setSelectedRows(v?allRids():new Set())} color={themeColor} />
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
                            style={{ padding:'5px 10px', background: themeColor, color:'#fff', fontSize:11, fontWeight:700, textAlign:'center', textTransform:'uppercase', letterSpacing:'.08em', borderRight:'2px solid rgba(255,255,255,.3)', borderBottom:'2px solid rgba(255,255,255,.4)', verticalAlign:'middle',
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
                              <span style={{ flex:1, cursor: canSort?'pointer':'default', wordBreak:'break-word' }}
                                onClick={() => canSort && handleSort(ci)}>
                                {fmtCaption(c.caption||c.cname)}
                              </span>
                              {canSort && isSorted && <span style={{ fontSize:10, color:themeColor }}>{sortDir==='asc'?'↑':'↓'}</span>}
                              {fIcon && <span style={{ fontSize:9, color:'#fbbf24', textShadow:'0 0 4px rgba(0,0,0,0.5)' }}>●</span>}
                              <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===ci?null:{col:ci,x:r.left,y:r.bottom+4})}}
                                style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color: rptHeaderColor || '#fff', fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700, opacity:0.7 }}
                                title="Column Options">⋮</span>
                            </div>
                            {canResize && (
                              <div onMouseDown={e=>{e.preventDefault();e.stopPropagation();setResizingCol(ci);setResizeStartX(e.clientX);setResizeStartW(getColW(ci))}}
                                onMouseEnter={()=>setHoveredResize(ci)} onMouseLeave={()=>setHoveredResize(null)}
                                style={{ position:'absolute', right:0, top:0, bottom:0, width:6, cursor:'col-resize', background: resizingCol===ci?themeColor+'66':hoveredResize===ci?themeColor+'33':'transparent', borderRight: hoveredResize===ci||resizingCol===ci?'2px solid '+themeColor:'none', zIndex:20 }} />
                            )}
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
                {!hasColGroups && showIndCol && (
                  <th style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderRight:'1px solid rgba(255,255,255,.2)' }} />
                )}
                {!hasColGroups && showCheckbox && (
                  <th style={{ width:50, minWidth:50, padding:'8px 6px', background: rptHeaderBg || 'var(--css-primary,#106ebe)', borderBottom:'2px solid '+(rptHeaderBg||'var(--css-primary,#106ebe)')+'66', borderRight:'1px solid '+(rptHeaderBg||'var(--css-primary,#106ebe)')+'33', textAlign:'center', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?13:3 }}>
                    <CssChk checked={allSelected} onChange={v=>setSelectedRows(v?allRids():new Set())} color={themeColor} />
                  </th>
                )}
                {visCols.map((c,i) => {
                  // Skip non-grouped columns — already rendered with rowSpan=2 above
                  if (hasColGroups && !c.colGroup) return null
                  const isSorted  = sortCol===i
                  const fIcon     = colFilters.has(i)||numFilters.has(i)||dateFilters.has(i)
                  const canSort   = c.allowSort   !== false
                  const canResize = c.allowResize !== false
                  // Reorder by dragging the header — off when the report uses column groups
                  const canReorder = !hasColGroups
                  return (
                    <th key={c.cname}
                      draggable={canReorder}
                      onDragStart={canReorder ? (e => { setDragCol(i); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(i)) } catch {} }) : undefined}
                      onDragOver ={canReorder ? (e => { if (dragCol !== null && dragCol !== i) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropCol !== i) setDropCol(i) } }) : undefined}
                      onDragLeave={canReorder ? (() => setDropCol(d => d === i ? null : d)) : undefined}
                      onDrop      ={canReorder ? (e => { e.preventDefault(); if (dragCol !== null) moveCol(dragCol, i); setDragCol(null); setDropCol(null) }) : undefined}
                      onDragEnd   ={canReorder ? (() => { setDragCol(null); setDropCol(null) }) : undefined}
                      title={canReorder ? 'Drag to reorder' : undefined}
                      style={{ ...thS(i), cursor:'default',
                        ...(fIcon ? { outline:'2px solid #fbbf24', outlineOffset:'-2px' } : {}),
                        ...(dragCol === i ? { opacity:.4 } : {}),
                        ...(dropCol === i && dragCol !== null && dragCol !== i
                          ? (dragCol < i ? { boxShadow:`inset -3px 0 0 #fbbf24` } : { boxShadow:`inset 3px 0 0 #fbbf24` })
                          : {}),
                      }}>
                      <div style={{ display:'flex', alignItems:'center', gap:3, position:'relative', paddingRight:22 }}>
                        <span style={{ flex:1, cursor: canSort?'pointer':'default', wordBreak:'break-word' }}
                          onClick={() => canSort && handleSort(i)}>
                          {fmtCaption(c.caption||c.cname)}
                        </span>
                        {canSort && isSorted && <span style={{ fontSize:10, color:themeColor }}>{sortDir==='asc'?'↑':'↓'}</span>}
                        {fIcon && <span style={{ fontSize:9, color:'#fbbf24', textShadow:'0 0 4px rgba(0,0,0,0.5)' }}>●</span>}
                        <span onClick={e=>{e.stopPropagation(); const r=(e.currentTarget as HTMLElement).getBoundingClientRect(); setColMenu(colMenu?.col===i?null:{col:i,x:r.left,y:r.bottom+4})}}
                          style={{ position:'absolute', right:0, top:'50%', transform:'translateY(-50%)', cursor:'pointer', color: rptHeaderColor || '#fff', fontSize:14, padding:'0 3px', lineHeight:1, fontWeight:700, opacity: colMenu?.col===i ? 1 : 0.6 }}
                          title="Column Options">⋮</span>
                      </div>
                      {canResize && (
                        <div onMouseDown={e=>{e.preventDefault();e.stopPropagation();setResizingCol(i);setResizeStartX(e.clientX);setResizeStartW(getColW(i))}}
                          onMouseEnter={()=>setHoveredResize(i)} onMouseLeave={()=>setHoveredResize(null)}
                          style={{ position:'absolute', right:0, top:0, bottom:0, width:6, cursor:'col-resize', background: resizingCol===i?themeColor+'66':hoveredResize===i?themeColor+'33':'transparent', borderRight: hoveredResize===i||resizingCol===i?'2px solid '+themeColor:'none', zIndex:20 }} />
                      )}
                    </th>
                  )
                })}
              </tr>
              {/* Column search row — hidden when columnSearch=false */}
              {(report as any)?.columnSearch !== false && (
              <tr style={{ background:'#f5f7fa' }}>
                {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, borderBottom:'1px solid #d1d1d1', background:'#f5f7fa' }} />}
                {showCheckbox && <td style={{ borderRight:'1px solid '+themeColor+'33', borderBottom:'1px solid #d1d1d1', background:'#f5f7fa', position:frozen>0?'sticky':'static', left:0, zIndex:frozen>0?12:2 }} />}
                {visCols.map((c,i) => (
                  <td key={c.cname} style={{ padding:'3px 5px', borderRight:'1px solid '+themeColor+'22', borderBottom:'2px solid #d1d1d1', background:'#f5f7fa', minWidth:getColW(i), width:getColW(i), position:i<frozen?'sticky':'static', left:i<frozen?visCols.slice(0,i).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0):0, zIndex:i<frozen?11:1 }}>
                    <div style={{ display:'flex', alignItems:'center', gap:3 }}>
                    {c.searchBox !== false && c.dataType !== 'image' && c.dataType !== 'attachment' && <input
                      value={colSearchVals.get(i) ?? ''}
                      placeholder="Search"
                      onChange={e => {
                        const v = e.target.value
                        setColSearchVals(prev => { const m = new Map(prev); if (v) m.set(i, v); else m.delete(i); return m })
                      }}
                      style={{ flex:1, width:'100%', padding:'3px 6px', border:`1px solid ${colSearchVals.has(i) ? themeColor : '#e5e7eb'}`, borderRadius:4, fontSize:11, outline:'none', background:'#fff', color:'#111', minWidth:0, boxSizing:'border-box' as const }}
                      onFocus={e=>e.currentTarget.style.borderColor=themeColor}
                      onBlur={e=>e.currentTarget.style.borderColor=colSearchVals.has(i)?themeColor:'#e5e7eb'} />}
                    {c.allowFilter !== false && c.dataType !== 'image' && c.dataType !== 'attachment' && (
                      <span ref={el => { modeFilterAnchors.current[c.cname] = el }} style={{ display:'inline-flex', flexShrink:0 }}>
                        <FunnelIcon active={isFilterActive(modeFilters[c.cname])}
                          title={`Filter ${c.caption || c.cname}`}
                          onClick={e => { e.stopPropagation(); setOpenModeFilter(o => o === c.cname ? null : c.cname) }} />
                      </span>
                    )}
                    </div>
                  </td>
                ))}
              </tr>
              )}
              {/* Row Freeze Condition: those records stay fixed with the column header while the rows scroll */}
              {frozenRowIdx.map(fi => {
                const row = pagedGroupedRows[fi]
                if (!row) return null
                const oi = row.__originalIndex ?? fi
                const frBg = '#fffbeb'
                return (
                  <tr key={'frz' + fi} onClick={() => { onRowSelect?.(row); onCellClick?.('__row__', row, false) }} style={{ cursor: onRowSelect ? 'pointer' : 'default' }}>
                    {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, background:frBg, boxShadow:'inset 0 -2px 0 #f59e0b55' }} />}
                    {showCheckbox && <td style={{ background:frBg, boxShadow:'inset 0 -2px 0 #f59e0b55', position: frozen > 0 ? 'sticky' : 'static', left:0, zIndex:12 }} />}
                    {visCols.map((c: ColDef, i: number) => {
                      const base = cellValueFor(c, row, oi, oi)
                      const v = c.runningTotal ? (runningTotals.get(oi)?.[c.cname] ?? base) : base
                      const cf: any = evalCondFmt(c, row)
                      const own = c.colorPick && c.colorPick !== '#000000' ? c.colorPick : undefined
                      // cell selection like a body cell (click / Ctrl / Shift range / drag) → status bar Count / Sum / Average
                      const fKey = `${oi}:${i}`
                      const fSel = selectedCells.has(fKey)
                      return (
                        <td key={c.cname} data-cell-r={oi} data-cell-c={i}
                          onMouseDown={e => {
                            e.stopPropagation()
                            const anchor = selAnchorRef.current
                            if (e.shiftKey && anchor) {
                              e.preventDefault(); dragOrigin.current = null; selStartRef.current = null
                              const r1 = Math.min(anchor.r, oi), r2 = Math.max(anchor.r, oi), c1 = Math.min(anchor.c, i), c2 = Math.max(anchor.c, i)
                              const next = new Set<string>()
                              for (let rr = r1; rr <= r2; rr++) for (let cc = c1; cc <= c2; cc++) next.add(`${rr}:${cc}`)
                              setSelectedCells(next)
                            } else if (e.ctrlKey || e.metaKey) {
                              dragOrigin.current = null; selStartRef.current = null
                              setSelectedCells(prev => { const s = new Set(prev); s.has(fKey) ? s.delete(fKey) : s.add(fKey); return s })
                            } else {
                              dragOrigin.current = { x: e.clientX, y: e.clientY }
                              selStartRef.current = { r: oi, c: i }
                              selAnchorRef.current = { r: oi, c: i }
                              setSelectedCells(new Set([fKey]))
                            }
                            if (!showCheckbox) setSelectedRows(new Set())
                          }}
                          style={{ padding:'7px 10px', background: cf.backgroundColor ?? frBg, boxShadow: fSel ? `inset 0 0 0 2px ${themeColor}` : 'inset 0 -2px 0 #f59e0b55', cursor:'cell',
                          color: cf.color ?? own ?? '#111827', fontWeight: cf.fontWeight ?? 700, fontStyle: cf.fontStyle ?? (c.fontPick?.includes('italic') ? 'italic' : undefined),
                          fontSize: rptFontSize || 13, fontFamily: rptFont || undefined, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', fontVariantNumeric:'tabular-nums',
                          textAlign: (c.alignment as any) || (c.dataType === 'numeric' ? 'right' : 'left'),
                          minWidth: getColW(i), width: getColW(i), maxWidth: getColW(i),
                          ...(i < frozen ? { position:'sticky' as const, left: visCols.slice(0, i).reduce((s, _, j) => s + getColW(j), 0) + (showCheckbox ? 50 : 0), zIndex: 12 } : {}),
                          ...(i === frozen - 1 ? { borderRight: FREEZE_BORDER } : {}) }}>
                          {(c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr)
                            ? applyColFix(c, formatValue(v, c), { ...row, rowNo: oi, [c.cname]: v })
                            : formatValue(v, c)}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
              {/* Report Summary rows — Position = Header: first, fixed with the column header */}
              {sumHead.map((sv, si) => (
                <tr key={'sumh' + si}>
                  {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, background:'#fff', boxShadow:'inset 0 -1px 0 #e5e7eb' }} />}
                  {showCheckbox && <td style={{ background:'#fff', boxShadow:'inset 0 -1px 0 #e5e7eb' }} />}
                  {visCols.map((c: ColDef) => (
                    <td key={c.cname} style={{ padding:'7px 10px', background:'#fff', boxShadow:'inset 0 -1px 0 #e5e7eb', color: sv.__style?.color || sumColor, fontWeight: sv.__style?.bold ? 700 : 500, fontSize: rptFontSize || 13, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', fontVariantNumeric:'tabular-nums',
                      textAlign: (c.alignment as any) ?? (typeof sv[c.cname] === 'number' || c.dataType === 'numeric' ? 'right' : 'left') }}>
                      {summaryCellText(sv[c.cname], c)}
                    </td>
                  ))}
                </tr>
              ))}
              {/* Σ Position = Header: the last row of the sticky head */}
              {hasGrandTotal && totalPos === 'header' && grandTotalTr('header')}
            </thead>
            <tbody style={{ background:'#fff' }}>
              {vPaddingTop > 0 && <tr style={{ height: vPaddingTop }}><td colSpan={visCols.length + (showCheckbox ? 1 : 0) + (showIndCol ? 1 : 0) + 1} /></tr>}
              {(vScrollEnabled ? virtualRows : pagedGroupedRows).map((row, _origRi) => {
                const ri = (row.__vri !== undefined ? row.__vri : _origRi) as number
                if (frozenRowSet.has(ri)) return null   // Row Freeze Condition: shown fixed in the header instead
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
                      {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, borderBottom:'1px solid #e0e0e0', background:grpBg }} />}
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
                        {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, borderBottom:'1px solid #e0e0e0', background:'transparent' }} />}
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
                          {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, borderBottom:'1px solid #e0e0e0', background:'transparent' }} />}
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
                const isSel = selectedRows.has(ridOf(row, origIdx))
                const isCur = curRowRid !== null && ridOf(row, origIdx) === curRowRid   // last clicked row
                const rowRuleColor = (() => {
                  if (!rowColorRules.length) return undefined
                  const sc = { ...cardScope, ...row, rowNo: ri + 1 }
                  for (const rule of rowColorRules) {
                    try { if (cardEval(rule.condition, sc)) return rule.color } catch { /* skip */ }
                  }
                  return undefined
                })()
                // the current (last clicked / ticked) row shows strongest; other ticked rows a lighter tint
                const bgRow = isCur ? 'color-mix(in srgb, var(--css-primary,#106ebe) 16%, #ffffff)'
                  : isSel ? '#eef3ff'
                  : rowRuleColor ? rowRuleColor
                  : altRows ? ((stripeOf[ri] ?? ri) % 2 === 1 ? 'color-mix(in srgb, var(--css-primary,#106ebe) 8%, #ffffff)' : '#fff')
                  : origIdx%2===0?'#fff':'#fafafa'
                // Table Left-Border Indicator
                const tblIndEl = (() => {
                  if (!cardIndValExpr || !cardIndMaxExpr) return undefined
                  const sc = { ...cardScope, ...row, rowNo: ri + 1 }
                  const v = Number(cardEval(cardIndValExpr, sc)) || 0
                  const m = Number(cardEval(cardIndMaxExpr, sc)) || 0
                  const p = m > 0 ? Math.min(100, Math.max(0, (v / m) * 100)) : 0
                  return <div style={{ position:'absolute', top:0, left:0, bottom:0, width:cardIndWidth,
                    background:`linear-gradient(to bottom, ${cardIndColor} ${p}%, ${cardIndBgColor} ${p}%)`,
                    pointerEvents:'none' }} />
                })()
                return (
                  <React.Fragment key={ri}>
                  <tr style={{ background: bgRow, cursor: onRowSelect ? 'pointer' : undefined }}
                    onClick={() => { setCurRowRid(ridOf(row, origIdx)); onRowSelect?.(row) }}
                    onMouseEnter={e=>{ if(!isSel && !isCur)(e.currentTarget as HTMLElement).style.background='#f3f6fb' }}
                    onMouseLeave={e=>{ if(!isSel && !isCur)(e.currentTarget as HTMLElement).style.background=bgRow }}>
                    {/* Table Left-Border Indicator — dedicated narrow column (like checkbox column) */}
                    {showIndCol && (
                      <td style={{ padding:0, width:cardIndWidth, minWidth:cardIndWidth, maxWidth:cardIndWidth, borderBottom: gridOn ? '1px solid #e2e8f0' : 'none', background:'inherit', position:'relative', overflow:'hidden' }}>
                        {tblIndEl}
                      </td>
                    )}
                    {showCheckbox && (
                      <td style={{ padding:'0 6px', textAlign:'center', borderBottom: gridOn ? '1px solid #f0f0f0' : 'none', borderRight: gridOn ? '1px solid #f3f4f6' : 'none', background:'inherit', width:50, position:frozen>0?'sticky':'static', left:0, zIndex:5 }}>
                        <CssChk checked={isSel} onChange={v=>{setSelectedRows(p=>{const s=new Set(p);const k=ridOf(row,origIdx);v?s.add(k):s.delete(k);return s}); setCurRowRid(ridOf(row,origIdx)); setSelectedCells(new Set())}} color={themeColor} />
                      </td>
                    )}
                    {visCols.map((c,ci) => {
                      // Skip this cell if it's covered by a rowSpan from a previous row
                      if (row.__skipCols?.has(c.cname)) return null
                      const rowSpanVal = row.__rowSpan?.[c.cname] ?? 1
                      // Evaluate colexpression if present (e.g. "billvalue - dramount")
                      const rawValBase = cellValueFor(c, row, origIdx, ri)
                      const rawVal = c.runningTotal ? (runningTotals.get(origIdx)?.[c.cname] ?? rawValBase) : rawValBase
                      const valRaw    = formatValue(rawVal, c)
                      const val       = (c.colPrefix || c.colPrefixExpr || c.colSuffix || c.colSuffixExpr) ? applyColFix(c, valRaw, { ...row, rowNo: ri, [c.cname]: rawVal }) : valRaw
                      const condSt    = evalCondFmt(c, row)
                      const isNumNeg  = (c.dataType==='numeric'||c.dataType==='character') && parseNum(row[c.cname])<0
                      const isCellSel = selectedCells.has(`${origIdx}:${ci}`)
                      const leftOff   = visCols.slice(0,ci).reduce((s,_,j)=>s+getColW(j),0)+(showCheckbox?50:0)
                      // Column-level base styles from designer (colorPick + fontPick)
                      const colColor  = c.colorPick && c.colorPick !== '#000000' ? c.colorPick : undefined
                      const colFontW  = c.fontPick?.includes('bold')   ? 'bold'   : undefined
                      const colFontSt = c.fontPick?.includes('italic') ? 'italic' : undefined
                      const baseColor  = condSt.color ?? colColor ?? (isNumNeg ? '#ca0c45' : '#323130')
                      const baseBg     = condSt.backgroundColor ?? c.colBgColor ?? 'inherit'
                      const colTxt     = colTextStyle(c)
                      const baseFontW  = condSt.fontWeight ?? colFontW
                      const baseFontSt = condSt.fontStyle  ?? colFontSt
                      const styleOverride = colStyleOverrides[c.cname] ?? {}
                      // Column progress-bar indicator background (left-to-right fill)
                      const colIndBg = (() => {
                        if (!c.colIndValue?.trim() || !c.colIndMax?.trim()) return baseBg
                        const sc = { ...cardScope, ...row, rowNo: ri + 1 }
                        const v = Number(cardEval(c.colIndValue.trim(), sc)) || 0
                        const m = Number(cardEval(c.colIndMax.trim(), sc)) || 0
                        const p = m > 0 ? Math.min(100, Math.max(0, (v / m) * 100)) : 0
                        const fc = c.colIndColor?.trim()   || '#22c55e'
                        const bc = c.colIndBgColor?.trim() || '#fca5a5'
                        const base = condSt.backgroundColor ?? 'transparent'
                        return `linear-gradient(to right, ${fc} ${p}%, ${bc} ${p}%) no-repeat, ${base}`
                      })()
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
                          ...(cf.fontFamily ? { fontFamily: cf.fontFamily } : {}), ...(cf.textTransform ? { textTransform: cf.textTransform } : {}),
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
                        : (c.tag && String(rawVal ?? '').trim() !== '' ? <TagPill color={tagColorOf(c, rawVal, themeColor)}>{val}</TagPill> : val)
                      const isClickable = hasLink || !!c.colAction
                      return (
                        <td key={c.cname} data-cname={c.cname}
                          rowSpan={rowSpanVal > 1 ? rowSpanVal : undefined}
                          data-cell-r={origIdx}
                          data-cell-c={ci}
                          onClick={() => onCellClick?.(c.cname, row, false)}
                          onMouseDown={(e)=>{
                            e.stopPropagation()
                            const _key = `${origIdx}:${ci}`
                            const anchor = selAnchorRef.current
                            if (e.shiftKey && anchor) {
                              // Shift+click: every cell from the last clicked cell to this one (no Ctrl
                              // needed) — the status bar then shows Count / Sum / Average for the range
                              e.preventDefault()
                              dragOrigin.current = null
                              selStartRef.current = null
                              const r1 = Math.min(anchor.r, origIdx), r2 = Math.max(anchor.r, origIdx)
                              const c1 = Math.min(anchor.c, ci),      c2 = Math.max(anchor.c, ci)
                              const next = new Set<string>()
                              for (let rr = r1; rr <= r2; rr++) for (let cc = c1; cc <= c2; cc++) next.add(`${rr}:${cc}`)
                              setSelectedCells(next)
                            } else if (e.ctrlKey || e.metaKey) {
                              // Ctrl/Cmd+click: toggle cell, no drag
                              dragOrigin.current = null
                              selStartRef.current = null
                              setSelectedCells(prev => { const s=new Set(prev); s.has(_key)?s.delete(_key):s.add(_key); return s })
                            } else {
                              dragOrigin.current = { x: e.clientX, y: e.clientY }
                              selStartRef.current = { r: origIdx, c: ci }
                              selAnchorRef.current = { r: origIdx, c: ci }
                              setSelectedCells(new Set([_key]))
                            }
                            // rows ticked in the checkbox column stay ticked — a click on a value (or a link /
                            // action in it) used to untick every selected row
                            if (!showCheckbox) setSelectedRows(new Set())
                          }}
                          style={{
                            padding: c.dataType === 'image' && rowSpanVal > 1 ? '0' : '3px 10px 3px 12px',
                            textAlign: c.alignment as any ?? (c.dataType==='numeric'?'right':'left'),
                            borderBottom: gridOn ? '1px solid #e2e8f0' : 'none', borderRight: gridOn ? '1px solid #e8edf2' : 'none',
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
                            background:     colIndBg,
                            fontWeight:     baseFontW,
                            fontStyle:      baseFontSt,
                            fontFamily:     condSt.fontFamily ?? colTxt.fontFamily,
                            textTransform:  condSt.textTransform ?? colTxt.textTransform,
                            textDecoration: hasLink && !stackVals.length ? 'underline' : (condSt.textDecoration ?? colTxt.textDecoration),
                            fontSize:       condSt.fontSize ?? colTxt.fontSize,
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
                          {/* Tree view: the first column carries the open/close
                              chevron. Only a row that has something under it
                              gets one; the rest keep a matching blank so the
                              names still line up. */}
                          {treeOn && ci === 0 && (row.__treeKids
                            ? <span
                                onClick={e => { e.stopPropagation(); toggleTreeRow(origIdx) }}
                                title={row.__treeClosed ? 'Expand' : 'Collapse'}
                                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                  width: 18, height: 18, marginRight: 5, borderRadius: 4,
                                  border: `1px solid ${themeColor}55`, background: row.__treeClosed ? '#fff' : themeColor + '14',
                                  color: themeColor, fontSize: 9, lineHeight: 1, fontWeight: 700,
                                  cursor: 'pointer', userSelect: 'none', verticalAlign: 'middle', flexShrink: 0,
                                  transition: 'background .12s' }}
                                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = themeColor + '2e' }}
                                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = row.__treeClosed ? '#fff' : themeColor + '14' }}>
                                {row.__treeClosed ? '▶' : '▼'}
                              </span>
                            : <span style={{ display: 'inline-block', width: 18, marginRight: 5, flexShrink: 0 }} />
                          )}
                          {/* Allow Sub Button, in a report: this column opens its
                              sub report for this row — a ▸ chip with the row count */}
                          {subOn && c.subReport && (() => {
                            const d = subDefs.find(x => x.name === c.subReport)
                            if (!d || !d.collapsed) return null
                            if (!subShowFor(d, row)) return null   // Show When is false for this row
                            // a number cell that is 0 / empty has nothing to break down (Ageing bucket 0.00) → no chip
                            if (c.dataType === 'numeric' && !subChipWorthy(rawVal)) return null
                            const open = subIsOpen(origIdx, d)
                            // Load On Click knows no count until the row has been
                            // opened once — -1 keeps the chip visible and bare.
                            const lz = isLazySub(d) ? subRowData[subRowKey(row, d)] : undefined
                            const n = isLazySub(d)
                              ? (lz && !lz.busy ? subRowMatch(lz.rows, row, d).length : -1)
                              : subMatch(subData[d.name!]?.byKey.get(masterKey(row, d)) ?? [], row, d).length
                            if (d.hideEmpty && n === 0) return null
                            return (
                              <span
                                onClick={e => { e.stopPropagation(); setSubRowOpen(origIdx, d, 'toggle') }}
                                title={open ? `Hide ${d.caption || 'detail'}` : `Show ${d.caption || 'detail'}${n > 0 ? ` (${n})` : ''}`}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginRight: 6, padding: '0 6px', height: 17,
                                  borderRadius: 9, border: `1px solid ${themeColor}55`, background: open ? themeColor + '1a' : '#fff',
                                  color: themeColor, fontSize: 10.5, fontWeight: 700, cursor: 'pointer', userSelect: 'none',
                                  verticalAlign: 'middle', flexShrink: 0,
                                  // a right-aligned (number) cell: the chip sits at the cell's left edge, the value stays right
                                  ...((c.alignment || (c.dataType === 'numeric' ? 'right' : 'left')) === 'right' ? { float: 'left' as const, marginTop: 1 } : {}) }}>
                                {open ? '▾' : '▸'}{n > 0 ? n : ''}
                              </span>
                            )
                          })()}
                          {/* Corner triangle indicator — click to open tooltip */}
                          {((c.expression !== null && c.expression !== undefined) || c.toolTip) && (
                            <span
                              onClick={e => {
                                e.stopPropagation()
                                const rect = (e.currentTarget as HTMLElement).closest('td')!.getBoundingClientRect()
                                openTooltip(c, row, rect.right + 6, rect.top, ri, rawVal, val)
                              }}
                              style={{ position:'absolute', top:0, right:0, width:0, height:0, borderStyle:'solid', borderWidth:'0 8px 8px 0', borderColor:`transparent ${themeColor} transparent transparent`, cursor:'pointer', pointerEvents:'all' }}
                              title="Show tooltip"
                            />
                          )}
                          {c.dataType === 'attachment' && row[c.cname]
                            ? (() => {
                                const attPath = String(row[c.cname])
                                const attUrl  = `/api/app-users/${app ?? ''}/forms/${attPath}`
                                const isFolder = attPath.endsWith('/attachments') || attPath.endsWith('/attachments/')
                                const attLabel = isFolder ? 'Attachments' : (attPath.split('/').pop() ?? attPath)
                                return (
                                  <span
                                    onClick={e => { e.stopPropagation(); isFolder ? showAttachmentList(attUrl, themeColor) : openAttachment(attUrl) }}
                                    style={{ display:'flex', alignItems:'center', gap:5, color: themeColor, fontSize:12, fontWeight:500, cursor:'pointer' }}
                                    title={isFolder ? 'Click to view attachments' : attLabel}
                                  >
                                    <span style={{ fontSize:16, lineHeight:1, flexShrink:0 }}>📎</span>
                                    <span style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', flex:1, minWidth:0 }}>{attLabel}</span>
                                  </span>
                                )
                              })()
                            : c.dataType === 'image' && imgList(row[c.cname]).length
                            ? (() => {
                                // A cell may hold several paths — show them side by side,
                                // each opening full size on its own click.
                                const srcs = imgList(row[c.cname])
                                const one = srcs.length === 1
                                if (c.imageShape === 'square' || c.imageShape === 'round') {
                                  // fixed square box (row height), cropped to fill; round = avatar
                                  const box = Math.max(20, (rowSpanVal > 1 ? 60 : rowH - 6))
                                  return (
                                    <div style={{ display: 'flex', gap: 4, alignItems: 'center', height: '100%',
                                      justifyContent: c.alignment === 'center' ? 'center' : c.alignment === 'right' ? 'flex-end' : 'flex-start' }}>
                                      {srcs.map((src, si) => (
                                        <img key={si} src={src} alt="" title={one ? undefined : `${si + 1} / ${srcs.length}`}
                                          style={{ width: box, height: box, objectFit: 'cover', borderRadius: c.imageShape === 'round' ? '50%' : 6,
                                            border: '1px solid #e5e7eb', display: 'block', cursor: 'zoom-in', flexShrink: 0 }}
                                          onClick={e => { e.stopPropagation(); showImagePopup(src, srcs) }}
                                          onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
                                      ))}
                                    </div>
                                  )
                                }
                                return (
                                  <div style={{ display: 'flex', gap: 3, alignItems: 'flex-start',
                                    height: rowSpanVal > 1 ? '100%' : `${rowH - 4}px`, width: '100%' }}>
                                    {srcs.map((src, si) => (
                                      <img key={si} src={src} alt=""
                                        title={one ? undefined : `${si + 1} / ${srcs.length}`}
                                        style={{ height: '100%', width: one ? '100%' : `${100 / srcs.length}%`,
                                          objectFit: 'contain', objectPosition: 'top center',
                                          display: 'block', cursor: 'zoom-in', minWidth: 0 }}
                                        onClick={e => { e.stopPropagation(); showImagePopup(src, srcs) }}
                                        onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                                      />
                                    ))}
                                  </div>
                                )
                              })()
                            : c.editableCell && c.cellEditMode === 'select'
                              ? <SelectCell
                                  initialValue={String(rawVal ?? '')}
                                  themeColor={themeColor}
                                  // enriched: a manual / expression column, and anything typed into an
                                  // editable cell, are not on the raw SQL row — without this a ":param"
                                  // naming one resolved to empty
                                  alignment={c.alignment as string}
                                  listType={c.cellListType ?? 'list'} sql={c.cellSql} list={c.cellList}
                                  app={app ?? ''}
                                  // enriched: a manual / expression column, and anything
                                  // typed into an editable cell, are not on the raw SQL
                                  // row — without this a ":param" naming one came back empty
                                  values={cellSqlValues(row, origIdx)}
                                  onLabel={lbl => { const m = cellLabelsRef.current.get(ridOf(row, origIdx)) ?? {}; m[c.cname] = lbl; cellLabelsRef.current.set(ridOf(row, origIdx), m) }}
                                  onResolve={(v, lbl) => { const m = cellResolvedRef.current.get(ridOf(row, origIdx)) ?? {}; m[c.cname] = v; cellResolvedRef.current.set(ridOf(row, origIdx), m)
                                                           const l = cellLabelsRef.current.get(ridOf(row, origIdx)) ?? {}; l[c.cname] = lbl; cellLabelsRef.current.set(ridOf(row, origIdx), l)
                                                           setCellTick(t => t + 1) }}
                                  onOption={o => { const m = cellOptionsRef.current.get(ridOf(row, origIdx)) ?? {}
                                                   if ((m[c.cname]?.value ?? null) === (o?.value ?? null)) return
                                                   if (o) m[c.cname] = o; else delete m[c.cname]
                                                   cellOptionsRef.current.set(ridOf(row, origIdx), m); setCellTick(t => t + 1) }}
                                  onEnter={(newVal, lbl, opt) => {
                                    // edits of this row are kept, so later actions of the row see them too
                                    const updatedRow = editedRowFor(row, origIdx, c.cname, newVal, lbl, opt)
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
                                  caption={String(c.caption || c.cname).replace(/~/g, ' ')}
                                  onSave={v => { editedRowFor(row, origIdx, c.cname, v) }}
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

                  {/* Sub Reports — always-on ones, plus any the user opened
                      by clicking the column that carries them */}
                  {subOn && (() => {
                    // several sub reports open under this row → side by side when they fit
                    // (wrapping when not); one sub report renders exactly as before
                    const items = subDefs.map(d => {
                    const shown = subShowFor(d, row) && (!d.collapsed || subIsOpen(origIdx, d))
                    if (!shown) return null
                    // Load On Click reads its own per-row result; the others
                    // take their bucket out of the one page-level query.
                    const st = isLazySub(d) ? subRowData[subRowKey(row, d)] : subData[d.name!]
                    const kids = isLazySub(d)
                      ? subRowMatch(st?.rows ?? [], row, d)
                      : subMatch((st as any)?.byKey?.get(masterKey(row, d)) ?? [], row, d)
                    // a lazy row with no entry yet is about to be fetched — the
                    // effect that does it runs after this render
                    const srcSt = d.sourceReport?.trim() ? subSource(d) : null
                    const busy = !!srcSt?.busy || !!st?.busy || (isLazySub(d) && !st)
                    const err = srcSt?.error || st?.error || ''
                    if (d.hideEmpty && !kids.length && !busy) return null
                    // line the table up with its start column. The cell spans
                    // the whole row, so the offset counts the leading checkbox
                    // and indicator columns too.
                    const openCi = d.startAtColumn ? visCols.findIndex(c => c.cname === d.startAtColumn) : -1
                    const indent = openCi < 0 ? 22
                      : (showCheckbox ? 50 : 0) + (showIndCol ? cardIndWidth : 0)
                        + visCols.slice(0, openCi).reduce((a, _c, j) => a + getColW(j), 0)
                    return { d, indent, render: (ind: number) => busy
                            ? <span style={{ fontSize: 12, color: '#9ca3af', marginLeft: ind }}>Loading {d.caption || 'detail'}…</span>
                            : err
                              ? <span style={{ fontSize: 12, color: '#b91c1c', marginLeft: ind }}>{err}</span>
                              : <SubTable cols={st?.cols ?? []} rows={kids} themeColor={themeColor} def={d} indent={ind}
                                  ctx={{ app: app ?? '', params: appliedParams, vars: svc?.variables }}
                                  onClose={d.collapsed ? () => setSubRowOpen(origIdx, d, false) : undefined} /> }
                    }).filter(Boolean) as { d: SubReportDef; indent: number; render: (ind: number) => React.ReactNode }[]
                    if (!items.length) return null
                    const span = visCols.length + (showCheckbox ? 1 : 0) + (showIndCol ? 1 : 0)
                    if (items.length === 1) return (
                      <tr key={`sub_${origIdx}_${items[0].d.name}`}>
                        <td colSpan={span} style={{ padding: '4px 10px 10px', background: '#f7f9fc', borderBottom: '1px solid #e5e8f0' }}>
                          {items[0].render(items[0].indent)}
                        </td>
                      </tr>
                    )
                    return (
                      <tr key={`sub_${origIdx}_multi`}>
                        <td colSpan={span} style={{ padding: '4px 10px 10px', background: '#f7f9fc', borderBottom: '1px solid #e5e8f0' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '8px 0' }}>
                            {items.map((it, k) => (
                              <div key={it.d.name} style={{ minWidth: 0, maxWidth: '100%' }}>{it.render(k === 0 ? it.indent : 14)}</div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )
                  })()}

                  {/* DrillDown expanded panel — shown below the clicked row */}
                  {drillDown?.rowIndex === origIdx && drillDown && (
                    <tr key={`dd_${origIdx}`}>
                      <td colSpan={visCols.length + (showCheckbox ? 1 : 0) + (showIndCol ? 1 : 0)}
                        style={{ padding: 0, borderBottom: '2px solid #7c3aed20' }}>
                        <DrillDownPanel info={drillDown.info} onClose={() => setDrillDown(null)} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              )
              })}
              {vPaddingBottom > 0 && <tr style={{ height: vPaddingBottom }}><td colSpan={visCols.length + (showCheckbox ? 1 : 0) + (showIndCol ? 1 : 0) + 1} /></tr>}
            </tbody>
            {/* Grand total — in the footer by default, in the head when Report
                Properties → Σ Position is Header. The head is already sticky, so
                a Σ row placed there stays under the column captions while the
                rows scroll. Only the divider flips: a line above it in the
                footer, below it in the head. */}
            {showTotalRow && (
              <tfoot style={{ position:'sticky', bottom:0, zIndex:10, background:'#fff', boxShadow:'0 -2px 6px rgba(0,0,0,.08)' }}>
                {/* the whole footer (Total + Report Summary rows) stays fixed at the bottom while the rows scroll */}
                {hasGrandTotal && totalPos === 'footer' && grandTotalTr('footer')}
                {/* Report Summary rows */}
                {sumFoot.map((sv, si) => (
                  <tr key={'sum' + si} style={{ background:'#fff' }}>
                    {showIndCol && <td style={{ width:cardIndWidth, minWidth:cardIndWidth, padding:0, boxShadow:'inset 0 1px 0 #e5e7eb', background:'#fff' }} />}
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
      {!pivotPanelOpen && <div style={{ background:'#f3f2f1', borderTop:'1px solid #d1d1d1', padding:'5px 20px', display:'flex', gap:24, alignItems:'center', rowGap:2, flexWrap:'wrap', fontSize:12, color:'#323130', flexShrink:0 }}>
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
            {stats.average!==undefined && <span style={{ fontWeight:600 }}>Average: <span style={{ color:themeColor }}>{stats.col ? formatValue(stats.average, stats.col) : stats.average.toLocaleString('en-IN',{maximumFractionDigits:2})}</span></span>}
            <span style={{ fontWeight:600 }}>Count: <span style={{ color:themeColor }}>{stats.count}</span></span>
            {stats.sum!==undefined && <span style={{ fontWeight:600 }}>Sum: <span style={{ color:themeColor }}>{stats.col ? formatValue(stats.sum, stats.col) : stats.sum.toLocaleString('en-IN',{maximumFractionDigits:2})}</span></span>}
          </>
        ) : (
          <>
            <span>Showing <strong>{usePagination && !eachPageCall ? Math.min(pageSize, filteredData.length - (currentPage-1)*pageSize) : filteredData.length}</strong> of <strong>{filteredData.length}</strong></span>
            {showCheckbox && selectedRows.size>0 && <span style={{ color:themeColor, fontWeight:600 }}>({selectedRows.size} selected)</span>}
            {Object.keys(selTotals).length>0 && (
              <span style={{ color:themeColor, fontWeight:700 }}>
                Selected → {Object.entries(selTotals).map(([k,v]) => fmtTotal(k,v)).join('  ·  ')}
              </span>
            )}
            {totalFilterCount>0 && <span style={{ color:themeColor, fontWeight:600 }}>{totalFilterCount} filter(s) active</span>}
            {frozen>0 && <span style={{ color:themeColor, fontWeight:600 }}>{frozen} column(s) frozen</span>}
            {Object.keys(totals).length>0 && (
              <span style={{ color:'#0747bd', fontWeight:600 }}>
                {Object.entries(totals).map(([k,v]) => fmtTotal(k,v)).join('  ·  ')}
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

      {/* ── Column search → filter popup (mode + value + pick values), like the form list view ── */}
      {openModeFilter && modeFilterAnchors.current[openModeFilter] && (() => {
        const col = visCols.find(c => c.cname === openModeFilter)
        if (!col) return null
        const meta = { isNum: col.dataType === 'numeric', isDate: col.dataType === 'date' }
        const f = modeFilters[openModeFilter] ?? makeEmptyFilter(meta)
        const shownOf = (v: any) => { try { return String(formatValue(v, col) ?? '') } catch { return String(v ?? '') } }
        return (
          <ColumnFilterPopup
            anchorEl={modeFilterAnchors.current[openModeFilter]!}
            colName={openModeFilter}
            colCaption={col.caption || col.cname}
            col={meta}
            filter={f}
            getDistinctValues={() => {
              const set = new Set<string>()
              for (const r of rows) set.add(shownOf(r[openModeFilter]))
              return Array.from(set).sort((a, b) => compareFormatted(a, b, meta))
            }}
            onChange={next => setModeFilters(prev => ({ ...prev, [openModeFilter]: next }))}
            onClear={() => { setModeFilters(prev => { const n = { ...prev }; delete n[openModeFilter]; return n }); setOpenModeFilter(null) }}
            onClose={() => setOpenModeFilter(null)}
          />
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
              {!hasColGroups && <>
                <div style={{ borderTop:'1px solid #f3f4f6', margin:'2px 0' }} />
                {menuItem('◀', 'Move Left',     false, ci === 0,                 () => moveCol(ci, ci - 1))}
                {menuItem('▶', 'Move Right',    false, ci >= visCols.length - 1, () => moveCol(ci, ci + 1))}
                {menuItem('⇤', 'Move to First', false, ci === 0,                 () => moveCol(ci, 0))}
                {menuItem('⇥', 'Move to Last',  false, ci >= visCols.length - 1, () => moveCol(ci, visCols.length - 1))}
                {colOrder && menuItem('↺', 'Reset Column Order', false, false, resetColOrder)}
              </>}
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

      {configOpen && (
        <ConfigModal params={configParams} values={{ ...paramValues, ...appliedParams }} app={app ?? ''} appVars={svc?.variables ?? {}}
          onCancel={() => setConfigOpen(false)}
          onApply={(vals) => { setConfigOpen(false); handleApply(vals) }} />
      )}

      {paramModalOpen && (
        <ParamModal params={visibleParams} values={paramValues}
          onChange={(k,v)=>safeSetParamValues(p=>({...p,[k]:v}))}
          onApply={() => handleApply()}
          onCancel={()=>{ setParamModalOpen(false); if(!executed) safeSetParamValues(initParams()) }}
          cols={(report.paramColumn || 1) as 1|2|3|4}
          appVars={svc?.variables ?? {}} fedNames={fedNames} onParamHidden={setParamHidden}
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