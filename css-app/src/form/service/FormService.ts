// ── FormService.ts ────────────────────────────────────────────────────────────
// Pure React/TS form state manager — no Formily, no @bss/* dependencies.
// Mirrors the FormService.tsx API surface from the full BSS platform.

import { apiInstance, queryData, executeSQL, fieldSqlRef } from '../../api'
import { findPrintDesign, DESIGN_PREFIX } from '../print/designPrint'
export type PrintMode = 'preview' | 'tab' | 'silent'
import { emit } from '../../services/eventBus'
import toast from 'react-hot-toast'
import { runApiCallsForEvent } from './ApiCallRunner'
import { showLoading, hideLoading, withLoading, setLoadingText, setLoadingProgress } from './loadingOverlay'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface IField {
  key: string; name: string; caption: string; captionIcon?: string
  fieldType: 'character' | 'numeric' | 'date' | 'datetime' | 'binary'
  modeOfEntry: string
  hidden: boolean; readonly: boolean; saveControl: boolean; allowEmpty: boolean
  allowDuplicate: boolean
  isPII?: boolean       // Personal Identifiable Information — DPDP audit
  defaultValue: any
  expression?: string; validation?: string | any[]
  multiLine?: boolean; isPassword?: boolean
  textCase?: 'upper' | 'lower' | 'title'
  tableName: string; dcname: string; tScreen: string
  sql?: any; listConfig?: any
  selectMode?: 'list' | 'sql' | 'api' | 'variable'
  listValue?: string                     // comma-separated static list e.g. "A,B,C"
  exprMode?: 'none' | 'expr' | 'sql' | 'amountinwords'  // 'amountinwords' = Indian number to words
  amountCurrency?: string  // currency for amountinwords (INR, USD, EUR, GBP, AED, SAR)
  isCalculated?: boolean   // true (default): readonly, always = expr. false: expr is initial default only; user can override
  recalcOnLoad?: boolean   // true: always recalculate on record open, ignore stored DB value
  dateMode?: 'date' | 'time' | 'datetime'; dateFormat?: string
  timeFormat?: 'HH:MM' | 'HH:MM:SS'   // Date Mode = Time (default HH:MM)
  colWith?: number; colspan?: number; row?: number
  mColWith?: number; tColWith?: number
  group?: string; color?: string
  fillSource?: string; fillTarget?: string
  liveSearch?: boolean; autoSelect?: boolean
  allowSearch?: boolean; allowClear?: boolean
  isActionOnly?: boolean; prefix?: string
  agNumLength?: number; seqColumn?: string; sourceColumn?: string
  agSourceType?: 'Field' | 'Expression' | 'SQL'
  agSourceExpr?: string   // Expression mode: comma-sep parts e.g. compcode,finyear,'AP'
  agSeqExpr?:    string   // Expression mode: sequence field/expression
  agSeparator?:  string   // Separator between source parts
  agSourceSQL?:  string   // SQL mode: returns prefix
  agSeqSQL?:     string   // SQL mode: returns next sequence number
  grandTotal?: boolean; displayTotal?: boolean
  imgUpload?: boolean; camera?: boolean
  imageMode?: 'register' | 'verify' | null
  /** grid image field: show every row's photo as one column in the record list */
  showInListView?: boolean
  isQRReader?: boolean; qrAlwaysOn?: boolean
  prettyStyle?: boolean
  freeze?: boolean
  radioGroupList?: string[]
  noLabel?: boolean
  layoutOrientation?: 'vertical' | 'horizantol'
  allowSubButton?: boolean; popDCName?: string
  styles?: {
    label?: React.CSSProperties
    control?: React.CSSProperties
    wrapper?: React.CSSProperties
  }
  isReference?: boolean; isImage?: boolean
  allowPos?: boolean
  fieldWidth?: number; fieldDecimal?: number
  isNew?: boolean
  relations?: any[]     // fields this field drives (type:'xp' = expression dependency)
  relatedFields?: any[] // fields that drive this field
  events?: Record<string, string>   // field-level user event handlers (onFocus, onExit, onValueChange, …)
  popevents?: Record<string, string>
}

export interface IDocument {
  name: string; caption: string; captionIcon?: string; tableName: string
  asGrid: boolean; asPopGrid: boolean; asAutoOpen: boolean
  fields: IField[]; groups: any[]; noofCol: number
  readonly: boolean; hidden: boolean; height: number
  showTitle: boolean; showTotal: boolean; tableWidth?: number
  /** Grid row entry: 'grid' (inline, default) · 'popup' (Add / Edit in a form popup, grid is display only)
   *  · 'both' (inline editing, and Add / Edit can use the popup) */
  rowEntry?: 'grid' | 'popup' | 'both'
  rowEntryCols?: number    // popup form columns (1-4, default 2)
  rowEntryWidth?: number   // popup width in px (default 720)
  mobileCols?: number      // mobile view (< 768px): Row Entry popup columns (1-4, default 1)
  rowControl?: string; deleteControl?: string
  allowNewRow: boolean; allowDelRow: boolean; allowEmpty: boolean
  allowChanges: boolean; events?: Record<string, string>
  styles?: React.CSSProperties
  /** Expression evaluated before the SubGridDialog opens.
   *  true → allow open; string → block and show as error.
   *  Variables: parent grid row fields + form values.
   *  e.g. "accountname && dimfor && amount ? true : 'Parm Not Match'" */
  popOpenControl?: string
  /** Expression evaluated when the Done button is clicked.
   *  true → allow close; string → block close and show as error.
   *  Variables: pop-grid rows (as `rows`, `rowCount`) + form values + parent row fields.
   *  e.g. "rowCount > 0 ? true : 'Add at least one row'" */
  popOkControl?: string
  /** Expression evaluated for custom footer summary text inside the dialog.
   *  Variables: pop-grid rows (as `rows`, `rowCount`) + column aggregates + form values.
   *  e.g. "'Total: ' + totalAmount" */
  popFooter?: string
  /** Source DC name (parent grid dc that owns the sub-button field). Set by css-dev. */
  popSRCDC?: string
  /** Field names whose combination must be unique across all rows — duplicate combos blocked on Save. */
  uniqueFields?: string[]
}

export interface IFillMap {
  tScreen: string; fdName: string; srcField: string; tarField: string
  caption: string; footer: 'sum' | 'count' | 'average' | 'none'
}

export interface IDCFillData {
  asGrid: any; name: string; autoShow: boolean; hidden: boolean; caption: string
  sql: { sql: string; params: any[]; fields: any[] }
  tScreen: string; tarDCName: string; tarDCNo: number | string
  mSelect: boolean; autoFill: boolean; exeOnSave: boolean
  loadOption: 'click' | 'dblclick'; fillAction: 'append' | 'refill'
  dataMap: IFillMap[]; footer: string
  /** Fill popup size from the designer — px ("760"), % of window ("80%") or vw/vh. Empty = 680 × 560 */
  popupWidth?: string; popupHeight?: string
}

export interface IFormMeta {
  name: string; caption: string; captionIcon?: string; version: string; layout: string
  /** Form Properties → Table Partition (PostgreSQL); filterVar = ListView / Search filter variable */
  partition?: { enabled?: boolean; method?: 'list' | 'range'; field?: string; interval?: 'month' | 'year'; filterVar?: string }
  /** Form Properties → Cancel: opened records get a Cancel button (marks cancel = 'T') */
  allowCancel?: boolean
  /** Form Properties → notes for the AI that reads a bill on 📄 Fill from invoice (form/service/invoiceFill.ts) */
  aiFillHint?: string
  /** From the server: tables that really are partitioned → { field, cols: { table: partition column } } */
  partitionActive?: { field: string; cols: Record<string, string> }
  mobileLayout?: string; tabletLayout?: string
  viewMode: 'page' | 'list'
  advancedMode?: boolean
  auditLog?: boolean
  dpdpAudit?: boolean
  debug?: boolean
  saveCtrl?: string; delCtrl?: string; readonlyCtrl?: string; filterData?: string
  /** Cancel Expression: empty or true → the Cancel button is enabled for the opened record */
  cancelCtrl?: string
  /** Form View Hidden Expression: true → the "Form View" button in List view is hidden */
  formViewHideCtrl?: string
  watermarkCtrl?: string
  watermarkStyle?: string
  documents: IDocument[]
  action: any[]; sdPost: any[]; sdMap: any[]
  fillData: IFillData[]; dcFillData?: IDCFillData[]; variables: any[]; prints: string[]
  /** Visual print designs from css-dev → Print tab (see form/print/printTypes.ts) */
  printDesigns?: any[]
  events: Record<string, string>
  buttons: {
    showNew: boolean; showSave: boolean; showDelete: boolean; showSearch: boolean
    showListView: boolean; showPrint: boolean; showAttachment: boolean; showTask: boolean; showAiFill?: boolean
    showAudit?: boolean
  }
  functions?: { exports: string[]; code: string }
  styles?: React.CSSProperties
  _rawStyles?: any  // raw styles JSON for responsive re-parse on resize
  /** External API calls configured in the form designer (ApiCallPanel). */
  apiCalls?: import('./ApiCallRunner').IApiCall[]
}

/** Mirrors FormService.status shape from BSS platform */
export interface FormStatus {
  name: string
  caption: string
  color?: 'danger' | 'warning' | 'info' | 'success'
}

/** Fill-data rule: when a source field changes, copy columns into target fields */
export interface IFillData {
  sourceDcName: string
  sourceField: string
  targetDcName: string
  fields: { sourceColumn: string; targetField: string }[]
}

export type FormMode = 'page' | 'list'
export interface FormValues { [key: string]: any }

export interface AttachmentType {
  uid: string
  filename: string
  file?: File
  exists: boolean
  status: 'uploading' | 'done' | 'error'
  progress?: number
  url?: string
}

// ── getAutoGenerateValue ──────────────────────────────────────────────────────
// Generates the next sequence value for an AutoGenerate field.
//
// Field config (from designer):
//   sourceColumn — form field whose value is prepended as prefix (e.g. "voucher_prefix")
//   seqColumn    — form field whose value is used in the WHERE filter (e.g. "voucher_seq")
//   agNumLength  — zero-pad width for the numeric suffix
//   prefix       — static prefix string (used when sourceColumn is empty)
//
// Generated SQL (PostgreSQL):
//   SELECT COALESCE(MAX(CAST(SUBSTR(voucher_number, $prefixLen + 1) AS INTEGER)), 0) + 1
//   FROM expjohdr
//   WHERE voucher_seq = '$filterPrefix'
//
// NOTE: prefixLen is resolved to a literal integer from the current prefix value,
// NOT as a column reference — sourceColumn/seqColumn are form fields, not DB columns.
async function getAutoGenerateValue(
  field: IField,
  appName: string,
  values: FormValues,
): Promise<string | null> {
  // Unwrap option objects (Select field returns { value, label, ...cols })
  const unwrap = (v: any): string | null => {
    if (v === null || v === undefined || v === '') return null
    if (typeof v === 'object' && !Array.isArray(v)) {
      return String(v.label ?? v.value ?? '')
    }
    return String(v)
  }

  const agType = field.agSourceType || 'Field'
  const sep    = field.agSeparator ?? ''

  // ── Expression mode ────────────────────────────────────────────────────────
  if (agType === 'Expression') {
    // Source parts: comma-sep field names or 'quoted strings'
    const parts = (field.agSourceExpr || '').split(',').map(p => p.trim()).filter(Boolean)
    if (!parts.length) return null
    const resolvedParts: string[] = []
    for (const part of parts) {
      // Detect quoted literals — straight or curly quotes
      const isLiteral = (part.startsWith("'") && part.endsWith("'")) ||
                        (part.startsWith('‘') && part.endsWith('’')) ||
                        (part.startsWith('"') && part.endsWith('"'))
      if (isLiteral) {
        resolvedParts.push(part.slice(1, -1))  // literal string
      } else {
        let v = unwrap(values[part])
        if (v === null || v === undefined || v === '') return null
        // Strip leading/trailing separator from field values to avoid double-sep
        // e.g. finyear="/26-27/" → "26-27", etype="E/" → "E"
        if (sep && v.startsWith(sep)) v = v.slice(sep.length)
        if (sep && v.endsWith(sep)) v = v.slice(0, -sep.length)
        resolvedParts.push(v)
      }
    }
    // colPrefix = Source Parts joined with separator
    const colPrefix = resolvedParts.join(sep)
    if (!colPrefix) return null

    const tbl = field.tableName.toUpperCase()
    const col = field.name.toUpperCase()   // AutoGenerate field e.g. DOCID

    // seqValue = stored in {name}sequence companion field in DB
    // (kept for _sideEffects so the column saves correctly for reference)
    const seqRaw = (field.agSeqExpr || '').trim()

    // Resolve seqValue = Sequence expression evaluated
    let seqValue = colPrefix  // default
    if (seqRaw) {
      const seqParts = seqRaw.split(',').map((p: string) => p.trim()).filter(Boolean)
      const resolved: string[] = []
      let seqOk = true
      for (const part of seqParts) {
        const isLit = (part.startsWith("'") && part.endsWith("'")) ||
                      (part.startsWith('‘') && part.endsWith('’')) ||
                      (part.startsWith('"') && part.endsWith('"'))
        if (isLit) {
          resolved.push(part.slice(1, -1))
        } else {
          let v2 = unwrap(values[part])
          if (v2 === null || v2 === '') { seqOk = false; break }
          if (sep && v2.startsWith(sep)) v2 = v2.slice(sep.length)
          if (sep && v2.endsWith(sep)) v2 = v2.slice(0, -sep.length)
          resolved.push(v2)
        }
      }
      if (seqOk) seqValue = resolved.join(sep)
    }

    // Always use LIKE on the col itself — reliable regardless of seqColumn data.
    // LIKE 'prefix/%' matches all existing records with this prefix.
    // REGEXP_REPLACE strips any non-digit characters from SUBSTR result before CAST.
    // Use TRIM() on SUBSTR to handle any trailing spaces.
    const prefixForLike = colPrefix + sep
    const sql = [
      'SELECT COALESCE(',
      `  MAX(CAST(NULLIF(TRIM(REGEXP_REPLACE(SUBSTR(${col}, ${prefixForLike.length + 1}), '[^0-9]', '', 'g')), '') AS INTEGER)),`,
      '  0',
      ') + 1 AS MAXNO',
      `FROM ${tbl}`,
      `WHERE ${col} LIKE '${prefixForLike.replace(/'/g, "''")}%'`,
    ].join('\n')
    try {
      // noCache: this query MUST run again for every record. Two records that
      // share a prefix produce byte-identical SQL, so the 500 ms in-flight cache
      // would hand the second one the first one's answer and both would be
      // numbered the same. (`fieldname` alone does not escape that cache — it
      // is treated as a label on the same query, not a different one.)
      const res = await queryData(appName, sql, {}, {}, { fieldname: '_autoGenSeq', noCache: true })
      const rows: any[] = res.data?.rows ?? res.data?.data ?? []
      const next = rows.length ? Number(rows[0]['maxno'] ?? rows[0]['MAXNO'] ?? 1) : 1
      const result = `${colPrefix}${sep}${String(next).padStart(field.agNumLength ?? 0, '0')}`

      const pfxField = field.name + 'prefix'
      const seqField = field.name + 'sequence'
      ;(getAutoGenerateValue as any)._sideEffects = {
        [pfxField]: colPrefix + sep,
        [seqField]: seqValue,
      }
      return result
    } catch (e) { console.warn('[AutoGenerate] Expression error:', e); return null }
  }

  // ── SQL mode ───────────────────────────────────────────────────────────────
  if (agType === 'SQL') {
    // agSourceSQL → returns prefix string (e.g. 'CSS/HO/26-27/PUR/09/')
    // agSeqSQL    → returns WHERE value string (e.g. 'CSS/HO/26-27/PUR/')
    // Then we run MAX() query: WHERE seqCol = seqValue
    const srcSQL = (field.agSourceSQL || '').trim()
    const seqSQL = (field.agSeqSQL   || '').trim()
    if (!srcSQL) return null

    const extractParams = (sql: string) =>
      [...sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1])

    const buildBinds = (params: string[]) => {
      const binds: Record<string, any> = {}
      for (const p of params) {
        const v = unwrap(values[p])
        if (v === null || v === undefined || v === '') return null
        binds[p] = v
      }
      return binds
    }

    const srcBinds = buildBinds(extractParams(srcSQL))
    if (srcBinds === null) return null

    try {
      // 1. Get colPrefix from Source SQL
      const srcRes = await queryData(appName, srcSQL, srcBinds)
      const srcRows: any[] = srcRes.data?.rows ?? srcRes.data?.data ?? []
      if (!srcRows.length) return null
      const colPrefix = String(Object.values(srcRows[0])[0] ?? '').trim()
      if (!colPrefix) return null

      // 2. Get seqValue from Sequence SQL (WHERE value)
      let seqValue = colPrefix  // default = same as prefix
      if (seqSQL) {
        const seqBinds = buildBinds(extractParams(seqSQL))
        if (seqBinds === null) return null
        const seqRes = await queryData(appName, seqSQL, seqBinds)
        const seqRows: any[] = seqRes.data?.rows ?? seqRes.data?.data ?? []
        if (seqRows.length) seqValue = String(Object.values(seqRows[0])[0] ?? colPrefix).trim()
      }

      // 3. Run MAX() query using companion fields
      const tbl    = field.tableName.toUpperCase()
      const col    = field.name.toUpperCase()
      const pfxCol = (field.name + 'prefix').toUpperCase()
      const seqCol = (field.name + 'sequence').toUpperCase()

      const maxSQL = `SELECT COALESCE(MAX(CAST(SUBSTR(${col}, LENGTH(${pfxCol}) + 1) AS INTEGER)), 0) + 1 AS MAXNO FROM ${tbl} WHERE ${seqCol} = '${seqValue.replace(/'/g, "''")}'`
      const maxRes  = await queryData(appName, maxSQL, {}, {}, { fieldname: '_autoGenSeq' })
      const maxRows: any[] = maxRes.data?.rows ?? maxRes.data?.data ?? []
      const next = maxRows.length ? Number(maxRows[0]['MAXNO'] ?? maxRows[0]['maxno'] ?? 1) : 1

      const result = `${colPrefix}${sep}${String(next).padStart(field.agNumLength ?? 0, '0')}`
      // Store colPrefix+sep and seqValue for companion field side effects
      ;(getAutoGenerateValue as any)._lastSeqValue = seqValue
      ;(getAutoGenerateValue as any)._lastColPrefixWithSep = colPrefix + sep
      return result
    } catch (e) { console.warn('[AutoGenerate] SQL error:', e); return null }
  }

  // ── Field mode (default) ───────────────────────────────────────────────────
  const sourceVal = field.sourceColumn ? values[field.sourceColumn] : null
  const seqFieldVal = field.seqColumn ? values[field.seqColumn] : null

  // colPrefix = Source Parts (prefix for the voucher number)
  const colPrefix = field.sourceColumn
    ? unwrap(sourceVal)
    : (field.prefix ? String(field.prefix) : null)

  if (colPrefix === null || colPrefix === '') return null

  const tbl = field.tableName.toUpperCase()
  const col = field.name.toUpperCase()

  // Sequence column = WHERE column
  // WHERE value = seqColumn field's actual value (from DB/SQL Select)
  // e.g. voucher_seq SQL returns 'CSS/HO/26-27/PUR/' → use that as WHERE value
  const seqColName = field.seqColumn ? field.seqColumn.toUpperCase() : null
  const fieldSep = field.agSeparator ?? ''

  // Field mode: use sourceColumn length directly (no companion prefix field)
  const srcColName = field.sourceColumn ? field.sourceColumn.toUpperCase() : null

  let sql: string
  if (seqColName) {
    const lenExpr = srcColName ? `LENGTH(${srcColName})` : `${colPrefix.length}`
    // WHERE value = seqColumn field value (actual DB value e.g. 'CSS/HO/26-27/PUR/')
    const whereVal = seqFieldVal !== null && seqFieldVal !== undefined && seqFieldVal !== ''
      ? String(seqFieldVal)
      : colPrefix
    sql = [
      'SELECT COALESCE(',
      `  MAX(CAST(SUBSTR(${col}, ${lenExpr} + 1) AS INTEGER)),`,
      '  0',
      `) + 1 AS MAXNO`,
      `FROM ${tbl}`,
      `WHERE ${seqColName} = '${whereVal.replace(/'/g, "''")}'`,
    ].join('\n')
  } else {
    const prefixWithSep = colPrefix + fieldSep
    const lenExpr = srcColName ? `LENGTH(${srcColName})` : `${colPrefix.length}`
    sql = [
      'SELECT COALESCE(',
      `  MAX(CAST(NULLIF(REGEXP_REPLACE(SUBSTR(${col}, ${lenExpr} + 1), '[^0-9]', '', 'g'), '') AS INTEGER)),`,
      '  0',
      ') + 1 AS MAXNO',
      `FROM ${tbl}`,
      `WHERE ${col} LIKE '${prefixWithSep.replace(/'/g, "''")}%'`,
    ].join('\n')
  }
  try {
    const res = await queryData(appName, sql, {}, {}, { fieldname: '_autoGenSeq' })
    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
    const next = rows.length ? Number(rows[0]['maxno'] ?? rows[0]['MAXNO'] ?? 1) : 1
    return `${colPrefix}${fieldSep}${String(next).padStart(field.agNumLength ?? 0, '0')}`
  } catch (e) {
    console.warn('[AutoGenerate] error:', e)
    return null
  }
}


// ── Built-in expression helpers ──────────────────────────────────────────────
// Injected into every evalExpr scope so expressions like randomNo(20) work.
// ── Robust date → timestamp parser (handles ISO, dd/mm/yyyy, dd-mm-yyyy, Date) ─
/**
 * Resolve a fill target column value from a popup option object.
 * Prefers _plain_<col> (server-injected plain-text for PII fields) over the
 * display value which may be masked (e.g. "950*****08").
 * Falls back to direct key match or case-insensitive scan.
 */
export function resolveFillColVal(val: Record<string, any>, target: string): any {
  if (!val || typeof val !== 'object') return undefined
  // 1. Plain PII value takes priority (server injects _plain_<col> alongside masked display)
  const plainKey = `_plain_${target.toLowerCase()}`
  const plainEntry = Object.entries(val).find(([k]) => k.toLowerCase() === plainKey)
  if (plainEntry?.[1] !== undefined && plainEntry[1] !== null) return plainEntry[1]
  // 2. Exact key match
  if (target in val) return (val as any)[target]
  // 3. Case-insensitive match
  return Object.entries(val).find(([k]) => k.toLowerCase() === target.toLowerCase())?.[1]
}

// JS `new Date('01/06/2026')` reads month-first (US), which is wrong for the
// dd/mm/yyyy values used here — so parse explicitly before falling back.
function _toTs(v: any): number {
  if (v == null || v === '') return NaN
  if (v instanceof Date) return v.getTime()
  const s = String(v).trim()
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)      // yyyy-mm-dd / yyyy/mm/dd (ISO)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime()
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/)          // dd-mm-yyyy / dd/mm/yyyy
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]).getTime()
  return new Date(s).getTime()                                // fallback
}

/** :param* in a SQL = optional param — an empty value is allowed (sent as null). Lower-case names. */
/**
 * Which SQL column is a Select option's label (what the field shows after a pick).
 *  - Is Reference = false: the stored value itself (the Source Field column) — the field holds that text,
 *    so it must also show it (not the SQL's 2nd column, e.g. iono picked → iono shown, not stylenumber).
 *  - Is Reference: the 2nd column (value = id, label = name), as before.
 */
export function optLabelCol(field: any, cols: string[], valueCol: string): string {
  if (field && field.isReference !== true && valueCol) return valueCol
  return cols.length > 1 ? cols[1] : (cols[0] ?? '')
}

export function optionalSqlParams(sql?: string): Set<string> {
  return new Set([...String(sql ?? '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*/g)].map(m => m[1].toLowerCase()))
}
const _isOptP = (sql: string | undefined, p: string) => optionalSqlParams(sql).has(String(p).toLowerCase())

/** Local calendar date as YYYY-MM-DD. toISOString() gives the UTC date — in IST that is
 *  yesterday between 00:00 and 05:30, so a today() default saved the wrong date. */
export function localYmd(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

export const EXPR_BUILTINS: Record<string, any> = {
  randomNo(length: number = 15): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
  },
  padStart(num: number | string, length: number = 5, pad = '0'): string {
    return String(num).padStart(length, pad)
  },
  now(): string { return new Date().toISOString() },
  today(): string { return localYmd() },
  /** Parse a date of any common format to a timestamp (ms) for safe comparison.
   *  Use in validations: toDate(shipdate) < toDate(podate) ? 'msg' : true */
  toDate(v: any): number { return _toTs(v) },
  year(): number { return new Date().getFullYear() },
  month(): number { return new Date().getMonth() + 1 },
  upper(s: string): string { return String(s ?? '').toUpperCase() },
  lower(s: string): string { return String(s ?? '').toLowerCase() },

  // ── amountInWords(amount, currency?) — Indian number to words ─────────────
  // Usage in expr field: amountInWords(partyvalue)
  //                      amountInWords(partyvalue, 'USD')
  //                      amountInWords(partyvalue, voucherCurrency)
  amountInWords(amount: any, currency: any = 'INR'): string {
    const n = typeof amount === 'object' && amount !== null && 'value' in amount
      ? Number((amount as any).value) : Number(amount)
    if (isNaN(n) || amount == null || amount === '') return ''
    const ones = ['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine',
      'Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen']
    const tens = ['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety']
    function words(x: number): string {
      if (x === 0) return ''
      if (x < 20) return ones[x] + ' '
      if (x < 100) return tens[Math.floor(x/10)] + (x%10 ? '-' + ones[x%10] : '') + ' '
      if (x < 1000) return ones[Math.floor(x/100)] + ' Hundred ' + words(x%100)
      if (x < 100000) return words(Math.floor(x/1000)) + 'Thousand ' + words(x%1000)
      if (x < 10000000) return words(Math.floor(x/100000)) + 'Lakh ' + words(x%100000)
      return words(Math.floor(x/10000000)) + 'Crore ' + words(x%10000000)
    }
    const isNeg = n < 0
    const abs = Math.abs(Math.round(n * 100)) / 100
    const intPart = Math.floor(abs)
    const decPart = Math.round((abs - intPart) * 100)
    const curr = String(currency || 'INR').toUpperCase()
    const currMap: Record<string, [string, string]> = {
      INR: ['Rupees','Paise'], USD: ['Dollars','Cents'],
      EUR: ['Euros','Cents'],  GBP: ['Pounds','Pence'],
      AED: ['Dirhams','Fils'], SAR: ['Riyals','Halalas'],
    }
    const [major, minor] = currMap[curr] ?? ['Rupees','Paise']
    let result = (isNeg ? 'Minus ' : '') + (intPart === 0 ? 'Zero ' : words(intPart)) + major
    if (decPart > 0) result += ' and ' + words(decPart) + minor
    return (result + ' Only').replace(/\s+/g, ' ').trim()
  },

  // ── total(dcFieldValues) — sum all values of a DC field across rows ───────
  // Usage: total(dc2.dramount)
  // dc2.dramount returns an array of that field's values from all rows.
  total(values: any): number {
    if (Array.isArray(values)) {
      return parseFloat(values.reduce((s: number, v: any) => s + (Number(v) || 0), 0).toFixed(10))
    }
    return Number(values) || 0
  },

  // ── Date arithmetic helpers ───────────────────────────────────────────────
  // Used in expressions like: addToDate(addToMonth(startdate, 12), -1)
  // Accepts ISO date strings, Date objects, or null/undefined.

  /** Add N months to a date. Returns ISO date string (YYYY-MM-DD). */
  addToMonth(date: any, months: number): string | null {
    if (!date) return null
    const d = new Date(date)
    if (isNaN(d.getTime())) return null
    const result = new Date(d)
    const targetMonth = result.getMonth() + months
    result.setMonth(targetMonth)
    // Handle month overflow (e.g. Jan 31 + 1 month → Feb 28)
    // If day changed it means we overflowed — go back to last day of target month
    if (result.getMonth() !== ((targetMonth % 12) + 12) % 12) {
      result.setDate(0) // last day of previous month
    }
    return localYmd(result)
  },

  /** Add N days to a date. Returns ISO date string (YYYY-MM-DD). */
  addToDate(date: any, days: number): string | null {
    if (!date) return null
    const d = new Date(date)
    if (isNaN(d.getTime())) return null
    d.setDate(d.getDate() + days)
    return localYmd(d)
  },

  /** Add N years to a date. Returns ISO date string (YYYY-MM-DD). */
  addToYear(date: any, years: number): string | null {
    if (!date) return null
    const d = new Date(date)
    if (isNaN(d.getTime())) return null
    d.setFullYear(d.getFullYear() + years)
    return localYmd(d)
  },

  /** Get day of month from date (1-31). */
  dayOf(date: any): number | null {
    if (!date) return null
    const d = new Date(date)
    return isNaN(d.getTime()) ? null : d.getDate()
  },

  /** Get month from date (1-12). */
  monthOf(date: any): number | null {
    if (!date) return null
    const d = new Date(date)
    return isNaN(d.getTime()) ? null : d.getMonth() + 1
  },

  /** Get year from date (e.g. 2025). */
  yearOf(date: any): number | null {
    if (!date) return null
    const d = new Date(date)
    return isNaN(d.getTime()) ? null : d.getFullYear()
  },

  /** Format a date as a string.
   *  Supported tokens: YYYY, YY, MM, DD, Mon (Jan-Dec), Month (January-December)
   *  Examples:
   *    formatDate(today(), 'Mon/YYYY')    → 'Aug/2026'
   *    formatDate(today(), 'Month YYYY')  → 'August 2026'
   *    formatDate(today(), 'YYYY-MM-DD')  → '2026-08-01'
   */
  formatDate(date: any, pattern = 'YYYY-MM-DD'): string | null {
    if (!date) return null
    const d = new Date(date)
    if (isNaN(d.getTime())) return null
    const y   = String(d.getFullYear())
    const m   = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    const MONTHS_LONG  = ['January','February','March','April','May','June',
                          'July','August','September','October','November','December']
    const DAYS_SHORT   = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
    const DAYS_LONG    = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
    const mon   = MONTHS_SHORT[d.getMonth()]    // e.g. 'Aug'
    const month = MONTHS_LONG[d.getMonth()]     // e.g. 'August'
    const dy    = DAYS_SHORT[d.getDay()]        // e.g. 'Mon'
    const day_  = DAYS_LONG[d.getDay()]         // e.g. 'Monday'
    // Replace longest tokens first to avoid partial matches (Month before Mon, Day before Dy)
    return pattern
      .replace('Month', month)                  // Full month   e.g. 'August'
      .replace('Mon',   mon)                    // Short month  e.g. 'Aug'
      .replace('Day',   day_)                   // Full day     e.g. 'Monday'
      .replace('Dy',    dy)                     // Short day    e.g. 'Mon'
      .replace('YYYY',  y).replace('YY', y.slice(-2))
      .replace('MM',    m).replace('DD', day)
  },

  /** Difference in days between two dates (date2 - date1). Handles ISO,
   *  dd/mm/yyyy, dd-mm-yyyy and Date objects. */
  dateDiff(date1: any, date2: any): number | null {
    if (!date1 || !date2) return null
    const d1 = _toTs(date1), d2 = _toTs(date2)
    if (isNaN(d1) || isNaN(d2)) return null
    return Math.round((d2 - d1) / 86400000)
  },

  // ── Date-format shorthand helpers ─────────────────────────────────────────
  // Commonly used in AutoGenerate prefix expressions and SQL-expr fields.

  /** Returns MMYY string from a date. e.g. '0526' for May 2026.
   *  Usage: mmYY(docdate)  or  mmYY()  (uses today) */
  mmYY(date?: any): string {
    const d = date ? new Date(date) : new Date()
    if (isNaN(d.getTime())) return ''
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const yy = String(d.getFullYear()).slice(-2)
    return `${mm}${yy}`
  },

  /** Returns YYMM string from a date. e.g. '2605' for May 2026.
   *  Usage: yyMM(docdate)  or  yyMM() */
  yyMM(date?: any): string {
    const d = date ? new Date(date) : new Date()
    if (isNaN(d.getTime())) return ''
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const yy = String(d.getFullYear()).slice(-2)
    return `${yy}${mm}`
  },

  /** Returns MMYYYY string from a date. e.g. '052026' for May 2026.
   *  Usage: mmYYYY(docdate)  or  mmYYYY() */
  mmYYYY(date?: any): string {
    const d = date ? new Date(date) : new Date()
    if (isNaN(d.getTime())) return ''
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const yyyy = String(d.getFullYear())
    return `${mm}${yyyy}`
  },

  /** Concatenate any number of values into a string.
   *  Automatically unwraps reference objects {value, label} to their label.
   *  Usage: concat(prefix, padStart(seq, 4))  →  'INV0001'
   *         concat(scurrency, uom)            →  'INR KGS' */
  concat(...args: any[]): string {
    return args.map(a => {
      if (a === null || a === undefined) return ''
      // Unwrap reference object → use label (display text)
      if (typeof a === 'object' && !Array.isArray(a) && 'label' in a) return String(a.label ?? a.value ?? '')
      return String(a)
    }).join('')
  },

  /** roundTo(value, decimals) — round a number to N decimal places.
   *  Uses symmetric rounding (0.5 rounds away from zero).
   *  Usage: roundTo(selrate * taxper / 100, 2)  →  12.35  */
  roundTo(value: any, decimals = 2): number {
    const n = Number(value)
    if (isNaN(n)) return 0
    const factor = Math.pow(10, decimals)
    return Math.round((n + Number.EPSILON) * factor) / factor
  },

  /** toNum(value) — safely coerce any value to number (string "5.00" → 5).
   *  Unwraps option/field objects to their .value, strips thousands separators,
   *  and returns 0 for null/undefined/NaN/non-numeric. Never returns NaN.
   *  Usage: toNum(taxper)  →  5  */
  toNum(value: any): number {
    if (value && typeof value === 'object') {
      value = (value as any).value ?? (value as any).label ?? 0
    }
    const n = parseFloat(String(value).replace(/,/g, ''))
    return isNaN(n) ? 0 : n
  },

  /** timeDiffMins(startTime, endTime) — difference in minutes between two time values.
   *  Accepts HH:MM, HH:MM:SS, or any datetime/ISO string.
   *  Returns positive minutes even if endTime < startTime (overnight shift support).
   *  Returns 0 if either value is empty/invalid.
   *  Usage: timeDiffMins(astime, aetime)  →  480  (for 09:00 to 17:00) */
  timeDiffMins(start: any, end: any): number {
    if (!start || !end) return 0
    const toSecs = (v: any): number | null => {
      if (!v) return null
      const s = String(v).trim()
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
      if (m) return +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)
      const d = new Date(s)
      if (!isNaN(d.getTime())) return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()
      return null
    }
    const s = toSecs(start), e = toSecs(end)
    if (s === null || e === null) return 0
    let diff = e - s
    if (diff < 0) diff += 86400   // overnight
    return Math.floor(diff / 60)
  },

  /** timeDiffHours(startTime, endTime) — difference in hours (decimal) between two time values.
   *  Usage: timeDiffHours(astime, aetime)  →  8.5  (for 09:00 to 17:30) */
  timeDiffHours(start: any, end: any): number {
    if (!start || !end) return 0
    const toSecs = (v: any): number | null => {
      if (!v) return null
      const s = String(v).trim()
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
      if (m) return +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)
      const d = new Date(s)
      if (!isNaN(d.getTime())) return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()
      return null
    }
    const s = toSecs(start), e = toSecs(end)
    if (s === null || e === null) return 0
    let diff = e - s
    if (diff < 0) diff += 86400   // overnight
    return parseFloat((diff / 3600).toFixed(10))
  },

  /** timeDiffHHMM(startTime, endTime) — difference as H.MM format (e.g. 1.10 for 1hr 10min).
   *  NOT a decimal — minutes part is always 2 digits (00-59).
   *  Usage: timeDiffHHMM(astime, aetime)  →  1.10  (for 10:20 to 11:30) */
  timeDiffHHMM(start: any, end: any): number {
    if (!start || !end) return 0
    const toSecs = (v: any): number | null => {
      if (!v) return null
      const s = String(v).trim()
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
      if (m) return +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)
      const d = new Date(s)
      if (!isNaN(d.getTime())) return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()
      return null
    }
    const s = toSecs(start), e = toSecs(end)
    if (s === null || e === null) return 0
    let diff = e - s
    if (diff < 0) diff += 86400   // overnight
    const totalMins = Math.floor(diff / 60)
    const h = Math.floor(totalMins / 60)
    const m = totalMins % 60
    // Return as H.MM numeric — e.g. 1 hr 10 min → 1.10, 2 hr 05 min → 2.05
    return parseFloat(`${h}.${String(m).padStart(2, '0')}`)
  },

  /** timeDiffSecs(startTime, endTime) — difference in seconds between two time values.
   *  Usage: timeDiffSecs(astime, aetime)  →  28800  (for 09:00 to 17:00) */
  timeDiffSecs(start: any, end: any): number {
    if (!start || !end) return 0
    const toSecs = (v: any): number | null => {
      if (!v) return null
      const s = String(v).trim()
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
      if (m) return +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)
      const d = new Date(s)
      if (!isNaN(d.getTime())) return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()
      return null
    }
    const s = toSecs(start), e = toSecs(end)
    if (s === null || e === null) return 0
    let diff = e - s
    if (diff < 0) diff += 86400   // overnight
    return diff
  },

  /** express(formulae) — evaluate a formula string stored in a field at runtime.
   *  Used for tax rows where formulae = 'agross*(taxper/100)'.
   *  The expression engine patches express._scope with the current row's field
   *  values before each row is evaluated, so agross/taxper resolve correctly.
   *  Usage in taxamount field: agross > 0 ? express(formulae) : 0
   */
  express(formulaeStr: any): number {
    try {
      const raw = typeof formulaeStr === 'string' ? formulaeStr
        : (formulaeStr as any)?.label ?? (formulaeStr as any)?.value ?? String(formulaeStr ?? '')
      if (!raw || raw === 'null' || raw === 'undefined') return 0
      const scopeRef: Record<string, any> = (EXPR_BUILTINS as any).express._scope ?? {}
      const ctx: Record<string, any> = { ...EXPR_BUILTINS, ...scopeRef }
      const RESERVED = new Set(['value','name','length','arguments','eval','undefined','null','true','false',
        'this','return','typeof','instanceof','new','delete','in','of','void','throw','catch','finally',
        'class','super','import','export','default','static','yield','async','await','debugger','with'])
      const keys = Object.keys(ctx).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
      const vals = keys.map(k => ctx[k])
      // eslint-disable-next-line no-new-func
      const result = new Function(...keys, `"use strict"; try { return (${raw}) } catch(e) { return 0 }`)(...vals)
      const n = Number(result)
      if (isNaN(n)) return 0
      // Fix IEEE 754 float precision: 60.5*9/100 = 5.444999... → round to 10dp first
      // so downstream rounding (toFixed(2)) gets 5.445 → 5.45 correctly
      return parseFloat(n.toFixed(10))
    } catch {
      return 0
    }
  },
}
// express._scope is patched by the expression engine with the current row's
// field values before each row evaluation so the formula string sees live values.
;(EXPR_BUILTINS as any).express._scope = {}

// ── roundHalf ─────────────────────────────────────────────────────────────────
// Proper half-up rounding that avoids IEEE 754 float issues with toFixed().
// e.g. 5.445 → 5.45 (not 5.44 as toFixed gives due to float representation)
function roundHalf(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals)
  return Math.round((value + Number.EPSILON) * factor) / factor
}

// ── resolveCellLabel ──────────────────────────────────────────────────────────
// A grid cell holds {value,label} while the user is picking from a dropdown, but
// a record loaded from the database holds only the stored id. Expressions asking
// for 'label' must get the display text in both cases.
//
// On a read-only form the row never becomes active, so SmartField never mounts
// and a param-dependent Select (one whose SQL takes :binds) never loads its own
// options — svc.fieldOptions[fieldName] stays empty. The grid's own read-only
// cell renderer copes by falling through several caches; this walks the same
// chain so an expression and the grid always agree on the display text:
//   1. a sibling label key already flattened onto the row (_field / field_label)
//   2. the field's own loaded options
//   3. another row of the same grid that still holds a resolved {value,label}
//   4. any other field's options cache that knows this id
//   5. the primitive itself (list selects store the label as the value)
function resolveCellLabel(svc: any, row: any, fieldName: string, v: any, rows?: any[]): any {
  if (v === null || v === undefined || v === '') return v
  const target = String(v)

  // 1. Sibling label key already flattened onto the row
  for (const k of [`_${fieldName}`, `${fieldName}_label`, `${fieldName}label`]) {
    const sib = row?.[k]
    if (sib !== undefined && sib !== null && sib !== '' && String(sib) !== target) return sib
  }

  // 2. Loaded options for this field
  const own: any[] = svc?.fieldOptions?.[fieldName] ?? []
  const mine = own.find((o: any) => String(o?.value ?? '') === target)
  if (mine) return mine.label ?? mine.value ?? v

  // 3. Another row of this grid already has the option object for the same id
  if (Array.isArray(rows)) {
    for (const r of rows) {
      const cell = r?.[fieldName]
      if (cell && typeof cell === 'object' && 'value' in cell && String(cell.value) === target) {
        return (cell as any).label ?? v
      }
    }
  }

  // 4. Any other options cache that happens to know this id
  const all = svc?.fieldOptions ?? {}
  for (const key of Object.keys(all)) {
    if (key === fieldName) continue
    const cache = all[key]
    if (!Array.isArray(cache)) continue
    const found = cache.find((o: any) => String(o?.value ?? '') === target)
    if (found?.label) return found.label
  }

  // 5. Value is its own label (list select: 'Yes' / 'No')
  return v
}

// ── sanitizeExpr ──────────────────────────────────────────────────────────────
// Attempts to fix common expression mistakes from Oracle→JS migration:
//   "a ? b ? c"  → "a ? b : c"   (missing colon in ternary)
//   "a ? b"      → "a ? b : undefined"  (incomplete ternary)
// ── rewriteIfExpr ─────────────────────────────────────────────────────────────
// Converts Oracle-style if(cond, trueVal, falseVal) → (cond ? trueVal : falseVal).
// Handles nesting and quoted strings (commas/parens inside quotes are ignored).
export function rewriteIfExpr(expr: string): string {
  if (!expr || !/\bif\s*\(/.test(expr)) return expr
  const parseAt = (s: string, parenStart: number): { text: string; end: number } => {
    let depth = 0, i = parenStart
    const args: string[] = []
    let buf = ''
    for (; i < s.length; i++) {
      const ch = s[i]
      if (ch === "'" || ch === '"') {            // copy string literal verbatim
        const q = ch; buf += ch; i++
        while (i < s.length && s[i] !== q) { buf += s[i]; i++ }
        buf += s[i] ?? ''
      } else if (ch === '(') { depth++; if (depth > 1) buf += ch }
      else if (ch === ')') { depth--; if (depth === 0) { args.push(buf); i++; break } else buf += ch }
      else if (ch === ',' && depth === 1) { args.push(buf); buf = '' }
      else buf += ch
    }
    const parts = args.map(a => rewriteIfExpr(a.trim()))
    if (parts.length >= 3) return { text: `(${parts[0]} ? ${parts[1]} : ${parts[2]})`, end: i }
    if (parts.length === 2) return { text: `(${parts[0]} ? ${parts[1]} : undefined)`, end: i }
    return { text: `(${parts.join(',')})`, end: i }
  }
  let out = '', i = 0
  while (i < expr.length) {
    const m = expr.slice(i).match(/^if\s*\(/)
    const prevOk = i === 0 || !/[a-zA-Z0-9_$]/.test(expr[i - 1])
    if (m && prevOk) {
      const { text, end } = parseAt(expr, i + m[0].length - 1)
      out += text; i = end
    } else { out += expr[i]; i++ }
  }
  return out
}

/** Python-style words → JS: `a == 1 or b == 2` → `a == 1 || b == 2` (and / or / not; string literals untouched). */
function wordOperators(expr: string): string {
  return expr.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/).map((seg, i) => i % 2 ? seg : seg
    .replace(/(?<![.\w$])and(?![\w$:])/gi, '&&')
    .replace(/(?<![.\w$])or(?![\w$:])/gi, '||')
    .replace(/(?<![.\w$])not(?![\w$:])/gi, '!')).join('')
}

function sanitizeExpr(expr: string): string {
  if (!expr) return expr
  // `or` / `and` / `not` are not JavaScript — when the expression does not compile as it is, read them as || && !
  if (/\b(and|or|not)\b/i.test(expr)) {
    let ok = true
    // eslint-disable-next-line no-new-func
    try { new Function(`return (${expr})`) } catch { ok = false }
    if (!ok) expr = wordOperators(expr)
  }
  // Count ? vs : to detect unbalanced ternary
  const qCount = (expr.match(/\?(?![.:[])/g) ?? []).length
  const cCount = (expr.match(/(?<![?<>!]):/g) ?? []).length
  if (qCount > 0 && qCount > cCount) {
    // Replace sequences like "? x ? y" (two ? no :) with "? x : y"
    let fixed = expr
    // "cond ? val1 ? val2" → "cond ? val1 : val2"
    fixed = fixed.replace(/(\?[^?:]+)\?([^?:]+)$/, '$1: $2')
    // If still unbalanced, append ": undefined" for each missing colon
    const qc = (fixed.match(/\?(?![.:[])/g) ?? []).length
    const cc = (fixed.match(/(?<![?<>!]):/g) ?? []).length
    if (qc > cc) {
      fixed = fixed + ' : undefined'.repeat(qc - cc)
    }
    return fixed
  }
  return expr
}

export function evalExpr(expr: string, scope: Record<string, any>): any {
  if (!expr) return undefined
  try {
    const merged = { ...EXPR_BUILTINS, ...scope }
    const RESERVED = new Set(['value', 'name', 'length', 'arguments', 'eval', 'undefined', 'null', 'true', 'false', 'this', 'return', 'typeof', 'instanceof', 'new', 'delete', 'in', 'of', 'void', 'throw', 'catch', 'finally', 'class', 'super', 'import', 'export', 'default', 'static', 'yield', 'async', 'await', 'debugger', 'with'])
    const allKeys = Object.keys(merged)
    const keys = allKeys.filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
    const vals = keys.map(k => merged[k])
    const safe = sanitizeExpr(expr)
    // eslint-disable-next-line no-new-func
    return new Function(...keys, `"use strict"; try { return (${safe}) } catch(e) { return undefined }`)(...vals)
  } catch {
    return undefined
  }
}

// ── Validation helpers (shared by save-time + reactive validation) ───────────
// Evaluates a validation expression. Returns null when valid (expr === true),
// the expression's string result, or 'Validation failed' otherwise. if(a,b,c)
// is rewritten to a ternary first.
function evalValidationExpr(expr: string, scope: Record<string, any>): string | null {
  try {
    const merged = { ...EXPR_BUILTINS, ...scope }
    const RESERVED = new Set(['value', 'name', 'length', 'arguments', 'eval', 'undefined', 'null', 'true', 'false', 'this', 'return', 'typeof', 'instanceof', 'new', 'delete', 'in', 'of', 'void', 'throw', 'catch', 'finally', 'class', 'super', 'import', 'export', 'default', 'static', 'yield', 'async', 'await', 'debugger', 'with'])
    const keys = Object.keys(merged).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
    const vals = keys.map(k => merged[k])
    const safe = sanitizeExpr(rewriteIfExpr(expr))
    // eslint-disable-next-line no-new-func
    const result = new Function(...keys, `"use strict"; return (${safe})`)(...vals)
    if (result === true) return null
    return typeof result === 'string' ? result : 'Validation failed'
  } catch (e: any) {
    console.warn('[validation] expression error:', expr, e?.message ?? e)
    return null
  }
}

// Runs one validator (pattern → whitespace → min/max → expression). Returns the
// error message (validator.message overrides the expr result) or null if valid.
function runValidator(v: any, value: any, scope: Record<string, any>, appVars?: Record<string, any>): string | null {
  const resolveMsg = (msg: string): string => {
    if (!msg || !msg.includes('{')) return msg
    return msg.replace(/\{([^}]+)\}/g, (_: string, k: string) =>
      appVars?.[k] != null ? String(appVars[k]) : (scope[k] != null ? String(scope[k]) : `{${k}}`)
    )
  }
  const numVal = (() => { const n = parseFloat(String(value ?? '').replace(/,/g, '')); return isNaN(n) ? null : n })()
  if (v.pattern && value != null && value !== '') {
    try { if (!new RegExp(v.pattern).test(String(value))) return resolveMsg(v.message || 'Invalid format') } catch { /* bad regex → skip */ }
  }
  if (v.whiteSpace && typeof value === 'string' && value !== value.trim()) {
    return resolveMsg(v.message || 'Leading/trailing spaces not allowed')
  }
  const cmp = numVal != null ? numVal : (value != null && value !== '' ? String(value).length : null)
  if (v.minimum !== undefined && v.minimum !== null && String(v.minimum) !== '') {
    const mn = parseFloat(String(v.minimum))
    if (!isNaN(mn) && cmp != null && cmp < mn) return resolveMsg(v.message || `Minimum ${v.minimum}`)
  }
  if (v.maximum !== undefined && v.maximum !== null && String(v.maximum) !== '') {
    const mx = parseFloat(String(v.maximum))
    if (!isNaN(mx) && cmp != null && cmp > mx) return resolveMsg(v.message || `Maximum ${v.maximum}`)
  }
  if (v.expression && String(v.expression).trim()) {
    const err = evalValidationExpr(String(v.expression), scope)
    if (err) return resolveMsg(v.message || err)
  }
  return null
}

// ── Run a lifecycle event / user function body ────────────────────────────────
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor

function runEvent(fnBody: string, scope: Record<string, any>): any {
  if (!fnBody?.trim()) return
  try {
    const RESERVED = new Set(['value', 'name', 'length', 'arguments', 'eval', 'undefined', 'null', 'true', 'false', 'this', 'return', 'typeof', 'instanceof', 'new', 'delete', 'in', 'of', 'void', 'throw', 'catch', 'finally', 'class', 'super', 'import', 'export', 'default', 'static', 'yield', 'async', 'await', 'debugger', 'with'])
    const merged = { ...EXPR_BUILTINS, ...scope }
    const allKeys = Object.keys(merged)
    const safeKeys = allKeys.filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !RESERVED.has(k))
    const vals = safeKeys.map(k => merged[k])
    // Use AsyncFunction so await works inside scripts (e.g. await runDDL(...))
    // eslint-disable-next-line no-new-func
    return new AsyncFunction(...safeKeys, `"use strict";\n${fnBody}`)(...vals)
  } catch (e) {
    console.warn('[FormService] event error', e)
  }
}

// ── Action event value map (mirrors ActionPanel ACTION_EVENTS) ────────────────
// These integer values are stored on each action in schema.action[].event
const ACTION_EVENT = {
  OnFormInit: 0,
  OnFormOpen: 1,
  OnBeforeDataLoad: 2,
  OnDataLoad: 3,
  OnBeforeDelete: 4,
  OnAfterDelete: 5,
  OnBeforeSave: 6,
  OnAfterSave: 7,
  OnFormClose: 8,
  OnFieldEnter: 9,
  OnFieldValueChange: 10,
  OnFieldExit: 11,
  OnClick: 12,
  OnParameterChange: 13,
  OnRowEnter: 14,
  OnRowExit: 15,
  OnRowDelete: 16,
  OnRowChange: 17,
  OnRowAdd: 18,
  OnRowMouseEnter: 19,
  OnRowMouseLeave: 20,
  OnFieldAction: 21,
  OnFieldInit: 22,
  OnFieldUserValueChange: 23,
  OnQRScan: 24,
  OnOptionAfterLoad: 25,  // fired after a Select field's options finish loading
  OnBeforeCancel: 26,     // Cancel button — return false / setError to stop the cancel
  OnAfterCancel: 27,      // after the record (and what it posted) is cancelled
} as const

// ── runActionCommand ──────────────────────────────────────────────────────────
// Executes a single ActionCommand node recursively.
// Supported types: expression (Script), if/elseif/else, sql, message, value,
//                  field, form, var, import.
// Returns false to signal that execution should stop (e.g. confirm cancelled).
async function runActionCommand(
  cmd: any,
  scope: Record<string, any>,
  svc: any,
): Promise<boolean> {
  if (!cmd) return true
  switch (cmd.type) {
    case 'expression': {
      if (cmd.expression?.trim()) {
        const result = await runEvent(cmd.expression, scope)
        // Allow scripts to cancel the action chain (e.g. OnBeforeSave) by
        // returning false explicitly:  `return false` or `return cancelSave()`
        if (result === false) return false
      }
      break
    }
    case 'sql': {
      // SQL commands in action context execute against the app via queryData (fire-and-forget)
      if (cmd.sql?.trim()) {
        queryData(svc.appName, cmd.sql, scope).catch(e =>
          console.warn('[Action SQL]', e)
        )
      }
      break
    }
    case 'api': {
      // HTTP call (mirrors the Report API command). URL + body support
      // {field} token substitution and ${expr} JS template literals, resolved
      // from the form's variables + current field values + action scope. The
      // parsed JSON response is stored into the named result variable so later
      // commands/expressions can read it (via the variable name).
      try {
        const method  = (cmd.apiMethod ?? 'GET').toUpperCase()
        const bodyRaw = cmd.apiBody?.trim() ?? ''
        const resVar  = cmd.apiResultVar?.trim()

        // Resolution context — primitive field values (svc.values) win over the
        // raw scope so {field}/${field} interpolate real values, not proxies.
        const apiCtx: Record<string, any> = {
          ...(scope ?? {}),
          ...(svc.appVars ?? {}),
          ...(svc.values ?? {}),
          JSON,
        }
        const resolveTpl = (raw: string): string => {
          if (!raw) return raw
          // {field} tokens → raw value (author quotes strings in JSON bodies)
          let out = raw.replace(/\{(\w+)\}/g, (_m: string, k: string) =>
            apiCtx[k] !== undefined ? String(apiCtx[k]) : `{${k}}`)
          // ${expr} JS template literal (supports ${JSON.stringify(x)} etc.)
          try {
            const keys = Object.keys(apiCtx).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
            const vals = keys.map(k => apiCtx[k])
            // eslint-disable-next-line no-new-func
            out = new Function(...keys, `return \`${out.replace(/`/g, '\\`')}\``)(...vals)
          } catch {
            out = out.replace(/\$\{(\w+)\}/g, (_m: string, k: string) =>
              apiCtx[k] !== undefined ? String(apiCtx[k]) : '')
          }
          return out
        }

        const url = resolveTpl(cmd.apiUrl?.trim() ?? '')
        if (!url) break

        const resolvedBody = method !== 'GET' ? resolveTpl(bodyRaw) : ''
        const fetchOpts: RequestInit = { method }
        if (method !== 'GET' && resolvedBody) {
          fetchOpts.headers = { 'Content-Type': 'application/json' }
          fetchOpts.body = resolvedBody
        }
        const res  = await fetch(url, fetchOpts)
        const data = await res.json().catch(() => null)
        if (resVar) {
          ;(svc.appVars as any)[resVar] = data
          scope[resVar] = data
        }
      } catch (e: any) {
        console.warn('[Action API]', e?.message ?? e)
      }
      break
    }
    case 'plugin': {
      // Call a server plugin: POST /api/plugins/{app}/{id}/execute { action, param }.
      // `pluginParam` is a JSON template supporting {field} token substitution and
      // ${expr} JS template literals (resolved from variables + current field values
      // + action scope, like the api command). The parsed plugin result is stored
      // into `pluginResultVar` so later commands/expressions can read it.
      try {
        const id     = cmd.pluginId?.trim() ?? ''
        const action = cmd.pluginAction?.trim() ?? ''
        const resVar = cmd.pluginResultVar?.trim()
        const app    = cmd.pluginApp?.trim() || svc.appName
        if (!id || !action) break

        const pCtx: Record<string, any> = {
          ...(scope ?? {}),
          ...(svc.appVars ?? {}),
          ...(svc.values ?? {}),
          JSON,
        }
        const resolveTpl = (raw: string): string => {
          if (!raw) return raw
          let out = raw.replace(/\{(\w+)\}/g, (_m: string, k: string) =>
            pCtx[k] !== undefined ? String(pCtx[k]) : `{${k}}`)
          try {
            const keys = Object.keys(pCtx).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
            const vals = keys.map(k => pCtx[k])
            // eslint-disable-next-line no-new-func
            out = new Function(...keys, `return \`${out.replace(/`/g, '\\`')}\``)(...vals)
          } catch {
            out = out.replace(/\$\{(\w+)\}/g, (_m: string, k: string) =>
              pCtx[k] !== undefined ? String(pCtx[k]) : '')
          }
          return out
        }

        let param: any = {}
        const rawParam = cmd.pluginParam?.trim() ?? ''
        if (rawParam) {
          const resolved = resolveTpl(rawParam)
          try { param = JSON.parse(resolved) }
          catch (e) { console.warn('[Action Plugin] param is not valid JSON:', resolved); break }
        }

        const res  = await apiInstance.post(`/api/plugins/${app}/${encodeURIComponent(id)}/execute`, { action, param })
        const data = res.data
        if (resVar) {
          ;(svc.appVars as any)[resVar] = data
          scope[resVar] = data
        }
      } catch (e: any) {
        console.warn('[Action Plugin]', e?.message ?? e)
      }
      break
    }
    case 'post': {
      // Report-style post: take a source array (a variable holding rows, e.g. an
      // api result) and POST each mapped row to a target screen's save endpoint.
      // If no source variable is given, posts the current form's values as one row.
      const screen = cmd.postScreen?.trim() ?? ''
      const resVar = cmd.postResultVar?.trim()
      const errVar = cmd.postErrorVar?.trim()
      if (!screen) break
      try {
        const targetApp = svc.appName   // post into the current application
        const mapFields: any[] = cmd.postMapFields ?? []
        const batchSize = Math.max(1, Number(cmd.postBatchSize) || 10)

        // Load the target screen schema once → header expression fields + defaults,
        // so computed fields (e.g. custdup = phno+'-'+active) aren't posted as null.
        let exprFields: any[] = []
        let defaults: Record<string, any> = {}
        let headerNames: string[] = []
        try {
          const sres = await apiInstance.get(`/api/app-users/${targetApp}/forms/${screen}`)
          const tschema = sres.data?.data ?? sres.data ?? {}
          const headerFields = (tschema.documents ?? [])
            .filter((d: any) => !d.asGrid && !d.asPopGrid)
            .flatMap((d: any) => d.fields ?? [])
          headerNames = headerFields.map((f: any) => f.name).filter(Boolean)
          exprFields = headerFields.filter((f: any) => (f.exprMode === 'expr' && f.expression || f.exprMode === 'amountinwords') && f.name)
          for (const f of headerFields) {
            if (f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '')
              defaults[f.name] = f.defaultValue
          }
        } catch { /* proceed without schema — expr fields won't be computed */ }

        // Resolution context for {token} templates in literal map values
        const ctx: Record<string, any> = { ...(scope ?? {}), ...(svc.appVars ?? {}), ...(svc.values ?? {}) }

        // Determine the row set
        const sourceVar = cmd.postSourceVar?.trim()
        const srcVal = sourceVar ? (scope?.[sourceVar] ?? (svc.appVars as any)?.[sourceVar]) : undefined
        let rowSet: any[]
        if (Array.isArray(srcVal)) rowSet = srcVal
        else if (srcVal && typeof srcVal === 'object') rowSet = [srcVal]
        else rowSet = [{ ...(svc.values ?? {}) }]   // no source → current form values

        const buildData = (srcRow: any): Record<string, any> => {
          const data: Record<string, any> = { ...defaults }   // seed target defaults
          for (const mf of mapFields) {
            if (!mf.lpname) continue
            if (mf.lcol && srcRow?.[mf.lcol] !== undefined) {
              data[mf.lpname] = srcRow[mf.lcol]
            } else {
              const lit = String(mf.lvalue ?? '')
              // Support two syntaxes in literal/default values:
              // 1. {varname}         — simple variable substitution (original)
              // 2. {expression}      — JS expression evaluated against ctx+srcRow
              //    e.g. {tdscontrol === false ? 'Advance' : null}
              //    e.g. {voucher_number + 'Advance'}
              // If the content between {} is a simple word (\w+), use fast path.
              // Otherwise evaluate as a JS expression with full form/row context.
              const exprCtx = { ...ctx, ...(srcRow ?? {}) }
              if (/^\{[\w]+\}$/.test(lit)) {
                // Simple token — fast path
                const k = lit.slice(1, -1)
                const v = exprCtx[k]
                data[mf.lpname] = v !== undefined && v !== null ? String(v) : lit
              } else {
                const resolved = lit.replace(/\{([^}]+)\}/g, (_m: string, expr: string) => {
                  const trimmed = expr.trim()
                  if (/^\w+$/.test(trimmed)) {
                    const v = exprCtx[trimmed]
                    return v !== undefined && v !== null ? String(v) : `{${trimmed}}`
                  }
                  try {
                    const keys = Object.keys(exprCtx).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
                    const vals = keys.map(k => exprCtx[k])
                    // eslint-disable-next-line no-new-func
                    const result = new Function(...keys, `"use strict"; return (${trimmed})`)(...vals)
                    return result !== undefined && result !== null ? String(result) : ''
                  } catch { return `{${trimmed}}` }
                })
                data[mf.lpname] = (lit.startsWith('{') && lit.endsWith('}') && lit.indexOf('{', 1) === -1 && resolved === '')
                  ? null
                  : resolved
              }
            }
          }
          // Compute target expression fields (e.g. custdup = phno+'-'+active) so
          // they aren't posted as null. Seed every header field name (null) so
          // references to unmapped/undefaulted fields don't throw a ReferenceError.
          // evalExpr merges EXPR_BUILTINS internally.
          if (exprFields.length) {
            const exprScope: Record<string, any> = {}
            for (const n of headerNames) exprScope[n] = null
            Object.assign(exprScope, ctx, data)
            for (const ef of exprFields) {
              // amountinwords — always recompute from source field
              if (ef.exprMode === 'amountinwords') {
                const srcRaw = data[ef.expression || ''] ?? null
                const num = typeof srcRaw === 'object' && srcRaw !== null && 'value' in srcRaw
                  ? Number((srcRaw as any).value) : Number(srcRaw)
                const currency = ef.amountCurrency || 'INR'
                data[ef.name] = isNaN(num) ? '' : amountInWords(num, currency)
                continue
              }
              const cur = data[ef.name]
              if (cur !== undefined && cur !== null && cur !== '') continue
              try {
                const v = evalExpr(ef.expression, exprScope)
                if (v !== undefined && v !== null) { data[ef.name] = v; exprScope[ef.name] = v }
              } catch { /* skip on error */ }
            }
          }
          return data
        }

        const results: any[] = []
        const errors: any[] = []
        for (let i = 0; i < rowSet.length; i += batchSize) {
          const batch = rowSet.slice(i, i + batchSize)
          await Promise.all(batch.map(async (srcRow, j) => {
            const idx = i + j
            try {
              const payload = { data: buildData(srcRow), mddata: [] }
              const res = await apiInstance.post(`/api/app-users/${targetApp}/form/${screen}`, payload)
              if (res.data?.status === false) {
                errors.push({ row: idx, error: res.data?.error?.errMessage ?? 'Post failed' })
              } else {
                results.push({ row: idx, recid: res.data?.data?.id ?? res.data?.data?.recid ?? null })
              }
            } catch (e: any) {
              errors.push({ row: idx, error: e?.message ?? String(e) })
            }
          }))
        }

        if (resVar) { (svc.appVars as any)[resVar] = results; scope[resVar] = results }
        if (errVar) { (svc.appVars as any)[errVar] = errors;  scope[errVar] = errors }
      } catch (e: any) {
        console.warn('[Action Post]', e?.message ?? e)
      }
      break
    }
    case 'print': {
      // Print command (css-dev Action designer): Visual design or FastReport .frx
      const c: any = cmd
      svc.printTarget(c.printName ?? '', c.printType ?? 'auto', c.printMode ?? 'preview')
      break
    }
    case 'closePopup': {
      // Closes SubGridDialog + screen popup + script popup
      const subFn = (svc as any)._closePopupFn
      if (typeof subFn === 'function') subFn()
      window.dispatchEvent(new CustomEvent('css:closePopup'))
      break
    }
    case 'message': {
      const msgText = cmd.message ?? ''
      const pos = (cmd as any).messagePosition ?? 'top-right'
      if (cmd.messageType === 'confirm') {
        const ok = window.confirm(msgText)
        if (!ok) return false
      } else if (cmd.messageType === 'error') {
        toast.error(msgText, { duration: 4000, position: pos })
      } else if (cmd.messageType === 'warning') {
        toast(msgText, { duration: 4000, position: pos, icon: '⚠️', style: { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' } })
      } else if (cmd.messageType === 'info') {
        toast(msgText, { duration: 3000, position: pos, icon: 'ℹ️', style: { background: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' } })
      } else {
        toast.success(msgText, { duration: 3000, position: pos })
      }
      break
    }
    case 'value': {
      if (cmd.fieldname) svc.setFieldValue(cmd.fieldname, evalExpr(cmd.value ?? '', scope))
      break
    }
    case 'field': {
      // field visibility / readonly / color overrides
      for (const item of cmd.fields ?? []) {
        if (item.hidden !== undefined) svc._setFieldHidden(item.fieldname, item.hidden)
        if (item.readonly !== undefined) svc._setFieldReadonly(item.fieldname, item.readonly)
        if (item.color) svc._setFieldColor(item.fieldname, item.color)
        if (item.caption) svc._setFieldCaption(item.fieldname, item.caption)
      }
      break
    }
    case 'form': {
      if (cmd.readonly !== undefined) svc.setReadOnly(cmd.readonly)
      // Handle DC-level state changes: dcstate 'hidden' | 'readonly' | 'none'
      for (const doc of cmd.documents ?? []) {
        if (!doc.dcname) continue
        const hidden   = doc.dcstate === 'hidden'
        const readonly = doc.dcstate === 'readonly'
        svc.dcOverrides = {
          ...svc.dcOverrides,
          [doc.dcname]: {
            ...(svc.dcOverrides[doc.dcname] ?? {}),
            hidden,
            readonly: doc.dcstate === 'none' ? false : readonly,
          }
        }
      }
      if ((cmd.documents ?? []).length) svc.notify()
      break
    }
    case 'var': {
      if (cmd.varName) {
        const val = cmd.valueType === 'expression'
          ? evalExpr(cmd.varValue ?? '', scope)
          : cmd.varValue
          ; (svc.appVars as any)[cmd.varName] = val
        scope[cmd.varName] = val
      }
      break
    }
    case 'import': {
      // ── Excel/CSV Import ────────────────────────────────────────────────────
      // Opens a file picker, reads the file with SheetJS, groups rows by
      // importGroupField, then saves each group as a new form record.
      await new Promise<void>((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = cmd.importFileType === 'csv'
          ? '.csv,text/csv'
          : '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        input.onchange = async (e: Event) => {
          const file = (e.target as HTMLInputElement).files?.[0]
          if (!file) { resolve(); return }

          try {
            // Dynamically import SheetJS
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const XLSX: any = await import('xlsx')
            const buf  = await file.arrayBuffer()
            const wb   = XLSX.read(buf, { type: 'array' })
            const ws   = wb.Sheets[wb.SheetNames[0]]
            const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
            if (!rows.length) { alert('Excel file is empty.'); resolve(); return }

            // Skip header row if importSkipHeader is true (default=true for backward compat).
            // Set importSkipHeader=false in designer when Excel has NO header row — data starts row 1.
            const _skipHeader = cmd.importSkipHeader !== false  // default true
            const dataRows = (_skipHeader ? rows.slice(1) : rows).filter((r: any[]) => r.some((c: any) => c !== '' && c !== null))


            // importFields: [{ fieldname }] in column order
            const fieldMap: string[] = (cmd.importFields ?? []).map((mf: any) => mf.fieldname ?? '')

            // Identify which fieldMap entries belong to header DC vs grid DCs
            // Using schema to determine dcname per field
            const allSchemaFields: any[] = (svc.schema?.tables ?? svc.schema?.documents ?? [])
              .flatMap((t: any) => t.fields ?? [])

            const getFieldDC = (fname: string): string => {
              const f = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname?.toLowerCase())
              return f?.dcname ?? 'dc1'
            }
            const getFieldIsGrid = (fname: string): boolean => {
              const f = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname?.toLowerCase())
              const tbl = f?.tableName
              const doc = (svc.schema?.tables ?? svc.schema?.documents ?? [])
                .find((t: any) => t.tableName === tbl || t.name === f?.dcname)
              return !!doc?.isGrid || !!doc?.asGrid
            }

            // ── Pre-load Select field options for all mapped fields ────────────
            // This ensures we can match display labels to IDs during import
            // without waiting for async option loading per record
            const importSelectOpts: Record<string, any[]> = {}
            await Promise.all(
              fieldMap
                .filter((fname: string) => !!fname)
                .map(async (fname: string) => {
                  const fs = allSchemaFields.find((sf: any) =>
                    sf.name?.toLowerCase() === fname.toLowerCase()
                  )
                  if (!fs) return
                  const isSelect = fs.modeOfEntry === 'Select'
                  if (!isSelect || !fs.sql?.sql?.trim()) return
                  // Already loaded in fieldOptions?
                  if (svc.fieldOptions[fname]?.length) {
                    importSelectOpts[fname] = svc.fieldOptions[fname]
                    return
                  }
                  try {
                    const qd = queryData
                    const res = await qd(svc.appName, fs.sql.sql, {})
                    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                    const srcField = fs.sql.sourceField?.toUpperCase() ?? ''
                    const fields: string[] = (fs.sql.fields ?? []).map((f: string) => f.toUpperCase())
                    const displayIdx = fields.findIndex((f: string) => f !== srcField) ?? 1
                    const opts = rows.map((r: any) => {
                      const keys = Object.keys(r)
                      const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
                      const lblKey = keys[displayIdx] ?? keys[1] ?? keys[0]
                      // Spread ALL columns so Fill fields can find fillTarget values (e.g. TOTPER)
                      const extra: Record<string, any> = {}
                      keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
                      return { value: r[valKey], label: r[lblKey], ...extra }
                    })
                    importSelectOpts[fname] = opts
                    svc.fieldOptions = { ...svc.fieldOptions, [fname]: opts }
                  } catch { /* skip if load fails */ }
                })
            )

            /**
             * Match a sheet value to an option. Exact first — on the id, then on
             * the label ignoring case and surrounding spaces. Only if that finds
             * nothing does it loosen, and only to a candidate that is UNIQUE:
             * a sheet saying "IGST 5%" against a single option called
             * "IGST 5% Input" is clearly that one, while two options starting
             * the same way are left unmatched rather than guessed at.
             */
            const matchOption = (opts: any[], raw: string): { hit: any; how: string } => {
              const want = raw.trim().toLowerCase()
              const lbl = (o: any) => String(o?.label ?? '').trim().toLowerCase()
              let m = opts.find((o: any) => String(o?.value) === raw.trim())
              if (m) return { hit: m, how: 'exact' }
              m = opts.find((o: any) => lbl(o) === want)
              if (m) return { hit: m, how: 'exact' }
              if (!want) return { hit: null, how: '' }
              const starts = opts.filter((o: any) => lbl(o).startsWith(want))
              if (starts.length === 1) return { hit: starts[0], how: 'prefix' }
              const holds = opts.filter((o: any) => lbl(o).includes(want))
              if (holds.length === 1) return { hit: holds[0], how: 'contains' }
              return { hit: null, how: '' }
            }
            // Helper: resolve a Select value (label → option object)
            // For parameterized selects (e.g. natofpay needs :ratetype, :tds),
            // fetch options on-demand using current form values as params.
            const resolveSelectVal = (fname: string, rawVal: string): any => {
              const opts = importSelectOpts[fname] ?? svc.fieldOptions[fname] ?? []
              return matchOption(opts, rawVal).hit ?? rawVal
            }

            // Async version: fetches options with current form values for parameterized selects
            const resolveSelectValAsync = async (fname: string, rawVal: string): Promise<any> => {
              const fs = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname.toLowerCase())
              if (!fs?.sql?.sql?.trim()) return resolveSelectVal(fname, rawVal)
              const sqlParams: string[] = (fs.sql.params ?? [])
              // Only re-fetch if field has params (otherwise use pre-loaded opts)
              if (sqlParams.length === 0) return resolveSelectVal(fname, rawVal)
              // Build params from current form values
              const currentVals: Record<string, any> = {}
              sqlParams.forEach((p: string) => {
                const v = (svc.values as any)[p]
                if (v && typeof v === 'object' && 'value' in v) {
                  // For params in SVR-type selects, the SQL compares against the display label
                  // (e.g. C.RATETYPE=:ratetype compares against 'CONTRACTORS-P', not the FK id)
                  // Use label first; fall back to value if no label
                  currentVals[p] = v.label ?? v.value ?? null
                } else if (v === true) currentVals[p] = 'Yes'
                else if (v === false) currentVals[p] = 'No'
                else currentVals[p] = v ?? null
              })
              try {
                const qd = queryData
                const res = await qd(svc.appName, fs.sql.sql, currentVals)
                const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                const srcField = fs.sql.sourceField?.toUpperCase() ?? ''
                const fields: string[] = (fs.sql.fields ?? []).map((f: string) => f.toUpperCase())
                const displayIdx = fields.findIndex((f: string) => f !== srcField) ?? 1
                const opts = rows.map((r: any) => {
                  const keys = Object.keys(r)
                  const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
                  const lblKey = keys[displayIdx] ?? keys[1] ?? keys[0]
                  const extra: Record<string, any> = {}
                  keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
                  return { value: r[valKey], label: r[lblKey], ...extra }
                })
                const found = opts.find((o: any) =>
                  String(o.value) === rawVal ||
                  String(o.label ?? '').toLowerCase() === rawVal.toLowerCase()
                )
                return found ?? rawVal
              } catch { return rawVal }
            }
            /**
             * Load the options of a GRID Select that takes parameters, using the
             * record's current header values, and cache them for resolveSelectVal.
             *
             * The bulk pre-load above runs every Select's SQL with no parameters
             * at all; a grid lookup like Ledger Name (`:company`, `:recid`,
             * `:comp_led_flag`) then returns nothing, resolveSelectVal falls back
             * to the raw label, and the row saves a plain string where the table
             * wants an id — a NOT NULL error on the reference column. Header
             * Selects are already handled by the paramSelects pass, which skips
             * grid fields.
             */
            /** Build the option list for a Select from a result set. */
            const optsFromRows = (fs: any, rows: any[]) => {
              const srcField = fs.sql.sourceField?.toUpperCase() ?? ''
              const fields: string[] = (fs.sql.fields ?? []).map((f: string) => f.toUpperCase())
              const displayIdx = fields.findIndex((f: string) => f !== srcField) ?? 1
              return rows.map((r: any) => {
                const keys = Object.keys(r)
                const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
                const lblKey = keys[displayIdx] ?? keys[1] ?? keys[0]
                const extra: Record<string, any> = {}
                keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
                return { value: r[valKey], label: r[lblKey], ...extra }
              })
            }
            /** A cell as a query parameter: option object → its label, else as-is. */
            const paramOf = (v: any) =>
              v && typeof v === 'object' && !Array.isArray(v)
                ? (v.label ?? v.value ?? null)
                : (v === true ? 'Yes' : v === false ? 'No' : (v ?? null))
            /** Options keyed by `${field}|${paramSignature}` — one query per distinct combination. */
            const rowOptsCache: Record<string, any[]> = {}

            const loadGridSelectOpts = async (fs: any): Promise<void> => {
              if (!fs?.sql?.sql?.trim()) return
              const sqlParams: string[] = fs.sql.params ?? []
              if (!sqlParams.length) return                      // the bulk pre-load covered it
              const currentVals: Record<string, any> = {}
              sqlParams.forEach((pn: string) => {
                const v = (svc.values as any)[pn]
                if (v && typeof v === 'object' && 'value' in v) currentVals[pn] = v.label ?? v.value ?? null
                else if (v === true) currentVals[pn] = 'Yes'
                else if (v === false) currentVals[pn] = 'No'
                else currentVals[pn] = v ?? null
              })
              try {
                const res = await queryData(svc.appName, fs.sql.sql, currentVals, undefined, fieldSqlRef(svc.schema?.name, fs))
                const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                if (!rows.length) return                         // keep whatever was there
                const srcField = fs.sql.sourceField?.toUpperCase() ?? ''
                const fields: string[] = (fs.sql.fields ?? []).map((f: string) => f.toUpperCase())
                const displayIdx = fields.findIndex((f: string) => f !== srcField) ?? 1
                importSelectOpts[fs.name] = rows.map((r: any) => {
                  const keys = Object.keys(r)
                  const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
                  const lblKey = keys[displayIdx] ?? keys[1] ?? keys[0]
                  const extra: Record<string, any> = {}
                  keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
                  return { value: r[valKey], label: r[lblKey], ...extra }
                })
              } catch { /* leave the row to fail with a clear message */ }
            }

            // ── Extract embedded images from xlsx ZIP ─────────────────────────
            // xlsx files are ZIP archives. Images are in xl/media/imageN.{png,jpg}
            // Drawing positions are in xl/drawings/drawing1.xml mapping image→cell(row,col)
            // We load JSZip on-demand and extract: rowIndex → base64DataUrl
            const imageFieldIdxs = fieldMap
              .map((fn, i) => ({ fn, i }))
              .filter(({ fn }) => {
                const fs = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fn.toLowerCase())
                return fs?.modeOfEntry === 'Image' || fs?.imgUpload || fs?.camera
              })

            // rowImageMap[excelDataRowIdx][fieldname] = base64DataUrl
            const rowImageMap: Record<number, Record<string, string>> = {}

            if (imageFieldIdxs.length > 0) {
              try {
                // Load JSZip from CDN on-demand
                if (!(window as any).JSZip) {
                  await new Promise<void>((res, rej) => {
                    const s = document.createElement('script')
                    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'
                    s.onload = () => res(); s.onerror = () => rej(new Error('JSZip load failed'))
                    document.head.appendChild(s)
                  })
                }
                const JSZip = (window as any).JSZip
                const zip = await JSZip.loadAsync(buf)

                // Extract all media images → name → base64DataUrl
                const mediaImages: Record<string, string> = {}
                const mediaFiles = Object.keys(zip.files).filter(f => f.startsWith('xl/media/'))
                await Promise.all(mediaFiles.map(async (mf) => {
                  const ext = mf.split('.').pop()?.toLowerCase() ?? 'png'
                  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
                  const b64 = await zip.files[mf].async('base64')
                  mediaImages[mf] = `data:${mime};base64,${b64}`
                }))

                // Parse drawing XML to get image → cell anchor (row, col)
                // Drawing files: xl/drawings/drawing1.xml, drawing2.xml ...
                const drawingFiles = Object.keys(zip.files).filter(f =>
                  f.match(/xl\/drawings\/drawing\d+\.xml$/)
                )

                for (const df of drawingFiles) {
                  const xml = await zip.files[df].async('string')
                  const parser = new DOMParser()
                  const doc = parser.parseFromString(xml, 'application/xml')

                  // Two anchor types: twoCellAnchor and oneCellAnchor
                  const anchors = [
                    ...Array.from(doc.querySelectorAll('twoCellAnchor')),
                    ...Array.from(doc.querySelectorAll('oneCellAnchor')),
                  ]

                  // Find relationship file for this drawing to get image paths
                  const dfRels = df.replace('xl/drawings/', 'xl/drawings/_rels/') + '.rels'
                  const relsXml = zip.files[dfRels] ? await zip.files[dfRels].async('string') : ''
                  const relsDoc = relsXml ? parser.parseFromString(relsXml, 'application/xml') : null
                  const relMap: Record<string, string> = {}
                  if (relsDoc) {
                    relsDoc.querySelectorAll('Relationship').forEach((rel: any) => {
                      const id     = rel.getAttribute('Id') ?? ''
                      const target = rel.getAttribute('Target') ?? ''
                      // target is relative: ../media/imageN.png → xl/media/imageN.png
                      const resolved = 'xl/media/' + target.split('/').pop()
                      relMap[id] = resolved
                    })
                  }

                  for (const anchor of anchors) {
                    // Get top-left cell row (0-based in XML, but Excel is 1-based)
                    const fromEl  = anchor.querySelector('from')
                    const rowEl   = fromEl?.querySelector('row')
                    const colEl   = fromEl?.querySelector('col')
                    if (!rowEl) continue
                    const xmlRow  = parseInt(rowEl.textContent ?? '0', 10) // 0-based
                    const xmlCol  = parseInt(colEl?.textContent ?? '0', 10) // 0-based

                    // Get image relationship ID
                    const blip    = anchor.querySelector('blip')
                    const rId     = blip?.getAttribute('r:embed') ?? blip?.getAttribute('embed') ?? ''
                    const imgPath = relMap[rId]
                    if (!imgPath || !mediaImages[imgPath]) continue

                    // Excel row 0 = header row → data row index = xmlRow - 1
                    const dataRowIdx = xmlRow - 1
                    if (dataRowIdx < 0) continue

                    // Find which import field this column maps to
                    const matchedField = imageFieldIdxs.find(({ i }) => i === xmlCol)
                    const fieldName = matchedField?.fn ?? imageFieldIdxs[0]?.fn
                    if (!fieldName) continue

                    if (!rowImageMap[dataRowIdx]) rowImageMap[dataRowIdx] = {}
                    rowImageMap[dataRowIdx][fieldName] = mediaImages[imgPath]
                  }
                }
              } catch (imgErr: any) {
                console.warn('[Excel Import] Image extraction failed:', imgErr?.message)
              }
            }

            const groupField = cmd.importGroupField ?? ''
            // Find the header-column index for the group field
            const groupColIdx = fieldMap.findIndex((fn: string) =>
              fn.toLowerCase() === groupField.toLowerCase()
            )

            // Resolve cell value for column i of a data row
            const getCell = (row: any[], colIdx: number): any => {
              if (colIdx < 0 || colIdx >= fieldMap.length) return ''
              // colIdx in fieldMap maps to column order in Excel
              // Find the header column by position
              return row[colIdx] ?? ''
            }

            // Group rows:
            //   - groupField set   → group by that column value (multiple Excel rows → one record)
            //                        preserving Excel row order within each group
            //   - groupField empty → each Excel row is its own record, in Excel row order
            const groups: Map<string, any[][]> = new Map()
            dataRows.forEach((row: any[], rowIdx: number) => {
              // Use groupField value when set, otherwise use row index to keep Excel order
              const groupKey = groupColIdx >= 0
                ? String(getCell(row, groupColIdx) ?? '')
                : `__row_${rowIdx}__`   // stable, unique, preserves Excel order
              if (!groups.has(groupKey)) groups.set(groupKey, [])
              groups.get(groupKey)!.push(row)
            })

            let saved = 0, failed = 0, errors: string[] = []

            // ── Progress bar overlay ─────────────────────────────────────────
            const totalGroups = groups.size
            const _progOverlay = document.createElement('div')
            _progOverlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center;font-family:Outfit,sans-serif'
            const _progBox = document.createElement('div')
            _progBox.style.cssText = 'background:#fff;border-radius:12px;padding:28px 36px;min-width:340px;box-shadow:0 8px 40px rgba(0,0,0,.22);display:flex;flex-direction:column;gap:14px'
            const _progTitle = document.createElement('div')
            _progTitle.style.cssText = 'font-size:15px;font-weight:700;color:#111'
            _progTitle.textContent = 'Importing Excel Data…'
            const _progCount = document.createElement('div')
            _progCount.style.cssText = 'font-size:13px;color:#6b7280'
            _progCount.textContent = `0 / ${totalGroups} records`
            const _progTrack = document.createElement('div')
            _progTrack.style.cssText = 'height:10px;background:#e5e7eb;border-radius:99px;overflow:hidden'
            const _progBar = document.createElement('div')
            _progBar.style.cssText = 'height:100%;width:0%;background:#0747bd;border-radius:99px;transition:width .2s ease'
            _progTrack.appendChild(_progBar)
            const _progStatus = document.createElement('div')
            _progStatus.style.cssText = 'font-size:11px;color:#9ca3af;min-height:16px'
            _progBox.append(_progTitle, _progCount, _progTrack, _progStatus)
            _progOverlay.appendChild(_progBox)
            document.body.appendChild(_progOverlay)

            const _updateProgress = (done: number, currentLabel: string, isError = false) => {
              const pct = totalGroups > 0 ? Math.round((done / totalGroups) * 100) : 0
              _progBar.style.width = `${pct}%`
              _progBar.style.background = isError ? '#ef4444' : '#0747bd'
              _progCount.textContent = `${done} / ${totalGroups} records  (✓ ${saved}  ✗ ${failed})`
              _progStatus.textContent = currentLabel
            }

            // Track Excel row numbers for each group key
            const groupRowNums: Map<string, number[]> = new Map()
            dataRows.forEach((row: any[], di: number) => {
              const groupKey = groupColIdx >= 0 ? String(getCell(row, groupColIdx) ?? '') : String(di)
              if (!groupRowNums.has(groupKey)) groupRowNums.set(groupKey, [])
              groupRowNums.get(groupKey)!.push(di + 2) // +2 = skip header row + 1-indexed
            })

            let groupIdx = 0
            const groupEntries = [...groups.entries()]
            for (const [groupKey, groupRows] of groupEntries) {
              const excelRows = groupRowNums.get(groupKey) ?? [groupIdx + 2]
              const rowLabel = excelRows.length === 1
                ? `Row ${excelRows[0]}`
                : `Rows ${excelRows[0]}-${excelRows[excelRows.length - 1]}`
              groupIdx++
              _updateProgress(groupIdx - 1, rowLabel)
              try {
                // New form
                await svc.newForm()

                // Set dc1 (header) fields from first row of group
                const firstRow = groupRows[0]
                fieldMap.forEach((fname: string, ci: number) => {
                  if (!fname) return
                  if (getFieldIsGrid(fname)) return  // skip grid fields here
                  const val = getCell(firstRow, ci)
                  if (val !== '' && val !== null && val !== undefined) {
                    const fieldSchema = allSchemaFields.find((sf: any) =>
                      sf.name?.toLowerCase() === fname.toLowerCase()
                    )
                    const isSelect = fieldSchema?.modeOfEntry === 'Select' ||
                      fieldSchema?.selectMode === 'sql'
                    const isDateField = fieldSchema?.fieldType === 'date' ||
                      fieldSchema?.fieldType === 'datetime'

                    if (isSelect) {
                      const strVal = String(val).trim()
                      const fs2 = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname.toLowerCase())
                      const hasParams = (fs2?.sql?.params ?? []).length > 0
                      if (hasParams) {
                        // Parameterized select: resolve async with current form values
                        // We set raw string first, then resolve async below after all fields set
                        svc.setFieldValue(fname, strVal)
                      } else {
                        svc.setFieldValue(fname, resolveSelectVal(fname, strVal))
                      }
                    } else if (isDateField || (!fieldSchema?.fieldType && typeof val === 'number' && val > 40000 && val < 60000)) {  // a serial only becomes a date for a date field (or one with no type) — qty 45000 stays 45000
                      // Excel date cells come as numeric serial numbers via SheetJS sheet_to_json.
                      // Fallback: handle numeric serial (days since 1899-12-30).
                      // Convert to YYYY-MM-DD for the date input field.
                      // Convert Excel date serial (or JS Date) to YYYY-MM-DD
                      // SheetJS with raw:true (default) returns numeric serial for date cells.
                      // Serial = days since 1899-12-30. Use UTC arithmetic to avoid timezone shift.
                      const toYMD = (v: any): string | null => {
                        if (typeof v === 'number' && v > 0) {
                          // Excel serial → date via UTC to avoid IST/any timezone offset
                          const utcMs = (v - 25569) * 86400000  // 25569 = days from 1900-01-01 to 1970-01-01
                          const d = new Date(utcMs)
                          if (isNaN(d.getTime())) return null
                          return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`
                        }
                        if (v instanceof Date && !isNaN(v.getTime())) {
                          return `${v.getUTCFullYear()}-${String(v.getUTCMonth()+1).padStart(2,'0')}-${String(v.getUTCDate()).padStart(2,'0')}`
                        }
                        if (typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10)
                        return null
                      }
                      const converted = toYMD(val)
                      svc.setFieldValue(fname, converted ?? String(val))
                    } else {
                      svc.setFieldValue(fname, String(val))
                    }
                  }
                })

                // ── Set image fields from rowImageMap ─────────────────────
                // Images extracted from xlsx ZIP are mapped by Excel data row index.
                // groupStartRowIdx tracks which Excel row this record group starts at.
                const groupStartDataRowIdx = dataRows.indexOf(groupRows[0])
                const imgForThisRecord = rowImageMap[groupStartDataRowIdx] ?? {}
                Object.entries(imgForThisRecord).forEach(([imgField, base64Url]) => {
                  if (!getFieldIsGrid(imgField)) {
                    // Store with _pending_: prefix so save picks it up as new image
                    svc.setFieldValue(imgField, `_pending_:${base64Url}`)
                  }
                })

                // Resolve header Fill fields from their fillSource option data
                // e.g. mcategory, natofgrp, mcode, clevel fill from mparent selection
                const headerFillFields = allSchemaFields.filter((sf: any) =>
                  !getFieldIsGrid(sf.name) &&
                  sf.modeOfEntry === 'Fill' &&
                  sf.fillSource && sf.fillTarget
                )
                headerFillFields.forEach((fillField: any) => {
                  const srcFieldName = fillField.fillSource
                  const targetCol = fillField.fillTarget?.toUpperCase()
                  const srcVal = (svc.values as any)?.[srcFieldName]
                  if (!srcVal) return
                  const opts = importSelectOpts[srcFieldName] ?? svc.fieldOptions[srcFieldName] ?? []
                  const srcId = typeof srcVal === 'object' ? String(srcVal.value ?? '') : String(srcVal)
                  const opt = opts.find((o: any) =>
                    String(o.value ?? '') === srcId ||
                    String(o.label ?? '').toLowerCase() === srcId.toLowerCase()
                  )
                  if (!opt) return
                  const fillVal = opt[targetCol] ?? opt[targetCol.toLowerCase()] ??
                    Object.entries(opt).find(([k]) => k.toUpperCase() === targetCol)?.[1]
                  if (fillVal !== undefined && fillVal !== null) {
                    // Force-set by clearing first to bypass setFieldValue early-exit guard.
                    // Without this, if newForm() auto-resolved the same value,
                    // setFieldValue skips (same value) → _evaluateExprFields not called
                    // → expr fields like aprefix stay stale → AutoGenerate gets wrong values.
                    ;(svc.values as any)[fillField.name] = null
                    svc.setFieldValue(fillField.name, fillVal)
                  }
                })

                // Resolve parameterized Select fields in dependency order.
                // Some depend on others (tdssection needs natofpay already resolved).
                // Run up to 3 passes so chained dependencies resolve correctly.
                const paramSelects = allSchemaFields.filter((sf: any) =>
                  !getFieldIsGrid(sf.name) &&
                  sf.modeOfEntry === 'Select' &&
                  (sf.sql?.params ?? []).length > 0
                )
                // Build rawImportVals from Excel fieldMap columns directly —
                // NOT from svc.values, which may already have been overridden by
                // newForm() → resolveHiddenAutoSelectFields() → autoSelect first row.
                const rawImportVals: Record<string, string> = {}
                paramSelects.forEach((psf: any) => {
                  // Find this field's column index in fieldMap
                  const colIdx = fieldMap.findIndex((fn: string) =>
                    fn.toLowerCase() === psf.name.toLowerCase()
                  )
                  if (colIdx < 0) return  // not in Excel import map
                  const cellVal = getCell(firstRow, colIdx)
                  const strVal = cellVal !== null && cellVal !== undefined
                    ? String(cellVal).trim() : ''
                  if (strVal && strVal !== 'false' && strVal !== 'true') {
                    rawImportVals[psf.name] = strVal
                  }
                })
                // Multi-pass: resolve parameterized Select fields using Excel raw values.
                // Always re-resolve — newForm() auto-select may have set wrong first-row value.
                for (let pass = 0; pass < 3; pass++) {
                  for (const psf of paramSelects) {
                    const rawV = rawImportVals[psf.name]
                    if (!rawV) continue
                    const resolved = await resolveSelectValAsync(psf.name, rawV)
                    if (resolved !== rawV) {
                      ;(svc.values as any)[psf.name] = null
                      svc.setFieldValue(psf.name, resolved)
                    }
                  }
                }

                // Auto-resolve SVR-dependent fields: tdssection from natofpay, ptdssection from pnatofpay
                // These are not in the Excel but derive from the natofpay/pnatofpay selection
                // svrDependents: parameterized Select fields with no value after multi-pass
                // Includes fields not in Excel AND fields in Excel but with empty/false cells
                // e.g. tdssection in importFields but no column in Excel → auto-resolve from natofpay
                const svrDependents = allSchemaFields.filter((sf: any) => {
                  if (getFieldIsGrid(sf.name)) return false
                  if (sf.modeOfEntry !== 'Select') return false
                  if ((sf.sql?.params ?? []).length === 0) return false
                  // Must not already be resolved (still empty/false/null)
                  const curV = (svc.values as any)[sf.name]
                  const isEmpty = !curV || curV === '' || curV === false || curV === 'false'
                  return isEmpty
                })
                for (const svrF of svrDependents) {

                  // Already filtered to empty fields above
                  // Build params from current form values
                  const svrParams: string[] = (svrF.sql?.params ?? [])
                  const allParamsAvail = svrParams.every((p: string) => {
                    const v = (svc.values as any)[p]
                    return v !== null && v !== undefined && v !== ''
                  })
                  if (!allParamsAvail) continue
                  try {
                    const qd = queryData
                    const svrVals: Record<string, any> = {}
                    svrParams.forEach((p: string) => {
                      const v = (svc.values as any)[p]
                      if (v && typeof v === 'object' && 'value' in v) {
                        svrVals[p] = v.label ?? v.value ?? null
                      } else if (v === true) svrVals[p] = 'Yes'
                      else if (v === false) svrVals[p] = 'No'
                      else svrVals[p] = v ?? null
                    })
                    const res = await qd(svc.appName, svrF.sql.sql, svrVals)
                    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                    if (rows.length > 0) {
                      const srcField = svrF.sql.sourceField?.toUpperCase() ?? ''
                      const fields: string[] = (svrF.sql.fields ?? []).map((f: string) => f.toUpperCase())
                      const displayIdx = Math.max(0, fields.findIndex((f: string) => f !== srcField))
                      const r = rows[0]
                      const keys = Object.keys(r)
                      const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
                      const lblKey = keys[displayIdx] ?? keys[1] ?? keys[0]
                      const extra: Record<string, any> = {}
                      keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
                      const opt = { value: r[valKey], label: r[lblKey], ...extra }
                      svc.setFieldValue(svrF.name, opt)
                    }
                  } catch { /* non-fatal — skip SVR field if lookup fails */ }
                }


                // Resolve SQL-expr fields (exprMode='sql') for header DC
                // These fields auto-populate from a SELECT based on other field values
                const sqlExprFields = allSchemaFields.filter((sf: any) =>
                  sf.exprMode === 'sql' && sf.sql?.sql?.trim() && !getFieldIsGrid(sf.name)
                )
                for (const sf of sqlExprFields) {
                  try {
                    const qd = queryData
                    // Build params from current svc.values
                    const currentVals = svc.values ?? {}
                    const rawParams: string[] = (sf.sql.params ?? []).map((p: any) =>
                      typeof p === 'string' ? p : (p?.paramName ?? '')
                    ).filter(Boolean)
                    const params: Record<string, any> = {}
                    rawParams.forEach((p: string) => {
                      const v = (currentVals as any)[p] ?? (currentVals as any)[p.toLowerCase()]
                      params[p] = typeof v === 'object' && v !== null && 'value' in v ? v.value : v
                    })
                    const res = await qd(svc.appName, sf.sql.sql, params)
                    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
                    if (rows.length) {
                      const firstResult = rows[0]
                      const keys = Object.keys(firstResult)
                      const srcField = sf.sql.sourceField?.toUpperCase()
                      const valKey = srcField
                        ? (keys.find(k => k.toUpperCase() === srcField) ?? keys[0])
                        : keys[0]
                      const lblKey = keys.find(k => k.toUpperCase() !== srcField?.toUpperCase()) ?? keys[0]
                      const optObj = { value: firstResult[valKey], label: firstResult[lblKey] }
                      // Force-clear to bypass early-exit guard (same value from newForm auto-resolve)
                      ;(svc.values as any)[sf.name] = null
                      svc.setFieldValue(sf.name, sf.autoSelect ? optObj : firstResult[valKey])
                    }
                  } catch { /* skip if SQL-expr fails */ }
                }

                // voucher_number and friends take their prefix from another
                // FIELD (sourceColumn), and that field is usually an
                // exprMode:'sql' one — voucher_prefix = getprefix(...). Its
                // resolve is debounced, so at this point it is still empty and
                // every record would be numbered against an empty prefix: the
                // LIKE in the sequence query matches nothing and all of them
                // come back as 1. Resolve it here, before the numbers are
                // generated, not merely before the save.
                try {
                  // Header field events first: a grid script that reads what one
                  // of them produced (partyledger.setData(...) → getData(...))
                  // must not race it.
                  await svc.flushFieldEvents()
                  const _s0 = svc as any
                  if (_s0._sqlExprTimer) { clearTimeout(_s0._sqlExprTimer); _s0._sqlExprTimer = null }
                  await svc.resolveSQLExprFields()
                } catch { /* an unresolved prefix is reported by the save */ }

                // AutoGenerate fields — import mode logic:
                // If the AutoGenerate field is IN the fieldMap (Excel column mapped to it),
                // the Excel value is already set above via setFieldValue — use it directly.
                // Do NOT call resolveAutoGenerateFields for those fields.
                //
                // If the AutoGenerate field is NOT in the fieldMap, generate it from DB sequence.
                {
                  // Set of AutoGenerate field names that are mapped in Excel (value already set)
                  const mappedAutoGenNames = new Set(
                    fieldMap
                      .filter((fname: string) => {
                        if (!fname) return false
                        const sf = allSchemaFields.find((s: any) => s.name?.toLowerCase() === fname.toLowerCase())
                        return sf?.modeOfEntry === 'AutoGenerate' && !getFieldIsGrid(fname)
                      })
                      .map((fname: string) => fname.toLowerCase())
                  )

                  // Only call resolveAutoGenerateFields for unmapped AutoGenerate fields
                  const unmappedAutoGenFields = allSchemaFields.filter((sf: any) =>
                    sf.modeOfEntry === 'AutoGenerate' &&
                    !getFieldIsGrid(sf.name) &&
                    !mappedAutoGenNames.has(sf.name?.toLowerCase())
                  )
                  // Call getAutoGenerateValue directly — bypasses all guards in
                  // resolveAutoGenerateFields (hasValue, cacheKey, changedField checks)
                  // that prevent re-generation for every import record.
                  // Build a plain values snapshot with option objects unwrapped to labels.
                  const _importValues: Record<string, any> = {}
                  for (const [_k, _v] of Object.entries(svc.values ?? {})) {
                    if (_v && typeof _v === 'object' && !Array.isArray(_v) && 'value' in (_v as any)) {
                      _importValues[_k] = (_v as any).label ?? (_v as any).value ?? _v
                    } else {
                      _importValues[_k] = _v
                    }
                  }

                  for (const sf of unmappedAutoGenFields) {
                    try {
                      // Rebuild values snapshot fresh for each field
                      const _vals: Record<string, any> = {}
                      for (const [_k, _v] of Object.entries(svc.values ?? {})) {
                        if (_v && typeof _v === 'object' && !Array.isArray(_v) && 'value' in (_v as any)) {
                          _vals[_k] = (_v as any).label ?? (_v as any).value ?? _v
                        } else {
                          _vals[_k] = _v
                        }
                      }
                      const _genVal = await getAutoGenerateValue(sf, svc.appName, _vals)
                      if (_genVal !== null) {
                        // Set the AutoGenerate field value
                        svc.setFieldValue(sf.name, _genVal)
                        // Set companion prefix/sequence fields from _sideEffects
                        // These MUST be in svc.values so _buildSavePayload includes them in DB save
                        const _se: Record<string, any> = (getAutoGenerateValue as any)._sideEffects ?? {}
                        for (const [_sk, _sv] of Object.entries(_se)) {
                          svc.setFieldValue(_sk, _sv as any)
                        }

                      }
                    } catch (e) {
                      console.error('[Import] AutoGenerate ' + sf.name + ' FAILED:', e)
                    }
                  }
                }

                // Set grid DCs: group rows by dcname
                // Collect grid dcnames
                const gridDCNames = new Set<string>()
                fieldMap.forEach((fname: string) => {
                  if (fname && getFieldIsGrid(fname)) {
                    gridDCNames.add(getFieldDC(fname))
                  }
                })

                // The header is filled by now, so a grid lookup that takes
                // parameters can finally be loaded with real values.
                await Promise.all(
                  [...new Set(fieldMap.filter(Boolean))]
                    .map((fname: string) => allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname.toLowerCase()))
                    .filter((fs: any) => fs && getFieldIsGrid(fs.name) && fs.modeOfEntry === 'Select' && (fs.sql?.params ?? []).length > 0)
                    .map((fs: any) => loadGridSelectOpts(fs))
                )

                // Grid rows, kept so their field events can be fired below
                const _gridSet: { tbl: string; rows: any[]; fields: string[] }[] = []
                const dcDocFor = (n: string) => (svc.schema?.documents ?? []).find((d: any) => d.name === n)

                // For each grid DC, set rows
                for (const dcname of gridDCNames) {
                  const gridFieldMap = fieldMap
                    .map((fname: string, ci: number) => ({ fname, ci }))
                    .filter(({ fname }) => fname && getFieldDC(fname) === dcname)

                  const gridRows = groupRows
                    .map(row => {
                      const rec: Record<string, any> = {}
                      gridFieldMap.forEach(({ fname, ci }) => {
                        const val = getCell(row, ci)
                        const strVal = val !== null && val !== undefined ? String(val).trim() : ''
                        if (!strVal) return  // skip empty
                        const fs = allSchemaFields.find((sf: any) =>
                          sf.name?.toLowerCase() === fname.toLowerCase()
                        )
                        // isSelect: only true when the field is actually a dropdown/Select field
                        // Do NOT use selectMode === 'sql' alone — many Input/date/numeric fields
                        // also have selectMode:'sql' for their datasource config, but they are NOT Selects
                        const isSelect = fs?.modeOfEntry === 'Select'

                        // Helper: convert Excel serial or JS Date → YYYY-MM-DD (UTC, timezone-safe)
                        const excelToDate = (v: any): string | null => {
                          if (typeof v === 'number' && v > 59) {
                            const d = new Date((v - 25569) * 86400000)
                            if (!isNaN(d.getTime()))
                              return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`
                          }
                          if (v instanceof Date && !isNaN(v.getTime()))
                            return `${v.getUTCFullYear()}-${String(v.getUTCMonth()+1).padStart(2,'0')}-${String(v.getUTCDate()).padStart(2,'0')}`
                          return null
                        }

                        // Set field value — convert date serials to YYYY-MM-DD
                        if (isSelect) {
                          rec[fname] = resolveSelectVal(fname, strVal)
                        } else {
                          let finalVal: string = strVal
                          if (typeof val === 'number' && val > 40000 && val < 70000 && (fs?.fieldType === 'date' || fs?.fieldType === 'datetime' || !fs?.fieldType)) {  // numeric cells stay numbers
                            const converted = excelToDate(val)
                            if (converted) finalVal = converted
                          } else if (val instanceof Date) {
                            const converted = excelToDate(val)
                            if (converted) finalVal = converted
                          }
                          rec[fname] = finalVal
                        }
                      })

                      // Resolve Fill fields from their fillSource option data
                      // e.g. taxper fills from taxcode's selected option's TOTPER column
                      const dcFields = allSchemaFields.filter((sf: any) =>
                        getFieldDC(sf.name) === dcname && sf.modeOfEntry === 'Fill' &&
                        sf.fillSource && sf.fillTarget
                      )
                      dcFields.forEach((fillField: any) => {
                        if (rec[fillField.name] !== undefined) return  // already set
                        const srcFieldName = fillField.fillSource  // e.g. 'taxcode'
                        const targetCol = fillField.fillTarget?.toUpperCase()  // e.g. 'TOTPER'
                        const srcVal = rec[srcFieldName]
                        if (!srcVal) return
                        // srcVal may be an option object { value, label, totper, ... }
                        // or a raw string — find the option to get the fill target column
                        const opts = importSelectOpts[srcFieldName] ?? svc.fieldOptions[srcFieldName] ?? []
                        const srcId = typeof srcVal === 'object' ? String(srcVal.value ?? '') : String(srcVal)
                        const opt = opts.find((o: any) =>
                          String(o.value ?? '') === srcId ||
                          String(o.label ?? '').toLowerCase() === srcId.toLowerCase()
                        )
                        if (!opt) return
                        // Find the fill target value in the option object
                        const fillVal = opt[targetCol] ?? opt[targetCol.toLowerCase()] ??
                          Object.entries(opt).find(([k]) => k.toUpperCase() === targetCol)?.[1]
                        if (fillVal !== undefined && fillVal !== null) {
                          rec[fillField.name] = fillVal
                        }
                      })

                      return rec
                    })
                    // Skip rows where ALL mapped fields are empty
                    .filter(rec => gridFieldMap.some(({ fname }) => rec[fname] !== undefined))

                  // ── Grid Selects whose lookup depends on another GRID cell ──
                  // etaxcode's SQL takes :taxtype (header) AND :taxyn (this
                  // row's own cell), so one option list for the whole grid is
                  // wrong — row 1 and row 2 may legitimately offer different
                  // codes. The bulk pre-load and loadGridSelectOpts both use
                  // header values only, so such a cell stayed a raw string:
                  // it SHOWED the text from the sheet but saved as null,
                  // because a reference column needs the id.
                  // Here each row's own values are used, one query per distinct
                  // combination, and the Fill fields that read the Select are
                  // recomputed from the option that finally matched.
                  {
                    const dcFieldNames = new Set(
                      (dcDocFor(dcname)?.fields ?? []).map((f: any) => f.name?.toLowerCase()).filter(Boolean)
                    )
                    const rowDependent = [...new Set(gridFieldMap.map(g => g.fname))]
                      .map(fn => allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fn.toLowerCase()))
                      .filter((fs: any) => fs && fs.modeOfEntry === 'Select' && fs.sql?.sql?.trim() &&
                        (fs.sql.params ?? []).some((pn: string) => dcFieldNames.has(pn?.toLowerCase())))

                    for (const fs of rowDependent) {
                      for (const rec of gridRows) {
                        const cur = rec[fs.name]
                        if (cur === undefined || cur === null || cur === '') continue
                        if (typeof cur === 'object' && 'value' in cur) continue   // already resolved
                        const prm: Record<string, any> = {}
                        for (const pn of (fs.sql.params ?? [])) {
                          prm[pn] = dcFieldNames.has(pn?.toLowerCase())
                            ? paramOf(rec[pn])                       // this row's cell
                            : paramOf((svc.values as any)[pn])       // header
                        }
                        const ck = `${fs.name}|${JSON.stringify(prm)}`
                        if (!rowOptsCache[ck]) {
                          try {
                            const res = await queryData(svc.appName, fs.sql.sql, prm, {}, { noCache: true, ...fieldSqlRef(svc.schema?.name, fs) })
                            rowOptsCache[ck] = optsFromRows(fs, res.data?.rows ?? res.data?.data ?? [])
                          } catch (e) {
                            rowOptsCache[ck] = []
                            console.warn('[Import] lookup failed for', fs.name, prm, e)
                          }
                        }
                        const raw = String(cur)
                        const { hit, how } = matchOption(rowOptsCache[ck], raw)
                        if (!hit) {
                          // Say why, in one line, rather than leaving a cell that
                          // shows the text from the sheet but saves null.
                          console.warn(
                            `[Import] ${rowLabel}: "${fs.name}" = "${raw}" matched none of ` +
                            `${rowOptsCache[ck].length} option(s). params=${JSON.stringify(prm)} ` +
                            `options=${JSON.stringify(rowOptsCache[ck].slice(0, 20).map((o: any) => String(o.label ?? '')))}`
                          )
                          continue
                        }
                        if (how !== 'exact') {
                          console.info(`[Import] ${rowLabel}: "${fs.name}" "${raw}" → "${hit.label}" (${how} match)`)
                        }
                        rec[fs.name] = hit
                        // Fill fields that read this Select were computed against
                        // the wrong list (or nothing) — redo them from the real option
                        for (const ff of (dcDocFor(dcname)?.fields ?? [])) {
                          if (ff.modeOfEntry !== 'Fill' || ff.fillSource !== fs.name || !ff.fillTarget) continue
                          const tgt = String(ff.fillTarget).toUpperCase()
                          const fv = hit[tgt] ?? hit[tgt.toLowerCase()] ??
                            Object.entries(hit).find(([k]) => k.toUpperCase() === tgt)?.[1]
                          if (fv !== undefined && fv !== null) rec[ff.name] = fv
                        }
                      }
                    }
                  }

                  // A required grid Select that is still a plain string did not
                  // match any option. Saying so here beats the database's
                  // "null value in column ... violates not-null constraint",
                  // which names the column but never the value that caused it.
                  gridRows.forEach((rec, ri) => {
                    for (const { fname } of gridFieldMap) {
                      const fs = allSchemaFields.find((sf: any) => sf.name?.toLowerCase() === fname.toLowerCase())
                      if (!fs || fs.modeOfEntry !== 'Select' || fs.allowEmpty !== false) continue
                      const v = rec[fname]
                      if (v === undefined || v === null || v === '') continue   // empty: the save reports it
                      if (typeof v === 'object' && 'value' in v) continue       // resolved
                      throw new Error(
                        'Line ' + (ri + 1) + ' — "' + (fs.caption || fs.name) + '": value "' + String(v) +
                        '" not found in options. Check the spelling, or whether that record exists for this company.'
                      )
                    }
                  })

                  // Find the table name for this DC
                  const dcDoc = (svc.schema?.documents ?? []).find((d: any) => d.name === dcname)
                  const tblName = dcDoc?.tableName ?? dcname
                  if (gridRows.length) {
                    svc.setGridRows(tblName, gridRows)
                    _gridSet.push({ tbl: tblName, rows: gridRows, fields: gridFieldMap.map(g => g.fname) })
                  }
                }

                // ── Fire Grid Events (off by default) ──────────────────────
                // setGridRows fills the whole grid in one go, with no changed
                // field, so no cell event runs — unlike typing, where every
                // cell fires OnFieldValueChange. Turning this on replays those
                // events once per imported cell, in schema order so a cell that
                // feeds another is fired first. It costs one pass per cell and
                // the scripts may repeat what the Fill emulation above already
                // worked out, so it stays off unless the form needs it.
                if (cmd.importGridEvents) {
                  for (const g of _gridSet) {
                    const doc = (svc.schema?.documents ?? []).find((d: any) => d.tableName === g.tbl)
                    const inOrder = (doc?.fields ?? [])
                      .map((f: any) => f.name)
                      .filter((n: string) => g.fields.some(fn => fn.toLowerCase() === n?.toLowerCase()))
                    for (let ri = 0; ri < g.rows.length; ri++) {
                      for (const fname of inOrder) {
                        if (g.rows[ri]?.[fname] === undefined) continue   // nothing came from the sheet
                        svc.fireFieldEvent(fname, 'valueChange', ri)
                      }
                      // let this row's events (and anything they set off) finish
                      // before the next one, so a script reading currentRow sees its own row
                      await svc.flushFieldEvents()
                    }
                  }
                }

                // Block any background resolveHiddenAutoSelectFields from overriding
                // the location/param-select values we just resolved above.
                // Without this, _maybeResolveHiddenAutoSelect (fire-and-forget) triggered
                // by setFieldValue('unitcode') runs async and overwrites location with the
                // first option (e.g. CUTTING) before save completes.
                ;(svc as any)._resolvingHiddenAS = true

                // Validate mapped parameterized Select fields — if still unresolved
                // (raw string, not option object), throw a clear error before save.
                const mappedNames = new Set(fieldMap.filter(Boolean).map((fn: string) => fn.toLowerCase()))
                for (const sf of allSchemaFields) {
                  if (getFieldIsGrid(sf.name)) continue
                  if (sf.modeOfEntry !== 'Select') continue
                  if ((sf.sql?.params ?? []).length === 0) continue
                  if (!mappedNames.has(sf.name?.toLowerCase())) continue
                  if (sf.allowEmpty !== false) continue
                  const curVal = (svc.values as any)?.[sf.name]
                  const isResolved = curVal && typeof curVal === 'object' && 'value' in curVal
                  if (!isResolved) {
                    const rawVal = typeof curVal === 'string' ? curVal : ''
                    const cap = sf.caption || sf.name
                    throw new Error(
                      rawVal
                        ? '"' + cap + '": value "' + rawVal + '" not found in options. Check spelling or DB data.'
                        : '"' + cap + '" is required.'
                    )
                  }
                }

                // Temporarily relax allowEmpty on fields not in the import map
                // (e.g. Fill fields like taxper, or unmapped required fields)
                const patchedFields: Array<{ f: any; orig: boolean }> = []
                ;(svc.schema?.documents ?? []).forEach((doc: any) => {
                  ;(doc.fields ?? []).forEach((f: any) => {
                    if (f.allowEmpty !== false) return
                    const isFill = f.modeOfEntry === 'Fill'
                    const isUnmapped = !mappedNames.has(f.name?.toLowerCase())
                    if (isUnmapped || isFill) {
                      patchedFields.push({ f, orig: f.allowEmpty })
                      f.allowEmpty = true
                    }
                  })
                })

                // Flush the debounced SQL-expression resolve before saving.
                // setFieldValue schedules it on an 80 ms timer so a burst of
                // changes coalesces into one query; the import saves straight
                // away, so that timer has not fired yet and every hidden
                // exprMode:'sql' field (voucher_prefix = getprefix(...), and
                // anything chained off it) would go in empty — the database
                // then rejects the row on its NOT NULL column. Those fields are
                // unmapped, so the allowEmpty relaxing above hides the problem
                // from the client-side check and it only surfaces as a DB error.
                try {
                  const _s = svc as any
                  if (_s._sqlExprTimer) { clearTimeout(_s._sqlExprTimer); _s._sqlExprTimer = null }
                  const _changed = await svc.resolveSQLExprFields()
                  await svc.resolveAutoGenerateFields(_changed ?? [])
                  // OnFieldValueChange and the rest are fire-and-forget so that
                  // typing never waits on them. Nothing is typing here, and the
                  // save is one line away, so wait for them — otherwise an event
                  // that fills a field lands after the record has gone.
                  await svc.flushFieldEvents()
                } catch { /* a value that cannot be resolved is left to the save to report */ }

                // Save
                try {
                  await svc.saveForm()
                  saved++
                  _updateProgress(groupIdx, rowLabel)
                } finally {
                  // Always restore patched allowEmpty values
                  patchedFields.forEach(({ f, orig }) => { f.allowEmpty = orig })
                  // Re-enable background auto-resolve for next record
                  ;(svc as any)._resolvingHiddenAS = false
                }
              } catch (err: any) {
                // Restore on error too
                failed++
                errors.push(`${rowLabel}: ${err?.message ?? 'Save failed'}`)
                _updateProgress(groupIdx, rowLabel, true)
              }
            }

            document.body.removeChild(_progOverlay)

            // ── Import result dialog with Download Error Report ──────────────
            if (failed > 0) {
              // Enrich error messages: extract field name from DB errors
              const enrichedErrors = errors.map(e => {
                // "Row N: value too long for type character varying(10)"
                // → try to find which field caused it from the column name in error
                let msg = e
                // PostgreSQL: 'column "fieldname" of relation...' or 'value too long for...'
                const colMatch = e.match(/column "([^"]+)"/)
                if (colMatch) {
                  const col = colMatch[1]
                  // Find field caption from schema
                  const allF = (svc.schema?.documents ?? []).flatMap((d: any) => d.fields ?? [])
                  const fSchema = allF.find((f: any) => f.name?.toLowerCase() === col.toLowerCase())
                  const caption = fSchema?.caption || col
                  msg = e.replace(/column "[^"]+"/, `column "${caption}" (${col})`)
                }
                return msg
              })

              // CSV for download
              const csvLines = ['Row,Record,Error']
              enrichedErrors.forEach(e => {
                const m = e.match(/^(Row[s]? [\d\-]+):\s*(.*)$/)
                const rowPart = m ? m[1] : ''
                const errPart = m ? m[2] : e
                const rowIdx  = parseInt((rowPart.match(/\d+/) ?? ['2'])[0], 10)
                const dataRow = dataRows[rowIdx - 2] ?? []
                const record  = dataRow[0] ? String(dataRow[0]).replace(/,/g, ';') : ''
                const errClean = errPart.replace(/,/g, ';').split('\n').join(' ')
                csvLines.push('"' + rowPart + '","' + record + '","' + errClean + '"')
              })
              const csvContent = csvLines.join('\n')


              // Build modal
              const overlay = document.createElement('div')
              overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center;font-family:Outfit,sans-serif'
              const box = document.createElement('div')
              box.style.cssText = 'background:#fff;border-radius:12px;padding:24px 28px;max-width:540px;width:92%;box-shadow:0 8px 40px rgba(0,0,0,.22);max-height:80vh;display:flex;flex-direction:column;gap:14px'

              const title = document.createElement('div')
              title.style.cssText = 'font-size:16px;font-weight:700;color:#111'
              title.textContent = 'Import Complete'

              const body = document.createElement('div')
              body.style.cssText = 'font-size:13px;line-height:1.7;overflow-y:auto;flex:1;max-height:280px'
              body.innerHTML =
                `<div style="color:#16a34a;margin-bottom:6px">✓ ${saved} records saved</div>` +
                `<div style="color:#dc2626;margin-bottom:10px">✗ ${failed} failed</div>` +
                enrichedErrors.slice(0, 20).map(e =>
                  `<div style="border-left:3px solid #fca5a5;padding:4px 8px;margin-bottom:5px;background:#fff5f5;border-radius:4px;font-size:12px;word-break:break-word">${e.replace(/</g,'&lt;')}</div>`
                ).join('') +
                (enrichedErrors.length > 20 ? `<div style="color:#9ca3af;font-size:11px;margin-top:6px">...and ${enrichedErrors.length - 20} more — download for full list</div>` : '')

              const btns = document.createElement('div')
              btns.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-shrink:0'

              const dlBtn = document.createElement('button')
              dlBtn.innerHTML = '⬇ Download Error Report'
              dlBtn.style.cssText = 'padding:8px 16px;border-radius:7px;border:none;background:#0747bd;color:#fff;font-size:13px;cursor:pointer;font-weight:600'
              dlBtn.onclick = () => {
                const blob = new Blob([csvContent], { type: 'text/csv' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url; a.download = `import_errors_${new Date().toISOString().slice(0,10)}.csv`
                a.click(); URL.revokeObjectURL(url)
              }

              const okBtn = document.createElement('button')
              okBtn.textContent = 'OK'
              okBtn.style.cssText = 'padding:8px 22px;border-radius:7px;border:1px solid #d1d5db;background:#fff;font-size:13px;cursor:pointer;font-weight:600'
              okBtn.onclick = () => document.body.removeChild(overlay)

              btns.append(dlBtn, okBtn)
              box.append(title, body, btns)
              overlay.appendChild(box)
              overlay.onclick = ev => { if (ev.target === overlay) document.body.removeChild(overlay) }
              document.body.appendChild(overlay)
            } else {
              alert(`Import complete:\n✓ ${saved} records saved`)
            }
          } catch (err: any) {
            alert(`Import failed: ${err?.message}`)
          }
          resolve()
        }
        input.click()
      })
      break
    }
    case 'if':
    case 'elseif': {
      // Build a flat-value scope for condition evaluation:
      // ctype == 'Discount' should work even though `ctype` in scope is a field proxy.
      // Unwrap proxies to their primitive .value so direct comparisons work.
      // Field proxy objects are still accessible via ctype.value if needed.
      const condScope: Record<string, any> = { ...scope }
      for (const [k, v] of Object.entries(condScope)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v &&
            typeof v.getValue === 'function') {
          const primitive = v.getValue?.() ?? v.value
          if (primitive !== null && primitive !== undefined && typeof primitive !== 'object') {
            // Use a Proxy so both expression styles work:
            //   ctype == 'Discount'        → primitive comparison via valueOf ✓
            //   ctype === 'Discount'       → strict: fails (object !== string)
            //   ctype.value == 'Discount'  → .value property on proxy ✓
            // For strict ===, wrap primitive in String/Number object with .value
            let wrapped: any
            if (typeof primitive === 'string') {
              // eslint-disable-next-line no-new-wrappers
              wrapped = new String(primitive)
              wrapped.value = primitive
              // Copy proxy methods onto wrapper
              for (const pk of Object.keys(v)) {
                try { wrapped[pk] = v[pk] } catch { /* skip */ }
              }
            } else if (typeof primitive === 'number') {
              // eslint-disable-next-line no-new-wrappers
              wrapped = new Number(primitive)
              wrapped.value = primitive
            } else {
              wrapped = primitive
            }
            condScope[k] = wrapped
          }
        }
      }
      // For binary fields: expose caption string so style === 'No' works
      for (const doc of svc.schema?.documents ?? []) {
        for (const f of doc.fields ?? []) {
          if (f.fieldType === 'binary') {
            const raw = svc.values[f.name]
            const boolVal = raw === true || raw === 't' || raw === 'true' || raw === 1
            condScope[f.name] = boolVal ? (f.trueCaption ?? 'Yes') : (f.falseCaption ?? 'No')
          }
        }
      }
      const cond = !!evalExpr(cmd.expression ?? '', condScope)
      if (cond) {
        for (const child of cmd.commands ?? []) {
          if (!await runActionCommand(child, scope, svc)) return false
        }
        return true
      }
      // fall through to run sibling else/elseif — handled by caller
      break
    }
    case 'else': {
      for (const child of cmd.commands ?? []) {
        if (!await runActionCommand(child, scope, svc)) return false
      }
      break
    }
    default:
      break
  }
  return true
}

// ── coerceValue ───────────────────────────────────────────────────────────────
// Coerces string values from PostgreSQL to their natural JS types.
// PostgreSQL returns everything as strings — numeric strings become numbers,
// boolean strings become booleans, nulls stay null.
function coerceValue(v: any): any {
  if (v === null || v === undefined) return v
  if (typeof v !== 'string') return v
  if (v === '') return v
  // Boolean
  if (v === 't' || v === 'true') return true
  if (v === 'f' || v === 'false') return false
  // Integer
  if (/^-?\d+$/.test(v)) return parseInt(v, 10)
  // Float
  if (/^-?\d+\.\d+$/.test(v)) return parseFloat(v)
  return v
}

// ── makeCaseInsensitive ───────────────────────────────────────────────────────
// Wraps an option object in a Proxy that allows case-insensitive key access.
// Also auto-coerces numeric/boolean strings to their proper JS types so that
// scripts like `clevel.value = parent.value["CLEVEL"] + 1` work correctly.
function makeCaseInsensitive(obj: Record<string, any>): Record<string, any> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj
  // Pre-build lowercase key map with coerced values for fast lookup
  const lowerMap: Record<string, any> = {}
  for (const k of Object.keys(obj)) {
    lowerMap[k.toLowerCase()] = coerceValue(obj[k])
  }
  return new Proxy(obj, {
    get(target, prop) {
      if (typeof prop !== 'string') return (target as any)[prop]
      // Direct key — return coerced value
      if (prop in target) return coerceValue((target as any)[prop])
      // Case-insensitive lookup
      const lower = prop.toLowerCase()
      if (lower in lowerMap) return lowerMap[lower]
      // Partial match fallback
      const partialKey = Object.keys(lowerMap).find(k =>
        k.includes(lower) || lower.includes(k)
      )
      if (partialKey !== undefined) return lowerMap[partialKey]
      return undefined
    },
    has(target, prop) {
      if (typeof prop !== 'string') return prop in target
      if (prop in target) return true
      return prop.toLowerCase() in lowerMap
    },
  })
}

// ── FormService ───────────────────────────────────────────────────────────────
export 
// ── amountInWords — Indian number system (Lakhs/Crores) ─────────────────────
function amountInWords(amount: number, currency: string = 'INR'): string {
  if (isNaN(amount) || amount == null) return ''
  const ones = ['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine',
    'Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen']
  const tens = ['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety']

  function words(n: number): string {
    if (n === 0) return ''
    if (n < 20) return ones[n] + ' '
    if (n < 100) return tens[Math.floor(n/10)] + (n%10 ? '-' + ones[n%10] : '') + ' '
    if (n < 1000) return ones[Math.floor(n/100)] + ' Hundred ' + words(n%100)
    if (n < 100000) return words(Math.floor(n/1000)) + 'Thousand ' + words(n%1000)
    if (n < 10000000) return words(Math.floor(n/100000)) + 'Lakh ' + words(n%100000)
    return words(Math.floor(n/10000000)) + 'Crore ' + words(n%10000000)
  }

  const isNeg = amount < 0
  const abs   = Math.abs(Math.round(amount * 100)) / 100
  const intPart  = Math.floor(abs)
  const decPart  = Math.round((abs - intPart) * 100)

  // Currency labels
  const currMap: Record<string, [string, string]> = {
    INR: ['Rupees', 'Paise'], USD: ['Dollars', 'Cents'],
    EUR: ['Euros', 'Cents'],  GBP: ['Pounds', 'Pence'],
    AED: ['Dirhams', 'Fils'], SAR: ['Riyals', 'Halalas'],
  }
  const [major, minor] = currMap[currency?.toUpperCase()] ?? ['Rupees', 'Paise']

  let result = (isNeg ? 'Minus ' : '') + (intPart === 0 ? 'Zero ' : words(intPart)) + major
  if (decPart > 0) result += ' and ' + words(decPart) + minor
  result += ' Only'
  return result.replace(/\s+/g, ' ').trim()
}

export class FormService {
  // ── State ─────────────────────────────────────────────────────────────────
  values: FormValues = {}
  originalValues: FormValues = {}  // snapshot at load time for audit diff
  dbOriginal: FormValues = {}
  isNew = true
  isSaving = false
  isDeleting = false
  /** Increments each time newForm() is called. Used by useAutoSelect to re-fire
   *  even when options.length hasn't changed (options were already cached). */
  newFormCount = 0
  openRecordCount = 0   // increments every openForm call — used by useFieldOptions to reset cache refs
  /** Increments on every form load — both newForm() and openForm(). Used by
   *  useFieldValidation to clear stale per-field touched/error state when the
   *  underlying record changes (e.g. failed save → ListView → open another record). */
  formLoadCount = 0
  modified = false

  // ── Flags ─────────────────────────────────────────────────────────────────
  readonly: boolean = false
  saveControl = false
  deleteControl = false
  formMode: FormMode = 'page'

  /**
   * Status badges — mirrors FormService.status from BSS platform.
   * Record<name, FormStatus>. Components render these alongside the toolbar.
   */
  status: Record<string, FormStatus> = {}
  attachments: AttachmentType[] = []

  // ── Capabilities ──────────────────────────────────────────────────────────
  enableNew: boolean
  enableSave: boolean
  enableDelete: boolean
  formLoading: boolean | string = false
  enableSearch: boolean
  enableListView: boolean
  enableTask:boolean
  enablePrint: boolean
  enableAttachment: boolean

  // ── Listeners ─────────────────────────────────────────────────────────────
  private listeners: Array<() => void> = []

  // ── SQL expr debounce ─────────────────────────────────────────────────────
  // Multiple fields resolving in rapid succession (company, branch, vouchertype)
  // each trigger setFieldValue → resolveSQLExprFields. Debouncing coalesces
  // these into a single getprefix() call instead of one per field change.
  private _sqlExprTimer: ReturnType<typeof setTimeout> | null = null

  // ── SQL expr param snapshot cache ─────────────────────────────────────────
  // Tracks the last param values used for each sql-expr field.
  // Prevents re-executing a field's SQL when its params haven't changed
  // (e.g. finyear with :voucher_date doesn't re-run when company resolves).
  private _sqlExprParamCache: Record<string, string> = {}
  private _svrValues: Record<string, any> = {}   // cached SVR param values (noofrecords etc.)
  // Tracks the prefix key used to generate each AutoGenerate field's current value.
  // AutoGenerate re-runs only when the resolved prefix changes — not on every
  // upstream field change that leaves the prefix identical.
  private _autoGenPrefixCache: Record<string, string> = {}
  private _gridSqlHdrTimer: ReturnType<typeof setTimeout> | null = null
  private _gridSqlHdrPending = new Set<string>()
  private _debouncedGridSqlForHeader(name: string) {
    this._gridSqlHdrPending.add(String(name).toLowerCase())
    if (this._gridSqlHdrTimer) clearTimeout(this._gridSqlHdrTimer)
    this._gridSqlHdrTimer = setTimeout(() => {
      this._gridSqlHdrTimer = null
      const names = [...this._gridSqlHdrPending]; this._gridSqlHdrPending.clear()
      void this.rerunGridSqlForHeader(names)
    }, 120)
  }

  /**
   * Header field(s) changed → for every grid (not pop-grid) SQL-calculated field whose SQL uses one
   * of them as a :param, run the SQL again for each row (row params from the row, the rest from the
   * header) and write the first column of the first row (no row → null), like a cell edit does.
   */
  async rerunGridSqlForHeader(changed: string[]) {
    if (!changed.length || this._isOpenForm) return
    const allFields: any[] = this.schema.documents.flatMap((d: any) => d.fields ?? [])
    const typeOf = (p: string) => String(allFields.find(f => String(f.name).toLowerCase() === p)?.fieldType ?? 'character').toLowerCase()
    const unwrap = (p: string, v: any) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
      ? (typeOf(p) === 'character' && v.label !== undefined ? v.label : v.value) : v
    const getCI = (o: any, k: string) => { if (!o) return undefined; if (k in o) return o[k]; const kk = Object.keys(o).find(x => x.toLowerCase() === k); return kk === undefined ? undefined : o[kk] }
    for (const doc of this.schema.documents.filter((d: any) => d.asGrid && !d.asPopGrid)) {
      const gridNames = new Set<string>((doc.fields ?? []).map((f: any) => String(f.name).toLowerCase()))
      const sqlFs = (doc.fields as any[]).filter(f => {
        if (!(f.exprMode === 'sql' && f.sql?.sql?.trim())) return false
        const ps = (String(f.sql.sql).match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(x => x.slice(1).toLowerCase())
        return ps.some(p => changed.includes(p) && !gridNames.has(p))
      })
      const rows: any[] = (this.values[doc.tableName] as any[]) ?? []
      if (!sqlFs.length || !rows.length) continue
      const patch: Record<number, Record<string, any>> = {}
      await Promise.all(rows.map(async (row, ri) => {
        for (const f of sqlFs) {
          if (!f.readonly && f.isCalculated === false && this.userModifiedFields?.has(`${doc.tableName}.${ri}.${f.name}`)) continue
          const names = [...new Set((String(f.sql.sql).match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(x => x.slice(1)))]
          const opt = optionalSqlParams(f.sql.sql)
          const params: Record<string, any> = {}
          let missing = false
          for (const n of names) {
            const p = n.toLowerCase()
            let v = gridNames.has(p) ? getCI(row, p) : undefined
            if (v === null || v === undefined || v === '') v = getCI(this.values, p)
            if (v === null || v === undefined || v === '') v = getCI(this.appVars, p)
            v = unwrap(p, v)
            if (v === null || v === undefined || v === '') {
              if (opt.has(p)) { params[n] = null; continue }
              missing = true; break
            }
            params[n] = v
          }
          let val: any = null
          if (!missing) {
            try {
              const res: any = await queryData(this.appName, String(f.sql.sql).trim().replace(/;+$/, ''), params, undefined, fieldSqlRef(this.schema?.name, f))
              const r0 = (res?.data?.rows ?? [])[0]
              val = r0 ? (Object.values(r0)[0] ?? null) : null
            } catch { continue }
          }
          if (row[f.name] !== val) (patch[ri] ??= {})[f.name] = val
        }
      }))
      if (!Object.keys(patch).length) continue
      const cur: any[] = (this.values[doc.tableName] as any[]) ?? []
      this.setGridRows(doc.tableName, cur.map((r: any, i: number) => patch[i] ? { ...r, ...patch[i] } : r))
      this.notify?.()
    }
  }

  private _debouncedResolveSQLExpr() {
    if (this._sqlExprTimer) clearTimeout(this._sqlExprTimer)
    this._sqlExprTimer = setTimeout(() => {
      this._sqlExprTimer = null
      this._trackFieldEvent(this.resolveSQLExprFields().then(changedFields => this.resolveAutoGenerateFields(changedFields ?? [])))
    }, 80)
  }

  /**
   * Before a save: run a still-debounced SQL-expression pass now and wait for every
   * in-flight field event / SQL-expression / AutoGenerate update. Without this, changing
   * the branch and pressing Ctrl+S at once saved the OLD prefix and document number.
   */
  // waitEvents = false for a save started by a script: the script is itself a pending field event
  // (a button's OnClick action), so waiting for the field events would wait for the script → deadlock
  async _settlePendingCalcs(waitEvents = true): Promise<void> {
    try {
      if (waitEvents) await this.flushFieldEvents()
      if (this._sqlExprTimer) {
        clearTimeout(this._sqlExprTimer); this._sqlExprTimer = null
        const changed = await this.resolveSQLExprFields()
        await this.resolveAutoGenerateFields(changed ?? [])
      }
      if (waitEvents) await this.flushFieldEvents()
    } catch (e: any) { console.warn('[save] pending calculations:', e?.message) }
  }

  /** Live ref to the latest appVars (variables + appFunctions) from AppServiceContext.
   *  Updated on every parent render so buildEventScope always sees the current functions,
   *  even when _loadAppFunctions completes after this FormService instance was created. */
  private _appVarsRef?: { current: Record<string, any> }

  constructor(
    public readonly schema: IFormMeta,
    public readonly appName: string,
    public readonly appVars: Record<string, any> = {},
    appVarsRef?: { current: Record<string, any> },
  ) {
    this._appVarsRef = appVarsRef
    this.enableNew = schema.buttons.showNew
    this.enableSave = schema.buttons.showSave
    this.enableDelete = schema.buttons.showDelete
    this.enableSearch = schema.buttons.showSearch
    this.enableListView = schema.buttons.showListView
    this.enableTask = schema.buttons.showTask && schema.action.filter(x => x.event === 12).length >0
    this.enablePrint = schema.buttons.showPrint  // prints loaded dynamically from API
    this.enableAttachment = schema.buttons.showAttachment
    this.formMode = schema.viewMode ?? 'page'
    this._initNew()
  }

  // ── Subscribe / notify ────────────────────────────────────────────────────
  subscribe(fn: () => void) {
    this.listeners.push(fn)
    return () => { this.listeners = this.listeners.filter(l => l !== fn) }
  }
  // ── Notify batching ──────────────────────────────────────────────────────
  // When _batchDepth > 0, notify() defers re-rendering until the batch ends.
  // Used by applyFillRows to fire per-row events for 2000+ rows without
  // triggering 2000+ separate React reconciliations of the grid (which is
  // the dominant cost on bulk fills).
  private _batchDepth = 0
  private _batchPending = false
  private notify() {
    if (this._batchDepth > 0) { this._batchPending = true; return }
    this._restoreLinkKeys()
    this.listeners.forEach(fn => fn())
  }
  /**
   * Run `fn` while suppressing notify(). On exit, fires a single notify() if
   * any was suppressed during the batch. Nestable — outer batch wins.
   * Always uses try/finally so a thrown error doesn't leak the suppression.
   */
  batchNotify<T>(fn: () => T): T {
    this._batchDepth++
    try { return fn() }
    finally {
      this._batchDepth--
      if (this._batchDepth === 0 && this._batchPending) {
        this._batchPending = false
        this._restoreLinkKeys()
        this.listeners.forEach(fn => fn())
      }
    }
  }
  /** Public refresh — triggers a re-render of all subscribed components without changing any state. */
  refresh() { this.notify() }

  // ── Field overlay state (set by action 'field' commands) ──────────────────
  // Keyed by field name. Components read these to override schema defaults.
  fieldOverrides: Record<string, { hidden?: boolean; readonly?: boolean; color?: string; caption?: string; style?: Record<string, string> }> = {}

  // ── Field options override (set by field.setOption() in scripts) ──────────
  fieldOptions: Record<string, any[]> = {}
  /** Tracks the stableSnapshot (param key) for which each field's options were loaded.
   *  Used by useFieldOptions to avoid adopting stale preloaded options when params change.
   *  e.g. branch options loaded for company='Champion Soft Solutions' are stale when
   *  company changes to 'sss' — the snapshot mismatch signals a required re-fetch. */
  fieldOptionSnapshots: Record<string, string> = {}

  // ── Pending select values — set before options loaded, resolved on option sync ──
  // When a script sets a Select field value before its options have loaded from
  // the server, store the raw primitive here so it can be matched + applied once
  // the options arrive (triggered from SmartField's useEffect sync above).
  pendingSelectValues: Record<string, any> = {}
  _loadDsInFlight: Set<string> = new Set()  // fields in-flight during openForm: blocks useFieldOptions duplicates
  userOverriddenFields: Set<string> = new Set()  // fields manually changed by user — skip expr re-eval
  userModifiedFields:   Set<string> = new Set()  // fields the user has actually typed/changed (not openForm)

  // ── DC-level overrides (set by dc.setHidden/setReadonly in scripts) ───────
  dcOverrides: Record<string, { hidden?: boolean; readonly?: boolean }> = {}

  // ── Per-field arbitrary data store (set/get via field.setData / field.getData) ─
  // Scripts can attach any key-value payload to a field, e.g.:
  //   partyleder.setData({ TDS_Value: rows })
  //   partyleder.getData('TDS_Value')  → rows
  //   partyleder.getData()             → { TDS_Value: rows }
  fieldData: Record<string, Record<string, any>> = {}

  // ── Per-field save validation errors ──────────────────────────────────────
  // Populated by onBeforeSave when save is blocked. Keys:
  //   header field  → fieldName
  //   grid field    → "tableName:rowIdx:fieldName"
  // Cleared on successful save or newForm.
  fieldValidationErrors: Record<string, string> = {}

  // Host (Home) registers this so action scripts can open a screen/report as a
  // tab via form.openReport(...) / form.navigate(...). No-op until registered.
  onOpenPage?: (ltype: 'screen' | 'report', name: string, params?: Record<string, any>, popUp?: boolean, popupSize?: { width?: number; height?: number }) => void

  // ── openForm guard — suppresses SQL expr re-resolution while loading ────────
  // Set to true during openForm so that resolvePendingSelectValues / setFieldValue
  // calls triggered by Select option loading do NOT re-fire SQL expr fields
  // (finyear, voucher_prefix, voucher_seq) or AutoGenerate (voucher_number).
  // The server already returned the correct saved values for these fields.
  _isOpenForm = false
  _pendingOnDataLoadRefire = false   // true while openForm isRef fields are still resolving

  // ── Per-field valueChange debounce ────────────────────────────────────────
  /**
   * Field events are deliberately fire-and-forget: typing must not block on a
   * query an OnFieldValueChange script happens to run. Anything that fills the
   * form without a user — the Excel import above all — has to know when they
   * have finished, so each one is recorded here and `flushFieldEvents()` waits
   * for the lot. Settled promises are dropped, so the list never grows.
   */
  private _pendingFieldEvents: Promise<any>[] = []
  private _trackFieldEvent(p: any) {
    if (!p || typeof p.then !== 'function') return
    const t = Promise.resolve(p).catch(() => {})
    this._pendingFieldEvents.push(t)
    t.finally(() => {
      const i = this._pendingFieldEvents.indexOf(t)
      if (i >= 0) this._pendingFieldEvents.splice(i, 1)
    })
  }
  /** Wait for every field event fired so far, including ones they fire in turn. */
  async flushFieldEvents(maxRounds = 5): Promise<void> {
    for (let i = 0; i < maxRounds && this._pendingFieldEvents.length; i++) {
      await Promise.all([...this._pendingFieldEvents])
      // an event may have set another field, which fired more events
      await new Promise(r => setTimeout(r, 0))
    }
  }

  // Tracks the last timestamp that fireFieldEvent('valueChange') was called for
  // each field. If called again within 50ms for the same field, the second call
  // is suppressed — it's a duplicate caused by concurrent React renders/effects,
  // not a genuine second user action.
  private _lastValueChangeFired: Record<string, number> = {}
  /** Fields whose values came from initialValues (report link params) — need full
   *  option resolution even though they already have a plain-string value. */
  private _initialValueFields: Set<string> = new Set()
  /** "<grid table>.<field>" cells written by a report link's map field. */
  private _linkGridFields: Set<string> = new Set()
  /** Raw initialValues from report link — injected into resolveSQLExprFields snapshot
   *  so param names that don't match form field names (e.g. :comp) still resolve. */
  private _linkParams: Record<string, any> = {}
  // Serial counter per field — incremented on every valueChange fire.
  // runQuery captures serial at call time; if serial changed when response
  // arrives (slow network + re-trigger), the stale result is discarded.
  private _fieldEventSerial: Record<string, number> = {}
  // Deduplicates OnFieldInit — fired from both FormService.addRow() and SmartField.useEffect.
  // Key: "fieldName:rowIdx", value: timestamp. Skips if same key fired within 200ms.
  private _lastInitFired: Record<string, number> = {}
  // Temporary context set by firePopEvent so addRow knows which parent row triggered it.
  // { dcName: 'dc2', rowIdx: 1, subKeyValue: 'abc123' }
  _popEventContext: { dcName: string; rowIdx: number; subKeyValue: any } | null = null
  // Set by GridDocumentView row onClick — distinguishes user click from programmatic activation.
  // CSSSelect asAutoOpen only fires when this matches the current field's DC + rowIdx.
  // Auto-open signal: increments every time a user activates a row (click / addRow).
  // CSSSelect subscribes via useFormState() and reacts to changes.
  _autoOpenSignal: { dcName: string; rowIdx: number; seq: number } | null = null
  _suppressOnRowChange = false   // set true during applyFillRows to block cascade fires
  // Fill-trigger bridge: GridDocumentView registers a handler per DC so
  // scheme actions can call dc2.fillData('fill1') to run a named fill.
  _fillHandlers: Record<string, (fillName: string, confirm?: boolean, params?: Record<string, any>) => void> = {}
  _popEventParentRow: Record<string, any> = {}  // parent row context set by firePopEvent for autoFill
  /** Queued fillData calls that arrived before the grid handler was registered */
  _pendingFillCalls: Array<{ docName: string; fillName: string; confirm: boolean; params?: Record<string, any> }> = []
  private _autoOpenSeq = 0

  // ── Print request signal ────────────────────────────────────────────────────
  // Set by the `print` scheme-action helper. FormToolbar subscribes via
  // useEffect-on-seq and performs the actual UI work (iframe modal for
  // non-silent print, hidden-iframe + window.print() for silent).
  _printRequest: { printName: string; silent: boolean; mode: PrintMode; seq: number } | null = null
  private _printSeq = 0

  /**
   * Row-position variables for grid / sub-grid expressions:
   *   rowNo / rowIndex             — this row's number (1-based / 0-based). In a pop-up
   *                                  sub-grid: its number WITHIN ITS PARENT's rows.
   *   parentRowNo / parentRowIndex — the parent row's number (sub-grid rows only)
   *   row<dc>                      — 1-based number at every level: rowdc3, rowdc2, …
   *   runningRowNo                 — number that continues across parents, in parent order:
   *                                  dc2 row 1's dc3 rows 1,2,3 → dc2 row 2's dc3 rows 4,5,6,7
   * globalIndex = the row's index in its whole table when known (new rows: omit → appended).
   */
  rowPositionVars(docName: string, row: Record<string, any> | null | undefined, globalIndex?: number, tableRows?: any[]): Record<string, number> {
    const out: Record<string, number> = {}
    const docs = (this.schema?.documents ?? []) as any[]
    let doc: any = docs.find(d => d.name === docName)
    let cur: any = row
    let gIdx: number | undefined = globalIndex
    for (let level = 0; doc && level < 5; level++) {
      // level 0 may be evaluated before its rows are stored (setGridRows) → use those rows
      const tbl: any[] = (level === 0 && tableRows) ? tableRows : ((this.values as any)[doc.tableName] ?? [])
      const linkKey = `subno${doc.name}`
      const link = doc.asPopGrid ? cur?.[linkKey] : undefined
      const sameGroup = (r: any) => !doc.asPopGrid || String(r?.[linkKey] ?? '') === String(link ?? '')
      // where is this row in its table?
      let at = gIdx !== undefined && gIdx >= 0 && gIdx < tbl.length ? gIdx : tbl.indexOf(cur)
      if (at < 0) {
        const idF = `${doc.tableName}id`, skF = `subkey${doc.name}`
        if (cur?.[idF] && Number(cur[idF]) > 0) at = tbl.findIndex(r => String(r?.[idF]) === String(cur[idF]))
        if (at < 0 && cur?.[skF]) at = tbl.findIndex(r => r?.[skF] === cur[skF])
      }
      // position among its siblings (same parent); a row not in the table yet comes last
      let pos = 0
      if (at >= 0) { for (let j = 0; j < at; j++) if (sameGroup(tbl[j])) pos++ }
      else pos = tbl.filter(sameGroup).length
      if (level === 0) {
        out.rowIndex = pos; out.rowNo = pos + 1
        out.runningRowNo = doc.asPopGrid && link !== undefined && link !== null && link !== ''
          ? this._rowsBeforeParent(doc, tbl, String(link)) + pos + 1
          : pos + 1
      }
      else if (level === 1) { out.parentRowIndex = pos; out.parentRowNo = pos + 1 }
      out[`row${doc.name}`] = pos + 1
      if (!doc.asPopGrid || link === null || link === undefined || link === '') break
      // parent = the grid row whose subkey<parentDc> equals this row's link
      let found: { d: any; r: any; i: number } | null = null
      for (const d of docs) {
        if (d === doc || !(d.asGrid || d.asPopGrid)) continue
        const rows: any[] = (this.values as any)[d.tableName] ?? []
        const i = rows.findIndex(r => String(r?.[`subkey${d.name}`] ?? '') === String(link))
        if (i >= 0) { found = { d, r: rows[i], i }; break }
      }
      if (!found) break
      doc = found.d; cur = found.r; gIdx = found.i
    }
    return out
  }

  /**
   * Rows of `tbl` (a pop-up grid) whose parent comes BEFORE the parent `link` — i.e. how many
   * sub-grid rows the earlier parent rows own. Parents are ordered by their own running number,
   * so it also works for deeper levels (dc7 under dc5 under dc2).
   */
  private _rowsBeforeParent(doc: any, tbl: any[], link: string): number {
    const linkKey = `subno${doc.name}`
    const orderOf = new Map<string, number>()
    const parentOrder = (lk: string): number => {
      if (orderOf.has(lk)) return orderOf.get(lk)!
      let order = Number.MAX_SAFE_INTEGER                    // parent not found → after the rest
      for (const d of (this.schema?.documents ?? []) as any[]) {
        if (d === doc || !(d.asGrid || d.asPopGrid)) continue
        const rows: any[] = (this.values as any)[d.tableName] ?? []
        const i = rows.findIndex(r => String(r?.[`subkey${d.name}`] ?? '') === lk)
        if (i >= 0) { order = d.asPopGrid ? (this.rowPositionVars(d.name, rows[i], i).runningRowNo ?? i + 1) : i + 1; break }
      }
      orderOf.set(lk, order)
      return order
    }
    const mine = parentOrder(link)
    let n = 0
    for (const r of tbl) {
      const lk = String(r?.[linkKey] ?? '')
      if (lk && lk !== link && parentOrder(lk) < mine) n++
    }
    return n
  }

  /** Low-level: ask FormToolbar to print `printName` (design:<name> or an .frx path). */
  requestPrint(printName: string, silentOrMode: boolean | PrintMode = false) {
    const mode: PrintMode = typeof silentOrMode === 'string' ? silentOrMode : silentOrMode ? 'silent' : 'preview'
    this._printRequest = { printName, silent: mode === 'silent', mode, seq: ++this._printSeq }
    this.notify()
  }

  /**
   * Print from an action / script: a Visual Designer design or a FastReport .frx.
   *   type 'auto'   → a design whose name / caption matches, otherwise the .frx
   *   type 'design' → designs only;  type 'report' → .frx only
   * `name` may be an option object (uses its label) and may contain {field} tokens.
   * Returns false (with a message) when nothing can be printed.
   */
  printTarget(nameIn: any, type: 'auto' | 'design' | 'report' = 'auto', mode: PrintMode = 'preview'): boolean {
    let name: any = nameIn
    if (name && typeof name === 'object' && !Array.isArray(name) && 'value' in name) name = name.label ?? name.value
    let raw = this._resolvePrintName(name)
    if (!raw) { toast.error('Print: no print name'); return false }
    if (type !== 'report') {
      const design = findPrintDesign(this, raw)
      if (design) { this.requestPrint(`${DESIGN_PREFIX}${design.name}`, mode); return true }
      if (type === 'design') { toast.error(`Print design "${raw}" not found in this form`); return false }
    }
    return this._printFrx(raw, mode)
  }

  /** {field} tokens → values (label for list fields); shared by printForm and form.printPdf */
  _resolvePrintName(name: any): string {
    let raw = String(name ?? '').trim()
    return raw.replace(/\{\s*([A-Za-z_][\w.]*)\s*\}/g, (_m, f: string) => {
      const v: any = (this.values as any)[f] ?? (this.appVars as any)?.[f]
      return v && typeof v === 'object' && 'value' in v ? String(v.label ?? v.value ?? '') : String(v ?? '')
    }).trim()
  }

  private _printFrx(raw: string, mode: PrintMode): boolean {
    let printPath = raw
    const hasSlash  = printPath.includes('/') || printPath.includes('\\')
    const hasFrxExt = printPath.toLowerCase().endsWith('.frx')
    if (!hasSlash && !hasFrxExt) printPath = `${this.appName}/${(this.schema?.name ?? '').trim()}/${raw}.frx`
    else if (!hasFrxExt) printPath = `${printPath}.frx`
    if (!(Number(this.recid) > 0)) toast('FastReport prints the saved record — save it first', { icon: 'ℹ️' })
    this.requestPrint(printPath, mode)
    return true
  }

  triggerAutoOpen(dcName: string, rowIdx: number) {
    this._autoOpenSignal = { dcName, rowIdx, seq: ++this._autoOpenSeq }
    this.notify()
  }

  // ── Active row index per DC — synced from GridDocumentView on row selection ─
  // Used by buildDCProxy.addRow so scripts calling dc.addRow() seed values from
  // the currently selected row (the row the user last clicked / tabbed into).
  activeRowIndex: Record<string, number> = {}

  setActiveRowIndex(docName: string, idx: number) {
    this.activeRowIndex = { ...this.activeRowIndex, [docName]: idx }
    // No notify() — this is UI bookkeeping, not form data; no re-render needed.
  }

  // ── Row-level overrides (set by row.setReadonly/setStyle in scripts) ──────
  rowOverrides: Record<string, Record<number, { readonly?: boolean; style?: Record<string, string>; fieldOverrides?: Record<string, { readonly?: boolean; hidden?: boolean }> }>> = {}

  /**
   * A grid row was removed at `idx`: per-row state is keyed by row POSITION, so shift it
   * with the rows — otherwise an approved (readonly) row became editable after a row above
   * it was deleted, and the row moving into its slot inherited its user-modified flags.
   * Call BEFORE setGridRows so the recalculation sees the shifted flags.
   */
  /** A row inserted at `idx` (grid right-click → Insert Row): per-row state of the rows from
   *  `idx` down moves one place down with them — the mirror of _shiftRowStateOnDelete. */
  _shiftRowStateOnInsert(docName: string, tblName: string, idx: number) {
    const ov = this.rowOverrides[docName]
    if (ov) {
      const next: typeof ov = {}
      for (const [k, v] of Object.entries(ov)) {
        const i = Number(k)
        next[i < idx ? i : i + 1] = v
      }
      this.rowOverrides = { ...this.rowOverrides, [docName]: next }
    }
    if (this.userModifiedFields?.size) {
      const pre = `${tblName}.`
      const next = new Set<string>()
      for (const key of this.userModifiedFields) {
        if (!key.startsWith(pre)) { next.add(key); continue }
        const rest = key.slice(pre.length)
        const dot = rest.indexOf('.')
        const i = Number(rest.slice(0, dot))
        if (dot < 0 || isNaN(i)) { next.add(key); continue }
        next.add(i < idx ? key : `${pre}${i + 1}${rest.slice(dot)}`)
      }
      this.userModifiedFields = next
    }
    const a = this.activeRowIndex[docName]
    if (a !== undefined && a !== null && a >= idx) this.setActiveRowIndex(docName, a + 1)
  }

  _shiftRowStateOnDelete(docName: string, tblName: string, idx: number) {
    const ov = this.rowOverrides[docName]
    if (ov) {
      const next: typeof ov = {}
      for (const [k, v] of Object.entries(ov)) {
        const i = Number(k)
        if (i < idx) next[i] = v
        else if (i > idx) next[i - 1] = v
      }
      this.rowOverrides = { ...this.rowOverrides, [docName]: next }
    }
    if (this.userModifiedFields?.size) {
      const pre = `${tblName}.`
      const next = new Set<string>()
      for (const key of this.userModifiedFields) {
        if (!key.startsWith(pre)) { next.add(key); continue }
        const rest = key.slice(pre.length)
        const dot = rest.indexOf('.')
        const i = Number(rest.slice(0, dot))
        if (dot < 0 || isNaN(i)) { next.add(key); continue }
        if (i < idx) next.add(key)
        else if (i > idx) next.add(`${pre}${i - 1}${rest.slice(dot)}`)
      }
      this.userModifiedFields = next
    }
    const a = this.activeRowIndex[docName]
    if (a !== undefined && a !== null) {
      if (a === idx) { const { [docName]: _gone, ...rest } = this.activeRowIndex; this.activeRowIndex = rest }
      else if (a > idx) this.setActiveRowIndex(docName, a - 1)
    }
  }

  _setFieldHidden(name: string, hidden: boolean) {
    this.fieldOverrides = { ...this.fieldOverrides, [name]: { ...this.fieldOverrides[name], hidden } }
    this.notify()
  }
  // ── Per-cell (grid field) overrides ──────────────────────────────────────
  // rowOverrides[docName][rowIdx].fieldOverrides[fieldName] = { readonly, hidden }
  _setGridFieldReadonly(docName: string, rowIdx: number, fieldName: string, readonly: boolean) {
    if (!this.rowOverrides[docName]) this.rowOverrides[docName] = {}
    const row = this.rowOverrides[docName][rowIdx] ?? {}
    const fo = row.fieldOverrides ?? {}
    this.rowOverrides[docName][rowIdx] = {
      ...row,
      fieldOverrides: { ...fo, [fieldName]: { ...(fo[fieldName] ?? {}), readonly } },
    }
    this.notify()
  }

  _setGridFieldHidden(docName: string, rowIdx: number, fieldName: string, hidden: boolean) {
    if (!this.rowOverrides[docName]) this.rowOverrides[docName] = {}
    const row = this.rowOverrides[docName][rowIdx] ?? {}
    const fo = row.fieldOverrides ?? {}
    this.rowOverrides[docName][rowIdx] = {
      ...row,
      fieldOverrides: { ...fo, [fieldName]: { ...(fo[fieldName] ?? {}), hidden } },
    }
    this.notify()
  }

  _setFieldReadonly(name: string, readonly: boolean) {
    this.fieldOverrides = { ...this.fieldOverrides, [name]: { ...this.fieldOverrides[name], readonly } }
    this.notify()
  }
  _setFieldColor(name: string, color: string) {
    this.fieldOverrides = { ...this.fieldOverrides, [name]: { ...this.fieldOverrides[name], color } }
    this.notify()
  }
  _setFieldCaption(name: string, caption: string) {
    this.fieldOverrides = { ...this.fieldOverrides, [name]: { ...this.fieldOverrides[name], caption } }
    this.notify()
  }

  // ── resolvePendingSelectValues ─────────────────────────────────────────────
  // Called by SmartField after options load. Retries any setValue() calls that
  // were made before the options were available (e.g. OnFormInit script ran
  // before async SQL options finished loading).
  // ── fetchFieldOptions ────────────────────────────────────────────────────
  // Called by useFieldOptions instead of queryData directly.
  // Applies _loadDsInFlight dedup at FormService level — survives component remounts.
  // Returns null if blocked (another instance is fetching), or the rows array.
  // Stores in-flight promises so blocked callers get the same result
  _inflightPromises = new Map<string, Promise<any[]>>()

  async fetchFieldOptions(
    fieldName: string,
    sql: string,
    params: Record<string, any>,
    paramTypes: Record<string, string>
  ): Promise<any[]> {
    if (!sql?.trim()) return []
    // If already in-flight, return the SAME promise so caller gets real data (not null)
    if (this._loadDsInFlight.has(fieldName)) {
      const existing = this._inflightPromises.get(fieldName)
      if (existing) return existing
    }
    this._loadDsInFlight.add(fieldName)
    // formname: the server takes this field's SQL from the saved form — the SQL is not sent
    const promise = queryData(this.appName, sql, params, paramTypes, { fieldname: fieldName, formname: String(this.schema?.name ?? '').trim() || undefined } as any)
      .then(res => res.data?.rows ?? res.data?.data ?? [])
      .catch(e => { this._loadDsInFlight.delete(fieldName); this._inflightPromises.delete(fieldName); throw e })
      .finally(() => {
        if (!this._isOpenForm) {
          this._loadDsInFlight.delete(fieldName)
          this._inflightPromises.delete(fieldName)
        }
      })
    this._inflightPromises.set(fieldName, promise)
    return promise
  }

  // Store fetched options in fieldOptions and notify so blocked components re-render and adopt them
  storeFieldOptions(fieldName: string, opts: any[], snapshotKey?: string) {
    this.fieldOptions = { ...this.fieldOptions, [fieldName]: opts }
    if (snapshotKey !== undefined && this.fieldOptionSnapshots != null) {
      this.fieldOptionSnapshots = { ...this.fieldOptionSnapshots, [fieldName]: snapshotKey }
    }
    this.notify()
    // Fire OnOptionAfterLoad so action scripts can react to the loaded options
    // e.g. auto-select first option, filter based on loaded count, etc.
    // Pass the field name as targetField and expose options via $options in scope.
    void this.runSchemeActions(ACTION_EVENT.OnOptionAfterLoad, fieldName, undefined, {
      $options: opts,
      $optionCount: opts.length,
    })
  }

  resolvePendingSelectValues(fieldName: string, opts: any[]) {
    const pending = this.pendingSelectValues[fieldName]
    if (pending === undefined || pending === null) return
    if (!opts.length) return
    const pendingStr = String(pending).toLowerCase().trim()
    const matched = opts.find(o => {
      // Match by value (FK id) or label (display name) or any extra column
      // login_company stores the name string, not the FK id, so we need all-column search
      if (String(o.value ?? '').toLowerCase().trim() === pendingStr) return true
      if (String(o.label ?? '').toLowerCase().trim() === pendingStr) return true
      // Check all extra columns (e.g. COMPANYNAME, COMPANYCODE, BRANCHNAME...)
      return Object.values(o).some(v =>
        v !== null && v !== undefined && String(v).toLowerCase().trim() === pendingStr
      )
    })
    if (matched) {
      // Clear pending and apply the resolved option object
      const next = { ...this.pendingSelectValues }
      delete next[fieldName]
      this.pendingSelectValues = next
      this.setFieldValue(fieldName, matched)
      void // fireFieldEvent already calls runSchemeActions(OnFieldValueChange) internally —
      void // do NOT call runSchemeActions here too or the scheme action fires twice.
      this.fireFieldEvent(fieldName, 'valueChange')
      // Cascade: resolve any SVR-dependent pending Select fields whose param is now satisfied
      void this._resolveChainedPendingSelects(fieldName, matched)
      // Re-fire OnDataLoad if all isReference pending fields are now resolved.
      // This ensures action scripts that read mparent.value["MCODE"] etc. run
      // after the option object is available (not just the raw FK id).
      if (this._pendingOnDataLoadRefire) {
        const stillPendingIsRef = Object.keys(this.pendingSelectValues).some(fn => {
          const fSchema = this.schema.documents.flatMap(d => d.fields).find(f => f.name === fn)
          return fSchema?.isReference === true
        })
        if (!stillPendingIsRef) {
          this._pendingOnDataLoadRefire = false
          void this.runSchemeActions(ACTION_EVENT.OnDataLoad)
        }
      }

      // ── Re-evaluate Calculation/expr header fields after all pending selects resolve ──
      // Calculation fields like fabname=concat(counts,' ',fablist,' ',contentlist)
      // depend on reference fields that resolve one-by-one via resolvePendingSelectValues.
      // _evaluateExprFields is blocked during _isOpenForm for Calculation fields to
      // prevent partial evaluations showing raw IDs. Once all pending reference fields
      // are resolved (pendingSelectValues is empty), do a single controlled pass.
      if (this._isOpenForm && Object.keys(this.pendingSelectValues).length === 0) {
        // Debounce: if multiple selects resolve in the same tick, only run once
        if (!(this as any)._calcRevalTimer) {
          ;(this as any)._calcRevalTimer = setTimeout(() => {
            ;(this as any)._calcRevalTimer = null
            const calcFields = this.schema.documents
              .filter((d: any) => !d.asGrid && !d.asPopGrid)
              .flatMap((d: any) => d.fields ?? [])
              // Only 'expr' fields: an amountinwords field's `expression` is the SOURCE FIELD NAME,
              // so evaluating it put the raw number (125000) over "One Lakh … Only".
              // Input fields keep their saved (user-entered) value — only an empty one is filled
              // (same rule as the openForm guard in _evaluateExprFields).
              .filter((f: any) => f.exprMode === 'expr' && f.expression && f.name &&
                (f.modeOfEntry === 'Calculation' ||
                 (f.modeOfEntry === 'Input' && (this.values[f.name] === null || this.values[f.name] === undefined || this.values[f.name] === ''))))
            if (!calcFields.length) return
            // Build label-resolved scope (same as _evaluateExprFields)
            const labelScope: Record<string, any> = { ...EXPR_BUILTINS }
            for (const [k, v] of Object.entries(this.values)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
                labelScope[k] = (v as any).label ?? (v as any).value ?? v
              } else {
                labelScope[k] = v
              }
            }
            // Also resolve isReference FK ids from fieldOptions
            for (const doc of this.schema.documents) {
              for (const f of doc.fields) {
                if (!f.isReference) continue
                const raw = labelScope[f.name]
                if (!raw || typeof raw === 'object') continue
                const opts: any[] = this.fieldOptions[f.name] ?? []
                const match = opts.find((o: any) =>
                  String(o.value ?? '') === String(raw) || String(o.label ?? '') === String(raw)
                )
                if (match) labelScope[f.name] = match.label ?? match.value ?? raw
              }
            }
            let changed = false
            const updates: Record<string, any> = {}
            for (const f of calcFields) {
              // Skip isCalculated=false date fields on existing records — preserve DB value
              if (!this.isNew && f.isCalculated === false && f.fieldType === 'date' &&
                  this.values[f.name] !== null && this.values[f.name] !== undefined && this.values[f.name] !== '') continue
              try {
                const scope = { ...labelScope, ...updates }
                const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
                const vals = keys.map(k => scope[k])
                // eslint-disable-next-line no-new-func
                let result = new Function(...keys, `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`)(...vals)
                // a numeric field holds its own decimals (346.5 + 8.66 + 8.66 + 0.18 is 363.99999999999994
                // in JS) — same rounding as every other expression path, or "amount === totamt" fails
                if (f.fieldType === 'numeric' && typeof result === 'number' && Number.isFinite(result))
                  result = roundHalf(result, f.fieldDecimal ?? 2)
                if (result !== undefined && result !== null) {
                  updates[f.name] = result
                  labelScope[f.name] = result
                  changed = true
                }
              } catch { /* skip */ }
            }
            if (changed) {
              this.values = { ...this.values, ...updates }
              this.notify()
            }
          }, 50)
        }
      }
    }
  }

  // ── _resolveChainedPendingSelects ─────────────────────────────────────────
  // After a Select field resolves (companyname → option object), find any other
  // pending Select fields whose SQL params include this field, load their options
  // using the now-resolved param value, and resolve them too — cascading through
  // SVR chains like: companyname → cstatename → clustername → city.
  private async _resolveChainedPendingSelects(resolvedField: string, resolvedOpt: any) {
    const allFields = this.schema.documents.flatMap((d: any) => d.fields)
    // Find SVR-param-dependent Select fields that are still pending AND not already resolving
    const dependents = allFields.filter((f: any) => {
      if (!f.name || f.name === resolvedField) return false
      if (f.modeOfEntry !== 'Select') return false
      if (this.pendingSelectValues[f.name] === undefined) return false
      if (!f.sql?.sql?.trim()) return false
      // Check sql.params explicitly, OR auto-detect :tokens from SQL, OR SVR relations
      const storedP: string[] = Array.isArray(f.sql?.params) ? f.sql.params.filter((p: any) => typeof p === 'string' && p.trim()) : []
      const tokenP: string[] = storedP.length === 0
        ? (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
        : []
      const effectiveParams = storedP.length > 0 ? storedP : tokenP
      // Also check SVR-type relations (field depends on resolvedField as a filter param)
      const svrDep = (f.relations ?? []).some((r: any) => r.type === 'svr' && r.mapField === resolvedField)
      return effectiveParams.includes(resolvedField) || svrDep
    })
    if (!dependents.length) return

    // Build param snapshot using current values + newly resolved field
    const snap: Record<string, any> = {}
    // Get all grid document table names for array detection
    const _gridTables = new Set(this.schema.documents.filter((d: any) => d.asGrid).map((d: any) => d.tableName?.toLowerCase()))
    const _gridFieldMap: Record<string, any[]> = {}
    // Collect grid field names → all row values (label, comma-joined for IN params)
    for (const doc of this.schema.documents.filter((d: any) => d.asGrid)) {
      const rows: any[] = Array.isArray(this.values[doc.tableName]) ? (this.values[doc.tableName] as any[]) : []
      for (const field of (doc.fields ?? [])) {
        const fn = field.name?.toLowerCase()
        if (!fn) continue
        if (!_gridFieldMap[fn]) _gridFieldMap[fn] = []
        rows.forEach((row: any) => {
          const rv = row[field.name] ?? row[fn]
          const label = (rv && typeof rv === 'object' && 'label' in rv) ? rv.label : (rv ?? null)
          if (label !== null && label !== undefined && label !== '') _gridFieldMap[fn].push(String(label))
        })
      }
    }
    for (const [k, v] of Object.entries(this.values)) {
      if (Array.isArray(v) && _gridTables.has(k.toLowerCase())) continue // skip grid arrays
      snap[k] = (v && typeof v === 'object' && 'value' in v) ? (v as any).label ?? (v as any).value : v
    }
    // Inject grid field comma-joined values into snap (for IN (:param) SQL)
    for (const [fn, vals] of Object.entries(_gridFieldMap)) {
      if (vals.length > 0) {
        snap[fn] = [...new Set(vals)].join(',')
        console.debug('[FormService][GridSnap] field:', fn, '→', snap[fn])
      }
    }
    // Use the label for the just-resolved field (SQL comparison is by name)
    snap[resolvedField] = resolvedOpt.label ?? resolvedOpt.value
    console.debug('[FormService][SVR snap]', {
      resolvedField, resolvedOpt,
      snap_ponos: snap['ponos'],
      snap__ponos: snap['_ponos'],
      gridFieldMap: Object.fromEntries(Object.entries(_gridFieldMap).map(([k,v]) => [k, v.join(',')]))
    })

    for (const f of dependents) {
      try {
        const storedEffP: string[] = Array.isArray(f.sql?.params) ? f.sql.params.filter((p: any) => typeof p === 'string' && p.trim()) : []
        // every :param of the SQL (the stored list can miss some, e.g. :username) — same params as the
        // field's own options load, so both are one (deduplicated) request
        const tokenEffP: string[] = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
        const effectiveP: string[] = Array.from(new Set([...tokenEffP, ...storedEffP]))
        // application variables (username, login_company …) for params with no form value
        for (const p of effectiveP) {
          if (snap[p] === null || snap[p] === undefined || snap[p] === '') {
            const avs: any = (this as any).appVars ?? {}
            const avKey = Object.keys(avs).find(k => k.toLowerCase() === p.toLowerCase())
            const av = avKey === undefined ? undefined : avs[avKey]
            if (av !== null && av !== undefined && av !== '') snap[p] = av
          }
        }
        const allParamsReady = effectiveP.every((p: string) => (snap[p] !== null && snap[p] !== undefined && snap[p] !== '') || _isOptP(f.sql.sql, p))
        for (const p of effectiveP) if (snap[p] === undefined || snap[p] === '') snap[p] = null   // :param* empty → null
        if (!allParamsReady) continue

        // If no params and all grid row values for this field are already resolved option objects
        // (server pre-resolved FK) → skip SQL preload, adopt existing value as options
        if (effectiveP.length === 0) {
          const gridDocs = this.schema.documents.filter(d => d.asGrid)
                    const allResolved = gridDocs.every(gd => {
            const rows: any[] = Array.isArray(this.values[gd.tableName]) ? (this.values[gd.tableName] as any[]) : []
            const hasField = (gd.fields ?? []).some((gf: any) => gf.name === f.name)
            if (!hasField) return true
            return rows.every(row => {
              const v = row[f.name]
              return v === null || v === undefined || v === '' || (typeof v === 'object' && 'value' in v)
            })
          })
          if (allResolved) {
            // Already resolved — collect unique option objects from grid rows
            const optMap = new Map<string, any>()
            gridDocs.forEach(gd => {
              const rows: any[] = Array.isArray(this.values[gd.tableName]) ? (this.values[gd.tableName] as any[]) : []
              rows.forEach(row => {
                const v = row[f.name]
                if (v && typeof v === 'object' && 'value' in v) {
                  optMap.set(String(v.value), v)
                }
              })
            })
            if (optMap.size > 0) {
              this.storeFieldOptions(f.name, Array.from(optMap.values()), '')
            }
            continue
          }
        }

        const boundParams: Record<string, any> = {}
        for (const p of effectiveP) boundParams[p] = snap[p]

        console.debug('[FormService][SVR boundParams]', f.name, {
          sql: f.sql.sql?.slice(0,120),
          effectiveP,
          boundParams
        })

        this._loadDsInFlight.add(f.name)  // mark in-flight (blocks loadDatasource & useFieldOptions too)
        const res = await queryData(this.appName, f.sql.sql, boundParams, undefined, fieldSqlRef(this.schema?.name, f))
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        if (!rows.length) { if (!this._isOpenForm) this._loadDsInFlight.delete(f.name); continue }

        const srcField = (f.sql.sourceField ?? '').toLowerCase()
        const opts = rows.map((row: any) => {
          const cols = Object.keys(row)
          const valueCol = cols.find((c: string) => c.toLowerCase() === srcField) ?? cols[0]
          const labelCol = optLabelCol(f, cols, valueCol)
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const col of cols) opt[col] = row[col]
          return opt
        })

        // Store options via storeFieldOptions so listeners are notified immediately
        const snapshotKey = effectiveP.map((p: string) => `${p}=${String(snap[p] ?? '')}`).join('&')
        this.storeFieldOptions(f.name, opts, snapshotKey)

        // Try to match pending value
        const pending = this.pendingSelectValues[f.name]
        const pendingStr = String(pending).toLowerCase().trim()
        const matched2 = opts.find((o: any) =>
          String(o.value ?? '').toLowerCase().trim() === pendingStr ||
          String(o.label ?? '').toLowerCase().trim() === pendingStr ||
          Object.values(o).some((v: any) => v !== null && v !== undefined && String(v).toLowerCase().trim() === pendingStr)
        )
        if (matched2) {
          const next = { ...this.pendingSelectValues }
          delete next[f.name]
          this.pendingSelectValues = next
          this.values = { ...this.values, [f.name]: matched2 }
          if (!this._isOpenForm) this._loadDsInFlight.delete(f.name)
          if (!this._isOpenForm) this.notify()
          // Cascade further down the chain
          void this._resolveChainedPendingSelects(f.name, matched2)
        } else {
          if (!this._isOpenForm) this._loadDsInFlight.delete(f.name)
        }
      } catch (e) {
        this._loadDsInFlight.delete(f.name)
        console.warn('[_resolveChainedPendingSelects]', f.name, e)
      }
    }
  }

  // ── runSchemeActions ───────────────────────────────────────────────────────
  // Runs all schema.action[] entries whose event value matches eventValue.
  // targetField filters field-level events (OnFieldEnter, OnFieldValueChange, etc.)
  // — pass undefined for form-level events.
  // Returns false if any command signals a stop (e.g. confirm cancelled).
  async runSchemeActions(eventValue: number, targetField?: string, rowIdx?: number, extraScope?: Record<string, any>): Promise<boolean> {
    // Suppress cascading OnRowChange (17) fires that originate from setValue calls
    // inside scheme actions during applyFillRows. GridDocumentView fires them
    // explicitly per-row after clearing the flag.
    if (eventValue === 17 && this._suppressOnRowChange) return true
    // For DC-level events (OnRowChange, OnRowAdd etc.) called without an explicit rowIdx,
    // fall back to activeRowIndex so currentRow/rowIndex are always available in scope.
    if (rowIdx === undefined && targetField) {
      const dcForTarget = this.schema.documents.find(d => d.name === targetField && d.asGrid)
      if (dcForTarget) rowIdx = this.activeRowIndex[targetField] ?? undefined
    }
    const actions: any[] = this.schema.action ?? []
    const matching = actions.filter(a => {
      if (a.event !== eventValue) return false
      // Field-scoped events (OnFieldEnter/ValueChange/Exit/Click/Init/UserValueChange):
      // When a specific targetField is provided:
      //   - actions with a.targetField set MUST match exactly
      //   - actions with no a.targetField (blank/null) are SKIPPED — they belong to
      //     form-level OnFieldValueChange triggers, not a specific field's event
      // When no targetField is provided (form-level call):
      //   - only actions with no a.targetField run
      // OnOptionAfterLoad (25): untargeted action runs for ALL fields' option loads;
      // targeted action runs only for that specific field.
      if (eventValue === ACTION_EVENT.OnOptionAfterLoad) {
        if (a.targetField && targetField && a.targetField !== targetField) return false
        return true
      }
      const isFieldEvent = [9, 10, 11, 12, 21, 22, 23].includes(eventValue)
      if (isFieldEvent) {
        if (targetField) {
          // Specific field: action must target this exact field (or have no target = skip)
          if (!a.targetField) return false           // untargeted action — skip for field events
          if (a.targetField !== targetField) return false  // wrong field — skip
        } else {
          // Form-level call: only run untargeted actions
          if (a.targetField) return false
        }
      }
      // Row-scoped events: targetField is dc name — match similarly
      const isRowEvent = [14, 15, 16, 17, 18, 19, 20].includes(eventValue)
      if (isRowEvent && a.targetField && targetField && a.targetField !== targetField) return false
      return true
    })
    if (!matching.length) return true

    // Build row-aware scope if this is a grid field event
    let rowExtras: Record<string, any> = {}
    if (rowIdx !== undefined) {
      const self = this
      const fieldDoc = self.schema.documents.find(d =>
        d.asGrid && (
          d.fields.some(f => f.name === targetField) ||  // field event: targetField is a field name
          d.name === targetField                           // row event: targetField is the dc name
        )
      )
      if (fieldDoc) {
        const tblName = fieldDoc.tableName
        const gridRows: any[] = self.values[tblName] ?? []
        // For OnRowDelete: the row has already been removed from gridRows at this point,
        // so gridRows[rowIdx] is either undefined (deleted last row) or a different row
        // (rows shifted up). Use extraScope.deletedRow (the captured pre-delete snapshot)
        // as currentRow so field proxies (accountname, amount, etc.) reflect the
        // deleted row's actual data — not the shifted/undefined post-delete row.
        const currentRow = (eventValue === ACTION_EVENT.OnRowDelete && extraScope?.deletedRow)
          ? extraScope.deletedRow
          : (gridRows[rowIdx] ?? {})
        // makeProxy(fName) — proxy for the CURRENT (triggering) row
        // makeRowProxy(i, fName) — proxy for any row i (used in get_Fields iteration)
        const makeRowProxy = (i: number, fName: string) => {
          const fSchema = fieldDoc.fields.find((f: any) => f.name === fName)
          const update = (v: any) => {
            const updated = [...(self.values[tblName] ?? [])]
            updated[i] = { ...updated[i], [fName]: v }
            self.setGridRows(tblName, updated, fName, i)
          }
          const p: any = {
            get value() { return (self.values[tblName] ?? [])[i]?.[fName] },
            set value(v: any) { update(v) },
            getValue: () => (self.values[tblName] ?? [])[i]?.[fName],
            setValue: (v: any) => update(v),
            setReadonly: (v: boolean) => self._setGridFieldReadonly(fieldDoc.name, i, fName, v),
            setHidden: (v: boolean) => self._setGridFieldHidden(fieldDoc.name, i, fName, v),
            rowIndex: i, name: fName, caption: fSchema?.caption ?? fName,
          }
          Object.defineProperties(p, {
            readonly: {
              get() { return !!(self.rowOverrides[fieldDoc.name]?.[i]?.fieldOverrides?.[fName]?.readonly) },
              set(v: boolean) { self._setGridFieldReadonly(fieldDoc.name, i, fName, v) },
              enumerable: true, configurable: true,
            },
            hidden: {
              get() { return !!(self.rowOverrides[fieldDoc.name]?.[i]?.fieldOverrides?.[fName]?.hidden) },
              set(v: boolean) { self._setGridFieldHidden(fieldDoc.name, i, fName, v) },
              enumerable: true, configurable: true,
            },
          })
          return p
        }
        // OnRowDelete: the row is already gone, so index rowIdx now holds the NEXT row (or
        // nothing). Bare field proxies (amount.value) must read the deleted row's snapshot —
        // `tot.value = tot.value - amount.value` subtracted the wrong row — and writing to a
        // deleted row is ignored (it used to patch the next row, or add a phantom last row).
        const deletedSnap = (eventValue === ACTION_EVENT.OnRowDelete && extraScope?.deletedRow) ? extraScope.deletedRow : null
        const makeDeletedProxy = (fName: string) => {
          const fSchema = fieldDoc.fields.find((f: any) => f.name === fName)
          const ignore = () => console.warn(`[OnRowDelete] "${fName}" belongs to the deleted row — set ignored`)
          return {
            get value() { return deletedSnap[fName] }, set value(_v: any) { ignore() },
            getValue: () => deletedSnap[fName], setValue: (_v: any) => ignore(),
            setReadonly: () => {}, setHidden: () => {}, readonly: false, hidden: false,
            rowIndex: rowIdx, name: fName, caption: fSchema?.caption ?? fName,
          }
        }
        const makeProxy = (fName: string) => deletedSnap ? makeDeletedProxy(fName) : makeRowProxy(rowIdx, fName)
        // Row-aware DC proxy
        const rowDCProxy: any = {
          get name() { return fieldDoc.name },
          get values() { return self.values[tblName] ?? [] },
          get count() { return (self.values[tblName] ?? []).length },

          get rows() { return self.buildScopeRows(fieldDoc.name, tblName) },
          async addRow(d: any): Promise<void> {
            const existing: any[] = [...((self.values as any)[tblName] ?? [])]
            const newRow: any = { [`${tblName}id`]: 0 }
            for (const f of fieldDoc.fields ?? []) newRow[f.name] = f.defaultValue ?? null
            // Optionally seed fields from d: { fieldname: value | expr }
            const rowScope = { ...self.appVars, ...self.values, ...newRow }
            for (const [k, v] of Object.entries(d ?? {})) {
              newRow[k] = typeof v === 'string' ? evalExpr(v, { ...rowScope, ...newRow }) ?? v : v
            }
            const newRowIdx = existing.length
            existing.push(newRow)
            self.setGridRows(tblName, existing)
            self.setActiveRowIndex(fieldDoc.name, newRowIdx)
            void self.runSchemeActions(ACTION_EVENT.OnRowAdd, fieldDoc.name)
            self.fireDCEvent(fieldDoc.name, 'onRowAdd')
            // Fire OnRowChange so dc-level OnRowChange actions run for the new row
            void self.runSchemeActions(ACTION_EVENT.OnRowChange, fieldDoc.name, newRowIdx)
            // Fire OnFieldInit for every field — SmartField normally does this on mount,
            // but scheme-driven addRow never activates the row in the UI so no mount occurs.
            for (const f of fieldDoc.fields ?? []) {
              if (f.name) self.fireFieldEvent(f.name, 'init', newRowIdx)
            }
          },
          // fillData(name, confirm?, params?) — trigger a named dcFillData entry
          // dc2.fillData('fill1')                           → with confirm dialog
          // dc2.fillData('fill1', false)                   → skip confirm
          // dc2.fillData('fill1', false, {erpsourceid:100}) → skip confirm + extra params
          fillData(fillName: string, confirm: boolean = true, params?: Record<string, any>) {
            const handler = self._fillHandlers[fieldDoc.name]
            // Inject _parentRow so resolveFillParams can use it for popgrid context params
            // (e.g. :stno from the dc2 row that opened dc3 popgrid)
            const parentCtx = self._popEventParentRow ?? {}
            const mergedParams = Object.keys(parentCtx).length
              ? { ...parentCtx, ...(params ?? {}) }
              : params
            if (handler) handler(fillName, confirm, mergedParams)
            else console.warn('[fillData] no handler registered for', fieldDoc.name)
          },
          getField: (n: string) => makeProxy(n),
          getRow: (i: number) => self.buildDCProxy(fieldDoc.name).getRow(i),
          activate: () => self.buildDCProxy(fieldDoc.name).activate(),
          focus: (fName: string, rowIndex?: number) => self.buildDCProxy(fieldDoc.name).focus(fName, rowIndex),
          eachRow: (cb: (row: any, i: number) => void) => self.buildScopeRows(fieldDoc.name, tblName).forEach((r: any, i: number) => cb(r, i)),
          // bulk updates (same as the full DC proxy)
          setValues: (list: any[]) => self.buildDCProxy(fieldDoc.name).setValues(list),
          batch: (fn: () => any) => self.batchNotify(fn),

          // ── sumBy(fieldName) ────────────────────────────────────────────────
          sumBy(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            return rows.reduce((sum, row) => {
              const v = row[fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              return isNaN(num) ? sum : sum + num
            }, 0)
          },

          // ── sumWhereBy(match, valueKey) ─────────────────────────────────────
          sumWhereBy(
            match: (row: any, index: number) => boolean,
            valueKey: string | ((row: any, index: number) => number),
          ): number {
            const rows: any[] = self.values[tblName] ?? []
            return rows.reduce((sum, row, index) => {
              if (!match(row, index)) return sum
              const num = typeof valueKey === 'function'
                ? valueKey(row, index)
                : (() => {
                  const v = row[valueKey]
                  const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
                  return Number(raw)
                })()
              return isNaN(num) ? sum : sum + num
            }, 0)
          },

          // ── sumWhere(matchKey, matchValue, valueKey) ────────────────────────
          // matchValue can be:
          //   - a primitive: sum rows where row[matchKey] === matchValue
          //   - an array (e.g. from dc2.typeofsup proxy): match any element
          //   - a string field name (legacy): used as match value directly
          sumWhere(matchKey: string, matchValue: any, valueKey: string): number {
            const rows: any[] = self.values[tblName] ?? []
            // Unwrap synthetic option objects {value,label} that evalRowExprField
            // injects for Select fields — String({value,label}) = '[object Object]'
            const unwrapMV = (mv: any): any => {
              if (mv && typeof mv === 'object' && !Array.isArray(mv)) {
                return mv.value ?? mv.label ?? mv
              }
              return mv
            }
            const matchArr = Array.isArray(matchValue) ? matchValue.map(unwrapMV) : null
            const resolvedMV = matchArr ? matchArr : unwrapMV(matchValue)
            return rows.reduce((sum, row) => {
              const cellVal = row[matchKey]
              const isObj = cellVal && typeof cellVal === 'object' && 'value' in cellVal
              const cellRaw   = isObj ? cellVal.value ?? cellVal.label : cellVal
              const cellLabel = isObj ? cellVal.label : undefined
              // Match by value OR label — supports both FK id and display text matching
              const matchOne = (mv: any) => {
                const mvStr = String(mv ?? '')
                return String(cellRaw ?? '') === mvStr ||
                  (cellLabel !== undefined && String(cellLabel ?? '').toLowerCase() === mvStr.toLowerCase())
              }
              const matched = Array.isArray(resolvedMV) ? resolvedMV.some(matchOne) : matchOne(resolvedMV)
              if (!matched) return sum
              const v = row[valueKey]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              return isNaN(num) ? sum : sum + num
            }, 0)
          },

          // ── sumWhereTill(valueKey, where, till, maxCount, maxSum, reverse) ──
          sumWhereTill(
            valueKey: string,
            where: (row: any, index: number) => boolean,
            till: (row: any, index: number) => boolean,
            maxCount: number = Infinity,
            maxSum: number = Infinity,
            reverse: boolean = false,
          ): number {
            const allRows: any[] = self.values[tblName] ?? []
            const rows = reverse ? [...allRows].reverse() : allRows
            // Unwrap Select option objects so user where() callbacks can compare
            // plain strings: row.itemdesc === itemdesc (not {value,label} === string)
            const unwrapRow = (row: any) => {
              const out: any = {}
              for (const k of Object.keys(row)) {
                const v = row[k]
                out[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
                  ? (v.label ?? v.value ?? v)
                  : v
              }
              return out
            }
            let sum = 0
            let count = 0
            for (let i = 0; i < rows.length; i++) {
              const row = rows[i]
              const flat = unwrapRow(row)
              if (till(flat, i) || sum >= maxSum || count >= maxCount) break
              if (where(flat, i)) {
                const v = row[valueKey]
                const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
                const num = Number(raw)
                if (!isNaN(num)) { sum += num; count++ }
              }
            }
            return sum
          },

          // ── GetMaxIndex(fieldName) ────────────────────────────────────────
          // Returns the row INDEX where fieldName has the maximum numeric value.
          // Usage: dc2.GetMaxIndex('amount')  → row index (0-based) with highest amount
          // Returns -1 if no rows or field has no numeric values.
          GetMaxIndex(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            let maxVal = -Infinity
            let maxIdx = -1
            for (let i = 0; i < rows.length; i++) {
              const v = rows[i][fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              if (!isNaN(num) && num > maxVal) { maxVal = num; maxIdx = i }
            }
            return maxIdx
          },

          // ── GetMinIndex(fieldName) ────────────────────────────────────────
          // Returns the row INDEX where fieldName has the minimum numeric value.
          // Usage: dc2.GetMinIndex('amount')  → row index (0-based) with lowest amount
          // Returns -1 if no rows or field has no numeric values.
          GetMinIndex(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            let minVal = Infinity
            let minIdx = -1
            for (let i = 0; i < rows.length; i++) {
              const v = rows[i][fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              if (!isNaN(num) && num < minVal) { minVal = num; minIdx = i }
            }
            return minIdx
          },

          // ── GetMax(fieldName) ─────────────────────────────────────────────
          // Returns the maximum numeric VALUE of fieldName across all rows.
          // Usage: dc2.GetMax('amount')  → highest amount number
          // Returns 0 if no rows or no numeric values.
          GetMax(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            let maxVal = -Infinity
            let found = false
            for (const row of rows) {
              const v = row[fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              if (!isNaN(num)) { if (num > maxVal) maxVal = num; found = true }
            }
            return found ? maxVal : 0
          },

          // ── GetMin(fieldName) ─────────────────────────────────────────────
          // Returns the minimum numeric VALUE of fieldName across all rows.
          // Usage: dc2.GetMin('amount')  → lowest amount number
          // Returns 0 if no rows or no numeric values.
          GetMin(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            let minVal = Infinity
            let found = false
            for (const row of rows) {
              const v = row[fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              if (!isNaN(num)) { if (num < minVal) minVal = num; found = true }
            }
            return found ? minVal : 0
          },

          // ── GetIndexValue(index, fieldName, 'label'|'value'|'raw') ────────
          // Returns a field's value from a specific row by index.
          // Third param:
          //   'label'  → display label (for Select/FK fields)
          //   'value'  → stored value/id (for Select/FK fields)
          //   'raw'    → raw cell data as-is (default)
          // Usage:
          //   dc2.GetIndexValue(2, 'item', 'label')  → label of item in row 2
          //   dc2.GetIndexValue(0, 'amount', 'value') → amount value in row 0
          //   dc2.GetIndexValue(rowIdx, 'qty', 'raw') → raw qty in that row
          // Returns null if index out of range or field not found.
          GetIndexValue(index: number, fieldName: string, type: 'label' | 'value' | 'raw' = 'raw'): any {
            const rows: any[] = self.values[tblName] ?? []
            if (index < 0 || index >= rows.length) return null
            const row = rows[index]
            const v = row[fieldName]
            if (v === undefined || v === null) return null
            if (v && typeof v === 'object' && 'value' in v) {
              if (type === 'label') return v.label ?? v.value ?? null
              if (type === 'value') return v.value ?? null
              return v  // raw
            }
            // Plain primitive — a record loaded from the DB stores the FK id only.
            // Resolve the display text so 'label' gives "IRONING", not 10000000000328.
            if (type === 'label') return resolveCellLabel(self, row, fieldName, v, rows)
            return v
          },

          // ── GetFieldSum(fieldName) ────────────────────────────────────────
          // Sum all numeric values of a field (alias: same as total() but on DC proxy).
          // Usage: dc2.GetFieldSum('amount')  → total of amount column
          GetFieldSum(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            return rows.reduce((sum, row) => {
              const v = row[fieldName]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              const num = Number(raw)
              return isNaN(num) ? sum : sum + num
            }, 0)
          },

          // ── GetFieldCount(fieldName) ──────────────────────────────────────
          // Count rows where fieldName is non-empty / non-null / non-zero.
          // Usage: dc2.GetFieldCount('item')  → rows that have item filled
          GetFieldCount(fieldName: string): number {
            const rows: any[] = self.values[tblName] ?? []
            return rows.filter(row => {
              const v = row[fieldName]
              if (v === null || v === undefined || v === '') return false
              if (v && typeof v === 'object' && 'value' in v) return v.value !== null && v.value !== ''
              return true
            }).length
          },

          // ── FindRowIndex(fieldName, matchValue) ───────────────────────────
          // Returns the FIRST row index where fieldName equals matchValue.
          // Matches by value OR label for Select/FK fields.
          // Usage: dc2.FindRowIndex('item', 'YARN001')  → first row index with that item
          // Returns -1 if not found.
          FindRowIndex(fieldName: string, matchValue: any): number {
            const rows: any[] = self.values[tblName] ?? []
            const target = String(matchValue ?? '')
            for (let i = 0; i < rows.length; i++) {
              const v = rows[i][fieldName]
              if (v && typeof v === 'object' && 'value' in v) {
                if (String(v.value ?? '') === target || String(v.label ?? '').toLowerCase() === target.toLowerCase()) return i
              } else {
                if (String(v ?? '') === target) return i
              }
            }
            return -1
          },

          // ── GetDelimiter(fieldName, type, separator) ──────────────────────
          // Joins all row values of fieldName into a single delimited string.
          // type:      'label'  → display text (for Select/FK fields)
          //            'value'  → stored id/value (for Select/FK fields)
          //            'raw'    → cell as-is (default)
          // separator: any string — default ','
          // Skips empty/null values automatically.
          // Usage:
          //   dc2.GetDelimiter('size', 'label', ',')   → "S,M,L"
          //   dc2.GetDelimiter('size', 'value', ' | ') → "1 | 2 | 3"
          //   dc2.GetDelimiter('qty',  'raw',   '-')   → "10-20-30"
          GetDelimiter(fieldName: string, type: 'label' | 'value' | 'raw' = 'raw', separator: string = ','): string {
            const rows: any[] = self.values[tblName] ?? []
            const parts: string[] = []
            for (const row of rows) {
              const v = row[fieldName]
              if (v === null || v === undefined || v === '') continue
              let out: any
              if (v && typeof v === 'object' && 'value' in v) {
                if (type === 'label') out = v.label ?? v.value
                else if (type === 'value') out = v.value
                else out = v.label ?? v.value
              } else {
                out = v
              }
              const str = String(out ?? '').trim()
              if (str !== '') parts.push(str)
            }
            return parts.join(separator)
          },

          setValue(rowIndex: number, fieldName: string, value: any) {
            const rows: any[] = [...(self.values[tblName] ?? [])]
            if (rowIndex >= 0 && rowIndex < rows.length) {
              let updated = { ...rows[rowIndex], [fieldName]: value }
              // Apply Fill logic — mirrors setCell in GridDocumentView
              const docFields = fieldDoc?.fields ?? []
              if (value && typeof value === 'object' && !Array.isArray(value)) {
                const fillFields = docFields.filter(
                  (f: any) => f.modeOfEntry === 'Fill' && f.fillSource === fieldName && f.fillTarget
                )
                for (const ff of fillFields) {
                  const target = (ff as any).fillTarget!
                  const colVal = resolveFillColVal(value as any, target)
                  if (colVal !== undefined) updated = { ...updated, [(ff as any).name]: colVal }
                }
              } else if (value === null || value === undefined) {
                const fillFields = docFields.filter(
                  (f: any) => f.modeOfEntry === 'Fill' && f.fillSource === fieldName
                )
                for (const ff of fillFields) {
                  updated = { ...updated, [(ff as any).name]: null }
                }
              }
              rows[rowIndex] = updated
              self.setGridRows(tblName, rows, fieldName, rowIndex)
            }
          },

          // ── deleteRow(rowIndex) ───────────────────────────────────────────
          // Remove a specific row by index. Fires OnRowDelete scheme action.
          // deletedRow is injected into scope so scripts can access the removed record.
          // Oracle compat: dc2.deleteRow(0)  dc2.deleteRow(rowIndex)
          deleteRow(rowIndex: number): void {
            const rows: any[] = [...(self.values[tblName] ?? [])]
            if (rowIndex < 0 || rowIndex >= rows.length) return
            // Capture the row BEFORE deletion so scheme actions can access it
            const deletedRow = { ...rows[rowIndex] }
            rows.splice(rowIndex, 1)
            self._shiftRowStateOnDelete(fieldDoc.name, tblName, rowIndex)
            self.setGridRows(tblName, rows)
            // Restore post-delete rows BEFORE firing so dc2.values shows
            // the correct post-delete count inside OnRowDelete scripts.
            // deletedRow is passed via extraScope so scripts can still read it.
            ;(self.values as any)[tblName] = rows
            void self.runSchemeActions(ACTION_EVENT.OnRowDelete, fieldDoc.name, rowIndex, { deletedRow })
            self.fireDCEvent(fieldDoc.name, 'onRowDelete')
          },

          // ── clear() ──────────────────────────────────────────────────────
          // Remove ALL rows from this DC.
          // Oracle compat: dc2.clear()
          clear(): void {
            self.setGridRows(tblName, [])
            self.notify()
          },

          getFields(fieldname: string, filterFn?: (row: any, idx: number) => boolean, mapField?: string): any[] {
            const rows: any[] = self.values[tblName] ?? []
            const result: any[] = []
            for (let i = 0; i < rows.length; i++) {
              if (filterFn && !filterFn(rows[i], i)) continue
              result.push(makeRowProxy(i, mapField ?? fieldname))
            }
            return result
          },
          get_Fields(baseField: string, ...args: any[]): any[] {
            if (args.length < 1) return []
            const allRows: any[] = self.values[tblName] ?? []
            const mapField = args[args.length - 1]
            const config = args.slice(0, -1)
            // Build filters: [{field, fn}, ...]
            const filters: { field: string; fn: Function }[] = []
            if (typeof config[0] === 'function') filters.push({ field: baseField, fn: config[0] })
            for (let i = 1; i < config.length; i += 2) {
              if (typeof config[i] === 'string' && typeof config[i + 1] === 'function')
                filters.push({ field: config[i], fn: config[i + 1] })
            }
            const result: any[] = []
            for (let i = 0; i < allRows.length; i++) {
              const row = allRows[i]
              let valid = true
              for (const { field: fName, fn } of filters) {
                // Pass row-specific proxy so f.value reads row i, not current row
                if (!fn(makeRowProxy(i, fName), row, i)) { valid = false; break }
              }
              if (!valid) continue
              if (mapField === '*') {
                for (const f of (fieldDoc.fields ?? [])) result.push(makeRowProxy(i, f.name))
              } else {
                result.push(makeRowProxy(i, mapField))
              }
            }
            return result
          },
        }
        rowExtras[fieldDoc.name] = rowDCProxy
        rowExtras[`$${fieldDoc.name}`] = rowDCProxy
        // Row-aware proxies for all grid fields (override header-level proxies)
        for (const gf of (fieldDoc.fields ?? [])) {
          if (gf.name) {
            rowExtras[gf.name] = makeProxy(gf.name)
            rowExtras[`$${gf.name}`] = makeProxy(gf.name)
          }
        }
        rowExtras['rowIndex'] = rowIdx
        rowExtras['$rowIndex'] = rowIdx   // alias for getRowValue context
        rowExtras['$dcName']   = fieldDoc.name  // DC name for getRowValue context
        rowExtras['currentRow'] = currentRow
        // deletedRow — alias for currentRow, available in OnRowDelete scripts
        // so scripts can access the removed record: console.log(deletedRow.amount)
        rowExtras['deletedRow'] = currentRow
      }
    }
    // For valueChange: inject serial so runQuery can detect stale slow-network responses
    if (eventValue === ACTION_EVENT.OnFieldValueChange && targetField) {
      const _sk = rowIdx !== undefined ? `${targetField}:${rowIdx}` : targetField
      rowExtras['__fieldSerialKey'] = _sk
      rowExtras['__fieldSerial']    = this._fieldEventSerial[_sk] ?? 0
    }
    const scope = this.buildEventScope({ ...rowExtras, ...(extraScope ?? {}) })
    for (const action of matching) {
      // css-dev → Action → "Show loading": overlay while this action runs
      const loading = !!(action as any).showLoading
      if (loading) showLoading((action as any).loadingText || `${action.caption || action.name || 'Please wait'}…`)
      try {
        for (const cmd of action.commands ?? []) {
          if (!await runActionCommand(cmd, scope, this)) return false
        }
      } finally {
        if (loading) hideLoading()
      }
    }
    return true
  }

  async runActionByKey(actionKey: string): Promise<boolean> {
    const action = (this.schema.action ?? []).find(a => a.key === actionKey)
    if (!action) return true
    const scope = this.buildEventScope()
    const loading = !!(action as any).showLoading
    if (loading) showLoading((action as any).loadingText || `${action.caption || action.name || 'Please wait'}…`)
    try {
      for (const cmd of action.commands ?? []) {
        if (!await runActionCommand(cmd, scope, this)) return false
      }
    } finally {
      if (loading) hideLoading()
    }
    return true
  }


  // ── _uploadPendingRegisterImages ──────────────────────────────────────────
  /** Upload attachments staged on a new record (svc.attachments with a File, not yet on the
   *  server) — the same call the toolbar's Save makes, for saves started from a script. */
  async _uploadStagedAttachments(recid: number): Promise<void> {
    const pending = (this.attachments ?? []).filter((a: any) => a.file && !a.exists)
    if (!pending.length || !recid || recid <= 0) return
    const name = this.schema?.name?.trim() ?? ''
    const form = new FormData()
    pending.forEach((f: any) => form.append('files', f.file, f.filename))
    await apiInstance.post(`/api/app-users/${this.appName}/forms/${name}/${recid}/attachments`, form,
      { headers: { 'Content-Type': 'multipart/form-data' } })
    const done = new Set(pending.map((p: any) => p.filename))
    this.setAttachments((this.attachments ?? []).map((a: any) =>
      done.has(a.filename) ? { ...a, file: null, exists: true, status: 'done' } : a))
  }

  // After saveForm, upload any register image fields that have _pending_: prefix.
  // The _pending_: prefix means: "captured but waiting for recid before upload."
  async _uploadPendingRegisterImages(recid: number): Promise<void> {
    if (!recid || recid <= 0) {
      console.warn('[registerImage] skipped — invalid recid:', recid)
      return
    }
    const allFields = this.schema.documents.flatMap(d => d.fields)
    // Handle all imgUpload/camera fields with _pending_: prefix (not just imageMode='register')
    const registerFields = allFields.filter(f =>
      f.imageMode === 'register' || f.imgUpload || f.camera || (f as any).isImage || f.modeOfEntry === 'Image'
    )
    if (!registerFields.length) return

    const screenName = this.schema.name
    const updates: Record<string, string> = {}
    for (const f of registerFields) {
      const val = this.values[f.name]
      if (!val || typeof val !== 'string' || !val.startsWith('_pending_:')) continue
      const base64 = val.slice(10)
      // Detect extension
      const matchExt = base64.match(/^data:image\/([\w]+);base64,/)
      const ext = matchExt ? (matchExt[1] === 'jpeg' ? 'jpg' : matchExt[1]) : 'jpg'
      const fileName = `${f.name}.${ext}`
      try {
        const res = await apiInstance.post(
          `/api/app-users/${this.appName}/screen/${screenName}/image/${recid}`,
          { image: base64, fileName },
          { headers: { 'Content-Type': 'application/json' } }
        )
        if (res.data?.status) {
          this.values[f.name] = res.data.path
          updates[f.name] = res.data.path
        } else {
          this.values[f.name] = base64
          updates[f.name] = base64
        }
      } catch (e) {
        console.error('[registerImage] upload failed:', e)
        this.values[f.name] = base64
        updates[f.name] = base64
      }
    }

    // Update DB with image paths using PATCH
    if (Object.keys(updates).length && recid > 0) {
      try {
        await apiInstance.patch(
          `/api/app-users/${this.appName}/form/${this.schema.name}/${recid}`,
          updates
        )
      } catch (e) {
        console.warn('[registerImage] DB path update failed:', e)
      }
    }
  }



  // ── _runApiCalls ──────────────────────────────────────────────────────────
  // Fire all API calls whose triggerEvent matches eventValue.
  // Delegates to ApiCallRunner which handles interpolation, fetch, and response mapping.
  // Always called AFTER scheme actions so field values from actions are already applied.
  // Non-blocking: returns a Promise but callers fire-and-forget for sync events.
  async _runApiCalls(eventValue: number, targetField?: string, rowIdx?: number): Promise<void> {
    // For grid field events, flatten the triggering row into the snapshot so
    // ${natofpay} and other row-level fields resolve in URL/body interpolation.
    let rowData: Record<string, any> | undefined
    if (targetField !== undefined && rowIdx !== undefined) {
      const fieldDoc = this.schema.documents.find(
        d => d.asGrid && d.fields.some(f => f.name === targetField)
      )
      if (fieldDoc) {
        const rawRow = (this.values[fieldDoc.tableName] ?? [])[rowIdx] ?? {}
        // Unwrap option objects so ${natofpay} gives display label, not [object Object]
        rowData = {}
        for (const [k, v] of Object.entries(rawRow)) {
          rowData[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'label' in v)
            ? (v as any).label ?? (v as any).value ?? v
            : v
        }
      }
    }
    await runApiCallsForEvent(
      this.schema.apiCalls,
      eventValue,
      this.values,
      this.appVars,
      // onFieldSet — write response values back into the form
      (field, value) => {
        this.setFieldValue(field, value)
      },
      // onVarSet — store raw response in appVars
      (varName, value) => {
        (this.appVars as any)[varName] = value
        this.notify()
      },
      targetField,
      rowData,
    )
  }

  // ── Compiled scheme functions ─────────────────────────────────────────────
  // Lazily compiled from schema.functions.code on first access.
  // Each exported name becomes a callable entry: { formatDate, getPartyLOD, … }
  private _schemeFunctions: Record<string, (...args: any[]) => any> | null = null

  private _compileSchemeFunctions(): Record<string, (...args: any[]) => any> {
    if (this._schemeFunctions) return this._schemeFunctions
    const fnDef = this.schema.functions
    if (!fnDef?.code?.trim() || !fnDef.exports?.length) {
      this._schemeFunctions = {}
      return this._schemeFunctions
    }
    // runQuery — available inside scheme function bodies as: await runQuery(sql, params)
    const runQuery = async (sql: string, params: Record<string, any> = {}) => {
      const res = await queryData(this.appName, sql, params)
      return res.data?.rows ?? res.data?.data ?? []
    }
    const exported: Record<string, (...args: any[]) => any> = {}
    try {
      // Flatten exports — support both array-of-strings and comma-separated strings
      const names = fnDef.exports
        .flatMap((e: string) => e.split(',').map((s: string) => s.trim()))
        .filter(Boolean)
      // Normalise shorthand method syntax that users write without 'function' keyword:
      //   TestFn() { ... }              → function TestFn() { ... }
      //   async getBarcode() { ... }    → async function getBarcode() { ... }
      // Only match lines where the ENTIRE line (after indent) starts with an identifier
      // followed immediately by ( — not arrow functions, assignments, or IIFE patterns.
      const normaliseCode = (code: string): string =>
        code.replace(
          /^([ \t]*)(async\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(\([^)]*\))\s*\{/gm,
          (_match: string, indent: string, asyncKw: string = '', name: string, args: string) => {
            const trimmed = _match.trimStart()
            // Skip: already a function/class/comment/arrow/assignment
            if (/^(function|async\s+function|class|\/\/|\*|const|let|var|return|if|else|for|while|switch|try|throw|new|export|import)/.test(trimmed)) return _match
            // Skip: assignment patterns like `name = (` or `name: (`
            if (/^[a-zA-Z_$][a-zA-Z0-9_$]*\s*[=:]/.test(trimmed)) return _match
            // Skip: IIFE or expression patterns starting with special chars
            if (/^[;([\-+!~]/.test(trimmed)) return _match
            return `${indent}${asyncKw}function ${name}${args}{`
          }
        )

      // Execute the code block in a scope that provides runQuery, then extract
      // each exported function by name from the local scope.
      const wrapperSrc = `
        ${normaliseCode(fnDef.code)}
        return { ${names.map((n: string) => `"${n}": typeof ${n} !== 'undefined' ? ${n} : undefined`).join(', ')} }
      `
      // eslint-disable-next-line no-new-func
      const runner = new Function('runQuery', wrapperSrc)
      const result = runner(runQuery)
      for (const name of names) {
        if (typeof result[name] === 'function') {
          exported[name] = result[name]
        }
      }
    } catch (e) {
      console.warn('[FormService] scheme functions compile error:', e)
    }
    this._schemeFunctions = exported
    return this._schemeFunctions
  }

  // ── fireDCEvent ────────────────────────────────────────────────────────────
  // Fires a document-level event from doc.events when the script is present.
  fireDCEvent(docName: string, eventKey: string) {
    const doc = this.schema.documents.find(d => d.name === docName)
    if (!doc) return
    const fn = doc.events?.[eventKey]
    if (!fn?.trim()) return
    runEvent(fn, this.buildEventScope())
  }

  // ── Expression scope ──────────────────────────────────────────────────────
  private get scope(): Record<string, any> {
    return { ...this.appVars, ...this.values, $form: this, $service: this }
  }

  // ── Control evaluations ───────────────────────────────────────────────────
  private evalSaveCtrl() { return !this.schema.saveCtrl ? true : !!evalExpr(this.schema.saveCtrl, this.scope) }
  private evalDeleteCtrl() { return !this.schema.delCtrl ? true : !!evalExpr(this.schema.delCtrl, this.scope) }
  /** Cancel Expression (Form Properties): empty → allowed; otherwise its result (on the saved record) */
  private evalCancelCtrl() { const e = (this.schema as any).cancelCtrl; return !e || !String(e).trim() ? true : !!evalExpr(String(e), this.scope) }
  cancelControl = true
  /** Form View Hidden Expression (Form Properties): true → List view hides its "Form View" button.
   *  Empty / error → shown. Scope = app variables (username, login_*, role …) + current form values. */
  isFormViewHidden(): boolean {
    const e = this.schema.formViewHideCtrl
    if (!e || !String(e).trim()) return false
    return evalExpr(String(e), this.scope) === true
  }
  /** Watermark (Form Properties → Watermark Expression / Watermark Style).
   *  The expression returns the caption, or an object that also carries its look:
   *    cancel == 'T' ? 'CANCELLED' : ''
   *    status == 'Approved' ? { text: 'APPROVED', color: '#16a34a' } : ''
   *  Empty / false / error → no watermark. Style precedence:
   *  built-in default → Watermark Style (form) → the object the expression returned.
   *  With no colour given, the caption picks it: approved/paid green, cancelled/rejected red,
   *  draft/pending amber, copy/duplicate slate. */
  watermark(): { text: string; color: string; opacity: number; angle: number; size: number; border: boolean } | null {
    const e = (this.schema as any).watermarkCtrl
    if (!e || !String(e).trim()) return null
    let r: any
    try { r = evalExpr(String(e), this.scope) } catch { return null }
    if (r === true || r === false || r == null) return null       // a bare condition is not a caption
    const fromExpr: any = (typeof r === 'object') ? r : { text: r }
    const text = String(fromExpr.text ?? '').trim()
    if (!text) return null

    let fromForm: any = {}
    const styleRaw = (this.schema as any).watermarkStyle
    if (styleRaw && String(styleRaw).trim()) {
      try { fromForm = JSON.parse(String(styleRaw)) } catch { fromForm = {} }
    }
    const t = text.toLowerCase()
    const autoColor =
      /cancel|reject|void|fail|overdue|unpaid|block/.test(t) ? '#dc2626' :
      /approv|paid|complete|success|verified|settled|closed/.test(t) ? '#16a34a' :
      /draft|pending|hold|review|await/.test(t) ? '#d97706' :
      /copy|duplicate|original|sample/.test(t) ? '#475569' : '#dc2626'
    const num = (v: any, def: number) => { const n = Number(v); return isFinite(n) ? n : def }
    return {
      text,
      color:   String(fromExpr.color   ?? fromForm.color   ?? autoColor),
      opacity: num(fromExpr.opacity    ?? fromForm.opacity, 0.13),
      angle:   num(fromExpr.angle      ?? fromForm.angle,  -28),
      size:    num(fromExpr.size       ?? fromForm.size,   100),
      border:  (fromExpr.border ?? fromForm.border) === undefined ? true
               : !!(fromExpr.border ?? fromForm.border),
    }
  }
  private evalReadonlyCtrl() { return !this.schema.readonlyCtrl ? false : !!evalExpr(this.schema.readonlyCtrl, this.scope) }

  get canSave() { return !this.readonly && this.saveControl && this.modified }
  // ── Screen-level CRUD permissions (set by FormServiceProvider) ────────────
  screenPerms: { canNew: boolean; canView: boolean; canEdit: boolean; canDelete: boolean; canAll: boolean } | null = null

  get permCanNew()    { return this.screenPerms == null || this.screenPerms.canNew }
  get permCanView()   { return this.screenPerms == null || this.screenPerms.canView }
  get permCanEdit()   { return this.screenPerms == null || this.screenPerms.canEdit }
  get permCanDelete() { return this.screenPerms == null || this.screenPerms.canDelete }
  get permCanAll()    { return this.screenPerms == null || this.screenPerms.canAll }

  // Override the effective readonly state: canEdit=false forces readonly on loaded records
  get effectiveReadonly() {
    return this.readonly || (!this.isNew && !this.permCanEdit)
  }

  get canDelete() { return !this.readonly && !(!this.permCanDelete) && this.deleteControl && !this.isNew && !this.isCancelled }
  /** Record marked cancelled (cancel = 'T') — shown with a CANCELLED badge and opened read-only */
  get isCancelled() { const c = (this.values as any).cancel; return !this.isNew && (c === 'T' || c === 't' || c === true) }
  /** Cancel button: Form Properties → Cancel on, an opened record that is not cancelled / read-only, edit permission */
  get canCancel() { return !!(this.schema as any).allowCancel && !this.isNew && !this.isCancelled && !this.readonly && this.permCanEdit && this.cancelControl }
  isCancelling = false
  /** Cancel the opened record (and what it posted) on the server, then re-open it */
  async cancelRecord(): Promise<void> {
    if (!this.canCancel) throw new Error('Cancel not allowed')
    if (this.isCancelling) throw new Error('Already cancelling')
    const id = this.recid
    // OnBeforeCancel (form action event 26): an action returning false stops the cancel
    const proceed = await this.runSchemeActions(ACTION_EVENT.OnBeforeCancel)
    if (!proceed) return
    this.isCancelling = true; this.notify()
    try {
      const res = await apiInstance.post(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}/${id}/cancel`, {})
      if (!res.data?.status) throw new Error(res.data?.error?.errMessage ?? 'Cancel failed')
      void this._auditPost('cancel', [], id)
      await this.openForm(id)
      // OnAfterCancel (form action event 27): runs on the reloaded, cancelled record
      void this.runSchemeActions(ACTION_EVENT.OnAfterCancel)
    } catch (e: any) {
      throw new Error(e?.response?.data?.error?.errMessage ?? e?.message ?? 'Cancel failed')
    } finally {
      this.isCancelling = false; this.notify()
    }
  }
  get recid() { return Number(this.values.recid ?? 0) }

  // ── Status badge helpers ──────────────────────────────────────────────────

  /** Add or update a named status badge */
  setStatus(status: FormStatus) {
    this.status = { ...this.status, [status.name]: status }
    this.notify()
  }

  /** Remove a named status badge */
  removeStatus(name: string) {
    const next = { ...this.status }
    delete next[name]
    this.status = next
    this.notify()
  }

  /** This record's attachments: saved on the server + staged (picked, not yet saved). */
  async _listAttachments(): Promise<{ filename: string; size: number; staged?: boolean }[]> {
    const out: { filename: string; size: number; staged?: boolean }[] = []
    const name = String(this.schema?.name ?? '').trim()
    if (Number(this.recid) > 0) {
      try {
        const r: any = await apiInstance.get(`/api/app-users/${this.appName}/forms/${name}/${this.recid}/attachments`)
        for (const f of r.data?.files ?? []) out.push({ filename: f.filename, size: f.size })
      } catch (e: any) { console.warn('[getAttachments]', e?.message) }
    }
    for (const a of this.attachments ?? []) {
      if (a?.file && !out.some(o => o.filename === a.filename)) out.push({ filename: a.filename, size: a.file.size, staged: true })
    }
    return out
  }

  /** One attachment's content → { filename, name, base64, size, type } (mail attachments, attachment()). */
  async _readAttachment(filename: string): Promise<{ filename: string; name: string; base64: string; size: number; type: string } | null> {
    const fn = String(filename ?? '').trim()
    if (!fn) return null
    const toB64 = (buf: ArrayBuffer) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }
    const staged = (this.attachments ?? []).find((a: any) => a?.file && a.filename === fn)
    if (staged) {
      const f: File = (staged as any).file
      return { filename: fn, name: fn, base64: toB64(await f.arrayBuffer()), size: f.size, type: f.type || 'application/octet-stream' }
    }
    if (!(Number(this.recid) > 0)) return null
    const name = String(this.schema?.name ?? '').trim()
    try {
      const r: any = await apiInstance.get(`/api/app-users/${this.appName}/forms/${name}/${this.recid}/attachments/${encodeURIComponent(fn)}`, { responseType: 'arraybuffer' })
      const type = String(r.headers?.['content-type'] ?? 'application/octet-stream').split(';')[0]
      return { filename: fn, name: fn, base64: toB64(r.data), size: (r.data as ArrayBuffer).byteLength, type }
    } catch (e: any) {
      console.warn('[getAttachment]', fn, e?.response?.status ?? e?.message)
      return null
    }
  }

  /** Stage a file as an attachment of this record (uploaded on the next Save): optional name
   *  prefix, and the file name written into a grid row's field (opts.dc / opts.field). */
  _stageAttachment(file: File, prefix?: any, opts?: { dc?: string; field?: string; name?: any }) {
    // Unwrap option object → string (lets `attachment(somefield)` work
    // when somefield is a Select/FK proxy)
    let prefixStr = ''
    if (prefix != null) {
      const raw = (prefix && typeof prefix === 'object' && !Array.isArray(prefix) && 'value' in prefix)
        ? ((prefix as any).label ?? (prefix as any).value)
        : prefix
      prefixStr = String(raw ?? '').trim()
    }

    const safeOriginal = (file.name ?? '').replace(/ /g, '_')
    // opts.name: the whole file name (original extension kept) — { name: 'INV' } → INV.pdf
    const nameRaw = opts?.name != null
      ? String((opts.name && typeof opts.name === 'object' && 'value' in opts.name) ? (opts.name.label ?? opts.name.value) : opts.name).trim()
      : ''
    const ext = (file.name.match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0]
    const fixedName = nameRaw
      ? ((ext && nameRaw.toLowerCase().endsWith(ext.toLowerCase())) ? nameRaw : nameRaw + ext).replace(/[\\/:*?"<>|]+/g, '_').replace(/ /g, '_')
      : ''
    const newName = fixedName || (prefixStr ? `${prefixStr}_${safeOriginal}` : safeOriginal)
    const newFile = new File([file], newName, { type: file.type })

    // 1. Push to svc.attachments using AttachmentType shape
    this.attachments = [
      ...this.attachments,
      {
        uid: Math.random().toString(36).slice(2) + Date.now().toString(36),
        filename: newFile.name,
        file: newFile,
        exists: false,
        status: 'done',
      },
    ]

    // 2. Bind to a grid cell — explicit dc/field, or auto-find any
    //    grid that has the target field. Active row index is read
    //    from svc.activeRowIndex (kept in sync by GridDocumentView).
    const targetField = opts?.field ?? 'filename'
    let targetDoc: any = null
    if (opts?.dc) {
      targetDoc = this.schema.documents.find((d: any) => d.name === opts.dc) ?? null
    } else {
      const hasField = (d: any) => (d.fields ?? []).some((f: any) => f.name === targetField)
      // a grid with the field first (old behaviour); otherwise a header DC that has it
      targetDoc = this.schema.documents.find((d: any) => (d.asGrid || d.asPopGrid) && hasField(d))
        ?? (opts?.field ? this.schema.documents.find((d: any) => !d.asGrid && !d.asPopGrid && hasField(d)) : null)
        ?? null
    }
    // Header DC (asGrid false): the field itself takes the file name
    if (targetDoc && !targetDoc.asGrid && !targetDoc.asPopGrid) {
      if ((targetDoc.fields ?? []).some((f: any) => f.name === targetField)) this.setFieldValue(targetField, newFile.name)
      else console.warn(`[attachment] field "${targetField}" is not in ${targetDoc.name}`)
      targetDoc = null
    }
    if (targetDoc) {
      const idx = this.activeRowIndex[targetDoc.name]
      const tbl = targetDoc.tableName ?? targetDoc.name
      const rows = [...((this.values[tbl] as any[]) ?? [])]
      if (idx != null && rows[idx]) {
        rows[idx] = { ...rows[idx], [targetField]: newFile.name }
        this.setGridRows(tbl, rows)
      }
    }
    this.notify()
  }

  // ── Audit log (Form Properties → Audit Log) ─────────────────────────────────
  // One save / delete / cancel = one transaction (txnid). Header fields and grid fields
  // (with the grid and the row position); grid rows matched by their database id.
  _auditSnap(v: any): any { try { return JSON.parse(JSON.stringify(v ?? {})) } catch { return { ...(v ?? {}) } } }
  _auditText(v: any): string {
    if (v === null || v === undefined) return ''
    if (Array.isArray(v)) return ''
    if (typeof v === 'object') {
      const d = v.label ?? v.displayValue ?? v.display ?? v.name ?? v.caption
      if (d !== undefined && d !== null) return String(d)
      return 'value' in v ? String(v.value ?? '') : ''
    }
    return String(v)
  }
  _auditChanges(): { fieldname: string; fieldcaption: string; oldvalue: string; newvalue: string; dcname?: string; rowno?: number; rowstate?: 'added' | 'changed' | 'deleted' }[] {
    const out: any[] = []
    const orig: any = this.originalValues ?? {}, cur: any = this.values ?? {}
    const logged = (f: any) => f?.name && f.saveControl !== false
    for (const doc of this.schema.documents ?? []) {
      if (doc.asGrid || (doc as any).asPopGrid) continue
      for (const f of doc.fields ?? []) {
        if (!logged(f)) continue
        const o = this._auditText(orig[f.name]), n = this._auditText(cur[f.name])
        if (o !== n) out.push({ fieldname: f.name, fieldcaption: f.caption || f.name, oldvalue: o, newvalue: n })
      }
    }
    for (const doc of this.schema.documents ?? []) {
      if (!doc.asGrid && !(doc as any).asPopGrid) continue
      const tbl = doc.tableName, dcname = (doc as any).caption || doc.name
      const fields = (doc.fields ?? []).filter(logged)
      const oldRows: any[] = Array.isArray(orig[tbl]) ? orig[tbl] : [], newRows: any[] = Array.isArray(cur[tbl]) ? cur[tbl] : []
      const idOf = (r: any) => { const v = r?.[`${tbl}id`] ?? r?.id; return v === undefined || v === null || v === '' ? null : String(v) }
      const oldById = new Map<string, { r: any; i: number }>()
      oldRows.forEach((r, i) => { const id = idOf(r); if (id) oldById.set(id, { r, i }) })
      const seen = new Set<string>()
      newRows.forEach((r, i) => {
        const id = idOf(r), prev = id ? oldById.get(id) : undefined
        if (id && prev) seen.add(id)
        for (const f of fields) {
          const o = prev ? this._auditText(prev.r?.[f.name]) : '', n = this._auditText(r?.[f.name])
          if (o !== n) out.push({ fieldname: f.name, fieldcaption: f.caption || f.name, oldvalue: o, newvalue: n, dcname, rowno: i + 1, rowstate: prev ? 'changed' : 'added' })
        }
      })
      oldRows.forEach((r, i) => {                       // rows removed
        const id = idOf(r); if (!id || seen.has(id)) return
        for (const f of fields) {
          const o = this._auditText(r?.[f.name])
          if (o !== '') out.push({ fieldname: f.name, fieldcaption: f.caption || f.name, oldvalue: o, newvalue: '', dcname, rowno: i + 1, rowstate: 'deleted' })   // former position
        }
      })
    }
    return out
  }
  async _auditPost(action: 'insert' | 'update' | 'delete' | 'cancel', changes: any[], recid: any) {
    if (!(this.schema as any)?.auditLog || !(Number(recid) > 0)) return
    if ((action === 'update' || action === 'insert') && !changes.length) return
    const rows = changes.length ? changes : [{ fieldname: '*', fieldcaption: action === 'delete' ? 'Record deleted' : 'Record cancelled', oldvalue: '', newvalue: '' }]
    try {
      const r: any = await apiInstance.post(`/api/audit/${this.appName}/log`, {
        formname: this.schema.name.trim(), recid: String(recid), action,
        txnid: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, changes: rows,
      })
      if (r.data?.status === false) throw new Error(r.data?.message || 'not saved')
    } catch (e: any) {
      console.warn('[audit]', e)
      toast.error('Audit log not saved: ' + (e?.response?.data?.message || e?.message || e))
    }
  }

  setAttachments(files: AttachmentType[]) {
    this.attachments = files
    this.notify()
  }

  /**
   * setSaveControl — mirrors BSS FormService.setSaveControl.
   * Drives the saveControl flag and a matching status badge.
   */
  setSaveControl(value: any) {
    this.saveControl = value === true
    if (value === true) {
      this.removeStatus('__savecontrol__')
    } else if (value === false) {
      this.setStatus({ name: '__savecontrol__', caption: 'Save Locked', color: 'danger' })
    } else if (typeof value === 'string' && value) {
      this.setStatus({ name: '__savecontrol__', caption: value, color: 'danger' })
    }
  }

  /**
   * setDeleteControl — mirrors BSS FormService.setDeleteControl.
   */
  setDeleteControl(value: any) {
    this.deleteControl = value === true
    if (value === true) {
      this.removeStatus('__deletecontrol__')
    } else if (value === false) {
      this.setStatus({ name: '__deletecontrol__', caption: 'Delete Locked', color: 'danger' })
    } else if (typeof value === 'string' && value) {
      this.setStatus({ name: '__deletecontrol__', caption: value, color: 'danger' })
    }
  }

  /** setLoading — show/hide a full-form loading overlay from expression scripts.
   *  Usage: form.setLoading(true, 'Loading models & scanning..')
   *         form.setLoading(false)
   */
  setLoading(value: boolean, caption?: string) {
    this.formLoading = value ? (caption || true) : false
    this.notify()
  }

  /** _loadValuesForId — silently fetch a record's values into this.values
   *  WITHOUT calling notify() so the UI does not re-render.
   *  Used by ListView bulk-delete to:
   *  1. Provide field proxy access (e.g. docid.value) for OnBeforeDelete expressions.
   *  2. Populate dbOriginal so _executeSDMapDelete has full header+grid data.
   */
  async _loadValuesForId(id: number) {
    try {
      const formName = this.schema.name
      const { data } = await apiInstance.get(
        `/api/app-users/${this.appName}/form/${formName}/${id}`
      )
      if (data?.status === false || !data?.data) return
      const raw = data.data
      // Flatten all dc values into this.values without triggering notify
      const merged: FormValues = {}
      if (raw && typeof raw === 'object') {
        Object.entries(raw).forEach(([k, v]) => {
          merged[k] = v
        })
      }
      // Store silently — no notify, no UI update
      this.values = { ...this.values, ...merged }
      // Also populate dbOriginal so _executeSDMapDelete has the full record data
      // (header fields + all grid rows) needed to build the sdMap delete payload.
      this.dbOriginal = { ...merged }
    } catch { /* ignore — proceed with delete */ }
  }

  /** setReadOnly — mirrors BSS FormService.setReadOnly */
  setReadOnly(value: boolean) {
    this.readonly = value
    // When form is set readonly, also lock Delete + Save in ListView.
    // Prevents deletion of approved/locked records from ListView bulk-delete.
    if (value) {
      this.enableDelete = false
      this.enableSave   = false
    }
    this.notify()
  }

  // ── setToolBarVisible — mirrors BSS FormService.setToolBarVisible ─────────
  setToolBarVisible(name: 'new' | 'listview' | 'save' | 'delete' | 'task', state: boolean) {
    switch (name) {
      case 'new': this.enableNew = state; break
      case 'listview': this.enableListView = state; break
      case 'save': this.enableSave = state; break
      case 'task': this.enableTask = state ; break
      case 'delete': this.enableDelete = state; break
    }
    this.notify()
  }

  // ── buildFieldProxy ───────────────────────────────────────────────────────
  // Creates a CSSField proxy for a given field name — mirrors the CSSField
  // interface declared in css-dev ActionPanel's buildActionTypeDefs.
  // Properties support BOTH getter and setter so user scripts can write either:
  //   companyname.hidden = true      (assignment)
  //   companyname.setHidden(true)    (method)
  private buildFieldProxy(fieldName: string, rowData?: Record<string, any>) {
    const svc = this
    const fieldSchema = this.schema.documents.flatMap(d => d.fields).find(f => f.name === fieldName)

    const proxy: any = {
      getValue() {
        const v = svc.values[fieldName]
        if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
          if (fieldSchema?.isReference) return makeCaseInsensitive(v)
          return v.value ?? v.label ?? v
        }
        return v
      },
      setValue(v: any) {
        const isSelectField = fieldSchema?.modeOfEntry === 'Select' ||
          fieldSchema?.selectMode === 'sql' || fieldSchema?.selectMode === 'list'
        if (isSelectField && v !== null && v !== undefined && typeof v !== 'object') {
          const opts: any[] = svc.fieldOptions[fieldName] ?? []
          if (opts.length) {
            const matched = opts.find(o =>
              String(o.value) === String(v) ||
              String(o.label ?? '').toLowerCase() === String(v).toLowerCase()
            )
            svc.setFieldValue(fieldName, matched ?? v)
          } else {
            // Options not loaded yet — queue for retry when options arrive
            svc.pendingSelectValues = { ...svc.pendingSelectValues, [fieldName]: v }
            svc.setFieldValue(fieldName, v) // store raw for now
          }
        } else {
          svc.setFieldValue(fieldName, v)
        }
      },
      setOption(opts: any[]) {
        svc.fieldOptions = { ...svc.fieldOptions, [fieldName]: opts }
        svc.notify()
      },
      // setDataSource — Oracle compat alias for setOption used in onFieldInit scripts
      setDataSource(opts: any[]) {
        svc.fieldOptions = { ...svc.fieldOptions, [fieldName]: opts }
        svc.notify()
      },
      getOption() { return svc.fieldOptions[fieldName] ?? [] },
      setHidden(hidden: boolean) { svc._setFieldHidden(fieldName, hidden) },
      setReadonly(readonly: boolean) { svc._setFieldReadonly(fieldName, readonly) },
      // readOnly camelCase alias — Oracle scripts use $field.readOnly = true
      set readOnly(v: boolean) { svc._setFieldReadonly(fieldName, v) },
      get readOnly() { return !!(svc.fieldOverrides[fieldName]?.readonly ?? fieldSchema?.readonly) },
      // disabled — Oracle scripts use field.disabled = true/false
      set disabled(v: boolean) { svc._setFieldReadonly(fieldName, v) },
      get disabled() { return !!(svc.fieldOverrides[fieldName]?.readonly ?? fieldSchema?.readonly) },
      setCaption(caption: string) { svc._setFieldCaption(fieldName, caption) },
      setColor(color: string) { svc._setFieldColor(fieldName, color) },
      setStyle(style: Record<string, any>) {
        // Merge with existing style, removing keys set to undefined (resets to default)
        const existing = svc.fieldOverrides[fieldName]?.style ?? {}
        const merged: Record<string, any> = { ...existing }
        for (const [k, v] of Object.entries(style)) {
          if (v === undefined || v === null) {
            delete merged[k]   // remove key → reverts that property to default
          } else {
            merged[k] = v
          }
        }
        svc.fieldOverrides = {
          ...svc.fieldOverrides,
          [fieldName]: {
            ...svc.fieldOverrides[fieldName],
            style: Object.keys(merged).length ? merged : undefined,
          }
        }
        svc.notify()
      },
      focus(rowIndex?: number) {
        window.dispatchEvent(new CustomEvent('css:focusField', { detail: { fieldName, rowIndex } }))
      },
      refresh() { svc.notify() },

      // ── setData / getData — attach arbitrary metadata to a field ──────────
      // Used by scripts to store query results or computed values alongside a
      // field without putting them in form values.
      // e.g. partyleder.setData({ TDS_Value: rows })
      //      partyleder.setData('TDS_Value', rows)   // key-value overload
      setData(keyOrObj: string | Record<string, any>, value?: any) {
        const current = svc.fieldData[fieldName] ?? {}
        if (typeof keyOrObj === 'string') {
          svc.fieldData = { ...svc.fieldData, [fieldName]: { ...current, [keyOrObj]: value } }
        } else {
          svc.fieldData = { ...svc.fieldData, [fieldName]: { ...current, ...keyOrObj } }
        }
      },
      getData(key?: string) {
        const store = svc.fieldData[fieldName] ?? {}
        return key !== undefined ? store[key] : store
      },
    }

    // Define properties with get + set so both assignment and method syntax work:
    //   field.hidden = true  OR  field.setHidden(true)
    //   field.value  = 'x'  OR  field.setValue('x')
    //   field.readonly = true  OR  field.setReadonly(true)
    Object.defineProperties(proxy, {
      value: {
        get() {
          // Grid field: rowData[fieldName] wins over svc.values[fieldName]
          // svc.values[fieldName] is undefined for grid-only fields (pcol, aopcol etc.)
          // rowData is passed when buildFieldProxy is called with grid row context.
          const raw = rowData?.[fieldName]
          const v = (raw !== undefined && raw !== null) ? raw : svc.values[fieldName]
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // isReference fields: return full case-insensitive option object
            // so scripts can access extra columns: merchmgr.value.empname
            if (fieldSchema?.isReference) return makeCaseInsensitive(v)
            // Non-reference select fields (list/static): return primitive value
            // so scripts can compare directly: taxyn.value === 'GST'
            return v.value ?? v.label ?? v
          }
          // isReference field loaded from DB — raw ID not yet resolved to object.
          // Try to find matching option so scripts get the full {value, label, ...} object.
          if (fieldSchema?.isReference && v != null) {
            const opts: any[] = svc.fieldOptions[fieldName] ?? []
            const matched = opts.find(o => String(o.value) === String(v))
            if (matched) return makeCaseInsensitive(matched)
          }
          return v
        },
        set(v: any) {
          const isSelectField = fieldSchema?.modeOfEntry === 'Select' ||
            fieldSchema?.selectMode === 'sql' || fieldSchema?.selectMode === 'list'
          if (isSelectField && v !== null && v !== undefined && typeof v !== 'object') {
            // Always trim string values from DB (PostgreSQL CHAR columns pad with spaces)
            const vStr = typeof v === 'string' ? v.trim() : String(v)
            const vLower = vStr.toLowerCase()
            const opts: any[] = svc.fieldOptions[fieldName] ?? []
            if (opts.length) {
              const matched = opts.find(o =>
                String(o.value ?? '').trim().toLowerCase() === vLower ||
                String(o.label ?? '').trim().toLowerCase() === vLower ||
                Object.values(o).some((ov: any) => ov !== null && ov !== undefined && String(ov).trim().toLowerCase() === vLower)
              )
              if (matched) {
                svc.setFieldValue(fieldName, matched)
              } else {
                svc.pendingSelectValues = { ...svc.pendingSelectValues, [fieldName]: vStr }
                svc.setFieldValue(fieldName, vStr)
              }
            } else {
              svc.pendingSelectValues = { ...svc.pendingSelectValues, [fieldName]: vStr }
              svc.setFieldValue(fieldName, vStr)
            }
          } else {
            svc.setFieldValue(fieldName, v)
          }
        },
        enumerable: true, configurable: true,
      },
      // label — always returns the display text regardless of how the value is stored
      // New form:   stored as {value, label, ...} → returns label string
      // Load from DB: stored as raw ID → looks up fieldOptions for label
      // List select: stored as 'Yes'/'No' → returns as-is (value IS the label)
      label: {
        get(): string | null {
          const v = svc.values[fieldName]
          // Already a full option object
          if (v && typeof v === 'object' && !Array.isArray(v) && 'label' in v) {
            return v.label ?? null
          }
          // Raw primitive — look up in loaded options
          if (v != null) {
            const opts: any[] = svc.fieldOptions[fieldName] ?? []
            const matched = opts.find(o => String(o.value) === String(v))
            if (matched) return matched.label ?? null
          }
          // Fallback: value itself is the label (e.g. list select 'Yes'/'No')
          return v != null ? String(v) : null
        },
        enumerable: true, configurable: true,
      },
      hidden: {
        get() { return !!(svc.fieldOverrides[fieldName]?.hidden ?? fieldSchema?.hidden) },
        set(v: boolean) { svc._setFieldHidden(fieldName, v) },
        enumerable: true, configurable: true,
      },
      readonly: {
        get() { return !!(svc.fieldOverrides[fieldName]?.readonly ?? fieldSchema?.readonly) },
        set(v: boolean) { svc._setFieldReadonly(fieldName, v) },
        enumerable: true, configurable: true,
      },
      style: {
        get() { return svc.fieldOverrides[fieldName]?.style ?? {} },
        set(v: Record<string, string>) {
          svc.fieldOverrides = { ...svc.fieldOverrides, [fieldName]: { ...svc.fieldOverrides[fieldName], style: v } }
          svc.notify()
        },
        enumerable: true, configurable: true,
      },
      option: {
        get() { return svc.fieldOptions[fieldName] ?? [] },
        set(opts: any[]) {
          svc.fieldOptions = { ...svc.fieldOptions, [fieldName]: opts }
          svc.notify()
        },
        enumerable: true, configurable: true,
      },
      // dataSource: alias for option (Oracle compatibility)
      dataSource: {
        get() { return svc.fieldOptions[fieldName] ?? [] },
        set(opts: any[]) {
          svc.fieldOptions = { ...svc.fieldOptions, [fieldName]: opts }
          svc.notify()
        },
        enumerable: true, configurable: true,
      },
    })

    // loadDatasource() — fetches the field's SQL options and stores them in fieldOptions.
    // Returns a Promise so callers can .then(() => { ... }) after options are loaded.
    // Mirrors Oracle $field.loadDatasource() used in onFieldInit events.
    proxy.loadDatasource = async (extraParams?: Record<string, any> & { selectWhenSingleOption?: boolean }, callerRowData?: Record<string, any>): Promise<any[]> => {
      // callerRowData wins; fall back to rowData captured at proxy-build time (from fireFieldEvent)
      const resolvedRowData = callerRowData ?? rowData
      const fs = fieldSchema
      if (!fs?.sql?.sql?.trim()) return []
      // Dedup: if a loadDatasource for this field is already in-flight, skip.
      // Key = fieldName only (SQL trailing spaces make text differ across call sites).
      // Exception: when called explicitly from a script with extraParams (e.g. onDataLoad),
      // always fire the network call — the script is intentionally overriding the dedup
      // (e.g. loading ratetype options filtered by rtypeid after partyledger resolves).
      const inflightKey = fieldName
      if (svc._loadDsInFlight.has(inflightKey) && !extraParams) {
        return svc.fieldOptions[fieldName] ?? []
      }
      // If in-flight with extraParams: remove from set so our fresh fetch can proceed
      if (svc._loadDsInFlight.has(inflightKey) && extraParams) {
        svc._loadDsInFlight.delete(inflightKey)
        svc._inflightPromises.delete(inflightKey)
      }
      // During openForm: if this SVR-param field was already chain-resolved
      // (no longer in pendingSelectValues and value is already an option object),
      // return cached options — don't fire another network call.
      if (svc._isOpenForm && !extraParams) {
        const alreadyResolved = svc.pendingSelectValues[fieldName] === undefined &&
          svc.values[fieldName] !== null && svc.values[fieldName] !== undefined &&
          typeof svc.values[fieldName] === 'object' && 'value' in svc.values[fieldName] &&
          (svc.fieldOptions[fieldName] ?? []).length > 0
        if (alreadyResolved) return svc.fieldOptions[fieldName] ?? []
      }
      svc._loadDsInFlight.add(inflightKey)
      try {
        // Extract only the param names actually referenced in the SQL (:paramname tokens).
        // Sending all svc.values pollutes the payload with hundreds of irrelevant fields,
        // bloats the request, and can cause type-mismatch errors when unrelated fields
        // (e.g. array values, numeric FKs) collide with SQL column names.
        const sqlParamNames = new Set(
          (fs.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
        )
        // Also include appVars params that the SQL uses (e.g. :username, :login_company)
        const snap: Record<string, any> = {}
        const allFieldSchemas = svc.schema.documents.flatMap((d: any) => d.fields)

        // Inject appVars first (lowest priority) — only those referenced in SQL
        // Use _appVarsRef.current (live) so :username, :login_company etc. are always current
        const liveAppVars = (svc as any)._appVarsRef?.current ?? svc.appVars ?? {}
        for (const [k, v] of Object.entries(liveAppVars)) {
          if (sqlParamNames.has(k.toLowerCase())) snap[k] = v
        }

        // Inject svc.values — only params referenced in SQL, with proper label resolution
        for (const [k, v] of Object.entries(svc.values)) {
          if (!sqlParamNames.has(k.toLowerCase())) continue
          const fs2 = allFieldSchemas.find((f: any) => f.name === k)
          const lk = k.toLowerCase()
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // Option object {value, label} — use label for text columns, value for id columns
            const sfN = (allFieldSchemas.find((f: any) => f.name === k) as any)?.sql?.sourceField?.toLowerCase() ?? ''; snap[k] = (sfN && sfN === lk) ? (v as any).value : ((v as any).label ?? (v as any).value)
          } else if (
            (!(allFieldSchemas.find((f:any)=>f.name===k) as any)?.sql?.sourceField || (allFieldSchemas.find((f:any)=>f.name===k) as any)?.sql?.sourceField?.toLowerCase() !== lk) &&
            (fs2?.isReference || fs2?.modeOfEntry === 'Select') &&
            (typeof v === 'number' || (typeof v === 'string' && /^\d{8,}$/.test(String(v))))
          ) {
            // Raw numeric FK id — resolve to label via cached options
            const cachedOpts: any[] = svc.fieldOptions[k] ?? []
            const matched = cachedOpts.find((o: any) => String(o.value ?? '').trim() === String(v).trim())
            snap[k] = matched ? (matched.label ?? matched.value) : v
          } else {
            snap[k] = v
          }
        }
        // Inject row data — unwrap option objects:
        // - isReference fields: use label (display name) as param — SQL joins on text columns
        // - other fields: use value (FK primitive)
        for (const [k, v] of Object.entries(resolvedRowData ?? {})) {
          if (v && typeof v === 'object' && !Array.isArray(v) && 'label' in v) {
            const fs2 = allFieldSchemas.find((f: any) => f.name === k)
            snap[k] = fs2?.isReference ? (v as any).label ?? (v as any).value : (v as any).value
          } else {
            snap[k] = v
          }
        }
        if (extraParams) {
          const { selectWhenSingleOption: _, ...rest } = extraParams
          // Unwrap option objects passed as extraParams so the SQL gets a primitive,
          // not a proxy object. e.g. { rtypeid: ratetype.value } where ratetype.value
          // is a full option object { value: 10000000002778, label: 'Individual', ... }
          // would otherwise send [object Object] to the DB → 0 rows.
          // For isReference fields: params ending with 'id' use .value (FK numeric);
          // other name params use .label (display text for text-comparison SQL).
          for (const [pk, pv] of Object.entries(rest)) {
            if (pv && typeof pv === 'object' && !Array.isArray(pv) && 'value' in pv) {
              const lk = pk.toLowerCase()
              const fsPk = allFieldSchemas.find((f: any) => f.name === pk) as any; const sfPk = fsPk?.sql?.sourceField?.toLowerCase() ?? ''; rest[pk] = (sfPk && sfPk === lk) ? (pv as any).value : ((pv as any).label ?? (pv as any).value)
            }
          }
          Object.assign(snap, rest)
        }
        // For live-search fields (field.liveSearch=true), the SQL often contains :search
        // as a bind param (e.g. WHERE name ILIKE :search). When loadDatasource is called
        // from an action script without :search in extraParams, it resolves to null
        // -> ILIKE NULL -> 0 rows. Inject '%' to match all rows for the other params.
        const sqlHasSearch = /:search\b/i.test(fs.sql.sql)
        if (sqlHasSearch && (snap.search === undefined || snap.search === null || snap.search === '')) {
          snap.search = '%'
        }
        // For live-search fields that rely on server-side ILIKE wrapping (no :search in SQL),
        // use searchCols so the server wraps: SELECT * FROM (...) __live LIMIT 200
        const isLiveField = !!(fs as any).liveSearch
        const searchColsForDs: string[] = ((fs.sql as any)?.searchFields?.length
          ? (fs.sql as any).searchFields
          : ((fs.sql as any)?.fields ?? [])) as string[]
        const liveExtra = (isLiveField && searchColsForDs.length > 0 && !sqlHasSearch)
          ? { search: '', searchCols: searchColsForDs, limit: 200 }
          : undefined
        const res = await queryData(svc.appName, fs.sql.sql, snap, {}, { ...(liveExtra ?? {}), ...fieldSqlRef(svc.schema?.name, fs) })
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        const srcField = (fs.sql.sourceField ?? '').toLowerCase()
        const opts = rows.map((row: any) => {
          const cols = Object.keys(row)
          const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
          const labelCol = optLabelCol(fs, cols, valueCol)
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const c of cols) opt[c] = row[c]
          return opt
        })
        // Build the same stableSnapshot key that useFieldOptions uses so preloadIsValid
        // matches and SmartField skips its duplicate fetch after loadDatasource() runs.
        const sqlParamList = [...(fs.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])]
          .map((p: string) => p.slice(1).toLowerCase())
          .filter((v, i, a) => a.indexOf(v) === i)  // deduplicate
        const snapshotKey = sqlParamList.length === 0
          ? ''  // no-param SQL: empty snapshot matches useFieldOptions stableSnapshot
          : sqlParamList.map(k => `${k}=${String(snap[k] ?? '')}`).join('&')
        svc.storeFieldOptions(fieldName, opts, snapshotKey)
        // selectWhenSingleOption: auto-select if exactly one result returned
        if (extraParams?.selectWhenSingleOption && opts.length === 1) {
          svc.setFieldValue(fieldName, opts[0])
        }
        // During openForm: auto-resolve this field's pendingSelectValue using the
        // freshly-loaded options so resolvePendingSelectValues doesn't overwrite it later.
        if (svc._isOpenForm && svc.pendingSelectValues[fieldName] !== undefined) {
          const pending = svc.pendingSelectValues[fieldName]
          const pendingStr = String(pending).trim().toLowerCase()
          const matched = opts.find(o =>
            String(o.value ?? '').trim().toLowerCase() === pendingStr ||
            String(o.label ?? '').trim().toLowerCase() === pendingStr ||
            Object.values(o).some(v => v !== null && v !== undefined && String(v).trim().toLowerCase() === pendingStr)
          )
          if (matched) {
            const next = { ...svc.pendingSelectValues }
            delete next[fieldName]
            svc.pendingSelectValues = next
            svc.values = { ...svc.values, [fieldName]: matched }
            // Cascade: resolve SVR-dependent pending fields now that this one resolved
            void svc._resolveChainedPendingSelects(fieldName, matched)
          }
        }
        // Keep _loadDsInFlight set for one microtask tick after options are stored.
        // This prevents SmartField mounting (triggered by notify() → React re-render)
        // from firing a duplicate fetch before it sees the cached fieldOptions.
        // The dedup check in loadDatasource returns cached options if _loadDsInFlight is set.
        if (!svc._isOpenForm) {
          setTimeout(() => svc._loadDsInFlight.delete(inflightKey), 0)
        }
        return opts
      } catch (e) {
        svc._loadDsInFlight.delete(inflightKey)
        console.warn('[loadDatasource]', fieldName, e)
        return []
      }
    }

    return proxy
  }

  /** Rows for an action / event scope. Each entry is the row's own data (as scripts have
   *  always read it: dc2.rows[i].qty, .index) PLUS the row-proxy API, so
   *  dc2.rows[i].setStyle(...) / .setReadonly(...) / .readonly / .style / .value behave
   *  exactly like dc2.getRow(i). A column of the same name always wins, so data is never
   *  shadowed by the API. */
  private buildScopeRows(docName: string, tblName: string): any[] {
    const self = this
    const raw: any[] = ((self.values as any)[tblName] ?? []) as any[]
    return raw.map((r: any, i: number) => {
      const o: any = { index: i, ...r }
      let p: any = null
      const px = () => (p ?? (p = self.buildDCProxy(docName).getRow(i)))
      const addFn = (k: string, fn: (...a: any[]) => any) => { if (!(k in o)) o[k] = fn }
      const addProp = (k: string, get: () => any, set?: (v: any) => void) => {
        if (k in o) return
        Object.defineProperty(o, k, { get, set, enumerable: false, configurable: true })
      }
      addFn('setReadonly', (b: boolean) => px().setReadonly(b))
      addFn('setStyle',    (st: Record<string, string>) => px().setStyle(st))
      addFn('getRowValue', (f: string) => px().getRowValue(f))
      addFn('setRowValue', (f: string, v: any) => px().setRowValue(f, v))
      addProp('readonly', () => px().readonly, (v: any) => { px().readonly = v })
      addProp('style',    () => px().style,    (v: any) => { px().style = v })
      addProp('value',    () => px().value)
      return o
    })
  }

  // ── buildDCProxy ──────────────────────────────────────────────────────────
  // Creates a CSSDC proxy for a given document — mirrors CSSDC interface.
  private buildDCProxy(docName: string) {
    const svc = this
    const doc = this.schema.documents.find(d => d.name === docName)
    const isGrid = (doc?.asGrid || doc?.asPopGrid) ?? false

    // One cell update incl. Fill logic — mirrors setCell in GridDocumentView so that
    // Fill target fields update even when set programmatically (e.g. on readonly
    // rows where SmartField never mounts and setCell never fires).
    const applyCellValue = (row: any, fieldName: string, value: any): any => {
      let updated = { ...row, [fieldName]: value }
      const docFields = doc?.fields ?? []
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const fillFields = docFields.filter(
          (f: any) => f.modeOfEntry === 'Fill' && f.fillSource === fieldName && f.fillTarget
        )
        for (const ff of fillFields) {
          const target = (ff as any).fillTarget!
          const colVal = resolveFillColVal(value as any, target)
          if (colVal !== undefined) updated = { ...updated, [(ff as any).name]: colVal }
        }
      } else if (value === null || value === undefined) {
        const fillFields = docFields.filter(
          (f: any) => f.modeOfEntry === 'Fill' && f.fillSource === fieldName
        )
        for (const ff of fillFields) {
          updated = { ...updated, [(ff as any).name]: null }
        }
      }
      return updated
    }

    const buildRowProxy = (rowIdx: number) => {
      const rowProxy: any = {
        get index() { return rowIdx },
        getRowValue(fieldName: string) {
          const rows: any[] = svc.values[doc?.tableName ?? docName] ?? []
          return rows[rowIdx]?.[fieldName]
        },
        setRowValue(fieldName: string, value: any) {
          const tblName = doc?.tableName ?? docName
          const rows: any[] = [...(svc.values[tblName] ?? [])]
          if (rows[rowIdx]) {
            rows[rowIdx] = { ...rows[rowIdx], [fieldName]: value }
            svc.setGridRows(tblName, rows)
          }
        },
        setReadonly(readonly: boolean) {
          if (!svc.rowOverrides[docName]) svc.rowOverrides[docName] = {}
          svc.rowOverrides[docName][rowIdx] = { ...svc.rowOverrides[docName][rowIdx], readonly }
          svc.rowOverrides = { ...svc.rowOverrides }
          svc.notify()

          // When making a row readonly, resolve unresolved FK values to option objects
          // so the inactive span displays labels instead of raw numeric IDs.
          if (!readonly || !doc) return
          const tblName = doc.tableName ?? docName

          const resolveAndNotify = async () => {
            const rows: any[] = [...(svc.values[tblName] ?? [])]
            const row = rows[rowIdx]
            if (!row) return
            const originalRow = { ...row }  // keep original raw values for param resolution
            let updated = { ...row }
            let changed = false

            for (const f of (doc.fields ?? [])) {
              if (!f.isReference && f.modeOfEntry !== 'Select') continue
              const cur = updated[f.name]
              // Skip already-resolved options, empty values, and __invalid__ sentinels
              // (__invalid__ means applyFillRows found no label match in own options —
              //  cross-cache resolution must NOT run for these, leave as-is for validation)
              if (!cur) continue
              if (typeof cur === 'object' && (cur as any).__invalid__) continue
              if (typeof cur === 'object') continue  // already resolved
              const rawStr = String(cur).trim()

              // 1. Check field's own options cache
              let matched: any = null
              const ownOpts = svc.fieldOptions[f.name] ?? []
              // Match by value (FK id) in own options cache
              matched = ownOpts.find((o: any) => String(o.value).trim() === rawStr)

              // Also try matching by label in own options
              if (!matched) {
                matched = ownOpts.find((o: any) => String(o.label ?? '').trim().toLowerCase() === rawStr.toLowerCase())
              }

              // 2. Search other caches
              if (!matched) {
                for (const [cacheKey, cache] of Object.entries(svc.fieldOptions)) {
                  if (!Array.isArray(cache) || cacheKey === f.name) continue
                  const m = (cache as any[]).find((o: any) => String(o.value).trim() === rawStr)
                  if (m && f.sql?.sourceField) {
                    const sf = f.sql.sourceField.toLowerCase()
                    const hasSourceField = sf in m || Object.keys(m).some(k => k.toLowerCase() === sf)
                    if (hasSourceField) { matched = m; break }
                  } else if (m) {
                  }
                }
              }

              // 3. Fetch from server — row-param fields (natofpay, tdssection) may never
              //    be in fieldOptions since they're skipped by useGridSelectOptions.
              //    Always use originalRow for params so raw FK strings are sent (not resolved
              //    option objects which may cause type mismatches in the SQL comparison).
              if (!matched && f.sql?.sql) {
                try {
                  const sql: string = f.sql.sql
                  const paramNames: string[] = [...new Set<string>(
                    (sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
                  )]
                  const buildParams = (preferLabel: boolean) => {
                    const params: Record<string, any> = {}
                    for (const p of paramNames) {
                      const resolvedPv = updated[p]
                      const isResolvedObj = resolvedPv && typeof resolvedPv === 'object' && 'value' in resolvedPv
                      if (isResolvedObj) {
                        params[p] = preferLabel ? (resolvedPv.label ?? resolvedPv.value) : resolvedPv.value
                      } else {
                        const pv = originalRow[p] ?? svc.values[p]
                        params[p] = (pv && typeof pv === 'object' && 'value' in pv) ? pv.value : pv
                      }
                    }
                    return params
                  }
                  let params = buildParams(false)
                  for (const p of paramNames) if (_isOptP(sql, p) && (params[p] === undefined || params[p] === '')) params[p] = null   // :param*
                  let hasMissing = paramNames.some(p => !_isOptP(sql, p) && (params[p] == null || params[p] === ''))
                  if (!hasMissing) {
                    let res = await queryData(svc.appName, sql, params)
                    let fetchedRows: any[] = res?.data?.rows ?? []
                    // Retry with label-based params if id-based lookup returned nothing —
                    // covers SQL where the param compares against a text/label column
                    // (e.g. tdspaynata.natofpay is text, not an FK id).
                    if (!fetchedRows.length) {
                      const labelParams = buildParams(true)
                      const sameAsFirst = JSON.stringify(labelParams) === JSON.stringify(params)
                      if (!sameAsFirst) {
                        const retryRes = await queryData(svc.appName, sql, labelParams)
                        const retryRows: any[] = retryRes?.data?.rows ?? []
                        if (retryRows.length) { fetchedRows = retryRows; params = labelParams }
                      }
                    }
                    if (fetchedRows.length) {
                      const cols = Object.keys(fetchedRows[0])
                      const srcField = f.sql.sourceField?.toLowerCase() ?? cols[0]
                      const labelCol = optLabelCol(f, cols, (cols.find(c => c.toLowerCase() === String(srcField)) ?? cols[0]))
                      const opts = fetchedRows.map((o: any) => ({
                        value: o[srcField] ?? o[cols[0]],
                        label: String(o[labelCol] ?? ''),
                        ...o,
                      }))
                      // Cache for future renders
                      const existing = svc.fieldOptions[f.name] ?? []
                      const merged = [...existing]
                      for (const opt of opts) {
                        if (!merged.some((e: any) => String(e.value) === String(opt.value))) merged.push(opt)
                      }
                      svc.fieldOptions = { ...svc.fieldOptions, [f.name]: merged }
                      matched = opts.find((o: any) => String(o.value).trim() === rawStr)
                    }
                  }
                } catch { /* leave as raw string */ }
              }

              if (matched) { updated = { ...updated, [f.name]: matched }; changed = true }
            }

            if (changed) {
              const fresh = [...(svc.values[tblName] ?? [])]
              fresh[rowIdx] = updated
              svc.values = { ...svc.values, [tblName]: fresh }
              svc.notify()
            }

            // Apply Fill fields from resolved source values — readonly rows never mount
            // SmartField so setCell/GridDocumentView Fill logic never runs for them.
            // After FK resolution above, source fields are now option objects — use them
            // to populate Fill target fields (e.g. natofpay → pertrans, perannum).
            let fillChanged = false
            let fillUpdated = { ...(svc.values[tblName] ?? [])[rowIdx] ?? {} }
            for (const f of (doc.fields ?? [])) {
              if (f.modeOfEntry !== 'Fill' || !f.fillSource || !f.fillTarget) continue
              const sourceVal = fillUpdated[f.fillSource]
              if (!sourceVal || typeof sourceVal !== 'object') continue
              const target = f.fillTarget
              const colVal = target in sourceVal
                ? sourceVal[target]
                : Object.entries(sourceVal).find(([k]) => k.toLowerCase() === target.toLowerCase())?.[1]
              if (colVal !== undefined && fillUpdated[f.name] !== colVal) {
                fillUpdated = { ...fillUpdated, [f.name]: colVal }
                fillChanged = true
              }
            }
            if (fillChanged) {
              const fresh2 = [...(svc.values[tblName] ?? [])]
              fresh2[rowIdx] = fillUpdated
              svc.values = { ...svc.values, [tblName]: fresh2 }
              svc.notify()
            }
          }

          void resolveAndNotify()
        },
        setStyle(style: Record<string, string>) {
          if (!svc.rowOverrides[docName]) svc.rowOverrides[docName] = {}
          svc.rowOverrides[docName][rowIdx] = { ...svc.rowOverrides[docName][rowIdx], style }
          svc.rowOverrides = { ...svc.rowOverrides }
          svc.notify()
        },
        // value — raw row data object for this row (Oracle compat: row.value.fieldname)
        get value() { return svc.values[doc?.tableName ?? docName]?.[rowIdx] ?? {} },
      }
      Object.defineProperties(rowProxy, {
        readonly: {
          get() { return !!(svc.rowOverrides[docName]?.[rowIdx]?.readonly) },
          set(v: boolean) {
            if (!svc.rowOverrides[docName]) svc.rowOverrides[docName] = {}
            svc.rowOverrides[docName][rowIdx] = { ...svc.rowOverrides[docName][rowIdx], readonly: v }
            svc.rowOverrides = { ...svc.rowOverrides }
            svc.notify()
          },
          enumerable: true, configurable: true,
        },
        style: {
          get() { return svc.rowOverrides[docName]?.[rowIdx]?.style ?? {} },
          set(v: Record<string, string>) {
            if (!svc.rowOverrides[docName]) svc.rowOverrides[docName] = {}
            svc.rowOverrides[docName][rowIdx] = { ...svc.rowOverrides[docName][rowIdx], style: v }
            svc.rowOverrides = { ...svc.rowOverrides }
            svc.notify()
          },
          enumerable: true, configurable: true,
        },
      })
      return rowProxy
    }

    const dcProxy: any = {
      get name() { return docName },
      // value — returns raw row array for grid DCs, flat header values for non-grid DCs
      // e.g. dc2.value → [{accountname:..., amount:...}, ...], dc1.value → {company:..., ...}
      get value(): any {
        if (isGrid) return svc.values[doc?.tableName ?? docName] ?? []
        const hdrFields = doc?.fields ?? []
        const result: Record<string, any> = {}
        for (const f of hdrFields) result[f.name] = svc.values[f.name]
        return result
      },
      get rows(): any[] {
        if (!isGrid) return []
        const rows: any[] = svc.values[doc?.tableName ?? docName] ?? []
        return rows.map((_, i) => buildRowProxy(i))
      },
      // values — all raw row data objects for this DC (Oracle compat: dc2.values)
      get values(): any[] {
        return svc.values[doc?.tableName ?? docName] ?? []
      },
      // count — number of rows in this DC (Oracle compat: dc2.count)
      get count(): number {
        return (svc.values[doc?.tableName ?? docName] ?? []).length
      },
      getField(fieldName: string) { return svc.buildFieldProxy(fieldName) },

      // ── getFields(fieldname, filter?, mapField?) ───────────────────────────
      // Returns an array of row-scoped field proxies for `fieldname` across all
      // grid rows, optionally filtered and mapped to a sibling field.
      // Oracle compat: dc2.getFields('accountname', row => row.amount > 0, 'taxcode')
      getFields(fieldname: string, filterFn?: (row: any, idx: number) => boolean, mapField?: string): any[] {
        const tbl = doc?.tableName ?? docName
        const allRows: any[] = svc.values[tbl] ?? []
        const fields = doc?.fields ?? []

        const makeFieldProxy = (rowIdx: number, fName: string) => {
          const fSchema = fields.find((f: any) => f.name === fName)
          return {
            get value() { return (svc.values[tbl] ?? [])[rowIdx]?.[fName] },
            set value(v: any) {
              const updated = [...(svc.values[tbl] ?? [])]
              updated[rowIdx] = { ...updated[rowIdx], [fName]: v }
              svc.setGridRows(tbl, updated)
            },
            getValue: () => (svc.values[tbl] ?? [])[rowIdx]?.[fName],
            setValue: (v: any) => {
              const updated = [...(svc.values[tbl] ?? [])]
              updated[rowIdx] = { ...updated[rowIdx], [fName]: v }
              svc.setGridRows(tbl, updated)
            },
            row: allRows[rowIdx],
            rowIndex: rowIdx,
            name: fName,
            caption: fSchema?.caption ?? fName,
          }
        }

        const result: any[] = []
        for (let i = 0; i < allRows.length; i++) {
          const row = allRows[i]
          // Apply filter if provided — pass raw row data and index
          if (filterFn && !filterFn(row, i)) continue
          // Map to sibling field or the requested field
          const targetField = mapField ?? fieldname
          result.push(makeFieldProxy(i, targetField))
        }
        return result
      },

      // ── get_Fields(baseField, ...filtersAndMapField) ───────────────────────
      // Extended query: dc2.get_Fields('ledger', row => row.ledger, 'taxcode')
      // Supports multiple field+filter pairs; last arg is mapField or '*' for all cols.
      // Oracle compat: dc2.get_Fields('accountname', f => f.amount > 0, 'ledger', f => f.taxtype === 'GST', 'taxcode')
      get_Fields(baseField: string, ...args: any[]): any[] {
        if (args.length < 1) return []
        const tbl = doc?.tableName ?? docName
        const allRows: any[] = svc.values[tbl] ?? []
        const fields = doc?.fields ?? []

        const mapField = args[args.length - 1]                 // last arg = mapField or '*'
        const config = args.slice(0, -1)                       // everything before last

        // Build filter list: [{field, fn}, ...]
        const filters: { field: string; fn: Function }[] = []
        if (typeof config[0] === 'function') {
          filters.push({ field: baseField, fn: config[0] })
        }
        for (let i = 1; i < config.length; i += 2) {
          const fName = config[i]
          const fn = config[i + 1]
          if (typeof fName === 'string' && typeof fn === 'function') {
            filters.push({ field: fName, fn })
          }
        }

        const makeFieldProxy = (rowIdx: number, fName: string) => {
          const fSchema = fields.find((f: any) => f.name === fName)
          return {
            get value() { return (svc.values[tbl] ?? [])[rowIdx]?.[fName] },
            set value(v: any) {
              const updated = [...(svc.values[tbl] ?? [])]
              updated[rowIdx] = { ...updated[rowIdx], [fName]: v }
              svc.setGridRows(tbl, updated)
            },
            getValue: () => (svc.values[tbl] ?? [])[rowIdx]?.[fName],
            setValue: (v: any) => {
              const updated = [...(svc.values[tbl] ?? [])]
              updated[rowIdx] = { ...updated[rowIdx], [fName]: v }
              svc.setGridRows(tbl, updated)
            },
            row: allRows[rowIdx],
            rowIndex: rowIdx,
            name: fName,
            caption: fSchema?.caption ?? fName,
          }
        }

        const result: any[] = []
        for (let i = 0; i < allRows.length; i++) {
          const row = allRows[i]

          // Apply all filters — pass field proxy so f.value works in callbacks
          let valid = true
          for (const { field: fName, fn } of filters) {
            if (!fn(makeFieldProxy(i, fName), row, i)) { valid = false; break }
          }
          if (!valid) continue

          if (mapField === '*') {
            // Return proxy for every column in this row
            for (const f of fields) {
              result.push(makeFieldProxy(i, f.name))
            }
          } else {
            result.push(makeFieldProxy(i, mapField))
          }
        }
        return result
      },

      // ── sumBy(fieldName) ────────────────────────────────────────────────────
      sumBy(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        return rows.reduce((sum, row) => {
          const v = row[fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          return isNaN(num) ? sum : sum + num
        }, 0)
      },

      // ── sumWhereBy(match, valueKey) ───────────────────────────────────────
      sumWhereBy(
        match: (row: any, index: number) => boolean,
        valueKey: string | ((row: any, index: number) => number),
      ): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        return rows.reduce((sum, row, index) => {
          if (!match(row, index)) return sum
          const num = typeof valueKey === 'function'
            ? valueKey(row, index)
            : (() => {
              const v = row[valueKey]
              const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
              return Number(raw)
            })()
          return isNaN(num) ? sum : sum + num
        }, 0)
      },

      // ── sumWhere(matchKey, matchValue, valueKey) ──────────────────────────
      sumWhere(matchKey: string, matchValue: any, valueKey: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []

        // matchValue may arrive as a synthetic option object {value, label} when
        // the calling expression scope wraps plain Select fields (evalRowExprField
        // converts plain strings to {value:v, label:v} for dot-access).
        // Unwrap to get the real primitive so String(matchValue) != '[object Object]'.
        const unwrapMV = (mv: any): any => {
          if (mv && typeof mv === 'object' && !Array.isArray(mv)) {
            return mv.value ?? mv.label ?? mv
          }
          return mv
        }
        const matchArr = Array.isArray(matchValue)
          ? matchValue.map(unwrapMV)
          : null
        const resolvedMatchValue = matchArr ? matchArr : unwrapMV(matchValue)

        return rows.reduce((sum, row) => {
          const cellVal = row[matchKey]
          const isObj = cellVal && typeof cellVal === 'object' && 'value' in cellVal
          const cellRaw   = isObj ? cellVal.value ?? cellVal.label : cellVal
          const cellLabel = isObj ? cellVal.label : undefined
          // Match by value OR label — handles both FK id and display text
          const matchOne = (mv: any) => {
            const mvStr = String(mv ?? '')
            return String(cellRaw ?? '') === mvStr ||
              (cellLabel !== undefined && String(cellLabel ?? '').toLowerCase() === mvStr.toLowerCase())
          }
          const matched = Array.isArray(resolvedMatchValue)
            ? resolvedMatchValue.some(matchOne)
            : matchOne(resolvedMatchValue)
          if (!matched) return sum
          const v = row[valueKey]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          return isNaN(num) ? sum : sum + num
        }, 0)
      },

      // ── sumWhereTill(valueKey, where, till, maxCount, maxSum, reverse) ────
      sumWhereTill(
        valueKey: string,
        where: (row: any, index: number) => boolean,
        till: (row: any, index: number) => boolean,
        maxCount: number = Infinity,
        maxSum: number = Infinity,
        reverse: boolean = false,
      ): number {
        const tbl = doc?.tableName ?? docName
        const allRows: any[] = svc.values[tbl] ?? []
        const rows = reverse ? [...allRows].reverse() : allRows
        const unwrapRow = (row: any) => {
          const out: any = {}
          for (const k of Object.keys(row)) {
            const v = row[k]
            out[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
              ? (v.label ?? v.value ?? v)
              : v
          }
          return out
        }
        let sum = 0
        let count = 0
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          const flat = unwrapRow(row)
          if (till(flat, i) || sum >= maxSum || count >= maxCount) break
          if (where(flat, i)) {
            const v = row[valueKey]
            const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
            const num = Number(raw)
            if (!isNaN(num)) { sum += num; count++ }
          }
        }
        return sum
      },

      // ── GetMaxIndex(fieldName) ────────────────────────────────────────────
      // Returns the row INDEX where fieldName has the maximum numeric value.
      // Usage: dc2.GetMaxIndex('amount')  → 0-based row index with highest amount
      // Returns -1 if no rows or no numeric values found.
      GetMaxIndex(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        let maxVal = -Infinity; let maxIdx = -1
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i][fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          if (!isNaN(num) && num > maxVal) { maxVal = num; maxIdx = i }
        }
        return maxIdx
      },

      // ── GetMinIndex(fieldName) ────────────────────────────────────────────
      // Returns the row INDEX where fieldName has the minimum numeric value.
      // Usage: dc2.GetMinIndex('amount')  → 0-based row index with lowest amount
      // Returns -1 if no rows or no numeric values found.
      GetMinIndex(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        let minVal = Infinity; let minIdx = -1
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i][fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          if (!isNaN(num) && num < minVal) { minVal = num; minIdx = i }
        }
        return minIdx
      },

      // ── GetMax(fieldName) ─────────────────────────────────────────────────
      // Returns the maximum numeric VALUE of fieldName across all rows.
      // Usage: dc2.GetMax('amount')  → highest amount number
      // Returns 0 if no rows or no numeric values.
      GetMax(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        let maxVal = -Infinity; let found = false
        for (const row of rows) {
          const v = row[fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          if (!isNaN(num)) { if (num > maxVal) maxVal = num; found = true }
        }
        return found ? maxVal : 0
      },

      // ── GetMin(fieldName) ─────────────────────────────────────────────────
      // Returns the minimum numeric VALUE of fieldName across all rows.
      // Usage: dc2.GetMin('amount')  → lowest amount number
      // Returns 0 if no rows or no numeric values.
      GetMin(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        let minVal = Infinity; let found = false
        for (const row of rows) {
          const v = row[fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          if (!isNaN(num)) { if (num < minVal) minVal = num; found = true }
        }
        return found ? minVal : 0
      },

      // ── GetIndexValue(index, fieldName, type) ─────────────────────────────
      // Returns a field value from a specific row by index.
      // type: 'label' → display text, 'value' → stored id, 'raw' → as-is (default)
      // Usage: dc2.GetIndexValue(2, 'item', 'label')  → item label in row 2
      // Returns null if index out of range or field not found.
      GetIndexValue(index: number, fieldName: string, type: 'label' | 'value' | 'raw' = 'raw'): any {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        if (index < 0 || index >= rows.length) return null
        const row = rows[index]
        const v = row[fieldName]
        if (v === undefined || v === null) return null
        if (v && typeof v === 'object' && 'value' in v) {
          if (type === 'label') return v.label ?? v.value ?? null
          if (type === 'value') return v.value ?? null
          return v
        }
        // Plain primitive — a record loaded from the DB stores the FK id only.
        // Resolve the display text the same way the grid's read-only cell
        // renderer does, so 'label' returns "IRONING", not 10000000000328.
        if (type === 'label') return resolveCellLabel(svc, row, fieldName, v, rows)
        return v
      },

      // ── GetFieldSum(fieldName) ────────────────────────────────────────────
      // Sum all numeric values of a field across all rows.
      // Usage: dc2.GetFieldSum('amount')
      GetFieldSum(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        return rows.reduce((sum: number, row: any) => {
          const v = row[fieldName]
          const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
          const num = Number(raw)
          return isNaN(num) ? sum : sum + num
        }, 0)
      },

      // ── GetFieldCount(fieldName) ──────────────────────────────────────────
      // Count rows where fieldName is non-empty / non-null.
      // Usage: dc2.GetFieldCount('item')
      GetFieldCount(fieldName: string): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        return rows.filter((row: any) => {
          const v = row[fieldName]
          if (v === null || v === undefined || v === '') return false
          if (v && typeof v === 'object' && 'value' in v) return v.value !== null && v.value !== ''
          return true
        }).length
      },

      // ── FindRowIndex(fieldName, matchValue) ───────────────────────────────
      // Returns the FIRST row index where fieldName equals matchValue.
      // Matches by value OR label for Select/FK fields.
      // Usage: dc2.FindRowIndex('item', 'YARN001')
      // Returns -1 if not found.
      FindRowIndex(fieldName: string, matchValue: any): number {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        const target = String(matchValue ?? '')
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i][fieldName]
          if (v && typeof v === 'object' && 'value' in v) {
            if (String(v.value ?? '') === target || String(v.label ?? '').toLowerCase() === target.toLowerCase()) return i
          } else {
            if (String(v ?? '') === target) return i
          }
        }
        return -1
      },

      // ── GetDelimiter(fieldName, type, separator) ──────────────────────────
      // Joins all row values of fieldName into a single delimited string.
      // type:      'label'  → display text (for Select/FK fields)
      //            'value'  → stored id/value (for Select/FK fields)
      //            'raw'    → cell as-is (default)
      // separator: any string — default ','
      // Skips empty/null values automatically.
      // Usage:
      //   dc2.GetDelimiter('size', 'label', ',')   → "S,M,L"
      //   dc2.GetDelimiter('size', 'value', ' | ') → "1 | 2 | 3"
      //   dc2.GetDelimiter('qty',  'raw',   '-')   → "10-20-30"
      GetDelimiter(fieldName: string, type: 'label' | 'value' | 'raw' = 'raw', separator: string = ','): string {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = svc.values[tbl] ?? []
        const parts: string[] = []
        for (const row of rows) {
          const v = row[fieldName]
          if (v === null || v === undefined || v === '') continue
          let out: any
          if (v && typeof v === 'object' && 'value' in v) {
            if (type === 'label') out = v.label ?? v.value
            else if (type === 'value') out = v.value
            else out = v.label ?? v.value
          } else {
            out = v
          }
          const str = String(out ?? '').trim()
          if (str !== '') parts.push(str)
        }
        return parts.join(separator)
      },

      setHidden(hidden: boolean) {
        svc.dcOverrides = { ...svc.dcOverrides, [docName]: { ...svc.dcOverrides[docName], hidden } }
        svc.notify()
      },
      setReadonly(readonly: boolean) {
        svc.dcOverrides = { ...svc.dcOverrides, [docName]: { ...svc.dcOverrides[docName], readonly } }
        svc.notify()
      },
      getRow(index: number) { return buildRowProxy(index) },
      async addRow(row: any): Promise<void> {
        const tblName: string = doc?.tableName ?? docName
        const existing: any[] = [...((svc.values as any)[tblName] ?? [])]
        const newRow: any = { [`${tblName}id`]: 0 }
        // Initialize all fields to their schema defaults.
        // For list-type Select fields, resolve the default string to a proper
        // option object {value, label} so that:
        //   1. The dropdown shows the correct selected item immediately
        //   2. Row expr fields using drcr.value / _drcr work consistently
        //      whether the field was set by user interaction or defaultValue
        for (const f of doc?.fields ?? []) {
          const dv = f.defaultValue ?? null
          const ff = f as any
          if (dv && ff.modeOfEntry === 'Select' && ff.listType === 'list' && typeof dv === 'string') {
            const listItems = (ff.paramList ?? '').split(',').map((s: string) => s.trim()).filter(Boolean)
            const match = listItems.find((item: string) => {
              const [val, lbl] = item.includes(':') ? item.split(':') : [item, item]
              return val === dv || lbl === dv || item === dv
            })
            if (match) {
              const [val, lbl] = match.includes(':') ? match.split(':') : [match, match]
              newRow[f.name] = { value: val.trim(), label: (lbl ?? val).trim() }
            } else {
              newRow[f.name] = dv
            }
          } else {
            newRow[f.name] = dv
          }
        }
        // Seed from active row first (the row the user currently has selected),
        // then let the caller's explicit overrides win on top.
        const activeIdx = svc.activeRowIndex[docName]
        if (activeIdx !== undefined) {
          const activeRowData = existing[activeIdx]
          if (activeRowData) Object.assign(newRow, activeRowData, { [`${tblName}id`]: 0 })
        }

        // ── Auto-inject subno{dcName} for pop-grid rows ──────────────────────
        // When a pop-grid DC (asPopGrid) adds a row, automatically set the
        // subno{dcName} FK field from the parent DC row's subkey.
        // Priority: _popEventContext (set by firePopEvent with exact rowIdx)
        //           > activeRowIndex (fallback for script-only calls)
        if (doc?.asPopGrid) {
          const subNoField = `subno${docName}`  // e.g. subnodc4
          // Always inject subnodc4 — seeding from an existing pop-grid row (same DC active row)
          // may have copied a wrong subnodc4 from a different parent. Caller-supplied value wins,
          // otherwise determine from _popEventContext or activeRowIndex.
          if (!(row && subNoField in row)) {
            // Use _popEventContext when available — it has the exact parent row + subkey
            const ctx = svc._popEventContext
            const ctxKeyValue = ctx?.subKeyValue
            if (ctxKeyValue != null && ctxKeyValue !== '') {
              // Best path: firePopEvent set the context with exact subkey
              newRow[subNoField] = ctxKeyValue
            } else {
              // Fallback: _popEventContext missing or subKeyValue null — use activeRowIndex
              const parentDoc = svc.schema.documents.find((d: any) =>
                d.fields?.some((f: any) => (f as any).popDCName === docName)
              )
              if (parentDoc) {
                const subKeyField = `subkey${parentDoc.name}`
                const parentActiveIdx = svc.activeRowIndex[parentDoc.name]
                const parentRows: any[] = svc.values[parentDoc.tableName] ?? []
                const parentRow = parentActiveIdx !== undefined
                  ? parentRows[parentActiveIdx]
                  : parentRows[parentRows.length - 1]
                const skVal = parentRow?.[subKeyField]
                if (skVal != null && skVal !== '') newRow[subNoField] = skVal
              }
            }
          }
        }

        // Apply caller-supplied field overrides (value | expr string)
        const scope = { ...svc.appVars, ...svc.values, ...newRow }
        for (const [k, v] of Object.entries(row ?? {})) {
          newRow[k] = typeof v === 'string' ? evalExpr(v, { ...scope, ...newRow }) ?? v : v
        }
        const newRowIdx = existing.length
        // Coerce incoming row values to schema-declared types
        const coercedRow: any = { ...newRow }
        for (const f of (doc?.fields ?? [])) {
          const v = coercedRow[f.name]
          if (v === null || v === undefined) continue
          if (f.fieldType === 'character' && typeof v === 'number') {
            coercedRow[f.name] = String(v)
          } else if (f.fieldType === 'numeric' && typeof v === 'string' && !isNaN(Number(v)) && v !== '') {
            coercedRow[f.name] = Number(v)
          }
        }
        existing.push(coercedRow)
        // setGridRows re-evaluates all row expr fields (e.g. drcr, amount = qty*rate)
        svc.setGridRows(tblName, existing)
        // Mark as active row so field events and subsequent addRow calls have correct context
        svc.setActiveRowIndex(docName, newRowIdx)
        // Fire row lifecycle events — mirrors what the UI + button does
        void svc.runSchemeActions(ACTION_EVENT.OnRowAdd, docName)
        svc.fireDCEvent(docName, 'onRowAdd')
        // Fire OnRowChange so dc-level OnRowChange actions run for the new row
        void svc.runSchemeActions(ACTION_EVENT.OnRowChange, docName, newRowIdx)
        // Fire OnFieldInit for every field in the new row.
        for (const f of doc?.fields ?? []) {
          if (f.name) svc.fireFieldEvent(f.name, 'init', newRowIdx)
        }
        // Resolve hidden Select fields in the new row (taxcode, ataxcode etc.)
        // These are skipped by useFieldOptions (skip=hidden) so must be resolved here.
        // Awaited so that by the time addRow() resolves, hidden selects + fill targets are populated.
        await svc._resolveHiddenGridSelectsForRow(docName, tblName, newRowIdx)

        // ── Field-level Fill for the new row ──────────────────────────────
        // modeOfEntry:'Fill' takes its value from a column of its fillSource's
        // OPTION object (pertrans ← natofpay.TSHOLDAMTPT). That logic lives in
        // GridDocumentView, so it only runs once the grid renders the row —
        // after a script-driven addRow has returned and, in an import, after
        // the record has been saved: the value appears on screen but is not in
        // the record. Do it here so the row is complete the moment it exists.
        await svc._applyRowFillFields(docName, tblName, newRowIdx)

        // ── Resolve chained sql-expr fields for the new row ──────────────────
        // e.g. itemledger(sql) → ledgname(sql,:itemledger) — N levels deep.
        // Loops until nothing new resolves (handles A→B→C→D→E chains).
        const sqlExprFieldsAR = (doc?.fields ?? []).filter((f: any) =>
          f.exprMode === 'sql' && f.sql?.sql?.trim()
        )
        if (sqlExprFieldsAR.length > 0) {
          const resolvedAll: Record<string, any> = {}
          const pendingAR = new Set(sqlExprFieldsAR.map((f: any) => f.name))
          const currentRowAR = (): any =>
            ({ ...(svc.values[tblName] as any[])?.[newRowIdx] ?? {}, ...resolvedAll })

          for (let pass = 0; pass < 10 && pendingAR.size > 0; pass++) {
            const passResolved: Record<string, any> = {}
            for (const sf of sqlExprFieldsAR) {
              if (!pendingAR.has(sf.name)) continue
              const sqlParams = (sf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
                .map((p: string) => p.slice(1).toLowerCase())
              const rowSnap = currentRowAR()
              const bindParams: Record<string, any> = {}
              let hasMissing = false
              for (const p of sqlParams) {
                const raw = rowSnap[p] ?? rowSnap[p.toUpperCase()] ??
                  (svc.values as any)[p] ?? (svc as any).appVars?.[p]
                if (raw === null || raw === undefined || raw === '') {
                  if (_isOptP(sf.sql.sql, p)) { bindParams[p] = null; continue }   // :param* — empty allowed
                  hasMissing = true; break
                }
                bindParams[p] = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw
              }
              if (hasMissing) continue
              try {
                const res = await queryData(svc.appName, sf.sql.sql, bindParams, undefined, fieldSqlRef(svc.schema?.name, sf))
                const rows2: any[] = res.data?.rows ?? []
                if (rows2.length > 0) {
                  passResolved[sf.name] = Object.values(rows2[0])[0] ?? null
                  pendingAR.delete(sf.name)
                }
              } catch { /* skip */ }
            }
            if (Object.keys(passResolved).length === 0) break
            Object.assign(resolvedAll, passResolved)
          }
          if (Object.keys(resolvedAll).length > 0) {
            const latestRows = [...(svc.values[tblName] as any[])]
            latestRows[newRowIdx] = { ...latestRows[newRowIdx], ...resolvedAll }
            svc.setGridRows(tblName, latestRows)
          }
        }
      },
      eachRow(cb: (row: any, index: number) => void) {
        const rows: any[] = svc.values[doc?.tableName ?? docName] ?? []
        rows.forEach((_, i) => cb(buildRowProxy(i), i))
      },

      // batch(fn) — run many setValue calls and re-render ONCE at the end.
      // Every setValue re-renders the whole grid; on a 70-row grid that is
      // ~0.3 s each, so per-row updates from a script took ~45 s.
      //   dc2.batch(() => { for (...) dc2.setValue(i, 'rate', r) })
      batch<T>(fn: () => T): T {
        return svc.batchNotify(fn)
      },

      // setValue(rowIndex, fieldName, value) — update a specific row's field
      // Oracle compat: dc2.setValue(0, 'amount', 100)
      setValue(rowIndex: number, fieldName: string, value: any) {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = [...(svc.values[tbl] ?? [])]
        if (rowIndex >= 0 && rowIndex < rows.length) {
          rows[rowIndex] = applyCellValue(rows[rowIndex], fieldName, value)
          svc.setGridRows(tbl, rows, fieldName, rowIndex)
        }
      },

      // setValues(list) — set many cells with ONE grid update.
      // Each setValue recomputes the grid (~0.1 s per call on a 70-row grid), so a
      // script that sets 2 fields on 70 rows took ~15 s; this does it in one pass.
      //   dc2.setValues([{ rowIndex: 0, field: 'rate', value: 1.5 }, ...])
      //   dc2.setValues([[0, 'rate', 1.5], [1, 'rate', 2]])
      setValues(list: Array<{ rowIndex: number; field: string; value: any } | [number, string, any]>) {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = [...(svc.values[tbl] ?? [])]
        let changed = false
        for (const item of list ?? []) {
          const [ri, fn, val] = Array.isArray(item) ? item : [item.rowIndex, item.field, item.value]
          if (ri >= 0 && ri < rows.length && fn) { rows[ri] = applyCellValue(rows[ri], fn, val); changed = true }
        }
        if (changed) svc.setGridRows(tbl, rows)
      },

      // ── deleteRow(rowIndex) ───────────────────────────────────────────────
      // Remove a specific row by index. Fires OnRowDelete scheme action.
      // deletedRow / rowIndex / currentRow are available in scheme action scope.
      // Oracle compat: dc2.deleteRow(0)  dc2.deleteRow(rowIndex)
      deleteRow(rowIndex: number): void {
        const tbl = doc?.tableName ?? docName
        const rows: any[] = [...(svc.values[tbl] ?? [])]
        if (rowIndex < 0 || rowIndex >= rows.length) return
        // Capture the row BEFORE deletion so scheme actions can access it
        const deletedRow = { ...rows[rowIndex] }
        rows.splice(rowIndex, 1)
        svc._shiftRowStateOnDelete(docName, tbl, rowIndex)
        svc.setGridRows(tbl, rows)
        // Restore post-delete rows BEFORE firing scheme actions so that
        // dc2.values inside OnRowDelete scripts shows the correct post-delete
        // count (2 rows after deleting from 3), not the transient 3-row state.
        // deletedRow is passed via extraScope so scripts can still access it.
        ;(svc.values as any)[tbl] = rows
        void svc.runSchemeActions(ACTION_EVENT.OnRowDelete, docName, rowIndex, { deletedRow })
        svc.fireDCEvent(docName, 'onRowDelete')
      },

      // ── clear() ──────────────────────────────────────────────────────────
      // Remove ALL rows from this DC.
      // Oracle compat: dc2.clear()
      clear(): void {
        svc.setGridRows(doc?.tableName ?? docName, [])
        svc.notify()
      },

      // fillData(name, confirm?, params?) — trigger a named dcFillData entry.
      // Works from any event context (header field or grid field).
      // dc2.fillData('fill1')                           → with confirm dialog
      // dc2.fillData('fill1', false)                   → skip confirm
      // dc2.fillData('fill1', false, {erpsourceid:100}) → skip confirm + extra params
      fillData(fillName: string, confirm: boolean = true, params?: Record<string, any>) {
        const handler = (svc as any)._fillHandlers[docName]
        if (handler) {
          handler(fillName, confirm, params)
        } else {
          // Handler not yet registered — queue it; GridDocumentView replays the queue
          // the moment this DC mounts.
          ;(svc as any)._pendingFillCalls.push({ docName, fillName, confirm, params })
          // A DC sitting on a tab that is not open is never mounted, so the queued call
          // would wait for the user to click that tab. Open it: the grid mounts, the
          // queue drains and the fill popup appears — so dc5.fillData('fill1') works
          // from a button no matter which tab is showing.
          window.dispatchEvent(new CustomEvent('css:activateDC', { detail: { docName } }))
        }
      },
      // activate() — make this DC the visible tab (header-tabbed / tabbed layouts).
      //   dc5.activate()   → switches the tab strip to dc5
      activate() {
        window.dispatchEvent(new CustomEvent('css:activateDC', { detail: { docName } }))
      },
      // focus(fieldName, rowIndex?) — put the cursor in a grid cell.
      //   dc2.focus('barcode')        → active row's "barcode" cell (default)
      //   dc2.focus('barcode', 0)     → first row
      //   dc2.focus('barcode', dc2.rowCount - 1)  → last row
      // For header (non-grid) DCs, rowIndex is ignored.
      focus(fieldName: string, rowIndex?: number) {
        const ri = rowIndex ?? svc.activeRowIndex[docName] ?? 0
        window.dispatchEvent(new CustomEvent('css:focusField', { detail: { fieldName, rowIndex: ri } }))
      },
    }
    Object.defineProperties(dcProxy, {
      hidden: {
        get() { return !!(svc.dcOverrides[docName]?.hidden) },
        set(v: boolean) {
          svc.dcOverrides = { ...svc.dcOverrides, [docName]: { ...svc.dcOverrides[docName], hidden: v } }
          svc.notify()
        },
        enumerable: true, configurable: true,
      },
      readonly: {
        get() { return !!(svc.dcOverrides[docName]?.readonly) },
        set(v: boolean) {
          svc.dcOverrides = { ...svc.dcOverrides, [docName]: { ...svc.dcOverrides[docName], readonly: v } }
          svc.notify()
        },
        enumerable: true, configurable: true,
      },
    })
    // Wrap with Proxy so dc2.fieldName returns array of that field's values across all rows
    // e.g. dc2.dramount → [1000, 500, 250] for use with total(dc2.dramount)
    const dcProxyWrapped = new Proxy(dcProxy, {
      get(target: any, prop: string) {
        if (prop in target) return target[prop]
        if (typeof prop === 'string' && /^[a-z_][a-zA-Z0-9_]*$/.test(prop)) {
          if (isGrid) {
            // Grid DC: dc2.fieldName -> array of values across all rows
            const tbl = doc?.tableName ?? docName
            const rows: any[] = svc.values[tbl] ?? []
            return rows.map((r: any) => {
              const v = r[prop]
              return (v && typeof v === 'object' && 'value' in v) ? v.value : v
            })
          } else {
            // Header DC: dc1.fieldName -> unwrapped scalar, same as unwrappedHeader.
            // Select/Reference fields store {value: id, label: displayText}.
            // unwrappedHeader exposes them as label ?? value so grid expressions like
            //   staxcode === dc1.ogtaxcode1  compare the label string on both sides.
            // dc1._fieldName returns the raw FK value (id) for FK reference fields.
            if (typeof prop === 'string' && prop.startsWith('_')) {
              const realProp = prop.slice(1)
              const vv = svc.values[realProp]
              if (vv && typeof vv === 'object' && !Array.isArray(vv) && 'value' in vv)
                return (vv as any).value
              return vv
            }
            const v = svc.values[prop]
            if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
              return (v as any).label ?? (v as any).value
            return v
          }
        }
        return target[prop]
      }
    })
    return dcProxyWrapped
  }

  // ── buildFormProxy ────────────────────────────────────────────────────────
  // Creates a CSSForm proxy — mirrors CSSForm interface from the designer.
  // Properties support both getter and setter so assignment syntax works:
  //   form.readonly = true  OR  form.setReadonly(true)
  private buildFormProxy() {
    const svc = this
    const formProxy: any = {
      get name() { return svc.schema.name },
      get caption() { return svc.schema.caption },
      get values() {
        // Return all schema fields — missing ones default to null so hidden fields show up
        const allFields: Record<string, any> = {}
        for (const doc of svc.schema.documents) {
          if (!doc.asGrid) {
            for (const f of doc.fields) {
              allFields[f.name] = svc.values[f.name] ?? null
            }
          }
        }
        // Merge with actual values (includes dynamic keys like recid, grid arrays)
        return { ...allFields, ...svc.values }
      },
      get variables() { return svc.appVars },
      getField(fieldName: string) { return svc.buildFieldProxy(fieldName) },
      getDC(dcName: string) { return svc.buildDCProxy(dcName) },
      setReadonly(v: boolean) { svc.setReadOnly(v) },
      setLoading(v: boolean, caption?: string) { svc.setLoading(v, caption) },
      setStatus(s: { name: string; caption: string; color?: string }) {
        svc.setStatus(s as FormStatus)
      },
      removeStatus(name: string) { svc.removeStatus(name) },
      getValue(name: string) { return svc.values[name] },
      setValue(name: string, v: any) { svc.setFieldValue(name, v) },
      setVariable(name: string, v: any) { (svc.appVars as any)[name] = v },
      getVariable(name: string) { return (svc.appVars as any)[name] },
      // A script save does what the toolbar's Save does: staged attachments (attachment(...))
      // are uploaded once the record id is known — BEFORE newForm() wipes them — and the
      // promise is returned so `await form.save()` really waits.
      save() {
        return svc.saveForm({ fromScript: true }).then(() => svc._uploadStagedAttachments(Number(svc.values.recid ?? 0)))
      },
      saveandclear() {
        return svc.saveForm({ fromScript: true })
          .then(() => svc._uploadStagedAttachments(Number(svc.values.recid ?? 0)))
          .then(() => svc.newForm())
          .catch((e: any) => { console.warn('[form.saveandclear]', e?.message) })
      },
      savenew() {
        return svc.saveForm({ fromScript: true })
          .then(() => svc._uploadStagedAttachments(Number(svc.values.recid ?? 0)))
          .then(() => svc.newForm())
          .catch((e: any) => { console.warn('[form.savenew]', e?.message) })
      },
      clear() { svc.newForm() },
      new() { svc.newForm() },
      forceSave: () => svc.forceSave({ fromScript: true }),
      refresh() { svc.notify() },
      alert(msg: string) { alert(msg) },
      confirm(msg: string) { return window.confirm(msg) },
      navigate(page: string, params?: Record<string, any>) { svc.onOpenPage?.('screen', page, params ?? {}) },
      openScreen(name: string, params?: Record<string, any>, popUp?: boolean, popupSize?: { width?: number; height?: number }) { svc.onOpenPage?.('screen', name, params ?? {}, popUp, popupSize) },
      openReport(name: string, params?: Record<string, any>, popUp?: boolean, popupSize?: { width?: number; height?: number }) { svc.onOpenPage?.('report', name, params ?? {}, popUp, popupSize) },
      // ── uploadFile(accept?) ── open file picker → base64 + metadata ─────────
      // Returns Promise<{ base64, name, size, type } | null> (null = cancelled).
      // Usage: const f = await form.uploadFile('.pdf')
      //        if (!f) return
      //        const result = await plugin('com.css.ebpdf', 'EBPDF.EXTRACT', { pdf_base64: f.base64, filename: f.name })
      /** this record's attachments [{ filename, size, staged? }] */
      getAttachments() { return svc._listAttachments() },
      /** one attachment's content { filename, base64, size, type } — e.g. for a mail attachment */
      getAttachment(filename: string) { return svc._readAttachment(filename) },
      /** a print (Visual design or FastReport .frx) as a PDF file — see printPdf in the action scope */
      async printPdf(name: any, type: 'auto' | 'design' | 'report' = 'auto') {
        const { printToPdf } = await import('../print/printPdf')
        return printToPdf(svc, name, type)
      },
      uploadFile(accept = '*/*'): Promise<{ base64: string; name: string; size: number; type: string } | null> {
        return new Promise(resolve => {
          const inp = document.createElement('input')
          inp.type = 'file'
          inp.accept = accept
          inp.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
          document.body.appendChild(inp)
          const cleanup = () => { try { document.body.removeChild(inp) } catch {} }
          inp.addEventListener('cancel', () => { cleanup(); resolve(null) })
          inp.addEventListener('change', () => {
            const file = inp.files?.[0]
            cleanup()
            if (!file) { resolve(null); return }
            const reader = new FileReader()
            reader.onload = () => resolve({ base64: reader.result as string, name: file.name, size: file.size, type: file.type })
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(file)
          })
          inp.click()
        })
      },
    }
    Object.defineProperty(formProxy, 'readonly', {
      get() { return svc.readonly },
      set(v: boolean) { svc.setReadOnly(v) },
      enumerable: true, configurable: true,
    })
    return formProxy
  }

  // ── Lifecycle event helpers ───────────────────────────────────────────────
  private buildEventScope(extra: Record<string, any> = {}): Record<string, any> {
    const formProxy = this.buildFormProxy()
    const setStatus = (msgOrObj: string | { name: string; caption: string; color?: string }) => {
      if (typeof msgOrObj === 'string') {
        this.setStatus({ name: '__event__', caption: msgOrObj, color: 'info' })
      } else {
        this.setStatus(msgOrObj as FormStatus)
      }
    }
    const setTitle = (_t: string) => { /* TODO: update tab title */ }

    // ── theme — the app's live colours for row / field styling from a script ──
    // Reads the CSS variables the shell publishes, so switching the app theme
    // changes what a script paints without touching the script.
    const _cssVar = (n: string): string => {
      try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() } catch { return '' }
    }
    const _rgb = (c: string): [number, number, number] | null => {
      const t = String(c ?? '').trim()
      let m = /^#([0-9a-f]{3})$/i.exec(t)
      if (m) return [0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)) as [number, number, number]
      m = /^#([0-9a-f]{6})$/i.exec(t)
      if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as [number, number, number]
      m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(t)
      if (m) return [+m[1], +m[2], +m[3]]
      return null
    }
    const theme = {
      /** the app's main colour (same one the toolbar and grid header use) */
      get primary(): string { return _cssVar('--css-primary') || (window as any).__cssAppPrimary || '#0d5eaa' },
      get secondary(): string { return _cssVar('--css-secondary') || (window as any).__cssAppSecondary || '#006F8E' },
      /** a see-through shade of a colour, for a row background: theme.tint(12) */
      tint(pct = 12, color?: string): string {
        const c = color ?? this.primary
        const r = _rgb(c)
        return r ? `rgba(${r[0]}, ${r[1]}, ${r[2]}, ${Math.min(100, Math.max(0, pct)) / 100})`
                 : `color-mix(in srgb, ${c} ${pct}%, transparent)`
      },
      /** black or white — whichever stays readable on `bg` */
      contrast(bg?: string): string {
        const r = _rgb(bg ?? this.primary)
        if (!r) return '#111827'
        return (r[0] * 299 + r[1] * 587 + r[2] * 114) / 1000 > 150 ? '#111827' : '#ffffff'
      },
      // fixed status colours, so every form marks rows the same way
      danger:  '#dc2626', success: '#16a34a', warning: '#d97706',
      info:    '#2563eb', muted:   '#6b7280',
    }

    // Per-field-name shortcuts: each field name directly accessible as CSSField
    const fieldShortcuts: Record<string, any> = {}
    const _svc = this  // capture for closures below
    for (const doc of this.schema.documents) {
      for (const f of doc.fields) {
        if (f.name && f.name !== 'recid') {
          const proxy = this.buildFieldProxy(f.name)
          fieldShortcuts[f.name] = proxy   // bare name: company → .value returns full object
          // $field prefix: .value returns label string (display text) — Oracle compat
          // $merchmgr.value === 'SANTHOSH'  (label)
          // merchmgr.value  === { value:..., label:'SANTHOSH', empname:... } (full object)
          const _fname = f.name
          const labelProxy = Object.create(proxy)
          Object.defineProperty(labelProxy, 'value', {
            get() {
              const v = _svc.values[_fname]
              // Full object stored (New form / after selection)
              if (v && typeof v === 'object' && !Array.isArray(v)) {
                return v.label ?? v.value ?? v
              }
              // Raw ID loaded from DB — look up in options
              if (v != null) {
                const opts: any[] = _svc.fieldOptions[_fname] ?? []
                const matched = opts.find((o: any) => String(o.value) === String(v))
                if (matched) return matched.label ?? matched.value ?? v
              }
              return v
            },
            enumerable: true, configurable: true,
          })
          fieldShortcuts[`$${f.name}`] = labelProxy
        }
      }
    }

    // Per-dc-name shortcuts: each dc name directly accessible as CSSDC
    const dcShortcuts: Record<string, any> = {}
    for (const doc of this.schema.documents) {
      dcShortcuts[doc.name] = this.buildDCProxy(doc.name)
    }

    // Scheme-exported functions: formatDate, getPartyLOD, getPartyTDS, totalTaxAssval, …
    const schemeFns = this._compileSchemeFunctions()

    // ── Scope priority (last spread wins) ───────────────────────────────────
    // 1. appVars (live) — app-level variables (login_company, username…) AND
    //                     compiled app functions from {appName}.cssjs (TestFn, data2Option…)
    //    Uses _appVarsRef.current if available (always up-to-date, avoids stale snapshot
    //    from when FormService was constructed before _loadAppFunctions completed).
    //    Falls back to this.appVars for local setVariable() overrides.
    // 2. values       — raw form field values (backward compat — field proxies below win for scripts)
    // 3. dcShortcuts  — dc1/dc2 CSSDC proxies
    // 4. fieldShortcuts — every field name as a CSSField proxy (wins over raw values)
    // 5. schemeFns    — form-specific functions from schema.functions (wins over app functions)
    // 6. extra        — row context, per-call overrides (highest priority)
    const liveAppVars = this._appVarsRef?.current ?? this.appVars
    return {
      ...liveAppVars,       // (1) live app variables + app-level cssjs functions
      ...this.appVars,      //     merge local setVariable() overrides on top
      ...this.values,       // (2) raw field values
      recid: Number(this.values.recid ?? 0),   // explicit recid — always a number
      ...dcShortcuts,       // (3) dc proxies
      ...fieldShortcuts,    // (4) field proxies — override raw values
      ...schemeFns,         // (5) form-specific functions — override app functions of same name
      form: formProxy,
      field: (fieldName: string) => this.buildFieldProxy(fieldName), // field('dim1').setHidden(true) etc.
      // Note: overridden per-field in fireFieldEvent with the specific field proxy
      $form: this,
      $service: this,
      isNew: this.isNew,
      theme,
      setStatus,
      setTitle,
      // ── getRowValue(fieldName, rowIndex) ────────────────────────────────────
      // Returns the raw scalar value of a field at a given row index within the
      // CURRENT DC context (resolved from extra.$dcName / extra.$rowIndex or
      // activeRowIndex). Unwraps reference objects to their .value.
      // Usage in grid field expressions:
      //   getRowValue('sprice', $rowIndex - 1)   ← previous row
      //   getRowValue('sprice', 0)               ← first row
      getRowValue: (fieldName: string, rowIndex: number): any => {
        // Determine which DC we're in from extra context
        const dcName: string | undefined = (extra as any).$dcName
        if (!dcName) {
          // Fallback: search all grid DCs for a field match
          for (const doc of this.schema.documents) {
            if (!doc.asGrid) continue
            const rows: any[] = this.values[doc.tableName] ?? []
            if (rowIndex >= 0 && rowIndex < rows.length) {
              const val = rows[rowIndex]?.[fieldName]
              if (val !== undefined) {
                return (val && typeof val === 'object' && 'value' in val) ? val.value : val
              }
            }
          }
          return null
        }
        const doc = this.schema.documents.find((d: any) => d.name === dcName)
        if (!doc) return null
        const rows: any[] = this.values[doc.tableName] ?? []
        if (rowIndex < 0 || rowIndex >= rows.length) return null
        const val = rows[rowIndex]?.[fieldName]
        return (val && typeof val === 'object' && !Array.isArray(val) && 'value' in val) ? val.value : (val ?? null)
      },
      // ── attachmentUrl(name, recid, filename, expiresIn?) ──────────────────────
      // Generate a short-lived public URL for an attachment — safe to include in emails.
      // Usage: const url = await attachmentUrl('ordm', recid, 'ATPL.pdf')
      attachmentUrl: async (formName: string, recid: string | number, filename: string, expiresIn = '7d') => {
        try {
          const r: any = await apiInstance.post(
            `/api/app-users/${this.appName}/attachments/share`,
            { name: formName, recid: String(recid), filename, expiresIn }
          )
          return r.data?.url ?? null
        } catch (e: any) {
          console.warn('[attachmentUrl]', e?.message)
          return null
        }
      },

      // ── Loading overlay — showLoading('…') / hideLoading() /
      //    await withLoading('…', async () => {…}) / setLoadingText / setLoadingProgress
      showLoading, hideLoading, withLoading, setLoadingText, setLoadingProgress,

      // ── runQuery — available in all scheme action scripts ─────────────────
      // Returns a Promise<any[]> so scripts can use .then() or await.
      // Params are automatically unwrapped from option objects so scripts can
      // pass field proxies or raw values interchangeably.
      // e.g. runQuery("select * from t where id=:id", { id: myfield.value })
      runQuery: (sql: string, params: Record<string, any> = {}) => {
        // Unwrap option objects in params — scripts may pass field.value directly
        const resolved: Record<string, any> = {}
        for (const [k, v] of Object.entries(params)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // Prefer a column matching the param name, then label, then value
            const key = k.toLowerCase()
            const rawKeys = Object.keys(v)
            const exactKey = rawKeys.find(rk => rk.toLowerCase() === key)
            if (exactKey) { resolved[k] = v[exactKey]; continue }
            const prefixKeys = rawKeys.filter(rk =>
              rk.toLowerCase().startsWith(key) && rk !== 'value' && rk !== 'label'
            )
            if (prefixKeys.length) {
              const nameKey = prefixKeys.find(rk => rk.toLowerCase().endsWith('name'))
              resolved[k] = v[nameKey ?? prefixKeys[0]]; continue
            }
            resolved[k] = v.label ?? v.value
          } else {
            resolved[k] = v
          }
        }
        const capturedSerial    = (extra as any).__fieldSerial
        const capturedSerialKey = (extra as any).__fieldSerialKey
        return queryData(this.appName, sql, resolved)
          .then((res: any) => {
            // Discard stale response if the field was re-triggered while network was slow.
            // Skip when __noSerialCheck is set (aggregate/expr fields fired from
            // _applyGridAggregates — not rapid-typed user input).
            if (!((extra as any).__noSerialCheck) &&
                capturedSerialKey !== undefined &&
                capturedSerial !== undefined &&
                this._fieldEventSerial[capturedSerialKey] !== capturedSerial) {
              console.debug('[runQuery] stale response discarded for', capturedSerialKey)
              return []
            }
            return res.data?.rows ?? res.data?.data ?? []
          })
          .catch((e: any) => { console.warn('[runQuery]', e); return [] })
      },
      // ── runDDL — execute INSERT/UPDATE/DELETE/CREATE/DROP etc. ───────────────
      // Returns Promise<{ rowCount: number }> so scripts can await it.
      // e.g. await runDDL("insert into t(col) values(:val)", { val: 'x' })
      // e.g. await runDDL(`delete from transprefixseq`, {})
      runDDL: async (sql: string, params: Record<string, any> = {}) => {
        try {
          // Sanitize params — undefined → null, and unwrap option/field objects
          // (e.g. a Select field's value {value, label, ...}) down to their
          // primitive FK so :param binds correctly. Without this, passing a field
          // value directly (e.g. {sessid: sessid}) sent the whole object.
          const sanitized: Record<string, any> = {}
          for (const [k, v] of Object.entries(params)) {
            if (v === undefined) { sanitized[k] = null; continue }
            if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
              const key = k.toLowerCase()
              const rawKeys = Object.keys(v)
              const exactKey = rawKeys.find(rk => rk.toLowerCase() === key)
              sanitized[k] = exactKey ? (v as any)[exactKey] : ((v as any).value ?? (v as any).label ?? null)
              continue
            }
            sanitized[k] = v
          }
              const res = await executeSQL(this.appName, sql, sanitized)
          if (!res.data?.status && res.data?.error) {
            console.warn('[runDDL]', res.data.error?.errMessage ?? res.data.error)
          }
          return res.data?.data ?? res.data ?? {}
        } catch (e: any) {
          console.warn('[runDDL]', e?.message ?? e)
          return {}
        }
      },
      // ── openReport / openScreen / navigate — open a page as a tab ───────────
      // From any action/expression script:
      //   openReport('SalesRegister', { fromdate, todate })  → opens report tab
      //   openScreen('customer', { custid })                 → opens screen tab
      //   openReport('SalesRegister', { ... }, true)         → opens as a popup
      // Params become the page's link params (loaded into report params / form).
      // No-ops until the host (Home) registers svc.onOpenPage.
      openReport: (name: string, params: Record<string, any> = {}, popUp?: boolean, popupSize?: { width?: number; height?: number }) => this.onOpenPage?.('report', name, params, popUp, popupSize),
      openScreen: (name: string, params: Record<string, any> = {}, popUp?: boolean, popupSize?: { width?: number; height?: number }) => this.onOpenPage?.('screen', name, params, popUp, popupSize),
      navigate:   (name: string, params: Record<string, any> = {}) => this.onOpenPage?.('screen', name, params),
      // activateTab(dcName) — switch the visible tab to a DC (header-tabbed/tabbed).
      activateTab: (dcName: string) => window.dispatchEvent(new CustomEvent('css:activateDC', { detail: { docName: dcName } })),
      // ── api — HTTP helpers (axios apiInstance, auth token auto-attached) ────
      // Relative URLs ("/api/...") hit this app's server; absolute URLs work too.
      // All return the parsed response body (res.data) as a Promise — use await.
      //   const data = await api.get(`/api/app-users/${appname}/reports`)
      //   const r    = await api.post('/api/...', { key: value })
      //   await api.put(url, body) / await api.del(url)
      // On error they log a warning and return null (so a failed call won't abort
      // the whole script). Use api.raw(...) if you need to inspect status/headers.
      api: {
        get:    (url: string, config?: any) => apiInstance.get(url, config).then(r => r.data).catch((e: any) => { console.warn('[api.get]', e?.message ?? e); return null }),
        post:   (url: string, body?: any, config?: any) => apiInstance.post(url, body, config).then(r => r.data).catch((e: any) => { console.warn('[api.post]', e?.message ?? e); return null }),
        put:    (url: string, body?: any, config?: any) => apiInstance.put(url, body, config).then(r => r.data).catch((e: any) => { console.warn('[api.put]', e?.message ?? e); return null }),
        patch:  (url: string, body?: any, config?: any) => apiInstance.patch(url, body, config).then(r => r.data).catch((e: any) => { console.warn('[api.patch]', e?.message ?? e); return null }),
        del:    (url: string, config?: any) => apiInstance.delete(url, config).then(r => r.data).catch((e: any) => { console.warn('[api.del]', e?.message ?? e); return null }),
        // Full axios response ({ data, status, headers }) — does not swallow errors.
        raw:    (method: string, url: string, body?: any, config?: any) => apiInstance.request({ method, url, data: body, ...(config ?? {}) }),
      },
      // callApi(method, url, body) — one-shot helper returning parsed body or null.
      callApi: (method: string, url: string, body?: any) =>
        apiInstance.request({ method: (method || 'GET').toUpperCase(), url, data: body })
          .then((r: any) => r.data).catch((e: any) => { console.warn('[callApi]', e?.message ?? e); return null }),
      // ── plugin(id, action, param, app?) — call a server plugin ─────────────
      // Invokes POST /api/plugins/{app}/{id}/execute with { action, param }.
      // `app` defaults to the current application. Returns the parsed plugin
      // result ({ status, data, message }) as a Promise — use await. On a
      // transport error it logs a warning and returns { status:false, message }.
      // The plugin must be INSTALLED (Admin → Plugins) or the host rejects it.
      //   const r = await plugin('com.webtel.eway', 'EINVOICE.GENIRN',
      //                          { id: recid, gstin, header: 'einv_hdr', details: 'einv_dtl' })
      //   if (r.status) toast.success('IRN ' + r.data[0].Irn)
      plugin: (id: string, action: string, param: any = {}, app?: string) =>
        apiInstance.post(`/api/plugins/${app || this.appName}/${encodeURIComponent(id)}/execute`, { action, param })
          .then((r: any) => r.data)
          .catch((e: any) => { console.warn('[plugin]', e?.message ?? e); return { status: false, message: e?.response?.data?.message ?? e?.message ?? 'request failed' } }),

      // ── refreshAutoGenerate(fieldName?) ──────────────────────────────────────
      // Re-triggers AutoGenerate fetch for the named field (or all if no name given).
      // Use after programmatically setting prefix/seq/vouchertype so the generated
      // number recalculates with the new values.
      // e.g. await refreshAutoGenerate('tdsvoucherno')
      // e.g. await refreshAutoGenerate()  — re-runs all AutoGenerate fields
      refreshAutoGenerate: (fieldName?: string) =>
        this.resolveAutoGenerateFields(fieldName ? [fieldName] : undefined),

      // ── cancelSave() / cancelDelete() ────────────────────────────────────────
      // Call from OnBeforeSave / OnBeforeDelete scripts to abort the operation.
      // Usage:  if (!invoiceno.value) { alert('Invoice No required'); return cancelSave() }
      // Returns false — the expression command propagates this to stop the action
      // chain, causing onBeforeSave() to throw 'Save cancelled by action'.
      cancelSave:   () => false,
      cancelDelete: () => false,
      // ── closePopup() — close the currently open SubGridDialog popup ────────
      // Usage from any EXPRESSION command script:
      //   closePopup()
      //   if (someCondition) { alert('fill required'); return }
      //   closePopup()
      // ── closePopup() ─────────────────────────────────────────────────────
      // Closes whichever popup is currently open:
      //   1. SubGridDialog  — calls _closePopupFn registered by FieldComponents
      //   2. Screen popup   — dispatches css:closePopup → Home.tsx setPopup(null)
      //   3. Script popup   — dispatches css:closePopup → Home.tsx setScriptPopup(null)
      // Also triggers refOnClose refresh on parent if configured.
      closePopup: () => {
        // SubGridDialog close (registered by FieldComponents when dialog opens)
        const subFn = (this as any)._closePopupFn
        if (typeof subFn === 'function') subFn()
        // Screen / script popup close (handled by Home.tsx event listener)
        window.dispatchEvent(new CustomEvent('css:closePopup'))
      },

      // ── refreshParent() ──────────────────────────────────────────────────
      // Explicitly refresh the parent report/form that opened this popup.
      // 'data'  → refresh data only (default — reruns report SQL, no full reload)
      // 'page'  → full page reload of the parent tab
      refreshParent: (mode: 'data' | 'page' = 'data') => {
        window.dispatchEvent(new CustomEvent('css:refreshParent', { detail: { mode } }))
      },
      // ── print(name, silent) — invoke the toolbar's print pipeline ──────────
      // From any scheme expression action: `print('Invoice', true)` for silent
      // (native print dialog via hidden iframe), or `print('Invoice', false)`
      // for the fullscreen iframe viewer. `name` may also be a field/variable
      // — e.g. `print(printname, true)` when the form has a `printname` field.
      //
      // Name resolution mirrors the path layout returned by
      // /api/app-users/{app}/forms/{form}/prints (which the toolbar's
      // PrintDropdown consumes):
      //   • bare name ("company")          → "{appName}/{schema.name}/{name}.frx"
      //   • path without extension         → appends ".frx"
      //   • full path                      → passed through unchanged
      // So `print('company', true)` yields the same payload as clicking the
      // toolbar dropdown's "company" entry: report = "Finance/comp/company.frx".
      print: (name: any, modeOrSilent: boolean | PrintMode = false) => {
        // A Visual Designer design with that name / caption wins; otherwise the .frx
        // (bare name → "{app}/{form}/{name}.frx", same as the toolbar's Print menu).
        const mode: PrintMode = typeof modeOrSilent === 'string' ? modeOrSilent : modeOrSilent ? 'silent' : 'preview'
        this.printTarget(name, 'auto', mode)
      },
      /** printDesign(name, mode?) — a Visual Designer design of this form */
      printDesign: (name: any, mode: PrintMode = 'preview') => { this.printTarget(name, 'design', mode) },
      /** printReport(name, mode?) — a FastReport .frx of this form */
      printReport: (name: any, mode: PrintMode = 'preview') => { this.printTarget(name, 'report', mode) },
      // ── attachment(prefix?, opts?) — programmatic file picker ─────────────
      // Mirrors the BSS attachment(prefix) helper from the old project:
      //   • Opens a native file picker (no UI dialog)
      //   • On selection, renames the file to `${prefix}_${origName}` (spaces→_)
      //   • Pushes it onto svc.attachments (uploaded after the next save)
      //   • If a grid has a 'filename' field, fills the active row's cell
      //
      // Usage in scheme expressions:
      //   attachment('invoice')                       // prefix only
      //   attachment(attfilename)                     // prefix from a form field
      //   attachment('po', { dc: 'dc2' })             // explicit DC for grid binding
      //   attachment('po', { dc: 'dc2', field: 'docfile' })  // explicit DC + field
      //   attachment()                                // no prefix → use original name
      //   attachment(f)  /  attachment(f, { prefix: 'bill', dc: 'dc2' })
      //   attachment(f, { name: 'INV' })  → INV.pdf (whole name, original extension kept)
      //     f = result of `await form.uploadFile('.pdf')` → that file is staged directly
      //     (no second file picker)
      attachment: (prefix?: any, opts?: { dc?: string; field?: string; prefix?: any; name?: any }) => {
        // a file already picked with form.uploadFile() → stage it as is
        if (prefix && typeof prefix === 'object' && typeof prefix.base64 === 'string' && typeof prefix.name === 'string') {
          const picked = prefix as { base64: string; name: string; type?: string }
          try {
            const data = picked.base64.includes(',') ? picked.base64.split(',')[1] : picked.base64
            const bin = atob(data); const bytes = new Uint8Array(bin.length)
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
            const file = new File([bytes], picked.name, { type: picked.type || 'application/octet-stream' })
            this._stageAttachment(file, opts?.prefix, opts)
          } catch (e) { console.warn('[attachment]', e) }
          return
        }
        const elem = document.createElement('input')
        elem.type = 'file'
        elem.style.position = 'fixed'
        elem.style.opacity = '0'
        elem.style.pointerEvents = 'none'
        document.body.appendChild(elem)
        const cleanup = () => { try { document.body.removeChild(elem) } catch { /* already gone */ } }

        elem.addEventListener('cancel', cleanup)
        elem.addEventListener('change', () => {
          try {
            const files = elem.files
            if (!files || files.length === 0) return
            this._stageAttachment(files[0], prefix, opts)
          } catch (e) {
            console.warn('[attachment]', e)
          } finally {
            cleanup()
          }
        })

        elem.click()
      },
      // ── uploadFile(accept?) — open file dialog, return { base64, name, size, type } ──
      // Opens a native file picker and resolves with the selected file as base64.
      // Usage in scripts:
      //   const f = await form.uploadFile('.pdf')
      //   if (!f) return   // user cancelled
      //   const result = await plugin('com.css.ebpdf', 'EBPDF.EXTRACT_AND_SAVE', {
      //     pdf_base64: f.base64, filename: f.name
      //   })
      // ── getAttachments() / getAttachment(filename) — this record's files (saved + staged) ──
      //   const files = await form.getAttachments()                 // [{ filename, size, staged? }]
      //   const f = await form.getAttachment('bill.pdf')            // { filename, base64, size, type }
      //   attachments: [{ filename: f.filename, content: f.base64, encoding: 'base64' }]
      getAttachments: () => this._listAttachments(),
      getAttachment: (filename: string) => this._readAttachment(filename),
      // ── printPdf(name, type?) — a print (Visual design or FastReport .frx) as a PDF file ──
      //   const pdf = await form.printPdf('Invoice')
      //   plugin('com.css.mail', 'MAIL.SEND', { …, attachments: [{ filename: pdf.filename, content: pdf.base64, encoding: 'base64' }] })
      //   attachment(pdf)   // or keep it with the record
      printPdf: async (name: any, type: 'auto' | 'design' | 'report' = 'auto') => {
        const { printToPdf } = await import('../print/printPdf')
        return printToPdf(this, name, type)
      },
      uploadFile: (accept = '*/*'): Promise<{ base64: string; name: string; size: number; type: string } | null> => {
        return new Promise(resolve => {
          const inp = document.createElement('input')
          inp.type = 'file'
          inp.accept = accept
          inp.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
          document.body.appendChild(inp)
          const cleanup = () => { try { document.body.removeChild(inp) } catch {} }
          inp.addEventListener('cancel', () => { cleanup(); resolve(null) })
          inp.addEventListener('change', () => {
            const file = inp.files?.[0]
            cleanup()
            if (!file) { resolve(null); return }
            const reader = new FileReader()
            reader.onload = () => {
              const base64 = (reader.result as string)
              resolve({ base64, name: file.name, size: file.size, type: file.type })
            }
            reader.onerror = () => resolve(null)
            reader.readAsDataURL(file)
          })
          inp.click()
        })
      },

      // ── message(text, type?) ─────────────────────────────────────────────────
      // Show a toast notification from action scripts.
      // type: 'success' | 'info' | 'warning' | 'error' | 'confirm'
      // confirm returns true/false; all others return undefined.
      message: (text: string, type: 'success' | 'info' | 'warning' | 'error' | 'confirm' = 'success', position: any = 'top-right') => {
        if (type === 'confirm') return window.confirm(text)
        if (type === 'error')   { toast.error(text, { duration: 4000, position }); return }
        if (type === 'warning') { toast(text, { duration: 4000, position, icon: '⚠️', style: { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' } }); return }
        if (type === 'info')    { toast(text, { duration: 3000, position, icon: 'ℹ️', style: { background: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' } }); return }
        toast.success(text, { duration: 3000, position })
      },
      // Called from OnQRScan action scripts to react to scan result.
      //   qrStatus('bcode', true)   → success: green flash + success beep
      //   qrStatus('bcode', false)  → fail: red flash + fail beep + clears field
      qrStatus: (fieldName: string, status: boolean) => {
        // Dispatch custom event that QRReaderInput listens to
        window.dispatchEvent(new CustomEvent('css:qrStatus', {
          detail: { fieldName, status }
        }))
        return status ? this.values[fieldName] : null
      },
      ...extra,              // (6) row context / per-call overrides
    }
  }

  private async fireEvent(key: string, extra: Record<string, any> = {}) {
    const fn = this.schema.events?.[key]
    if (!fn) return
    return runEvent(fn, this.buildEventScope(extra))
  }

  // ── fireFieldEvent ────────────────────────────────────────────────────────
  // Runs scheme actions for the event (always) + field.events handler (when script present).
  // eventType maps to ACTION_EVENT values and field.events keys:
  //   'init'            → OnFieldInit (22)            → field.events.onFieldInit
  //   'enter'           → OnFieldEnter (9)             → field.events.onFocus
  //   'userValueChange' → OnFieldUserValueChange (23)  → field.events.onFieldInputValueChange
  //   'valueChange'     → OnFieldValueChange (10)      → field.events.onFieldValueChange
  //   'exit'            → OnFieldExit (11)             → field.events.onExit
  //   'action'          → OnFieldAction (21)           → field.events.onClick
  //   'click'           → OnClick (12)                 → field.events.onClick
  fireFieldEvent(
    fieldName: string,
    eventType: 'init' | 'enter' | 'userValueChange' | 'valueChange' | 'exit' | 'action' | 'click' | 'scanSuccess' | 'scanFail',
    rowIdx?: number,
    oldValue?: any,
  ) {
    if (eventType === 'valueChange') {
      const now = Date.now()
      const dedupKey = rowIdx !== undefined ? `${fieldName}:${rowIdx}` : fieldName
      const last = this._lastValueChangeFired[dedupKey] ?? 0
      if (now - last < 50) {
        return
      }
      this._lastValueChangeFired[dedupKey] = now
      // Increment serial so stale in-flight runQuery results are discarded
      const _serialKey = rowIdx !== undefined ? `${fieldName}:${rowIdx}` : fieldName
      this._fieldEventSerial[_serialKey] = (this._fieldEventSerial[_serialKey] ?? 0) + 1
    }
    // OnFieldInit dedup: fired from both FormService.addRow() and SmartField.useEffect.
    // When a row is auto-activated after addRow, both fire within milliseconds.
    // Skip the second firing within a 200ms window per field+row.
    if (eventType === 'init') {
      const initKey = rowIdx !== undefined ? `${fieldName}:${rowIdx}` : fieldName
      const now = Date.now()
      const last = this._lastInitFired[initKey] ?? 0
      if (now - last < 200) return
      this._lastInitFired[initKey] = now
    }
    // Reactive On-Blur validation: run validators with triggerType 'onBlur'
    // when any field is exited (header OR grid row). A genuine user blur is a
    // safe time to validate, so this runs in new AND opened/edit forms.
    if (eventType === 'exit') {
      if (this._runReactiveValidation('onBlur')) this.notify()
    }

    const eventMap: Record<string, { eventValue: number; eventsKey: string }> = {
      init: { eventValue: ACTION_EVENT.OnFieldInit, eventsKey: 'onFieldInit' },
      enter: { eventValue: ACTION_EVENT.OnFieldEnter, eventsKey: 'onFocus' },
      userValueChange: { eventValue: ACTION_EVENT.OnFieldUserValueChange, eventsKey: 'onFieldInputValueChange' },
      valueChange: { eventValue: ACTION_EVENT.OnFieldValueChange, eventsKey: 'onFieldValueChange' },
      exit: { eventValue: ACTION_EVENT.OnFieldExit, eventsKey: 'onExit' },
      action: { eventValue: ACTION_EVENT.OnFieldAction, eventsKey: 'onClick' },
      click: { eventValue: ACTION_EVENT.OnClick, eventsKey: 'onClick' },
      scanSuccess: { eventValue: ACTION_EVENT.OnQRScan, eventsKey: 'onQRScan' },
      optionLoad:  { eventValue: ACTION_EVENT.OnOptionAfterLoad, eventsKey: 'onOptionAfterLoad' },
      scanFail:    { eventValue: ACTION_EVENT.OnQRScan, eventsKey: 'onQRScan' },
    }
    const mapped = eventMap[eventType]
    if (!mapped) return

    // 1. Always run scheme actions (advancedMode false or true)
    this._trackFieldEvent(this.runSchemeActions(mapped.eventValue, fieldName, rowIdx, { oldValue }))

    // 1b. Fire API calls for this field event (fire-and-forget — non-blocking)
    this._trackFieldEvent(this._runApiCalls(mapped.eventValue, fieldName, rowIdx).catch(e =>
      console.warn('[ApiCall] field event error:', e)
    ))

    // 2. Run field.events handler if the script is present — advancedMode
    // gates the designer UI, not script execution. Forms with advancedMode:false
    // can still have event scripts that must run (e.g. onFieldInit for company/branch).

    const fieldSchema = this.schema.documents
      .flatMap(d => d.fields)
      .find(f => f.name === fieldName)
    if (!fieldSchema) return

    const fn = fieldSchema.events?.[mapped.eventsKey]
    if (!fn?.trim()) return

    // Build row-aware extras for grid field events
    const rowExtras: Record<string, any> = {}
    let currentRow: Record<string, any> = {}

    if (rowIdx !== undefined) {
      const self = this
      const fieldDoc = self.schema.documents.find(d => d.fields.some(f => f.name === fieldName))
      if (fieldDoc?.asGrid) {
        const tblName = fieldDoc.tableName
        const gridRows: any[] = self.values[tblName] ?? []
        currentRow = gridRows[rowIdx] ?? {}

        // Build a DC proxy scoped to this grid + row
        const rowDCProxy: any = {
          get name() { return fieldDoc.name },
          get rows() { return self.buildScopeRows(fieldDoc.name, tblName) },
          get values() { return self.values[tblName] ?? [] },
          get count() { return (self.values[tblName] ?? []).length },
          getField: (fName: string) => self.buildFieldProxy(fName, (self.values[tblName] ?? [])[rowIdx] ?? {}),
          getRow: (idx: number) => self.buildDCProxy(fieldDoc.name).getRow(idx),
          activate: () => self.buildDCProxy(fieldDoc.name).activate(),
          focus: (fName: string, rowIndex?: number) => self.buildDCProxy(fieldDoc.name).focus(fName, rowIndex),
          fillData: (fillName: string, confirm = true, params?: Record<string, any>) =>
            self.buildDCProxy(fieldDoc.name).fillData(fillName, confirm, params),
          eachRow: (cb: (row: any, i: number) => void) => self.buildScopeRows(fieldDoc.name, tblName).forEach((r: any, i: number) => cb(r, i)),
        }

        rowExtras[fieldDoc.name] = rowDCProxy
        rowExtras[`$${fieldDoc.name}`] = rowDCProxy

        // Raw primitive values — bare name AND _ prefix — BEFORE field proxies.
        // This ensures onFieldInit scripts can use bare field names as raw DB IDs:
        //   e.g. `if (pcol) { _filter(ds, pcol) }` — pcol = numeric DB ID, not proxy.
        // $pcol proxy is still available for .loadDatasource() / .setValue().
        for (const [k, v] of Object.entries(currentRow)) {
          const raw = (v && typeof v === 'object' && 'value' in v) ? (v as any).value : v
          rowExtras[k]       = raw   // bare name = raw primitive (for _filter / if checks)
          rowExtras[`_${k}`] = (v && typeof v === 'object' && 'label' in v) ? (v as any).label : v
        }

        // Build full field proxies (with row context + loadDatasource) for ALL grid fields.
        // This replaces the old buildGridFieldProxy which lacked setDataSource/loadDatasource.
        // $natofpay.loadDatasource() will now receive currentRow so :partycat resolves.
        // Only $ prefix gets the proxy — bare name keeps the raw primitive above.
        for (const gf of (fieldDoc.fields ?? [])) {
          if (!gf.name) continue
          const gProxy = self.buildFieldProxy(gf.name, currentRow)
          rowExtras[`$${gf.name}`] = gProxy   // $pcol = proxy (loadDatasource / setValue)
          // bare name rowExtras[gf.name] already set to raw primitive above — do NOT overwrite
        }

        rowExtras['rowIndex'] = rowIdx
        rowExtras['$rowIndex'] = rowIdx
        rowExtras['$dcName']   = fieldDoc?.name ?? ''
        rowExtras['currentRow'] = currentRow
        // $index — Oracle compat alias for rowIndex used in onFieldInit scripts
        rowExtras['$index'] = rowIdx
      }
    }

    // Build the field proxy WITH current row context so loadDatasource has grid params
    const fieldProxy = this.buildFieldProxy(fieldName, currentRow)
    Object.assign(fieldProxy, {
      name: fieldSchema.name,
      caption: fieldSchema.caption,
      initialValue: this.dbOriginal[fieldName],
      setVisible: (v: boolean) => { this._setFieldHidden(fieldName, !v) },
    })
    const formProxy = {
      name: this.schema.name,
      caption: this.schema.caption,
      variables: this.appVars,
      getField: (name: string) => ({
        getValue: () => this.values[name],
        setValue: (v: any) => this.setFieldValue(name, v),
      }),
      save: () => this.saveForm({ fromScript: true }),
      refresh: () => this.notify(),
      alert: (msg: string) => alert(msg),
      setVariable: (name: string, value: any) => { (this.appVars as any)[name] = value },
      getVariable: (name: string) => (this.appVars as any)[name],
      _filter: (dataSource: any[], matchValue: any): any | undefined => {
        if (!Array.isArray(dataSource) || matchValue == null) return undefined
        const target = String(matchValue)
        return dataSource.find(o =>
          String(o.value ?? '') === target ||
          String(o.label ?? '').toLowerCase() === target.toLowerCase() ||
          Object.values(o).some(v => String(v ?? '') === target)
        )
      },
    }

    // For grid field events: pass rowExtras as extra so buildEventScope merges them
    // with fieldShortcuts already applied — rowExtras wins over fieldShortcuts
    const finalScope = this.buildEventScope(rowExtras)
    finalScope['field'] = fieldProxy
    finalScope['form'] = formProxy
    this._trackFieldEvent(runEvent(fn, finalScope))
  }

  // ── firePopEvent ─────────────────────────────────────────────────────────────
  // Fires a popevents script on a field (autoFill / onClick / onRefresh).
  // popevents are per-field scripts that run in the context of the field's
  // parent dc row — e.g. dc2.dimfor.popevents.onClick = "dc4.addRow({})"
  // Called from CSSSelect when the sub-button is clicked (onClick),
  // a row is auto-filled (autoFill), or the sub-grid refreshes (onRefresh).
  firePopEvent(
    fieldName: string,
    eventKey: 'onClick' | 'autoFill' | 'onRefresh',
    rowIdx?: number,
  ) {
    const fieldSchema = this.schema.documents
      .flatMap(d => d.fields)
      .find(f => f.name === fieldName)
    if (!fieldSchema) { console.warn('[firePopEvent] field not found:', fieldName); return }
    const fn = (fieldSchema.popevents as any)?.[eventKey]
    if (!fn?.trim()) { console.warn('[firePopEvent] no event:', fieldName, eventKey); return }
    console.log('[firePopEvent]', fieldName, eventKey, 'fn:', fn)

    // Build row-aware scope — use makeRowProxy so grid field .value reads from the
    // current row, not from the header flat values store (svc.values[fieldName]).
    const rowExtras: Record<string, any> = {}
    let currentRow: Record<string, any> = {}
    const self = this
    let fieldDoc: any = null

    if (rowIdx !== undefined) {
      fieldDoc = self.schema.documents.find((d: any) => d.fields.some((f: any) => f.name === fieldName))
      if (fieldDoc?.asGrid) {
        const tblName = fieldDoc.tableName
        const gridRows: any[] = self.values[tblName] ?? []
        currentRow = gridRows[rowIdx] ?? {}
        // Store parent row for dc.fillData() calls inside autoFill scripts
        const _parentRowForFill: Record<string, any> = {}
        for (const [k, v] of Object.entries(currentRow)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            _parentRowForFill[k]       = (v as any).label ?? (v as any).value
            _parentRowForFill[`_${k}`] = (v as any).value
          } else if (v !== null && v !== undefined && v !== '') {
            // Plain FK id — try to resolve label from fieldOptions
            const opts: any[] = this.fieldOptions[k] ?? []
            const match = opts.find((o: any) => String(o.value ?? '') === String(v))
            if (match) {
              _parentRowForFill[k]       = match.label ?? match.value ?? v
              _parentRowForFill[`_${k}`] = match.value ?? v
            } else {
              _parentRowForFill[k] = v
            }
          } else {
            _parentRowForFill[k] = v
          }
        }
        this._popEventParentRow = _parentRowForFill

        // makeRowProxy: reads live from self.values[tblName][i] — same as runSchemeActions
        const makeRowProxy = (i: number, fName: string) => {
          const fSchema = fieldDoc.fields.find((f: any) => f.name === fName)
          const p: any = {
            get value() {
              const raw = (self.values[tblName] ?? [])[i]?.[fName]
              if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
                if (fSchema?.isReference) return raw
                return raw.value ?? raw.label ?? raw
              }
              return raw
            },
            set value(v: any) {
              const rows = [...(self.values[tblName] ?? [])]
              rows[i] = { ...rows[i], [fName]: v }
              self.setGridRows(tblName, rows, fName, i)
            },
            getValue: () => (self.values[tblName] ?? [])[i]?.[fName],
            setValue: (v: any) => {
              const rows = [...(self.values[tblName] ?? [])]
              rows[i] = { ...rows[i], [fName]: v }
              self.setGridRows(tblName, rows, fName, i)
            },
            setReadonly: (v: boolean) => self._setGridFieldReadonly(fieldDoc.name, i, fName, v),
            setHidden: (v: boolean) => self._setGridFieldHidden(fieldDoc.name, i, fName, v),
            rowIndex: i, name: fName, caption: fSchema?.caption ?? fName,
          }
          return p
        }

        for (const gf of (fieldDoc.fields ?? [])) {
          if (!gf.name) continue
          const gProxy = makeRowProxy(rowIdx, gf.name)
          rowExtras[gf.name] = gProxy
          rowExtras[`$${gf.name}`] = gProxy
        }
        for (const [k, v] of Object.entries(currentRow)) {
          rowExtras[`_${k}`] = (v && typeof v === 'object' && 'label' in v) ? (v as any).label : v
        }
        rowExtras['rowIndex'] = rowIdx
        rowExtras['currentRow'] = currentRow
        rowExtras['$index'] = rowIdx

        const rowDCProxy: any = {
          get name() { return fieldDoc.name },
          get rows() { return self.buildScopeRows(fieldDoc.name, tblName) },
          get values() { return self.values[tblName] ?? [] },
          get count() { return (self.values[tblName] ?? []).length },
          getField: (fName: string) => makeRowProxy(rowIdx, fName),
          getRow: (idx: number) => self.buildDCProxy(fieldDoc.name).getRow(idx),
          activate: () => self.buildDCProxy(fieldDoc.name).activate(),
          focus: (fName: string, rowIndex?: number) => self.buildDCProxy(fieldDoc.name).focus(fName, rowIndex),
          fillData: (fillName: string, confirm = true, params?: Record<string, any>) =>
            self.buildDCProxy(fieldDoc.name).fillData(fillName, confirm, params),
          eachRow: (cb: (row: any, i: number) => void) => self.buildScopeRows(fieldDoc.name, tblName).forEach((r: any, i: number) => cb(r, i)),
          setValues: (list: any[]) => self.buildDCProxy(fieldDoc.name).setValues(list),
          batch: (fn: () => any) => self.batchNotify(fn),
        }
        rowExtras[fieldDoc.name] = rowDCProxy
        rowExtras[`$${fieldDoc.name}`] = rowDCProxy
      }
    }

    // fieldProxy: use makeRowProxy so .value reads from the grid row
    const fieldProxy = rowIdx !== undefined && fieldDoc?.asGrid
      ? (() => {
          const fDoc = fieldDoc
          const tbl = fDoc.tableName
          const p: any = {
            get value() {
              const raw = (self.values[tbl] ?? [])[rowIdx!]?.[fieldName]
              if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) return raw
              return raw
            },
            getValue: () => (self.values[tbl] ?? [])[rowIdx!]?.[fieldName],
            setValue: (v: any) => {
              const rows = [...(self.values[tbl] ?? [])]
              rows[rowIdx!] = { ...rows[rowIdx!], [fieldName]: v }
              self.setGridRows(tbl, rows, fieldName, rowIdx)
            },
            name: fieldName,
          }
          return p
        })()
      : this.buildFieldProxy(fieldName, currentRow)
    const formProxy = {
      name: this.schema.name,
      caption: this.schema.caption,
      variables: this.appVars,
      getField: (name: string) => ({
        getValue: () => this.values[name],
        setValue: (v: any) => this.setFieldValue(name, v),
      }),
      save: () => this.saveForm({ fromScript: true }),
      refresh: () => this.notify(),
      alert: (msg: string) => alert(msg),
      setVariable: (name: string, value: any) => { (this.appVars as any)[name] = value },
      getVariable: (name: string) => (this.appVars as any)[name],
    }

    const finalScope = this.buildEventScope(rowExtras)
    finalScope['field'] = fieldProxy
    finalScope['form'] = formProxy

    // Set _popEventContext so dc.addRow() inside the script auto-injects subno{dc}
    if (rowIdx !== undefined && fieldDoc?.asGrid) {
      const skField = `subkey${fieldDoc.name}`
      const skVal = currentRow[skField]
      this._popEventContext = { dcName: fieldDoc.name, rowIdx, subKeyValue: skVal }
    }
    try {
      runEvent(fn, finalScope)
    } finally {
      this._popEventContext = null
      this._popEventParentRow = {}  // clear parent row context after script runs
    }
  }

  /**
   * onBeforeSave — mirrors BSS FormService.onBeforeSave.
   * Supports async user JS that can resolve / reject the save.
   * Returning false or throwing a string/Error cancels the save.
   */
  private async onBeforeSave(): Promise<void> {
    // Refresh expression fields first so readonly/computed values (e.g. balrec)
    // are current in this.values before validation reads them.
    this.values = this._evaluateExprFields(this.values)

    // ── Field-level schema validation ─────────────────────────────────────────
    // Evaluate each field's validation expression.
    // Return true  → valid
    // Return string → error message
    // Return false  → generic "validation failed"
    // Empty / null / undefined values are still validated (e.g. amount > 1500 catches 0 too)
    const validationErrors: string[] = []

    // Seed every field name (null) so a rule referencing a hidden/unset field
    // resolves to null instead of throwing (which the catch would swallow → skip).
    const baseNull: Record<string, any> = {}
    for (const d of (this.schema.documents ?? [])) {
      for (const f of (d.fields ?? [])) {
        if (f?.name && !((f.name as string) in EXPR_BUILTINS)) baseNull[f.name] = null
      }
    }

    // ── Helper: check a single field value for required + validation expr ─────
    // errorKey: fieldName for header, "tbl:rowIdx:fieldName" for grid
    const checkField = (field: any, value: any, scope: Record<string, any>, prefix = '', errorKey = field.name): void => {
      // Resolve {varname} tokens in caption (e.g. {IO_Caption} → 'OCN Number')
      const rawCap = field.caption || field.name
      const resolvedCap = typeof rawCap === 'string' && rawCap.includes('{')
        ? rawCap.replace(/\{([^}]+)\}/g, (_: string, k: string) =>
            this.appVars[k] != null ? String(this.appVars[k]) : (this.values[k] != null ? String(this.values[k]) : `{${k}}`)
          )
        : rawCap
      const label = prefix ? `${prefix} ${resolvedCap}` : resolvedCap

      // 1. Required (allowEmpty === false)
      if (field.allowEmpty === false) {
        const isEmpty = value === null || value === undefined || value === ''
        // For Select/FK fields, also treat option object with empty value as empty
        const isEmptyObj = value && typeof value === 'object' && !Array.isArray(value) &&
          (value.value === null || value.value === undefined || value.value === '')
        if (isEmpty || isEmptyObj) {
          if ((window as any).__CSS_DEBUG_POP__) {
            let _raw: any = value
            try { _raw = JSON.parse(JSON.stringify(value ?? null)) } catch { /* keep */ }
            console.warn('[save required]', errorKey, 'value =', _raw, 'type =', typeof value)
          }
          const msg = `${label} is required`
          validationErrors.push(msg)
          this.fieldValidationErrors[errorKey] = msg
          return  // no need to run expression validation too
        }
      }

      // 2. Schema validation — supports a single expression string (legacy) OR
      //    an array of validators ({name,expression,minimum,maximum,pattern,whiteSpace,message}).
      const validators: any[] = Array.isArray(field.validation)
        ? field.validation
        : (typeof field.validation === 'string' && field.validation.trim()
            ? [{ expression: field.validation, message: '' }]
            : [])
      for (const v of validators) {
        const err = evalValidator(v, value, scope)
        if (err) {
          validationErrors.push(`${label}: ${err}`)
          this.fieldValidationErrors[errorKey] = err
        }
      }
    }

    // ── Helper: run one validator (shared module fn) ─────────────────────────
    const evalValidator = (v: any, value: any, scope: Record<string, any>): string | null =>
      runValidator(v, value, scope, this.appVars)

    // Clear previous save-validation errors before re-running
    this.fieldValidationErrors = {}

    // ── Header field validation ───────────────────────────────────────────────
    const headerDocs = this.schema.documents?.filter((d: any) => !d.asGrid) ?? []
    const headerFields = headerDocs.flatMap((d: any) => d.fields ?? [])

    // Build a header scope where expression/Calculation fields are evaluated, so a
    // rule referencing a computed readonly field (e.g. balrec) sees its live value
    // even if that field isn't materialised in this.values. (2 passes for chains.)
    //
    // IMPORTANT: only evaluate expressions for readonly/computed fields (exprMode:'sql'
    // or readonly:true). User-editable fields that have a default expression (e.g.
    // mref with expression:"'No'") must NOT be overwritten — doing so replaces the
    // actual user-selected value ('Yes') with the default ('No'), breaking validators
    // that reference those fields (mref === 'Yes' would always be false).
    const calcFields = headerFields.filter((f: any) => {
      if (!f.expression || !String(f.expression).trim()) return false
      // Always evaluate pure computed fields (readonly expr fields like tdsamt, partyvalue)
      if (f.readonly || f.exprMode === 'sql') return true
      // For editable fields with an expression (default value only): only evaluate
      // if this field has NO value in this.values yet (new form, value not set)
      const currentVal = this.values[f.name]
      const hasRealValue = currentVal !== null && currentVal !== undefined && currentVal !== ''
      return !hasRealValue
    })
    const headerScope: Record<string, any> = { ...baseNull, ...this.values }
    for (let pass = 0; pass < 2; pass++) {
      for (const f of calcFields) {
        let v = evalExpr(f.expression as string, headerScope)
        // numeric → its own decimals, as everywhere else: unrounded, 346.5 + 8.66 + 8.66 + 0.18 is
        // 363.99999999999994 and a rule like amount === totamt fails although both show 364.00
        if (f.fieldType === 'numeric' && typeof v === 'number' && Number.isFinite(v)) v = roundHalf(v, f.fieldDecimal ?? 2)
        if (v !== undefined && v !== null) headerScope[f.name] = v
      }
    }

    for (const field of headerFields) {
      if (field.allowEmpty !== false && !field.validation) continue  // nothing to check
      const value = headerScope[field.name] ?? this.values[field.name]
      checkField(field, value, headerScope)
    }

    // ── Grid field validation — every row of every grid DC ────────────────────
    const gridDocs = this.schema.documents?.filter((d: any) => d.asGrid) ?? []
    for (const doc of gridDocs) {
      const gridFields = (doc.fields ?? []).filter((f: any) => !f.allowEmpty || f.validation)
      if (!gridFields.length) continue
      const tblName = doc.tableName || doc.name
      const rows: Record<string, any>[] = (this.values[tblName] as Record<string, any>[]) ?? []
      for (const [rowIdx, row] of rows.entries()) {
        // Row scope also carries computed header fields (headerScope).
        // Exclude isCalculated=false fields — their expression is an initial default only;
        // the user-entered value in the row must not be overwritten at save-time.
        // e.g. shipdate has expression='today()' and isCalculated=false — the user may
        // have entered 30-08-2026, but re-evaluating today() gives 26-08-2026,
        // causing toDate(shipdate) <= toDate(podate) to fire a false validation error.
        const rowCalc = gridFields.filter((f: any) =>
          f.expression && String(f.expression).trim() && f.isCalculated !== false
        )
        const rowScope: Record<string, any> = { ...headerScope, ...row }
        for (let pass = 0; pass < 2; pass++) {
          for (const f of rowCalc) {
            let v = evalExpr(f.expression as string, rowScope)
            if (f.fieldType === 'numeric' && typeof v === 'number' && Number.isFinite(v)) v = roundHalf(v, f.fieldDecimal ?? 2)
            if (v !== undefined && v !== null) rowScope[f.name] = v
          }
        }
        for (const field of gridFields) {
          const value = rowScope[field.name] ?? row[field.name]
          const errorKey = `${tblName}:${rowIdx}:${field.name}`
          checkField(field, value, rowScope, `Row ${rowIdx + 1}`, errorKey)
        }
      }
    }

    // ── Grid duplicate-combination check ─────────────────────────────────────
    for (const doc of gridDocs) {
      const uniqueFields: string[] = doc.uniqueFields ?? (doc as any).uniqueFields ?? []
      if (!uniqueFields.length) continue
      const tblName = doc.tableName || doc.name
      const rows: Record<string, any>[] = (this.values[tblName] as Record<string, any>[]) ?? []
      const seen = new Map<string, number>()  // key → first rowIdx
      for (const [rowIdx, row] of rows.entries()) {
        // Build a composite key from the unique field values (normalise FK objects to their .value)
        const keyParts = uniqueFields.map(fn => {
          const v = row[fn]
          return v && typeof v === 'object' && 'value' in v ? String(v.value ?? '') : String(v ?? '')
        })
        const key = keyParts.join('|§|')
        if (seen.has(key)) {
          const firstRow = seen.get(key)! + 1
          const fieldLabels = uniqueFields.map(fn => {
            const f = (doc.fields ?? []).find((ff: any) => ff.name === fn)
            const raw = f?.caption || fn
            // Resolve {IO_Caption} and other {token} templates using appVars + form values
            return raw.replace(/\{([^}]+)\}/g, (_: string, k: string) => {
              const v = this.appVars?.[k] ?? this.values[k] ?? this.values[k.toLowerCase()]
              return v != null ? String(v) : k
            })
          }).join(' + ')
          const msg = `Row ${rowIdx + 1}: Duplicate ${fieldLabels} — same as Row ${firstRow}`
          validationErrors.push(msg)
          // Mark each duplicate field cell with a red border
          for (const fn of uniqueFields) {
            this.fieldValidationErrors[`${tblName}:${rowIdx}:${fn}`] = msg
          }
        } else {
          seen.set(key, rowIdx)
        }
      }
    }

    // ── Code-level: check for __invalid__ fill sentinels in all grid rows ──────
    // When applyFillRows stores {__invalid__:true} it means the fill value had no
    // matching label in the field's own options (e.g. fill sets 'DYEING' but
    // processmaster only has 'YARN DYEING'). Block save and show error immediately
    // without requiring any scheme action to be configured.
    for (const doc of (this.schema.documents ?? [])) {
      if (!doc.asGrid && !doc.asPopGrid) continue
      const rows: any[] = (this.values[doc.tableName] as any[]) ?? []
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri]
        for (const f of (doc.fields ?? [])) {
          const v = row[f.name]
          if (v && typeof v === 'object' && (v as any).__invalid__) {
            const rawFill = (v as any)._rawFill || (v as any).label || ''
            const caption = f.caption || f.name
            validationErrors.push(`Row ${ri + 1}: '${rawFill}' is not a valid ${caption}`)
          }
        }
      }
    }

    if (validationErrors.length) {
      this.notify()  // trigger re-render so SmartFields show red borders
      throw new Error(validationErrors.join('\n'))
    }

    // Scheme action always runs
    const proceed = await this.runSchemeActions(ACTION_EVENT.OnBeforeSave)
    if (!proceed) throw new Error('Save cancelled by action')
    // API calls for OnBeforeSave (e.g. validation or pre-save enrichment)
    await this._runApiCalls(ACTION_EVENT.OnBeforeSave)

    // ── Exec on Save: auto-fill empty DCs before saving ─────────────────────────
    // When exeOnSave:true AND the target DC grid is currently empty:
    //   1. Run fillData silently (no popup, no confirm)
    //   2. Wait for rows to be applied and all field values updated
    //   3. Only then proceed with save
    // This ensures fill-only grids (e.g. Yarn Detail) are populated from DB
    // even if the user never manually opened the fill popup.
    const exeOnSaveFills = (this.schema.dcFillData ?? []).filter((f: any) => f.exeOnSave)
    for (const fill of exeOnSaveFills) {
      try {
        // Find the target DC document
        const targetDoc = this.schema.documents.find(
          (d: any) => d.name === fill.tarDCName || d.tableName === fill.tarDCName
        )
        if (!targetDoc) continue

        // Only execute when DC is currently empty
        const tblName = (targetDoc as any).tableName || fill.tarDCName
        const currentRows = (this.values[tblName] as any[]) ?? []
        if (currentRows.length > 0) continue  // DC has data — skip

        // Use the registered fill handler (same path as dc2.fillData('fill1', false))
        // This handles: param resolution (including grid IN params), mSelect:false direct
        // fill, applyFillRows with all field expressions and fillData mappings applied.
        const handler = (this as any)._fillHandlers?.[fill.tarDCName]
        if (!handler) {
          console.warn('[exeOnSave] no handler for DC:', fill.tarDCName)
          continue
        }

        // Execute fill and wait for rows to be set in this.values
        // handler is async — awaiting ensures setGridRows completes before save proceeds
        // Pass _silent:true so mSelect:true fills run without opening the popup
        await handler(fill.name, false, { _silent: true })

        // Verify rows were populated

      } catch (e: any) {
        console.warn('[exeOnSave] fill failed:', fill.name, e?.message)
        // Non-fatal — proceed with save even if fill fails
      }
    }

    const fn = this.schema.events?.['onUserFormBeforeSaveRecord']
    if (!fn) return

    const scope = this.buildEventScope()

    // The script runs as an ASYNC function, so it can `await runQuery(...)` and block the save
    // on the result. It cancels the save by `return false`, by throwing, or by calling
    // fail('message'); ok() is still accepted (no-op) for older scripts.
    // (It used to be a Promise executor: ok() fired as soon as the synchronous part ended, so
    //  an async check could never block, and `return false` left the save hanging forever.)
    let failed: any = null
    const ok = () => {}
    const fail = (e?: any) => { failed = e ?? 'Save cancelled' }
    const keys = Object.keys(scope).filter(k => k !== 'ok' && k !== 'fail')
    const vals = keys.map(k => scope[k])
    const AsyncFunction = Object.getPrototypeOf(async function () { /* */ }).constructor
    const runner = new AsyncFunction(...keys, 'ok', 'fail', fn)
    const r = await runner(...vals, ok, fail)
    if (failed) throw (failed instanceof Error ? failed : new Error(String(failed)))
    if (r === false) throw new Error('Save cancelled')
  }

  // ── _evaluateExprFields ───────────────────────────────────────────────────
  // Evaluates all exprMode==='expr' fields against current values.
  // Runs up to 3 passes for chained expressions (e.g. prefix → docid).
  // Covers: static exprs like prefix='PO/2025/', computed like hamt=hqty*hrate
  private _evaluateExprFields(currentValues: FormValues): FormValues {
    let values = { ...currentValues }
    const exprFields = this.schema.documents
      .flatMap(d => d.fields)
      .filter(f => (f.exprMode === 'expr' && f.expression) || f.exprMode === 'amountinwords')
    if (!exprFields.length) return values
    for (let pass = 0; pass < 6; pass++) {  // up to 6 passes for deep chains (e.g. balqty→grnqty→qty→amount)
      let changed = false
      // Build label-resolved scope for expression evaluation:
      // - Option objects {value, label} from any Select field → unwrap to label string
      // - isReference fields storing raw FK id → look up display label from fieldOptions
      // This ensures expressions like "taxtype+' '+totper+'%'+' '+type" produce
      // "GST 18% Input" instead of "10000000000042 18% [object Object]".
      // Build a field-type map for binary coercion in scope
      const binaryFieldNames = new Set(
        this.schema.documents.flatMap(d => d.fields)
          .filter(f => f.fieldType === 'binary')
          .map(f => f.name)
      )
      // Inject DC proxies and total() so expressions like total(dc2.dramount) work
      const dcProxiesForExpr: Record<string, any> = {}
      for (const doc of this.schema.documents) {
        dcProxiesForExpr[doc.name] = this.buildDCProxy(doc.name)
      }
      const labelScope: Record<string, any> = { ...EXPR_BUILTINS, ...dcProxiesForExpr, ...this.appVars }
      // Seed every (non-grid) field name so expressions referencing hidden or
      // not-yet-set fields resolve to null (→ toNum 0) instead of throwing a
      // ReferenceError that fails the whole expression. Real values overlay below.
      // The `in` guard prevents clobbering EXPR_BUILTINS named like a field (e.g. total).
      for (const doc of this.schema.documents) {
        if (doc.asGrid || doc.asPopGrid) continue
        for (const f of doc.fields) {
          if (!(f.name in labelScope)) labelScope[f.name] = null
        }
      }
      for (const [key, raw] of Object.entries(values)) {
        if (raw !== null && raw !== undefined && typeof raw === 'object' && 'label' in raw) {
          // Any Select field value stored as {value, label} — use label for expressions
          labelScope[key] = raw.label ?? raw.value ?? raw
        } else if (binaryFieldNames.has(key)) {
          // Binary field — normalise to actual boolean so both styles work:
          //   vtds == true   (JS boolean comparison)
          //   vtds == 'true' (Oracle-style string comparison)
          // We expose the real boolean; JS == coerces 'true'==true → false but
          // true==true → true. Store boolean so vtds==true and vtds===true both work.
          labelScope[key] = raw === true || raw === 1 || raw === 'true' || raw === 'T' || raw === 'Y'
        } else {
          labelScope[key] = raw
        }
      }
      // Additionally resolve isReference FK ids → display label via fieldOptions
      for (const doc of this.schema.documents) {
        for (const f of doc.fields) {
          if (!f.isReference) continue
          const raw = labelScope[f.name]
          if (raw === null || raw === undefined) continue
          // Already resolved above if it was an option object
          if (typeof raw === 'object') continue
          const opts: any[] = this.fieldOptions[f.name] ?? []
          const match = opts.find(o =>
            String(o.value ?? '') === String(raw) ||
            String(o.label ?? '') === String(raw)
          )
          if (match) labelScope[f.name] = match.label ?? match.value ?? raw
        }
      }
      // Inject SVR params (noofrecords, recid) so expr fields can use them
      // noofrecords = COUNT(*) fetched by resolveSQLExprFields and cached in _svrValues
      // recid       = current record PK (always in this.values)
      if (!('noofrecords' in labelScope) || labelScope['noofrecords'] === null) {
        labelScope['noofrecords'] = this._svrValues['noofrecords'] ?? 0
      }
      if (!('recid' in labelScope) || labelScope['recid'] === null || labelScope['recid'] === undefined) {
        labelScope['recid'] = this.values['recid'] ?? 0
      }
      const scope = labelScope
      for (const f of exprFields) {
        // ── amountinwords: skip in this pass — handled in second pass below
        //    so that expr fields like partyvalue are fully computed first
        if (f.exprMode === 'amountinwords') continue

        // isCalculated=false: expression is a default-only value.
        // Once the user has modified this field manually, skip re-evaluation so
        // the user's value is preserved. Only compute when field hasn't been touched.
        if (f.isCalculated === false && this.userModifiedFields?.has(f.name)) {
          continue
        }

        // For date fields with today()/now() expressions and isCalculated=false:
        // preserve DB value on existing records (don't overwrite with today's date)
        if (!this.isNew && f.isCalculated === false &&
            f.fieldType === 'date' &&
            values[f.name] !== null && values[f.name] !== undefined && values[f.name] !== '') {
          continue
        }

        // Skip re-evaluating isReference expr fields that already have a resolved value:
        // (a) option object {value,label} — set by resolvePendingSelectValues
        // (b) raw numeric FK id — set by server on openForm or partyledger svr fill.
        // In both cases, re-running the expression (e.g. company='login_company') would
        // overwrite the FK with a label string → null constraint on save.
        const currentVal = values[f.name]
        if (f.isReference && currentVal !== null && currentVal !== undefined && currentVal !== '') {
          if (typeof currentVal === 'object' && 'value' in currentVal) continue
          const numVal = Number(currentVal)
          if (!isNaN(numVal) && numVal !== 0) continue  // raw numeric FK — don't overwrite
        }

        // openForm guard: Input, Fill, Select and Calculation expr fields must NOT
        // be recalculated while opening an existing record — server values are
        // authoritative. Calculation fields (e.g. fabname=concat(counts,fablist,...))
        // depend on reference fields that resolve asynchronously; they get a single
        // controlled re-evaluation in resolveHiddenAutoSelectFields after ALL
        // reference fields are fully resolved, so intermediate partial evaluations
        // here would show raw IDs instead of labels.
        // Exception: aggregate-dependent expressions (tot* refs) must always re-run.
        if (this._isOpenForm &&
            !f.recalcOnLoad &&
            (f.modeOfEntry === 'Input' || f.modeOfEntry === 'Fill' ||
             f.modeOfEntry === 'Calculation' ||
             (f.modeOfEntry === 'Select' && f.isReference)) &&
            currentVal !== null && currentVal !== undefined && currentVal !== '') {
          const refsAggrExpr = /tot[a-zA-Z]/.test(f.expression!)
          if (!refsAggrExpr) continue
          // Readonly fields (totdebit, totcredit, billvalue, partyvalue, tottdsamt, …)
          // were computed from grid data at save time and stored in the DB.
          // On openForm, preserve those DB values — they re-evaluate naturally
          // once _isOpenForm = false (user change or setGridRows triggers re-eval).
          if (f.readonly) continue
        }

        const computed = evalExpr(f.expression!, scope)
        if (computed !== undefined) {
          // Round numeric results; coerce binary string values to boolean
          let rounded: any = computed
          if (f.fieldType === 'numeric' && typeof computed === 'number') {
            rounded = roundHalf(computed, f.fieldDecimal ?? 2)
          } else if (f.fieldType === 'binary') {
            if (computed === 'true' || computed === 'T' || computed === 'Y' || computed === 1) rounded = true
            else if (computed === 'false' || computed === 'F' || computed === 'N' || computed === 0) rounded = false
          }
          if (rounded !== values[f.name]) {
            // For non-readonly, non-Fill expr fields with a constant expression
            // (no field name references), treat as default-only: skip if user already
            // has a value. This prevents 'true'/'false' constants from overwriting
            // user changes (e.g. toggling a binary switch).
            // Dynamic expressions referencing other fields always re-evaluate.
            const allFieldNames = this.schema.documents.flatMap(d => d.fields).map(fld => fld.name)
            const isDynamic = allFieldNames.some(n => new RegExp(`\\b${n}\\b`).test(f.expression!))
            // Aggregate-dependent: expression references a 'tot*' aggregate field (set by
            // _applyGridAggregates). These must ALWAYS re-evaluate — never skip, never user-override.
            const refsAggregate = /\btot[a-zA-Z]/.test(f.expression!)
            const isUserEditable = !f.readonly && f.modeOfEntry !== 'Fill'
            const hasUserValue = values[f.name] !== null && values[f.name] !== undefined && values[f.name] !== ''
            const isUserOverridden = this.userOverriddenFields.has(f.name)
            // Once-only guard: randomNo/uuid/now/today expressions must never
            // regenerate after the field already has a value, regardless of readonly.
            // This prevents subkeydc2 (readonly:true, expr:"randomNo(20)") from
            // getting a new key every time _evaluateExprFields is called (e.g. on
            // popgrid addRow), which would break the dc3 subnodc3 filter linkage.
            const ONCE_HEADER_EXPR = /\b(randomNo|uuid)\s*\(/
            if (!refsAggregate && ONCE_HEADER_EXPR.test(f.expression!) && hasUserValue) {
              // Skip: once-only expr already has a value — never regenerate
            } else if (!refsAggregate && isUserEditable && hasUserValue && (!isDynamic || isUserOverridden)) {
              // Skip: either constant expression with a value, or user manually overrode this field
            } else {
              void values[f.name]  // reference to suppress unused warning
              values = { ...values, [f.name]: rounded }
              changed = true
              // Debug: log recalculated fields on form load
              if (this._isOpenForm || this.formLoadCount <= 1) {
              }
              // Only add Select fields to pendingSelectValues — plain FK/numeric fields
              // (isReference but modeOfEntry !== 'Select', e.g. styleid, bfabricid) are
              // not Select dropdowns and have no options to resolve against.
              if (f.isReference && f.modeOfEntry === 'Select' && f.sql?.sourceField && rounded !== null && rounded !== undefined) {
                this.pendingSelectValues = { ...this.pendingSelectValues, [f.name]: rounded }
              }
            }
          }
        }
      }
      if (!changed) break
    }

    // ── Second pass: evaluate amountinwords fields ──────────────────────────
    // Must run AFTER all exprMode:'expr' fields are computed, so source fields
    // like partyvalue already have their final values in `values`.
    const aiwFields = this.schema.documents
      .filter((d: any) => !d.asGrid)
      .flatMap((d: any) => d.fields)
      .filter((f: any) => f.exprMode === 'amountinwords' && f.expression && f.name)
    for (const f of aiwFields) {
      const srcRaw = values[f.expression] ?? null
      const num = typeof srcRaw === 'object' && srcRaw !== null && 'value' in srcRaw
        ? Number((srcRaw as any).value) : Number(srcRaw)
      const currency = (f as any).amountCurrency || 'INR'
      const result = isNaN(num) ? '' : amountInWords(num, currency)
      if (result !== values[f.name]) { values = { ...values, [f.name]: result } }
    }

    return values
  }

  // ── resolveAutoGenerateFields ─────────────────────────────────────────────
  // Finds all AutoGenerate fields whose sourceColumn/seqColumn dependencies
  // are present in changedFields (or all of them when changedFields is null).
  // Computes values and writes them back to this.values.
  async resolveAutoGenerateFields(changedField?: string | string[]) {
    const autoFields = this.schema.documents
      .flatMap(d => d.fields)
      .filter(f => f.modeOfEntry === 'AutoGenerate')
    if (!autoFields.length) return

    // Ensure expression fields (e.g. prefix = 'PO/2025/') are evaluated
    // before we read sourceColumn / seqColumn values from them
    const currentValues = this._evaluateExprFields(this.values)


    const updates: FormValues = {}
    for (const f of autoFields) {
      // When triggered by a specific field change, only re-resolve auto fields
      // that directly depend on it — OR whose sourceColumn/seqColumn is an
      // expr or sql-expr field (computed fields always need re-check)
      // changedField===undefined → initial load, run all AutoGenerate fields.
      // changedField===[] (empty array from debounce) → nothing changed, skip all.
      // changedField===string[]|string → check deps.
      if (Array.isArray(changedField) && changedField.length === 0) continue
      // A saved record keeps its number: changing the date into the next FY, or the branch,
      // used to re-run MAX()+1 and renumber the document. Only an explicit
      // refreshAutoGenerate('<this field>') may regenerate it, or an empty number.
      if (!this.isNew) {
        const asked = changedField !== undefined && (Array.isArray(changedField) ? changedField : [changedField]).includes(f.name)
        const cur = this.values[f.name]
        if (!asked && cur !== null && cur !== undefined && cur !== '') continue
      }
      if (changedField !== undefined) {
        const changedFields = Array.isArray(changedField) ? changedField : [changedField]
        // Force-run if the AutoGenerate field's OWN name is in changedFields —
        // this is the refreshAutoGenerate('tdsvoucherno') pattern where the script
        // explicitly requests re-resolution of a specific AutoGenerate field.
        const isSelfRefresh = changedFields.some(cf => cf === f.name)
        if (isSelfRefresh) { /* fall through — always re-run */ }
        else {
        // Field mode: direct dep on sourceColumn/seqColumn
        // Expression mode: direct dep on any field name in agSourceExpr or agSeqExpr
        const exprSourceFields = (f.agSourceExpr || '').split(',').map((p:string) => p.trim())
          .filter((p:string) => !p.startsWith("'"))  // skip quoted literals
        const exprSeqFields = [(f.agSeqExpr || '').trim()].filter(Boolean)
        // SQL mode: extract :param names from agSourceSQL + agSeqSQL
        const sqlParamFields = f.agSourceType === 'SQL'
          ? [...(f.agSourceSQL || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g),
             ...(f.agSeqSQL   || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)]
              .map(m => m[1])
          : []
        const isDirect = changedFields.some(cf =>
          cf === f.sourceColumn || cf === f.seqColumn ||
          exprSourceFields.includes(cf) || exprSeqFields.includes(cf) ||
          sqlParamFields.includes(cf)
        )
        if (!isDirect) {
          // For computed sourceColumn/seqColumn (exprMode:'sql'/'expr'), only re-run
          // if changedField is actually a param/dependency of those computed fields.
          // Without this, ANY form field change (remarks, refno, etc.) re-fires
          // the AutoGenerate query because srcIsComputed is always true.
          const allFields = this.schema.documents.flatMap(d => d.fields)
          const srcField = allFields.find(x => x.name === f.sourceColumn)
          const seqField = allFields.find(x => x.name === f.seqColumn)
          const srcDeps: string[] = Array.isArray(srcField?.sql?.params)
            ? srcField.sql.params
            : (srcField?.relations ?? []).map((r: any) => r.mapField).filter(Boolean)
          const seqDeps: string[] = Array.isArray(seqField?.sql?.params)
            ? seqField.sql.params
            : (seqField?.relations ?? []).map((r: any) => r.mapField).filter(Boolean)
          const isDepOfSrc = changedFields.some(cf => srcDeps.includes(cf))
          const isDepOfSeq = changedFields.some(cf => seqDeps.includes(cf))
          // Also re-run when sourceColumn/seqColumn themselves changed
          const srcChanged = changedFields.includes(f.sourceColumn ?? '')
          const seqChanged = changedFields.includes(f.seqColumn ?? '')
          if (!srcChanged && !seqChanged && !isDepOfSrc && !isDepOfSeq) continue
        }
        } // end else (non-self-refresh)
      } // end changedField check

      // ── Already-has-value guard ───────────────────────────────────────────
      // AutoGenerate fires on initial new-form load (changedField===undefined)
      // or when the field is still empty. Once a sequence number is generated,
      // upstream changes (e.g. etype/dprefix) must NOT regenerate it.
      // Skip this guard when doing a self-refresh (refreshAutoGenerate('tdsvoucherno'))
      // since the script explicitly requests force-regeneration with new prefix/seq.
      const isSelfRefreshField = changedField !== undefined &&
        (Array.isArray(changedField) ? changedField : [changedField]).some(cf => cf === f.name)
      if (changedField !== undefined && !isSelfRefreshField) {
        // Re-run AutoGenerate only when the resolved prefix has changed from
        // what was used to generate the current value.
        // - If prefix unchanged → skip (field already correct for this prefix)
        // - If prefix changed   → re-run (new prefix → new sequence)
        // - If field is empty   → always run (first-time generation)
        const unwrapStr = (v: any): string => {
          if (v === null || v === undefined || v === '') return ''
          if (typeof v === 'object' && !Array.isArray(v)) return String(v.label ?? v.value ?? '')
          return String(v)
        }
        const colPrefix    = f.sourceColumn ? unwrapStr(currentValues[f.sourceColumn]) : (f.prefix ? String(f.prefix) : '')
        const filterPrefix = f.seqColumn    ? unwrapStr(currentValues[f.seqColumn])    : colPrefix
        const cacheKey     = `${colPrefix}|${filterPrefix}`
        const existingVal  = currentValues[f.name!]
        const hasValue     = existingVal !== null && existingVal !== undefined && existingVal !== '' && existingVal !== 0
        if (hasValue && this._autoGenPrefixCache[f.name!] === cacheKey) {
          continue
        }
        this._autoGenPrefixCache[f.name!] = cacheKey
      }
      // ─────────────────────────────────────────────────────────────────────

      const val = await getAutoGenerateValue(f, this.appName, currentValues)
      if (val !== null) {
        updates[f.name!] = val

        // Expression/SQL mode: set companion {name}prefix and {name}sequence fields
        if (f.agSourceType === 'Expression' || f.agSourceType === 'SQL') {
          const sep    = f.agSeparator ?? ''
          const numLen = f.agNumLength ?? 0
          // colPrefix = val minus the trailing sep+sequence-number
          // e.g. val='U2/SM/SM/SI/26-27/00001', numLen=5, sep='/' → 'U2/SM/SM/SI/26-27'
          const colPrefix = numLen > 0
            ? val.slice(0, val.length - numLen - sep.length)
            : val

          // seqValue = WHERE clause value for next DB sequence MAX() query.
          // For Expression mode: colPrefix already equals the joined agSeqExpr parts
          // (same value getAutoGenerateValue used to run the SELECT).
          // For SQL mode: read from _lastSeqValue cached by getAutoGenerateValue.
          const seqValue = f.agSourceType === 'SQL'
            ? ((getAutoGenerateValue as any)._lastSeqValue ?? colPrefix)
            : colPrefix

          const pfxFieldName = f.name + 'prefix'
          const seqFieldName = f.name + 'sequence'
          const allSchemaFields = this.schema.documents.flatMap(d => d.fields)

          // {name}prefix = colPrefix + sep  (LENGTH used for SUBSTR offset in next query)
          if (allSchemaFields.find(sf => sf.name === pfxFieldName)) {
            const pfxWithSep = f.agSourceType === 'SQL'
              ? ((getAutoGenerateValue as any)._lastColPrefixWithSep ?? colPrefix + sep)
              : colPrefix + sep
            updates[pfxFieldName] = pfxWithSep
          }
          // {name}sequence = seqValue  (saved to DB so next MAX() WHERE can find it)
          if (allSchemaFields.find(sf => sf.name === seqFieldName)) {
            updates[seqFieldName] = seqValue
          }
        }
      }
    }

    if (Object.keys(updates).length) {
      // Merge into the LATEST this.values (not the captured currentValues snapshot).
      // resolveAutoGenerateFields runs async — between when currentValues was captured
      // and when we arrive here, setFieldValue('styleno') may have run _applyFillData
      // setting buyer/ordqty/season etc. Using currentValues would overwrite those fills.
      // Spreading this.values first ensures all concurrent updates are preserved.
      this.values = { ...this.values, ...updates }
      this.notify()
    }
  }


  // ── _prefetchSvrValues ───────────────────────────────────────────────────
  // Pre-fetches SVR params (noofrecords) for all tables referenced by SVR-param
  // fields so that both exprMode:'expr' and exprMode:'sql' fields can use them
  // immediately during form init — before resolveSQLExprFields runs.
  private async _prefetchSvrValues(): Promise<void> {
    const allFields = this.schema.documents.flatMap((d: any) => d.fields ?? [])
    // Collect unique table names that have at least one SVR-param relation
    const svrTables = new Set<string>()
    for (const f of allFields) {
      const hasSvr = (f.relations ?? []).some((r: any) => r.type === 'svr' && r.mapField === 'noofrecords')
      if (hasSvr && f.tableName) svrTables.add(f.tableName.toLowerCase())
    }
    if (!svrTables.size) return
    await Promise.all([...svrTables].map(async tbl => {
      try {
        const res = await queryData(this.appName, `SELECT COUNT(*) AS noofrecords FROM "${tbl}"`, {})
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        const cnt = Number(rows[0]?.noofrecords ?? rows[0]?.NOOFRECORDS ?? 0)
        // Store with table-specific key and also generic 'noofrecords'
        this._svrValues[`noofrecords_${tbl}`] = cnt
        // Use the first table's count as default 'noofrecords'
        if (!('noofrecords' in this._svrValues)) this._svrValues['noofrecords'] = cnt
      } catch { /* ignore — falls back to 0 */ }
    }))
  }

  // ── _onGridCrossDCSvr — called by GridDocumentView when grid Select field changes ──
  // Collects comma-joined values and reloads SVR-dependent Select fields in other DCs
  async _onGridCrossDCSvr(changedField: string, commaJoined: string, dependentFields: any[]) {
    console.debug('[FormService][CrossDC SVR]', changedField, '=', commaJoined)
    for (const f of dependentFields) {
      if (!f.sql?.sql?.trim()) continue
      const storedP: string[] = Array.isArray(f.sql?.params)
        ? f.sql.params.filter((p: any) => typeof p === 'string' && p.trim())
        : []
      // every :param of the SQL (the stored list can miss some, e.g. :username)
      const effectiveP: string[] = Array.from(new Set([...(f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1)), ...storedP]))
      // the SQL does not use the changed field → same options as before: no reload
      if (!effectiveP.some(p => p.toLowerCase() === changedField || p.toLowerCase() === '_' + changedField)) continue

      // Build params — use commaJoined for the changed field, other params from values
      const boundParams: Record<string, any> = {}
      for (const p of effectiveP) {
        if (p.toLowerCase() === changedField || p.toLowerCase() === '_' + changedField) {
          boundParams[p] = commaJoined
        } else {
          const sv = (this.values as any)[p] ?? (this.values as any)[p.toLowerCase()]
          boundParams[p] = (sv && typeof sv === 'object' && 'label' in sv) ? sv.label
            : (sv && typeof sv === 'object' && 'value' in sv) ? sv.value : sv
          // application variables (username …) for params with no form value; else null (not dropped)
          if (boundParams[p] === undefined || boundParams[p] === '') {
            const avs: any = (this as any).appVars ?? {}
            const avKey = Object.keys(avs).find(k => k.toLowerCase() === p.toLowerCase())
            boundParams[p] = avKey !== undefined ? avs[avKey] : null
          }
        }
      }
      console.debug('[FormService][CrossDC SVR] field:', f.name, 'boundParams:', boundParams)
      try {
        const res = await queryData(this.appName, f.sql.sql, boundParams, undefined, fieldSqlRef(this.schema?.name, f))
        const rows: any[] = (res as any)?.data?.rows ?? (res as any)?.data?.data ?? []
        console.debug('[FormService][CrossDC SVR] rows:', rows.length, 'for', f.name)
        if (rows.length > 0) {
          const srcField = (f.sql.sourceField ?? '').toLowerCase()
          const opts = rows.map((row: any) => {
            const cols = Object.keys(row)
            const valueCol = cols.find((c: string) => c.toLowerCase() === srcField) ?? cols[0]
            const labelCol = optLabelCol(f, cols, valueCol)
            const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
            for (const col of cols) opt[col] = row[col]
            return opt
          })
          this.storeFieldOptions(f.name, opts, '')
        } else {
          this.storeFieldOptions(f.name, [], '')
        }
      } catch(e: any) {
        console.warn('[FormService][CrossDC SVR] error:', f.name, e?.message)
      }
    }
  }

  // ── resolveSQLExprFields ──────────────────────────────────────────────────
  // Executes the SQL for every exprMode==='sql' field whose params include
  // changedField (or ALL sql-expr fields when changedField is undefined).
  // Bind variables are substituted from current form values.
  // The first column of the first returned row is written back to the field.
  async resolveSQLExprFields(changedField?: string, changedValue?: any) {
    // Build a set of ALL grid field names across all grid documents.
    // Used below to detect "mixed-param" sql fields (some params from header,
    // some from the current grid row — e.g. appqty uses :reqno AND :itemname).
    // Mixed-param grid fields must NEVER run here (resolveSQLExprFields works
    // on header/flat values only — it has no current-row context for grid params).
    // They are handled per-row by GridDocumentView's setCell / applyFillRows chain.
    const allGridFieldNames = new Set<string>(
      this.schema.documents
        .filter((d: any) => d.asGrid)
        .flatMap((d: any) => (d.fields ?? []).map((f: any) => f.name?.toLowerCase()))
        .filter(Boolean)
    )

    const sqlFields = this.schema.documents
      .flatMap(d => d.fields)
      .filter(f => {
        if (!(f.exprMode === 'sql' && f.sql?.sql?.trim())) return false
        // On openForm, only Select sql fields need to run (their options are loaded
        // on-demand by useFieldOptions). Input and Fill sql fields already have their
        // correct server-saved values — do NOT recompute them.
        if (this._isOpenForm && f.modeOfEntry !== 'Select') return false

        // ── Skip mixed-param grid fields ──────────────────────────────────────
        // A grid field whose SQL has BOTH header params AND grid params
        // (e.g. appqty: :reqno=header, :itemname=grid) must be skipped here.
        // resolveSQLExprFields has no per-row context — it would use stale/wrong
        // itemname from svc.values and fire unnecessary network calls when dc2 is
        // empty. These fields are resolved per-row by GridDocumentView instead.
        const isGridField = allGridFieldNames.has(f.name?.toLowerCase())
        if (isGridField && f.sql?.sql) {
          const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
            .map((p: string) => p.slice(1).toLowerCase())
          const hasGridParam   = sqlParamNames.some((p: string) => allGridFieldNames.has(p))
          const hasHeaderParam = sqlParamNames.some((p: string) => !allGridFieldNames.has(p))
          if (hasGridParam && hasHeaderParam) return false  // mixed — skip entirely
          if (hasGridParam)                  return false  // pure grid — skip entirely
        }

        return true
      })

    if (!sqlFields.length) return

    // Filter to only fields whose params include the changed field
    const SQL_TYPE_KEYWORDS_SET = new Set(['DATE', 'NUMBER', 'VARCHAR', 'VARCHAR2', 'INTEGER', 'FLOAT', 'BOOLEAN', 'TIMESTAMP', 'CHAR'])
    const candidates = changedField
      ? sqlFields.filter(f => {
        const params: string[] = (Array.isArray(f.sql?.params) ? f.sql.params : [])
          .filter((p: string) => !SQL_TYPE_KEYWORDS_SET.has(p.toUpperCase()) && /^[a-z_][a-z0-9_]*$/i.test(p))
        return params.includes(changedField)
      })
      : sqlFields

    if (!candidates.length) return

    // Build a per-param smart unwrapper:
    // For each SQL candidate field, map each param name to the best column from
    // the option object stored in this.values.
    //
    // Resolution order (mirrors FieldComponents.resolveParam):
    //   1. Plain primitive → use directly
    //   2. Option object with a column key matching the param name → use that column value
    //      e.g. param :company on the company field → look for 'company' key in option
    //      → not found → fall back to .value (FK id = companyid integer)
    //   3. Always fall back to .value (FK id), NOT .label (display name)
    //      because SQL functions like getprefix() join on FK ids, not display names.
    //
    // NOTE: If the param name IS a known column on the option object
    //       (e.g. the branch SQL has :company and the company option object has
    //        a 'company' or 'companyid' column), that column is used directly.
    // Build a field schema map for param resolution
    const fieldSchemaMap: Record<string, any> = {}
    for (const doc of this.schema.documents) {
      for (const f of doc.fields) { if (f.name) fieldSchemaMap[f.name] = f }
    }

    // Resolve a param value from a field's stored value.
    // Mirrors FieldComponents.resolveParam — prefers the column whose name matches
    // the param name (e.g. :company → companyname, :branch → branchname).
    // This means text-comparison SQL like getprefix(:company,...) receives display
    // names ("Champion Soft Solutions") not FK ids (10000000000003).
    const resolveParamValue = (paramName: string, v: any): any => {
      if (v === null || v === undefined) return v
      if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        const key = paramName.toLowerCase()
        const rawKeys = Object.keys(v)
        // 1. Exact match: :company → 'company' column
        const exactKey = rawKeys.find(k => k.toLowerCase() === key)
        if (exactKey) return v[exactKey]
        // 2. Prefix match preferring *name column: :company → 'companyname'
        // IMPORTANT: avoid picking *id columns (e.g. processmasterid for :process)
        // which would send a numeric FK to a character varying column → type mismatch.
        const prefixKeys = rawKeys.filter(k =>
          k.toLowerCase().startsWith(key) && k !== 'value' && k !== 'label'
        )
        if (prefixKeys.length) {
          // Prefer *name column (display text) over *id/*code columns (numeric FK)
          const nameKey = prefixKeys.find(k => k.toLowerCase().endsWith('name'))
          // Only use prefix key if it ends with 'name' — otherwise fall to label
          // (avoids picking 'processmasterid' for :process param)
          if (nameKey) return v[nameKey]
        }
        // 3. Fall back to label (display name) — safe for text-comparison SQL params
        return v.label ?? v.value
      }
      // For raw numeric FK ids: look for a related resolved field in snapshot
      // e.g. company = 10000000000003 → scan for 'company' option object in snapshot
      const isNumId = typeof v === 'number' ||
        (typeof v === 'string' && /^\d+$/.test(String(v)) && String(v).length >= 6)
      if (isNumId) {
        for (const [sk, sv] of Object.entries(snapshot)) {
          if (sk !== paramName && sk.toLowerCase().startsWith(paramName.toLowerCase()) &&
              sv && typeof sv === 'object' && !Array.isArray(sv) && 'value' in sv) {
            return resolveParamValue(paramName, sv)
          }
        }
        // Also check the same field name in snapshot (it may have resolved to option object)
        const sameFieldVal = snapshot[paramName]
        if (sameFieldVal && typeof sameFieldVal === 'object' && 'value' in sameFieldVal) {
          return resolveParamValue(paramName, sameFieldVal)
        }
        // Try fieldOptions cache: convert numeric id → display label
        const opts = this.fieldOptions[paramName] ?? []
        if (opts.length) {
          const match = opts.find((o: any) => String(o.value) === String(v))
          if (match) return match.label ?? match.value
        }
      }
      // For date fields: if value is ISO datetime string with time component,
      // convert to local date string YYYY-MM-DD to avoid UTC timezone offset issues.
      // e.g. "2026-03-31T18:30:00.000Z" (UTC) = 2026-03-31 in IST — strip time to get correct date.
      if (typeof v === 'string' && v.includes('T') && v.includes('Z')) {
        const pField = fieldSchemaMap[paramName]
        if (pField?.fieldType === 'date' || paramName.toLowerCase().includes('date')) {
          // Parse as local date: use the date part from local timezone
          const d = new Date(v)
          const yyyy = d.getFullYear()
          const mm = String(d.getMonth() + 1).padStart(2, '0')
          const dd = String(d.getDate()).padStart(2, '0')
          return `${yyyy}-${mm}-${dd}`
        }
      }
      return v
    }

    // Snapshot: raw form values + appVars (username, login_company etc.) so SQL params
    // like :username resolve without being in form values.
    // Values take priority over appVars (field values override login defaults).
    // _linkParams are raw initialValues from a report link (e.g. {comp:'CHAMPIONS...'})
    // injected last so param names that don't match any form field still resolve.
    const appVarsSnap = Object.fromEntries(
      Object.entries(this._appVarsRef?.current ?? {}).map(([k, v]) => [k, v])
    )
    const snapshot = { ...appVarsSnap, ...this._linkParams, ...Object.fromEntries(
      Object.entries(this.values).map(([k, v]) => [k, v])
    ) }
    if (changedField !== undefined && changedValue !== undefined) {
      snapshot[changedField] = changedValue
    }

    // Fire all SQL queries in parallel — no sequential awaits
    const results = await Promise.all(
      candidates.map(async f => {
        // Auto-detect :token params from the SQL string when sql.params is empty.
        // This covers fields where the designer left sql.params=[] but the SQL
        // contains :otype, :ename etc. — the iono OC NO field is a common case.
        const storedParams: string[] = Array.isArray(f.sql?.params)
          ? f.sql.params.filter((p: any) => typeof p === 'string' && p.trim())
          : []
        const autoParams: string[] = storedParams.length === 0 && f.sql?.sql
          ? (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
          : []
        const rawParams: string[] = storedParams.length > 0 ? storedParams : autoParams
        // Filter out SQL type keyword literals that sometimes appear in params arrays
        // e.g. ["startdate", "DATE", "enddate"] — "DATE" is not a field name
        const SQL_TYPE_KEYWORDS = new Set(['DATE', 'NUMBER', 'VARCHAR', 'VARCHAR2', 'INTEGER', 'FLOAT', 'BOOLEAN', 'TIMESTAMP', 'CHAR'])
        const params = rawParams.filter(p => !SQL_TYPE_KEYWORDS.has(p.toUpperCase()) && /^[a-z_][a-z0-9_]*$/i.test(p))

        // ── Resolve SVR params (type:'svr' in relations) ──────────────────
        // SVR params are server-computed values not present in form values.
        // 'noofrecords' = COUNT(*) of existing rows in this field's table.
        // 'recid'       = current record PK (already in snapshot via this.values).
        const svrParams = (f.relations ?? [])
          .filter((r: any) => r.type === 'svr')
          .map((r: any) => r.mapField as string)
        const resolvedSvr: Record<string, any> = {}
        for (const sp of svrParams) {
          if (sp === 'noofrecords') {
            // fetch COUNT(*) from this field's table
            const tbl = f.tableName ?? this.schema.documents.find((d: any) =>
              d.fields?.some((ff: any) => ff.name === f.name))?.tableName
            if (tbl) {
              try {
                const cr = await queryData(this.appName, `SELECT COUNT(*) AS noofrecords FROM "${tbl}"`, {})
                const rows: any[] = cr.data?.rows ?? cr.data?.data ?? []
                const cnt = rows[0]?.noofrecords ?? rows[0]?.NOOFRECORDS ?? 0
                resolvedSvr[sp] = cnt
                this._svrValues['noofrecords'] = cnt
              } catch { resolvedSvr[sp] = 0; this._svrValues['noofrecords'] = 0 }
            } else {
              resolvedSvr[sp] = 0
            }
          } else if (snapshot[sp] !== undefined && snapshot[sp] !== null && snapshot[sp] !== '') {
            resolvedSvr[sp] = snapshot[sp]
          }
          // else: leave resolvedSvr[sp] undefined — missingParams check will skip the field
          // Don't default to 0: sending numeric 0 for a date/text param causes type errors
        }

        // Clear the field if any required bind param is missing
        // (SVR params are now resolved above, so exclude them from missing check)
        const missingParams = params.filter(p => {
          if (resolvedSvr[p] !== undefined) return false
          if (_isOptP(f.sql?.sql, p)) return false            // :param* — empty allowed
          const v = snapshot[p]
          return v === undefined || v === null || v === ''
        })
        if (missingParams.length) {
          console.warn(`[SQLExpr] ${f.name} skipped — missing params: ${missingParams.join(', ')}`, snapshot)
          // Mark as 'skipped' so the merge loop doesn't write null to this.values
          return { name: f.name, val: null, skipped: true }
        }

        // Skip if any isReference param is still an unresolved display-name string.
        // e.g. company = "Champion Soft Solutions" not yet FK 10000000000003.
        // The debounced call fires after resolvePendingSelectValues resolves them.
        // Skip if any isReference param has no options loaded yet — value is still
        // a pending expression string (e.g. login_company) not yet matched to an option.
        const hasUnresolvedRef = params.some((p: string) => {
          const v = snapshot[p]
          if (v === null || v === undefined || v === '') return false
          // If it's already an option object, it's resolved
          if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) return false
          // Plain primitive — check if source field is isReference with no options loaded
          const srcField = fieldSchemaMap[p]
          if (!srcField?.isReference) return false
          // If param value is a plain text string (not a numeric FK id), treat as resolved.
          // This covers initialValues passed from a report column link (e.g. iono='CSS/26-27/E/01')
          // — these are display-value strings, not pending FK ids waiting for option resolution.
          // Blocking on them causes all dependent SQL expr fields to show NaN.
          const isNumericFk = typeof v === 'number' ||
            (typeof v === 'string' && /^\d{6,}$/.test(String(v).trim()))
          if (!isNumericFk) return false   // text value → treat as resolved, don't skip
          return (this.fieldOptions[p] ?? []).length === 0
        })
        if (hasUnresolvedRef) {
          return { name: f.name, val: this.values[f.name] ?? null, cached: true }
        }

        // Skip if params haven't changed since last execution — prevents redundant
        // re-runs when unrelated fields (e.g. company resolving) trigger the debounce
        // but this field's own params (e.g. voucher_date) are identical.
        // Build paramKey using same resolution as boundParams (including SVR values)
        // so cache hits only occur when the actual SQL inputs are identical
        const toLocalDate = (v: any, paramName: string): any => {
          if (typeof v === 'string' && v.includes('T') && v.includes('Z')) {
            const pField = fieldSchemaMap[paramName]
            if (pField?.fieldType === 'date' || paramName.toLowerCase().includes('date')) {
              const d = new Date(v)
              return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
            }
          }
          return v
        }
        const paramKey = params.map((p: string) => {
          if (resolvedSvr[p] !== undefined) {
            const svrRaw = resolvedSvr[p]
            const resolved = (svrRaw !== null && typeof svrRaw === 'object' && !Array.isArray(svrRaw))
              ? resolveParamValue(p, svrRaw) : toLocalDate(svrRaw, p)
            return `${p}=${String(resolved ?? '')}`
          }
          return `${p}=${String(resolveParamValue(p, snapshot[p]) ?? '')}`
        }).join('&')
        if (this._sqlExprParamCache[f.name] === paramKey) {
          return { name: f.name, val: this.values[f.name] ?? null, cached: true }
        }

        try {
              // Build a minimal params object with only this field's declared bind params.
          // Use resolveParamValue so each param gets the right column from option objects
          // (e.g. :company → companyname "Champion Soft Solutions", not companyid FK).
          const boundParams: Record<string, any> = {}
          for (const p of params) {
            // SVR params (noofrecords, recid etc.) take priority over snapshot
            // Apply resolveParamValue to SVR params too (except numeric server values
            // like noofrecords/recid which are already primitives)
            if (resolvedSvr[p] !== undefined) {
              const svrRaw = resolvedSvr[p]
              let svrResolved = (svrRaw !== null && typeof svrRaw === 'object' && !Array.isArray(svrRaw))
                ? resolveParamValue(p, svrRaw)
                : svrRaw
              // Convert ISO datetime to local date string for date params (timezone fix)
              if (typeof svrResolved === 'string' && svrResolved.includes('T') && svrResolved.includes('Z')) {
                const pField = fieldSchemaMap[p]
                if (pField?.fieldType === 'date' || p.toLowerCase().includes('date')) {
                  const d = new Date(svrResolved)
                  svrResolved = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
                }
              }
              boundParams[p] = svrResolved
            } else {
              boundParams[p] = resolveParamValue(p, snapshot[p])
            }
          }
          // Build paramTypes from field schema so date params are cast correctly
          const boundParamTypes: Record<string, string> = {}
          for (const p of params) {
            const pField = fieldSchemaMap[p]
            if (pField?.fieldType) boundParamTypes[p] = pField.fieldType
          }
          // Pass _svrQuery so server treats this as a SVR expression query:
          // - skips PII masking (returns plain decrypted values for cname, etc.)
          // - triggers ENC-column scan when plain-text param doesn't match encrypted DB column
          // NOTE: we do NOT pass fieldname here — fieldname=popup display query → masked
          const res = await queryData(this.appName, f.sql.sql, boundParams, boundParamTypes, { _svrQuery: f.name, formname: fieldSqlRef(this.schema?.name, f).formname } as any)
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          if (rows.length > 0) {
            const firstRow = rows[0]
            const firstCol = Object.keys(firstRow)[0]
            const val = firstRow[firstCol]
            this._sqlExprParamCache[f.name] = paramKey
            return { name: f.name, val: val !== undefined ? val : null }
          }
          this._sqlExprParamCache[f.name] = paramKey
          return { name: f.name, val: null }
        } catch (e) {
          console.warn('[FormService] SQL expr field error:', f.name, e)
          return { name: f.name, val: null }
        }
      })
    )

    // Merge into the LATEST this.values (not the snapshot) so we don't
    // overwrite changes that happened while queries were in-flight.
    // Skip cached results — param snapshot unchanged, existing value is correct.
    const updates: FormValues = {}
    for (const result of results) {
      // Don't write null for skipped fields (missing params) — keep existing value
      if (!(result as any).cached && !(result as any).skipped) updates[result.name] = result.val
    }

    const updatedFieldNames: string[] = []
    if (Object.keys(updates).length) {
      const prevValues = this.values
      this.values = { ...this.values, ...updates }
      // Re-evaluate Calculation (exprMode='expr') fields after SQL expr values resolve.
      this.values = this._evaluateExprFields(this.values)
      this.notify()
      // Fire OnFieldValueChange for each SQL expr field that got a new value
      for (const { name, val } of results) {
        if (val !== null && val !== prevValues[name]) {
          updatedFieldNames.push(name)
          void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, name)
        }
      }

      // Re-run for SQL-expr fields that were skipped due to missing params that are now resolved.
      // e.g. voucher_date (exprMode:sql) resolves first → voucher_prefix was skipped waiting
      // for voucher_date → now voucher_date is in this.values → re-run to resolve voucher_prefix.
      const stillSkipped = this.schema.documents.flatMap(d => d.fields).filter((f: any) => {
        if (!(f.exprMode === 'sql' && f.sql?.sql?.trim())) return false
        if (this._isOpenForm) return false
        const curVal = this.values[f.name]
        const isEmpty = curVal === null || curVal === undefined || curVal === ''
        if (!isEmpty) return false  // already resolved
        // Check if any of its params just became available
        const rawParams: string[] = (Array.isArray(f.sql?.params) ? f.sql.params : [])
          .filter((p: any) => typeof p === 'string' && p.trim())
        return rawParams.some((p: string) => updatedFieldNames.includes(p))
      })

      if (stillSkipped.length > 0) {
        // Re-run immediately (not deferred) so the newForm sequence can await it properly.
        // The 2nd pass resolves fields that were waiting for params from the 1st pass.
        // e.g. voucher_prefix waits for voucher_date (resolved in pass 1)
        const changed2 = await this.resolveSQLExprFields()
        if (changed2 && changed2.length > 0) {
          await this.resolveAutoGenerateFields(changed2)
        }
      }

      // ── Fire svr relatedFields for every sql-expr field that just resolved ──
      // When field A (exprMode:sql) resolves and field B has a svr relation
      // with mapField:A, B's own SQL must run with the new A value.
      // e.g. itemledger (sql) resolves → ledgname (sql, param :itemledger) must fire.
      // Without this, ledgname never fires because resolveSQLExprFields only
      // re-runs on user input changes, not on sql-expr chain completions.
      for (const updatedName of updatedFieldNames) {
        const updatedVal = this.values[updatedName]
        if (updatedVal === null || updatedVal === undefined || updatedVal === '') continue
        // Find all fields that have a svr relation pointing to updatedName
        const svrDependents = this.schema.documents
          .flatMap((d: any) => d.fields)
          .filter((f: any) =>
            f.exprMode === 'sql' &&
            f.sql?.sql?.trim() &&
            (f.relations ?? []).some((r: any) => r.type === 'svr' && r.mapField === updatedName)
          )
        if (svrDependents.length > 0) {
          await this.resolveSQLExprFields(updatedName, updatedVal)
        }
      }
    }
    return updatedFieldNames
  }

  /**
   * One blank row for a grid doc: every field at its default, then the row's
   * expr fields evaluated (e.g. subkeydc2 = randomNo(20)). Header values are in
   * scope so a cross-dc expression such as "hqty" resolves.
   */
  private _blankGridRow(doc: any, values: FormValues): any {
    const newRow: any = { [`${doc.tableName}id`]: 0 }
    for (const f of doc.fields) newRow[f.name] = f.defaultValue ?? null
    for (const f of doc.fields.filter((f: any) => f.exprMode === 'expr' && f.expression)) {
      const computed = evalExpr(f.expression!, { ...EXPR_BUILTINS, ...values, ...newRow })
      // isReference fields: store the raw string — setGridRows /
      // resolvePendingSelectValues turn it into an option object once options load
      if (computed !== undefined) newRow[f.name] = computed
    }
    return newRow
  }

  private _initNew(extra: FormValues = {}) {
    this.originalValues = {}  // clear on new record
    this._linkKeys = {}
    this._linkGridFields = new Set()
    const values: FormValues = { recid: 0 }
    for (const doc of this.schema.documents) {
      if (doc.asPopGrid) {
        values[doc.tableName] = []  // pop-grid rows are per-parent, always start empty
      } else if (doc.asGrid) {
        // allowEmpty: false AND allowNewRow: true → pre-populate one blank row so the grid is never empty
        // If allowNewRow is false (fill-only grids like dc2/dc3), no default row is added —
        // rows come exclusively from Fill Data / fillData() calls.
        if (!doc.allowEmpty && doc.allowNewRow !== false) {
          const newRow = this._blankGridRow(doc, values)
          values[doc.tableName] = [newRow]
          // Fire triggerAutoOpen for the default row if this doc has an asAutoOpen pop-grid field.
          // Without this, the SubGridDialog never auto-opens when the form loads with a pre-seeded row.
          // The signal is consumed by CSSSelect's no-deps useEffect after notify() re-renders.
          const hasAutoOpenField = doc.fields.some(f =>
            (f as any).allowSubButton && (f as any).popDCName &&
            this.schema.documents.find(d => d.name === (f as any).popDCName)?.asAutoOpen
          )
          if (hasAutoOpenField) this.triggerAutoOpen(doc.name, 0)
        } else {
          values[doc.tableName] = []
        }
      } else {
        for (const field of doc.fields) {
          if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== '') {
            values[field.name] = field.defaultValue
          }
        }
      }
    }
    // ── Link map values ──────────────────────────────────────────────────
    // A report link's map field names a header field ("buyer") or a GRID field,
    // written "<grid table>.<field>" — e.g. "ordstyle.styleno". A plain name is
    // assigned as before; a qualified one is written into that grid's first row,
    // and the row is created here when the grid would otherwise start empty.
    // An unrecognised table falls through to the old behaviour untouched.
    {
      const gridExtra: Record<string, Record<string, any>> = {}
      const flat: FormValues = {}
      for (const [k, v] of Object.entries(extra)) {
        const dot = k.indexOf('.')
        const doc = dot > 0
          ? this.schema.documents.find((d: any) =>
              (d.asGrid || d.asPopGrid) &&
              String(d.tableName).toLowerCase() === k.slice(0, dot).toLowerCase())
          : undefined
        const fld = dot > 0 ? k.slice(dot + 1) : ''
        if (!doc || !fld) { flat[k] = v; continue }
        ;(gridExtra[doc.tableName] ??= {})[fld] = v
      }
      Object.assign(values, flat)
      for (const [tbl, patch] of Object.entries(gridExtra)) {
        const doc: any = this.schema.documents.find((d: any) => d.tableName === tbl)
        // copy rather than mutate in place: `extra` may carry rows that came from
        // elsewhere, and a new form must never write back into someone else's array
        const rows: any[] = Array.isArray(values[tbl]) ? [...(values[tbl] as any[])] : []
        // An array value is one entry per selected report row — it makes that many
        // grid rows. A scalar repeats on every row. Each row is built on its own
        // blank, so per-row expressions (subkeydc2 = randomNo(20)) stay unique.
        const count = Math.max(1, ...Object.values(patch).map(v => Array.isArray(v) ? v.length : 1))
        for (let i = 0; i < count; i++) {
          const rowPatch: Record<string, any> = {}
          for (const [f, v] of Object.entries(patch)) rowPatch[f] = Array.isArray(v) ? (v[i] ?? null) : v
          rows[i] = rows[i]
            ? { ...rows[i], ...rowPatch }
            : { ...this._blankGridRow(doc, values), ...rowPatch }
        }
        values[tbl] = rows
        // Remember the mapped grid cells so their reference fields can be
        // resolved to full option objects afterwards — see resolveLinkGridFields.
        for (const f of Object.keys(patch)) this._linkGridFields.add(`${tbl}.${f}`)
      }
    }
    // Reset state BEFORE evaluating expressions — _evaluateExprFields queues
    // isReference expr fields into pendingSelectValues, which must not be cleared after.
    this.dbOriginal = {}
    this.isNew = true
    this.modified = false
    this.status = {}
    this.fieldOverrides = {}
    this.fieldOptions = {}
    this.dcOverrides = {}
    this.rowOverrides = {}
    this.pendingSelectValues = {}

    // Track which fields came from initialValues (report link params) so that
    // resolveHiddenAutoSelectFields resolves them to full option objects even though
    // they already have a plain-string value. This triggers _applyFillData so Fill
    // fields (buyer, sdesc, ordertype, etc.) get populated from the option columns.
    if (Object.keys(extra).length > 0) {
      // Store all extra values as _linkParams so resolveSQLExprFields can inject
      // them into its snapshot — covers param names like :comp that don't match
      // any form field name but were passed from a report link map field.
      this._linkParams = { ...extra }
      const allFields = this.schema.documents.flatMap((d: any) => d.fields)
      for (const [k, v] of Object.entries(extra)) {
        if (v === null || v === undefined || v === '') continue
        if (typeof v === 'object') continue  // already an option object — no need
        const fSchema = allFields.find((f: any) => f.name === k)
        if (fSchema?.isReference && fSchema.selectMode === 'sql' && fSchema.sql?.sourceField) {
          // Only track in _initialValueFields — resolveHiddenAutoSelectFields handles
          // these exclusively. Setting pendingSelectValues here races with useFieldOptions
          // which may fetch with wrong params (before iono resolves) → 0 rows → fills null.
          this._initialValueFields.add(k)
        }
      }
    }
    this.userOverriddenFields = new Set()
    this.userModifiedFields   = new Set()
    this._pendingOnDataLoadRefire = false
    this._isOpenForm = false      // ensure newForm always enables SQL expr resolution
    this._schemeFunctions = null  // recompile on next use (schema may have changed)
    // Evaluate expression fields (e.g. prefix = 'PO/2025/', company = login_company)
    // isReference expr fields get queued into pendingSelectValues here
    this.values = this._evaluateExprFields(values)
    this.setSaveControl(this.evalSaveCtrl())
    this.deleteControl = false
    this.removeStatus('__deletecontrol__')  // new record: no locked badge, just disable silently
    this.readonly = this.evalReadonlyCtrl()
    // Permission override: canNew=false forces readonly even if schema says editable
    if (!this.permCanNew) this.readonly = true
    // Initialise dc3 aggregate totals from the default grid rows
    for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
      this._applyGridAggregates(doc.tableName, this.values[doc.tableName] ?? [])
    }
  }

  /**
   * Resolve the reference cells a report link wrote into a grid.
   *
   * A map field written "<grid table>.<field>" lands in the row as the plain
   * string the report sent — a PO number, a style number. The grid shows it,
   * because a Select cell falls back to displaying whatever it holds, but the
   * record has no foreign key behind it: saving then fails on the NOT NULL of
   * the id column, and clicking the cell "fixed" it only because picking from
   * the list is what stored the option object in the first place.
   *
   * So each mapped reference cell is looked up here the way the component
   * would, and replaced by its full option object. The lookup runs once per
   * (field, parameter set), so a grid filled with twenty rows of the same
   * purchase order costs one query, not twenty.
   */
  private async resolveLinkGridFields(): Promise<void> {
    if (!this._linkGridFields.size) return
    const cache = new Map<string, any[]>()

    for (const key of this._linkGridFields) {
      const dot = key.indexOf('.')
      const tbl = key.slice(0, dot), fname = key.slice(dot + 1)
      const doc: any = this.schema.documents.find((d: any) => d.tableName === tbl)
      const f: any = doc?.fields?.find((x: any) => x.name === fname)
      if (!f || !f.isReference || f.modeOfEntry !== 'Select' || f.selectMode !== 'sql' || !f.sql?.sql?.trim()) continue

      const rows: any[] = Array.isArray(this.values[tbl]) ? [...(this.values[tbl] as any[])] : []
      if (!rows.length) continue
      let touched = false

      for (let i = 0; i < rows.length; i++) {
        const cur = rows[i]?.[fname]
        if (cur === null || cur === undefined || cur === '') continue
        if (typeof cur === 'object' && 'value' in cur) continue   // already an option

        // The cell's own row answers the SQL's :params first, then the header.
        const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
        const unwrap = (v: any) => (v && typeof v === 'object' && 'value' in v) ? (v.label ?? v.value) : v
        const boundParams: Record<string, any> = {}
        const boundTypes: Record<string, string> = {}
        const allFields = this.schema.documents.flatMap((d: any) => d.fields ?? [])
        for (const pn of sqlParamNames) {
          const src = rows[i]?.[pn] !== undefined ? rows[i][pn]
            : this.values[pn] !== undefined ? this.values[pn]
            : (this._appVarsRef?.current ?? {})[pn]
          boundParams[pn] = unwrap(src) ?? null
          const sf = allFields.find((x: any) => x.name === pn)
          if (sf?.fieldType) boundTypes[pn] = sf.fieldType
        }
        if (sqlParamNames.some((pn: string) =>
          !_isOptP(f.sql.sql, pn) && (boundParams[pn] === null || boundParams[pn] === ''))) continue

        const ck = `${key}|${JSON.stringify(boundParams)}`
        let opts: any[] | undefined = cache.get(ck)
        if (!opts) {
          let fetched: any[] = []
          try {
            const res = await queryData(this.appName, f.sql.sql.trim().replace(/;+$/, ''), boundParams, boundTypes, fieldSqlRef(this.schema?.name, f))
            fetched = res.data?.rows ?? res.data?.data ?? []
          } catch (e) {
            console.warn(`[LinkGrid] ${key} lookup failed:`, e)
          }
          opts = fetched
          cache.set(ck, fetched)
        }
        if (!opts.length) continue

        const want = String(cur).toLowerCase().trim()
        const hit = opts.find((r: any) =>
          Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === want))
          ?? (opts.length === 1 ? opts[0] : null)
        if (!hit) continue

        const cols = Object.keys(hit)
        const srcCol = String(f.sql?.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcCol) ?? cols[0]
        const labelCol = optLabelCol(f, cols, valueCol)
        const option: any = { value: hit[valueCol], label: String(hit[labelCol] ?? hit[valueCol] ?? '') }
        for (const c of cols) option[c] = hit[c]

        rows[i] = { ...rows[i], [fname]: option }
        touched = true
      }

      if (touched) {
        this.values = { ...this.values, [tbl]: rows }
        // the Fill cells of each row read their source's option columns, which
        // only exist now
        for (let i = 0; i < rows.length; i++) {
          try { await this._applyRowFillFields(doc.name, tbl, i) } catch { /* a row that cannot fill is left as it is */ }
        }
        this._applyGridAggregates(tbl, (this.values[tbl] as any[]) ?? [])
      }
    }
    this.notify()
  }

  // ── resolveHiddenAutoSelectFields ─────────────────────────────────────────
  // Resolves Select fields server-side at newForm time so their values are
  // available as params for SQL expr fields (e.g. getprefix) before those run.
  //
  // Covers two cases:
  //   1. Hidden fields — never mount a component so useAutoSelect never fires.
  //      Resolved if sql returns exactly 1 row (implicit autoSelect).
  //   2. Visible fields with autoSelect:true — would normally resolve via the
  //      component's useAutoSelect hook AFTER render, causing a second
  //      resolveSQLExprFields trigger. Resolving here first prevents that.
  /**
   * Fill the modeOfEntry:'Fill' cells of one grid row from their fillSource's
   * option object (pertrans ← natofpay.TSHOLDAMTPT).
   *
   * The grid view does this while the user types; a row added by a script has
   * no view yet, so without this the cell stays empty in the record even
   * though the screen shows it filled a moment later.
   *
   * The source may hold a bare id rather than an option — a script writes
   * `natofpay: row.natofpay` — so the option list is loaded when it is not
   * already cached, with this row's own values as the query parameters.
   */
  async _applyRowFillFields(docName: string, tblName: string, rowIdx: number): Promise<void> {
    const doc = this.schema.documents.find((d: any) => d.name === docName)
    if (!doc) return
    const fills = (doc.fields ?? []).filter((f: any) => f.modeOfEntry === 'Fill' && f.fillSource && f.fillTarget)
    if (!fills.length) return
    const rowOf = () => ((this.values[tblName] as any[]) ?? [])[rowIdx] ?? {}
    const patch: Record<string, any> = {}
    const pick = (obj: any, col: string) => {
      if (!obj || typeof obj !== 'object') return undefined
      const t = String(col)
      return obj[t] ?? obj[t.toUpperCase()] ?? obj[t.toLowerCase()] ??
        Object.entries(obj).find(([k]) => k.toUpperCase() === t.toUpperCase())?.[1]
    }

    for (const fc of fills) {
      const srcName = String(fc.fillSource ?? '')
      const tgtCol  = String(fc.fillTarget ?? '')
      const name    = String(fc.name ?? '')
      if (!srcName || !tgtCol || !name) continue
      const row = { ...rowOf(), ...patch }
      const cur = row[name]
      if (cur !== null && cur !== undefined && cur !== '') continue      // already carried a value
      const srcVal = row[srcName]
      if (srcVal === null || srcVal === undefined || srcVal === '') continue

      // 1. the source already is the option object
      let v = pick(srcVal, tgtCol)
      if (v !== undefined && v !== null) { patch[name] = v; continue }

      const srcId = srcVal && typeof srcVal === 'object' && 'value' in srcVal ? (srcVal as any).value : srcVal
      const srcSchema = (doc.fields ?? []).find((f: any) => f.name === srcName)

      // 2. the cached option list for that field
      let opts: any[] = (this.fieldOptions as any)?.[srcName] ?? []
      let full = opts.find((o: any) => String(o.value) === String(srcId))
        ?? opts.find((o: any) => String(o.label ?? '').toLowerCase() === String(srcId).toLowerCase())
        ?? opts.find((o: any) => Object.values(o).some((v: any) => String(v ?? '').toLowerCase() === String(srcId).toLowerCase()))

      // 3. not cached (a script seeded a bare id) — fetch it, with this row's values
      if (!full && srcSchema?.sql?.sql?.trim()) {
        const names = [...new Set<string>(
          ((srcSchema.sql.params ?? []).length
            ? srcSchema.sql.params
            : (srcSchema.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((x: string) => x.slice(1))) as string[]
        )]
        const bind: Record<string, any> = {}
        // Pop-grid row (dc4 opened from a dc2 row): a param may live in that parent row —
        // e.g. subpart's `cast(:mp as boolean)` reads dc2.mp. Without it the lookup got
        // null, no option came back, and Main Part (smp ← subpart.MPS) stayed empty.
        const parentDoc: any = this.schema.documents.find((d: any) => (d.fields ?? []).some((f: any) => f.popDCName === docName))
        const parentRow: any = parentDoc
          ? (((this.values as any)[parentDoc.tableName] as any[]) ?? []).find((r: any) =>
              r?.[`subkey${parentDoc.name}`] != null && r[`subkey${parentDoc.name}`] === row[`subno${docName}`]) ?? {}
          : {}
        for (const pn of names) {
          const raw = row[pn] ?? parentRow[pn] ?? (this.values as any)[pn] ?? (this as any).appVars?.[pn] ?? null
          bind[pn] = raw && typeof raw === 'object' && 'value' in raw ? (raw.label ?? raw.value ?? null)
            : (raw === true ? 'Yes' : raw === false ? 'No' : raw)
        }
        try {
          const res = await queryData(this.appName, srcSchema.sql.sql, bind, undefined, fieldSqlRef(this.schema?.name, srcSchema))
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          const srcField = String(srcSchema.sql.sourceField ?? '').toUpperCase()
          opts = rows.map((r: any) => {
            const keys = Object.keys(r)
            const valKey = keys.find(k => k.toUpperCase() === srcField) ?? keys[0]
            const extra: Record<string, any> = {}
            keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
            return { value: r[valKey], label: r[keys[1] ?? keys[0]], ...extra }
          })
          if (opts.length) this.fieldOptions = { ...this.fieldOptions, [srcName]: opts }
          // Match by value (id) first, then by label, then by any column value
          // (needed when expression sets a bare display string like "RED" that maps
          // to a label column rather than the PK sourceField column)
          full = opts.find((o: any) => String(o.value) === String(srcId))
            ?? opts.find((o: any) => String(o.label ?? '').toLowerCase() === String(srcId).toLowerCase())
            ?? opts.find((o: any) => Object.values(o).some((v: any) => String(v ?? '').toLowerCase() === String(srcId).toLowerCase()))
        } catch { /* leave the cell empty rather than guessing */ }
      }

      v = pick(full, tgtCol)
      if (v !== undefined && v !== null) patch[name] = v
    }

    if (!Object.keys(patch).length) return
    const rows = [...((this.values[tblName] as any[]) ?? [])]
    rows[rowIdx] = { ...rows[rowIdx], ...patch }
    // Through setGridRows (with the filled field as the change) so the row's expressions that
    // read the filled cell are evaluated too — e.g. mpcnt = smp === true ? 1 : 0 stayed 0 after
    // Main Part filled, and the pop grid's OK check (cons === 100 && mpcnt) then failed.
    // The filled cells now hold values, so the nested Fill pass skips them (no loop).
    if (this.schema.documents.some((d: any) => (d.asGrid || d.asPopGrid) && d.tableName === tblName)) {
      this.setGridRows(tblName, rows, Object.keys(patch)[0], rowIdx)
    } else {
      this.values = { ...this.values, [tblName]: rows }
      this.notify?.()
    }
  }

  // ── _resolveHiddenGridSelectsForRow ────────────────────────────────────────
  // Resolves hidden Select fields for a single newly-added grid row.
  // Called after addRow() since useFieldOptions skips hidden fields.
  // Fires _applyGridFillData so fill targets (taxper from taxcode) populate.
  async _resolveHiddenGridSelectsForRow(docName: string, tblName: string, rowIdx: number): Promise<void> {
    const doc = this.schema.documents.find(d => d.name === docName)
    if (!doc) return

    const hiddenSelects = doc.fields.filter(f =>
      f.modeOfEntry === 'Select' && f.selectMode === 'sql' &&
      f.hidden && f.sql?.sql?.trim()
    )
    if (!hiddenSelects.length) return

    const allFields = this.schema.documents.flatMap(d => d.fields)

    for (const f of hiddenSelects) {
      const rows: any[] = this.values[tblName] ?? []
      const row = rows[rowIdx]
      if (!row) continue

      // Skip if already resolved
      const cur = row[f.name]
      if (cur && typeof cur === 'object' && 'value' in cur) continue
      if (cur !== null && cur !== undefined && cur !== '') continue

      const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
        .map((m: string) => m.slice(1))

      const merged = { ...this.values, ...row }
      const boundParams: Record<string, any> = {}
      const boundParamTypes: Record<string, string> = {}
      let missingParam = false

      for (const p of sqlParamNames) {
        let v = merged[p]
        if (v && typeof v === 'object' && 'value' in v) v = (v as any).value
        if (v === null || v === undefined || v === '') {
          if (_isOptP(f.sql.sql, p)) { boundParams[p] = null; continue }   // :param* — empty allowed
          missingParam = true; break
        }
        boundParams[p] = v
        const srcField = allFields.find(f2 => f2.name === p)
        if (srcField?.fieldType) boundParamTypes[p] = srcField.fieldType
      }
      if (missingParam) continue

      try {
        const res = await queryData(this.appName, f.sql.sql.trim().replace(/;+$/, ''), boundParams, boundParamTypes, fieldSqlRef(this.schema?.name, f))
        const qrows: any[] = res.data?.rows ?? []
        if (!qrows.length) continue

        const firstRow = qrows[0]
        const cols = Object.keys(firstRow)
        const srcFieldName = f.sql?.sourceField?.toLowerCase() ?? ''
        const valueCol = cols.find(c => c.toLowerCase() === srcFieldName) ?? cols[0]
        const labelCol = optLabelCol(f, cols, valueCol)
        const option: any = {
          value: firstRow[valueCol],
          label: String(firstRow[labelCol] ?? firstRow[valueCol] ?? ''),
        }
        for (const c of cols) option[c] = firstRow[c]

        // Write resolved option into the row
        const currentRows: any[] = [...(this.values[tblName] ?? [])]
        currentRows[rowIdx] = { ...currentRows[rowIdx], [f.name]: option }
        this.values = { ...this.values, [tblName]: currentRows }

        // Apply fillData — e.g. taxper fills from taxcode.totper
        this._applyGridFillData(docName, f.name, option, rowIdx)

        // Re-evaluate expr fields in the row after fill
        const rows2: any[] = this.values[tblName] ?? []
        if (rows2[rowIdx]) {
          const mergedRow = { ...this.values, ...rows2[rowIdx] }
          const evaled = this._evaluateExprFields(mergedRow)
          const rowKeys = Object.keys(rows2[rowIdx])
          const rowUpdate: any = {}
          for (const k of rowKeys) if (evaled[k] !== undefined) rowUpdate[k] = evaled[k]
          const updatedRows = [...rows2]
          updatedRows[rowIdx] = { ...rows2[rowIdx], ...rowUpdate }
          this.values = { ...this.values, [tblName]: updatedRows }
        }

        this.notify()
      } catch (e) {
        console.warn(`[HiddenGridSelect] ${docName}[${rowIdx}].${f.name} error:`, e)
      }
    }
  }

  // ── _resolveGridSelectValuesOnLoad ────────────────────────────────────────
  // During openRecord, grid rows contain raw FK ids for isReference SQL Select
  // fields (etaxcode, dimfor, natofpay, etc.).  Inactive rows never mount a
  // SmartField so their values are never resolved through the normal
  // resolvePendingSelectValues path.
  //
  // This method batch-fetches options for every isReference SQL Select field
  // in every non-popup grid doc, grouping rows by unique param combination so
  // the API is hit at most once per (field, param-combo).  Resolved option
  // objects are written into the row data so that:
  //   • The cross-row label fallback in GridDocumentView can display labels
  //     for inactive rows immediately.
  //   • SmartField (active row) finds a pre-resolved option object and skips
  //     its own pending-resolve round-trip.
  private async _resolveGridSelectValuesOnLoad() {

    // ── Step 1: Resolve header isReference Select fields → option objects ──────
    // Grid field SQL params like :taxtype use the label column (e.g. TAXTYPE="GST"),
    // not the FK id ("10000000000009"). On openForm, header fields are still raw FK
    // strings — resolve them to option objects so param extraction works correctly.
    // (Interactive form works because resolveParam() extracts the label from the
    // already-resolved option object. We replicate that here at load time.)
    const headerOptCache: Record<string, any> = {}   // fieldName → resolved option object
    const headerDocs = this.schema.documents.filter(d => !d.asGrid)
    for (const hDoc of headerDocs) {
      for (const hf of hDoc.fields.filter(f =>
        f.modeOfEntry === 'Select' && f.selectMode === 'sql' &&
        f.isReference && f.sql?.sql?.trim()
      )) {
        const curVal = this.values[hf.name]
        if (!curVal || typeof curVal === 'object') {
          // Already resolved or empty — use as-is
          if (curVal && typeof curVal === 'object' && 'value' in curVal) headerOptCache[hf.name] = curVal
          continue
        }
        // Raw primitive — first try cached options from prior fetch (avoids duplicate network call)
        const cachedOpts = this.fieldOptions[hf.name]
        if (cachedOpts?.length) {
          const curStr = String(curVal).toLowerCase().trim()
          const cachedMatch = cachedOpts.find((o: any) =>
            String(o.value ?? '').toLowerCase().trim() === curStr ||
            String(o.label ?? '').toLowerCase().trim() === curStr ||
            Object.values(o).some((v: any) => v !== null && v !== undefined && String(v).toLowerCase().trim() === curStr)
          )
          if (cachedMatch) {
            headerOptCache[hf.name] = cachedMatch
            this.values = { ...this.values, [hf.name]: cachedMatch }
            continue
          }
        }
        // No cache hit — try to resolve by querying the field's SQL with its own params
        const hSqlParams: string[] = (hf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
          .map((m: string) => m.slice(1))
        const hParams: Record<string, any> = {}
        let paramsOk = true
        for (const p of hSqlParams) {
          // Prefer headerOptCache — a prior field in Step 1 may have already resolved
          // this param to an option object (e.g. company resolved before branch)
          const cached = headerOptCache[p]
          if (cached && typeof cached === 'object' && 'value' in cached) {
            // Extract the name/label column (text value) not the numeric FK id
            const cacheKeys = Object.keys(cached)
            const nameKey = cacheKeys.find(k =>
              k.toLowerCase().startsWith(p.toLowerCase()) && k.toLowerCase().endsWith('name')
            )
            hParams[p] = nameKey ? cached[nameKey] : (cached.label ?? cached.value)
            continue
          }
          const pv = this.values[p]
          let raw = (pv && typeof pv === 'object' && 'value' in pv) ? (pv as any).value : pv
          // If raw is a numeric FK id, look for a related field that has already resolved
          // to an option object and use its label (e.g. company=10000000000003 → use
          // this.values['company1'].label = 'Champion Soft Solutions')
          const isNumId = typeof raw === 'number' ||
            (typeof raw === 'string' && /^\d+$/.test(String(raw)) && String(raw).length >= 6)
          if (isNumId) {
            for (const [fk, fv] of Object.entries(this.values)) {
              if (fk !== p && fk.toLowerCase().startsWith(p.toLowerCase()) &&
                  fv && typeof fv === 'object' && !Array.isArray(fv) && 'value' in fv) {
                // Use the resolved option's label (name string) not the numeric id
                raw = (fv as any).label ?? (fv as any).value ?? raw
                break
              }
            }
          }
          if (raw === null || raw === undefined || raw === '') { paramsOk = false; break }
          hParams[p] = raw
        }
        if (!paramsOk) continue
        try {
          const res = await queryData(this.appName, hf.sql.sql.trim().replace(/;+$/, ''), hParams, undefined, fieldSqlRef(this.schema?.name, hf))
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          if (!rows.length) continue
          const cols = Object.keys(rows[0])
          const srcField = hf.sql?.sourceField?.toLowerCase() ?? ''
          const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
          const labelCol = optLabelCol(hf, cols, valueCol)
          const curStr = String(curVal).trim()
          const match = rows.find((r: any) =>
            Object.values(r).some((v: any) => String(v ?? '').trim() === curStr)
          ) ?? rows[0]  // fallback: single row = autoSelect
          if (match) {
            const opt: any = { value: match[valueCol], label: String(match[labelCol] ?? match[valueCol] ?? '') }
            for (const c of cols) opt[c] = match[c]
            headerOptCache[hf.name] = opt
          }
        } catch (_) { /* skip on error */ }
      }
    }

    // ── Step 2: Build flat header snapshot, preferring resolved option objects ──
    // For isReference header fields: extract the correct SQL param value using the
    // same resolveParam logic as FieldComponents (prefer *name column over FK id).
    const hdr: Record<string, any> = {}
    for (const [k, v] of Object.entries(this.values)) {
      if (Array.isArray(v)) continue
      if (headerOptCache[k]) {
        // Use option object — resolveParam will extract label/name column for SQL params
        hdr[k] = headerOptCache[k]
      } else if (v && typeof v === 'object' && 'value' in v) {
        // Already a resolved option object (e.g. taxtype resolved by SmartField component in Pass 2)
        // Store the full object so resolveParamValue can extract the correct column (e.g. TAXTYPE="GST")
        hdr[k] = v
      } else {
        hdr[k] = v
      }
    }

    // Helper: extract the correct param value from an option object (mirrors FieldComponents resolveParam)
    const resolveParamValue = (paramName: string, raw: any): any => {
      if (!raw || typeof raw !== 'object' || !('value' in raw)) return raw
      // Look for exact column name match (e.g. param 'taxtype' → option key 'TAXTYPE' = 'GST')
      const keys = Object.keys(raw).map(k => k.toLowerCase())
      const exactIdx = keys.indexOf(paramName.toLowerCase())
      if (exactIdx !== -1) return raw[Object.keys(raw)[exactIdx]]
      // Prefix match: prefer *name column
      const rawKeys = Object.keys(raw)
      const prefixKeys = rawKeys.filter(k =>
        k.toLowerCase().startsWith(paramName.toLowerCase()) && k !== 'value' && k !== 'label'
      )
      if (prefixKeys.length) {
        const nameKey = prefixKeys.find(k => k.toLowerCase().endsWith('name'))
        return raw[nameKey ?? prefixKeys[0]]
      }
      // Fall back to label (display value) — most SQL params are text comparisons
      return raw.label ?? raw.value
    }

    let anyChanged = false
    for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
      // workingRows tracks in-progress resolutions within this doc.
      // When natofpay resolves first, tdssection's param-builder reads the
      // updated option object (not the original raw integer).
      let workingRows: any[] = this.values[doc.tableName] ?? []
      if (!workingRows.length) continue

      const selFields = doc.fields.filter(f =>
        f.modeOfEntry === 'Select' &&
        f.selectMode === 'sql' &&
        (f.isReference || f.hidden) &&  // include hidden selects even if not isReference
        f.sql?.sql?.trim()
      )

      for (const field of selFields) {
        const sqlParams: string[] = (field.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
          .map((m: string) => m.slice(1))

        // Group rows by their unique param combination
        const combos = new Map<string, { params: Record<string, any>, indices: number[] }>()
        workingRows.forEach((row, idx) => {
          const rawVal = row[field.name]
          // Skip already-resolved option objects
          if (rawVal && typeof rawVal === 'object' && 'value' in rawVal) return
          // For hidden fields: empty/null means needs loading — don't skip
          // For visible isReference fields: skip if no value to resolve
          if (!field.hidden && (rawVal === null || rawVal === undefined || rawVal === '')) return

          const params: Record<string, any> = {}
          for (const p of sqlParams) {
            // Row-level param: prefer already-resolved option object (workingRows may have
            // resolved this param in a prior field iteration, e.g. natofpay → label for tdssection)
            const rv = row[p]
            if (rv && typeof rv === 'object' && 'value' in rv) {
              // Already resolved option — extract the correct name column
              params[p] = resolveParamValue(p, rv)
            } else {
              const rowRaw = rv
              if (rowRaw !== null && rowRaw !== undefined && rowRaw !== '') {
                params[p] = rowRaw
              } else {
                // Header param: apply resolveParam so option labels are used (not FK ids)
                params[p] = resolveParamValue(p, hdr[p] ?? null)
              }
            }
          }
          // Cross-row fallback for missing params: scan other workingRows
          for (const p of sqlParams) {
            if (params[p] !== null && params[p] !== undefined && params[p] !== '') continue
            for (const otherRow of workingRows) {
              const ov = otherRow[p]
              if (ov && typeof ov === 'object' && 'value' in ov) {
                params[p] = resolveParamValue(p, ov); break
              }
              if (ov !== null && ov !== undefined && ov !== '') {
                params[p] = ov; break
              }
            }
          }
          // Skip if any required param is still missing
          if (sqlParams.some(p => params[p] === null || params[p] === undefined || params[p] === '')) return

          const key = JSON.stringify(params)
          if (!combos.has(key)) combos.set(key, { params, indices: [] })
          combos.get(key)!.indices.push(idx)
        })

        if (!combos.size) continue

        // Small yield between fields to spread requests and avoid 429 rate-limit bursts
        await new Promise(r => setTimeout(r, 60))

        const allFields = this.schema.documents.flatMap(d => d.fields)
        for (const { params, indices } of combos.values()) {
          // Build paramTypes from field schemas for correct PG casting
          const ptypes: Record<string, string> = {}
          for (const p of Object.keys(params)) {
            const sf = allFields.find(f2 => f2.name === p)
            if (sf?.fieldType) ptypes[p] = sf.fieldType
          }
          try {
          const res = await queryData(this.appName, field.sql.sql.trim().replace(/;+$/, ''), params, ptypes, fieldSqlRef(this.schema?.name, field))
            const opts: any[] = res.data?.rows ?? res.data?.data ?? []
            if (!opts.length) continue

            const cols = Object.keys(opts[0])
            const srcField = field.sql?.sourceField?.toLowerCase() ?? ''
            const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
            const labelCol = optLabelCol(field, cols, valueCol)

            const optionObjects = opts.map((o: any) => {
              const opt: any = {
                value: o[valueCol],
                label: String(o[labelCol] ?? o[valueCol] ?? ''),
              }
              for (const c of cols) opt[c] = o[c]
              return opt
            })

            // Cache options in fieldOptions so active-row SmartField dropdowns
            // have items to show (they check fieldOptions[name] for the option list).
            // Row-scoped fields may have different options per row, but we store the
            // union — SmartField will re-fetch with its own row params if needed.
            if (optionObjects.length) {
              const existing = this.fieldOptions[field.name] ?? []
              const merged = [...existing]
              for (const opt of optionObjects) {
                if (!merged.some((e: any) => String(e.value) === String(opt.value))) {
                  merged.push(opt)
                }
              }
              this.fieldOptions = { ...this.fieldOptions, [field.name]: merged }
            }

            // Resolve each affected row's FK id → option object
            // For hidden fields with empty value → auto-select first row (no existing value to match)
            const updatedRows = [...(this.values[doc.tableName] ?? [])]
            for (const idx of indices) {
              const rawVal = updatedRows[idx][field.name]
              if (rawVal && typeof rawVal === 'object') continue  // already resolved
              let match: any = null
              if (rawVal === null || rawVal === undefined || rawVal === '') {
                // Hidden field with no value — take first result (autoSelect behaviour)
                if (field.hidden && optionObjects.length > 0) {
                  match = optionObjects[0]
                }
              } else {
                // Visible field — match by FK value
                match = optionObjects.find((o: any) =>
                  String(o.value).trim() === String(rawVal).trim()
                ) ?? null
              }
              if (match) {
                updatedRows[idx] = { ...updatedRows[idx], [field.name]: match }
                anyChanged = true
              }
              // If no match: leave rawVal as-is. SmartField will resolve it per-row using
              // its own row params (e.g. ptype=DYEING) when the component mounts.
            }
            if (anyChanged) {
              this.values = { ...this.values, [doc.tableName]: updatedRows }
              workingRows = updatedRows  // subsequent fields see resolved values ✓
              // Apply fillData for hidden fields so dependent fields (e.g. taxper from taxcode) populate
              if (field.hidden) {
                for (const idx of indices) {
                  const resolved = updatedRows[idx][field.name]
                  if (resolved && typeof resolved === 'object' && 'value' in resolved) {
                    this._applyGridFillData(doc.name, field.name, resolved, idx)
                    // Re-evaluate expr fields in each row after fill
                    const rows2 = this.values[doc.tableName] as any[]
                    if (rows2?.[idx]) {
                      const merged = { ...this.values, ...rows2[idx] }
                      const evaled = this._evaluateExprFields(merged)
                      const rowKeys = Object.keys(rows2[idx])
                      const rowUpdate: any = {}
                      for (const k of rowKeys) if (evaled[k] !== undefined) rowUpdate[k] = evaled[k]
                      const updated2 = [...rows2]
                      updated2[idx] = { ...rows2[idx], ...rowUpdate }
                      this.values = { ...this.values, [doc.tableName]: updated2 }
                      workingRows = updated2
                    }
                  }
                }
              }
            }
          } catch (e) {
            console.warn(`[GridSelectLoad] ${doc.name}.${field.name}:`, e)
          }
        }
      }
    }

    // ── Final pass: re-evaluate ALL expr fields for ALL rows ─────────────────
    // Intermediate per-field evaluations above run BEFORE all Select fields are
    // resolved. e.g. fabdetails=concat(fabname,colour,kdia,fdia) evaluates after
    // fabname resolves but colour is still a raw FK → shows '20S... 10000000...'.
    // This final pass runs after every Select field in every row is resolved,
    // so all option object labels are available → correct concat result.
    if (anyChanged) {
      for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
        const rows = this.values[doc.tableName] as any[]
        if (!rows?.length) continue
        const exprFields = doc.fields.filter(f => (f.exprMode === 'expr' && f.expression) || f.exprMode === 'amountinwords')
        if (!exprFields.length) continue
        let rowsChanged = false
        const finalRows = rows.map((row, rowIdx) => {
          const merged = { ...this.values, ...row }
          let updated = { ...row }
          // Multi-pass so chained exprs resolve correctly (e.g. grnqty→qty→qlqty)
          for (let pass = 0; pass < 4; pass++) {
            let passChanged = false
            for (const f of exprFields) {
              // randomNo / uuid / now / today: only for a new, empty cell — never on load
              if (f.expression && /\b(randomNo|uuid|now|today)\s*\(/.test(f.expression)) {
                const c0 = updated[f.name]
                if (c0 !== null && c0 !== undefined && c0 !== '') continue
              }
              // isCalculated=false: skip if user has modified this specific grid cell
              if (f.isCalculated === false) {
                const rowKey = `${doc.tableName}.${rowIdx}.${f.name}`
                if (this.userModifiedFields?.has(rowKey) || this.userModifiedFields?.has(f.name)) continue
                // Also skip if value already set and not being forced by a changed dependency
                const cur = updated[f.name]
                const hasVal = cur !== null && cur !== undefined && cur !== '' && cur !== 0
                if (hasVal) continue
              }
              try {
                const scope = { ...EXPR_BUILTINS, ...merged, ...updated }
                const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
                const vals = keys.map(k => scope[k])
                // eslint-disable-next-line no-new-func
                const result = new Function(...keys, `"use strict"; return (${f.expression})`)(...vals)
                if (result !== null && result !== undefined && result !== updated[f.name]) {
                  updated = { ...updated, [f.name]: result }
                  rowsChanged = true
                  passChanged = true
                }
              } catch { /* skip */ }
            }
            if (!passChanged) break
          }
          return updated
        })
        if (rowsChanged) {
          this.values = { ...this.values, [doc.tableName]: finalRows }
        }
      }
      this.notify()
    }
  }

  private _resolvingHiddenAS = false
  private async resolveHiddenAutoSelectFields() {
    if (this._resolvingHiddenAS) {
      await new Promise<void>(resolve => {
        const check = () => {
          if (!this._resolvingHiddenAS) resolve()
          else setTimeout(check, 20)
        }
        check()
      })
    }
    this._resolvingHiddenAS = true
    try {
    // Collect fields that are SQL-expr params so we can pre-resolve their dependencies
    const sqlExprParamNames = new Set(
      this.schema.documents.flatMap(d => d.fields)
        .filter(f => f.exprMode === 'sql' && f.sql?.sql?.trim())
        .flatMap(f => (f.sql?.params ?? []).filter((p: string) => typeof p === 'string'))
    )

    const hiddenSelects = this.schema.documents
      .filter(d => !d.asPopGrid)  // skip popgrid docs — they mount separately
      .flatMap(d => d.fields)
      .filter(f =>
        f.modeOfEntry === 'Select' &&
        f.selectMode === 'sql' &&
        f.sql?.sql?.trim() &&
        (
          // Hidden fields always resolved server-side.
          f.hidden ||
          // Visible autoSelect fields that are params of SQL-expr fields must also be
          // pre-resolved here — otherwise resolveSQLExprFields() fires before the
          // component auto-selects them, leaving the SQL expr with missing/zero params.
          (f.autoSelect && sqlExprParamNames.has(f.name)) ||
          // Non-autoSelect visible Select fields that are params of SQL-expr fields
          (!f.autoSelect && !f.hidden && sqlExprParamNames.has(f.name) && f.modeOfEntry === 'Select') ||
          // Fields from initialValues (report link params) — must resolve to full option
          // objects so _applyFillData populates Fill fields (buyer, sdesc, ordqty etc.).
          // These are NOT hidden and NOT sqlExprParams but still need server resolution.
          this._initialValueFields.has(f.name)
        )
      )


    // Build snapshot unwrapping option objects to FK value
    // Also includes appVars (username, login_company etc.) so SQL params like :username resolve
    const buildSnap = () => {
      const appVarsSnap = Object.fromEntries(
        Object.entries(this._appVarsRef?.current ?? {}).map(([k, v]) => [k, v])
      )
      const valuesSnap = Object.fromEntries(
        Object.entries(this.values).map(([k, v]) => {
          if (v === null || v === undefined) return [k, v]
          if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // For _initialValueFields: use label (the display/docid string) not .value (FK).
            // e.g. iono option = { value: ORDMASID_FK, label: 'CSS/26-27/E/01', docid: '...' }
            // styleno SQL uses  a.docid=:iono  → needs 'CSS/26-27/E/01', not the FK.
            // Using .label covers the case where the param name matches the display column.
            if (this._initialValueFields.has(k)) {
              return [k, v.label ?? v.value ?? null]
            }
            return [k, v.value ?? null]
          }
          return [k, v]
        })
      )
      // _linkParams are the raw initialValues strings (e.g. iono='CSS/26-27/E/01').
      // They are injected LAST so they always win over valuesSnap for _initialValueFields —
      // valuesSnap unwraps option objects to FK ids, but SQL params need the docid string.
      // appVars are the base; form values override; link params override everything.
      return { ...appVarsSnap, ...valuesSnap, ...this._linkParams }
    }

    const updates: FormValues = {}
    // Multi-pass resolution: fields with no params resolve first, then dependents.
    // Max 3 passes handles chains like company -> branch -> vouchertype.
    let remaining = [...hiddenSelects]
    for (let pass = 0; pass < 3 && remaining.length > 0; pass++) {
      const snapshot = buildSnap()
      // Inject already-resolved updates into snapshot for dependent fields.
      // For _initialValueFields: inject the label (display string) not .value (FK id)
      // so dependent SQL params like :iono in styleno's SQL get 'CSS/26-27/E/01' not the FK.
      for (const [k, v] of Object.entries(updates)) {
        if (v && typeof v === 'object' && 'value' in v) {
          snapshot[k] = this._initialValueFields.has(k)
            ? ((v as any).label ?? (v as any).value)
            : (v as any).value
        } else {
          snapshot[k] = v
        }
        // _linkParams always win for these fields — restore after updates injection
        if (this._linkParams[k] !== undefined) snapshot[k] = this._linkParams[k]
      }
      const stillPending: typeof hiddenSelects = []
      for (const f of remaining) {
        const cur = this.values[f.name]
        // If already a resolved option object — still apply fillData (in case it wasn't applied yet)
        if (cur && typeof cur === 'object' && 'value' in cur) {
          this._applyFillData(f.name, cur)
          continue
        }
        // If field has a raw value AND is isReference+exprMode:expr (e.g. login_company string),
        // we must resolve it to a full option object so fillData columns (COMPANYCODE etc.) populate.
        // Don't skip — fall through to query and match.
        const hasVal = cur !== null && cur !== undefined && cur !== ''
        // Skip non-expr fields that already have a value (they were explicitly set).
        // Exception: fields in _initialValueFields came from report link initialValues —
        // they have a plain-string value that must be resolved to a full option object
        // so _applyFillData can spread columns into Fill fields (buyer, sdesc, etc.).
        const needsResolution = f.isReference && (
          f.exprMode === 'expr' ||
          this._initialValueFields.has(f.name)
        )
        if (hasVal && !needsResolution) continue

        // Extract param names from this field's SQL
        const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
        // If any required param is missing in snapshot, defer to next pass
        const missingParam = sqlParamNames.some((p: string) => {
          if (_isOptP(f.sql.sql, p)) return false             // :param* — empty allowed
          const v = snapshot[p]
          return v === null || v === undefined || v === ''
        })
        if (missingParam) {
          stillPending.push(f)
          continue
        }

        try {
          // Build params and paramTypes from field schemas
          const allFields = this.schema.documents.flatMap(d => d.fields)
          const boundParams: Record<string, any> = {}
          const boundParamTypes: Record<string, string> = {}
          for (const p of sqlParamNames) {
            const srcField = allFields.find(f2 => f2.name === p)
            if (srcField?.fieldType) boundParamTypes[p] = srcField.fieldType
            let pVal = snapshot[p] ?? null
            // Convert ISO datetime to local date string for date fields
            if (typeof pVal === 'string' && pVal.includes('T') && pVal.includes('Z') &&
                (srcField?.fieldType === 'date' || p.toLowerCase().includes('date'))) {
              const d = new Date(pVal)
              pVal = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
            }
            boundParams[p] = pVal
          }

          const res = await queryData(this.appName, f.sql.sql.trim().replace(/;+$/, ''), boundParams, boundParamTypes, fieldSqlRef(this.schema?.name, f))
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []

          // Resolution strategy:
          //   - autoSelect:true visible field → always take the first row (mirrors useAutoSelect)
          //   - hidden field with 1 row → take it (implicit single-option autoSelect)
          //   - hidden field with current raw value → match by column value
          const curRaw = this.values[f.name]
          const curStr = curRaw != null ? String(curRaw).toLowerCase().trim() : null

          let matchRow: any = null
          // _initialValueFields: value came from report link params — always match by
          // curStr so the exact row is found even when there are multiple rows returned.
          if (this._initialValueFields.has(f.name) && curStr && rows.length > 0) {
            matchRow = rows.find((r: any) =>
              Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === curStr)
            ) ?? null
          } else if (!f.hidden && rows.length >= 1 && (f.autoSelect || sqlExprParamNames.has(f.name))) {
            // Visible field that is autoSelect OR a param of any SQL-expr field.
            // If it has exprMode:'expr' it already has a value from _initNew (e.g. login_company).
            // Match against that value; only fall back to first row if no match found.
            const findCur = () => rows.find((r: any) =>
              Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === curStr))
            if (f.exprMode === 'expr' && curStr) {
              matchRow = findCur() ?? rows[0]
            } else if (curStr) {
              matchRow = findCur() ?? null
            } else if (rows.length === 1) {
              // Same rule as useAutoSelect: pick automatically only when there is ONE option.
              matchRow = rows[0]
            } else {
              // Several options and no value: the user must choose. (Previously rows[0] was
              // taken, so e.g. fprmd Process / Party showed the first option on a new form
              // just because they are parameters of SQL-expression fields.)
              matchRow = null
            }
          } else if (f.autoSelect && rows.length === 1) {
            // Hidden autoSelect: only auto-pick when exactly 1 option
            matchRow = rows[0]
          } else if (rows.length === 1) {
            matchRow = rows[0]
          } else if (curStr && rows.length > 1) {
            // Find the row whose any column matches the current raw value
            matchRow = rows.find((r: any) =>
              Object.values(r).some((v: any) => String(v ?? '').toLowerCase().trim() === curStr)
            ) ?? null
          }

          if (matchRow) {
            const row = matchRow
            const cols = Object.keys(row)
            const srcField = f.sql?.sourceField?.toLowerCase() ?? ''
            const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
            const labelCol = optLabelCol(f, cols, valueCol)
            const option: any = {
              value: row[valueCol],
              label: String(row[labelCol] ?? row[valueCol] ?? ''),
            }
            for (const c of cols) option[c] = row[c]

            updates[f.name] = option
            if (this._initialValueFields.has(f.name)) {
              // Use setFieldValue for _initialValueFields so:
              // 1. makeCaseInsensitive wraps option → consistent object in OnFieldValueChange
              // 2. _applyFillData runs → fill fields populated
              // 3. fireFieldEvent fires → OnFieldValueChange once via normal path
              // 4. fieldOptions stored
              // Bypass the early-exit FK equality check by temporarily clearing the value
              this.values = { ...this.values, [f.name]: null }
              this.setFieldValue(f.name, option)
            } else {
              // Non-initialValue fields: direct assignment for speed (no action needed)
              this.values = { ...this.values, [f.name]: option }
              this._applyFillData(f.name, option)
            }
          }
        } catch (e) {
          console.warn(`[HiddenAutoSelect] ${f.name} error:`, e)
        }
      } // end for f of remaining
      remaining = stillPending
    } // end pass loop

    if (Object.keys(updates).length) {
      this.values = { ...this.values, ...updates }
      // Populate fieldOptions for each resolved field so that resolveSQLExprFields
      // and useFieldOptions (for dependent fields like branch) can find FK ids.
      for (const [name, val] of Object.entries(updates)) {
        if (val && typeof val === 'object' && 'value' in val) {
          // Store as a single-item options array — enough for resolveToFK lookup
          if (!this.fieldOptions[name] || !this.fieldOptions[name].length) {
            this.fieldOptions = { ...this.fieldOptions, [name]: [val] }
          }
        }
      }
      // Apply fillData for each resolved field (e.g. ccode ← company.COMPANYCODE)
      // Skip _initialValueFields — already handled in the pass loop above (calling
      // _applyFillData there a second time would double-fire OnFieldValueChange).
      for (const [name, val] of Object.entries(updates)) {
        if (this._initialValueFields.has(name)) continue
        this._applyFillData(name, val)
      }
      this.notify()
      // Fire valueChange for each auto-selected field so dependent SQL expr
      // fields (e.g. voucher_prefix params include 'company') get re-evaluated
      // Skip _initialValueFields — already fired in the pass loop, firing again
      // causes double OnFieldValueChange and double-proxied option objects.
      // Await ALL actions before the final expr pass so Calculation fields
      // (e.g. fabname=concat(counts,fablist,...)) see fully-resolved labels.
      const vcActions: Promise<boolean>[] = []
      for (const name of Object.keys(updates)) {
        if (this._initialValueFields.has(name)) continue
        vcActions.push(this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, name))
      }
      await Promise.all(vcActions)

      // ── Final silent re-evaluation of header expr/Calculation fields ─────────
      // After ALL reference fields are resolved (counts, fablist, contentlist etc.),
      // re-evaluate every header exprMode:'expr' field (e.g. fabname = concat(counts,...))
      // so it sees the fully-resolved labels instead of raw IDs.
      // This runs AFTER all OnFieldValueChange events so it is the last write,
      // and fires NO additional events — purely a value correction pass.
      const headerExprFields = this.schema.documents
        .filter((d: any) => !d.asGrid && !d.asPopGrid)
        .flatMap((d: any) => d.fields ?? [])
        .filter((f: any) => (f.exprMode === 'expr' && f.expression || f.exprMode === 'amountinwords') && f.name)
      if (headerExprFields.length) {
        // Build unwrapped scope: reference fields resolved to their label string
        const exprScope: Record<string, any> = {}
        for (const [k, v] of Object.entries(this.values)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            exprScope[k] = (v as any).label ?? (v as any).value ?? v
          } else {
            exprScope[k] = v
          }
        }
        let exprChanged = false
        const exprUpdates: Record<string, any> = {}
        for (const f of headerExprFields) {
          try {
            const scope = { ...EXPR_BUILTINS, ...exprScope, ...exprUpdates }
            const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
            const vals = keys.map(k => scope[k])
            // eslint-disable-next-line no-new-func
            let result = new Function(...keys, `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`)(...vals)
            // numeric field → its own decimals, like every other expression path (float sums: 363.99999999999994)
            if (f.fieldType === 'numeric' && typeof result === 'number' && Number.isFinite(result))
              result = roundHalf(result, f.fieldDecimal ?? 2)
            if (result !== undefined && result !== null) {
              exprUpdates[f.name] = result
              exprScope[f.name]   = result
              exprChanged = true
            }
          } catch { /* skip */ }
        }
        if (exprChanged) {
          this.values = { ...this.values, ...exprUpdates }
          this.notify()
        }
      }
    }

    // ── Resolve hidden Select fields in GRID rows ─────────────────────────────
    // Header resolution above handles this.values (header fields).
    // Grid rows are stored as this.values[tableName][] — each row needs per-row resolution.
    const gridDocs = this.schema.documents.filter(d => d.asGrid)
    for (const doc of gridDocs) {
      const hiddenGridSelects = doc.fields.filter(f =>
        f.modeOfEntry === 'Select' && f.selectMode === 'sql' &&
        f.sql?.sql?.trim() && f.hidden
      )
      if (!hiddenGridSelects.length) continue

      const rows: any[] = this.values[doc.tableName] ?? []
      if (!rows.length) continue

      const allFields = this.schema.documents.flatMap(d => d.fields)
      let rowsChanged = false

      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri]
        const rowUpdates: Record<string, any> = {}

        for (const f of hiddenGridSelects) {
          // Skip if already resolved
          const cur = row[f.name]
          if (cur && typeof cur === 'object' && 'value' in cur) continue
          if (cur !== null && cur !== undefined && cur !== '') continue  // already has value

          // Build params from the row + header values
          const sqlParamNames = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
          const merged = { ...this.values, ...row }
          const boundParams: Record<string, any> = {}
          const boundParamTypes: Record<string, string> = {}
          let missingParam = false
          for (const p of sqlParamNames) {
            const v = merged[p]
            if (v === null || v === undefined || v === '') {
              if (_isOptP(f.sql.sql, p)) { boundParams[p] = null; continue }   // :param* — empty allowed
              missingParam = true; break
            }
            boundParams[p] = typeof v === 'object' && 'value' in v ? v.value : v
            const srcField = allFields.find(f2 => f2.name === p)
            if (srcField?.fieldType) boundParamTypes[p] = srcField.fieldType
          }
          if (missingParam) continue

          try {
            const res = await queryData(this.appName, f.sql.sql.trim().replace(/;+$/, ''), boundParams, boundParamTypes, fieldSqlRef(this.schema?.name, f))
            const qrows: any[] = res.data?.rows ?? []
            if (!qrows.length) continue

            const matchRow = qrows.length === 1 ? qrows[0] : qrows[0]  // take first
            const cols = Object.keys(matchRow)
            const srcField = f.sql?.sourceField?.toLowerCase() ?? ''
            const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
            const labelCol = optLabelCol(f, cols, valueCol)
            const option: any = { value: matchRow[valueCol], label: String(matchRow[labelCol] ?? matchRow[valueCol] ?? '') }
            for (const c of cols) option[c] = matchRow[c]
            rowUpdates[f.name] = option
          } catch (e) {
            console.warn(`[HiddenGridSelect] ${doc.name}[${ri}].${f.name} error:`, e)
          }
        }

        if (Object.keys(rowUpdates).length) {
          rows[ri] = { ...row, ...rowUpdates }
          rowsChanged = true
        }
      }

      if (rowsChanged) {
        this.values = { ...this.values, [doc.tableName]: [...rows] }
        this.notify()
      }
    }
    } finally {
      this._resolvingHiddenAS = false
    }
  }

  /** Re-run hidden auto-select resolution if a previously-missing SQL :param has
   *  since been filled (e.g. a Fill field like branchid). Idempotent: skips fields
   *  already resolved, and only queries when an unresolved hidden select now has
   *  all its params satisfied. Called from setFieldValue after fills propagate. */
  private _maybeResolveHiddenAutoSelect() {
    if (this._resolvingHiddenAS) return
    const candidates = this.schema.documents
      .flatMap(d => d.fields)
      .filter(f => f.modeOfEntry === 'Select' && f.selectMode === 'sql' && f.sql?.sql?.trim() && f.hidden)
    const ready = candidates.some(f => {
      const cur = this.values[f.name]
      if (cur && typeof cur === 'object' && 'value' in cur) return false  // already resolved
      const params = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
      if (!params.length) return false   // no-param fields handled at init
      return params.every((p: string) => {
        const v = this.values[p]
        const pv = (v && typeof v === 'object' && 'value' in v) ? (v as any).value : v
        return pv !== null && pv !== undefined && pv !== ''
      })
    })
    if (ready) void this.resolveHiddenAutoSelectFields()
  }

  // ── newForm ───────────────────────────────────────────────────────────────
  async newForm(extra: FormValues = {}) {
    this.newFormCount++
    this.formLoadCount++
    this._lastValueChangeFired = {}
    this._fieldEventSerial = {}
    this.fieldValidationErrors = {}
    // Always reset readonly + status + toolbar buttons on new form.
    // Prevents approved/locked state from a previous record bleeding into new form.
    this.readonly     = false
    this.status       = {}
    this.enableSave   = this.schema.buttons?.showSave   ?? true
    this.enableDelete = this.schema.buttons?.showDelete ?? true
    this._lastInitFired = {}
    this._autoOpenSignal = null   // clear any pending autoOpen from previous session
    this._printRequest = null     // clear stale print request
    this._initialValueFields = new Set()
    this._linkParams = {}
    this.fieldData = {}
    this.attachments = []
    // Reset hidden auto-select guard — a prior session may have left it stuck true
    // (e.g. if resolveHiddenAutoSelectFields was running during save). Without this
    // reset, the guard causes the new form to skip company/branch resolution → shows "ALL".
    this._resolvingHiddenAS = false
    // Cancel any pending debounced SQL expr resolution from a previous interaction
    if (this._sqlExprTimer) { clearTimeout(this._sqlExprTimer); this._sqlExprTimer = null }
    this._sqlExprParamCache = {}
    this._svrValues = {}
    this._autoGenPrefixCache = {}
    // Pre-fetch noofrecords for all tables that have SVR param fields
    // so expr fields (exprMode:'expr') can use toNum(noofrecords) immediately in _initNew
    await this._prefetchSvrValues()
    this._initNew(extra)
    this.notify()
    // Scheme actions always run; form/field events run when script is present
    void this.runSchemeActions(ACTION_EVENT.OnFormInit)
    await this.fireEvent('onUserFormInit')
    void this.runSchemeActions(ACTION_EVENT.OnFormOpen)
    await this.fireEvent('onUserFormNewRecord')
    // Re-fire OnFieldInit for all visible header (non-grid) fields. SmartField
    // components mount and fire their own OnFieldInit once on mount via a
    // [] dependency useEffect — but that may happen during the FormService
    // constructor's transient _initNew() seed state, BEFORE this newForm()
    // call's _initNew() reset wipes fieldOverrides/fieldOptions clean. Any
    // setStyle/setReadonly/setHidden/setOption made by that premature init
    // run is lost, and the 200ms init-dedup guard in fireFieldEvent prevents
    // the field's own mount effect from naturally re-firing. Explicitly
    // re-running OnFieldInit here (bypassing the dedup guard) ensures scripts
    // like `partyledger.setStyle(...)` apply to the actual, settled form state.
    for (const doc of this.schema.documents.filter(d => !d.asGrid)) {
      for (const f of doc.fields) {
        if (!f.name || f.name === 'recid' || f.hidden) continue
        const initKey = f.name
        delete this._lastInitFired[initKey]   // bypass dedup so this fire is guaranteed
        this.fireFieldEvent(f.name, 'init')
      }
    }
    // 1. Resolve hidden auto-select fields first (e.g. company = single-row lookup)
    //    so their values are available as params for SQL expr fields below.
    // force=true: bypass the _resolvingHiddenAS guard — a background call from
    // _maybeResolveHiddenAutoSelect may have grabbed the lock during _prefetchSvrValues.
    await this.resolveHiddenAutoSelectFields()
    // 1b. The same for reference cells a link map wrote into a grid — the header
    //     fields above are their SQL params, so this has to follow them.
    await this.resolveLinkGridFields()
    // 2. SQL expr fields (e.g. voucher_prefix = getprefix(...)) MUST resolve before
    //    AutoGenerate — which depends on those values as its sourceColumn/seqColumn.
    await this.resolveSQLExprFields()
    // 3. AutoGenerate last — needs voucher_prefix/voucher_seq from step 2.
    await this.resolveAutoGenerateFields()
    // 3b. Fire OnFieldValueChange for Input/Fill/numeric extra fields passed via
    //     initialValues that are NOT isReference Select fields (those are already
    //     fired by resolveHiddenAutoSelectFields via _initialValueFields).
    //     e.g. Budget Yarn: docid (text), iono (label string), styleno (label string)
    //     passed as initialValues — their OnFieldValueChange actions (e.g. dc2.fillData)
    //     must fire so dependent fill fields and grid population work correctly.
    if (Object.keys(extra).length > 0) {
      // Fire OnFieldValueChange for Input/Fill extra fields so dependent actions
      // (e.g. dc2.fillData, runQuery) execute after initialValues are applied.
      // _initialValueFields (isReference Select) are already fired by resolveHiddenAutoSelectFields.
      // All other non-empty extra fields fire here — even without a detected action,
      // because they may drive expr fields or SVR-dependent selects.
      const allSchemaFields = this.schema.documents.flatMap((d: any) => d.fields ?? [])
      const firedNames = new Set<string>()
      const actions = this.schema.action ?? []
      for (const [k, v] of Object.entries(extra)) {
        if (v === null || v === undefined || v === '') continue
        if (this._initialValueFields.has(k)) continue
        const hasAction = actions.some((a: any) =>
          a.event === ACTION_EVENT.OnFieldValueChange &&
          a.targetField === k &&
          (a.code?.trim() ||
           (Array.isArray(a.commands) && a.commands.some((c: any) => c.expression?.trim() || c.code?.trim())))
        )
        if (!hasAction) continue
        if (firedNames.has(k)) continue
        firedNames.add(k)
        void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, k, undefined, { __noSerialCheck: true })
      }
      // Also fire for any Fill fields whose fillSource was in extra
      // (Fill fields set by _applyFillData already fire OnFieldValueChange,
      //  but only if the fill block ran — if iono wasn't in _initialValueFields,
      //  its fill targets need an explicit fire here too)
      for (const f of allSchemaFields) {
        if (f.modeOfEntry !== 'Fill' || !f.fillSource || !f.name) continue
        if (!(f.fillSource in extra)) continue
        if (firedNames.has(f.name)) continue
        const hasFillTargetAction = this.schema.action?.some((a: any) =>
          a.event === ACTION_EVENT.OnFieldValueChange &&
          a.targetField === f.name &&
          (a.code?.trim() ||
           (Array.isArray(a.commands) && a.commands.some((c: any) => c.expression?.trim() || c.code?.trim())))
        ) ?? false
        if (!hasFillTargetAction) continue
        firedNames.add(f.name)
        void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, f.name, undefined, { __noSerialCheck: true })
      }
    }
    // 4. Fire API calls for OnFormInit and OnFormOpen (after field values are settled)
    await this._runApiCalls(ACTION_EVENT.OnFormInit)
    await this._runApiCalls(ACTION_EVENT.OnFormOpen)
  }

  // ── setFieldValue ─────────────────────────────────────────────────────────
  /**
   * Called by field components on every change. Also:
   *   1. Applies fillData propagation (option object column spreading).
   *   2. Re-evaluates saveCtrl so badges update reactively.
   */
  // ── Field change subscriptions ──────────────────────────────────────────────
  // Components (e.g. GridDocumentView) can subscribe to explicit user field
  // changes via onFieldChange(callback). Unlike watching ctx.values (which fires
  // on every render), this fires ONLY when setFieldValue is called by user action.
  // oldValue is the value before this change — this.values already holds the new
  // value when callbacks run, so subscribers must not read the old one from there.
  private _fieldChangeCallbacks: Array<(name: string, value: any, oldValue: any) => void> = []

  onFieldChange(cb: (name: string, value: any, oldValue: any) => void): () => void {
    this._fieldChangeCallbacks.push(cb)
    return () => {
      this._fieldChangeCallbacks = this._fieldChangeCallbacks.filter(f => f !== cb)
    }
  }

  // ── Grid row change subscriptions ────────────────────────────────────────────
  // Notifies when any grid's rows change (e.g. dc2 gets rows filled).
  // GridDocumentView uses this to re-check autoShow fills when dependent params change.
  private _gridRowCallbacks: Array<(tableName: string, rows: any[]) => void> = []

  onGridRowsChange(cb: (tableName: string, rows: any[]) => void): () => void {
    this._gridRowCallbacks.push(cb)
    return () => {
      this._gridRowCallbacks = this._gridRowCallbacks.filter(f => f !== cb)
    }
  }

  setFieldValue(name: string, value: any) {
    // Capture old value before any mutation for oldValue in OnFieldValueChange scripts
    const oldValue = this.values[name]


    // Early exit: if the user re-selects the same option from a Select field,
    // skip the update entirely — no re-renders, no SQL expr re-runs, no debounce.
    // Compare by FK value (.value property) for option objects, direct equality for primitives.
    const current = this.values[name]
    if (value !== null && value !== undefined && current !== null && current !== undefined) {
      const newFk = (value && typeof value === 'object' && 'value' in value) ? value.value : value
      const curFk = (current && typeof current === 'object' && 'value' in current) ? current.value : current
      if (newFk !== undefined && curFk !== undefined && String(newFk) === String(curFk)) return
    }

    // Wrap option objects (from Select fields) in a case-insensitive proxy so
    // scripts can access columns as parent.value["GRPNAME"] or parent.value["grpname"]
    // or even approximate names like parent.value["GROUPGRPNAME"] (partial match)
    const storedValue = (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value)
      ? makeCaseInsensitive(value)
      : value
    // Track user-initiated changes to expr fields so _evaluateExprFields won't overwrite them.
    // If the field has exprMode=expr, readonly=false, and is not a Fill field, mark as user-overridden.
    const fieldSchema = this.schema.documents.flatMap(d => d.fields).find(f => f.name === name)
    if (fieldSchema?.exprMode === 'expr' && !fieldSchema.readonly && fieldSchema.modeOfEntry !== 'Fill') {
      this.userOverriddenFields.add(name)
    }
    const merged = { ...this.values, [name]: storedValue }
    // Snapshot expr field values BEFORE evaluation to detect changes
    const exprFieldNames = this.schema.documents.flatMap(d => d.fields)
      .filter(f => (f.exprMode === 'expr' && f.expression) || f.exprMode === 'amountinwords')
      .map(f => f.name)
    const beforeExpr: Record<string, any> = {}
    for (const n of exprFieldNames) beforeExpr[n] = this.values[n]

    // Re-evaluate all expr fields so xp-dependents (hamt=hqty*hrate) update,
    // and expr-based deps of AutoGenerate (prefix='PO/2025/') stay current.
    // Skip entirely during openForm — server values are authoritative and must not
    // be overwritten by expressions like today(), login_company, 'Service' etc.
    const evaluated = this._isOpenForm
      ? { ...merged }
      : this._evaluateExprFields(merged)

    // Preserve SQL-expr field values — they are owned by resolveSQLExprFields
    // and must never be overwritten by a synchronous setFieldValue call.
    // Without this, a cascading autoSelect (e.g. branch loading after companyname)
    // can replace this.values before the async SQL result is applied, losing the result.
    const sqlExprNames = new Set(
      this.schema.documents.flatMap(d => d.fields)
        .filter(f => f.exprMode === 'sql')
        .map(f => f.name)
    )
    // SQL-expr fields are owned exclusively by resolveSQLExprFields.
    // Carry forward their current value only when it is non-null/non-empty —
    // if null, allow setFieldValue to pass through so async results can still write.
    // This prevents a race where setFieldValue locks in null before the async result arrives.
    for (const n of sqlExprNames) {
      const cur = this.values[n]
      const hasValue = cur !== null && cur !== undefined && cur !== ''
      if (hasValue) {
        evaluated[n] = cur
      }
      // else: leave evaluated[n] as-is (the merged value) — async result will write through
    }

    // During openForm, also preserve all exprMode:'expr' Input field values — server
    // values win over expressions like today(), login_company, 'Service' etc.
    if (this._isOpenForm) {
      const exprInputNames = new Set(
        this.schema.documents.flatMap(d => d.fields)
          .filter(f => f.exprMode === 'expr' && f.expression &&
            f.modeOfEntry !== 'Fill' && f.modeOfEntry !== 'AutoGenerate')
          .map(f => f.name)
      )
      for (const n of exprInputNames) {
        if (this.values[n] !== null && this.values[n] !== undefined) {
          evaluated[n] = this.values[n]
        }
      }
    }

    this.values = evaluated
    // Same rule as setGridRows: changes made while a record is opening, or on a read-only
    // form (form.setReadonly / OnDataLoad scripts, SQL/option resolution) are not user edits
    if (!this._isOpenForm && !this.readonly) this.modified = true

    // Notify field change subscribers (e.g. GridDocumentView for param-dependent options).
    // Only fire when NOT in openForm — subscribers should only react to user-initiated changes.
    if (!this._isOpenForm && this._fieldChangeCallbacks.length > 0) {
      for (const cb of this._fieldChangeCallbacks) {
        try { cb(name, value, oldValue) } catch {}
      }
    }

    // ── During openForm: if a resolved option object is set for a pending Select field,
    // remove it from pendingSelectValues so resolvePendingSelectValues won't overwrite it.
    if (this._isOpenForm && value !== null && value !== undefined && typeof value === 'object' && 'value' in value) {
      if (this.pendingSelectValues[name] !== undefined) {
        const next = { ...this.pendingSelectValues }
        delete next[name]
        this.pendingSelectValues = next
      }
    }

    // ── Clear SVR-dependent Select fields when their param field changes ──────
    // When a Select field (e.g. nbuyername) changes, any other Select field that
    // lists this field as an SVR param (e.g. iono depends on nbuyername) should
    // have its value and cached options cleared — otherwise the stale datasource
    // from the previous selection remains visible in the dropdown.
    // Not when the selection itself did not change — only got RESOLVED: an expression or a
    // default puts the label/id in first ('GENERAL') and the option object
    // ({value: 10000000002218, label: 'GENERAL'}) replaces it once the list loads. Clearing
    // then wiped a dependent that was already correctly picked (Accessories Opening Stock:
    // Styleno ← :iono1 auto-selected GENERAL, then cleared to "— Select —" for good).
    const _isOpt = (v: any) => v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v) && 'value' in v
    const _sameSelection = (() => {
      if (oldValue === null || oldValue === undefined || oldValue === '') return false
      if (_isOpt(oldValue) && _isOpt(value)) return String(oldValue.value) === String(value.value)   // two options: by id
      const prim = _isOpt(oldValue) ? value : oldValue, opt = _isOpt(oldValue) ? oldValue : value
      if (!_isOpt(opt)) return String(prim) === String(opt)
      const p = String(prim)
      return p === String(opt.value ?? '') || p === String(opt.label ?? '')                   // text → its option
    })()
    if (!this._isOpenForm && value !== null && value !== undefined && !_sameSelection) {
      const allFields = this.schema.documents
        .filter((d: any) => !d.asGrid)
        .flatMap((d: any) => d.fields ?? [])
      for (const f of allFields) {
        if (f.name === name) continue
        if (f.modeOfEntry !== 'Select' && f.modeOfEntry !== 'Input') continue
        const hasSvrDep = (f.sql?.params ?? []).includes(name) ||
          (f.relations ?? []).some((r: any) => r.mapField === name && r.type === 'svr')
        if (hasSvrDep) {
          // Clear value and cached options for this dependent field
          this.values = { ...this.values, [f.name]: null }
          if (this.fieldOptions[f.name]) {
            this.fieldOptions = { ...this.fieldOptions, [f.name]: [] }
          }
        }
      }
    }

    // Snapshot expr values before fill so we can detect fill-driven expr changes below
    const beforeFillExpr: Record<string, any> = {}
    for (const n of exprFieldNames) beforeFillExpr[n] = this.values[n]

    this._applyFillData(name, value)

    // Clear field-level Fill targets when source is cleared (null/empty).
    // e.g. natofpay cleared → pertrans, perannum, valtype should reset to 0/null.
    // (schema.fillData path is handled inside _applyFillData above;
    //  field-level modeOfEntry:'Fill' targets need separate handling here.)
    if (!this._isOpenForm && (value === null || value === undefined || value === '')) {
      const allHeaderFields = this.schema.documents
        .filter((d: any) => !d.asGrid)
        .flatMap((d: any) => d.fields ?? [])
      const fillTargets = allHeaderFields.filter(
        (f: any) => f.modeOfEntry === 'Fill' && f.fillSource === name
      )
      if (fillTargets.length) {
        const clearUpdates: FormValues = {}
        for (const f of fillTargets) {
          const clearVal = (f as any).fieldType === 'numeric' ? 0 : null
          clearUpdates[(f as any).name] = clearVal
        }
        this.values = { ...this.values, ...clearUpdates }
        this.values = this._evaluateExprFields(this.values)
      }
    }
    // A fill may have just satisfied a hidden auto-select's :param (e.g. branchid)
    // that was missing at form init — resolve it now.
    this._maybeResolveHiddenAutoSelect()
    this.setSaveControl(this.evalSaveCtrl())

    // Collect header expr fields whose value changed (pre-fill pass already done above
    // via evaluated vs beforeExpr; now also re-run post-fill so Fill-dependent exprs
    // like etds — which depends on vtds/tdscat filled from partyledger — get correct values).
    const changedExprFields: string[] = []

    // Pre-fill changes: expr fields that changed when the directly-edited field changed
    for (const n of exprFieldNames) {
      if (evaluated[n] !== beforeExpr[n] && evaluated[n] !== undefined) {
        // __noSerialCheck: expr fields fire due to reactive recalculation, not rapid
        // user typing — stale-response guard doesn't apply here (same as grid path).
        void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, n, undefined, { __noSerialCheck: true })
        changedExprFields.push(n)
      }
    }

    // Post-fill changes: expr fields that changed because _applyFillData updated
    // fill targets (vtds, tdscat) which in turn re-evaluated dependent exprs (etds).
    // _applyFillData already calls _evaluateExprFields internally, so this.values
    // already reflects the post-fill expr values — just compare to beforeFillExpr.
    for (const n of exprFieldNames) {
      if (this.values[n] !== beforeFillExpr[n] && this.values[n] !== undefined) {
        if (!changedExprFields.includes(n)) changedExprFields.push(n)
      }
    }

    // Re-apply cross-dc grid row exprs that reference the changed header field.
    // e.g. qty = hqty — when hqty changes, update qty in all grid rows
    // where qty still equals the previous hqty (i.e. user hasn't manually overridden it).
    //
    // NOTE: Also check substring match (not just \bname\b word boundary) so that
    // changing 'tds' triggers re-eval of expressions containing 'etds' and 'tdsyn'
    // where the word-boundary regex \btds\b would NOT match (e.g. etds, tdsyn).
    const substringMatchDocs: string[] = []
    for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
      const crossDcFields = doc.fields.filter(f =>
        f.exprMode === 'expr' && f.expression &&
        new RegExp(`\\b${name}\\b`).test(f.expression)
      )
      // Substring check: catches 'tds' inside 'etds'/'tdsyn' etc.
      const substringFields = !crossDcFields.length ? doc.fields.filter(f =>
        f.exprMode === 'expr' && f.expression &&
        f.expression.includes(name) &&
        !new RegExp(`\\b${name}\\b`).test(f.expression)
      ) : []
      if (substringFields.length) {
        substringMatchDocs.push(doc.tableName)
        continue
      }
      if (!crossDcFields.length) continue
      const rows: any[] = this.values[doc.tableName] ?? []
      if (!rows.length) continue
      // Build DC proxies so cross-DC expressions like dc2.sumWhere(...) resolve correctly
      const dcProxies: Record<string, any> = {}
      for (const d of this.schema.documents) {
        dcProxies[d.name] = this.buildDCProxy(d.name)
      }
      const updatedRows = rows.map(row => {
        let updated = { ...row }
        for (const f of crossDcFields) {
          try {
            // Unwrap header Select fields {value,label} → label for expressions
            const _unwrappedValues: Record<string, any> = {}
            for (const [k, v] of Object.entries(this.values)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
                _unwrappedValues[k]       = (v as any).label ?? (v as any).value ?? v
                _unwrappedValues[`_${k}`] = (v as any).value ?? v
              } else {
                _unwrappedValues[k] = v
              }
            }
            // Unwrap updated row values too
            const _unwrappedRow: Record<string, any> = {}
            for (const [k, v] of Object.entries(updated)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
                _unwrappedRow[k]       = (v as any).label ?? (v as any).value ?? v
                _unwrappedRow[`_${k}`] = (v as any).value ?? v
              } else {
                _unwrappedRow[k] = v
              }
            }
            const scope = { ...EXPR_BUILTINS, ...dcProxies, ..._unwrappedValues, ..._unwrappedRow }
            const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
            const vals = keys.map(k => scope[k])
            // eslint-disable-next-line no-new-func
            const result = new Function(...keys, `"use strict"; return (${f.expression})`)(...vals)
            if (result !== null && result !== undefined) {
              updated = {
                ...updated,
                [f.name]: f.fieldType === 'numeric' && typeof result === 'number'
                  ? roundHalf(result, f.fieldDecimal ?? 2)
                  : result,
              }
            }
          } catch { }
        }
        return updated
      })
      // After cross-dc fields (e.g. qty=hqty) are updated, re-run ALL expr fields
      // in each row so chained expressions (e.g. amount=qty*rate) also recalculate.
      // SKIP sumWhere/sumWhereTill expressions — these need sibling-row context and
      // are already evaluated correctly by FieldComponents (sgApplyRowExpressions).
      const fullyUpdatedRows = updatedRows.map(row => {
        let r = { ...row }
        for (const f of doc.fields.filter(x => x.exprMode === 'expr' && x.expression && x.readonly && !/sumWhere/i.test(x.expression))) {
          try {
            // Unwrap header Select fields for expression scope
            const _fuvHeader: Record<string, any> = {}
            for (const [k, v] of Object.entries(this.values)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
                _fuvHeader[k]       = (v as any).label ?? (v as any).value ?? v
                _fuvHeader[`_${k}`] = (v as any).value ?? v
              } else { _fuvHeader[k] = v }
            }
            const _fuvRow: Record<string, any> = {}
            for (const [k, v] of Object.entries(r)) {
              if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
                _fuvRow[k]       = (v as any).label ?? (v as any).value ?? v
                _fuvRow[`_${k}`] = (v as any).value ?? v
              } else { _fuvRow[k] = v }
            }
            const scope = { ...EXPR_BUILTINS, ...dcProxies, ..._fuvHeader, ..._fuvRow }
            const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
            const vals = keys.map(k => scope[k])
            // eslint-disable-next-line no-new-func
            const result = new Function(...keys, `"use strict"; return (${f.expression})`)(...vals)
            if (result !== null && result !== undefined) {
              r = {
                ...r,
                [f.name]: f.fieldType === 'numeric' && typeof result === 'number'
                  ? roundHalf(result, f.fieldDecimal ?? 2)
                  : result,
              }
            }
          } catch { }
        }
        return r
      })
      this.values = { ...this.values, [doc.tableName]: fullyUpdatedRows }
      this._applyGridAggregates(doc.tableName, fullyUpdatedRows)
    }

    // For grid docs where the changed header field appears as a substring inside
    // expr field names (e.g. 'tds' inside 'etds'/'tdsyn') — the \b word-boundary
    // regex above won't catch these. Force a full setGridRows re-eval so that
    // expressions like `tdsyn == true && etds == true ? amount : 0` update
    // correctly when the header 'tds' field is toggled.
    // Also include any grid docs whose expr fields cross-reference the updated docs
    // (e.g. dc4.assvalue = dc2.sumWhere(...) — needs re-eval after dc2 updates).
    if (substringMatchDocs.length) {
      // Add docs that cross-reference the substring-matched docs (e.g. dc4 refs dc2)
      const updatedDocNames = this.schema.documents
        .filter(d => substringMatchDocs.includes(d.tableName))
        .map(d => d.name)
      for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid && !substringMatchDocs.includes(d.tableName))) {
        const hasCrossRef = doc.fields.some(f =>
          f.exprMode === 'expr' && f.expression &&
          updatedDocNames.some(dcName => f.expression!.includes(dcName))
        )
        if (hasCrossRef) substringMatchDocs.push(doc.tableName)
      }
      // Sort: docs referenced by others first (topological — simple 2-pass suffices
      // for the common case of dc2 → dc4 dependency chain).
      const sortedDocs = [...substringMatchDocs].sort((a, b) => {
        const aName = this.schema.documents.find(d => d.tableName === a)?.name ?? ''
        // b depends on a → a first
        const bRefsA = this.schema.documents
          .find(d => d.tableName === b)?.fields
          .some(f => f.exprMode === 'expr' && f.expression?.includes(aName)) ?? false
        return bRefsA ? -1 : 1
      })
      for (const tableName of sortedDocs) {
        const existingRows: any[] = this.values[tableName] ?? []
        if (existingRows.length) this.setGridRows(tableName, existingRows)
      }
    }

    // For each header expr field that changed value (e.g. etds recalculated because
    // vtds/tdscat changed), run the same cross-DC grid re-eval as if that expr field
    // itself was directly edited. This ensures grid rows referencing etds
    // (etdsassval, assvalue, tdsamt) re-evaluate with the new etds value.
    for (const changedExprName of changedExprFields) {
      if (changedExprName === name) continue  // already handled by the main loop above
      for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
        const refsExprField = doc.fields.filter(f =>
          f.exprMode === 'expr' && f.expression &&
          new RegExp(`\\b${changedExprName}\\b`).test(f.expression)
        )
        if (!refsExprField.length) continue
        const existingRows: any[] = this.values[doc.tableName] ?? []
        if (existingRows.length) this.setGridRows(doc.tableName, existingRows)
      }
    }

    // SQL expr fields (e.g. voucher_prefix = getprefix(...)) — debounced so that
    // rapid sequential field resolutions (company→branch→vouchertype all resolving
    // within ~80ms) coalesce into a single getprefix() call.
    // Skip during openForm — server values are authoritative; no re-resolution needed.
    if (!this._isOpenForm) this._debouncedResolveSQLExpr()
    // Grid SQL-calculated fields that also use this HEADER field as a :param (e.g. dc4 lycraper
    // ← :parlycra + row params) — resolveSQLExprFields skips them (no row context), and the grid
    // only re-runs them when a cell of that row changes. Re-run them per row now.
    if (!this._isOpenForm) this._debouncedGridSqlForHeader(name)

    // AutoGenerate whose sourceColumn/seqColumn is an exprMode:'expr' field won't be
    // caught by resolveSQLExprFields (sql-expr only). Detect when such a column's
    // evaluated value changed and trigger resolveAutoGenerateFields directly.
    if (!this._isOpenForm) {
      const allFields      = this.schema.documents.flatMap(d => d.fields)
      const autoFields     = allFields.filter(f => f.modeOfEntry === 'AutoGenerate')
      const exprSrcChanged = autoFields
        .flatMap(f => [f.sourceColumn, f.seqColumn].filter(Boolean) as string[])
        .filter(col => {
          const sf = allFields.find(x => x.name === col)
          if (sf?.exprMode !== 'expr') return false
          return String(beforeExpr[col] ?? '') !== String(this.values[col] ?? '')
        })
      if (exprSrcChanged.length) {
        this._trackFieldEvent(this.resolveAutoGenerateFields(exprSrcChanged))   // tracked: Save waits for it
      }
    }
    // Track user-modified fields (not openForm) so date validators only fire after user edits
    if (!this._isOpenForm) this.userModifiedFields.add(name)
    // For isCalculated=false expr fields: once user modifies the value,
    // clear any expr-computed value and keep the user's value going forward
    // (handled in _evaluateExprFields by checking userModifiedFields)
    // Reactive field validation (onChange/onBlur validators) — shows inline
    // errors as values change so the user sees them on field exit, not only on save.
    if (!this._isOpenForm) this._runReactiveValidation('onChange')

    // Fire OnFieldValueChange for the field that was directly set by setValue() —
    // e.g. natofpay.setValue(option) in an action script should trigger the
    // natofpay OnFieldValueChange action. Without this, only downstream expr fields
    // (changedExprFields) fire their events; the directly-changed field itself
    // was silently skipped.
    if (!this._isOpenForm) {
      void this.fireFieldEvent(name, 'valueChange', undefined, oldValue)
    }

    // During openForm, suppress per-field notify() — openForm fires a single
    // notify() after ALL values are set, preventing SmartField effect re-runs
    // that cause duplicate network calls for every Select field.
    if (!this._isOpenForm) this.notify()
  }

  /**
   * _runReactiveValidation — runs each header field's validators whose
   * triggerType is 'onChange' or 'onBlur' against the current (recomputed)
   * values, updating this.fieldValidationErrors so SmartFields show the inline
   * error immediately (e.g. a Balance>0 check the moment balrec recomputes).
   * Non-blocking — onBeforeSave still enforces all rules at save time.
   */
  private _runReactiveValidation(trigger: 'onChange' | 'onBlur' = 'onChange'): boolean {
    const docs = this.schema.documents ?? []
    // Recompute expr fields with the canonical evaluator so computed fields
    // (e.g. balrec) reflect the latest dependency values (grid totals already
    // applied to this.values before this runs).
    const evaluated = this._evaluateExprFields({ ...this.values })
    const baseNull: Record<string, any> = {}
    for (const d of docs) for (const f of (d.fields ?? [])) {
      const nm = (f as any)?.name
      if (nm && !(nm in EXPR_BUILTINS) && !(nm in baseNull)) baseNull[nm] = null
    }
    const scope: Record<string, any> = { ...baseNull, ...evaluated }
    let changed = false
    const headerFields = docs.filter(d => !d.asGrid).flatMap(d => d.fields ?? [])
    for (const field of headerFields) {
      const validation = (field as any).validation
      const validators = Array.isArray(validation) ? validation : []
      // Only run validators whose triggerType matches the current event.
      const reactive = validators.filter((v: any) => v.triggerType === trigger)
      if (!reactive.length) continue
      const key = (field as any).name
      // Skip date/datetime field validation unless the user has explicitly modified it.
      // Prevents spurious errors on form load when onDataLoad runs after _isOpenForm=false
      // but date values were loaded from the server (not user-entered).
      const isDateField = (field as any).fieldType === 'date' || (field as any).fieldType === 'datetime'
      if (isDateField && !this.userModifiedFields?.has(key)) continue
      const value = scope[key]
      let err: string | null = null
      for (const v of reactive) {
        const r = runValidator(v, value, scope, this.appVars)
        if (r) { err = r; break }
      }
      const prev = this.fieldValidationErrors[key]
      if (err) {
        if (prev !== err) { this.fieldValidationErrors[key] = err; toast.error(err, { position: 'top-center' }); changed = true }
      } else if (prev) {
        delete this.fieldValidationErrors[key]; changed = true
      }
    }

    // ── Grid field reactive validation — every row of every grid DC ───────────
    // Mirrors the header logic but per row; error key is "tbl:rowIdx:field" to
    // match save-time validation and the inline cell error lookup. The row scope
    // carries header values + the row's own fields so a rule can compare a grid
    // field against a header field (or another field in the same row).
    const gridDocs = docs.filter(d => (d as any).asGrid)
    for (const doc of gridDocs) {
      const gridFields = (doc.fields ?? []).filter((f: any) =>
        Array.isArray(f.validation) && f.validation.some((v: any) => v.triggerType === trigger))
      if (!gridFields.length) continue
      const tbl = (doc as any).tableName || (doc as any).name
      const gridRows = (this.values[tbl] as Record<string, any>[]) ?? []
      for (let r = 0; r < gridRows.length; r++) {
        const rowScope: Record<string, any> = { ...scope, ...gridRows[r] }
        for (const field of gridFields) {
          // Skip date/datetime grid field validation unless the user has explicitly
          // modified that specific cell — prevents spurious onBlur errors firing
          // when any field is exited on a new form or after openForm loads defaults.
          // e.g. shipdate onBlur fires when Order Type is exited, before the user
          // has touched shipdate at all.
          const isDateGridField = (field as any).fieldType === 'date' || (field as any).fieldType === 'datetime'
          const cellKey = `${tbl}.${r}.${(field as any).name}`
          if (isDateGridField && trigger === 'onBlur' && !this.userModifiedFields?.has(cellKey)) continue

          // For onBlur: skip validation of cells the user hasn't touched yet,
          // UNLESS they already have an error (re-validate to clear it if fixed)
          const existingErr = this.fieldValidationErrors[`${tbl}:${r}:${(field as any).name}`]
          if (trigger === 'onBlur' && !this.userModifiedFields?.has(cellKey) && !existingErr) continue

          const reactive = (field.validation as any[]).filter((v: any) => v.triggerType === trigger)
          const value = rowScope[(field as any).name]
          let err: string | null = null
          for (const v of reactive) {
            if (v.expression) {
              console.log('[GridValidation] field:', (field as any).name, 'expr:', v.expression, 'value:', value, 'rowScope:', JSON.stringify(rowScope))
            }
            const e = runValidator(v, value, rowScope, this.appVars); if (e) { err = e; break }
          }
          const key = `${tbl}:${r}:${(field as any).name}`
          const prev = this.fieldValidationErrors[key]
          if (err) {
            if (prev !== err) { this.fieldValidationErrors[key] = err; toast.error(err, { position: 'top-center' }); changed = true }
          } else if (prev) {
            delete this.fieldValidationErrors[key]; changed = true
          }
        }
      }
    }
    return changed
  }

  /**
   * _applyFillData — mirrors BSS fillData logic.
   * When a field that is a fill-source changes and the new value is an
   * option object (e.g. from a SELECT lookup), copy mapped columns into
   * their target fields automatically.
   */
  private _applyFillData(changedField: string, newValue: any) {
    const rules = this.schema.fillData ?? []

    // Also build synthetic rules from field-level fillSource/fillTarget properties.
    // Some form schemas define fill rules per-field instead of in schema.fillData.
    // e.g. buyer.fillSource='styleno', buyer.fillTarget='BUYER'
    // → when styleno changes, copy option['BUYER'] into buyer.
    const allDocFields = this.schema.documents.flatMap((d: any) => d.fields ?? [])
    const fieldLevelFills = allDocFields.filter((f: any) =>
      f.modeOfEntry === 'Fill' && f.fillSource === changedField && f.fillTarget
    )
    if (fieldLevelFills.length > 0 && newValue && typeof newValue === 'object' && !Array.isArray(newValue)) {
      const updates: FormValues = {}
      for (const f of fieldLevelFills) {
        const targetCol = f.fillTarget as string
        // Use resolveFillColVal: prefers _plain_<col> (server-injected plain PII)
        // over the masked display value (e.g. "950*****08")
        const fillVal = resolveFillColVal(newValue as Record<string, any>, targetCol)
        if (fillVal !== undefined && fillVal !== null) {
          updates[f.name] = fillVal
        }
      }
      if (Object.keys(updates).length) {
        this.values = { ...this.values, ...updates }
        this.values = this._evaluateExprFields(this.values)
        this.notify()
        // Fire OnFieldValueChange for each filled field so dependent actions
        // (e.g. styleno OnFieldValueChange → dc2.fillData) execute.
        // Use __noSerialCheck since this is a programmatic fill, not user typing.
        for (const fname of Object.keys(updates)) {
          void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, fname, undefined, { __noSerialCheck: true })
        }
        // Re-run onBlur validation so fields dependent on filled values (e.g. rate
        // depends on bpass) show errors immediately when fill source changes.
        // Mark any grid fields with onBlur validators that reference filled field names
        // as needing validation (so the skip-unmodified guard doesn't block them).
        const filledNames = new Set(Object.keys(updates))
        const gridDocs2 = this.schema.documents.filter(d => d.asGrid)
        for (const gDoc of gridDocs2) {
          const tbl2 = gDoc.tableName
          const gRows2: any[] = Array.isArray(this.values[tbl2]) ? (this.values[tbl2] as any[]) : []
          for (let ri = 0; ri < gRows2.length; ri++) {
            for (const gf of (gDoc.fields ?? [])) {
              const validators = Array.isArray(gf.validation) ? gf.validation : []
              const hasOnBlur = validators.some((v: any) => v.triggerType === 'onBlur')
              if (!hasOnBlur) continue
              // Check if validator expression references any filled field
              const expr = validators.find((v: any) => v.triggerType === 'onBlur')?.expression ?? ''
              const refsFilled = [...filledNames].some(fn => expr.includes(fn))
              if (refsFilled) {
                if (!this.userModifiedFields) this.userModifiedFields = new Set()
                this.userModifiedFields.add(`${tbl2}.${ri}.${gf.name}`)
              }
            }
          }
        }
        if (this._runReactiveValidation('onBlur')) this.notify()
      }
    } else if (fieldLevelFills.length > 0 && (!newValue || typeof newValue !== 'object')) {
      // Clear fill targets when source is cleared
      const clearUpdates: FormValues = {}
      for (const f of fieldLevelFills) {
        clearUpdates[f.name] = (f as any).fieldType === 'numeric' ? 0 : null
      }
      if (Object.keys(clearUpdates).length) {
        this.values = { ...this.values, ...clearUpdates }
        this.values = this._evaluateExprFields(this.values)
        this.notify()
      }
    }

    for (const rule of rules) {
      if (rule.sourceField !== changedField) continue

      // When source is cleared (null/empty/not-an-object), clear all Fill targets
      // so fields like pertrans/perannum/valtype reset when natofpay is cleared.
      if (!newValue || typeof newValue !== 'object' || Array.isArray(newValue)) {
        const clearUpdates: FormValues = {}
        const docFields = (this.schema.documents ?? []).flatMap(d => d.fields ?? [])
        for (const m of rule.fields) {
          const fDef = docFields.find(f => f.name === m.targetField)
          const clearVal = fDef?.fieldType === 'numeric' ? 0 : null
          if (this.values[m.targetField] !== clearVal) {
            clearUpdates[m.targetField] = clearVal
          }
        }
        if (Object.keys(clearUpdates).length) {
          this.values = { ...this.values, ...clearUpdates }
          this.values = this._evaluateExprFields(this.values)
          this.notify()
        }
        continue
      }
      const updates: FormValues = {}
      // Build a case-insensitive key map — DB returns lowercase, fillTarget may be UPPERCASE
      const optKeys = Object.keys(newValue)
      const optKeyMap: Record<string, string> = {}
      for (const k of optKeys) optKeyMap[k.toLowerCase()] = k
      for (const m of rule.fields) {
        const colLower = (m.sourceColumn ?? '').toLowerCase()
        const actualKey = optKeyMap[colLower] ?? m.sourceColumn
        if (actualKey in newValue) {
          // openForm guard: Fill fields with a DB-loaded value must NOT be overwritten
          // when their fill-source Select field re-resolves its option object.
          // The DB value is authoritative (e.g. vapproval=false saved by user must not
          // become true just because voucher_type.APPROVAL=true for the current option).
          if (this._isOpenForm) {
            const curVal = this.values[m.targetField]
            if (curVal !== null && curVal !== undefined && curVal !== '') continue
          }
          updates[m.targetField] = newValue[actualKey]
        }
      }
      if (Object.keys(updates).length) {
        this.values = { ...this.values, ...updates }
        // Re-evaluate expr fields after fill — fill targets may be referenced
        // by other expr fields (e.g. tds depends on tdscat which is a fill field)
        this.values = this._evaluateExprFields(this.values)
        this.notify()
      }
    }
  }

  // ── _applyGridFillData ────────────────────────────────────────────────────
  // Grid-aware fill: applies schema.fillData rules where sourceDcName matches
  // the changed grid DC. Writes fill targets back into the same row.
  // Also handles cross-dc fill: targetDcName is a different grid → write there.
  // Called from setGridRows after a user changes a cell.
  private _applyGridFillDataDepth = 0
  /** fillData rule updates for one source value: [{ targetDoc, updates }] */
  private _gridFillUpdates(sourceDcName: string, sourceField: string, newValue: any): { targetDoc: any; updates: Record<string, any> }[] {
    const rules = (this.schema.fillData ?? []).filter(
      r => r.sourceDcName === sourceDcName && r.sourceField === sourceField
    )
    if (!rules.length) return []
    if (!newValue || typeof newValue !== 'object' || Array.isArray(newValue)) return []
    const optKeyMap: Record<string, string> = {}
    for (const k of Object.keys(newValue)) optKeyMap[k.toLowerCase()] = k
    const out: { targetDoc: any; updates: Record<string, any> }[] = []
    for (const rule of rules) {
      const targetDoc = this.schema.documents.find(
        d => d.name === rule.targetDcName || d.tableName === rule.targetDcName
      )
      const updates: Record<string, any> = {}
      for (const m of rule.fields) {
        const colLower = (m.sourceColumn ?? '').toLowerCase()
        const actualKey = optKeyMap[colLower] ?? m.sourceColumn
        if (actualKey in newValue) updates[m.targetField] = newValue[actualKey]
      }
      if (Object.keys(updates).length) out.push({ targetDoc, updates })
    }
    return out
  }

  /**
   * Apply fillData rules for MANY rows with one grid update per target table.
   * setGridRows' full-grid pass used to call _applyGridFillData per row, and each of
   * those ran another full setGridRows — ~200 nested passes on a 73-row fill (~30 s).
   */
  private _applyGridFillDataBatch(items: { dc: string; field: string; value: any; rowIdx: number }[]) {
    if (!items.length || this._applyGridFillDataDepth >= 3) return
    const gridRows: Record<string, any[]> = {}
    let header: Record<string, any> | null = null
    for (const it of items) {
      for (const { targetDoc, updates } of this._gridFillUpdates(it.dc, it.field, it.value)) {
        if (!targetDoc || !targetDoc.asGrid) { header = { ...(header ?? {}), ...updates }; continue }
        const tbl = targetDoc.tableName
        const rows = gridRows[tbl] ?? (gridRows[tbl] = [...(this.values[tbl] ?? [])])
        if (rows[it.rowIdx]) rows[it.rowIdx] = { ...rows[it.rowIdx], ...updates }
      }
    }
    if (header) this.values = this._evaluateExprFields({ ...this.values, ...header })
    for (const [tbl, rows] of Object.entries(gridRows)) {
      this._applyGridFillDataDepth++
      try { this.setGridRows(tbl, rows) }
      finally { this._applyGridFillDataDepth-- }
    }
    this.notify()
  }

  private _applyGridFillData(
    sourceDcName: string,
    sourceField: string,
    newValue: any,
    rowIdx: number,
  ) {
    // Recursion guard: fillData rules can create A→B→A cycles. Cap at depth 3
    // to allow legitimate chains (A fills B, B fills C) while blocking infinite loops.
    if (this._applyGridFillDataDepth >= 3) return
    const fills = this._gridFillUpdates(sourceDcName, sourceField, newValue)
    if (!fills.length) return

    for (const { targetDoc, updates } of fills) {
      if (!targetDoc || !targetDoc.asGrid) {
        // Target is a header field — write to flat values
        this.values = { ...this.values, ...updates }
        this.values = this._evaluateExprFields(this.values)
      } else {
        // Target is a grid row — write into the same row index, then re-run it
        // through setGridRows so row Calculation/expr fields that depend on the
        // just-filled value (e.g. assval, cgstamt, sgstamt depending on taxper
        // filled from taxcode) recompute. Writing this.values directly skipped
        // the row-expression pass, leaving those fields at their stale values.
        const tbl = targetDoc.tableName
        const rows: any[] = [...(this.values[tbl] ?? [])]
        if (rows[rowIdx]) {
          rows[rowIdx] = { ...rows[rowIdx], ...updates }
          this._applyGridFillDataDepth++
          try { this.setGridRows(tbl, rows) }
          finally { this._applyGridFillDataDepth-- }
        }
      }
    }
    this.notify()
  }

  // ── setGridRows ───────────────────────────────────────────────────────────

  setGridRows(tableName: string, rows: any[], changedFieldName?: string, changedRowIdx?: number, skipExprEval = false, skipFieldEvent = false) {
    const gridDoc = this.schema.documents.find(d => (d.asGrid || d.asPopGrid) && d.tableName === tableName)
    if (!gridDoc) return
    // fillData rules triggered while resolving rows below — applied together after the
    // loops (one grid update) instead of one nested full setGridRows per row.
    const pendingFills: { dc: string; field: string; value: any; rowIdx: number }[] = []
    // Saved rows keep their link key (subkey<dc>) — see _savedLinkKey
    {
      const keyF = `subkey${gridDoc.name}`
      if (gridDoc.fields.some(f => f.name === keyF)) {
        rows = rows.map(r => {
          const k = this._savedLinkKey(tableName, keyF, r)
          if (k === undefined || r?.[keyF] === k) return r
          if ((window as any).__CSS_DEBUG_POP__) {
            console.warn(`[setGridRows] blocked ${tableName}.${keyF} change on saved row: ${k} → ${r?.[keyF]}`)
            console.trace('[setGridRows] who tried')
          }
          return { ...r, [keyF]: k }
        })
      }
    }
    // ── DEBUG (window.__CSS_DEBUG_POP__ = true): track pop-grid row loss / relinks ──
    if ((window as any).__CSS_DEBUG_POP__) {
      try {
        const _prev: any[] = ((this.values as any)[tableName] ?? []) as any[]
        const _lnk = (gridDoc as any).asPopGrid ? `subno${gridDoc.name}` : `subkey${gridDoc.name}`
        const _ids = (arr: any[]) => arr.map((x: any) => x?.[_lnk] ?? '∅')
        const _lost = _prev.length > rows.length
        const _prevIds = _ids(_prev).join('|'), _nextIds = _ids(rows).join('|')
        if (_lost || _prevIds !== _nextIds) {
          console.warn('[setGridRows]', gridDoc.name, tableName, _lnk,
            { before: _prev.length, after: rows.length, prevLinks: _ids(_prev), nextLinks: _ids(rows), changedFieldName, skipExprEval })
          console.trace('[setGridRows] caller')
        }
      } catch { /* debug only */ }
    }
    // Capture the OLD value of the changed field before any mutation below —
    // this.values[tableName] is still the pre-change row array at this point.
    // Threaded through to fireFieldEvent → buildEventScope so action scripts
    // can read `oldValue` (e.g. detect a Select field being cleared: was an
    // option object, now null/undefined).
    let _capturedOldValue: any = undefined
    if (changedFieldName !== undefined && changedRowIdx !== undefined) {
      _capturedOldValue = (this.values[tableName] as any[] | undefined)?.[changedRowIdx]?.[changedFieldName]
    }
    // Capture the true pre-change row state for expr-change detection later.
    // The `rows` param may already have post-expression values (GridDocumentView
    // calls applyRowExpressions BEFORE setGridRows), so comparing updatedRows
    // against `rows` would always find no changes. Instead compare against
    // this.values[tableName] which is the actual pre-call state.
    const _preChangeRows: any[] | undefined = changedFieldName
      ? (this.values[tableName] as any[] | undefined)?.map((r: any) => ({ ...r }))
      : undefined
    // NOTE: Do NOT eagerly pre-load Select field options here.
    // Grid SQL Select fields may have row-scoped params (e.g. natofpay needs :partycat
    // from the current row). Calling queryData with {} would fire with empty/wrong params
    // and cause redundant API calls. Options are loaded correctly by useFieldOptions in
    // FieldComponents, which has access to the correct rowData for each rendered cell.



    const rowExprFields = (gridDoc?.fields ?? []).filter(
      f => f.exprMode === 'expr' && f.expression
    )
    const refExprFields = (gridDoc?.fields ?? []).filter(
      f => f.exprMode === 'expr' && f.expression && f.isReference
    )
    const refwoExprFields = (gridDoc?.fields ?? []).filter(
      f => f.exprMode === 'none' && f.isReference
    )
    const GRID_RESERVED = new Set(['value', 'name', 'length', 'arguments', 'eval', 'undefined', 'null', 'true', 'false', 'this', 'return', 'typeof', 'instanceof', 'new', 'delete', 'in', 'of', 'void', 'throw', 'catch', 'finally', 'class', 'super', 'import', 'export', 'default', 'static', 'yield', 'async', 'await', 'debugger', 'with'])
    // DC proxies for row-level expressions — needed for sumWhere(partycat, dc2.typeofsup, dc2.etdsassval)
    const dcProxiesForRows: Record<string, any> = {}
    for (const d of this.schema.documents) {
      dcProxiesForRows[d.name] = this.buildDCProxy(d.name)
    }

    // Fields used directly in a comparison (staxcode === x, x !== staxcode) must be
    // unwrapped to their label — an option object never === a header label string.
    // Only bare comparisons are unwrapped; staxcode.value / sumWhere(.., staxcode, ..)
    // keep receiving the full object as before.
    // ── Pop-grid parent resolution (per row) ─────────────────────────────────
    // A pop-grid table (e.g. dc7 ydplandet) holds rows for EVERY parent row
    // (every dc5 row under every dc2 row). _popEventParentRow is a single global
    // (last opened dialog), so re-evaluating all dc7 rows against it gave rows of
    // other parents the wrong kgs. Resolve each row's own parent via
    // subno<popDC> ↔ subkey<parentDC>, walking up (dc7 → dc5 → dc2).
    const _findPopParentDoc = (dname: string): any =>
      this.schema.documents.find((d: any) => (d.fields ?? []).some((f: any) => f.popDCName === dname))
    const _parentKeyMaps = new Map<string, Map<string, any>>()
    const _getParentKeyMap = (pDoc: any): Map<string, any> => {
      let m = _parentKeyMaps.get(pDoc.name)
      if (m) return m
      m = new Map<string, any>()
      const skF = `subkey${pDoc.name}`
      for (const pr of ((this.values as any)[pDoc.tableName] ?? []) as any[]) {
        const kv = pr?.[skF]
        if (kv !== null && kv !== undefined && kv !== '') m.set(String(kv), pr)
      }
      _parentKeyMaps.set(pDoc.name, m)
      return m
    }
    // Returns merged ancestor values: nearest parent wins over grandparent.
    const _resolvePopParentChain = (row: Record<string, any>): Record<string, any> | null => {
      if (!(gridDoc as any).asPopGrid) return null
      const chain: Record<string, any>[] = []
      let curDocName = gridDoc.name
      let curRow: any = row
      for (let depth = 0; depth < 4; depth++) {
        const pDoc = _findPopParentDoc(curDocName)
        if (!pDoc) break
        const link = curRow?.[`subno${curDocName}`]
        if (link === null || link === undefined || link === '') break
        const pRow = _getParentKeyMap(pDoc).get(String(link))
        if (!pRow) break
        chain.push(pRow)
        if (!pDoc.asPopGrid) break
        curDocName = pDoc.name
        curRow = pRow
      }
      if (!chain.length) return null
      const merged: Record<string, any> = {}
      for (let i = chain.length - 1; i >= 0; i--) Object.assign(merged, chain[i])
      return merged
    }
    // Grid-only field names: must come from the row / parent row, never from a
    // stale flat copy in this.values (e.g. this.values.kgs = 55.755 left behind by
    // setValue on another dc5 row, which beat the real parent kgs = 12.677).
    const _headerFieldNames = new Set<string>()
    const _gridOnlyFieldNames = new Set<string>()
    for (const d of this.schema.documents as any[]) {
      for (const fd of (d.fields ?? []) as any[]) {
        if (!fd?.name) continue
        if (d.asGrid || d.asPopGrid) _gridOnlyFieldNames.add(fd.name)
        else _headerFieldNames.add(fd.name)
      }
    }
    for (const n of _headerFieldNames) _gridOnlyFieldNames.delete(n)

    // All field names across the schema (used to seed expression scope with null)
    const _allSchemaFieldNames: string[] = []
    for (const d of this.schema.documents) {
      for (const fd of (d.fields ?? []) as any[]) {
        if (fd?.name && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fd.name) && !GRID_RESERVED.has(fd.name)) {
          _allSchemaFieldNames.push(fd.name)
        }
      }
    }
    const _cmpFieldCache = new Map<string, Set<string>>()
    const _cmpFieldsOf = (expr: string): Set<string> => {
      const cached = _cmpFieldCache.get(expr)
      if (cached) return cached
      const set = new Set<string>()
      const ID = '[A-Za-z_$][A-Za-z0-9_$]*'
      const OP = '(?:===|!==|==|!=)'
      // left operand:  staxcode === …   (not obj.staxcode === …)
      for (const m of expr.matchAll(new RegExp(`(^|[^.\\w$])(${ID})\\s*${OP}`, 'g'))) set.add(m[2])
      // right operand: … === staxcode   (not … === staxcode.value / staxcode(…) / staxcode[…])
      for (const m of expr.matchAll(new RegExp(`${OP}\\s*(${ID})(?![\\w$]|\\s*[.(\\[])`, 'g'))) set.add(m[1])
      _cmpFieldCache.set(expr, set)
      return set
    }

    const _posRows = rows   // rows being set — for rowNo / parentRowNo of rows not stored yet
    const evalRowExprField = (f: any, r: Record<string, any>, rowIndex: number = 0) => {
      try {
        const _cmpFields = _cmpFieldsOf(String(f.expression ?? ''))
        // Build row scope:
        //   fieldname        → full ref object {value, label, ...} OR primitive
        //   _fieldname       → label string (display text) for ref fields
        // concat(scurrency, uom) works because concat unwraps {label} objects.
        // comparisons: scurrency.value == X  or  _scurrency == 'INR'
        const unwrappedRow: Record<string, any> = {}
        for (const [k, v] of Object.entries(r)) {
          const fieldDef = (gridDoc?.fields ?? []).find((f: any) => f.name === k)
          // True list Select: must be modeOfEntry='Select' AND have actual listValue options
          const isListSelect = fieldDef?.modeOfEntry === 'Select' && fieldDef?.selectMode === 'list' && !!(fieldDef?.listValue?.trim() || fieldDef?.listConfig?.listValue?.length)
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // List Select fields (cate, drcr etc.) — value === label (plain string options).
            // Unwrap to plain string so expressions like cate === 'Supply' work naturally.
            // Also expose as object via _cate for cate.value / cate.label access.
            if (isListSelect) {
              const primitive = (v as any).value ?? (v as any).label
              unwrappedRow[k]       = primitive                            // 'Supply' → cate === 'Supply' ✓
              unwrappedRow[`_${k}`] = String(primitive ?? '')
            } else {
              // full object → isReference FK fields, EXCEPT when compared with ===/!==
              unwrappedRow[k]       = _cmpFields.has(k) ? ((v as any).label ?? (v as any).value) : v
              unwrappedRow[`_${k}`] = (v as any).label ?? (v as any).value
            }
          } else {
            // For plain string/number values in Select fields (e.g. FK id stored as number),
            // try to resolve label from fieldOptions so expressions get display text not ID
            if (fieldDef && fieldDef.modeOfEntry === 'Select' && !isListSelect && v !== null && v !== undefined && v !== '') {
              const opts: any[] = this.fieldOptions[k] ?? []
              const match = opts.find((o: any) =>
                String(o.value ?? '').toLowerCase() === String(v).toLowerCase() ||
                String(o.label ?? '').toLowerCase() === String(v).toLowerCase()
              )
              if (match) {
                // Resolved: expose label for text expressions, full obj for .value/.label access
                unwrappedRow[k]       = match.label ?? match.value ?? v
                unwrappedRow[`_${k}`] = match.value ?? v
              } else {
                // Not resolved yet — expose as synthetic so .value works
                const syntheticObj = { value: v, label: v }
                unwrappedRow[k]       = syntheticObj
                unwrappedRow[`_${k}`] = String(v)
              }
            } else {
              unwrappedRow[k]       = v
              unwrappedRow[`_${k}`] = v
            }
          }
        }
        const _self = this
        const getRowValue = (fieldName: string, ri: number): any => {
          const rows2: any[] = _self.values[gridDoc.tableName] ?? []
          if (ri < 0 || ri >= rows2.length) return null
          const val = rows2[ri]?.[fieldName]
          return (val && typeof val === 'object' && !Array.isArray(val) && 'value' in val) ? (val as any).value : (val ?? null)
        }
        // Unwrap header reference fields to their label for grid expressions
        // e.g. iono = {value:123, label:'CSS/26-27/E/01'} → 'CSS/26-27/E/01'
        const unwrappedHeader: Record<string, any> = {}
        for (const [k, v] of Object.entries(this.values)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            unwrappedHeader[k]       = (v as any).label ?? (v as any).value ?? v
            unwrappedHeader[`_${k}`] = (v as any).value ?? (v as any).label
          } else if (v === 'T' || v === 'Y') {
            // Oracle boolean flag 'T'/'Y' -> JS true so expressions like withtax1 === true work
            unwrappedHeader[k] = true
          } else if (v === 'F' || v === 'N') {
            // Oracle boolean flag 'F'/'N' -> JS false so expressions like ogpuracc1 === false work
            unwrappedHeader[k] = false
          } else {
            unwrappedHeader[k] = v
          }
        }
        // Inject parent pop-grid row values so nested pop-grid expressions
        // like kgs*(dyper/100) can reference parent dc5 field 'kgs'
        const unwrappedParent: Record<string, any> = {}
        // Global _popEventParentRow is only a fallback for a pop-grid row that has
        // no subno link yet. Rows linked to a parent always use their own parent;
        // normal grids (dc2) never get another row's values injected.
        const _rowLink = r?.[`subno${gridDoc.name}`]
        const _hasLink = _rowLink !== null && _rowLink !== undefined && _rowLink !== ''
        const _parentSrc: Record<string, any> | null =
          _resolvePopParentChain(r) ??
          (((gridDoc as any).asPopGrid && !_hasLink &&
            this._popEventParentRow && Object.keys(this._popEventParentRow).length > 0)
            ? this._popEventParentRow : null)
        if ((window as any).__CSS_DEBUG_POP__ && (gridDoc as any).asPopGrid) {
          console.log('[evalRowExprField] parent', gridDoc.name, f.name, 'row', rowIndex,
            'link', _rowLink, 'parentFound', !!_resolvePopParentChain(r), 'parent', _parentSrc)
        }
        if (_parentSrc) {
          for (const [k, v] of Object.entries(_parentSrc)) {
            if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
              unwrappedParent[k]       = (v as any).label ?? (v as any).value
              unwrappedParent[`_${k}`] = (v as any).value
            } else {
              // Always inject parent values — including _fieldname keys for FK id access
              // Skip only if unwrappedRow already has a real (non-null) value for this key
              const existing = unwrappedRow[k]
              if (existing === null || existing === undefined || existing === 0 || existing === '') {
                unwrappedParent[k] = v
              }
            }
          }
        }
        // Build scope: row fields override header, but header label values override
        // raw FK ids from row (prevents [object Object] for header-only Select fields)
        // Build scope carefully: header labels should not be overridden by null/obj from row
        const scope: Record<string, any> = { ...EXPR_BUILTINS, ...dcProxiesForRows, ...(this.appVars ?? {}) }
        // rowNo / rowIndex / parentRowNo / parentRowIndex / row<dc> (fields of the same name win)
        Object.assign(scope, this.rowPositionVars(gridDoc.name, r, rowIndex, _posRows))
        // 0. Seed every schema field name as null. Header fields with an empty default
        //    (e.g. ogtaxcode2 / ogpuracc2 / withtax2 when Other Gross 2 isn't selected)
        //    are never written to this.values on a NEW form. Referencing them threw a
        //    ReferenceError → caught → whole expression returned undefined → field not updated.
        for (const fname of _allSchemaFieldNames) {
          if (!(fname in scope)) scope[fname] = null
        }
        // 1. Header fields (label-unwrapped)
        for (const [k, hv] of Object.entries(unwrappedHeader)) {
          const _baseK = k.startsWith('_') ? k.slice(1) : k
          if (_gridOnlyFieldNames.has(_baseK)) continue   // row / parent row supplies these
          scope[k] = hv
          // Inject _fieldname = raw FK value
          const rawHdr = (this.values as any)[k]
          if (rawHdr && typeof rawHdr === 'object' && !Array.isArray(rawHdr) && 'value' in rawHdr) {
            scope[`_${k}`] = (rawHdr as any).value
          }
        }
        // 2. Parent row fields (only if non-null/non-empty and not already set by header)
        for (const [k, pv] of Object.entries(unwrappedParent)) {
          if (pv !== null && pv !== undefined && pv !== '') {
            if (!(k in scope) || scope[k] === null || scope[k] === undefined || scope[k] === '') {
              scope[k] = pv
            }
          }
        }
        // 3. Current row fields (only if non-null/non-empty, don't override header labels)
        for (const [k, rv] of Object.entries(unwrappedRow)) {
          if (rv !== null && rv !== undefined && rv !== '' && rv !== 0) {
            if (!(k in scope) || scope[k] === null || scope[k] === undefined || scope[k] === '') {
              scope[k] = rv
            }
          } else if (rv === 0 && !k.startsWith('_') && (!(k in scope) || scope[k] === null || scope[k] === undefined || scope[k] === '')) {
            // Row value 0 (e.g. dc4 exper / exqty / sprice) was skipped above, so the
            // name was missing from scope → ReferenceError → whole expression (sprodqty,
            // sizecomboprice) silently returned undefined. Header / parent-row values
            // that are already set still win; only fill an empty slot with the real 0.
            scope[k] = 0
          } else if (k.startsWith('_') && rv !== null && rv !== undefined) {
            // _fieldname keys always inject (FK ids)
            scope[k] = rv
          }
        }
        // <field>_value → FK id of a Select/option field (header < parent < row).
        // Used by pop-grid expressions such as dc3.stylecatid = stylecat_value,
        // where stylecat lives on the parent dc2 row. Without it the name was
        // undefined → ReferenceError → stylecatid stayed empty → save failed
        // with "Row 1 Style Description is required".
        const _addValueKeys = (src: Record<string, any> | null | undefined) => {
          if (!src) return
          for (const [k, v] of Object.entries(src)) {
            if (k.startsWith('_')) continue
            let id: any = undefined
            if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) id = (v as any).value
            else if (`_${k}` in src && src[`_${k}`] !== v) id = src[`_${k}`]   // pre-flattened parent row
            if (id === undefined) continue
            scope[`${k}_value`] = (id === null || id === '') ? 0 : (isNaN(Number(id)) ? id : Number(id))
          }
        }
        _addValueKeys(this.values as any)
        _addValueKeys(_parentSrc)
        _addValueKeys(r)
        scope['getRowValue'] = getRowValue
        scope['$rowIndex'] = rowIndex
        scope['$dcName'] = gridDoc.name
        // Patch express._scope so express(formulae) inside this row expression
        // sees the current row field values (agross, taxper, etc.)
        ;(EXPR_BUILTINS as any).express._scope = { ...unwrappedHeader, ...unwrappedRow }

        const safeKeys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !GRID_RESERVED.has(k))
        const vals = safeKeys.map(k => scope[k])
        // eslint-disable-next-line no-new-func
        let result = new Function(...safeKeys, `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`)(...vals)
        if (result === undefined || result === null) return r
        // a division by an empty / 0 cell (qty/cutpcs before Cut Pcs is entered) gives 0, not NaN
        if (f.fieldType === 'numeric' && typeof result === 'number' && !Number.isFinite(result)) result = 0
        let coerced: any = result
        // If result is a {value, label} object (ref field returned directly), unwrap to label
        if (coerced && typeof coerced === 'object' && !Array.isArray(coerced) && 'label' in coerced) {
          const _lbl = (coerced as any).label ?? (coerced as any).value ?? coerced
          if (f.isReference) {
            // Reference field: wrap as {value, label} so SmartField can display label
            coerced = { value: (coerced as any).value, label: _lbl }
          } else {
            coerced = _lbl
          }
        } else if (typeof coerced === 'string' && f.isReference && (f.modeOfEntry === 'Select' || f.selectMode === 'sql')) {
          // String result in reference Select field → try to match from fieldOptions by label
          const _selOpts: any[] = this.fieldOptions[f.name] ?? []
          const _match = _selOpts.find((o: any) =>
            String(o.label ?? '').toLowerCase() === String(coerced).toLowerCase() ||
            String(o.value ?? '') === String(coerced)
          )
          coerced = _match ? _match : { value: coerced, label: coerced }
        }
        // A Select field whose expression yields only a LABEL (stkdesc = stdesc → 'SHORT'): keep /
        // take a real option with that label — the cell's own option, a loaded option, or the
        // source field's option (parent row / row / header) — so its id is saved, not 'SHORT'
        // (bigint column → null → "null value in column stkdesc violates not-null constraint").
        // (a reference field already got a synthetic {value: 'SHORT', label: 'SHORT'} just above)
        const _lblOnly: string | null = typeof coerced === 'string' ? coerced
          : (coerced && typeof coerced === 'object' && !Array.isArray(coerced) && 'value' in coerced &&
             String((coerced as any).value ?? '') === String((coerced as any).label ?? '')) ? String((coerced as any).label ?? '') : null
        if (_lblOnly && (f.modeOfEntry === 'Select' || f.selectMode === 'sql')) {
          const _sameLbl = (o: any) => o && typeof o === 'object' && !Array.isArray(o) && 'value' in o &&
            String(o.label ?? '') === _lblOnly && String(o.value ?? '') !== _lblOnly
          const _bare = /^\s*[A-Za-z_]\w*\s*$/.test(String(f.expression ?? '')) ? String(f.expression).trim() : ''
          const _opt = [r?.[f.name], ...((this.fieldOptions[f.name] ?? []) as any[]),
            ...(_bare ? [r?.[_bare], _parentSrc?.[_bare], (this.values as any)[_bare]] : [])].find(_sameLbl)
          if (_opt) coerced = _opt
        }
        if (f.fieldType === 'numeric' && typeof result === 'number')
          coerced = roundHalf(result, f.fieldDecimal ?? 2)
        else if (f.fieldType === 'binary') {
          if (result === 'true' || result === true) coerced = true
          else if (result === 'false' || result === false) coerced = false
        } else if (f.fieldType === 'character' && typeof result === 'number') {
          coerced = String(result)  // keep varchar fields as strings
        }
        return { ...r, [f.name]: coerced }
      } catch { return r }
    }

    // "Once" expressions (randomNo/uuid/now/today) must never regenerate after
    // initial row creation — they are stable row keys (e.g. subkeydc2).
    const ONCE_ROW_EXPR = /\b(randomNo|uuid|now|today)\s*\(/
    // Evaluate row expressions sequentially (not in parallel via .map) so that
    // sumWhereTill / sumWhere expressions reading other rows see up-to-date values.
    // e.g. lbalqty = lgrnqty - sumWhereTill('gqty',...) needs each row's gqty
    // to be committed to this.values before the next row's lbalqty is computed.
    let updatedRows: any[] = rows
    if (rowExprFields.length && !skipExprEval) {
      // Check if any expr uses sumWhere/sumWhereTill (needs sequential evaluation)
      const needsSequential = rowExprFields.some(f =>
        f.expression && /sumWhere/i.test(f.expression)
      )
      if (needsSequential) {
        // Sequential: update this.values after each row so sumWhereTill sees fresh data
        updatedRows = [...rows]
        for (let i = 0; i < updatedRows.length; i++) {
          let r = { ...updatedRows[i] }
          // Commit current state so sumWhereTill reads correct values for rows 0..i-1
          this.values = { ...this.values, [tableName]: updatedRows }
          for (let pass = 0; pass < 4; pass++) {
            let changed = false
            for (const f of rowExprFields) {
              if (!f.readonly && this.userOverriddenFields.has(`${tableName}.${i}.${f.name}`)) continue
              if (f.isCalculated === false) {
                const rowKey = `${tableName}.${i}.${f.name}`
                if (this.userModifiedFields?.has(rowKey)) continue
                // isCalculated=false means the expression is an initial default only.
                // Guard: only protect existing values when loading from server (openForm).
                // During fill operations (_isOpenForm=false), the expression must run so
                // computed defaults like grnqty=balqty override fill-provided values (e.g.
                // grnqty filled from PO qty=5 should be overridden by balqty=4).
                if (this._isOpenForm) {
                  const existingVal = r[f.name]
                  const hasExisting = existingVal !== null && existingVal !== undefined && existingVal !== '' && existingVal !== 0
                  if (hasExisting) continue
                }
              }
              const currentVal = r[f.name]
              const hasVal = currentVal !== null && currentVal !== undefined && currentVal !== ''
              if (hasVal && ONCE_ROW_EXPR.test(f.expression!)) continue
              const prev = r[f.name]
              r = evalRowExprField(f, r, i)
              if (r[f.name] !== prev) changed = true
            }
            if (!changed) break
          }
          updatedRows[i] = r
        }
      } else {
        // One cell edited (changedFieldName + changedRowIdx) and no row expression reads OTHER rows
        // (sumWhere / getRowValue / getRow / total / express / a DC proxy like dc2.qty) → only that
        // row's expressions can change. Re-evaluating every row on each keystroke made big grids
        // (200+ rows) lag ~0.5–1s per key.
        const _dcNames = (this.schema.documents ?? []).map((d: any) => String(d.name ?? '')).filter(Boolean)
          .map((n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        const _crossRowRe = new RegExp(`\\b(sumWhere\\w*|getRowValue|getRow|total|express)\\s*\\(${_dcNames.length ? `|\\b(${_dcNames.join('|')})\\s*\\.` : ''}`)
        const _onlyRow = !!changedFieldName && changedRowIdx !== undefined && changedRowIdx !== null &&
          changedRowIdx >= 0 && changedRowIdx < rows.length &&
          !rowExprFields.some(f => _crossRowRe.test(String(f.expression ?? '')))
        // Parallel (original): safe for non-sumWhere expressions
        updatedRows = rows.map((row, i) => {
          if (_onlyRow && i !== changedRowIdx) return row
          let r = { ...row }
          for (let pass = 0; pass < 3; pass++) {
            let changed = false
            for (const f of rowExprFields) {
              if (!f.readonly && this.userOverriddenFields.has(`${tableName}.${i}.${f.name}`)) continue
              if (f.isCalculated === false) {
                const rowKey = `${tableName}.${i}.${f.name}`
                if (this.userModifiedFields?.has(rowKey)) continue
                // isCalculated=false: only protect existing values during openForm (server load).
                // During fill operations, expression must run to compute correct defaults.
                if (this._isOpenForm) {
                  const existingVal = r[f.name]
                  const hasExisting = existingVal !== null && existingVal !== undefined && existingVal !== '' && existingVal !== 0
                  if (hasExisting) continue
                }
              }
              const currentVal = r[f.name]
              const hasVal = currentVal !== null && currentVal !== undefined && currentVal !== ''
              if (hasVal && ONCE_ROW_EXPR.test(f.expression!)) continue
              const prev = r[f.name]
              r = evalRowExprField(f, r, i)
              if (r[f.name] !== prev) changed = true
            }
            if (!changed) break
          }
          return r
        })
      }
    }

    this.values = { ...this.values, [tableName]: updatedRows }

    // Fire OnFieldValueChange for any grid expr fields whose value changed during
    // evaluation — e.g. tdsamt (readonly expr) recalculates when etds or atdsamt
    // changes, and its OnFieldValueChange action should fire automatically.
    // Only fire when a changedFieldName is known (user-driven change), not during
    // openForm/newForm bulk evaluation to avoid spurious action firing on load.
    if (changedFieldName && rowExprFields.length) {
      // Detect which expr fields actually changed value in this setGridRows call.
      // IMPORTANT: rows param already has post-expression values (applyRowExpressions
      // runs in GridDocumentView BEFORE calling setGridRows), so comparing updatedRows
      // against rows finds no changes. Compare against _preChangeRows instead — the
      // actual pre-change state captured before this setGridRows call mutated anything.
      const compareBase = _preChangeRows ?? rows
      const changedGridExprFields: string[] = []
      // The edited cell itself fires below (changedFieldName / changedRowIdx) — an expr field the
      // user changed (Order Registration dc3 combo, expression "color") fired its OnFieldValueChange
      // twice. A pop sub grid passes its LOCAL row index, so when only one row's value of the edited
      // field changed, that row is the edited cell; otherwise match the index.
      const nRows = Math.min(compareBase.length, updatedRows.length)
      const editedFieldRows: number[] = []
      if (changedRowIdx !== undefined && rowExprFields.some(f => f.name === changedFieldName)) {
        for (let i = 0; i < nRows; i++) if (updatedRows[i][changedFieldName] !== compareBase[i]?.[changedFieldName]) editedFieldRows.push(i)
      }
      for (let i = 0; i < nRows; i++) {
        for (const f of rowExprFields) {
          if (updatedRows[i][f.name] !== compareBase[i]?.[f.name]) {
            const firedBelow = f.name === changedFieldName && changedRowIdx !== undefined &&
              (editedFieldRows.length === 1 || i === changedRowIdx)
            if (!firedBelow) void this.fireFieldEvent(f.name, 'valueChange', i)
            if (!changedGridExprFields.includes(f.name)) changedGridExprFields.push(f.name)
          }
        }
      }
      if (changedGridExprFields.length) {
        const thisDocName = this.schema.documents.find(d => d.tableName === tableName)?.name ?? ''
        for (const otherDoc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid && d.tableName !== tableName)) {
          const hasCrossRef = otherDoc.fields.some(f =>
            f.exprMode === 'expr' && f.expression && (
              thisDocName && f.expression.includes(thisDocName) ||
              changedGridExprFields.some(n => new RegExp(`\\b${n}\\b`).test(f.expression!))
            )
          )
          if (hasCrossRef) {
            const preRows: any[] = (this.values[otherDoc.tableName] ?? []).map((r: any) => ({ ...r }))
            if (preRows.length) {
              this.values = { ...this.values, [otherDoc.tableName]: preRows }
              this.setGridRows(otherDoc.tableName, preRows, changedFieldName)
              for (let ri = 0; ri < preRows.length; ri++) {
                void this.runSchemeActions(ACTION_EVENT.OnRowChange, otherDoc.name, ri)
              }
            }
          }
        }
      }
    }
    if (refExprFields.length) {
      let resolvedRows = [...(this.values[tableName] as any[])]

      let anyResolved = false
      for (let i = 0; i < resolvedRows.length; i++) {
        const row = resolvedRows[i]
        for (const f of refExprFields) {
          const cur = row[f.name]
          // Already a full option object — skip, but still apply Fill if needed
          if (cur && typeof cur === 'object' && 'value' in cur) {
            // If opts are loaded now, apply Fill fields for already-resolved option objects
            const _opts: any[] = this.fieldOptions[f.name] ?? []
            if (gridDoc && (gridDoc.fields ?? []).some((ff: any) => ff.modeOfEntry === 'Fill' && ff.fillSource === f.name)) {
              if (_opts.length) {
                const _tgt = String((cur as any).label ?? (cur as any).value ?? '').toLowerCase().trim()
                const _matched = _opts.find(o =>
                  String(o.value ?? '').toLowerCase().trim() === _tgt ||
                  String(o.label ?? '').toLowerCase().trim() === _tgt ||
                  Object.values(o).some(v => v !== null && v !== undefined && String(v).toLowerCase().trim() === _tgt)
                )
                if (_matched) {
                  const fillFields = (gridDoc.fields ?? []).filter(
                    (ff: any) => ff.modeOfEntry === 'Fill' && ff.fillSource === f.name && ff.fillTarget
                  )
                  for (const ff of fillFields) {
                    const tgtCol = ff.fillTarget as string
                    const colKey = Object.keys(_matched).find(k => k.toLowerCase() === tgtCol.toLowerCase())
                    if (colKey !== undefined && resolvedRows[i][ff.name] == null) {
                      resolvedRows[i] = { ...resolvedRows[i], [ff.name]: _matched[colKey] }
                      anyResolved = true
                    }
                  }
                }
              } else {
                // opts not loaded yet — SQL-fetch async and apply Fill
                const _rowIdx = i
                void Promise.resolve().then(() => this._applyRowFillFields(gridDoc.name, tableName, _rowIdx))
              }
            }
            continue
          }
          // Evaluate the expression to get the default string
          // Unwrap {value, label} objects → label string so expr fields get display value
          const _unwrappedRow: Record<string, any> = {}
          for (const [k, v] of Object.entries({ ...this.values, ...row })) {
            if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
              _unwrappedRow[k] = (v as any).label ?? (v as any).value ?? ''
              _unwrappedRow['_' + k] = (v as any).value ?? ''
            } else {
              _unwrappedRow[k] = v
            }
          }
          const scope = { ...EXPR_BUILTINS, ..._unwrappedRow }
          const defaultVal = cur ?? evalExpr(f.expression!, scope)
          if (defaultVal == null || defaultVal === '') continue
          // Try to match against loaded fieldOptions
          const opts: any[] = this.fieldOptions[f.name] ?? []
          if (!opts.length) {
            // Options not loaded yet — store raw primitive so SmartField can resolve it later.
            // Covers: cur=null (no value), cur="TDS On Con" (label string from addRow),
            //         cur="10000000000050" (FK id string), cur=10000000000050 (FK id number).
            const isRawPrimitive = cur == null ||
              ((typeof cur === 'string' || typeof cur === 'number') && cur !== '')
            if (isRawPrimitive) {
              resolvedRows[i] = { ...resolvedRows[i], [f.name]: defaultVal }
              anyResolved = true
            }
            // If this expr field is a fillSource, schedule async Fill apply after SQL fetch
            if (gridDoc && (gridDoc.fields ?? []).some((ff: any) => ff.modeOfEntry === 'Fill' && ff.fillSource === f.name)) {
              const _rowIdx = i
              void Promise.resolve().then(() => this._applyRowFillFields(gridDoc.name, tableName, _rowIdx))
            }
            continue
          }
          const target = String(defaultVal).toLowerCase().trim()
          const matched = opts.find(o =>
            String(o.value ?? '').toLowerCase().trim() === target ||
            String(o.label ?? '').toLowerCase().trim() === target ||
            Object.values(o).some(v => v !== null && v !== undefined && String(v).toLowerCase().trim() === target)
          )
          if (matched && matched !== cur) {
            resolvedRows[i] = { ...resolvedRows[i], [f.name]: matched }
            anyResolved = true
            // Apply field-level fillTarget for this row immediately
            const fillFields = (gridDoc?.fields ?? []).filter(
              (ff: any) => ff.modeOfEntry === 'Fill' && ff.fillSource === f.name && ff.fillTarget
            )
            for (const ff of fillFields) {
              const target = ff.fillTarget as string
              const colKey = Object.keys(matched).find(k => k.toLowerCase() === target.toLowerCase())
              if (colKey !== undefined) {
                resolvedRows[i] = { ...resolvedRows[i], [ff.name]: matched[colKey] }
              }
            }
            // Apply schema.fillData rules for this field+row
            pendingFills.push({ dc: gridDoc!.name, field: f.name, value: matched, rowIdx: i })
          }
        }
      }
      if (anyResolved) {
        this.values = { ...this.values, [tableName]: resolvedRows }
      }
    }

    if (refwoExprFields.length) {
      let resolvedRows = [...(this.values[tableName] as any[])]

      let anyResolved = false
      for (let i = 0; i < resolvedRows.length; i++) {
        const row = resolvedRows[i]
        for (const f of refwoExprFields) {
          const cur = row[f.name]
          // Already a full option object — skip
          if (cur && typeof cur === 'object' && 'value' in cur) continue
          // Evaluate the expression to get the default string
          const scope = { ...EXPR_BUILTINS, ...this.values, ...row }
          const defaultVal = cur ?? evalExpr(f.expression!, scope)
          if (defaultVal == null || defaultVal === '') continue
          // Try to match against loaded fieldOptions
          const opts: any[] = this.fieldOptions[f.name] ?? []
          if (!opts.length) {
            // Options not loaded yet — store raw primitive so SmartField can resolve it later.
            // Covers: cur=null (no value), cur="TDS On Con" (label string from addRow),
            //         cur="10000000000050" (FK id string), cur=10000000000050 (FK id number).
            const isRawPrimitive = cur == null ||
              ((typeof cur === 'string' || typeof cur === 'number') && cur !== '')
            if (isRawPrimitive) {
              resolvedRows[i] = { ...resolvedRows[i], [f.name]: defaultVal }
              anyResolved = true
            }
            continue
          }
          const target = String(defaultVal).toLowerCase().trim()
          const matched = opts.find(o =>
            String(o.value ?? '').toLowerCase().trim() === target ||
            String(o.label ?? '').toLowerCase().trim() === target ||
            Object.values(o).some(v => v !== null && v !== undefined && String(v).toLowerCase().trim() === target)
          )
          if (matched && matched !== cur) {
            resolvedRows[i] = { ...resolvedRows[i], [f.name]: matched }
            anyResolved = true
            // Apply field-level fillTarget for this row immediately
            const fillFields = (gridDoc?.fields ?? []).filter(
              (ff: any) => ff.modeOfEntry === 'Fill' && ff.fillSource === f.name && ff.fillTarget
            )
            for (const ff of fillFields) {
              const target = ff.fillTarget as string
              const colKey = Object.keys(matched).find(k => k.toLowerCase() === target.toLowerCase())
              if (colKey !== undefined) {
                resolvedRows[i] = { ...resolvedRows[i], [ff.name]: matched[colKey] }
              }
            }
            // Apply schema.fillData rules for this field+row
            pendingFills.push({ dc: gridDoc!.name, field: f.name, value: matched, rowIdx: i })
          }
        }
      }
      if (anyResolved) {
        this.values = { ...this.values, [tableName]: resolvedRows }
      }
    }

    // fillData rules collected above — one grid update for all rows
    if (pendingFills.length) this._applyGridFillDataBatch(pendingFills)

    this._applyGridAggregates(tableName, this.values[tableName] as any[])
    if (!this._isOpenForm && !this.readonly) this.modified = true
    this.setSaveControl(this.evalSaveCtrl())
    // Notify grid row change subscribers — other DCs may need to re-check autoShow
    if (!this._isOpenForm && this._gridRowCallbacks.length > 0) {
      const finalRows = this.values[tableName] as any[]
      for (const cb of this._gridRowCallbacks) {
        try { cb(tableName, finalRows) } catch {}
      }
    }
    // Apply schema.fillData rules for the changed grid field
    if (changedFieldName !== undefined && changedRowIdx !== undefined) {
      const gridDoc = this.schema.documents.find(d => d.asGrid && d.tableName === tableName)
      if (gridDoc) {
        const changedVal = updatedRows[changedRowIdx]?.[changedFieldName]
        this._applyGridFillData(gridDoc.name, changedFieldName, changedVal, changedRowIdx)
      }
      // fireFieldEvent fires scheme actions + API calls for the changed field with row context
      // (skipFieldEvent: the caller already fired it for this same value — e.g. the pop sub grid's
      //  600ms "final" commit after the quick commit)
      if (!skipFieldEvent) this.fireFieldEvent(changedFieldName, 'valueChange', changedRowIdx, _capturedOldValue)
    }

    // ── Cross-DC expr re-evaluation ──────────────────────────────────────────
    // When dc2 rows change, find all OTHER grid docs that have exprMode='expr'
    // fields with xp relations referencing this DC.
    // e.g. dc3.assvalue = "dc2.sumWhere(...)" must update when dc2 changes.
    // After updating xp-triggered fields, run a FULL multi-pass of ALL expr fields
    // in the other doc so chained exprs (e.g. totassval = preassval + assvalue)
    // also recalculate correctly.
    const changedDocName = gridDoc?.name ?? ''
    const CROSS_RESERVED = new Set(['value', 'name', 'length', 'arguments', 'eval', 'undefined', 'null', 'true', 'false', 'this', 'return', 'typeof', 'instanceof', 'new', 'delete', 'in', 'of', 'void', 'throw', 'catch', 'finally', 'class', 'super', 'import', 'export', 'default', 'static', 'yield', 'async', 'await', 'debugger', 'with'])
    const crossDcProxies: Record<string, any> = {}
    for (const d of this.schema.documents) crossDcProxies[d.name] = this.buildDCProxy(d.name)

    const evalCrossExprField = (f: any, r: Record<string, any>): Record<string, any> => {
      if (!f.expression) return r
      try {
        const unwrapped: Record<string, any> = {}
        for (const [k, v] of Object.entries(r)) {
          unwrapped[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) ? (v as any).value : v
        }
        // Read dc proxies fresh so they reflect the latest this.values
        const liveDcProxies: Record<string, any> = {}
        for (const d of this.schema.documents) liveDcProxies[d.name] = this.buildDCProxy(d.name)
        const scope = { ...EXPR_BUILTINS, ...liveDcProxies, ...this.values, ...unwrapped }
        // Patch express._scope for express(formulae) calls in cross-dc expressions
        ;(EXPR_BUILTINS as any).express._scope = { ...this.values, ...unwrapped }
        const safeKeys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) && !CROSS_RESERVED.has(k))
        const vals = safeKeys.map(k => scope[k])
        // eslint-disable-next-line no-new-func
        let result = new Function(...safeKeys, `"use strict"; try { return (${f.expression}) } catch(e) { return undefined }`)(...vals)
        if (result === undefined || result === null) return r
        // a division by an empty / 0 cell (qty/cutpcs before Cut Pcs is entered) gives 0, not NaN
        if (f.fieldType === 'numeric' && typeof result === 'number' && !Number.isFinite(result)) result = 0
        let coerced: any = result
        if (f.fieldType === 'numeric' && typeof result === 'number')
          coerced = roundHalf(result, f.fieldDecimal ?? 2)
        if (r[f.name] === coerced) return r
        return { ...r, [f.name]: coerced }
      } catch { return r }
    }

    for (const otherDoc of this.schema.documents) {
      if (otherDoc.tableName === tableName) continue
      const isOtherGrid = otherDoc.asGrid || otherDoc.asPopGrid

      // Check if this doc has any expr fields that reference the changed DC
      const hasXpDep = otherDoc.fields.some((f: any) =>
        f.exprMode === 'expr' && f.expression &&
        (
          // relation-based dep
          (f.relations ?? []).some((rel: any) =>
            rel.type === 'xp' && (rel.mapField === changedDocName || rel.mapField === tableName)
          ) ||
          // expression references dc name directly (e.g. total(dc2.mrprate))
          f.expression.includes(changedDocName) || f.expression.includes(tableName)
        )
      )
      if (!hasXpDep) continue

      if (isOtherGrid) {
        // Grid doc — re-evaluate per row
        const otherRows: any[] = this.values[otherDoc.tableName] ?? []
        if (!otherRows.length) continue
        const allExprFields = otherDoc.fields.filter((f: any) => f.exprMode === 'expr' && f.expression)
        if (!allExprFields.length) continue
        let updatedOtherRows = otherRows.map((row: any) => {
          let r = { ...row }
          for (const f of allExprFields) {
            const hasDep = (f.relations ?? []).some((rel: any) =>
              rel.type === 'xp' && (rel.mapField === changedDocName || rel.mapField === tableName)
            )
            if (hasDep) r = evalCrossExprField(f, r)
          }
          for (let pass = 0; pass < 3; pass++) {
            let changed = false
            for (const f of allExprFields) {
              const prev = r[f.name]
              r = evalCrossExprField(f, r)
              if (r[f.name] !== prev) changed = true
            }
            if (!changed) break
          }
          return r
        })
        this.values = { ...this.values, [otherDoc.tableName]: updatedOtherRows }
        this._applyGridAggregates(otherDoc.tableName, updatedOtherRows)
      } else {
        // Header doc — re-evaluate its expr fields through _evaluateExprFields, which has
        // the DC proxies (total(dc2.amount)) AND every guard: isCalculated=false, saved dates
        // on existing records, user-overridden values, constants, once-only randomNo,
        // label-resolved Select values and the openForm block. The old direct pass skipped
        // all of them — editing a qty reset a today() date or a user-changed default.
        if (!otherDoc.fields.some((f: any) => f.exprMode === 'expr' && f.expression)) continue
        this.values = this._evaluateExprFields(this.values)
      }
    }

    // Reactive On-Change validation for grid fields — header fields get this via
    // setFieldValue, but grid cells route through setGridRows, so run it here too
    // (skipped during the openForm load window, like the header path).
    if (!this._isOpenForm) this._runReactiveValidation('onChange')

    // Re-evaluate amountinwords header fields after aggregates (partyvalue, billvalue etc.) are set
    const hasAmtWords = this.schema.documents
      .filter((d: any) => !d.asGrid)
      .some((d: any) => d.fields.some((f: any) => f.exprMode === 'amountinwords'))
    if (hasAmtWords) {
      this.values = this._evaluateExprFields(this.values)
    }

    this.notify()

  }

  /**
   * _applyGridAggregates — auto-sum grid columns into footer header fields.
   *
   * For every non-grid doc field whose name starts with "tot" + gridFieldName
   * or whose name matches a grid field name exactly, sum all grid rows.
   * Also handles explicit grandTotal / displayTotal flags.
   *
   * Example: grid has "qty", "amount" → header fields "totqty", "totamt"
   *          are auto-summed from all grid rows.
   */
  private _applyGridAggregates(gridTableName: string, rows: any[]) {
    // Find the grid doc for this table
    const gridDoc = this.schema.documents.find(
      d => d.asGrid && d.tableName === gridTableName
    )
    if (!gridDoc) return

    // Collect all non-grid fields from all header/footer docs
    const headerFields = this.schema.documents
      .filter(d => !d.asGrid)
      .flatMap(d => d.fields)

    const updates: Record<string, any> = {}

    for (const hf of headerFields) {
      if (!hf.saveControl) continue
      // Skip fields with their own expression — _evaluateExprFields computes them.
      // e.g. totdebit = "total(dc2.dramount)" computes via DC proxy, NOT name-matching.
      // Letting _applyGridAggregates touch these causes a "tot*-no-match → 0" overwrite.
      if (hf.exprMode === 'expr' && hf.expression) continue
      if (hf.fieldType !== 'numeric') continue   // only aggregate numeric fields
      const decimals = hf.fieldDecimal ?? 2
      const round = (n: number) => roundHalf(n, decimals)

      // Direct name match: header field name == grid field name
      const directMatch = gridDoc.fields.find(gf => gf.name === hf.name)
      if (directMatch) {
        updates[hf.name] = round(rows.reduce((sum, row) => sum + (Number(row[hf.name]) || 0), 0))
        continue
      }

      // "tot" + gridFieldName pattern: e.g. "totqty" → sum of "qty", "totamt" → sum of "amount"
      // Guard: only match when suffix is at least 3 chars AND the grid field name
      // is NOT just a substring of a longer name (e.g. "per" in "taxper" is too loose —
      // "totper" in dc1 is a standalone header field, not an aggregate of dc2.taxper).
      // Rule: suffix must be >= 3 chars AND the matched grid field name must equal or
      // start with the suffix (not merely contain it).
      if (hf.name.startsWith('tot')) {
        const suffix = hf.name.slice(3)               // "qty" or "amt" or "amount"
        // Require suffix >= 3 chars AND strict matching to avoid false positives.
        // e.g. "totper" (suffix='per') must NOT match grid field "taxper" (per is just a substring).
        // Safe rules: grid field name must EQUAL the suffix exactly, OR
        //             grid field name must be suffix + common extension (e.g. 'amount' for 'amt' suffix).
        if (suffix.length >= 3) {
          // 1. Exact: grid field === suffix (totqty → qty, totamt → amt)
          let gridField = gridDoc.fields.find(gf => gf.name === suffix)
          // 2. Grid field starts with suffix and suffix >= 4 chars (totdram → dramount?)
          //    Only allow if suffix is at least 4 chars to reduce false positives
          if (!gridField && suffix.length >= 4) {
            gridField = gridDoc.fields.find(gf =>
              gf.name === suffix ||
              (gf.name.length >= suffix.length && gf.name.startsWith(suffix))
            )
          }
          if (gridField) {
            updates[hf.name] = round(rows.reduce((sum, row) => sum + (Number(row[gridField!.name]) || 0), 0))
            continue
          }
        }
      }

      // No match found — do NOT set to 0 here; if the field has no expression and no grid match,
      // newForm will already initialise it to 0 via _evaluateExprFields with empty rows.
      // Setting to 0 here would overwrite a DB-loaded value on openForm.
    }

    // Always apply — even zero values — so dc3 fields show 0.00 on new form
    const beforeAgg = { ...this.values }
    this.values = { ...this.values, ...updates }
    // Re-evaluate header expr fields that depend on aggregate totals
    // e.g. billvalue = totdramount - totcramount must recalculate after grid changes
    this.values = this._evaluateExprFields(this.values)

    // Fire OnFieldValueChange for any header fields whose value changed after
    // aggregate re-evaluation — covers both:
    // 1. Expr fields (tottdsamt = dc4.sum('tdsamt') via _evaluateExprFields)
    // 2. Non-expr aggregate fields (tottdsamt auto-summed via tot+gridFieldName pattern)
    if (!this._isOpenForm) {
      for (const doc of this.schema.documents.filter(d => !d.asGrid)) {
        for (const f of doc.fields) {
          if (f.exprMode !== 'expr' && !f.saveControl) continue
          const before = beforeAgg[f.name]
          const after = this.values[f.name]
          if (before !== after) {
            // Pass __noSerialCheck so runQuery inside this action doesn't discard
            // the response due to serial mismatch — aggregate-fired actions are not
            // rapid-typed user input, so the stale-response guard doesn't apply.
            void this.runSchemeActions(ACTION_EVENT.OnFieldValueChange, f.name, undefined, { __noSerialCheck: true })
          }
        }
      }
    }
  }

  // ── openForm ──────────────────────────────────────────────────────────────
  async openForm(id: number) {
    this.formLoadCount++
    // Reset readonly + status + toolbar from previous record before loading new one.
    // Prevents approved/locked state bleeding into the next record (prev/next nav).
    this.readonly     = false
    this.status       = {}
    this.enableSave   = this.schema.buttons?.showSave   ?? true
    this.enableDelete = this.schema.buttons?.showDelete ?? true
    // Clear any save-validation errors from a previous record/save attempt.
    // Without this, after "failed save → ListView → open another record" the
    // stale red borders + "X is required" messages persist on the new record.
    this.fieldValidationErrors = {}
    // Reset SQL expr cache so subsequent user edits re-run SQL fresh
    // (the loaded values own the current state — cache from newForm is stale)
    if (this._sqlExprTimer) { clearTimeout(this._sqlExprTimer); this._sqlExprTimer = null }
    this._sqlExprParamCache = {}
    this._svrValues = {}
    this._autoGenPrefixCache = {}
    // Pre-fetch noofrecords before loading so expr fields resolve correctly
    await this._prefetchSvrValues()
    // Suppress SQL expr / AutoGenerate re-resolution while loading.
    // Select fields fire resolvePendingSelectValues → setFieldValue → _debouncedResolveSQLExpr
    // as their options load — but on openForm the server values are authoritative.
    this.openRecordCount++   // signals field option hooks to reset their cache refs
    this._isOpenForm = true
    this._loadDsInFlight.clear()
    this._inflightPromises.clear()
    // Clear cached options from previous form open (new form) so SmartFields
    // don't autoSelect using stale options before fresh ones load.
    this.fieldOptions = {}
    this.fieldOptionSnapshots = {}
    // Drop pending Select values left over from the constructor's _initNew()/newForm():
    // e.g. ename = login_company (isReference expr) queued as a raw id. If kept, it looked like
    // an unresolved isReference field → OnDataLoad was re-fired → OnDataLoad ran twice.
    // openForm re-queues pendings for the loaded record's raw (non-object) values below.
    this.pendingSelectValues = {}
    this._pendingOnDataLoadRefire = false
    const res = await apiInstance.get(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}/${id}`)
    const data = res.data?.data ?? res.data
    if (!data) throw new Error('Record not found')

    // Build values from the flat response:
    // - scalar fields go directly into values
    // - grid docs: server returns rows under their tableName key (array)
    const gridTableNames = new Set(
      this.schema.documents.filter(d => d.asGrid).map(d => d.tableName)
    )
    const values: FormValues = { recid: id }
    for (const [k, v] of Object.entries(data)) {
      if (Array.isArray(v) && gridTableNames.has(k)) {
        // Coerce every cell in every grid row — PostgreSQL returns all values as strings
        values[k] = (v as any[]).map(row => {
          if (!row || typeof row !== 'object') return row
          const coerced: any = {}
          for (const [fk, fv] of Object.entries(row)) coerced[fk] = coerceValue(fv)
          return coerced
        })
      } else if (!Array.isArray(v)) {
        // Coerce scalar field — "10000000000003" → 10000000000003, "true" → true, etc.
        values[k] = coerceValue(v)
      }
    }
    // ── Pre-populate fieldOptions from server-resolved FK objects ─────────────
    // If server returned { value, label } objects for Select fields (grid or header),
    // collect unique options and store them so SmartField can skip SQL fetch.
    const allSelectFields = this.schema.documents.flatMap(d => d.fields).filter(f =>
      f.modeOfEntry === 'Select' && f.selectMode === 'sql'
    )
    for (const f of allSelectFields) {
      const doc = this.schema.documents.find(d => d.fields.some(df => df.name === f.name))
      const optMap = new Map<string, any>()
      if (doc?.asGrid) {
        // Collect from all grid rows
        const rows: any[] = (values[doc.tableName] as any[]) ?? []
        rows.forEach(row => {
          const v = row[f.name]
          if (v && typeof v === 'object' && 'value' in v) optMap.set(String((v as any).value), v)
          else if (v && typeof v === 'string') optMap.set(v, { value: v, label: v })
        })
      } else {
        // Header field
        const v = values[f.name]
        if (v && typeof v === 'object' && 'value' in v) optMap.set(String((v as any).value), v)
        else if (v && typeof v === 'string' && v.trim()) optMap.set(v, { value: v, label: v })
      }
      if (optMap.size > 0) {
        this.storeFieldOptions(f.name, Array.from(optMap.values()), '')
      }
    }
    // Ensure grid tables that weren't in the response are initialised as empty arrays
    for (const doc of this.schema.documents.filter(d => d.asGrid)) {
      if (!values[doc.tableName]) values[doc.tableName] = []
    }
    // Load server-saved attachments if the API returns them
    this.attachments = (data.__attachments ?? []) as AttachmentType[]
    // Apply grid aggregates (tottotdebit, tottdsamt, …) BEFORE evaluating expr fields.
    // Without this, tot* variables are 0 when _evaluateExprFields runs, causing
    // aggregate-dependent header fields (totdebit = tottotdebit) to evaluate to 0.
    this.values = { ...values }
    this.originalValues = this._auditSnap(values)  // deep snapshot for the audit log diff (grids included)
    this._snapshotLinkKeys()

    // ── Populate pendingSelectValues for all header Select/FK fields ──────────
    // openForm sets this.values directly (bypassing setFieldValue), so
    // pendingSelectValues is never set. SmartField calls resolvePendingSelectValues
    // when its options load — if nothing is pending, dependent FK fields (Branch,
    // Party Ledger, etc.) stay blank on fresh form mounts (e.g. popup from report).
    const headerFields = this.schema.documents
      .filter(d => !d.asGrid)
      .flatMap(d => d.fields)
    for (const f of headerFields) {
      // Only include actual Select-mode fields — modeOfEntry must be 'Select'.
      // Fields with selectMode='list' but modeOfEntry='Input'/'Fill'/'Calculation' are
      // plain numeric FK columns (e.g. bfabricid, byarnid, styleid) — not dropdowns,
      // no options to resolve against. Including them causes false "pending FK" entries.
      const isSelectF = f.modeOfEntry === 'Select'
      if (isSelectF) {
        const raw = values[f.name]
        if (raw !== undefined && raw !== null && raw !== '') {
          if (typeof raw !== 'object') {
            // Trim PostgreSQL CHAR(n) padding so pending match works correctly
            const trimmed = typeof raw === 'string' ? raw.trim() : raw
            if (trimmed !== '') {
              this.pendingSelectValues = { ...this.pendingSelectValues, [f.name]: trimmed }
            }
          }
        }
      }
    }
    // ── Pre-register ONLY SVR-param-dependent chain fields in _loadDsInFlight ──
    // Fields WITH params (cstatename, clustername, city): pre-registered so
    // useFieldOptions skips them entirely — _resolveChainedPendingSelects handles them.
    // Fields WITHOUT params (companyname, areaname, etc.) must NOT be pre-registered —
    // they need to load their options so resolvePendingSelectValues can match FK ids
    // and trigger the chain. Only block fields whose params are all pending too.
    for (const f of headerFields) {
      const params: string[] = Array.isArray(f.sql?.params) ? f.sql.params : []
      if (f.modeOfEntry === 'Select' && f.sql?.sql?.trim() && params.length > 0 &&
          this.pendingSelectValues[f.name] !== undefined) {
        this._loadDsInFlight.add(f.name)
      }
    }

    for (const doc of this.schema.documents.filter(d => d.asGrid && !d.asPopGrid)) {
      this._applyGridAggregates(doc.tableName, values[doc.tableName] ?? [])
    }
    this.values = this._evaluateExprFields(this.values)
    this.dbOriginal = { ...this.values }
    this.isNew = false
    this.modified = false
    this.status = {}
    this.formMode = 'page'
    // Batch pre-notify calls into one notify so SmartFields mount exactly once
    this.batchNotify(() => {
      this.setSaveControl(this.evalSaveCtrl())
      this.setDeleteControl(this.evalDeleteCtrl())
      this.cancelControl = this.evalCancelCtrl()
      this.setReadOnly(this.evalReadonlyCtrl())
      // Permission override: canEdit=false forces readonly even if schema says editable
      if (!this.permCanEdit) this.readonly = true
      // Cancelled record: view only
      if (this.isCancelled) this.setReadOnly(true)
    })
    void this.runSchemeActions(ACTION_EVENT.OnBeforeDataLoad)
    // If there are isReference fields still pending (options not yet loaded),
    // schedule a re-fire of OnDataLoad after they resolve so action scripts
    // like "if (mparent) { const _m = mparent.value; _m['MCODE'] ... }" work.
    // resolvePendingSelectValues checks this flag and re-fires when all resolved.
    const hasIsRefPending = Object.keys(this.pendingSelectValues).some(fn => {
      const fSchema = this.schema.documents.flatMap(d => d.fields).find(f => f.name === fn)
      return fSchema?.isReference === true
    })
    if (hasIsRefPending) {
      this._pendingOnDataLoadRefire = true
    }
    void this.runSchemeActions(ACTION_EVENT.OnDataLoad)
    await this.fireEvent('onUserFormLoadRecord')
    // DC events run when script is present (fireDCEvent checks internally)
    for (const doc of this.schema.documents) {
      this.fireDCEvent(doc.name, 'onDocumentLoad')
    }
    // NOTE: resolveSQLExprFields() is intentionally NOT called here.
    // On openForm, all field values (including exprMode:'sql' fields like voucher_prefix,
    // finyear) are already loaded from the server with their correct saved values.
    // Re-running SQL expr fields would:
    //   1. Fire unnecessary API calls
    //   2. Risk overwriting the loaded values with re-computed ones
    // Select field options are loaded on-demand by useFieldOptions in FieldComponents
    // when the form renders — FK ids resolve to display labels via resolvePendingSelectValues.

    // Fire API calls triggered on data load
    await this._runApiCalls(ACTION_EVENT.OnDataLoad)

    // Batch-resolve all grid row isReference Select FK ids → option objects.
    // This covers inactive rows (which never mount SmartField) and FK ids that
    // differ across rows (e.g. etaxcode GST 12% in row 4 vs GST 5% in row 1).
    await this._resolveGridSelectValuesOnLoad()

    // Lift the openForm guard AFTER a short delay so that all in-flight Select option
    // fetches (which fire resolvePendingSelectValues → setFieldValue synchronously on
    // mount) have completed before we allow _debouncedResolveSQLExpr to run again.
    // 500ms covers the typical async option-load round-trip on fast connections.
    // Two-pass grid select resolve:
    // Pass 1 (above) runs immediately — resolves fields whose params are plain
    //   row values or header primitives (dimfor, natofpay, tdssection, …).
    // Pass 2 runs after the 500ms guard — by then header isReference Select fields
    //   (e.g. taxtype) have been resolved to full option objects by their SmartField
    //   components, so param extraction (TAXTYPE="GST" not FK id) works correctly.
    //   Already-resolved rows are skipped, so only rows missed in Pass 1 are retried.
    setTimeout(() => {
      this._isOpenForm = false
      this._loadDsInFlight.clear()
      this._inflightPromises.clear()
      this._resolveGridSelectValuesOnLoad().then(() => {
        // Force notify after Pass 2 so active-row SmartFields re-render
        // with the newly populated fieldOptions (dropdown items).
        this.notify()
      })
    }, 800)
  }

  // ── partitionFilter ───────────────────────────────────────────────────────
  /**
   * Form Properties → Table Partition → "ListView / Search filter": when set (e.g. login_finyear),
   * ListView and Search show only rows whose partition field equals that application
   * parameter / variable — PostgreSQL then reads just that partition. null = no filter.
   */
  partitionFilter(): { field: string; value: any } | null {
    const p: any = (this.schema as any).partition
    if (!p?.enabled || !p.field || !p.filterVar) return null
    // live variables first (the financial year may be changed in the Parameter window while the form is open)
    const vars: Record<string, any> = { ...(this.appVars ?? {}), ...(this._appVarsRef?.current ?? {}) }
    const key = Object.keys(vars).find(k => k.toLowerCase() === String(p.filterVar).toLowerCase())
    let v = key !== undefined ? vars[key] : undefined
    if (v && typeof v === 'object' && 'value' in v) v = v.value
    if (v === undefined || v === null || v === '') return null
    return { field: String(p.field), value: v }
  }

  // ── searchRecords ─────────────────────────────────────────────────────────
  async searchRecords(params: Record<string, any>): Promise<any[]> {
    const res = await apiInstance.post(
      `/api/app-users/${this.appName}/form/${this.schema.name.trim()}/find`,
      { param: params, partition: this.partitionFilter() }
    )
    return res.data?.data ?? []
  }

  // ── listRecords ───────────────────────────────────────────────────────────
  async listRecords(params: Record<string, any> = {}): Promise<any[]> {
    const res = await apiInstance.post(
      `/api/app-users/${this.appName}/form/${this.schema.name.trim()}/find`,
      { param: params, partition: this.partitionFilter() }
    )
    return res.data?.data ?? []
  }

  // ── _buildSavePayload ─────────────────────────────────────────────────────
  /** table → row id → subkey<dc>, copied (not referenced) when a record is loaded/saved. */
  private _linkKeys: Record<string, Record<string, any>> = {}
  private _snapshotLinkKeys() {
    const snap: Record<string, Record<string, any>> = {}
    for (const d of this.schema.documents.filter(x => x.asGrid || x.asPopGrid)) {
      const keyF = `subkey${d.name}`, idF = `${d.tableName}id`
      if (!d.fields.some(f => f.name === keyF)) continue
      const m: Record<string, any> = {}
      for (const r of ((this.values[d.tableName] as any[]) ?? [])) {
        const id = r?.[idF], k = r?.[keyF]
        if (id !== null && id !== undefined && Number(id) > 0 && k !== null && k !== undefined && k !== '') m[String(id)] = k
      }
      snap[d.tableName] = m
    }
    this._linkKeys = snap
  }
  /**
   * Put back the loaded subkey<dc> of every SAVED row, whatever path changed it
   * (several code paths assign this.values directly, bypassing setGridRows).
   * Runs before every notify(), so the UI and the save never see a changed key.
   */
  private _restoreLinkKeys() {
    const tables = Object.keys(this._linkKeys)
    if (!tables.length) return
    for (const tbl of tables) {
      const map = this._linkKeys[tbl]
      if (!map || !Object.keys(map).length) continue
      const d = this.schema.documents.find(x => x.tableName === tbl)
      if (!d) continue
      const keyF = `subkey${d.name}`, idF = `${tbl}id`
      const rows = this.values[tbl] as any[]
      if (!Array.isArray(rows)) continue
      let fixed: any[] | null = null
      rows.forEach((r, i) => {
        const id = r?.[idF]
        const k = id !== null && id !== undefined ? map[String(id)] : undefined
        if (k !== undefined && r[keyF] !== k) {
          if (!fixed) fixed = [...rows]
          fixed[i] = { ...r, [keyF]: k }
          if ((window as any).__CSS_DEBUG_POP__) console.warn(`[linkKey] restored ${tbl}.${keyF} ${r[keyF]} → ${k}`)
        }
      })
      if (fixed) this.values = { ...this.values, [tbl]: fixed }
    }
  }

  /** subkey<dc> of a row as loaded from the server, or undefined for new rows. */
  private _savedLinkKey(tableName: string, _keyF: string, row: any): any {
    const id = row?.[`${tableName}id`]
    if (id === null || id === undefined || id === '' || Number(id) <= 0) return undefined
    return this._linkKeys[tableName]?.[String(id)]
  }

  private _buildSavePayload() {
    // Helper: unwrap option object → FK primitive, and coerce empty strings to null
    // for numeric/date fields so PostgreSQL never receives "" for a typed column.
    const unwrap = (v: any, field?: IField) => {
      if (v === null || v === undefined) return null
      // _pending_: register image — pass to server which saves file and stores path
      // Server's processImageFields() handles this prefix
      // _grid_img_: prefix = grid image — pass as-is to server which handles save
      if (typeof v === 'object' && 'value' in v) {
        const unwrapped = v.value
        // Coerce empty FK value to null
        if (unwrapped === '' || unwrapped === null || unwrapped === undefined) return null
        return unwrapped
      }
      // Empty string → null for numeric and date fields (PostgreSQL rejects "" for these types)
      if (v === '') {
        if (field && (field.fieldType === 'numeric' || field.fieldType === 'date' ||
          field.fieldType === 'datetime')) return null
        return null   // treat ALL empty strings as null for DB safety
      }
      // isReference field with a plain string/number value (not yet resolved to option object):
      // look up the FK id from cached fieldOptions so the correct numeric id is saved,
      // not the display name string (e.g. 'Champion Soft Solutions' → 10000000000003).
      if (field?.isReference && (typeof v === 'string' || typeof v === 'number')) {
        const opts: any[] = this.fieldOptions[field.name] ?? []
        if (opts.length) {
          const str = String(v).toLowerCase().trim()
          const match = opts.find((o: any) =>
            String(o.value) === String(v) ||
            String(o.label ?? '').toLowerCase() === str
          )
          if (match) return match.value
          // No match in options — if value looks numeric it may already be the FK id
          const num = Number(v)
          if (!isNaN(num) && String(v).trim() !== '') return num
        } else {
          // Options not loaded — if value looks numeric treat as FK id
          const num = Number(v)
          if (!isNaN(num) && String(v).trim() !== '') return num
          // Options not loaded AND value is non-numeric string (e.g. company='CHAMPION SOFT SOLUTIONS'
          // written by _evaluateExprFields from login_company appVar). Fall back to dbOriginal
          // which has the raw FK from the last server load, or check pendingSelectValues.
          // This prevents sending a label string to a FK bigint column → null constraint violation.
          const orig = (this.dbOriginal as any)?.[field.name]
          const pending = this.pendingSelectValues[field.name]
          const fallback = orig ?? pending ?? null
          if (fallback !== null && fallback !== undefined) {
            const fnum = Number(fallback)
            if (!isNaN(fnum) && String(fallback).trim() !== '') return fnum
          }
          // Last resort: return null rather than a label string that will cause a DB type error
          if (typeof v === 'string' && isNaN(Number(v))) return null
        }
      }
      return v
    }

    // ── Header fields: merge ALL non-grid docs into one flat record per table ─
    // Multiple docs (dc1, dc3) may share the same tableName — collect them all.
    // mapfield:true fields are excluded — they are updated ONLY via sdMap arithmetic
    // on the server. Sending a stale client-side value would overwrite sdMap updates
    // that happened between the time this user loaded the record and saved it.
    const headerData: Record<string, any> = {}
    for (const doc of this.schema.documents.filter(d => !d.asGrid)) {
      for (const f of doc.fields.filter(x => x.saveControl)) {
        if ((f as any).mapfield === true) continue   // ← protected: sdMap-only field
        headerData[f.name] = unwrap(this.values[f.name], f)
      }
    }

    // ── Grid docs: one array per tableName ────────────────────────────────────
    const gridData: Record<string, any[]> = {}
    const masterTableName = this.schema.documents.find(d => !d.asGrid)?.tableName
      ?? this.schema.name.trim()

    for (const doc of this.schema.documents.filter(d => d.asGrid)) {
      const rows: any[] = (this.values[doc.tableName] || []).map((row: any) => {
        const r: any = {}
        for (const f of doc.fields.filter(x => x.saveControl)) {
          r[f.name] = unwrap(row[f.name], f)
        }
        // Always include the grid row PK (0 for new rows)
        r[`${doc.tableName}id`] = row[`${doc.tableName}id`] ?? 0
        // A SAVED row's link key (subkey<dc>) must never change — its pop-grid rows
        // point to it (subno<popdc>). Whatever changed it in the UI, save the loaded one.
        const keyF = `subkey${doc.name}`
        const savedKey = this._savedLinkKey(doc.tableName, keyF, row)
        if (savedKey !== undefined && r[keyF] !== savedKey) {
          console.warn(`[save] ${doc.tableName}.${keyF} changed on a saved row (${r[keyF]} → kept ${savedKey})`)
          r[keyF] = savedKey
        }
        // Include FK back to master table (filled in server after INSERT)
        r[`${masterTableName}id`] = row[`${masterTableName}id`] ?? this.recid
        return r
      })
      gridData[doc.tableName] = rows
    }

    return {
      ...headerData,
      ...gridData,
      [`${masterTableName}id`]: this.recid,
    }
  }


  // ── _buildSDMapPayload ────────────────────────────────────────────────────
  // Builds the sdMap rows/oldRows arrays from the saved data.
  // These are sent WITH the form save request so the server runs the map
  // inside the same transaction — errors now roll back the whole save.
  _buildSDMapPayload(savedData: any, _operation: 'insert' | 'update' | 'delete', oldOriginal: FormValues = {}): {
    sdMaps: any[]; sdRows: any[]; sdOldRows: any[]
  } {
    const maps: any[] = this.schema.sdMap ?? []
    if (!maps.length) return { sdMaps: [], sdRows: [], sdOldRows: [] }

    // PER MAP: rows[i] = the rows of map i's own source DC — all its grid rows, or [header].
    // (A flat list made every map see every row: header maps counted grid rows with the same
    //  field name, and two maps on one grid DC counted its rows twice.)
    const hasOld = !!oldOriginal && Object.keys(oldOriginal).length > 0
    // A grid map's Condition may test a HEADER field (ynpo: "potype === 'REQUISTION'",
    // cutrn: "stktype === 'GOOD STOCK'"). Grid rows don't carry header fields, so each row
    // gets the header as __hdr — the server reads it only for the condition, never for the
    // arithmetic, and a field the row has itself always wins.
    const hdrOf = (o: any) => { const h: any = {}; for (const [k, v] of Object.entries(o || {})) if (!Array.isArray(v)) h[k] = v; return h }
    const hdrNew = hdrOf(savedData), hdrOld = hdrOf(oldOriginal)
    const withHdr = (list: any, h: any) => Array.isArray(list) ? list.map((r: any) => (r && typeof r === 'object') ? { ...r, __hdr: h } : r) : []
    const rows: any[][] = []
    const oldRows: any[][] = []
    for (const map of maps) {
      const doc = this.schema.documents.find((d: any) => d.name === map.sourceDcName)
      if (!doc) { rows.push([]); oldRows.push([]); continue }
      if (doc.asGrid) {
        const tbl = doc.tableName
        rows.push(withHdr(savedData[tbl], hdrNew))
        oldRows.push(withHdr(oldOriginal[tbl], hdrOld))
      } else {
        rows.push([savedData])
        oldRows.push(hasOld ? [oldOriginal] : [])
      }
    }

    return { sdMaps: maps, sdRows: rows, sdOldRows: oldRows }
  }

  // ── _executeSDMap (delete only) ───────────────────────────────────────────
  // For delete operations the main record is gone by the time we call this,
  // so we still use the standalone /sdmap endpoint (delete cannot be rolled back).
  async _executeSDMapDelete(oldOriginal: FormValues = {}) {
    const maps: any[] = this.schema.sdMap ?? []
    if (!maps.length) return
    const rows: any[] = []
    const oldRows: any[] = []
    let headerAdded = false
    for (const map of maps) {
      const dcName = map.sourceDcName
      const doc = this.schema.documents.find((d: any) => d.name === dcName)
      if (!doc) continue
      if (doc.asGrid) {
        const tbl = doc.tableName
        oldRows.push(...(Array.isArray(oldOriginal[tbl]) ? oldOriginal[tbl] : []))
        rows.push(...(Array.isArray(oldOriginal[tbl]) ? oldOriginal[tbl] : []))
      } else {
        if (!headerAdded) {
          oldRows.push(oldOriginal)
          rows.push(oldOriginal)
          headerAdded = true
        }
      }
    }
    try {
      await apiInstance.post(
        `/api/app-users/${this.appName}/sdmap`,
        { maps, rows, operation: 'delete', oldRows }
      )
    } catch (e: any) {
      console.warn('[FormService] sdMap delete error:', e?.message ?? e)
    }
  }

  // ── saveForm ──────────────────────────────────────────────────────────────
  // forceSave — bypasses modified check, used by OnDataLoad to save recalculated values
  async forceSave(opts: { fromScript?: boolean } = {}) {
    if (this.isSaving) return
    this.modified = true   // mark modified so canSave passes
    try { await this.saveForm(opts) } catch(e) { this.modified = false; throw e }
  }

  /** fromScript: called by an action script (form.save / form.forceSave …) — do not wait for field events */
  async saveForm(opts: { fromScript?: boolean } = {}) {
    if (this.readonly) throw new Error('Form is read-only')
    if (!this.canSave) throw new Error('Save not allowed')
    if (this.isSaving) throw new Error('Already saving')


    // ── DC allowEmpty validation ──────────────────────────────────────────
    // If any asGrid DC has allowEmpty:false and has 0 rows → block save
    for (const doc of this.schema.documents) {
      if (!doc.asGrid) continue
      if (doc.allowEmpty !== false) continue
      const rows: any[] = this.values[doc.tableName] ?? []
      console.debug('[save:dcValidate]', { docName: doc.name, tableName: doc.tableName, allowEmpty: doc.allowEmpty, rows: rows.length })
      if (rows.length === 0) {
        const dcLabel = (doc as any).caption || (doc as any).label || doc.name
        throw new Error(`"${dcLabel}" cannot be empty. Please add at least one row.`)
      }
    }

    await this._settlePendingCalcs(!opts.fromScript)   // the values validated and saved are the settled ones
    await this.onBeforeSave()

    this.isSaving = true
    this.notify()

    try {
      // Capture before save — isNew and dbOriginal change after the POST/PUT
      const wasNew     = this.isNew
      const oldOriginal = { ...this.dbOriginal }
      const auditChanges = (this.schema as any).auditLog ? this._auditChanges() : []
      const saveData = { ...this.dbOriginal, ...this._buildSavePayload() }
      // Build sdMap payload and include it in the save request so the server
      // runs it inside the same transaction — errors roll back the whole save.
      const sdMapPayload = this._buildSDMapPayload(saveData, wasNew ? 'insert' : 'update', oldOriginal)
      const payload = { data: saveData, mddata: [], ...sdMapPayload }
      let res: any
      if (this.isNew) {
        res = await apiInstance.post(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}`, payload)
      } else {
        res = await apiInstance.put(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}`, payload)
      }
      if (!res.data?.status) throw new Error(res.data?.error?.errMessage ?? 'Save failed')

      const { id, recid } = res.data.data ?? {}
      const newRecid = this.isNew ? id : recid
      this.values = { ...this.values, recid: newRecid }
      void this._auditPost(wasNew ? 'insert' : 'update', auditChanges, newRecid)
      const wasNew1 = this.isNew  // capture before reset
      this.dbOriginal = { ...this.values }
      this.originalValues = this._auditSnap(this.values)  // reset audit baseline after save
      this._snapshotLinkKeys()
      this.isNew = false
      this.modified = false
      this.fieldValidationErrors = {}  // clear save-validation errors on success
      this.setSaveControl(this.evalSaveCtrl())
      this.setDeleteControl(this.evalDeleteCtrl())
      this.cancelControl = this.evalCancelCtrl()
      this.setReadOnly(this.evalReadonlyCtrl())
      if (!this.permCanEdit) this.readonly = true
      if (this.isCancelled) this.setReadOnly(true)   // cancelled record: view only
      this.notify()
      await this.runSchemeActions(ACTION_EVENT.OnAfterSave, undefined, undefined, { recid: Number(newRecid), isNew: wasNew1 })
      await this.fireEvent('onUserFormSaveRecord')
      // Fire API calls triggered after save
      await this._runApiCalls(ACTION_EVENT.OnAfterSave)
      // Upload any pending register images now that recid is known
      await this._uploadPendingRegisterImages(Number(newRecid))
      // sdMap already ran inside the save transaction on the server — no separate call needed

      // ── Execute sdPost entries (PostPanel configurations) ─────────────────
      // sdPost was designed to run after save, posting current form data into
      // another target screen. It was previously defined but never executed.
      // DISABLED: the server already runs every sdPost of this form INSIDE the save
      // transaction (POST → executeSDPostsInTx, PUT → executeSDPostsUpdateInTx, appUsers.js).
      // Running them again here, outside the transaction, would insert a second target
      // record on every save (a duplicate stock row per GRN line). The block is kept only
      // as reference; saveClearForm never had it.
      const sdPosts: any[] = []
      if (sdPosts.length) {
        const savedValues = { ...this.values }
        for (const post of sdPosts) {
          // postControl: JS expression to decide whether to run this post
          if (post.postControl?.trim()) {
            try {
              const scope: Record<string, any> = { ...EXPR_BUILTINS, ...savedValues, recid: Number(newRecid) }
              const keys = Object.keys(scope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
              const vals = keys.map((k: string) => scope[k])
              // eslint-disable-next-line no-new-func
              const ok = new Function(...keys, `"use strict"; return (${post.postControl})`)(...vals)
              if (!ok) continue
            } catch { continue }
          }
          const targetApp  = post.appName?.trim()  || this.appName
          const targetPage = post.targetPage?.trim()
          if (!targetPage) continue
          const maps: any[] = post.maps ?? []
          // {token} in a map field's Default Value — resolved the same way the
          // script Post command resolves its literals: a plain {name} reads an
          // application variable, then a saved form value, then the source row;
          // anything else between the braces is evaluated as an expression. An
          // unresolved token is left as written so the mistake is visible.
          const postTok = (raw: any, rowScope?: Record<string, any>): any => {
            if (typeof raw !== 'string' || !raw.includes('{')) return raw
            const ctx: Record<string, any> = {
              ...EXPR_BUILTINS, ...(this.appVars ?? {}), ...savedValues, ...(rowScope ?? {}),
            }
            if (/^\{[\w]+\}$/.test(raw.trim())) {
              const v = ctx[raw.trim().slice(1, -1)]
              return v !== undefined && v !== null ? v : raw
            }
            return raw.replace(/\{([^}]+)\}/g, (_m: string, expr: string) => {
              const t = expr.trim()
              if (/^\w+$/.test(t)) {
                const v = ctx[t]
                return v !== undefined && v !== null ? String(v) : `{${t}}`
              }
              try {
                const keys = Object.keys(ctx).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
                // eslint-disable-next-line no-new-func
                const r = new Function(...keys, `"use strict"; return (${t})`)(...keys.map(k => ctx[k]))
                return r !== undefined && r !== null ? String(r) : ''
              } catch { return `{${t}}` }
            })
          }
          try {
            // Load target schema for defaults + expr fields
            let exprFields: any[] = []
            let defaults: Record<string, any> = {}
            let headerNames: string[] = []
            try {
              const sres = await apiInstance.get(`/api/app-users/${targetApp}/forms/${targetPage}`)
              const tschema = sres.data?.data ?? sres.data ?? {}
              const headerFields = (tschema.documents ?? [])
                .filter((d: any) => !d.asGrid && !d.asPopGrid)
                .flatMap((d: any) => d.fields ?? [])
              headerNames = headerFields.map((f: any) => f.name).filter(Boolean)
              exprFields  = headerFields.filter((f: any) => (f.exprMode === 'expr' && f.expression || f.exprMode === 'amountinwords') && f.name)
              for (const f of headerFields) {
                if (f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '')
                  defaults[f.name] = f.defaultValue
              }
            } catch { /* proceed without schema */ }

            // Build grid rows from source DCs using map definitions
            const isGridMaps = maps.length > 0 && 'dcname' in (maps[0] ?? {})
            if (isGridMaps) {
              // PostMapGridObject: each map entry = one source DC → grid rows in target
              for (const gridMap of maps) {
                const srcDC   = gridMap.dcname as string
                const srcTbl  = this.schema.documents.find((d: any) => d.name === srcDC)?.tableName ?? srcDC
                const srcRows: any[] = (this.values[srcTbl] as any[]) ?? []
                // rowControl: expression to filter source rows
                const rc = gridMap.rowControl?.trim()
                for (const srcRow of srcRows) {
                  if (rc) {
                    try {
                      const rscope = { ...EXPR_BUILTINS, ...savedValues, ...srcRow }
                      const rkeys  = Object.keys(rscope).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k))
                      const rvals  = rkeys.map((k: string) => rscope[k])
                      // eslint-disable-next-line no-new-func
                      const ok = new Function(...rkeys, `"use strict"; return (${rc})`)(...rvals)
                      if (!ok) continue
                    } catch { continue }
                  }
                  const data: Record<string, any> = {}
                  for (const [k, dv] of Object.entries(defaults)) data[k] = postTok(dv, srcRow)
                  for (const mf of (gridMap.fields as any[])) {
                    if (!mf?.targetField) continue
                    const v = mf.sourceField ? (srcRow[mf.sourceField] ?? savedValues[mf.sourceField]) : undefined
                    // the map's own Default Value is the fallback — it was never
                    // read before, so {login_company} and friends never arrived
                    if (v !== undefined && v !== null && v !== '') data[mf.targetField] = v
                    else if (mf.defaultValue !== undefined && mf.defaultValue !== null && mf.defaultValue !== '')
                      data[mf.targetField] = postTok(mf.defaultValue, srcRow)
                    else if (v !== undefined) data[mf.targetField] = v
                  }
                  // Evaluate expr fields
                  if (exprFields.length) {
                    const es: Record<string, any> = {}
                    for (const n of headerNames) es[n] = null
                    Object.assign(es, savedValues, srcRow, data)
                    for (const ef of exprFields) {
                      if (data[ef.name] != null) continue
                      try { const v = evalExpr(ef.expression, es); if (v != null) { data[ef.name] = v; es[ef.name] = v } } catch { /* skip */ }
                    }
                  }
                  try {
                    await apiInstance.post(`/api/app-users/${targetApp}/form/${targetPage}`, { data, mddata: [] })
                  } catch (e: any) {
                    console.warn('[sdPost grid]', post.postName, srcDC, e?.message)
                  }
                }
              }
            } else {
              // PostMapObject: flat header-to-header mapping → one row posted
              const data: Record<string, any> = {}
              for (const [k, dv] of Object.entries(defaults)) data[k] = postTok(dv)
              for (const mf of (maps as any[])) {
                if (!mf?.targetField) continue
                const v = mf.sourceField ? savedValues[mf.sourceField] : undefined
                if (v !== undefined && v !== null && v !== '') data[mf.targetField] = v
                else if (mf.defaultValue !== undefined && mf.defaultValue !== null && mf.defaultValue !== '')
                  data[mf.targetField] = postTok(mf.defaultValue)
                else if (v !== undefined) data[mf.targetField] = v
              }
              if (exprFields.length) {
                const es: Record<string, any> = {}
                for (const n of headerNames) es[n] = null
                Object.assign(es, savedValues, data)
                for (const ef of exprFields) {
                  if (data[ef.name] != null) continue
                  try { const v = evalExpr(ef.expression, es); if (v != null) { data[ef.name] = v; es[ef.name] = v } } catch { /* skip */ }
                }
              }
              try {
                await apiInstance.post(`/api/app-users/${targetApp}/form/${targetPage}`, { data, mddata: [] })
              } catch (e: any) {
                console.warn('[sdPost]', post.postName, e?.message)
              }
            }
          } catch (e: any) {
            console.warn('[sdPost outer]', post.postName, e?.message)
          }
        }
      }

      // Notify the app AFTER all post-save work (OnAfterSave scheme actions,
      // events, API calls, sdMap, sdPost). Critical for the POS session screens: the
      // slogou OnAfterSave runDDL must close the session while the auth token is
      // still valid — only then may the listener log the user out. (slogin uses
      // this to open the session + load the menu.)
      emit('onFormSaved', this.schema.name.trim())
      return Number(newRecid)   // ← return new recid so callers can upload attachments
    } finally {
      this.isSaving = false
      this.notify()
    }
  }

  /**
   * saveClearForm — mirrors BSS FormService.saveClearForm.
   * Saves, fires onUserFormSaveRecord, then resets to a new form.
   * Returns the final saved data object (useful for "Save & New" workflows).
   */
  async saveClearForm(): Promise<FormValues> {
    if (this.readonly) throw new Error('Form is read-only')
    if (!this.canSave) throw new Error('Save not allowed')
    if (this.isSaving) throw new Error('Already saving')

    // ── DC allowEmpty validation ──────────────────────────────────────────
    // If any asGrid DC has allowEmpty:false and has 0 rows → block save
    for (const doc of this.schema.documents) {
      if (!doc.asGrid) continue
      if (doc.allowEmpty !== false) continue
      const rows: any[] = this.values[doc.tableName] ?? []
      console.debug('[save:dcValidate]', { docName: doc.name, tableName: doc.tableName, allowEmpty: doc.allowEmpty, rows: rows.length })
      if (rows.length === 0) {
        const dcLabel = (doc as any).caption || (doc as any).label || doc.name
        throw new Error(`"${dcLabel}" cannot be empty. Please add at least one row.`)
      }
    }

    await this._settlePendingCalcs()
    await this.onBeforeSave()

    this.isSaving = true
    this.notify()

    let savedData: FormValues = {}
    try {
      const wasNew      = this.isNew
      const oldOriginal = { ...this.dbOriginal }
      const auditChangesClear = (this.schema as any).auditLog ? this._auditChanges() : []
      const saveDataClear = { ...this.dbOriginal, ...this._buildSavePayload() }
      savedData = saveDataClear
      const sdMapPayloadClear = this._buildSDMapPayload(saveDataClear, wasNew ? 'insert' : 'update', oldOriginal)
      const payload = { data: saveDataClear, mddata: [], ...sdMapPayloadClear }
      let res: any
      if (this.isNew) {
        res = await apiInstance.post(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}`, payload)
      } else {
        res = await apiInstance.put(`/api/app-users/${this.appName}/form/${this.schema.name.trim()}`, payload)
      }
      if (!res.data?.status) throw new Error(res.data?.error?.errMessage ?? 'Save failed')

      const { id: savedId, recid: savedRecid } = res.data.data ?? {}
      const wasNew2 = this.isNew  // capture before newForm() resets it
      const newRecid = this.isNew ? savedId : savedRecid
      // Update values.recid so OnAfterSave scope has the real recid
      this.values = { ...this.values, recid: newRecid }
      void this._auditPost(wasNew ? 'insert' : 'update', auditChangesClear, newRecid)

      await this.runSchemeActions(ACTION_EVENT.OnAfterSave, undefined, undefined, { recid: Number(newRecid ?? 0), isNew: wasNew2 })
      await this.fireEvent('onUserFormSaveRecord')
      // sdMap already ran inside the save transaction on the server
      // Notify AFTER post-save work so session-closing runDDL runs before logout.
      emit('onFormSaved', this.schema.name.trim())
      await this.newForm()          // Reset after successful save
      // Merge server response (which carries `id` and `recid` for new records)
      // into the returned payload — callers need the new recid to upload
      // attachments to the correct record path.
      return { ...savedData, ...(res.data?.data ?? {}) }
    } finally {
      this.isSaving = false
      this.notify()
    }
  }

  // ── deleteForm ────────────────────────────────────────────────────────────
  async deleteForm() {
    if (this.isNew) throw new Error('No record to delete')
    if (!this.canDelete) throw new Error('Delete not allowed')
    if (this.isDeleting) throw new Error('Already deleting')

    const proceed = await this.runSchemeActions(ACTION_EVENT.OnBeforeDelete)
    if (!proceed) return
    await this.fireEvent('onUserFormBeforeDeleteRecord')

    this.isDeleting = true
    this.notify()
    try {
      const res = await apiInstance.delete(
        `/api/app-users/${this.appName}/form/${this.schema.name.trim()}/${this.recid}`,
        { data: [] }
      )
      if (!res.data?.status) throw new Error(res.data?.error?.errMessage ?? 'Delete failed')
      void this._auditPost('delete', [], this.recid)

      // Delete attachment folder for this record from the server
      try {
        await apiInstance.delete(
          `/api/app-users/${this.appName}/forms/${this.schema.name.trim()}/${this.recid}/attachments`
        )
      } catch { /* ignore — attachments folder may not exist */ }

      // sdMap: the SERVER takes back what this record's maps added, inside the delete
      // transaction — no second reversal from here (it would subtract twice)
      void this.runSchemeActions(ACTION_EVENT.OnAfterDelete)
      await this.fireEvent('onUserFormDeleteRecord')
      // Fire API calls triggered after delete
      await this._runApiCalls(ACTION_EVENT.OnAfterDelete)
      await this.newForm()
    } finally {
      this.isDeleting = false
      this.notify()
    }
  }

  // ── print ─────────────────────────────────────────────────────────────────
  // Calls our Node proxy → ReportServer POST /api/report
  // ReportServer expects: { report, appname, screen, recordid, param (JSON string) }
  async print(printName: string, _silent = false) {
    const payload = this._buildSavePayload()
    let res
    try {
      res = await apiInstance.post(
        `/api/app-users/${this.appName}/report/print`,
        {
          report:    printName,
          appname:   this.appName,
          screen:    this.schema.name.trim(),
          recordid:  String(this.recid ?? ''),
          param:     JSON.stringify(payload),   // ReportServer expects JSON string
        },
        { responseType: 'arraybuffer' }         // Node proxy sends raw PDF buffer
      )
    } catch (e: any) {
      // Error bodies arrive as ArrayBuffer too — decode the server's JSON message
      let msg = e?.message || 'Print failed'
      try {
        const txt = new TextDecoder().decode(e?.response?.data)
        msg = JSON.parse(txt)?.message || msg
      } catch { /* keep generic message */ }
      throw new Error(msg)
    }
    // FastReport renderer sends a PDF, or HTML when FRX_OUTPUT=html (real text, own Print bar)
    const ct = String(res.headers?.['content-type'] ?? 'application/pdf').split(';')[0].trim() || 'application/pdf'
    const blob = new Blob([res.data], { type: ct === 'text/html' ? 'text/html;charset=utf-8' : ct })
    return URL.createObjectURL(blob)
  }

  // ── setFormMode ───────────────────────────────────────────────────────────
  setFormMode(mode: FormMode) {
    if (this.formMode === mode) return  // no change — don't trigger re-render
    this.formMode = mode
    if (mode === 'list') {
      // Clear ALL status badges when entering ListView
      // Clears: __deletecontrol__, __savecontrol__, and all custom OnDataLoad
      // statuses (e.g. 'Approved', 'Read Only', 'Approval Pending').
      this.status = {}
      this.readonly = false
      // Restore enableDelete/enableSave from schema defaults
      this.enableDelete = this.schema.buttons?.showDelete ?? true
      this.enableSave   = this.schema.buttons?.showSave   ?? true
    }
    this.notify()
  }
}

// ── evalCtrlExpr — exported for list view per-row ctrl evaluation ─────────────
// Evaluates a schema ctrl expression (delCtrl / saveCtrl) against a plain
// data row object. Returns true if the action is ALLOWED (same semantics as
// evalDeleteCtrl / evalSaveCtrl inside FormService).
export function evalCtrlExpr(expr: string | undefined, rowData: Record<string, any>): boolean {
  if (!expr || !expr.trim()) return true   // no expression = always allowed
  try {
    // Lowercase keys so cityname, CITYNAME, CityName all work
    // Unwrap option objects {value,label} and coerce binary strings T/F/true/false
    const scope: Record<string, any> = {}
    for (const k of Object.keys(rowData)) {
      const v = rowData[k]
      let resolved = v
      // Unwrap Select option objects → use primitive value
      if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        resolved = v.value
      }
      // Coerce boolean strings to JS booleans so delCtrl expressions work correctly.
      // Covers:
      //   PostgreSQL: lowercase 't'/'f' (returned by pg driver for boolean columns)
      //   Oracle/MSSQL: uppercase 'T'/'Y'/'F'/'N'
      //   JSON/string: 'true'/'false'
      // Without this, "request == true ? false : true" evaluates 't' == true → false
      // (string vs boolean) and returns true (delete allowed) for locked records.
      if (resolved === 't' || resolved === 'T' || resolved === 'Y' || resolved === 'true')  resolved = true
      else if (resolved === 'f' || resolved === 'F' || resolved === 'N' || resolved === 'false') resolved = false
      scope[k.toLowerCase()] = resolved
    }

    const keys = Object.keys(scope)
    const vals = keys.map(k => scope[k])
    // eslint-disable-next-line no-new-func
    const result = new Function(...keys, `"use strict"; try { return (${expr}) } catch(e) { return true }`)(...vals)
    return !!result
  } catch {
    return true   // expression error = allow (fail open, same as FormService)
  }
}