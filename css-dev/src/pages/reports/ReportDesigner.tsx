import { useState, useCallback, useRef, useEffect, Fragment } from 'react'
import MonacoEditor from '@monaco-editor/react'
import toast from 'react-hot-toast'
import { executeSQLWithParams, executeSQL, getForms, getReports, getFormData, getReportData, getPlugins } from '../../api'
import { useAuthStore } from '../../store/auth'
import { useEditLock, EditLockBanner } from '../../hooks/useEditLock'

// ── decodePgTypeModifier ───────────────────────────────────────────────────────
// The execute-sql endpoint returns `byteSize = f.columnLength` which is
// PostgreSQL's typeModifier (atttypmod) from the row description wire packet.
//
// Encoding conventions:
//   VARCHAR(N) / CHAR(N)   → atttypmod = N + 4  (VARHDRSZ)
//   NUMERIC(p, s)          → atttypmod = ((p << 16) | s) + 4
//   Integer / Float / Date → atttypmod = -1  (no modifier)
//
// Returns { colWith, colDecimal } suitable for ColumnData.
function decodePgTypeModifier(
  dbTypeName: string,
  byteSize: number | undefined,
): { colWith: number; colDecimal: number } {
  const tname = (dbTypeName || '').toUpperCase()

  if (byteSize == null || byteSize <= 0) {
    // No modifier — use sensible defaults per type
    if (tname === 'NUMBER' || tname === 'FLOAT') return { colWith: 18, colDecimal: 0 }
    if (tname === 'DATE' || tname === 'TIMESTAMP') return { colWith: 100, colDecimal: 0 }
    return { colWith: 100, colDecimal: 0 }
  }

  if (tname === 'VARCHAR2' || tname === 'CHAR') {
    // N + 4  →  N
    const n = byteSize - 4
    return { colWith: n > 0 && n < 2000 ? n : 100, colDecimal: 0 }
  }

  if (tname === 'NUMBER' || tname === 'FLOAT') {
    // ((precision << 16) | scale) + 4
    const raw = byteSize - 4
    if (raw > 0) {
      const precision = (raw >> 16) & 0xffff
      const scale     = raw & 0xffff
      return {
        colWith:    precision > 0 ? precision : 18,
        colDecimal: scale     > 0 ? scale     : 0,
      }
    }
    return { colWith: 18, colDecimal: 0 }
  }

  return { colWith: 100, colDecimal: 0 }
}

// ── Interfaces ────────────────────────────────────────────────────────────────
export interface ParamData {
  paramName: string
  paramCaption: string
  paramDataType: 'character' | 'numeric' | 'date' | 'binary'
  paramWith: number
  paramDecimal: number
  paramModeOfEntry: 'Input' | 'Select' | 'MutiSelect' | 'Button'
  paramDefaultValue: string
  paramExpression: string
  paramHidden: boolean
  paramSql: string
  pindex: number
  parent: string
  listType: 'sql' | 'list'
  paramList: string
  paramType: 'sql' | 'custom'
  paramButtonAction?: string  // setParamValue action script for Button type
  paramButtonBg?: string      // button background — a colour, or 'theme' (the app's theme colour); empty = #0747bd
  paramButtonColor?: string   // button text color
  /** conditional colours: the first rule whose condition is true sets the button's colours */
  paramButtonRules?: { condition: string; bg?: string; color?: string }[]
  liveSearch?: boolean   // when true, re-queries server as user types instead of client-side filter
}

export interface ColumnData {
  cname: string
  caption: string
  dataType: 'character' | 'numeric' | 'date' | 'image'
  colWith: number
  colDecimal: number
  alignment: 'center' | 'right' | 'left'
  colorPick: string
  fontPick: string | null
  colLink: {
    lname: string; lcolName: string; ltype: string | null
    lstrName: string | null; lcate: string; popUp: boolean
    refOnClose: boolean; isdynamic: boolean
    openType?: 'Popup' | 'Tab' | 'DrillDown'
    popupWidth?: number; popupHeight?: number
    dymValCol: string | null; dymScrCol: string | null
    mapFields: { lpname: string; lvalue: string; type?: string; lcol?: string }[]
  }
  colConditional: string | null
  condFormat: GroupCondFmt[]
  mapFields: { lpname: string; lvalue: string }[]
  expression: string | null
  colexpression: string        // computed expression shown in report cell (e.g. "qty * rate")
  isManual: boolean            // true = user-added column; false = SQL-detected column
  runningTotal: boolean
  displayToatl: boolean
  hidden: boolean
  allowSort: boolean       // column is sortable in the viewer
  allowFilter: boolean     // column shows filter icon in the viewer
  allowResize: boolean     // column header is drag-resizable in the viewer
  colAction?: string       // action name to trigger on cell click (field must be CurrentRow)
  noRepeat?: boolean       // rowSpan this column — don't repeat same value per consecutive row
  zeroOff?: boolean        // blank the cell when the (numeric) value is 0
  applyComma?: boolean     // thousands separator for numbers (default true): 12,500.00 vs 12500.00
  editableCell?: boolean   // (manual columns only) make cell editable in viewer
  cellEnterAction?: string // (manual columns only) action to run when Enter pressed in editable cell
  cellEditMode?: 'input' | 'select'   // editable cell: free entry or a dropdown
  cellListType?: 'sql' | 'list'       // select: options from an SQL query or a fixed list
  cellSql?: string                    // select/sql: 1st column = value, 2nd = label; :param / :rowColumn / :appVariable
  cellList?: string                   // select/list: comma-separated values
  cindex: number
  colGroup?: string
  stackCols?: string[]   // other columns shown below this column's value in css-app (smaller, grey)
  stackCaption?: boolean // CARD view + Next line: stacked values show their column caption ("Voucher Date: 04-10-2026")
  stackInline?: boolean  // stacked values on the SAME line as the value (default: each on the next line)
  stackSep?: string      // split this column's value at this separator: first part main, the rest stacked below
  format?: any
}

export interface ExtraFooterItem {
  id: string
  column: string    // numeric column cname
  formula: string   // JS expression; column sums in scope e.g. dramount*0.18
}
export interface ExtraFooterRow {
  id: string
  caption: string
  captionCol: string          // column where caption is displayed
  items: ExtraFooterItem[]
}
export interface GroupData {
  id: string
  groupName: string
  displayCol?: string
  footerName?: string
  footerCol?: string
  showCount?: 'header' | 'footer' | 'both'
  totalIn?: 'header' | 'footer' | 'both'
  extraFooter?: boolean
  extraFooterRows?: ExtraFooterRow[]
  noRepeat?: boolean   // rowSpan group column data in viewer — don't repeat same value per row
  defaultCollapse?: boolean  // collapse this group by default when report loads
}

export interface GroupCondFmt {
  id: string
  condition: string
  foreColor: string
  backColor: string
  fontSize: number
  bold: boolean
  italic: boolean
  underline: boolean
  indent: number
}
export interface PivotData { id: string; name: string; type: 'Pivot Column' | 'Value Column'; column: string; role?: 'row' | 'column' | 'measure' | 'kind'; kind?: 'dim' | 'measure'; agg?: 'sum' | 'count' | 'avg' | 'min' | 'max' | 'value'; orderBy?: string; orderDir?: 'asc' | 'desc'; split?: string }   // split: a value like "A|B|C" → one row per part (parts of split fields pair up by position)   // orderBy (ROWS / COLUMNS): sort this field's values by a column ('' = data order)   // role 'kind': the column is used as a Dimension / Measure regardless of its data type
export interface PvViewData { id: string; name: string; caption: string; fields: PivotData[]; defaultType?: 'bar' | 'stacked' | 'line' | 'area' | 'pie'; title?: string }
export interface TaskData  { key: string; caption: string; type: 'Group' | 'Task'; group?: string; action?: string; bg?: string; color?: string }
export interface ReportLinkMapField { id: string; lpname: string; lcol: string; lvalue: string }

export type ReportCmdType = 'if' | 'elseif' | 'else' | 'end' | 'eachrow' | 'variable' | 'message' | 'expression' | 'sql' | 'api' | 'link' | 'post' | 'refresh' | 'plugin' | 'view'

export interface ReportActionCommand {
  id: string
  type: ReportCmdType
  title: string
  // if / elseif
  condition?: string
  // each row
  eachRowTarget?: string
  // variable
  varName?: string
  varValue?: string
  // message
  messageText?: string
  // expression (script)
  script: string
  // sql
  sqlScript?: string
  // api
  apiUrl?: string
  apiMethod?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  apiBody?: string
  apiResultVar?: string
  // plugin (call a server plugin)
  pluginId?: string
  pluginAction?: string
  pluginParam?: string
  pluginResultVar?: string
  pluginApp?: string
  // refresh
  refreshTarget?: 'page' | 'data'
  // view — Set View (Table / Card / Pivot / Chart [+ a named Pivot / Chart config]) or Get View (current view → a variable)
  viewMode?: 'set' | 'get'
  viewName?: 'table' | 'card' | 'pivot' | 'chart'
  viewConfig?: string
  viewResultVar?: string
  // link — mirrors ColumnData.colLink exactly
  linkLtype?: 'screen' | 'report' | ''
  linkIsDynamic?: boolean
  linkScreen?: string
  linkLcate?: string
  linkOpenType?: 'Popup' | 'Tab' | 'DrillDown'
  linkPopupWidth?: number; linkPopupHeight?: number
  linkRefOnClose?: boolean
  linkMapFields?: ReportLinkMapField[]
  // post — POST data to a screen (form save endpoint)
  postScreen?: string
  postSourceVar?: string
  postMapFields?: ReportLinkMapField[]
  postResultVar?: string
  postErrorVar?: string
  postBatchSize?: number    // rows per batch (default 10); pause postDelay ms between batches
  postDelay?: number        // ms delay between batches (default 300)
}

export interface ReportAction {
  id: string
  name: string
  caption: string
  event: 'OnParameterDone' | 'OnClick'
  field: 'SelectedRow' | 'CurrentRow' | 'None'
  refreshOnSave?: boolean
  commands: ReportActionCommand[]
}

export interface IViewData {
  iviewId?: number
  rname: string; rcaption: string; sqlData: string
  paramData: ParamData[]; column: ColumnData[]
  groups: GroupData[]; grandTotal: boolean; hiddenCBox: boolean
  rowHeight: number; loadFormData: string
  exportExcel: boolean; showColumn: boolean; autoFitColumn: boolean
  altRowColor?: boolean   // alternate rows tinted with the app theme colour in css-app
  exportMenu?: boolean    // css-app Export ▾ menu: Excel, CSV, PDF, JSON, XML, Image
  viewToggleHidden?: boolean       // css-app: hide the Table / Card toggle button (default true)
  tableCardView?: 'table' | 'card' // css-app: opens as Table or Cards (default table)
  cardsPerRow?: number             // css-app Card view on desktop: cards in one row (default 1; phones 1)
  cardHideEmpty?: boolean          // css-app Card view: leave out fields with no value (default true)
  cardRowNo?: boolean              // css-app Card view: show the row number in each card (default false)
  cardCollapse?: 'none' | 'expanded' | 'collapsed'  // css-app Card view: ▾/▸ to collapse a card to its first line
  cardCollapseRow?: boolean        // css-app Card view: cards of one row open / close together
  /** Show column-level search inputs below the header row */
  columnSearch?: boolean
  showPivotChart?: boolean            // legacy: Pivot and Chart together (kept = showPivot || showChart for older viewers)
  showPivot?: boolean                 // toolbar Pivot button / Pivot table tab
  showChart?: boolean                 // toolbar Chart button / Chart tab
  pivotUserConfig?: boolean           // false → css-app Pivot view: no Show Fields / ⚙ Fields / Clear all (default true)
  chartUserConfig?: boolean           // false → css-app Chart view: no Show Fields / ⚙ Fields / Clear all (default true)
  defaultView?: 'table' | 'pivot' | 'chart'
  viewSwitch?: 'default' | 'onebyone' | 'tabs'   // css-app: Table / Pivot / Chart — toolbar buttons (default) · all one below the other · tabs
  /** Several named Pivot configs (css-app: the user picks one). The first one is also kept in `pivot`. */
  pivotViews?: PvViewData[]
  /** Several named Chart configs (css-app: the user picks one). The first one is also kept in `chartConfig`. */
  chartViews?: PvViewData[]
  pivotViewsMode?: 'dropdown' | 'tabs'   // css-app: pick a Pivot config from a dropdown (one by one) or tabs
  chartViewsMode?: 'dropdown' | 'tabs'   // css-app: pick a Chart config from a dropdown (one by one) or tabs
  /** Default chart configuration for Pivot/Chart panel */
  chartConfig?: {
    defaultType?: 'bar' | 'stacked' | 'line' | 'area' | 'pie'
    xAxis?: string          // legacy (kept in sync: the first Chart Row)
    yAxis?: string[]        // legacy (kept in sync: the Chart Measures)
    title?: string
    fields?: PivotData[]    // the Chart's own Rows / Columns / Measure (+ aggregation, Order By, ⇄) — like the Pivot tab
  }
  tasks: TaskData[]; actions: ReportAction[]
  title1: string; title2: string; title3: string
  summary: any[]; pivot: PivotData[]
  /** Number of leading columns exposed as param1…paramN in task/action scripts (0 = none) */
  paramColumn: 0 | 1 | 2 | 3 | 4
  /** Show report parameters in the header area instead of a side panel */
  paraminheader?: boolean
  paramheaderlayout?: 'left' | 'top'
  paramApplyHidden?: boolean    // Param In Header: hide the Apply button (params run on change)
  /** Enable client-side pagination */
  pagination: boolean
  /** Rows per page (10 | 20 | 50 | 100) */
  perPageCount: 10 | 20 | 50 | 100
  /** Re-call SQL on every page change (server-side paging via :offset/:limit) */
  eachPageCall: boolean
  /** Show dynamic grouping panel button in ReportViewer toolbar */
  grouping: boolean
  /** Show Print button in ReportViewer toolbar */
  print: boolean
  /** Collapse all groups by default when the report loads */
  defaultCollapse?: boolean
}

// ── Defaults ──────────────────────────────────────────────────────────────────
function uid() { return Math.random().toString(36).slice(2, 9) }

const defaultParam = (pindex: number): ParamData => ({
  paramName: '', paramCaption: '', paramDataType: 'character',
  paramWith: 100, paramDecimal: 0, paramModeOfEntry: 'Input',
  paramDefaultValue: '', paramExpression: '', paramHidden: false,
  paramSql: '', pindex, parent: '', listType: 'sql', paramList: '', paramType: 'sql',
  liveSearch: false,
})

const defaultColumn = (cindex: number): ColumnData => ({
  cname: '', caption: '', dataType: 'character',
  colWith: 100, colDecimal: 0, alignment: 'left',
  colorPick: '#000000', fontPick: null,
  colLink: { lname: '', lcolName: '', ltype: '', lstrName: '', lcate: 'open', popUp: false, refOnClose: false, isdynamic: false, dymValCol: null, dymScrCol: null, mapFields: [] },
  colConditional: null, condFormat: [], mapFields: [],
  expression: null, colexpression: '', isManual: true,
  runningTotal: false, displayToatl: false,
  hidden: false, allowSort: true, allowFilter: true, allowResize: true, cindex, colGroup: '', format: null,
})

const defaultView = (): IViewData => ({
  iviewId: undefined, rname: '', rcaption: '', sqlData: '',
  paramData: [], column: [], groups: [],
  grandTotal: false, hiddenCBox: false, rowHeight: 24,
  loadFormData: '', exportExcel: false, showColumn: false, autoFitColumn: true,
  columnSearch: true,
  showPivotChart: true,
  defaultView: 'table',
  tasks: [], actions: [],
  title1: '', title2: '', title3: '', summary: [], pivot: [],
  paramColumn: 0,
  paraminheader: false,
  paramheaderlayout: 'left',
  pagination: false, perPageCount: 20, eachPageCall: false, grouping: false, print: false,
})

// ── Extract :param tokens from SQL — mirrors original _extractSqlParam ────────
// SQL type cast keywords that follow :: (e.g. NULL::TEXT, val::DATE) must NOT
// be treated as bind parameters. The negative lookbehind (?<!:) skips them.
const SQL_CAST_KEYWORDS = new Set([
  'TEXT','VARCHAR','CHAR','CHARACTER','INTEGER','INT','BIGINT','SMALLINT',
  'NUMERIC','DECIMAL','FLOAT','REAL','DOUBLE','BOOLEAN','BOOL',
  'DATE','TIME','TIMESTAMP','TIMESTAMPTZ','INTERVAL',
  'JSON','JSONB','UUID','BYTEA','OID','VOID','ANY',
])

function _extractSqlParam(sql: string): ParamData[] {
  if (!sql) return []
  // (?<!:) prevents matching PostgreSQL cast syntax like NULL::TEXT or val::DATE
  const regex = /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g
  const seen = new Set<string>()
  const result: ParamData[] = []
  let m: RegExpExecArray | null
  let idx = 0
  while ((m = regex.exec(sql)) !== null) {
    const name = m[1]
    // Skip SQL type keywords that appear after :: cast operator
    if (SQL_CAST_KEYWORDS.has(name.toUpperCase())) continue
    if (!seen.has(name)) {
      seen.add(name)
      result.push({ ...defaultParam(idx), paramName: name, paramCaption: name })
      idx++
    }
  }
  return result
}

type Tab = 'Basic' | 'Parameter' | 'Column' | 'Group' | 'Pivot' | 'Action' | 'Task' | 'Report Property' | 'Chart' | 'Summary'
const TABS: Tab[] = ['Basic', 'Parameter', 'Column', 'Group', 'Pivot', 'Action', 'Task', 'Report Property', 'Chart', 'Summary']

interface Props {
  initialData?: Partial<IViewData> | null
  onClose: () => void
  onSave: (data: IViewData) => Promise<void>
  onRemove?: (iviewId: number) => Promise<void>
}

export default function ReportDesigner({ initialData, onClose, onSave, onRemove }: Props) {
  const { app } = useAuthStore()
  const [report, setReport]         = useState<IViewData>({ ...defaultView(), ...(initialData || {}) })
  const [tab, setTab]               = useState<Tab>('Basic')
  const [saving, setSaving]         = useState(false)
  const [executing, setExecuting]   = useState(false)
  const [nameError, setNameError]   = useState('')
  const [captionError, setCaptionError] = useState('')
  // Param modal state (for Execute1 flow)
  const [paramModalOpen, setParamModalOpen] = useState(false)
  const [pendingParams, setPendingParams]   = useState<ParamData[]>([])

  const isEdit = !!report.iviewId
  // Another developer (or tab) has this report open → Save / Remove disabled (Save As still works)
  const editLock = useEditLock('report', report.iviewId ?? null)
  const upd = (patch: Partial<IViewData>) => setReport(r => ({ ...r, ...patch }))

  // ── Save ──────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    if (editLock.readOnly) { toast.error(`${editLock.message} — not saved (use Save As for a copy)`); return }
    let valid = true
    if (!report.rname.trim())    { setNameError('Name is required');    valid = false }
    if (!report.rcaption.trim()) { setCaptionError('Caption is required'); valid = false }
    if (!valid) { setTab('Basic'); return }
    setSaving(true)
    try { await onSave(report) } finally { setSaving(false) }
  }

  // ── testQuery ─────────────────────────────────────────────────────────────
  // Runs the report SQL and auto-builds columns with correct type, width,
  // decimal, and alignment pulled from the DB schema.
  //
  // Two API calls are made in parallel:
  //   1. executeSQL      → LIMIT 0, returns full Oracle-style metaData
  //                        (dbTypeName, byteSize = pg typeModifier)
  //   2. executeSQLWithParams → real rows + bare column name list
  //
  // Column-building priority (richMeta wins over JS value inference):
  //   dataType  — from dbTypeName: NUMBER/FLOAT→numeric, DATE/TIMESTAMP→date, else character
  //   colWith   — decoded from pg typeModifier via decodePgTypeModifier()
  //   colDecimal— decoded from pg typeModifier (numeric precision/scale only)
  //   alignment — 'right' for numeric, 'left' otherwise
  const testQuery = useCallback(async (sl: number, paramValues: ParamData[]) => {
    if (!app) { toast.error('No application selected'); return }
    setExecuting(true)

    let paramObj: Record<string, any> = {}
    const paramListData: ParamData[] = []

    if (sl === 1) {
      paramValues.forEach((pitem, pindex) => {
        paramObj[pitem.paramName] = pitem.paramDefaultValue
        paramListData.push({
          ...pitem,
          pindex,
          paramCaption:      pitem.paramCaption      ?? pitem.paramName,
          paramWith:         pitem.paramWith         ?? 100,
          paramDecimal:      pitem.paramDecimal      ?? 0,
          paramModeOfEntry:  pitem.paramModeOfEntry  ?? 'Input',
          paramDefaultValue: pitem.paramDefaultValue ?? '',
          paramSql:          pitem.paramSql          ?? '',
          listType:          pitem.listType          ?? 'sql',
          paramList:         pitem.paramList         ?? '',
          liveSearch:        pitem.liveSearch        ?? false,
        })
      })
    }

    try {
      // ── 1. Fetch rich type metadata (LIMIT 0) and real rows in parallel ──
      // Both endpoints return HTTP 200 even on SQL error — check data.status.
      const [metaRes, rowRes] = await Promise.all([
        executeSQL(app, report.sqlData).catch(() => null),
        executeSQLWithParams(app, report.sqlData, paramObj).catch((e: any) => e.response ?? null),
      ])

      // execute-sql error: { status:false, error:{ errCode, errMessage } }
      if (metaRes && metaRes.data?.status === false) {
        const msg = metaRes.data?.error?.errMessage || metaRes.data?.message || 'SQL error'
        toast.error(msg)
        return
      }

      // selectparam error: { status:false, message: '...' }
      if (!rowRes || rowRes.data?.status === false) {
        const msg = rowRes?.data?.message || rowRes?.data?.error?.errMessage || 'Query failed'
        toast.error(msg)
        return
      }

      const rows: any[]     = rowRes.data.Data[0] || []
      const metaCols: any[] = rowRes.data.Data[1] || []   // [{ name }]

      // ── 2. Build richMeta map: colname(lower) → { dbTypeName, byteSize } ─
      // execute-sql returns: { status, data: { metaData: [{ name(UPPER), dbTypeName, byteSize? }] } }
      const richMeta: Record<string, { dbTypeName: string; byteSize?: number }> = {}
      const execMetaData: any[] = metaRes?.data?.data?.metaData ?? []
      for (const m of execMetaData) {
        richMeta[(m.name ?? '').toLowerCase()] = {
          dbTypeName: m.dbTypeName ?? '',
          byteSize:   m.byteSize,
        }
      }

      // ── 3. Build ColumnData array ─────────────────────────────────────────
      const colArray: ColumnData[] = metaCols.map((col: any, cindex: number) => {
        const colKey = (col.name ?? '').toLowerCase()
        const rich   = richMeta[colKey] ?? {}
        const tname  = (rich.dbTypeName ?? '').toUpperCase()

        // dataType ───────────────────────────────────────────────────────────
        let dtype: ColumnData['dataType'] = 'character'
        if (tname === 'NUMBER' || tname === 'FLOAT') {
          dtype = 'numeric'
        } else if (tname === 'DATE' || tname === 'TIMESTAMP') {
          dtype = 'date'
        } else if (!tname) {
          // No rich metadata (execute-sql unavailable) — JS value inference fallback
          if (rows.length > 0) {
            const val = rows[0][col.name]
            if (typeof val === 'number')      dtype = 'numeric'
            else if (val instanceof Date)     dtype = 'date'
            else if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) dtype = 'date'
          }
        }

        // width + decimal from pg typeModifier ───────────────────────────────
        const { colWith, colDecimal } = decodePgTypeModifier(rich.dbTypeName ?? '', rich.byteSize)

        // numeric format preset ───────────────────────────────────────────────
        let format: any = null
        if (dtype === 'numeric') {
          format = {
            style: 'decimal', compactDisplay: 'short', currencySign: 'standard',
            notation: 'standard', signDisplay: 'auto', currency: 'INR',
            currencyDisplay: 'symbol', useGrouping: 'true', type: 'numeric',
            minimumFractionDigits: colDecimal,
          }
        }

        return {
          cname:    col.name,
          caption:  col.name,
          dataType: dtype,
          colWith,
          colDecimal,
          alignment:    dtype === 'numeric' ? 'right' : 'left',
          colorPick:    '#000000',
          fontPick:     null,
          colLink: {
            dymScrCol: null, isdynamic: false, dymValCol: null,
            lname: '', lcolName: col.name, ltype: '', lstrName: '',
            lcate: 'open', popUp: false, refOnClose: false, mapFields: [],
          },
          mapFields: [], colConditional: null, expression: null,
          colexpression: '',
          isManual:      false,            // SQL-detected column
          runningTotal: false,
          displayToatl:  dtype === 'numeric',
          hidden:        false,
          allowSort:     true,
          allowFilter:   true,
          allowResize:   true,
          cindex,
          condFormat: [],
          format,
        }
      })

      // ── 4. Merge: SQL cols in result order (preserving existing config),
      //         then manual cols always appended at the end ──────────────────
      setReport(prev => {
        const newColNames = new Set(colArray.map(c => c.cname))
        const prevColNames = new Set(prev.column.filter(c => !c.isManual).map(c => c.cname))

        // Check if SQL columns changed (added/removed)
        const sqlChanged = colArray.some(c => !prevColNames.has(c.cname)) ||
          prev.column.filter(c => !c.isManual).some(c => !newColNames.has(c.cname))

        let finalSqlCols: ColumnData[]
        if (!sqlChanged && prev.column.filter(c => !c.isManual).length > 0) {
          // SQL columns unchanged — preserve user's column order exactly
          // Keep existing order, update any new metadata (dataType, colWith etc.) from colArray
          finalSqlCols = prev.column
            .filter(c => !c.isManual && newColNames.has(c.cname))
            .map(c => {
              const fresh = colArray.find(fc => fc.cname === c.cname)
              // Preserve all user edits; only update dataType/colWith if user hasn't customised
              return { ...(fresh ?? c), ...c, dataType: c.dataType ?? fresh?.dataType ?? 'character' }
            })
        } else {
          // SQL columns added/removed — use SQL order but preserve existing config
          // Place existing columns first (in their current user order), then new ones
          const existingOrdered = prev.column
            .filter(c => !c.isManual && newColNames.has(c.cname))
          const newCols = colArray
            .filter(c => !prevColNames.has(c.cname))
          finalSqlCols = [...existingOrdered, ...newCols]
        }

        // Manual columns: always keep (never dropped by re-execute)
        const manualCols = prev.column.filter(c => c.isManual)
        const merged       = [...finalSqlCols, ...manualCols]
        const mergedParams = paramListData.length > 0 ? paramListData : prev.paramData
        return { ...prev, column: merged, paramData: mergedParams }
      })

      toast.success(`Query executed — ${colArray.length} column(s) detected`)
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || 'Execute failed')
    } finally {
      setExecuting(false)
    }
  }, [app, report.sqlData])

  // ── Execute1 button — mirrors original onClick exactly ────────────────────
  const handleExecute = useCallback(() => {
    if (!report.sqlData.trim()) { toast.error('Write a SQL query first'); return }
    const _params = _extractSqlParam(report.sqlData)
    if (_params.length > 0) {
      const existParams = report.paramData
      const extParams = existParams.filter(p => _params.some(p1 => p1.paramName === p.paramName) || p.paramType === 'custom')
      const newParams = _params.filter(p => !existParams.some(p1 => p1.paramName === p.paramName))
      setPendingParams(extParams.concat(newParams))
      setParamModalOpen(true)
    } else {
      testQuery(2, [])
    }
  }, [report.sqlData, report.paramData, testQuery])

  const handleNext = () => {
    const idx = TABS.indexOf(tab)
    if (idx < TABS.length - 1) setTab(TABS[idx + 1])
  }

  const handleRemove = async () => {
    if (!isEdit || !report.iviewId) return
    if (!confirm(`Remove report "${report.rcaption}"? This cannot be undone.`)) return
    if (onRemove) await onRemove(report.iviewId)
  }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2000, background: '#f0f2f7', display: 'flex', flexDirection: 'column', fontFamily: "'Outfit', sans-serif" }}>

      {/* Top bar */}
      <div style={{ height: 52, background: '#fff', borderBottom: '1px solid #e5e8f0', display: 'flex', alignItems: 'center', padding: '0 20px', gap: 16, flexShrink: 0, boxShadow: '0 1px 4px rgba(0,0,0,.06)' }}>
        <div style={{ flex: 1, fontWeight: 700, fontSize: 16, color: '#111827' }}>{report.rcaption || 'No Title'}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <TopBtn icon="+" label="New" onClick={() => { setReport(defaultView()); setTab('Basic') }} />
          <TopBtn icon={editLock.readOnly ? '🔒' : '💾'} label="Save" primary onClick={handleSave} loading={saving} disabled={editLock.readOnly} title={editLock.message} />
          {isEdit && <TopBtn icon="🗑" label="Remove" danger onClick={handleRemove} disabled={editLock.readOnly} title={editLock.message} />}
          <TopBtn icon="↻" label="Save As" onClick={() => {
            setReport(r => ({ ...r, iviewId: undefined, rname: r.rname + '_copy', rcaption: r.rcaption + ' (Copy)' }))
            toast('Edited as copy — click Save to store', { icon: 'ℹ️' })
          }} />
          <button onClick={onClose} style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid #e5e7eb', background: '#fff', color: '#6b7280', fontSize: 13, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
            onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
            onMouseLeave={e => e.currentTarget.style.background = '#fff'}
          >✕ Close</button>
        </div>
      </div>
      <EditLockBanner lock={editLock} />

      {/* Body */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

        {/* Sidebar */}
        <aside style={{ width: 152, background: '#fff', borderRight: '1px solid #e5e8f0', display: 'flex', flexDirection: 'column', padding: '12px 0', flexShrink: 0 }}>
          {TABS.map(t => {
            const isActive = tab === t
            let badge = ''
            if (t === 'Parameter') badge = `(${report.paramData.length})`
            if (t === 'Column')    badge = `(${report.column.length})`
            if (t === 'Group')     badge = `(${report.groups.length})`
            if (t === 'Pivot')     badge = `(${report.pivot.length})`
            if (t === 'Task')      badge = `(${report.tasks.length})`
            return (
              <button key={t} onClick={() => setTab(t)} style={{
                width: '100%', textAlign: 'left', padding: '9px 20px', border: 'none',
                background: 'none', cursor: 'pointer', fontSize: 13.5,
                fontFamily: "'Outfit', sans-serif", fontWeight: isActive ? 700 : 400,
                color: isActive ? '#0747bd' : '#374151',
                borderLeft: `3px solid ${isActive ? '#0747bd' : 'transparent'}`,
                transition: 'all .1s',
              }}
                onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = '#f9fafb' }}
                onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none' }}
              >
                {t}{badge && <span style={{ fontSize: 11, color: '#9ca3af', marginLeft: 4 }}>{badge}</span>}
              </button>
            )
          })}
        </aside>

        {/* Main content */}
        <main style={{ flex: 1, overflow: 'auto', padding: '24px 28px', paddingBottom: 100 }}>
          {tab === 'Basic' && (
            <BasicTab report={report} nameError={nameError} captionError={captionError}
              executing={executing}
              onUpdate={upd}
              onNameChange={v => { upd({ rname: v }); setNameError('') }}
              onCaptionChange={v => { upd({ rcaption: v }); setCaptionError('') }}
              onExecute={handleExecute}
            />
          )}
          {tab === 'Parameter' && (
            <ParameterTab params={report.paramData} onChange={paramData => upd({ paramData })} />
          )}
          {tab === 'Column' && (
            <ColumnTab columns={report.column} onChange={column => upd({ column })} app={app ?? ''} params={report.paramData ?? []} actions={report.actions ?? []} />
          )}
          {tab === 'Group' && (
            <GroupTab groups={report.groups} columns={report.column} onChange={groups => upd({ groups })} label="Group" />
          )}
          {tab === 'Pivot' && (
            <PivotViewsTab report={report} upd={upd} />
          )}
          {tab === 'Task' && (
            <TaskTab tasks={report.tasks} actions={report.actions} onChange={tasks => upd({ tasks })} />
          )}
          {tab === 'Report Property' && (
            <ReportPropertyTab report={report} onChange={upd} />
          )}
          {tab === 'Summary' && (
            <SummaryTab columns={report.column} summary={report.summary} onChange={rows => upd({ summary: rows })} />
          )}
          {tab === 'Action' && (
            <ActionTab actions={report.actions} columns={report.column} params={report.paramData} app={app ?? ''} onChange={actions => upd({ actions })}
              viewCfgs={{ pivot: ((report as any).pivotViews ?? []).map((v: any) => v.name || v.id).filter(Boolean), chart: ((report as any).chartViews ?? []).map((v: any) => v.name || v.id).filter(Boolean) }} />
          )}
          {tab === 'Chart' && (
            <ChartViewsTab report={report} upd={upd} />
          )}

          {/* Fixed bottom-right buttons */}
          <div style={{ position: 'fixed', bottom: 28, right: 32, display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-end' }}>
            {tab === 'Basic' && (
              <button onClick={handleExecute} disabled={executing} style={{
                padding: '10px 28px', borderRadius: 8, border: 'none',
                background: executing ? '#15803d' : '#16a34a',
                color: '#fff', fontSize: 14, fontWeight: 700,
                cursor: executing ? 'wait' : 'pointer', fontFamily: "'Outfit', sans-serif",
                boxShadow: '0 2px 10px rgba(22,163,74,.35)',
                display: 'flex', alignItems: 'center', gap: 8, minWidth: 130,
              }}>
                {executing ? <><Spinner light />Executing...</> : <>▶ Execute</>}
              </button>
            )}
            <button onClick={handleNext} style={{
              padding: '10px 28px', borderRadius: 8, border: 'none',
              background: '#0747bd', color: '#fff', fontSize: 14, fontWeight: 700,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
              boxShadow: '0 2px 10px rgba(7,71,189,.3)', minWidth: 130,
            }}>Next</button>
          </div>
        </main>
      </div>

      {/* SQL Param Modal */}
      {paramModalOpen && (
        <SQLParamModal
          params={pendingParams}
          onSubmit={vals => {
            setParamModalOpen(false)
            testQuery(1, vals)
          }}
          onCancel={() => setParamModalOpen(false)}
        />
      )}

      <style>{`@keyframes spin { to { transform: rotate(360deg) } } @keyframes popIn { from { opacity:0; transform:scale(.95) translateY(-8px) } to { opacity:1; transform:scale(1) translateY(0) } }`}</style>
    </div>
  )
}

// ── SQL Param Modal — shown when SQL has :params before Execute ────────────────
function SQLParamModal({ params, onSubmit, onCancel }: {
  params: ParamData[]
  onSubmit: (vals: ParamData[]) => void
  onCancel: () => void
}) {
  const [vals, setVals] = useState<ParamData[]>(params.map(p => ({ ...p })))
  const updVal = (i: number, v: string) => setVals(prev => prev.map((p, idx) => idx === i ? { ...p, paramDefaultValue: v } : p))
  const visible = vals.filter(p => !p.paramHidden)

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,.5)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'Outfit', sans-serif" }}
      onClick={e => e.target === e.currentTarget && onCancel()}>
      <div style={{ background: '#fff', borderRadius: 12, width: 480, maxHeight: '80vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,.22)', overflow: 'hidden', animation: 'popIn .18s ease' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid #e5e7eb', background: '#f9fafb' }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: '#111827' }}>SQL Parameters</div>
          <button onClick={onCancel} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 18, padding: 4 }}
            onMouseEnter={e => e.currentTarget.style.color = '#374151'}
            onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
          >✕</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
          {visible.length === 0
            ? <div style={{ textAlign: 'center', color: '#9ca3af', padding: '24px 0', fontSize: 13 }}>No visible parameters.</div>
            : visible.map((p, i) => {
              const realIdx = vals.findIndex(v => v.paramName === p.paramName)
              return (
                <div key={p.paramName} style={{ marginBottom: 14 }}>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 5 }}>
                    {p.paramCaption || p.paramName}
                    <span style={{ fontSize: 10, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace", marginLeft: 6 }}>:{p.paramName}</span>
                    <span style={{ marginLeft: 8, fontSize: 10, padding: '1px 6px', borderRadius: 100, background: '#f3f4f6', color: '#6b7280' }}>{p.paramDataType}</span>
                  </label>
                  <input
                    type={p.paramDataType === 'numeric' ? 'number' : p.paramDataType === 'date' ? 'date' : 'text'}
                    value={p.paramDefaultValue ?? ''}
                    onChange={e => updVal(realIdx, e.target.value)}
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: '1.5px solid #e5e7eb', fontSize: 13, outline: 'none', color: '#111', fontFamily: "'Outfit', sans-serif", background: '#fff', boxSizing: 'border-box' }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                  />
                </div>
              )
            })
          }
        </div>
        <div style={{ padding: '12px 20px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button onClick={onCancel} style={{ padding: '8px 20px', borderRadius: 7, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
            onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
            onMouseLeave={e => e.currentTarget.style.background = '#fff'}
          >Cancel</button>
          <button onClick={() => onSubmit(vals)} style={{ padding: '8px 24px', borderRadius: 7, border: 'none', background: '#16a34a', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: "'Outfit', sans-serif", boxShadow: '0 1px 6px rgba(22,163,74,.3)' }}
            onMouseEnter={e => e.currentTarget.style.background = '#15803d'}
            onMouseLeave={e => e.currentTarget.style.background = '#16a34a'}
          >▶ Execute</button>
        </div>
      </div>
    </div>
  )
}

// ── Basic Tab ─────────────────────────────────────────────────────────────────
function BasicTab({ report, nameError, captionError, executing, onUpdate, onNameChange, onCaptionChange, onExecute }: {
  report: IViewData; nameError: string; captionError: string; executing: boolean
  onUpdate: (p: Partial<IViewData>) => void
  onNameChange: (v: string) => void
  onCaptionChange: (v: string) => void
  onExecute: () => void
}) {
  return (
    <div>
      <div style={{ display: 'flex', gap: 16, marginBottom: 24 }}>
        <div style={{ flex: '0 0 220px' }}>
          <FieldLabel required>Name</FieldLabel>
          <input value={report.rname}
            onChange={e => onNameChange(e.target.value.replace(/\s/g, '_').toLowerCase())}
            disabled={!!(report.iviewId && report.iviewId > 0)}
            placeholder="report_name"
            style={{ ...inputStyle(!!nameError), background: (report.iviewId && report.iviewId > 0) ? '#f9fafb' : '#fff' }}
            onFocus={e => { if (!nameError) e.currentTarget.style.borderColor = '#0747bd' }}
            onBlur={e => { if (!nameError) e.currentTarget.style.borderColor = '#e5e7eb' }} />
          {nameError && <FieldError>{nameError}</FieldError>}
        </div>
        <div style={{ flex: 1 }}>
          <FieldLabel required>Caption</FieldLabel>
          <input value={report.rcaption}
            onChange={e => onCaptionChange(e.target.value)}
            placeholder="e.g. Monthly Sales Report"
            style={inputStyle(!!captionError)}
            onFocus={e => { if (!captionError) e.currentTarget.style.borderColor = '#0747bd' }}
            onBlur={e => { if (!captionError) e.currentTarget.style.borderColor = '#e5e7eb' }} />
          {captionError && <FieldError>{captionError}</FieldError>}
        </div>
      </div>

      <FieldLabel required>Sql</FieldLabel>
      <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
        <MonacoEditor
          height="300px" language="sql" value={report.sqlData}
          onChange={v => onUpdate({ sqlData: v || '' })}
          options={{
            minimap: { enabled: false }, fontSize: 13, lineNumbers: 'on',
            wordWrap: 'on', scrollBeyondLastLine: false,
            renderLineHighlight: 'line',
            fontFamily: "'JetBrains Mono', monospace", tabSize: 2,
            placeholder: 'Write your Query here...',
          }}
          theme="vs"
        />
      </div>
    </div>
  )
}

// ── Parameter Tab — master-detail layout matching screenshot ──────────────────
function ParameterTab({ params, onChange }: { params: ParamData[]; onChange: (p: ParamData[]) => void }) {
  const { app } = useAuthStore()
  const [selectedIdx, setSelectedIdx] = useState<number>(params.length > 0 ? 0 : -1)
  const [execRunning, setExecRunning] = useState(false)
  const [execError,   setExecError]   = useState<string | null>(null)
  const [dragIdx,     setDragIdx]     = useState<number | null>(null)

  const add = () => {
    const newParam = { ...defaultParam(params.length), paramType: 'custom' as const }
    onChange([...params, newParam])
    setSelectedIdx(params.length)
    setExecError(null)
  }

  // Reorder a param from one index to another and resync pindex to new order.
  const reorder = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= params.length || to >= params.length) return
    const next = [...params]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    onChange(next.map((p, i) => ({ ...p, pindex: i })))
    setSelectedIdx(to)
    setExecError(null)
  }

  // Move a param up (-1) / down (+1).
  const move = (idx: number, dir: -1 | 1) => reorder(idx, idx + dir)

  const upd = (patch: Partial<ParamData>) => {
    if (selectedIdx < 0) return
    onChange(params.map((p, i) => i === selectedIdx ? { ...p, ...patch } : p))
  }

  const sel = selectedIdx >= 0 && selectedIdx < params.length ? params[selectedIdx] : null
  const isSqlParam = sel?.paramType === 'sql'

  const isInput  = sel?.paramModeOfEntry === 'Input'
  const isSelect = sel?.paramModeOfEntry === 'Select' || sel?.paramModeOfEntry === 'MutiSelect'
  const isButton = sel?.paramModeOfEntry === 'Button'
  const showListInput = !!(sel && isSelect && sel.listType === 'list')

  const handleParamExec = async () => {
    if (!app || !sel?.paramSql?.trim()) { setExecError('Write a SQL query first'); return }
    setExecRunning(true); setExecError(null)
    try {
      const res = await executeSQLWithParams(app, sel.paramSql, {})
      if (res.data?.status === false) {
        setExecError(res.data?.message || 'Query failed')
      } else {
        toast.success('Query OK')
      }
    } catch (e: any) {
      setExecError(e.response?.data?.message || e.message || 'Execute failed')
    } finally {
      setExecRunning(false)
    }
  }

  return (
    <div style={{ display: 'flex', gap: 0, height: 'calc(100vh - 200px)', minHeight: 400 }}>

      {/* Left: param list */}
      <div style={{ width: 200, flexShrink: 0, background: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px 0 0 8px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* List header */}
        <div style={{ padding: '10px 14px', borderBottom: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#374151" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
              <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
            </svg>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>Param List</span>
          </div>
          {/* + Add only creates custom params */}
          <button onClick={add} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1, padding: '0 2px', fontWeight: 700 }} title="Add custom parameter">+</button>
        </div>

        {/* Items */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {params.length === 0 ? (
            <div style={{ padding: '24px 14px', textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>No params. Click + to add.</div>
          ) : params.map((p, i) => {
            const isActive = selectedIdx === i
            return (
              <div key={i} onClick={() => setSelectedIdx(i)}
                draggable
                onDragStart={e => { setDragIdx(i); e.dataTransfer.effectAllowed = 'move' }}
                onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
                onDrop={e => { e.preventDefault(); if (dragIdx !== null && dragIdx !== i) reorder(dragIdx, i); setDragIdx(null) }}
                onDragEnd={() => setDragIdx(null)}
                style={{
                  padding: '9px 14px', cursor: 'grab', fontSize: 13,
                  borderBottom: '1px solid #f3f4f6',
                  background: isActive ? 'rgba(7,71,189,.08)' : 'transparent',
                  color: isActive ? '#0747bd' : '#374151',
                  fontWeight: isActive ? 600 : 400,
                  borderLeft: `3px solid ${isActive ? '#0747bd' : 'transparent'}`,
                  borderTop: dragIdx !== null && dragIdx !== i ? '2px solid transparent' : undefined,
                  opacity: dragIdx === i ? 0.4 : 1,
                  display: 'flex', alignItems: 'center', gap: 6,
                }}
                onMouseEnter={e => { if (!isActive && dragIdx === null) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
                onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
              >
                <svg width="8" height="14" viewBox="0 0 8 14" fill="#d1d5db">
                  {[0,4,8].map(y => [0,4].map(x => <circle key={`${x}-${y}`} cx={x+2} cy={y+3} r="1.2"/>))}
                </svg>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.paramName || <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>unnamed</span>}
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', marginLeft: 4, flexShrink: 0 }}>
                  <button
                    onClick={e => { e.stopPropagation(); move(i, -1) }}
                    disabled={i === 0}
                    title="Move up"
                    style={{ border: 'none', background: 'none', cursor: i === 0 ? 'default' : 'pointer', color: i === 0 ? '#d1d5db' : '#6b7280', fontSize: 9, lineHeight: 1, padding: '1px 3px' }}
                  >▲</button>
                  <button
                    onClick={e => { e.stopPropagation(); move(i, 1) }}
                    disabled={i === params.length - 1}
                    title="Move down"
                    style={{ border: 'none', background: 'none', cursor: i === params.length - 1 ? 'default' : 'pointer', color: i === params.length - 1 ? '#d1d5db' : '#6b7280', fontSize: 9, lineHeight: 1, padding: '1px 3px' }}
                  >▼</button>
                </span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Right: detail form */}
      <div style={{ flex: 1, background: '#fff', border: '1px solid #e5e7eb', borderLeft: 'none', borderRadius: '0 8px 8px 0', overflow: 'auto', padding: '20px 24px' }}>
        {!sel ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af' }}>
            <div style={{ fontSize: 32, marginBottom: 10, opacity: .2 }}>⚙</div>
            <div style={{ fontSize: 13 }}>Select a parameter or click + to add one</div>
          </div>
        ) : (
          <div>
            {/* Row 1: Name + Caption */}
            <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 16, marginBottom: 16 }}>
              <div>
                <FieldLabel required>Name:</FieldLabel>
                {/* Name is read-only for SQL params (auto-extracted from the query) */}
                <input value={sel.paramName} onChange={e => !isSqlParam && upd({ paramName: e.target.value })}
                  readOnly={isSqlParam}
                  style={{
                    ...inputStyle(false),
                    ...(isSqlParam ? { background: '#f9fafb', color: '#9ca3af', cursor: 'not-allowed' } : {}),
                  }}
                  placeholder="param_name"
                  onFocus={e => { if (!isSqlParam) e.currentTarget.style.borderColor = '#0747bd' }}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
              <div>
                <FieldLabel required>Caption:</FieldLabel>
                <input value={sel.paramCaption} onChange={e => upd({ paramCaption: e.target.value })}
                  style={inputStyle(false)} placeholder="Display label"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
            </div>

            {/* Row 2: Data Type + With + Decimal + Hidden */}
            <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
              <div style={{ flex: '0 0 180px' }}>
                <FieldLabel required>Data Type:</FieldLabel>
                <CssSelect value={sel.paramDataType} onChange={v => upd({ paramDataType: v as any })} options={[
                  { value: 'character', label: 'Character' },
                  { value: 'numeric',   label: 'Numeric' },
                  { value: 'date',      label: 'Date' },
                  { value: 'binary',    label: 'Binary' },
                ]} />
              </div>
              <div style={{ flex: '0 0 110px' }}>
                <FieldLabel required>With:</FieldLabel>
                <input type="number" value={sel.paramWith} onChange={e => upd({ paramWith: +e.target.value })}
                  style={inputStyle(false)}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
              <div style={{ flex: '0 0 110px' }}>
                <FieldLabel>Decimal:</FieldLabel>
                <input type="number" value={sel.paramDecimal} onChange={e => upd({ paramDecimal: +e.target.value })}
                  style={inputStyle(false)}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 20 }}>
                <span style={{ fontSize: 13, color: '#374151', fontWeight: 500 }}>Hidden:</span>
                <CssToggle checked={sel.paramHidden} onChange={v => upd({ paramHidden: v })} />
              </div>
            </div>

            {/* Row 3: Mode Of Entry + Default Value + Expression */}
            <div style={{ display: 'grid', gridTemplateColumns: '180px 160px 1fr', gap: 16, marginBottom: 20 }}>
              <div>
                <FieldLabel required>Mode Of Entry:</FieldLabel>
                <CssSelect value={sel.paramModeOfEntry} onChange={v => upd({ paramModeOfEntry: v as any })} options={[
                  { value: 'Input',      label: 'Input' },
                  { value: 'Select',     label: 'Select' },
                  { value: 'MutiSelect', label: 'Multi Select' },
                  { value: 'Button',     label: 'Button' },
                ]} />
              </div>
              <div>
                <FieldLabel>Default Value:</FieldLabel>
                <input value={sel.paramDefaultValue} onChange={e => upd({ paramDefaultValue: e.target.value })}
                  style={inputStyle(false)} placeholder="Optional"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
              <div>
                <FieldLabel>Expression:</FieldLabel>
                <input value={sel.paramExpression} onChange={e => upd({ paramExpression: e.target.value })}
                  style={{ ...inputStyle(false), fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                  placeholder="e.g. login_company"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
              </div>
            </div>

            {/* SQL / List section */}
            {sel && (
              <div>
                {/* Toggle: SQL | List — only for Select / Multi Select */}
                {isSelect && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                    <div style={{ display: 'flex' }}>
                      {(['sql', 'list'] as const).map(lt => (
                        <button key={lt} onClick={() => { upd({ listType: lt }); setExecError(null) }} style={{
                          padding: '6px 20px', border: '1px solid #e5e7eb',
                          background: sel.listType === lt ? '#0747bd' : '#fff',
                          color: sel.listType === lt ? '#fff' : '#374151',
                          fontSize: 13, fontWeight: 600, cursor: 'pointer',
                          fontFamily: "'Outfit', sans-serif",
                          borderRadius: lt === 'sql' ? '6px 0 0 6px' : '0 6px 6px 0',
                          borderRight: lt === 'sql' ? 'none' : '1px solid #e5e7eb',
                          transition: 'all .12s',
                        }}>
                          {lt === 'sql' ? 'SQL' : 'List'}
                        </button>
                      ))}
                    </div>
                    {/* Live Search toggle — only meaningful for SQL type Select fields.
                        When ON, the report filter re-queries the server as the user types
                        instead of client-side filtering the full result set. Useful for
                        large lookup tables (e.g. Party Ledger with 5000+ records). */}
                    {sel.listType === 'sql' && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 8, padding: '4px 12px', background: sel.liveSearch ? 'rgba(7,71,189,.06)' : '#f9fafb', border: `1px solid ${sel.liveSearch ? '#0747bd' : '#e5e7eb'}`, borderRadius: 6, cursor: 'pointer', transition: 'all .12s' }}
                        onClick={() => upd({ liveSearch: !sel.liveSearch })}>
                        <div style={{
                          width: 32, height: 18, borderRadius: 9, position: 'relative', transition: 'background .15s',
                          background: sel.liveSearch ? '#0747bd' : '#d1d5db', flexShrink: 0,
                        }}>
                          <div style={{
                            position: 'absolute', top: 2, left: sel.liveSearch ? 16 : 2,
                            width: 14, height: 14, borderRadius: '50%', background: '#fff',
                            boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .15s',
                          }} />
                        </div>
                        <span style={{ fontSize: 12, fontWeight: 600, color: sel.liveSearch ? '#0747bd' : '#6b7280', userSelect: 'none', fontFamily: "'Outfit', sans-serif" }}>
                          Live Search
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Button Action editor — setParamValue script */}
                {isButton && (
                  <div style={{ marginBottom: 16 }}>
                    <FieldLabel>Button Action <span style={{ fontSize:10, color:'#6b7280', fontWeight:400 }}>(setParamValue script — runs on click)</span></FieldLabel>
                    <div style={{ border: '1px solid #e5e7eb', borderRadius: 7, overflow: 'hidden' }}>
                      <MonacoEditor
                        height="120px" language="javascript"
                        value={sel.paramButtonAction || ''}
                        onChange={v => upd({ paramButtonAction: v || '' })}
                        options={{ minimap: { enabled: false }, fontSize: 13, lineNumbers: 'off', scrollBeyondLastLine: false, wordWrap: 'on' }}
                      />
                    </div>
                    <div style={{ marginTop: 6, fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
                      Available: <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>setParamValue(name, value)</code> · <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>getParamValue(name)</code> · <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>applyParams()</code>
                    </div>
                    {/* Button colours: background = a custom colour or the app theme colour (default #0747bd),
                        text colour, and conditional colours (the first true rule wins) */}
                    {(() => {
                      const BTN_DEF_BG = '#0747bd', THEME_PREVIEW = '#0d5eaa'
                      const isTheme = (v?: string) => (v ?? '').toLowerCase() === 'theme'
                      const show = (v?: string) => isTheme(v) ? THEME_PREVIEW : (v || BTN_DEF_BG)
                      const rules = sel.paramButtonRules ?? []
                      const setRules = (r: typeof rules) => upd({ paramButtonRules: r.length ? r : undefined })
                      const inp: React.CSSProperties = { width: 80, padding: '4px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, fontFamily: 'monospace', background: '#ffffff', color: '#111827' }
                      const sw: React.CSSProperties = { width: 30, height: 27, border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', padding: 1, background: '#fff' }
                      const BgPicker = ({ value, onChange }: { value?: string; onChange: (v: string | undefined) => void }) => (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <select value={isTheme(value) ? 'theme' : 'custom'} onChange={e => onChange(e.target.value === 'theme' ? 'theme' : undefined)}
                            style={{ padding: '4px 6px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, background: '#ffffff', color: '#111827', width: 'auto', appearance: 'auto', cursor: 'pointer' }}>
                            <option value="custom" style={{ background: '#ffffff', color: '#111827' }}>Custom colour</option>
                            <option value="theme" style={{ background: '#ffffff', color: '#111827' }}>App theme colour</option>
                          </select>
                          {!isTheme(value) && <>
                            <input type="color" value={value || BTN_DEF_BG} onChange={e => onChange(e.target.value)} style={sw} />
                            <input type="text" value={value || ''} onChange={e => onChange(e.target.value || undefined)} placeholder={BTN_DEF_BG} style={inp} />
                          </>}
                        </div>
                      )
                      return (
                        <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
                          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 11, fontWeight: 600, color: '#374151' }}>Background</span>
                              <BgPicker value={sel.paramButtonBg} onChange={v => upd({ paramButtonBg: v })} />
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 11, fontWeight: 600, color: '#374151' }}>Text Color</span>
                              <input type="color" value={sel.paramButtonColor || '#ffffff'} onChange={e => upd({ paramButtonColor: e.target.value })} style={sw} />
                              <input type="text" value={sel.paramButtonColor || ''} onChange={e => upd({ paramButtonColor: e.target.value || undefined })} placeholder="#ffffff" style={inp} />
                            </div>
                            {/* Preview (the app theme colour is shown here as a sample blue) */}
                            <button type="button" title={isTheme(sel.paramButtonBg) ? 'In the app: the user’s theme colour' : undefined}
                              style={{ padding:'5px 16px', background: show(sel.paramButtonBg), color: sel.paramButtonColor || '#fff', border:'none', borderRadius:5, fontSize:12, fontWeight:600, cursor:'default', fontFamily:"'Outfit',sans-serif" }}>
                              {sel.paramCaption || 'Button'}
                            </button>
                          </div>

                          {/* Conditional colours */}
                          <div style={{ border: '1px dashed #cbd5e1', borderRadius: 8, padding: '8px 10px', display: 'grid', gap: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 12, fontWeight: 600, color: '#374151', flex: 1 }}>
                                Conditional colours <span style={{ fontWeight: 400, color: '#6b7280', fontSize: 11 }}>— the first rule whose condition is true sets the colours</span>
                              </span>
                              <button type="button" onClick={() => setRules([...rules, { condition: '', bg: '#dc2626', color: '#ffffff' }])}
                                style={{ padding: '3px 10px', fontSize: 12, border: '1px solid #0747bd', borderRadius: 5, background: '#fff', color: '#0747bd', cursor: 'pointer' }}>+ Add rule</button>
                            </div>
                            {rules.length === 0 && <div style={{ fontSize: 11.5, color: '#9ca3af' }}>No rules — the colours above are always used. e.g. <code>status == 'Pending'</code> → red</div>}
                            {rules.map((r, ri) => (
                              <div key={ri} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 11, color: '#6b7280', width: 16 }}>{ri + 1}.</span>
                                <input value={r.condition} placeholder="status == 'Pending'"
                                  onChange={e => setRules(rules.map((x, k) => k === ri ? { ...x, condition: e.target.value } : x))}
                                  style={{ flex: '1 1 200px', minWidth: 170, padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, fontFamily: "'JetBrains Mono', Consolas, monospace", background: '#ffffff', color: '#111827' }} />
                                <BgPicker value={r.bg} onChange={v => setRules(rules.map((x, k) => k === ri ? { ...x, bg: v } : x))} />
                                <span style={{ fontSize: 11, color: '#374151' }}>Text</span>
                                <input type="color" value={r.color || '#ffffff'} onChange={e => setRules(rules.map((x, k) => k === ri ? { ...x, color: e.target.value } : x))} style={sw} />
                                <button type="button" style={{ padding:'4px 12px', background: show(r.bg), color: r.color || '#fff', border:'none', borderRadius:5, fontSize:11.5, fontWeight:600, cursor:'default' }}>{sel.paramCaption || 'Button'}</button>
                                <button type="button" title="Remove rule" onClick={() => setRules(rules.filter((_, k) => k !== ri))}
                                  style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer', fontSize: 14 }}>✕</button>
                              </div>
                            ))}
                            <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
                              Conditions can use parameter values by name, <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>getParamValue('name')</code>,
                              app variables (<code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>username</code>, <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>finyear</code>) and functions like <code style={{ background:'#f3f4f6', padding:'1px 4px', borderRadius:3 }}>today()</code>.
                            </div>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                )}

                {/* SQL editor — shown for Input (always) and Select/Multi when listType=sql */}
                {(isInput || (isSelect && sel.listType === 'sql')) && (
                  <div>
                    <div style={{ border: '1px solid #e5e7eb', borderRadius: 7, overflow: 'hidden', position: 'relative' }}>
                      <MonacoEditor
                        height="160px" language="sql" value={sel.paramSql}
                        onChange={v => { upd({ paramSql: v || '' }); setExecError(null) }}
                        options={{
                          minimap: { enabled: false }, fontSize: 12, lineNumbers: 'on',
                          wordWrap: 'on', scrollBeyondLastLine: false,
                          fontFamily: "'JetBrains Mono', monospace", tabSize: 2,
                          placeholder: 'Write your Query here...',
                        }}
                        theme="vs"
                      />
                      {/* Execute button */}
                      <div style={{ position: 'absolute', bottom: 10, right: 12 }}>
                        <button
                          onClick={handleParamExec}
                          disabled={execRunning}
                          style={{
                            padding: '7px 18px', borderRadius: 20, border: 'none',
                            background: execRunning ? '#0636a0' : '#0747bd',
                            color: '#fff', fontSize: 12, fontWeight: 700,
                            cursor: execRunning ? 'wait' : 'pointer',
                            fontFamily: "'Outfit', sans-serif",
                            display: 'flex', alignItems: 'center', gap: 6,
                            boxShadow: '0 2px 8px rgba(7,71,189,.3)',
                          }}>
                          {execRunning
                            ? <><Spinner light />Running...</>
                            : <><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="10" opacity=".15"/><polygon points="10 8 16 12 10 16"/></svg>Execute</>
                          }
                        </button>
                      </div>
                    </div>

                    {/* Error only */}
                    {execError && (
                      <div style={{ marginTop: 8, padding: '8px 12px', borderRadius: 6, background: '#fff5f5', border: '1px solid #fca5a5', color: '#ca0c45', fontSize: 12, fontFamily: "'JetBrains Mono', monospace" }}>
                        ⚠ {execError}
                      </div>
                    )}
                  </div>
                )}

                {/* List input — only for Select / Multi when listType=list */}
                {showListInput && (
                  <div>
                    <FieldLabel>Param List (comma separated):</FieldLabel>
                    <input value={sel.paramList} onChange={e => upd({ paramList: e.target.value })}
                      style={inputStyle(false)} placeholder="val1,val2,val3"
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                  </div>
                )}
              </div>
            )}

            {/* Bottom: Apply + Remove */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, marginTop: 28 }}>
              <button
                onClick={() => {/* apply is implicit via state */}}
                style={{ padding: '9px 32px', borderRadius: 8, border: 'none', background: '#0747bd', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: "'Outfit', sans-serif", boxShadow: '0 2px 8px rgba(7,71,189,.25)' }}
                onMouseEnter={e => e.currentTarget.style.background = '#0636a0'}
                onMouseLeave={e => e.currentTarget.style.background = '#0747bd'}
              >Apply</button>
              <button
                onClick={() => {
                  const newParams = params.filter((_, i) => i !== selectedIdx)
                  onChange(newParams)
                  setSelectedIdx(Math.min(selectedIdx, newParams.length - 1))
                }}
                style={{ padding: '9px 24px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fff', color: '#ca0c45', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                onMouseEnter={e => e.currentTarget.style.background = '#fff5f5'}
                onMouseLeave={e => e.currentTarget.style.background = '#fff'}
              >Remove</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── Column Tab ────────────────────────────────────────────────────────────────
// ── Link Sub-Tab ──────────────────────────────────────────────────────────────
function LinkSubTab({ app, sel, updLink, columns, params }: {
  app: string
  sel: ColumnData
  columns: ColumnData[]
  params: ParamData[]
  updLink: (patch: Partial<ColumnData['colLink']>) => void
}) {
  const [screenList,  setScreenList]  = useState<{label:string;value:string}[]>([])
  const [reportList,  setReportList]  = useState<{label:string;value:string}[]>([])
  const [listLoading, setListLoading] = useState(false)

  // Build reportMap: rname → iviewid for fetching report params
  const [reportMap, setReportMap] = useState<Record<string, number>>({})

  useEffect(() => {
    if (!app) return
    setListLoading(true)
    Promise.all([
      getForms(app).catch(() => ({ data: { forms: [] } })),
      getReports(app).catch(() => ({ data: { reports: [] } })),
    ]).then(([fRes, rRes]) => {
      const forms = (fRes.data?.forms ?? fRes.data?.data ?? []) as any[]
      const rpts  = (rRes.data?.reports ?? rRes.data?.data ?? []) as any[]
      setScreenList(forms.map(f => ({ value: f.name || '', label: f.caption || f.name || '' })))
      setReportList(rpts.map(r  => ({ value: (r.rname || '').trim(), label: r.rcaption || r.rname || '' })))
      // Build rname→iviewid map for param fetching
      const map: Record<string, number> = {}
      rpts.forEach((r: any) => { if (r.rname && r.iviewid) map[(r.rname || '').trim()] = r.iviewid })
      setReportMap(map)
    }).finally(() => setListLoading(false))
  }, [app])

  const ltype = sel.colLink?.ltype || ''
  const isDyn = !!sel.colLink?.isdynamic
  const selectedScreen = sel.colLink?.lstrName || ''
  // Dynamic=false → screen or report list; Dynamic=true → current report's columns
  const staticOpts  = ltype === 'screen' ? screenList : ltype === 'report' ? reportList : []
  const dynamicOpts = columns.map(c => ({ value: c.cname, label: `${c.caption || c.cname} (${c.cname})` }))

  // Load selected screen's header fields (tables where isGrid=false) for Map Fields Param Name
  const [screenFields,   setScreenFields]   = useState<{label:string;value:string}[]>([])
  const [screenLoading,  setScreenLoading]  = useState(false)
  useEffect(() => {
    if (!app || !selectedScreen || ltype !== 'screen' || isDyn) { setScreenFields([]); return }
    setScreenLoading(true)
    getFormData(app, selectedScreen).then(res => {
      // Server: { status, data: IFormBase }
      // IFormBase.tables: ITable[] — each ITable has { isGrid: boolean, fields: IField[] }
      const form = res.data?.data ?? res.data ?? {}
      const tables: any[] = form.tables ?? []

      // Collect fields from NON-grid tables only (header fields)
      const headerFields: any[] = []
      tables.forEach(t => {
        if (t.isGrid === false || t.isGrid === 'false') {
          ;(t.fields ?? []).forEach((f: any) => {
            const name = f.cname || f.name || f.fieldName || ''
            const cap  = f.caption || f.label || name
            if (name) headerFields.push({ value: name, label: `${cap} (${name})` })
          })
        }
      })

      setScreenFields(headerFields)
    }).catch(() => setScreenFields([]))
    .finally(() => setScreenLoading(false))
  }, [app, selectedScreen, ltype, isDyn])

  // Load selected report's params for Map Fields Param Name (Link Type = Report)
  const [reportParams,  setReportParams]  = useState<{label:string;value:string}[]>([])
  const [rptPrmLoading, setRptPrmLoading] = useState(false)
  useEffect(() => {
    if (!app || !selectedScreen || ltype !== 'report' || isDyn) { setReportParams([]); return }
    const iviewId = reportMap[selectedScreen.trim()]
    if (!iviewId) { setReportParams([]); return }
    setRptPrmLoading(true)
    getReportData(app, iviewId).then(res => {
      const raw = res.data?.data ?? res.data ?? {}
      const parseJ = (v: any) => {
        if (Array.isArray(v)) return v
        if (typeof v === 'string' && v.trim()) { try { return JSON.parse(v) } catch {} }
        return []
      }
      const paramData: any[] = parseJ(raw.paramdata ?? raw.paramData ?? [])
      setReportParams(paramData.map((p: any) => ({
        value: p.paramName || '',
        label: `${p.paramCaption || p.paramName} (${p.paramName})`,
      })).filter((o: any) => !!o.value))
    }).catch(() => setReportParams([]))
    .finally(() => setRptPrmLoading(false))
  }, [app, selectedScreen, ltype, isDyn, reportMap])

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>

        {/* Link Name */}
        <div>
          <FieldLabel>Link Name</FieldLabel>
          <input value={sel.colLink?.lname || ''} onChange={e => updLink({ lname: e.target.value })}
            style={inputStyle(false)} placeholder="Link name"
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
        </div>

        {/* Column Name — disabled (auto-filled from the column itself) */}
        <div>
          <FieldLabel>Column Name</FieldLabel>
          <input value={sel.colLink?.lcolName || sel.cname || ''} readOnly disabled
            style={{ ...inputStyle(false), background: '#f3f4f6', color: '#6b7280', cursor: 'not-allowed' }} />
        </div>

        {/* Is Dynamic — BEFORE Link Type */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <FieldLabel>Is Dynamic</FieldLabel>
          <CssToggle checked={isDyn} onChange={v => updLink({ isdynamic: v, lstrName: '' })} />
        </div>

        {/* Link Type */}
        <div>
          <FieldLabel>Link Type</FieldLabel>
          <CssSelect value={ltype} onChange={v => updLink({ ltype: v, lstrName: '' })} options={[
            { value: '',       label: '-- select type --' },
            { value: 'screen', label: 'Screen' },
            { value: 'report', label: 'Report' },
          ]} />
        </div>

        {/* Screen/Report Name
            isDynamic=true  → dropdown of this report's columns (which column holds the name at runtime)
            isDynamic=false → dropdown of screens or reports from the app
        */}
        <div>
          <FieldLabel>
            Screen/Report Name
            {listLoading && !isDyn && <span style={{ color: '#9ca3af', fontSize: 10, marginLeft: 6 }}>loading…</span>}
          </FieldLabel>
          {isDyn ? (
            <select value={sel.colLink?.lstrName || ''} onChange={e => updLink({ lstrName: e.target.value })}
              style={{ ...inputStyle(false), appearance: 'auto', cursor: 'pointer' }}>
              <option value="">-- select column --</option>
              {dynamicOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : ltype ? (
            <select value={sel.colLink?.lstrName || ''} onChange={e => updLink({ lstrName: e.target.value })}
              style={{ ...inputStyle(false), appearance: 'auto', cursor: listLoading ? 'wait' : 'pointer' }}>
              <option value="">-- select {ltype} --</option>
              {staticOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <input readOnly value="" style={{ ...inputStyle(false), background: '#f9fafb', color: '#9ca3af' }}
              placeholder="Select Link Type first" />
          )}
        </div>

        {/* Category — only shown when Link Type = Screen */}
        {ltype === 'screen' && (
          <div>
            <FieldLabel>Category</FieldLabel>
            <CssSelect value={sel.colLink?.lcate || 'open'} onChange={v => updLink({ lcate: v })} options={[
              { value: 'open', label: 'Open (Open New Form)' },
              { value: 'load', label: 'Load (Load Form)'     },
            ]} />
          </div>
        )}

        {/* Open Type — Popup / Tab / DrillDown */}
        <div style={{ gridColumn: '1 / -1' }}>
          <FieldLabel>Open Type</FieldLabel>
          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            {(['Popup', 'Tab', 'DrillDown'] as const).map(opt => {
              const active = (sel.colLink?.openType ?? 'Tab') === opt
              const colors: Record<string,{bg:string;border:string;color:string}> = {
                Popup:     { bg: active ? '#0747bd' : '#f3f4f6', border: active ? '#0747bd' : '#d1d5db', color: active ? '#fff' : '#374151' },
                Tab:       { bg: active ? '#059669' : '#f3f4f6', border: active ? '#059669' : '#d1d5db', color: active ? '#fff' : '#374151' },
                DrillDown: { bg: active ? '#7c3aed' : '#f3f4f6', border: active ? '#7c3aed' : '#d1d5db', color: active ? '#fff' : '#374151' },
              }
              const c = colors[opt]
              return (
                <button key={opt} onClick={() => updLink({ openType: opt, popUp: opt === 'Popup' })}
                  style={{ padding: '7px 18px', borderRadius: 20, border: `1.5px solid ${c.border}`, background: c.bg, color: c.color, cursor: 'pointer', fontSize: 13, fontWeight: 600, transition: 'all .15s' }}>
                  {opt === 'Popup' ? '⧉ Popup' : opt === 'Tab' ? '⊡ Tab' : '⬇ DrillDown'}
                </button>
              )
            })}
          </div>
          {/* Popup size — only when Popup selected */}
          {(sel.colLink?.openType ?? 'Tab') === 'Popup' && (
            <div style={{ display:'flex', gap:12, marginTop:8 }}>
              <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                <FieldLabel>Popup Width (px)</FieldLabel>
                <input type="number" min={300} max={2400} value={sel.colLink?.popupWidth ?? ''} placeholder="default"
                  onChange={e => updLink({ popupWidth: e.target.value ? Number(e.target.value) : undefined })}
                  style={{ width:130, padding:'7px 10px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:13, fontFamily:"'Outfit',sans-serif", background:'#fff', color:'#111' }} />
              </div>
              <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                <FieldLabel>Popup Height (px)</FieldLabel>
                <input type="number" min={200} max={1600} value={sel.colLink?.popupHeight ?? ''} placeholder="default"
                  onChange={e => updLink({ popupHeight: e.target.value ? Number(e.target.value) : undefined })}
                  style={{ width:130, padding:'7px 10px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:13, fontFamily:"'Outfit',sans-serif", background:'#fff', color:'#111' }} />
              </div>
            </div>
          )}
        </div>

        {/* Ref On Close */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <FieldLabel>Ref On Close</FieldLabel>
          <CssToggle checked={!!sel.colLink?.refOnClose} onChange={v => updLink({ refOnClose: v })} />
        </div>
      </div>

      {/* ── Map Fields ───────────────────────────────────────────────────────── */}
      <div style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <button
            onClick={() => updLink({ mapFields: [...(sel.colLink?.mapFields || []), { lpname: '', lvalue: '', lcol: '' }] })}
            style={{ padding: '7px 18px', borderRadius: 8, border: '1px dashed #0747bd', background: 'rgba(7,71,189,.04)', color: '#0747bd', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
            + Add Map field
          </button>
        </div>

        {(sel.colLink?.mapFields || []).length > 0 && (
          <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
            {/* Header */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 44px', gap: 0, background: '#f3f4f6', padding: '8px 12px', borderBottom: '1px solid #e5e7eb' }}>
              {['Param Name', 'Column', 'Value', 'Action'].map(h => (
                <div key={h} style={{ fontSize: 12, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</div>
              ))}
            </div>
            {/* Rows */}
            {(sel.colLink?.mapFields || []).map((mf: any, mi: number) => (
              <div key={mi} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 44px', gap: 0, padding: '7px 10px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', background: mi % 2 === 0 ? '#fff' : '#fafafa' }}>

                {/* Param Name —
                    isDynamic=true             → free text input
                    isDynamic=false, screen    → screen header fields (isGrid=false tables)
                    isDynamic=false, report    → report params dropdown        */}
                <div style={{ paddingRight: 8 }}>
                  {isDyn ? (
                    <input value={mf.lpname || ''} onChange={e => {
                        const mfs = [...(sel.colLink?.mapFields || [])]; mfs[mi] = { ...mfs[mi], lpname: e.target.value }; updLink({ mapFields: mfs })
                      }}
                      placeholder="param name"
                      style={{ width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' }}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                  ) : (
                    <select value={mf.lpname || ''} onChange={e => {
                        const mfs = [...(sel.colLink?.mapFields || [])]; mfs[mi] = { ...mfs[mi], lpname: e.target.value }; updLink({ mapFields: mfs })
                      }}
                      disabled={ltype === 'screen' && screenLoading || ltype === 'report' && rptPrmLoading}
                      style={{ width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', appearance: 'auto', cursor: (ltype === 'screen' && screenLoading) || (ltype === 'report' && rptPrmLoading) ? 'wait' : 'pointer' }}>
                      <option value="">{
                        (ltype === 'screen' && screenLoading) || (ltype === 'report' && rptPrmLoading)
                          ? 'loading…' : '-- param --'
                      }</option>
                      {ltype === 'screen'
                        ? screenFields.map(o => <option key={o.value} value={o.value}>{o.label}</option>)
                        : ltype === 'report'
                          ? reportParams.map(o => <option key={o.value} value={o.value}>{o.label}</option>)
                          : params.map(p => <option key={p.paramName} value={p.paramName}>{p.paramCaption || p.paramName}</option>)
                      }
                    </select>
                  )}
                </div>

                {/* Column — dropdown from report columns */}
                <div style={{ paddingRight: 8 }}>
                  <select value={mf.lcol || ''} onChange={e => {
                      const mfs = [...(sel.colLink?.mapFields || [])]; mfs[mi] = { ...mfs[mi], lcol: e.target.value }; updLink({ mapFields: mfs })
                    }}
                    style={{ width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', appearance: 'auto', cursor: 'pointer' }}>
                    <option value="">-- column --</option>
                    {columns.map(c => <option key={c.cname} value={c.cname}>{c.caption || c.cname}</option>)}
                  </select>
                </div>

                {/* Value — free text */}
                <div style={{ paddingRight: 8 }}>
                  <input value={mf.lvalue || ''} onChange={e => {
                      const mfs = [...(sel.colLink?.mapFields || [])]; mfs[mi] = { ...mfs[mi], lvalue: e.target.value }; updLink({ mapFields: mfs })
                    }}
                    style={{ width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                </div>

                {/* Delete */}
                <button onClick={() => updLink({ mapFields: (sel.colLink?.mapFields || []).filter((_: any, fi: number) => fi !== mi) })}
                  style={{ width: 28, height: 28, borderRadius: '50%', border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#a00835'}
                  onMouseLeave={e => e.currentTarget.style.background = '#ca0c45'}>−</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Column Tab ────────────────────────────────────────────────────────────────
function ColumnTab({ columns, onChange, app, params, actions }: { columns: ColumnData[]; onChange: (c: ColumnData[]) => void; app: string; params: ParamData[]; actions: any[] }) {
  const [selectedIdx, setSelectedIdx] = useState<number>(columns.length > 0 ? 0 : -1)
  const [detailTab, setDetailTab] = useState<'Column' | 'Link' | 'Conditional Format'>('Column')
  const [dragIdx, setDragIdx] = useState<number | null>(null)

  const add = () => {
    const newCol = defaultColumn(columns.length)
    onChange([...columns, newCol])
    setSelectedIdx(columns.length)
    setDetailTab('Column')
  }

  const upd = (patch: Partial<ColumnData>) => {
    if (selectedIdx < 0) return
    // Duplicate name check when cname changes
    if (patch.cname !== undefined) {
      const trimmed = patch.cname.trim()
      const isDup = columns.some((c, i) => i !== selectedIdx && c.cname.trim() === trimmed && trimmed !== '')
      if (isDup) { toast.error(`Column name "${trimmed}" already exists`); return }
    }
    onChange(columns.map((c, i) => i === selectedIdx ? { ...c, ...patch } : c))
  }

  const updLink = (patch: Partial<ColumnData['colLink']>) => {
    if (selectedIdx < 0) return
    const c = columns[selectedIdx]
    onChange(columns.map((col, i) => i === selectedIdx ? { ...col, colLink: { ...col.colLink, ...patch } } : col))
  }

  const del = () => {
    if (selectedIdx < 0) return
    const next = columns.filter((_, i) => i !== selectedIdx)
    onChange(next)
    setSelectedIdx(Math.min(selectedIdx, next.length - 1))
  }

  const moveUp = (i: number) => {
    if (i === 0) return
    const a = [...columns]; [a[i-1],a[i]]=[a[i],a[i-1]]; onChange(a)
    setSelectedIdx(i - 1)
  }
  const moveDown = (i: number) => {
    if (i === columns.length-1) return
    const a = [...columns]; [a[i],a[i+1]]=[a[i+1],a[i]]; onChange(a)
    setSelectedIdx(i + 1)
  }
  // Drag-and-drop reorder: move column from one index to another.
  const reorderCol = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= columns.length || to >= columns.length) return
    const a = [...columns]
    const [moved] = a.splice(from, 1)
    a.splice(to, 0, moved)
    onChange(a)
    setSelectedIdx(to)
  }

  const sel = selectedIdx >= 0 && selectedIdx < columns.length ? columns[selectedIdx] : null

  // Collect distinct group names for the Merge Group datalist dropdown
  const existingGroups = Array.from(new Set(columns.map(c => c.colGroup).filter(Boolean))) as string[]
  const [mergeExpanded, setMergeExpanded] = useState(true)

  const DETAIL_TABS = ['Column', 'Link', 'Conditional Format'] as const

  return (
    <div style={{ display: 'flex', gap: 0, height: 'calc(100vh - 200px)', minHeight: 420 }}>

      {/* Left: column list */}
      <div style={{ width: 210, flexShrink: 0, background: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px 0 0 8px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Header */}
        <div style={{ padding: '10px 14px', borderBottom: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#374151" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/>
            </svg>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>Column List</span>
          </div>
          <button onClick={add} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1, padding: '0 2px', fontWeight: 700 }} title="Add column">+</button>
        </div>

        {/* Merge preview strip — collapsible */}
        {existingGroups.length > 0 && (
          <div style={{ borderBottom: '1px solid #e5e7eb', background: '#f0f4ff', flexShrink: 0 }}>
            {/* Header row with toggle */}
            <div
              onClick={() => setMergeExpanded(v => !v)}
              style={{ padding: '5px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none' }}
            >
              <span style={{ fontSize: 10, fontWeight: 700, color: '#0747bd', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Merge Groups ({existingGroups.length})
              </span>
              <span style={{ fontSize: 10, color: '#0747bd', transition: 'transform .15s', display: 'inline-block', transform: mergeExpanded ? 'rotate(0deg)' : 'rotate(-90deg)' }}>▼</span>
            </div>
            {/* Collapsible body */}
            {mergeExpanded && (
              <div style={{ padding: '0 10px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {existingGroups.map(grp => {
                  const members = columns.filter(c => c.colGroup === grp).map(c => c.caption || c.cname)
                  return (
                    <div key={grp} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#0747bd', background: 'rgba(7,71,189,.1)', padding: '2px 6px', borderRadius: 100, whiteSpace: 'nowrap', maxWidth: 70, overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0 }}>{grp}</span>
                      <span style={{ fontSize: 10, color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {members.join(' · ')}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Scrollable list */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {columns.length === 0 ? (
            <div style={{ padding: '24px 14px', textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>No columns. Click + to add.</div>
          ) : (() => {
            // Render with group header rows injected between columns
            const items: React.ReactNode[] = []
            let lastGroup: string | null = null
            columns.forEach((c, i) => {
              const grp = c.colGroup || ''
              // Inject a group header row when a new group starts
              if (grp && grp !== lastGroup) {
                items.push(
                  <div key={`grp-${grp}-${i}`} style={{
                    padding: '4px 10px 4px 14px', fontSize: 10, fontWeight: 700,
                    color: '#0747bd', background: 'rgba(7,71,189,.06)',
                    borderBottom: '1px solid rgba(7,71,189,.1)',
                    borderLeft: '3px solid #0747bd',
                    display: 'flex', alignItems: 'center', gap: 5,
                    textTransform: 'uppercase', letterSpacing: '0.05em',
                  }}>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#0747bd" strokeWidth="2.5"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>
                    {grp}
                  </div>
                )
              }
              lastGroup = grp || null

              const isActive = selectedIdx === i
              items.push(
                <div key={i} onClick={() => { setSelectedIdx(i); setDetailTab('Column') }}
                  draggable
                  onDragStart={e => { setDragIdx(i); e.dataTransfer.effectAllowed = 'move' }}
                  onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
                  onDrop={e => { e.preventDefault(); if (dragIdx !== null && dragIdx !== i) reorderCol(dragIdx, i); setDragIdx(null) }}
                  onDragEnd={() => setDragIdx(null)}
                  style={{
                    padding: '7px 10px 7px ' + (grp ? '20px' : '14px'), cursor: 'grab', fontSize: 13,
                    borderBottom: '1px solid #f3f4f6',
                    background: isActive ? 'rgba(7,71,189,.08)' : 'transparent',
                    color: isActive ? '#0747bd' : '#374151',
                    fontWeight: isActive ? 600 : 400,
                    borderLeft: `3px solid ${isActive ? '#0747bd' : grp ? 'rgba(7,71,189,.25)' : 'transparent'}`,
                    opacity: dragIdx === i ? 0.4 : 1,
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                  onMouseEnter={e => { if (!isActive && dragIdx === null) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
                  onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
                >
                  {/* drag handle */}
                  <svg width="8" height="14" viewBox="0 0 8 14" fill="#d1d5db" style={{ flexShrink: 0 }}>
                    {([0,4,8] as number[]).map(y => ([0,4] as number[]).map(x => <circle key={`${x}-${y}`} cx={x+2} cy={y+3} r="1.2"/>))}
                  </svg>
                  {/* up/down on hover */}
                  {isActive && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
                      <button onClick={e => { e.stopPropagation(); moveUp(i) }} disabled={i === 0} style={{ ...arrowBtn, fontSize: 8, padding: 0 }}>▲</button>
                      <button onClick={e => { e.stopPropagation(); moveDown(i) }} disabled={i === columns.length-1} style={{ ...arrowBtn, fontSize: 8, padding: 0 }}>▼</button>
                    </div>
                  )}
                  <div style={{ overflow: 'hidden', flex: 1, minWidth: 0 }}>
                    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: isActive ? 600 : 500 }}>
                      {c.caption || c.cname || <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>unnamed</span>}
                    </div>
                    {c.caption && (
                      <div style={{ fontSize: 10, color: isActive ? '#0747bd99' : '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1 }}>
                        {c.cname}
                      </div>
                    )}
                  </div>
                  {c.isManual && (
                    <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 100, background: 'rgba(7,71,189,.1)', color: '#0747bd', flexShrink: 0 }}>+</span>
                  )}
                </div>
              )
            })
            return items
          })()}
        </div>
      </div>

      {/* Right: detail */}
      <div style={{ flex: 1, background: '#fff', border: '1px solid #e5e7eb', borderLeft: 'none', borderRadius: '0 8px 8px 0', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

        {!sel ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af' }}>
            <div style={{ fontSize: 32, marginBottom: 10, opacity: .2 }}>⊞</div>
            <div style={{ fontSize: 13 }}>Select a column or click + to add one</div>
          </div>
        ) : (
          <>
            {/* Sub-tab bar */}
            <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', padding: '0 20px', flexShrink: 0, background: '#fff' }}>
              {DETAIL_TABS.map(dt => (
                <button key={dt} onClick={() => setDetailTab(dt)} style={{
                  padding: '11px 18px', border: 'none', background: 'none', cursor: 'pointer',
                  fontSize: 13.5, fontWeight: detailTab === dt ? 700 : 400,
                  fontFamily: "'Outfit', sans-serif",
                  color: detailTab === dt ? '#0747bd' : '#6b7280',
                  borderBottom: `2px solid ${detailTab === dt ? '#0747bd' : 'transparent'}`,
                  marginBottom: -1, transition: 'all .12s',
                }}>{dt}</button>
              ))}
            </div>

            {/* Sub-tab content */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>

              {/* ── Column sub-tab ── */}
              {detailTab === 'Column' && (
                <div>
                  {/* Row 1: Name + Caption */}
                  <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 16, marginBottom: 16 }}>
                    <div>
                      <FieldLabel required>Name</FieldLabel>
                      <input value={sel.cname} onChange={e => upd({ cname: e.target.value })}
                        style={inputStyle(false)}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                    <div>
                      <FieldLabel required>Caption</FieldLabel>
                      <input value={sel.caption} onChange={e => upd({ caption: e.target.value })}
                        style={inputStyle(false)}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                  </div>

                  {/* Row 2: Data Type + Width + Decimal + Hidden + Is Link */}
                  <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', marginBottom: 16, flexWrap: 'wrap' }}>
                    <div style={{ flex: '0 0 180px' }}>
                      <FieldLabel required>Data Type</FieldLabel>
                      <CssSelect value={sel.dataType} onChange={v => upd({ dataType: v as any, ...(v === 'numeric' && (sel.alignment ?? 'left') === 'left' ? { alignment: 'right' as const } : {}) })} options={[
                        { value: 'character', label: 'Character' },
                        { value: 'numeric',   label: 'Numeric'   },
                        { value: 'date',      label: 'Date'      },
                        { value: 'image',     label: 'Image'     },
                      ]} />
                    </div>
                    <div style={{ flex: '0 0 110px' }}>
                      <FieldLabel required>Width</FieldLabel>
                      <input type="number" value={sel.colWith} onChange={e => upd({ colWith: +e.target.value })}
                        style={inputStyle(false)}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                    <div style={{ flex: '0 0 110px' }}>
                      <FieldLabel>Decimal</FieldLabel>
                      <input type="number" value={sel.colDecimal} onChange={e => upd({ colDecimal: +e.target.value })}
                        style={inputStyle(false)}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Hidden</FieldLabel>
                      <CssToggle checked={sel.hidden} onChange={v => upd({ hidden: v })} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Is Link</FieldLabel>
                      <CssToggle checked={!!(sel.colLink?.lname)} onChange={v => {
                        if (!v) upd({ colLink: { ...sel.colLink, lname: '' } })
                        else setDetailTab('Link')
                      }} />
                    </div>
                  </div>

                  {/* Row 3: Alignment + Color Picker + Font Style + Merge Group + Link Mode */}
                  <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', marginBottom: 16, flexWrap: 'wrap' }}>
                    <div style={{ flex: '0 0 140px' }}>
                      <FieldLabel>Alignment</FieldLabel>
                      <CssSelect value={sel.alignment} onChange={v => upd({ alignment: v as any })} options={[
                        { value: 'left',   label: 'Left'   },
                        { value: 'center', label: 'Center' },
                        { value: 'right',  label: 'Right'  },
                      ]} />
                    </div>
                    <div style={{ flex: '0 0 120px' }}>
                      <FieldLabel>Color Picker</FieldLabel>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input type="color" value={sel.colorPick || '#000000'} onChange={e => upd({ colorPick: e.target.value })}
                          style={{ width: 48, height: 36, padding: 2, border: '1px solid #e5e7eb', borderRadius: 6, cursor: 'pointer', background: '#fff' }} />
                        <span style={{ fontSize: 11, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{sel.colorPick || '#000000'}</span>
                      </div>
                    </div>
                    <div style={{ flex: '0 0 200px' }}>
                      <FieldLabel>Font Style</FieldLabel>
                      <CssSelect value={sel.fontPick || ''} onChange={v => upd({ fontPick: v || null })} options={[
                        { value: '',       label: '— None —'   },
                        { value: 'bold',   label: 'Bold'       },
                        { value: 'italic', label: 'Italic'     },
                        { value: 'bold italic', label: 'Bold Italic' },
                      ]} />
                    </div>
                    <div style={{ flex: '0 0 200px' }}>
                      <FieldLabel>Merge Group</FieldLabel>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <div style={{ flex: 1, position: 'relative' }}>
                          <input
                            list="merge-group-datalist"
                            value={sel.colGroup || ''}
                            onChange={e => upd({ colGroup: e.target.value })}
                            style={inputStyle(false)}
                            placeholder="e.g. Voucher"
                            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                          />
                          <datalist id="merge-group-datalist">
                            {existingGroups.map(g => <option key={g} value={g} />)}
                          </datalist>
                        </div>
                        {sel.colGroup && (
                          <button
                            onClick={() => upd({ colGroup: '' })}
                            title="Clear merge group"
                            style={{ padding: '0 8px', borderRadius: 6, border: '1px solid #e5e7eb', background: '#fff', color: '#9ca3af', cursor: 'pointer', fontSize: 14, flexShrink: 0 }}
                            onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                            onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
                          >✕</button>
                        )}
                      </div>
                      {sel.colGroup && (
                        <div style={{ marginTop: 4, fontSize: 10, color: '#0747bd' }}>
                          {columns.filter(c => c.colGroup === sel.colGroup).length} col(s) in this group
                        </div>
                      )}
                    </div>
                    {/* Stacked values: other columns shown below this column's value (like cview Custom Table) */}
                    <div style={{ flex: '0 0 260px' }}>
                      <FieldLabel>Stacked values <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: 10 }}>(shown below)</span></FieldLabel>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 4 }}>
                        {(sel.stackCols ?? []).map((sc, si) => {
                          const sd = columns.find(c => c.cname === sc)
                          return (
                            <span key={sc} title={sc} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px 2px 8px', borderRadius: 12, background: '#eef2ff', color: '#3730a3', fontSize: 11.5 }}>
                              <span style={{ color: '#6366f1', fontSize: 10 }}>{si + 1}.</span>{sd?.caption || sc}
                              <button onClick={() => upd({ stackCols: (sel.stackCols ?? []).filter(x => x !== sc) })} title="Remove"
                                style={{ border: 'none', background: 'none', color: '#6366f1', cursor: 'pointer', fontSize: 12, padding: '0 2px', lineHeight: 1 }}>✕</button>
                            </span>
                          )
                        })}
                      </div>
                      <select value="" onChange={e => { const v = e.target.value; if (v) upd({ stackCols: [...(sel.stackCols ?? []), v] }) }}
                        style={{ width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12.5, background: '#ffffff', color: '#111827', appearance: 'auto', cursor: 'pointer' }}>
                        <option value="" style={{ background: '#ffffff', color: '#111827' }}>+ Add a column below…</option>
                        {columns.filter(c => c.cname !== sel.cname && !(sel.stackCols ?? []).includes(c.cname)).map(c => (
                          <option key={c.cname} value={c.cname} style={{ background: '#ffffff', color: '#111827' }}>{c.caption || c.cname}{c.hidden ? ' (hidden)' : ''}</option>
                        ))}
                      </select>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                        <span style={{ fontSize: 11.5, color: '#374151', whiteSpace: 'nowrap' }}>Split by</span>
                        <input value={sel.stackSep ?? ''} maxLength={5} placeholder="e.g. ~"
                          onChange={e => upd({ stackSep: e.target.value || undefined })}
                          title="A~B~C → A, with B and C shown below"
                          style={{ width: 70, padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12.5, fontFamily: 'monospace', background: '#ffffff', color: '#111827' }} />
                        <span style={{ fontSize: 10.5, color: '#9ca3af' }}>A~B~C → A, B and C below</span>
                      </div>
                      {(sel.stackCols ?? []).length > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 11.5, color: '#374151' }}>Position</span>
                          <select value={sel.stackInline ? 'inline' : 'below'} onChange={e => upd({ stackInline: e.target.value === 'inline' || undefined })}
                            title="Next line = each stacked value below the value · Same line = beside the value"
                            style={{ padding: '4px 6px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12, background: '#ffffff', color: '#111827', appearance: 'auto', cursor: 'pointer' }}>
                            <option value="below">Next line</option>
                            <option value="inline">Same line</option>
                          </select>
                          {!sel.stackInline && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#374151', cursor: 'pointer' }}
                              title="Card view: each stacked value shows its column caption, e.g. Voucher Date: 04-10-2026 (not in the table)">
                              <input type="checkbox" checked={!!sel.stackCaption} onChange={e => upd({ stackCaption: e.target.checked || undefined })} />
                              Show caption <span style={{ color: '#9ca3af', fontSize: 10.5 }}>(card view)</span>
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                    <div style={{ flex: '0 0 180px' }}>
                      <FieldLabel>onClick Action <span style={{ fontWeight:400, color:'#9ca3af', fontSize:10 }}>(CurrentRow)</span></FieldLabel>
                      <select
                        value={sel.colAction ?? ''}
                        onChange={e => upd({ colAction: e.target.value || undefined })}
                        style={{ width:'100%', padding:'7px 8px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:13, appearance:'auto' as const, background:'#fff', cursor:'pointer', outline:'none', fontFamily:"'Outfit',sans-serif", color:'#111' }}
                        onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor='#e5e7eb'}>
                        <option value="">— None —</option>
                        {(actions ?? []).filter((a: any) => (a.field ?? '').toLowerCase() === 'currentrow').map((a: any) => (
                          <option key={a.name} value={a.name}>{a.caption || a.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Row 4: Expression (manual) + Tool Tip + Tool Tip Value + Tool Tip SQL — one row */}
                  <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', marginBottom: 20, flexWrap: 'wrap' }}>
                    {sel.isManual && (
                      <div style={{ flex: '0 0 200px' }}>
                        <FieldLabel>Expression</FieldLabel>
                        <input
                          value={sel.colexpression ?? ''}
                          onChange={e => upd({ colexpression: e.target.value })}
                          style={{ ...inputStyle(false), fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                          placeholder="e.g. qty * rate"
                          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                          onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                        />
                      </div>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Tool Tip</FieldLabel>
                      <CssToggle checked={!!(sel.expression !== null && sel.expression !== undefined)} onChange={v => upd({ expression: v ? '' : null })} />
                    </div>
                    <div style={{ flex: '0 0 220px', opacity: sel.expression !== null && sel.expression !== undefined ? 1 : 0.4, pointerEvents: sel.expression !== null && sel.expression !== undefined ? 'auto' : 'none' }}>
                      <FieldLabel>Tool Tip Value</FieldLabel>
                      <input value={sel.expression || ''} onChange={e => upd({ expression: e.target.value })}
                        style={{ ...inputStyle(false), ...(!(sel.expression !== null && sel.expression !== undefined) ? { background: '#f9fafb', cursor: 'not-allowed' } : {}) }}
                        placeholder="Tooltip text" readOnly={!(sel.expression !== null && sel.expression !== undefined)}
                        onFocus={e => { if (sel.expression !== null && sel.expression !== undefined) e.currentTarget.style.borderColor = '#0747bd' }}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                    <div style={{ flex: 1, opacity: sel.expression !== null && sel.expression !== undefined ? 1 : 0.4, pointerEvents: sel.expression !== null && sel.expression !== undefined ? 'auto' : 'none' }}>
                      <FieldLabel>Tool Tip SQL</FieldLabel>
                      <input value={sel.colConditional || ''} onChange={e => upd({ colConditional: e.target.value })}
                        style={{ ...inputStyle(false), ...(!(sel.expression !== null && sel.expression !== undefined) ? { background: '#f9fafb', cursor: 'not-allowed' } : {}) }}
                        placeholder="SELECT ..." readOnly={!(sel.expression !== null && sel.expression !== undefined)}
                        onFocus={e => { if (sel.expression !== null && sel.expression !== undefined) e.currentTarget.style.borderColor = '#0747bd' }}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </div>
                  </div>

                  {/* Row 5: Running Total + Display Total + Sort + Filter + Resize */}
                  <div style={{ display: 'flex', gap: 28, alignItems: 'center', marginBottom: 24, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Running Total</FieldLabel>
                      <CssToggle checked={sel.runningTotal} onChange={v => upd({ runningTotal: v })} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Display Total</FieldLabel>
                      <CssToggle checked={sel.displayToatl} onChange={v => upd({ displayToatl: v })} />
                    </div>
                    {/* separator */}
                    <div style={{ width: 1, height: 36, background: '#e5e7eb', alignSelf: 'center' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Sort</FieldLabel>
                      <CssToggle checked={sel.allowSort ?? true} onChange={v => upd({ allowSort: v })} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Filter</FieldLabel>
                      <CssToggle checked={sel.allowFilter ?? true} onChange={v => upd({ allowFilter: v })} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Resize</FieldLabel>
                      <CssToggle checked={sel.allowResize ?? true} onChange={v => upd({ allowResize: v })} />
                    </div>
                    <div style={{ width:1, height:36, background:'#e5e7eb', alignSelf:'center' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>No Repeat</FieldLabel>
                      <CssToggle checked={sel.noRepeat ?? false} onChange={v => upd({ noRepeat: v })} />
                    </div>
                    <div style={{ width:1, height:36, background:'#e5e7eb', alignSelf:'center' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <FieldLabel>Zero Off</FieldLabel>
                      <CssToggle checked={sel.zeroOff ?? false} onChange={v => upd({ zeroOff: v })} />
                    </div>
                    <div style={{ width:1, height:36, background:'#e5e7eb', alignSelf:'center' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Thousands separator for numbers: on = 12,500.00 · off = 12500.00 (e.g. Emp ID, year, code)">
                      <FieldLabel>Apply Comma</FieldLabel>
                      <CssToggle checked={sel.applyComma ?? true} onChange={v => upd({ applyComma: v })} />
                    </div>
                  </div>

                  {/* Editable Cell — manual columns only */}
                  {sel.isManual && (
                    <div style={{ borderTop:'1px solid #f3f4f6', paddingTop:14 }}>
                      <div style={{ display:'grid', gridTemplateColumns:'auto 1fr', gap:24, alignItems:'flex-end' }}>
                        <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
                          <FieldLabel>Editable Cell</FieldLabel>
                          <CssToggle checked={sel.editableCell ?? false} onChange={v => upd(v ? { editableCell: true } : { editableCell: false, cellEnterAction: undefined, cellEditMode: undefined, cellListType: undefined, cellSql: undefined, cellList: undefined })} />
                        </div>
                        <div style={{ opacity: sel.editableCell ? 1 : 0.4, pointerEvents: sel.editableCell ? 'auto' : 'none' }}>
                          <FieldLabel>Cell Enter Action <span style={{ fontWeight:400, color:'#9ca3af', fontSize:10 }}>(CurrentRow)</span></FieldLabel>
                          <select
                            value={sel.cellEnterAction ?? ''}
                            onChange={e => upd({ cellEnterAction: e.target.value || undefined })}
                            style={{ width:'100%', padding:'7px 8px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:13, appearance:'auto' as const, background:'#fff', cursor: sel.editableCell ? 'pointer' : 'not-allowed', outline:'none', fontFamily:"'Outfit',sans-serif", color:'#111' }}
                            onFocus={e => e.currentTarget.style.borderColor='#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor='#e5e7eb'}>
                            <option value="">— None —</option>
                            {(actions ?? []).filter((a: any) => (a.field ?? '').toLowerCase() === 'currentrow').map((a: any) => (
                              <option key={a.name} value={a.name}>{a.caption || a.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Edit Mode (Input / Select) — Editable Cell on only */}
                      {sel.editableCell && (
                        <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '180px 180px', gap: 16 }}>
                            <div>
                              <FieldLabel>Edit Mode</FieldLabel>
                              <CssSelect value={sel.cellEditMode ?? 'input'} onChange={v => upd(v === 'select' ? { cellEditMode: 'select', cellListType: sel.cellListType ?? 'list' } : { cellEditMode: 'input' })} options={[
                                { value: 'input',  label: 'Input'  },
                                { value: 'select', label: 'Select' },
                              ]} />
                            </div>
                            {(sel.cellEditMode ?? 'input') === 'select' && (
                              <div>
                                <FieldLabel>List Type</FieldLabel>
                                <CssSelect value={sel.cellListType ?? 'list'} onChange={v => upd({ cellListType: v as any })} options={[
                                  { value: 'list', label: 'List' },
                                  { value: 'sql',  label: 'SQL'  },
                                ]} />
                              </div>
                            )}
                          </div>
                          {(sel.cellEditMode ?? 'input') === 'select' && (sel.cellListType ?? 'list') === 'list' && (
                            <div>
                              <FieldLabel>List <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: 10 }}>(comma separated, e.g. Pending,Approved,Rejected)</span></FieldLabel>
                              <input value={sel.cellList ?? ''} onChange={e => upd({ cellList: e.target.value || undefined })} placeholder="Pending,Approved,Rejected"
                                style={{ width: '100%', boxSizing: 'border-box', padding: '7px 8px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, outline: 'none', fontFamily: "'Outfit',sans-serif" }} />
                            </div>
                          )}
                          {(sel.cellEditMode ?? 'input') === 'select' && sel.cellListType === 'sql' && (
                            <div>
                              <FieldLabel>SQL <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: 10 }}>(1st column = value, 2nd = label · :param, :rowColumn, :appVariable)</span></FieldLabel>
                              <textarea value={sel.cellSql ?? ''} onChange={e => upd({ cellSql: e.target.value || undefined })} rows={4}
                                placeholder={"select uomid, uomname from uom order by uomname"}
                                style={{ width: '100%', boxSizing: 'border-box', padding: '7px 8px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12.5, outline: 'none', fontFamily: "'JetBrains Mono', Consolas, monospace", resize: 'vertical' }} />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Apply button + Remove (manual only) */}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 12 }}>
                    <button style={{ padding: '9px 36px', borderRadius: 8, border: 'none', background: '#0747bd', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: "'Outfit', sans-serif", boxShadow: '0 2px 8px rgba(7,71,189,.25)' }}
                      onMouseEnter={e => e.currentTarget.style.background = '#0636a0'}
                      onMouseLeave={e => e.currentTarget.style.background = '#0747bd'}
                    >Apply</button>
                    {sel.isManual && (
                      <button onClick={del} style={{ padding: '9px 24px', borderRadius: 8, border: '1px solid #fca5a5', background: '#fff', color: '#ca0c45', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                        onMouseEnter={e => e.currentTarget.style.background = '#fff5f5'}
                        onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                      >Remove</button>
                    )}
                  </div>
                </div>
              )}

              {/* ── Link sub-tab ── */}
              {detailTab === 'Link' && sel && (
                <LinkSubTab app={app} sel={sel} updLink={updLink} columns={columns} params={params} />
              )}

              {/* ── Conditional Format sub-tab ── */}
              {detailTab === 'Conditional Format' && sel && (() => {
                const cfs: GroupCondFmt[] = sel.condFormat ?? []

                const addCF = () => upd({ condFormat: [...cfs, { id: uid(), condition: '', foreColor: '#000000', backColor: '#ffffff', fontSize: 13, bold: false, italic: false, underline: false, indent: 0 }] })
                const delCF = (ci: number) => upd({ condFormat: cfs.filter((_, i) => i !== ci) })
                const dupCF = (ci: number) => upd({ condFormat: [...cfs.slice(0, ci + 1), { ...cfs[ci], id: uid() }, ...cfs.slice(ci + 1)] })
                const updCF = (ci: number, patch: Partial<GroupCondFmt>) => upd({ condFormat: cfs.map((r, i) => i === ci ? { ...r, ...patch } : r) })

                const tgInp: React.CSSProperties = { width: '100%', padding: '4px 7px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' }

                return (
                  <div>
                    {/* Blue header */}
                    <div style={{ background: '#0747bd', borderRadius: '8px 8px 0 0', padding: '9px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 0 }}>
                      <span style={{ color: '#fff', fontWeight: 700, fontSize: 14 }}>Conditional Format</span>
                      <button onClick={() => {}} style={{ padding: '5px 18px', borderRadius: 5, border: 'none', background: '#f59e0b', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Apply</button>
                    </div>

                    {/* Orange sub-header */}
                    <div style={{ background: '#f59e0b', padding: '7px 10px', display: 'grid', gridTemplateColumns: '1fr 60px 60px 54px 46px 46px 72px 54px 36px 64px', alignItems: 'center', gap: 0 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>Condition</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Fore<br/>Color</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Back<br/>Color</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Size</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Bold</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Italic</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Underline</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Indent</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', textAlign: 'center' }}>Filter</span>
                      <button onClick={addCF} style={{ padding: '3px 8px', borderRadius: 20, border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3, justifyContent: 'center' }}>+ New</button>
                    </div>

                    {/* Rows */}
                    <div style={{ border: '1px solid #e5e7eb', borderTop: 'none', borderRadius: '0 0 8px 8px', maxHeight: 400, overflowY: 'auto', background: '#fff' }}>
                      {cfs.length === 0 ? (
                        <div style={{ padding: '20px', textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>No rules. Click + New to add a conditional format rule.</div>
                      ) : cfs.map((cf, ci) => (
                        <div key={cf.id} style={{ display: 'grid', gridTemplateColumns: '1fr 60px 60px 54px 46px 46px 72px 54px 36px 64px', alignItems: 'center', gap: 0, padding: '6px 10px', borderBottom: '1px solid #f3f4f6', background: ci % 2 === 0 ? '#fff' : '#fafafa' }}>

                          {/* Condition */}
                          <input value={cf.condition} onChange={e => updCF(ci, { condition: e.target.value })}
                            style={{ ...tgInp, marginRight: 8 }} placeholder="e.g. LVL == 0"
                            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />

                          {/* Fore Color */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <input type="color" value={cf.foreColor} onChange={e => updCF(ci, { foreColor: e.target.value })}
                              style={{ width: 44, height: 28, border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', padding: 2, background: '#fff' }} />
                          </div>

                          {/* Back Color */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <input type="color" value={cf.backColor} onChange={e => updCF(ci, { backColor: e.target.value })}
                              style={{ width: 44, height: 28, border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', padding: 2, background: '#fff' }} />
                          </div>

                          {/* Font Size */}
                          <input type="number" value={cf.fontSize} onChange={e => updCF(ci, { fontSize: +e.target.value })}
                            style={{ ...tgInp, width: 44, textAlign: 'center' }}
                            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />

                          {/* Bold */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <CssToggle checked={cf.bold} onChange={v => updCF(ci, { bold: v })} />
                          </div>

                          {/* Italic */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <CssToggle checked={cf.italic} onChange={v => updCF(ci, { italic: v })} />
                          </div>

                          {/* Underline */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <CssToggle checked={cf.underline} onChange={v => updCF(ci, { underline: v })} />
                          </div>

                          {/* Indent */}
                          <input type="number" value={cf.indent} onChange={e => updCF(ci, { indent: +e.target.value })}
                            style={{ ...tgInp, width: 44, textAlign: 'center' }}
                            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />

                          {/* Duplicate (brush) */}
                          <div style={{ display: 'flex', justifyContent: 'center' }}>
                            <button onClick={() => dupCF(ci)} title="Duplicate"
                              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: '#6b7280', padding: '1px 4px' }}
                              onMouseEnter={e => e.currentTarget.style.color = '#0747bd'}
                              onMouseLeave={e => e.currentTarget.style.color = '#6b7280'}>🖌</button>
                          </div>

                          {/* Delete + Add */}
                          <div style={{ display: 'flex', gap: 4, justifyContent: 'center', alignItems: 'center' }}>
                            <button onClick={() => delCF(ci)}
                              style={{ width: 22, height: 22, borderRadius: '50%', border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                            <button onClick={addCF}
                              style={{ width: 22, height: 22, borderRadius: '50%', border: 'none', background: '#059669', color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })()}

            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Group / Pivot Tab ─────────────────────────────────────────────────────────
// ── Pivot Tab ─────────────────────────────────────────────────────────────────
function PivotTab({ pivots, columns, onChange }: {
  pivots: PivotData[]
  columns: ColumnData[]
  onChange: (p: PivotData[]) => void
}) {
  // Dimension / Measure: by data type (numeric → Measure), unless moved with ⇄ (role 'kind' entries)
  const kindOf = (c: ColumnData): 'dim' | 'measure' => {
    const o = pivots.find(p => p.role === 'kind' && p.column === c.cname)?.kind
    return o ?? (c.dataType === 'numeric' ? 'measure' : 'dim')
  }
  const dimCols  = columns.filter(c => kindOf(c) === 'dim')
  const measCols = columns.filter(c => kindOf(c) === 'measure')
  // ⇄ move a field between Dimension and Measure (its row / column / measure placement is cleared)
  const moveKind = (c: ColumnData) => {
    const to: 'dim' | 'measure' = kindOf(c) === 'dim' ? 'measure' : 'dim'
    const natural: 'dim' | 'measure' = c.dataType === 'numeric' ? 'measure' : 'dim'
    const rest = pivots.filter(p => p.column !== c.cname)
    onChange(to === natural ? rest : [...rest, { id: uid(), name: c.cname.toUpperCase(), type: 'Pivot Column', column: c.cname, role: 'kind', kind: to }])
  }

  const rows    = pivots.filter(p => p.role === 'row').map(p => p.column)
  const cols    = pivots.filter(p => p.role === 'column').map(p => p.column)
  const meas    = pivots.filter(p => p.role === 'measure').map(p => p.column)

  const setZone = (col: string, zone: 'row' | 'column' | 'measure' | null) => {
    // Remove existing entry for this col (its ⇄ Dimension / Measure choice stays)
    const filtered = pivots.filter(p => p.column !== col || p.role === 'kind')
    if (zone === null) { onChange(filtered); return }
    onChange([...filtered, { id: uid(), name: col.toUpperCase(), type: 'Pivot Column', column: col, role: zone }])
  }

  const removeFromZone = (col: string) => setZone(col, null)
  // ◀ ▶ change a field's position inside its zone (ROWS: outer → inner grouping order) — swaps the two entries in the saved list
  const moveInZone = (col: string, dir: -1 | 1) => {
    const ent = pivots.find(p => p.column === col && p.role !== 'kind')
    if (!ent) return
    const same = pivots.filter(p => p.role === ent.role)
    const k = same.indexOf(ent) + dir
    if (k < 0 || k >= same.length) return
    const a = pivots.indexOf(ent), b = pivots.indexOf(same[k])
    const n = [...pivots]; [n[a], n[b]] = [n[b], n[a]]; onChange(n)
  }
  // Order By (ROWS / COLUMNS): sort the field's values by itself or another column (e.g. a process seq no), Asc / Desc
  const ordOf = (col: string) => pivots.find(p => p.column === col && (p.role === 'row' || p.role === 'column'))
  const setOrd = (col: string, patch: Partial<PivotData>) => onChange(pivots.map(p => p.column === col && (p.role === 'row' || p.role === 'column') ? { ...p, ...patch } : p))
  const arrowSt: React.CSSProperties = { cursor: 'pointer', fontSize: 9, lineHeight: 1, padding: '1px 2px', borderRadius: 3, background: 'rgba(255,255,255,.22)' }

  // measure aggregation: numeric → Sum, text / date → Value (the cell shows the value itself)
  const aggOf = (col: string) => pivots.find(p => p.role === 'measure' && p.column === col)?.agg
    ?? (columns.find(c => c.cname === col)?.dataType === 'numeric' ? 'sum' : 'value')
  const setAgg = (col: string, agg: string) => onChange(pivots.map(p => p.role === 'measure' && p.column === col ? { ...p, agg: agg as PivotData['agg'] } : p))
  const Zone = ({ label, items, color, withAgg, withOrder }: { label: string; items: string[]; color: string; withAgg?: boolean; withOrder?: boolean }) => (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 5 }}>{label}</div>
      <div style={{ minHeight: 36, background: '#f3f4f6', borderRadius: 6, padding: '5px 8px', display: 'flex', flexWrap: 'wrap', gap: 5, border: '1px dashed #d1d5db' }}>
        {items.length === 0 && <span style={{ fontSize: 11, color: '#9ca3af', lineHeight: '26px' }}>drag or select from left</span>}
        {items.map(v => (
          <span key={v} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', background: color, color: '#fff', borderRadius: 12, fontSize: 11, fontWeight: 600 }}>
            {items.length > 1 && items.indexOf(v) > 0 && <span title="Move left (before)" onClick={() => moveInZone(v, -1)} style={arrowSt}>◀</span>}
            {columns.find(c => c.cname === v)?.caption || v}
            {items.length > 1 && items.indexOf(v) < items.length - 1 && <span title="Move right (after)" onClick={() => moveInZone(v, 1)} style={arrowSt}>▶</span>}
            {withOrder && (() => { const o = ordOf(v); return (<>
              <select value={o?.orderBy ?? ''} onChange={e => setOrd(v, { orderBy: e.target.value || undefined })} onClick={e => e.stopPropagation()} title="Order By"
                style={{ width: 'auto', maxWidth: 120, padding: '0 4px', height: 18, fontSize: 10, borderRadius: 8, border: 'none', background: 'rgba(255,255,255,.25)', color: '#fff', boxShadow: 'none', cursor: 'pointer', appearance: 'auto' as any }}>
                <option value="" style={{ color: '#111' }}>Order: data</option>
                {columns.map(c => <option key={c.cname} value={c.cname} style={{ color: '#111' }}>Order: {c.caption || c.cname}{c.cname === v ? ' (self)' : ''}</option>)}
              </select>
              {o?.orderBy && <span title={o.orderDir === 'desc' ? 'Descending — click for Ascending' : 'Ascending — click for Descending'}
                onClick={() => setOrd(v, { orderDir: o.orderDir === 'desc' ? 'asc' : 'desc' })} style={{ ...arrowSt, fontSize: 10 }}>{o.orderDir === 'desc' ? '↓' : '↑'}</span>}
            </>) })()}
            {(() => {
              // Split: "AMC|CGST|SGST" + "1500|37.50|37.50" → 3 rows, the parts of every split field paired by position
              const ent = pivots.find(p => p.column === v && p.role !== 'kind')
              const setSplit = (d: string) => onChange(pivots.map(p => p === ent ? { ...p, split: d || undefined } : p))
              return (
                <select value={ent?.split ?? ''} onChange={e => setSplit(e.target.value)} onClick={e => e.stopPropagation()} title="Split the value into several rows by this character"
                  style={{ width: 'auto', padding: '0 4px', height: 18, fontSize: 10, borderRadius: 8, border: 'none', background: ent?.split ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.25)', color: ent?.split ? '#111' : '#fff', boxShadow: 'none', cursor: 'pointer', appearance: 'auto' as any }}>
                  <option value="" style={{ color: '#111' }}>No split</option>
                  {['|', ',', ';', '~', '/'].map(d => <option key={d} value={d} style={{ color: '#111' }}>Split {d}</option>)}
                </select>
              )
            })()}
            {withAgg && (
              <select value={aggOf(v)} onChange={e => setAgg(v, e.target.value)} onClick={e => e.stopPropagation()} title="Aggregation"
                style={{ width: 'auto', padding: '0 4px', height: 18, fontSize: 10, borderRadius: 8, border: 'none', background: 'rgba(255,255,255,.25)', color: '#fff', boxShadow: 'none', cursor: 'pointer', appearance: 'auto' as any }}>
                {[['sum','Sum'],['count','Count'],['avg','Avg'],['min','Min'],['max','Max'],['value','Value']].map(([k, t]) => <option key={k} value={k} style={{ color: '#111' }}>{t}</option>)}
              </select>
            )}
            <span onClick={() => removeFromZone(v)} style={{ cursor: 'pointer', opacity: .75, fontWeight: 700, fontSize: 12 }}>✕</span>
          </span>
        ))}
      </div>
    </div>
  )

  const ColItem = ({ c, isDim }: { c: ColumnData; isDim: boolean }) => {
    const inRow  = rows.includes(c.cname)
    const inCol  = cols.includes(c.cname)
    const inMeas = meas.includes(c.cname)
    const active = inRow || inCol || inMeas
    const badge  = inRow ? 'ROW' : inCol ? 'COL' : inMeas ? 'Σ' : null

    const handleClick = () => {
      if (isDim) {
        if (inRow)  setZone(c.cname, 'column')
        else if (inCol) setZone(c.cname, null)
        else setZone(c.cname, 'row')
      } else {
        setZone(c.cname, inMeas ? null : 'measure')
      }
    }

    return (
      <div onClick={handleClick}
        style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 8px', borderRadius: 5, cursor: 'pointer', background: active ? '#0747bd12' : 'transparent', marginBottom: 2 }}
        onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = active ? '#0747bd1a' : '#f3f4f6'}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = active ? '#0747bd12' : 'transparent'}
      >
        <div style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${active ? '#0747bd' : '#d1d5db'}`, background: active ? '#0747bd' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {active && <span style={{ color: '#fff', fontSize: 8, lineHeight: 1 }}>✓</span>}
        </div>
        <span style={{ fontSize: 12, color: '#374151', flex: 1 }}>{c.caption || c.cname}</span>
        <span style={{ fontSize: 9, color: '#6b7280', fontFamily: 'monospace' }}>{c.cname}</span>
        {(c.dataType === 'numeric') !== !isDim && <span title={isDim ? 'Numeric field used as a Dimension' : 'Text field used as a Measure (values summed)'} style={{ fontSize: 9, color: '#b45309' }}>moved</span>}
        <span onClick={e => { e.stopPropagation(); moveKind(c) }} title={isDim ? 'Move to Measure' : 'Move to Dimension'}
          style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', padding: '0 4px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', lineHeight: '14px', cursor: 'pointer' }}
          onMouseEnter={e => { e.currentTarget.style.color = '#0747bd'; e.currentTarget.style.borderColor = '#0747bd' }}
          onMouseLeave={e => { e.currentTarget.style.color = '#6b7280'; e.currentTarget.style.borderColor = '#d1d5db' }}>⇄</span>
        {badge && <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 8, background: isDim ? '#0747bd22' : '#10b98122', color: isDim ? '#0747bd' : '#059669' }}>{badge}</span>}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', gap: 0, height: 'calc(100vh - 230px)', minHeight: 360, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
      {/* Left: field selector */}
      <div style={{ width: 240, borderRight: '1px solid #e5e7eb', overflowY: 'auto', padding: '14px 12px', flexShrink: 0, background: '#fafafa' }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 8 }}>Dimension</div>
        {dimCols.map(c => <ColItem key={c.cname} c={c} isDim={true} />)}
        <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', margin: '14px 0 8px' }}>Measure</div>
        {measCols.map(c => <ColItem key={c.cname} c={c} isDim={false} />)}
        <div style={{ marginTop: 14, padding: '8px', background: '#f0f9ff', borderRadius: 6, fontSize: 10, color: '#0369a1', lineHeight: 1.5 }}>
          Dim click: <b>Row → Col → Remove</b><br/>
          Measure click: <b>toggle Σ</b><br/>
          <b>⇄</b>: move a field to Measure / Dimension
        </div>
      </div>

      {/* Right: zones */}
      <div style={{ flex: 1, padding: '20px 24px', overflowY: 'auto' }}>
        <Zone label="ROWS"    items={rows} color="#0747bd" withOrder />
        <Zone label="COLUMNS" items={cols} color="#f59e0b" withOrder />
        <Zone label="MEASURE" items={meas} color="#10b981" withAgg />
        <div style={{ marginTop: -6, marginBottom: 12, fontSize: 10, color: '#6b7280' }}>
          <b>Split</b> (any field): a value like "AMC|CGST|SGST" becomes one row per part; split fields pair up by position (e.g. out1 "A|B" with outval "1500|37.50").<br />
          Rows / Columns: <b>Order</b> — sort a field's values by itself or another column (e.g. a process sequence no, can be a hidden column), ↑ Asc / ↓ Desc; "data" keeps the report's row order.<br />
          Measure: <b>Sum</b> / Count / Avg / Min / Max, or <b>Value</b> — the cell shows the value itself (dates, text like "-4.42 %"); totals are shown only for Sum / Count.
        </div>
        {(rows.length > 0 || cols.length > 0) && meas.length > 0 && (
          <div style={{ marginTop: 20, padding: '10px 14px', background: '#f0fdf4', borderRadius: 6, border: '1px solid #bbf7d0', fontSize: 12, color: '#15803d' }}>
            ✓ Pivot configured — {rows.length} row(s), {cols.length} col(s), {meas.length} measure(s). Saved with report.
          </div>
        )}
        {meas.length === 0 && (
          <div style={{ marginTop: 20, padding: '10px 14px', background: '#fff7ed', borderRadius: 6, border: '1px solid #fed7aa', fontSize: 12, color: '#c2410c' }}>
            ⚠ Select at least one Measure to build a pivot.
          </div>
        )}
      </div>
    </div>
  )
}

// ── Group Tab ─────────────────────────────────────────────────────────────────
function GroupTab({ groups, columns, onChange, label }: { groups: GroupData[]; columns: ColumnData[]; onChange: (g: GroupData[]) => void; label: string }) {
  const [selIdx, setSelIdx] = useState<number>(groups.length > 0 ? 0 : -1)

  const add    = () => { const g: GroupData = { id: uid(), groupName: '', displayCol: '' }; onChange([...groups, g]); setSelIdx(groups.length) }
  const del    = (i: number) => { onChange(groups.filter((_, idx) => idx !== i)); setSelIdx(Math.min(selIdx, groups.length - 2)) }
  const updG   = (patch: Partial<GroupData>) => { if (selIdx < 0) return; onChange(groups.map((g, i) => i === selIdx ? { ...g, ...patch } : g)) }
  const sel    = selIdx >= 0 && selIdx < groups.length ? groups[selIdx] : null

  const colOpts = columns.map(c => ({ value: c.cname, label: `${c.cname} — ${c.caption}` }))
  const inp: React.CSSProperties = { width: '100%', padding: '7px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' }
  const tgInp: React.CSSProperties = { ...inp, height: 32, padding: '4px 8px', fontSize: 12 }

  return (
    <div style={{ display: 'flex', height: 'calc(100vh - 230px)', minHeight: 400, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', background: '#f3f4f6' }}>

      {/* Left: group list */}
      <div style={{ width: 200, flexShrink: 0, background: '#e5e7eb', borderRight: '1px solid #d1d5db', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '8px 12px', background: '#d1d5db', borderBottom: '1px solid #c4c4c4', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>{label}</span>
          <button onClick={add} style={{ width: 22, height: 22, borderRadius: 4, border: '1px solid #9ca3af', background: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {groups.length === 0
            ? <div style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>Click + to add</div>
            : groups.map((g, i) => {
              const isActive = selIdx === i
              const col = columns.find(c => c.cname === g.groupName)
              const caption = col ? (col.caption || g.groupName) : g.groupName
              const moveUp   = (e: React.MouseEvent) => { e.stopPropagation(); if (i === 0) return; const arr = [...groups]; [arr[i-1], arr[i]] = [arr[i], arr[i-1]]; onChange(arr); setSelIdx(i - 1) }
              const moveDown = (e: React.MouseEvent) => { e.stopPropagation(); if (i === groups.length - 1) return; const arr = [...groups]; [arr[i], arr[i+1]] = [arr[i+1], arr[i]]; onChange(arr); setSelIdx(i + 1) }
              return (
                <div key={g.id} onClick={() => setSelIdx(i)}
                  style={{ padding: '6px 8px 6px 12px', cursor: 'pointer', borderBottom: '1px solid #d1d5db', display: 'flex', alignItems: 'center', gap: 4, background: isActive ? 'rgba(0,0,0,.07)' : 'transparent' }}
                  onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'rgba(0,0,0,.04)' }}
                  onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}>
                  {/* Level badge */}
                  <span style={{ fontSize: 10, fontWeight: 700, color: '#fff', background: '#6b7280', borderRadius: 3, padding: '1px 5px', flexShrink: 0, minWidth: 18, textAlign: 'center' }}>{i + 1}</span>
                  <div style={{ overflow: 'hidden', flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: isActive ? 600 : 500, color: isActive ? '#111827' : '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {caption || <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>unnamed</span>}
                    </div>
                    {g.groupName && g.groupName !== caption && (
                      <div style={{ fontSize: 10, color: '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.groupName}</div>
                    )}
                  </div>
                  {/* Up / Down / Delete */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
                    <button onClick={moveUp} disabled={i === 0}
                      title="Move up (higher level)"
                      style={{ background: 'none', border: 'none', cursor: i === 0 ? 'default' : 'pointer', color: i === 0 ? '#d1d5db' : '#6b7280', fontSize: 10, lineHeight: 1, padding: '1px 3px' }}
                      onMouseEnter={e => { if (i > 0) e.currentTarget.style.color = '#0747bd' }}
                      onMouseLeave={e => { e.currentTarget.style.color = i === 0 ? '#d1d5db' : '#6b7280' }}>▲</button>
                    <button onClick={moveDown} disabled={i === groups.length - 1}
                      title="Move down (lower level)"
                      style={{ background: 'none', border: 'none', cursor: i === groups.length - 1 ? 'default' : 'pointer', color: i === groups.length - 1 ? '#d1d5db' : '#6b7280', fontSize: 10, lineHeight: 1, padding: '1px 3px' }}
                      onMouseEnter={e => { if (i < groups.length - 1) e.currentTarget.style.color = '#0747bd' }}
                      onMouseLeave={e => { e.currentTarget.style.color = i === groups.length - 1 ? '#d1d5db' : '#6b7280' }}>▼</button>
                  </div>
                  <button onClick={e => { e.stopPropagation(); del(i) }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 13, flexShrink: 0, padding: '0 2px' }}
                    onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                    onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}>🗑</button>
                </div>
              )
            })
          }
        </div>
      </div>

      {/* Right: detail */}
      <div style={{ flex: 1, background: '#fff', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '8px 16px', background: '#d1d5db', borderBottom: '1px solid #c4c4c4', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>Group Settings</span>
          {sel?.groupName && (
            <>
              <span style={{ color: '#9ca3af' }}>—</span>
              <span style={{ fontSize: 13, color: '#374151' }}>
                {(() => { const col = columns.find(c => c.cname === sel.groupName); return col ? (col.caption || sel.groupName) : sel.groupName })()}
              </span>
              <span style={{ fontSize: 11, color: '#9ca3af', fontFamily: 'monospace' }}>({sel.groupName})</span>
            </>
          )}
        </div>

        {!sel ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 28, opacity: .2 }}>⊟</div>
            <div style={{ fontSize: 13 }}>Select a group or click + to add</div>
          </div>
        ) : (
          <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>

            {/* Group Name + Show In Group */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <FieldLabel required>Group Name (Column)</FieldLabel>
                {columns.length > 0
                  ? <select value={sel.groupName} onChange={e => updG({ groupName: e.target.value })} style={{ ...inp, appearance: 'auto', cursor: 'pointer' }}>
                      <option value="">-- select column --</option>
                      {colOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  : <input value={sel.groupName} onChange={e => updG({ groupName: e.target.value })} style={inp} placeholder="column name" />
                }
              </div>
              <div>
                <FieldLabel>Show In Group</FieldLabel>
                <select
                  value={sel.displayCol ?? ''}
                  onChange={e => updG({ displayCol: e.target.value })}
                  style={{ ...inp, appearance: 'auto', cursor: 'pointer' }}>
                  <option value="">— same as group —</option>
                  {colOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            </div>

            {/* Footer Display Name + Footer Column */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <FieldLabel>Footer Display Name</FieldLabel>
                <input
                  value={sel.footerName ?? ''}
                  onChange={e => updG({ footerName: e.target.value })}
                  style={inp}
                  placeholder="Subtotal (default)"
                />
                <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                  Use <code style={{ background: '#f3f4f6', padding: '0 3px', borderRadius: 3 }}>{'{count}'}</code>,{' '}
                  <code style={{ background: '#f3f4f6', padding: '0 3px', borderRadius: 3 }}>{'{columnname}'}</code>{' '}
                  — e.g. <em>Total Of {'{partyledger}'}</em>
                </div>
              </div>
              <div>
                <FieldLabel>Footer Label Column</FieldLabel>
                <select
                  value={sel.footerCol ?? ''}
                  onChange={e => updG({ footerCol: e.target.value })}
                  style={{ ...inp, appearance: 'auto', cursor: 'pointer' }}>
                  <option value="">— first column (default) —</option>
                  {colOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                  Column where the footer label text is shown
                </div>
              </div>
            </div>

            {/* Show Count In */}
            <div>
              <FieldLabel>Show Count (N) In</FieldLabel>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                {(['both', 'header', 'footer'] as const).map(opt => {
                  const labels = { both: 'Both', header: 'Header only', footer: 'Footer only' }
                  const examples = {
                    both:   'CSS SUPPLIER (12)  …  Subtotal (12)',
                    header: 'CSS SUPPLIER (12)  …  Subtotal',
                    footer: 'CSS SUPPLIER       …  Subtotal (12)',
                  }
                  const active = (sel.showCount ?? 'both') === opt
                  return (
                    <div key={opt} onClick={() => updG({ showCount: opt })}
                      style={{ flex: 1, padding: '8px 10px', borderRadius: 6, border: `1.5px solid ${active ? '#0747bd' : '#e5e7eb'}`, background: active ? '#eef3ff' : '#fff', cursor: 'pointer', transition: 'all .15s' }}>
                      <div style={{ fontSize: 12, fontWeight: active ? 700 : 500, color: active ? '#0747bd' : '#374151', marginBottom: 3 }}>{labels[opt]}</div>
                      <div style={{ fontSize: 10, color: '#9ca3af', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{examples[opt]}</div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Numeric Totals In */}
            <div>
              <FieldLabel>Numeric Subtotals Show In</FieldLabel>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                {(['footer', 'header', 'both'] as const).map(opt => {
                  const labels  = { footer: 'Footer only', header: 'Header only', both: 'Both' }
                  const examples = {
                    footer: 'Header: CSS SUPPLIER  |  Footer: 5,600  300  300',
                    header: 'Header: CSS SUPPLIER  5,600  300  |  Footer: Subtotal',
                    both:   'Header: CSS SUPPLIER  5,600  |  Footer: Subtotal  5,600',
                  }
                  const active = (sel.totalIn ?? 'footer') === opt
                  return (
                    <div key={opt} onClick={() => updG({ totalIn: opt })}
                      style={{ flex: 1, padding: '8px 10px', borderRadius: 6, border: `1.5px solid ${active ? '#0747bd' : '#e5e7eb'}`, background: active ? '#eef3ff' : '#fff', cursor: 'pointer', transition: 'all .15s' }}>
                      <div style={{ fontSize: 12, fontWeight: active ? 700 : 500, color: active ? '#0747bd' : '#374151', marginBottom: 3 }}>{labels[opt]}</div>
                      <div style={{ fontSize: 10, color: '#9ca3af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{examples[opt]}</div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* No Repeat + Extra Footer header */}
            <div style={{ display:'flex', alignItems:'center', gap:28, paddingTop:4, borderTop:'1px solid #f3f4f6' }}>
              <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                <div style={{ fontSize:12, fontWeight:600, color:'#374151' }}>No Repeat Column Data</div>
                <CssToggle checked={sel.noRepeat ?? false} onChange={v => updG({ noRepeat: v })} />
              </div>
              <div style={{ fontSize:11, color:'#9ca3af' }}>Row-span group column — same value merged into one cell</div>
            </div>

            {/* Default Collapse */}
            <div style={{ display:'flex', alignItems:'center', gap:28, paddingTop:4, borderTop:'1px solid #f3f4f6' }}>
              <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                <div style={{ fontSize:12, fontWeight:600, color:'#374151' }}>Default Collapse</div>
                <CssToggle checked={sel.defaultCollapse ?? false} onChange={v => updG({ defaultCollapse: v })} />
              </div>
              <div style={{ fontSize:11, color:'#9ca3af' }}>Collapse this group by default when report loads</div>
            </div>

            {/* ── Extra Footer ─────────────────────────────────────────────── */}
            <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Extra Footer</div>
                  <CssToggle checked={sel.extraFooter ?? false} onChange={v => updG({ extraFooter: v, extraFooterRows: sel.extraFooterRows ?? [] })} />
                </div>
                {sel.extraFooter && (
                  <button onClick={() => {
                    const newRow: ExtraFooterRow = { id: uid(), caption: '', captionCol: '', items: [] }
                    updG({ extraFooterRows: [...(sel.extraFooterRows ?? []), newRow] })
                  }}
                    style={{ padding: '4px 12px', borderRadius: 5, border: '1px solid #0747bd', background: '#eef3ff', color: '#0747bd', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                    + Add Row
                  </button>
                )}
              </div>

              {sel.extraFooter && (sel.extraFooterRows ?? []).map((efr, efIdx) => {
                const updRow = (patch: Partial<ExtraFooterRow>) => {
                  const rows = (sel.extraFooterRows ?? []).map((r, i) => i === efIdx ? { ...r, ...patch } : r)
                  updG({ extraFooterRows: rows })
                }
                const delRow = () => updG({ extraFooterRows: (sel.extraFooterRows ?? []).filter((_, i) => i !== efIdx) })
                const addItem = () => {
                  const items = [...(efr.items ?? []), { id: uid(), column: '', formula: '' }]
                  updRow({ items })
                }
                const updItem = (iIdx: number, patch: Partial<ExtraFooterItem>) => {
                  const items = (efr.items ?? []).map((it, i) => i === iIdx ? { ...it, ...patch } : it)
                  updRow({ items })
                }
                const delItem = (iIdx: number) => updRow({ items: (efr.items ?? []).filter((_, i) => i !== iIdx) })
                const numCols = columns.filter(c => c.dataType === 'numeric')
                return (
                  <div key={efr.id} style={{ marginBottom: 10, border: '1px solid #e5e7eb', borderRadius: 6, overflow: 'hidden' }}>
                    {/* Row header */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', minWidth: 20 }}>#{efIdx + 1}</span>
                      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div>
                          <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 3 }}>Caption</div>
                          <input value={efr.caption} onChange={e => updRow({ caption: e.target.value })}
                            placeholder="e.g. Tax Amount"
                            style={{ width: '100%', padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 4, fontSize: 12, outline: 'none', boxSizing: 'border-box' as const, background: '#fff', color: '#111' }}
                            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                        </div>
                        <div>
                          <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 3 }}>Show Caption In</div>
                          <select value={efr.captionCol} onChange={e => updRow({ captionCol: e.target.value })}
                            style={{ width: '100%', padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 4, fontSize: 12, outline: 'none', appearance: 'auto', background: '#fff', color: '#111', boxSizing: 'border-box' as const }}>
                            <option value="">— first col —</option>
                            {colOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        </div>
                      </div>
                      <button onClick={addItem}
                        style={{ padding: '4px 10px', borderRadius: 4, border: '1px solid #10b981', background: '#ecfdf5', color: '#10b981', cursor: 'pointer', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
                        + Add
                      </button>
                      <button onClick={delRow}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 14, flexShrink: 0 }}
                        onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                        onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}>🗑</button>
                    </div>
                    {/* Items */}
                    {(efr.items ?? []).length === 0
                      ? <div style={{ padding: '8px 12px', fontSize: 11, color: '#9ca3af' }}>Click + Add to add column formula pairs</div>
                      : (efr.items ?? []).map((it, iIdx) => (
                        <div key={it.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, padding: '6px 12px', borderTop: '1px solid #f3f4f6', alignItems: 'center' }}>
                          <div>
                            <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 2 }}>Column (numeric)</div>
                            <select value={it.column} onChange={e => updItem(iIdx, { column: e.target.value })}
                              style={{ width: '100%', padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 4, fontSize: 12, outline: 'none', appearance: 'auto', background: '#fff', color: '#111', boxSizing: 'border-box' as const }}>
                              <option value="">— select —</option>
                              {numCols.map(c => <option key={c.cname} value={c.cname}>{c.caption || c.cname}</option>)}
                            </select>
                          </div>
                          <div>
                            <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 2 }}>Formula <span style={{ fontStyle: 'italic' }}>(col sums in scope)</span></div>
                            <input value={it.formula} onChange={e => updItem(iIdx, { formula: e.target.value })}
                              placeholder="e.g. dramount * 0.18"
                              style={{ width: '100%', padding: '5px 8px', border: '1px solid #e5e7eb', borderRadius: 4, fontSize: 12, outline: 'none', fontFamily: 'monospace', boxSizing: 'border-box' as const, background: '#fff', color: '#111' }}
                              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                              onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                          </div>
                          <button onClick={() => delItem(iIdx)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 13, alignSelf: 'flex-end', paddingBottom: 4 }}
                            onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                            onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}>✕</button>
                        </div>
                      ))
                    }
                  </div>
                )
              })}
            </div>

          </div>
        )}
      </div>
    </div>
  )
}

// ── Script helper sidebar components ──────────────────────────────────────────
const snippetBtn = (color: string): React.CSSProperties => ({
  padding: '2px 7px', borderRadius: 4, border: `1px solid ${color}40`,
  background: color + '10', color, cursor: 'pointer', fontSize: 10,
  fontWeight: 700, flexShrink: 0, fontFamily: "'Outfit', sans-serif",
})

function HelperSection({ title, color, children }: { title: string; color: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <div style={{ borderBottom: '1px solid #e5e7eb' }}>
      <div onClick={() => setOpen(v => !v)}
        style={{ padding: '6px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', background: color + '08', userSelect: 'none' }}>
        <span style={{ fontSize: 11, fontWeight: 700, color, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{title}</span>
        <span style={{ fontSize: 9, color, transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', display: 'inline-block', transition: 'transform .15s' }}>▼</span>
      </div>
      {open && <div style={{ paddingBottom: 4 }}>{children}</div>}
    </div>
  )
}

// ── HelperSidebar — collapsible API helpers panel ────────────────────────────
function HelperSidebar({ columns, params, onInsert }: {
  columns: any[]; params: any[]; onInsert: (s: string) => void
}) {
  const [open, setOpen] = useState(true)
  const [plugins, setPlugins] = useState<{ id: string; name: string; title?: string; installed?: boolean; actions?: { action: string; label?: string; param?: any }[] }[]>([])
  useEffect(() => {
    getPlugins()
      .then(({ data }: any) => setPlugins((data?.data ?? []).filter((p: any) => p.installed)))
      .catch(() => {})
  }, [])

  if (!open) return (
    <div style={{ width: 24, flexShrink: 0, borderLeft: '1px solid #e5e7eb', background: '#f3f4f6', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 8 }}>
      <button onClick={() => setOpen(true)} title="Open API Helpers"
        style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 10, color: '#6b7280', writingMode: 'vertical-rl', textOrientation: 'mixed', transform: 'rotate(180deg)', padding: '4px 2px', fontWeight: 700, letterSpacing: '0.05em' }}
        onMouseEnter={e => e.currentTarget.style.color = '#0747bd'}
        onMouseLeave={e => e.currentTarget.style.color = '#6b7280'}>
        ◀ API HELPERS
      </button>
    </div>
  )

  return (
    <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid #e5e7eb', background: '#fafafa', overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '8px 12px', background: '#f3f4f6', borderBottom: '1px solid #e5e7eb', fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        API Helpers
        <button onClick={() => setOpen(false)} title="Close helpers"
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: '#6b7280', padding: '0 2px', lineHeight: 1 }}
          onMouseEnter={e => e.currentTarget.style.color = '#111'}
          onMouseLeave={e => e.currentTarget.style.color = '#6b7280'}>✕</button>
      </div>

      <HelperSection title="runQuery" color="#4f46e5">
        <HelperSnippet label="Run Query" code={`const rows = await runQuery(\n  "SELECT col FROM tbl WHERE id=:id",\n  { id: param.id }\n)`} onInsert={onInsert} />
        <HelperSnippet label="Run DDL" code={`await runDDL(\n  \`CREATE TABLE IF NOT EXISTS ...\`,\n  { param: value }\n)`} onInsert={onInsert} />
      </HelperSection>

      <HelperSection title="View" color="#be185d">
        <HelperSnippet label="Set View: Table" code={`setView('table')`} onInsert={onInsert} />
        <HelperSnippet label="Set View: Card" code={`setView('card')`} onInsert={onInsert} />
        <HelperSnippet label="Set View: Pivot (config)" code={`setView('pivot', 'pivot1')   // config name / caption · 'All' · omit = current`} onInsert={onInsert} />
        <HelperSnippet label="Set View: Chart" code={`setView('chart')`} onInsert={onInsert} />
        <HelperSnippet label="Get Current View" code={`const v = getView()            // 'table' | 'card' | 'pivot' | 'chart'\nconst cfg = getViewConfig()    // open Pivot / Chart config name ('' for table / card)\nif (v === 'pivot') { /* … */ }`} onInsert={onInsert} />
        <HelperSnippet label="Previous Param Values" code={`// prevParams — values from the PREVIOUS Apply\nconst old = getPrevParam('FromDate')   // single param\nconst allOld = prevParams              // object with all previous values\nif (prevParams.Branch !== Branch) { /* branch changed */ }`} onInsert={onInsert} />
      </HelperSection>

      <HelperSection title="Print PDF" color="#b45309">
        <HelperSnippet label="Print PDF (record id)" code={`printPdf('purord', CURRENT_ROW.docid, '', 'popup')`} onInsert={onInsert} />
        <HelperSnippet label="Print PDF (SQL params)" code={`printPdf('purord', { iono: CURRENT_ROW.iono, styleno: CURRENT_ROW.styleno }, '', 'popup')`} onInsert={onInsert} />
        <HelperSnippet label="Print PDF (full screen)" code={`printPdf('purord', { iono: CURRENT_ROW.iono, styleno: CURRENT_ROW.styleno }, '', 'full')`} onInsert={onInsert} />
        <HelperSnippet label="Print PDF in a Page container" code={`printPdf('purord', { iono: CURRENT_ROW.iono }, '', 'pdf1')`} onInsert={onInsert} />
        <HelperSnippet label="Download PDF" code={`await downloadPdf('purord', CURRENT_ROW.docid, '')`} onInsert={onInsert} />
      </HelperSection>

      <HelperSection title="Plugins" color="#0891b2">
        {plugins.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No installed plugins</div>
          : plugins.map(p => {
            const acts = (p.actions && p.actions.length) ? p.actions : [{ action: 'ACTION', param: {} }]
            return (
              <div key={p.id} style={{ marginBottom: 4 }}>
                <div style={{ padding: '4px 10px 2px', fontSize: 10.5, fontWeight: 700, color: '#0891b2', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {p.title || p.name || p.id}
                </div>
                {acts.map(a => (
                  <HelperSnippet key={a.action} label={a.label || a.action}
                    code={`const r = await plugin('${p.id}', '${a.action}', ${JSON.stringify(a.param ?? {}, null, 2)})\nif (!r.status) alert(r.message)`}
                    onInsert={onInsert} />
                ))}
              </div>
            )
          })
        }
      </HelperSection>

      <HelperSection title="Column Hidden" color="#059669">
        {columns.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No columns (run Execute first)</div>
          : <MultiColHidden columns={columns} onInsert={onInsert} />
        }
      </HelperSection>

      <HelperSection title="Column Style" color="#b45309">
        {columns.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No columns</div>
          : columns.map(col => (
            <div key={col.cname} style={{ padding: '4px 10px', display: 'flex', gap: 6 }}>
              <span style={{ flex: 1, fontSize: 11, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{col.cname}</span>
              <button onClick={() => onInsert(`setColumnStyle('${col.cname}', { color: '#ca0c45', fontWeight: 'bold' })`)}
                style={snippetBtn('#b45309')}>style</button>
            </div>
          ))
        }
      </HelperSection>

      <HelperSection title="Set Param Value" color="#0747bd">
        {params.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No parameters defined</div>
          : params.map(p => (
            <div key={p.paramName} style={{ padding: '4px 10px', display: 'flex', gap: 6 }}>
              <span style={{ flex: 1, fontSize: 11, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.paramName}</span>
              <button onClick={() => onInsert(`setParamValue('${p.paramName}', value)`)}
                style={snippetBtn('#0747bd')}>set</button>
            </div>
          ))
        }
      </HelperSection>
    </div>
  )
}

function HelperSnippet({ label, code, onInsert }: { label: string; code: string; onInsert: (s: string) => void }) {
  return (
    <div style={{ padding: '5px 10px' }}>
      <button onClick={() => onInsert(code)}
        style={{ width: '100%', padding: '5px 8px', borderRadius: 5, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontSize: 11, color: '#374151', textAlign: 'left', fontFamily: "'JetBrains Mono', monospace" }}
        onMouseEnter={e => { e.currentTarget.style.background = '#f0f4ff'; e.currentTarget.style.borderColor = '#0747bd' }}
        onMouseLeave={e => { e.currentTarget.style.background = '#fff'; e.currentTarget.style.borderColor = '#e5e7eb' }}>
        ▸ {label}
      </button>
    </div>
  )
}

function MultiColHidden({ columns, onInsert }: { columns: ColumnData[]; onInsert: (s: string) => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const toggle = (cname: string) =>
    setSelected(prev => { const s = new Set(prev); s.has(cname) ? s.delete(cname) : s.add(cname); return s })

  const toggleAll = () =>
    setSelected(prev => prev.size === columns.length ? new Set() : new Set(columns.map(c => c.cname)))

  const insert = (hidden: boolean) => {
    if (!selected.size) return
    const cols = [...selected]
    const arg  = cols.length === 1 ? `'${cols[0]}'` : `[${cols.map(c => `'${c}'`).join(', ')}]`
    onInsert(`setColumnHidden(${arg}, ${hidden})`)
    setSelected(new Set())
  }

  return (
    <div style={{ padding: '4px 6px 8px' }}>
      {/* Select all */}
      <div onClick={toggleAll}
        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 4px', cursor: 'pointer', marginBottom: 2 }}>
        <div style={{ width: 13, height: 13, borderRadius: 3, border: `2px solid ${selected.size === columns.length ? '#059669' : '#9ca3af'}`, background: selected.size === columns.length ? '#059669' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {selected.size === columns.length && <svg width="8" height="6" viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
          {selected.size > 0 && selected.size < columns.length && <div style={{ width: 7, height: 2, background: '#059669' }} />}
        </div>
        <span style={{ fontSize: 11, fontWeight: 600, color: '#374151' }}>All ({selected.size}/{columns.length})</span>
      </div>

      {/* Column checkboxes */}
      <div style={{ maxHeight: 140, overflowY: 'auto', marginBottom: 6 }}>
        {columns.map(col => (
          <div key={col.cname} onClick={() => toggle(col.cname)}
            style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 4px', cursor: 'pointer', borderRadius: 4 }}
            onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f0fdf4'}
            onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
            <div style={{ width: 13, height: 13, borderRadius: 3, border: `2px solid ${selected.has(col.cname) ? '#059669' : '#d1d5db'}`, background: selected.has(col.cname) ? '#059669' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'all .1s' }}>
              {selected.has(col.cname) && <svg width="8" height="6" viewBox="0 0 8 6"><path d="M1 3l2 2 4-4" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
            </div>
            <span style={{ fontSize: 11, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{col.cname}</span>
          </div>
        ))}
      </div>

      {/* Hide / Show buttons */}
      <div style={{ display: 'flex', gap: 6, paddingLeft: 4 }}>
        <button onClick={() => insert(true)} disabled={!selected.size}
          style={{ ...snippetBtn('#059669'), opacity: selected.size ? 1 : 0.4, cursor: selected.size ? 'pointer' : 'default' }}>
          Hide
        </button>
        <button onClick={() => insert(false)} disabled={!selected.size}
          style={{ ...snippetBtn('#059669'), opacity: selected.size ? 1 : 0.4, cursor: selected.size ? 'pointer' : 'default' }}>
          Show
        </button>
      </div>
    </div>
  )
}

// ── ActionPostEditor — POST data to a screen form ────────────────────────────
function ActionPostEditor({ cmd, columns, params, app, onChange }: {
  cmd: ReportActionCommand
  columns: ColumnData[]
  params: ParamData[]
  app: string
  onChange: (patch: Partial<ReportActionCommand>) => void
}) {
  const [screenList,  setScreenList]  = useState<{label:string;value:string}[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [screenFields,  setScreenFields]  = useState<{label:string;value:string}[]>([])
  const [screenLoading, setScreenLoading] = useState(false)

  // Load screen list
  useEffect(() => {
    if (!app) return
    setListLoading(true)
    getForms(app).catch(() => ({ data: { forms: [] } })).then(fRes => {
      const forms = (fRes.data?.forms ?? fRes.data?.data ?? []) as any[]
      setScreenList(forms.map(f => ({ value: f.name || '', label: f.caption || f.name || '' })))
    }).finally(() => setListLoading(false))
  }, [app])

  // Load selected screen's header fields for map field Param Name dropdown
  useEffect(() => {
    if (!app || !cmd.postScreen) { setScreenFields([]); return }
    setScreenLoading(true)
    getFormData(app, cmd.postScreen).then(res => {
      const form = res.data?.data ?? res.data ?? {}
      const tables: any[] = form.tables ?? []
      const headerFields: any[] = []
      tables.forEach(t => {
        if (t.isGrid === false || t.isGrid === 'false') {
          ;(t.fields ?? []).forEach((f: any) => {
            const name = f.cname || f.name || f.fieldName || ''
            const cap  = f.caption || f.label || name
            if (name) headerFields.push({ value: name, label: `${cap} (${name})` })
          })
        }
      })
      setScreenFields(headerFields)
    }).catch(() => setScreenFields([])).finally(() => setScreenLoading(false))
  }, [app, cmd.postScreen])

  const updMF = (mi: number, patch: Partial<ReportLinkMapField>) => {
    const mfs = [...(cmd.postMapFields ?? [])]
    mfs[mi] = { ...mfs[mi], ...patch }
    onChange({ postMapFields: mfs })
  }

  const fldInp: React.CSSProperties = { width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' as const }
  const fldSel: React.CSSProperties = { ...fldInp, appearance: 'auto' as any, cursor: 'pointer' }

  return (
    <div>
      {/* ── Row 1: Screen Name + Data Source + Result Variable + Error Variable ── */}
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div>
          <FieldLabel>
            Screen Name
            {listLoading && <span style={{ color: '#9ca3af', fontSize: 10, marginLeft: 6 }}>loading…</span>}
          </FieldLabel>
          <select value={cmd.postScreen ?? ''} onChange={e => onChange({ postScreen: e.target.value, postMapFields: [] })}
            style={{ ...inputStyle(false), appearance: 'auto' as any, cursor: listLoading ? 'wait' : 'pointer' }}>
            <option value="">-- select screen --</option>
            {screenList.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <div>
          <FieldLabel>Data Source Variable</FieldLabel>
          <input value={cmd.postSourceVar ?? ''} onChange={e => onChange({ postSourceVar: e.target.value })}
            style={inputStyle(false)} placeholder="e.g. colrmasdata"
            onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
          <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 3 }}>API result array to iterate</div>
        </div>
        <div>
          <FieldLabel>Result Variable</FieldLabel>
          <input value={cmd.postResultVar ?? ''} onChange={e => onChange({ postResultVar: e.target.value })}
            style={inputStyle(false)} placeholder="e.g. newRecid"
            onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
        </div>
        <div>
          <FieldLabel>Error Variable</FieldLabel>
          <input value={cmd.postErrorVar ?? ''} onChange={e => onChange({ postErrorVar: e.target.value })}
            style={inputStyle(false)} placeholder="e.g. postError"
            onFocus={e => e.currentTarget.style.borderColor = '#ca0c45'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
        </div>
      </div>

      {/* ── Row 2: Batch Size + Delay ─────────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div>
          <FieldLabel>Batch Size <span style={{ fontWeight:400, color:'#9ca3af' }}>(rows/batch, default 10)</span></FieldLabel>
          <input type="number" min={1} max={500} value={cmd.postBatchSize ?? ''} onChange={e => onChange({ postBatchSize: e.target.value ? parseInt(e.target.value) : undefined })}
            style={inputStyle(false)} placeholder="10"
            onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
        </div>
        <div>
          <FieldLabel>Delay ms <span style={{ fontWeight:400, color:'#9ca3af' }}>(between batches, default 300)</span></FieldLabel>
          <input type="number" min={0} max={5000} value={cmd.postDelay ?? ''} onChange={e => onChange({ postDelay: e.target.value ? parseInt(e.target.value) : undefined })}
            style={inputStyle(false)} placeholder="300"
            onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
            onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
        </div>
      </div>

      {/* ── Map Fields ────────────────────────────────────────────────────── */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <FieldLabel>Map Fields</FieldLabel>
          <button
            onClick={() => onChange({ postMapFields: [...(cmd.postMapFields ?? []), { id: uid(), lpname: '', lcol: '', lvalue: '' }] })}
            style={{ padding: '6px 16px', borderRadius: 8, border: '1px dashed #0e7490', background: 'rgba(14,116,144,.04)', color: '#0e7490', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontFamily: "'Outfit', sans-serif" }}>
            + Add Field
          </button>
        </div>

        {(cmd.postMapFields ?? []).length > 0 && (
          <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
            {/* Header */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 36px', background: '#f3f4f6', padding: '8px 12px', borderBottom: '1px solid #e5e7eb' }}>
              {['Screen Field', cmd.postSourceVar?.trim() ? 'Variable Key' : 'Column', 'Value', ''].map(h => (
                <div key={h} style={{ fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</div>
              ))}
            </div>
            {/* Rows */}
            {(cmd.postMapFields ?? []).map((mf, mi) => (
              <div key={mf.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 36px', padding: '6px 10px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', background: mi % 2 === 0 ? '#fff' : '#fafafa' }}>

                {/* Screen Field — dropdown from selected screen's header fields */}
                <div style={{ paddingRight: 8 }}>
                  <select value={mf.lpname} onChange={e => updMF(mi, { lpname: e.target.value })}
                    disabled={screenLoading}
                    style={{ ...fldSel, cursor: screenLoading ? 'wait' : 'pointer' }}>
                    <option value="">{screenLoading ? 'loading…' : '-- field --'}</option>
                    {screenFields.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>

                {/* Column — dropdown from report columns OR freetext when using a source variable */}
                <div style={{ paddingRight: 8 }}>
                  {cmd.postSourceVar?.trim()
                    ? <input value={mf.lcol} onChange={e => updMF(mi, { lcol: e.target.value })}
                        placeholder="e.g. COLORMASID" style={fldInp}
                        title="Key name from the data source variable row"
                        onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    : <select value={mf.lcol} onChange={e => updMF(mi, { lcol: e.target.value })} style={fldSel}>
                        <option value="">-- column --</option>
                        {columns.map(c => <option key={c.cname} value={c.cname}>{c.caption || c.cname}</option>)}
                      </select>
                  }
                </div>

                {/* Value — static / {param} expression */}
                <div style={{ paddingRight: 8 }}>
                  <input value={mf.lvalue} onChange={e => updMF(mi, { lvalue: e.target.value })}
                    placeholder="{paramName} or value" style={fldInp}
                    onFocus={e => e.currentTarget.style.borderColor = '#0e7490'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                </div>

                {/* Delete */}
                <button onClick={() => onChange({ postMapFields: (cmd.postMapFields ?? []).filter((_, fi) => fi !== mi) })}
                  style={{ width: 28, height: 28, borderRadius: '50%', border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#a00835'}
                  onMouseLeave={e => e.currentTarget.style.background = '#ca0c45'}>−</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── ActionLinkEditor — mirrors ColumnLinkEditor exactly ──────────────────────
function ActionLinkEditor({ cmd, columns, params, app, onChange }: {
  cmd: ReportActionCommand
  columns: ColumnData[]
  params: ParamData[]
  app: string
  onChange: (patch: Partial<ReportActionCommand>) => void
}) {
  const [screenList,  setScreenList]  = useState<{label:string;value:string}[]>([])
  const [reportList,  setReportList]  = useState<{label:string;value:string}[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [reportMap,   setReportMap]   = useState<Record<string, number>>({})

  useEffect(() => {
    if (!app) return
    setListLoading(true)
    Promise.all([
      getForms(app).catch(() => ({ data: { forms: [] } })),
      getReports(app).catch(() => ({ data: { reports: [] } })),
    ]).then(([fRes, rRes]) => {
      const forms = (fRes.data?.forms ?? fRes.data?.data ?? []) as any[]
      const rpts  = (rRes.data?.reports ?? rRes.data?.data ?? []) as any[]
      setScreenList(forms.map(f => ({ value: f.name || '', label: f.caption || f.name || '' })))
      setReportList(rpts.map(r  => ({ value: (r.rname || '').trim(), label: r.rcaption || r.rname || '' })))
      const map: Record<string, number> = {}
      rpts.forEach((r: any) => { if (r.rname && r.iviewid) map[(r.rname || '').trim()] = r.iviewid })
      setReportMap(map)
    }).finally(() => setListLoading(false))
  }, [app])

  const ltype          = cmd.linkLtype ?? ''
  const isDyn          = !!cmd.linkIsDynamic
  const selectedScreen = cmd.linkScreen ?? ''
  const staticOpts     = ltype === 'screen' ? screenList : ltype === 'report' ? reportList : []
  const dynamicOpts    = columns.map(c => ({ value: c.cname, label: `${c.caption || c.cname} (${c.cname})` }))

  // Screen header fields (for map-field param name dropdown when ltype=screen)
  const [screenFields,  setScreenFields]  = useState<{label:string;value:string}[]>([])
  const [screenLoading, setScreenLoading] = useState(false)
  useEffect(() => {
    if (!app || !selectedScreen || ltype !== 'screen' || isDyn) { setScreenFields([]); return }
    setScreenLoading(true)
    getFormData(app, selectedScreen).then(res => {
      const form = res.data?.data ?? res.data ?? {}
      const tables: any[] = form.tables ?? []
      const headerFields: any[] = []
      tables.forEach(t => {
        if (t.isGrid === false || t.isGrid === 'false') {
          ;(t.fields ?? []).forEach((f: any) => {
            const name = f.cname || f.name || f.fieldName || ''
            const cap  = f.caption || f.label || name
            if (name) headerFields.push({ value: name, label: `${cap} (${name})` })
          })
        }
      })
      setScreenFields(headerFields)
    }).catch(() => setScreenFields([])).finally(() => setScreenLoading(false))
  }, [app, selectedScreen, ltype, isDyn])

  // Report params (for map-field param name dropdown when ltype=report)
  const [reportParams,  setReportParams]  = useState<{label:string;value:string}[]>([])
  const [rptPrmLoading, setRptPrmLoading] = useState(false)
  useEffect(() => {
    if (!app || !selectedScreen || ltype !== 'report' || isDyn) { setReportParams([]); return }
    const iviewId = reportMap[selectedScreen.trim()]
    if (!iviewId) { setReportParams([]); return }
    setRptPrmLoading(true)
    getReportData(app, iviewId).then(res => {
      const raw = res.data?.data ?? res.data ?? {}
      const parseJ = (v: any) => {
        if (Array.isArray(v)) return v
        if (typeof v === 'string' && v.trim()) { try { return JSON.parse(v) } catch {} }
        return []
      }
      const paramData: any[] = parseJ(raw.paramdata ?? raw.paramData ?? [])
      setReportParams(paramData.map((p: any) => ({
        value: p.paramName || '',
        label: `${p.paramCaption || p.paramName} (${p.paramName})`,
      })).filter((o: any) => !!o.value))
    }).catch(() => setReportParams([])).finally(() => setRptPrmLoading(false))
  }, [app, selectedScreen, ltype, isDyn, reportMap])

  const updMF = (mi: number, patch: Partial<ReportLinkMapField>) => {
    const mfs = [...(cmd.linkMapFields ?? [])]
    mfs[mi] = { ...mfs[mi], ...patch }
    onChange({ linkMapFields: mfs })
  }

  const fldInp: React.CSSProperties = { width: '100%', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box' as const }
  const fldSel: React.CSSProperties = { ...fldInp, appearance: 'auto' as any, cursor: 'pointer' }

  return (
    <div>
      {/* ── Row 1: Is Dynamic + Link Type + Screen/Report Name ───────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto auto 1fr', gap: 16, marginBottom: 16, alignItems: 'end' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <FieldLabel>Is Dynamic</FieldLabel>
          <CssToggle checked={isDyn} onChange={v => onChange({ linkIsDynamic: v, linkScreen: '' })} />
        </div>
        <div>
          <FieldLabel>Link Type</FieldLabel>
          <CssSelect value={ltype} onChange={v => onChange({ linkLtype: v as any, linkScreen: '' })} options={[
            { value: '',       label: '-- select type --' },
            { value: 'screen', label: 'Screen' },
            { value: 'report', label: 'Report' },
          ]} />
        </div>
        <div>
          <FieldLabel>
            Screen / Report Name
            {listLoading && !isDyn && <span style={{ color: '#9ca3af', fontSize: 10, marginLeft: 6 }}>loading…</span>}
          </FieldLabel>
          {isDyn ? (
            <select value={cmd.linkScreen ?? ''} onChange={e => onChange({ linkScreen: e.target.value })}
              style={{ ...inputStyle(false), appearance: 'auto' as any, cursor: 'pointer' }}>
              <option value="">-- select column --</option>
              {dynamicOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : ltype ? (
            <select value={cmd.linkScreen ?? ''} onChange={e => onChange({ linkScreen: e.target.value })}
              style={{ ...inputStyle(false), appearance: 'auto' as any, cursor: listLoading ? 'wait' : 'pointer' }}>
              <option value="">-- select {ltype} --</option>
              {staticOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <input value={cmd.linkScreen ?? ''} onChange={e => onChange({ linkScreen: e.target.value })}
              style={inputStyle(false)} placeholder="Enter name"
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
          )}
        </div>
      </div>

      {/* ── Row 2: Category + Open Type + Ref On Close ────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: ltype === 'screen' ? 'auto 1fr auto' : '1fr auto', gap: 16, marginBottom: 20, alignItems: 'end' }}>
        {ltype === 'screen' && (
          <div>
            <FieldLabel>Category</FieldLabel>
            <CssSelect value={cmd.linkLcate ?? 'open'} onChange={v => onChange({ linkLcate: v })} options={[
              { value: 'open', label: 'Open (Open New Form)' },
              { value: 'load', label: 'Load (Load Form)'     },
            ]} />
          </div>
        )}
        <div>
          <FieldLabel>Open Type</FieldLabel>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            {(['Popup', 'Tab', 'DrillDown'] as const).map(opt => {
              const active = (cmd.linkOpenType ?? 'Tab') === opt
              const colors: Record<string,{bg:string;border:string;color:string}> = {
                Popup:     { bg: active ? '#0747bd' : '#f3f4f6', border: active ? '#0747bd' : '#d1d5db', color: active ? '#fff' : '#374151' },
                Tab:       { bg: active ? '#059669' : '#f3f4f6', border: active ? '#059669' : '#d1d5db', color: active ? '#fff' : '#374151' },
                DrillDown: { bg: active ? '#7c3aed' : '#f3f4f6', border: active ? '#7c3aed' : '#d1d5db', color: active ? '#fff' : '#374151' },
              }
              const c = colors[opt]
              return (
                <button key={opt} onClick={() => onChange({ linkOpenType: opt })}
                  style={{ padding: '7px 16px', borderRadius: 20, border: `1.5px solid ${c.border}`, background: c.bg, color: c.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, transition: 'all .15s', fontFamily: "'Outfit', sans-serif" }}>
                  {opt === 'Popup' ? '⧉ Popup' : opt === 'Tab' ? '⊡ Tab' : '⬇ DrillDown'}
                </button>
              )
            })}
          </div>
          {/* Popup size */}
          {(cmd.linkOpenType ?? 'Tab') === 'Popup' && (
            <div style={{ display:'flex', gap:12, marginTop:8 }}>
              <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                <FieldLabel>Popup Width (px)</FieldLabel>
                <input type="number" min={300} max={2400} value={cmd.linkPopupWidth ?? ''} placeholder="default"
                  onChange={e => onChange({ linkPopupWidth: e.target.value ? Number(e.target.value) : undefined })}
                  style={{ width:130, padding:'6px 10px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:12, fontFamily:"'Outfit',sans-serif", background:'#fff', color:'#111' }} />
              </div>
              <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                <FieldLabel>Popup Height (px)</FieldLabel>
                <input type="number" min={200} max={1600} value={cmd.linkPopupHeight ?? ''} placeholder="default"
                  onChange={e => onChange({ linkPopupHeight: e.target.value ? Number(e.target.value) : undefined })}
                  style={{ width:130, padding:'6px 10px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:12, fontFamily:"'Outfit',sans-serif", background:'#fff', color:'#111' }} />
              </div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <FieldLabel>Ref On Close</FieldLabel>
          <CssToggle checked={!!cmd.linkRefOnClose} onChange={v => onChange({ linkRefOnClose: v })} />
        </div>
      </div>

      {/* ── Map Fields ────────────────────────────────────────────────────── */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <FieldLabel>Map Fields</FieldLabel>
          <button
            onClick={() => onChange({ linkMapFields: [...(cmd.linkMapFields ?? []), { id: uid(), lpname: '', lcol: '', lvalue: '' }] })}
            style={{ padding: '6px 16px', borderRadius: 8, border: '1px dashed #0747bd', background: 'rgba(7,71,189,.04)', color: '#0747bd', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontFamily: "'Outfit', sans-serif" }}>
            + Add Field
          </button>
        </div>

        {(cmd.linkMapFields ?? []).length > 0 && (
          <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
            {/* Header */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 36px', background: '#f3f4f6', padding: '8px 12px', borderBottom: '1px solid #e5e7eb' }}>
              {['Param Name', 'Column', 'Value', ''].map(h => (
                <div key={h} style={{ fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</div>
              ))}
            </div>
            {/* Rows */}
            {(cmd.linkMapFields ?? []).map((mf, mi) => (
              <div key={mf.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 36px', padding: '6px 10px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', background: mi % 2 === 0 ? '#fff' : '#fafafa' }}>

                {/* Param Name — dropdown if screen/report known, else free text */}
                <div style={{ paddingRight: 8 }}>
                  {isDyn ? (
                    <input value={mf.lpname} onChange={e => updMF(mi, { lpname: e.target.value })}
                      placeholder="param name" style={fldInp}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                  ) : (
                    <select value={mf.lpname} onChange={e => updMF(mi, { lpname: e.target.value })}
                      disabled={(ltype === 'screen' && screenLoading) || (ltype === 'report' && rptPrmLoading)}
                      style={{ ...fldSel, cursor: (ltype === 'screen' && screenLoading) || (ltype === 'report' && rptPrmLoading) ? 'wait' : 'pointer' }}>
                      <option value="">{(ltype === 'screen' && screenLoading) || (ltype === 'report' && rptPrmLoading) ? 'loading…' : '-- param --'}</option>
                      {ltype === 'screen'
                        ? screenFields.map(o => <option key={o.value} value={o.value}>{o.label}</option>)
                        : ltype === 'report'
                          ? reportParams.map(o => <option key={o.value} value={o.value}>{o.label}</option>)
                          : params.map(p => <option key={p.paramName} value={p.paramName}>{p.paramCaption || p.paramName}</option>)
                      }
                    </select>
                  )}
                </div>

                {/* Column — dropdown from this report's columns */}
                <div style={{ paddingRight: 8 }}>
                  <select value={mf.lcol} onChange={e => updMF(mi, { lcol: e.target.value })} style={fldSel}>
                    <option value="">-- column --</option>
                    {columns.map(c => <option key={c.cname} value={c.cname}>{c.caption || c.cname}</option>)}
                  </select>
                </div>

                {/* Value — free text */}
                <div style={{ paddingRight: 8 }}>
                  <input value={mf.lvalue} onChange={e => updMF(mi, { lvalue: e.target.value })}
                    placeholder="static value" style={fldInp}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                </div>

                {/* Delete */}
                <button onClick={() => onChange({ linkMapFields: (cmd.linkMapFields ?? []).filter((_, fi) => fi !== mi) })}
                  style={{ width: 28, height: 28, borderRadius: '50%', border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#a00835'}
                  onMouseLeave={e => e.currentTarget.style.background = '#ca0c45'}>−</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Action Tab ────────────────────────────────────────────────────────────────
const ACTION_EVENTS: { label: string; value: ReportAction['event'] }[] = [
  { label: 'OnParameterDone', value: 'OnParameterDone' },
  { label: 'OnClick',         value: 'OnClick' },
]
const FIELD_OPTIONS: ReportAction['field'][] = ['SelectedRow', 'CurrentRow', 'None']

function ActionTab({ actions, columns, params, app, onChange, viewCfgs }: {
  viewCfgs?: { pivot: string[]; chart: string[] }
  actions: ReportAction[]
  columns: ColumnData[]
  params: ParamData[]
  app: string
  onChange: (a: ReportAction[]) => void
}) {
  const [selAction, setSelAction] = useState<number>(actions.length > 0 ? 0 : -1)
  const [selCmd,    setSelCmd]    = useState<number>(-1)
  const [addMenuOpen, setAddMenuOpen] = useState(false)

  const addAction = () => {
    const n: ReportAction = { id: uid(), name: '', caption: '', event: 'OnParameterDone', field: 'None', commands: [] }
    onChange([...actions, n]); setSelAction(actions.length); setSelCmd(-1)
  }
  const delAction = (i: number) => {
    const next = actions.filter((_, idx) => idx !== i)
    onChange(next); setSelAction(Math.min(selAction, next.length - 1)); setSelCmd(-1)
  }
  /** Duplicate an action with all its commands: unique name (…_copy, …_copy2), caption "(Copy)",
   *  fresh ids for the action and every command; inserted below the original and selected. */
  const copyAction = (i: number) => {
    const src = actions[i]; if (!src) return
    const clone: ReportAction = JSON.parse(JSON.stringify(src))
    const taken = new Set(actions.map(a => (a.name ?? '').toLowerCase()))
    let name = ''
    if (src.name) {
      name = `${src.name}_copy`
      for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${src.name}_copy${k}`
    }
    clone.id = uid()
    clone.name = name
    clone.caption = src.caption ? `${src.caption} (Copy)` : ''
    clone.commands = (clone.commands ?? []).map((c: any) => ({ ...c, id: uid() }))
    const next = [...actions.slice(0, i + 1), clone, ...actions.slice(i + 1)]
    onChange(next); setSelAction(i + 1); setSelCmd(-1)
  }
  const updAction = (patch: Partial<ReportAction>) => {
    if (selAction < 0) return
    onChange(actions.map((a, i) => i === selAction ? { ...a, ...patch } : a))
  }

  const act = selAction >= 0 && selAction < actions.length ? actions[selAction] : null
  const cmds = act?.commands ?? []

  const addCmd = (type: ReportCmdType) => {
    if (!act) return
    const base = { id: uid(), type, title: type, script: '' }
    const extras: Partial<ReportActionCommand> = {
      if:         { condition: '' },
      elseif:     { condition: '' },
      else:       {},
      end:        {},
      eachrow:    { eachRowTarget: '' },
      variable:   { varName: '', varValue: '' },
      message:    { messageText: '' },
      expression: {},
      sql:        { sqlScript: '' },
      api:        { apiUrl: '', apiMethod: 'GET' as const, apiBody: '', apiResultVar: '' },
      link:       { linkLtype: '' as const, linkIsDynamic: false, linkScreen: '', linkLcate: 'open', linkOpenType: 'Tab' as const, linkRefOnClose: false, linkMapFields: [] },
      post:       { postScreen: '', postSourceVar: '', postMapFields: [], postResultVar: '', postErrorVar: '' },
      refresh:    { refreshTarget: 'page' as const },
      plugin:     { pluginId: '', pluginAction: '', pluginParam: '', pluginResultVar: '', pluginApp: '' },
      view:       { viewMode: 'set' as const, viewName: 'table' as const, viewConfig: '', viewResultVar: '' },
    }[type] ?? {}
    const nc: ReportActionCommand = { ...base, ...extras } as ReportActionCommand
    // Insert AFTER selected command, or append if none selected
    const insertAt = selCmd >= 0 ? selCmd + 1 : cmds.length
    const newCmds = [...cmds.slice(0, insertAt), nc, ...cmds.slice(insertAt)]
    updAction({ commands: newCmds }); setSelCmd(insertAt); setAddMenuOpen(false)
  }
  const delCmd = (i: number) => {
    if (!act) return
    updAction({ commands: cmds.filter((_, idx) => idx !== i) })
    setSelCmd(Math.min(selCmd, cmds.length - 2))
  }
  const moveCmd = (i: number, dir: -1 | 1) => {
    if (!act) return
    const j = i + dir
    if (j < 0 || j >= cmds.length) return
    const next = [...cmds]
    ;[next[i], next[j]] = [next[j], next[i]]
    updAction({ commands: next }); setSelCmd(j)
  }
  const updCmd = (i: number, patch: Partial<ReportActionCommand>) => {
    if (!act) return
    updAction({ commands: cmds.map((c, idx) => idx === i ? { ...c, ...patch } : c) })
  }

  const cmd = selCmd >= 0 && selCmd < cmds.length ? cmds[selCmd] : null
  const isOnClick = act?.event === 'OnClick'

  const inp: React.CSSProperties = {
    width: '100%', padding: '6px 10px', border: '1px solid #d1d5db',
    borderRadius: 6, fontSize: 13, outline: 'none', background: '#fff',
    color: '#111', boxSizing: 'border-box', fontFamily: "'Outfit', sans-serif",
  }

  return (
    <div style={{ display: 'flex', height: 'calc(100vh - 230px)', minHeight: 400, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>

      {/* Col 1: Actions list */}
      <div style={{ width: 200, flexShrink: 0, borderRight: '1px solid #d1d5db', display: 'flex', flexDirection: 'column', background: '#fafafa' }}>
        <div style={{ padding: '8px 12px', borderBottom: '1px solid #d1d5db', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f3f4f6' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Actions</span>
          <button onClick={addAction} style={{ width: 22, height: 22, borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: 16, fontWeight: 700, color: '#374151', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {actions.length === 0
            ? <div style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>Click + to add</div>
            : actions.map((a, i) => {
              const isActive = selAction === i
              return (
                <div key={a.id} onClick={() => { setSelAction(i); setSelCmd(-1) }}
                  style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f3f4f6', borderLeft: `3px solid ${isActive ? '#0747bd' : 'transparent'}`, background: isActive ? 'rgba(7,71,189,.06)' : 'transparent' }}
                  onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
                  onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2, minWidth: 0 }}>
                    <span title={a.name || 'unnamed'} style={{ fontSize: 13, fontWeight: 600, color: isActive ? '#0747bd' : '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{a.name || <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>unnamed</span>}</span>
                    {a.caption && a.caption !== a.name && (
                      <span title={a.caption} style={{ fontSize: 11, color: '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, maxWidth: '45%', flexShrink: 1 }}>{a.caption}</span>
                    )}
                    {/* copy / delete — a fixed group that never shrinks or overlaps the text */}
                    <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                      {([['⧉', 'Copy action', '#0747bd', 'rgba(7,71,189,.08)', () => copyAction(i)],
                         ['✕', 'Delete action', '#ca0c45', 'rgba(202,12,69,.08)', () => delAction(i)]] as const).map(([icon, title, hc, hb, fn]) => (
                        <button key={title} title={title} aria-label={title} onClick={e => { e.stopPropagation(); fn() }}
                          style={{ width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                            background: 'none', border: 'none', borderRadius: 5, cursor: 'pointer', color: '#9ca3af', fontSize: 13, lineHeight: 1 }}
                          onMouseEnter={e => { e.currentTarget.style.color = hc; e.currentTarget.style.background = hb }}
                          onMouseLeave={e => { e.currentTarget.style.color = '#9ca3af'; e.currentTarget.style.background = 'none' }}>{icon}</button>
                      ))}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span style={{ color: isActive ? '#0747bd' : '#6b7280' }}>{a.event}</span>
                    {a.name && <span> · {a.name}</span>}
                  </div>
                </div>
              )
            })
          }
        </div>
      </div>

      {/* Col 2+3: right area */}
      {!act ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 28, opacity: .2 }}>⚡</div>
          <div style={{ fontSize: 13 }}>Select an action or click + to add</div>
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

          {/* Header: NAME | CAPTION | EVENT | TARGET FIELD */}
          <div style={{ display: 'flex', gap: 0, borderBottom: '1px solid #e5e7eb', padding: '10px 16px', flexShrink: 0, background: '#fff' }}>
            <div style={{ flex: '0 0 160px', marginRight: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>Name</div>
              <input value={act.name} onChange={e => updAction({ name: e.target.value })} style={inp} placeholder="action_name"
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </div>
            <div style={{ flex: 1, marginRight: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>Caption</div>
              <input value={act.caption} onChange={e => updAction({ caption: e.target.value })} style={inp} placeholder="Display label"
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </div>
            <div style={{ flex: '0 0 180px', marginRight: 16 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>Event</div>
              <select value={act.event}
                onChange={e => { const ev = e.target.value as ReportAction['event']; updAction({ event: ev, field: ev === 'OnClick' ? act.field : 'None' }) }}
                style={{ ...inp, appearance: 'auto', cursor: 'pointer' }}>
                {ACTION_EVENTS.map(ev => <option key={ev.value} value={ev.value}>{ev.label}</option>)}
              </select>
            </div>
            <div style={{ flex: '0 0 200px', opacity: isOnClick ? 1 : 0.4, pointerEvents: isOnClick ? 'auto' : 'none' }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>
                Target Field {!isOnClick && <span style={{ fontWeight: 400, textTransform: 'none', color: '#9ca3af' }}>(OnClick only)</span>}
              </div>
              <select value={isOnClick ? act.field : 'None'}
                onChange={e => updAction({ field: e.target.value as ReportAction['field'] })}
                disabled={!isOnClick}
                style={{ ...inp, appearance: 'auto', cursor: isOnClick ? 'pointer' : 'not-allowed', color: isOnClick ? '#111' : '#9ca3af', background: isOnClick ? '#fff' : '#f9fafb' }}>
                {FIELD_OPTIONS.map(f => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
            {/* Refresh On Save */}
            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', marginLeft: 16, paddingBottom: 2, flexShrink: 0 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>Refresh</div>
              <CssToggle checked={!!act.refreshOnSave} onChange={v => updAction({ refreshOnSave: v })} />
            </div>
          </div>

          {/* Commands + Editor */}
          <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

            {/* Commands list */}
            <div style={{ width: 220, flexShrink: 0, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', background: '#fafafa' }}>
              <div style={{ padding: '8px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#f3f4f6' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Commands</span>
                {/* Add dropdown */}
                <div style={{ position: 'relative' }}>
                  <button onClick={() => setAddMenuOpen(v => !v)}
                    style={{ padding: '2px 10px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: 4 }}>
                    {selCmd >= 0 ? `↓ After #${selCmd + 1}` : 'Add'} <span style={{ fontSize: 10 }}>▾</span>
                  </button>
                  {addMenuOpen && (
                    <div style={{ position: 'absolute', right: 0, top: '100%', marginTop: 4, background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,.12)', zIndex: 99, minWidth: 130 }}>
                      {(([
                        { type: 'if',         label: 'If',        color: '#7c3aed' },
                        { type: 'elseif',     label: 'Else If',   color: '#7c3aed' },
                        { type: 'else',       label: 'Else',      color: '#7c3aed' },
                        { type: 'end',        label: 'End',       color: '#7c3aed' },
                        { type: 'eachrow',    label: 'Each Row',  color: '#059669' },
                        { type: 'variable',   label: 'Variable',  color: '#0891b2' },
                        { type: 'message',    label: 'Message',   color: '#d97706' },
                        { type: 'expression', label: 'Script',    color: '#b45309' },
                        { type: 'sql',        label: 'SQL',       color: '#374151' },
                        { type: 'api',        label: 'API',       color: '#4f46e5' },
                        { type: 'link',       label: 'Link',      color: '#0747bd' },
                        { type: 'post',       label: 'Post',      color: '#0e7490' },
                        { type: 'refresh',    label: 'Refresh',   color: '#059669' },
                        { type: 'plugin',     label: 'Plugin',    color: '#0891b2' },
                        { type: 'view',       label: 'View',      color: '#be185d' },
                      ]) as { type: ReportCmdType; label: string; color: string }[]).map(opt => (
                        <button key={opt.type} onClick={() => addCmd(opt.type)}
                          style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '7px 14px', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#111827', textAlign: 'left' }}
                          onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
                          onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                          <div style={{ width: 8, height: 8, borderRadius: '50%', background: opt.color, flexShrink: 0 }} />
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto' }}>
                {cmds.length === 0
                  ? <div style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>Click Add to add a command</div>
                  : cmds.map((c, i) => {
                    const isActive = selCmd === i
                    const typeColors: Record<ReportCmdType, string> = {
                      if: '#7c3aed', elseif: '#7c3aed', else: '#7c3aed', end: '#7c3aed',
                      eachrow: '#059669', variable: '#0891b2', message: '#d97706',
                      expression: '#b45309', sql: '#374151', api: '#4f46e5', link: '#0747bd', post: '#0e7490', refresh: '#059669', plugin: '#0891b2', view: '#be185d',
                    }
                    const typeLabels: Record<ReportCmdType, string> = {
                      if: 'IF', elseif: 'ELSE IF', else: 'ELSE', end: 'END',
                      eachrow: 'EACH ROW', variable: 'VARIABLE', message: 'MESSAGE',
                      expression: 'SCRIPT', sql: 'SQL', api: 'API', link: 'LINK', post: 'POST', refresh: 'REFRESH', plugin: 'PLUGIN', view: 'VIEW',
                    }
                    const dotColor  = typeColors[c.type] ?? '#374151'
                    const bgActive  = dotColor + '15'
                    return (
                      <div key={c.id} onClick={() => setSelCmd(i)}
                        style={{ padding: '6px 8px 6px 12px', cursor: 'pointer', borderBottom: '1px solid #f3f4f6', display: 'flex', alignItems: 'center', gap: 6, background: isActive ? bgActive : 'transparent', borderLeft: `3px solid ${isActive ? dotColor : 'transparent'}` }}
                        onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
                        onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
                      >
                        {/* Index */}
                        <span style={{ fontSize: 10, color: '#d1d5db', minWidth: 16, textAlign: 'right', flexShrink: 0 }}>{i + 1}</span>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
                        <span style={{ fontSize: 12, fontWeight: 700, color: dotColor, textTransform: 'uppercase', flex: '0 0 auto' }}>{typeLabels[c.type] ?? c.type.toUpperCase()}</span>
                        <span style={{ fontSize: 12, color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{c.title}</span>
                        {/* Move up / Move down */}
                        <button onClick={e => { e.stopPropagation(); moveCmd(i, -1) }} disabled={i === 0}
                          style={{ background: 'none', border: 'none', cursor: i === 0 ? 'default' : 'pointer', color: i === 0 ? '#e5e7eb' : '#9ca3af', fontSize: 11, padding: '0 2px', lineHeight: 1 }}
                          onMouseEnter={e => { if (i > 0) e.currentTarget.style.color = '#374151' }}
                          onMouseLeave={e => { e.currentTarget.style.color = i === 0 ? '#e5e7eb' : '#9ca3af' }}
                          title="Move up">▲</button>
                        <button onClick={e => { e.stopPropagation(); moveCmd(i, 1) }} disabled={i === cmds.length - 1}
                          style={{ background: 'none', border: 'none', cursor: i === cmds.length - 1 ? 'default' : 'pointer', color: i === cmds.length - 1 ? '#e5e7eb' : '#9ca3af', fontSize: 11, padding: '0 2px', lineHeight: 1 }}
                          onMouseEnter={e => { if (i < cmds.length - 1) e.currentTarget.style.color = '#374151' }}
                          onMouseLeave={e => { e.currentTarget.style.color = i === cmds.length - 1 ? '#e5e7eb' : '#9ca3af' }}
                          title="Move down">▼</button>
                        {/* Delete */}
                        <button onClick={e => { e.stopPropagation(); delCmd(i) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 13, padding: '0 2px', lineHeight: 1 }}
                          onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                          onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
                          title="Delete">✕</button>
                      </div>
                    )
                  })
                }
              </div>
            </div>

            {/* Command editor */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#fff' }}>
              {!cmd ? (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 28, opacity: .2 }}>{'</>'}</div>
                  <div style={{ fontSize: 13 }}>Select a command or click Add</div>
                </div>
              ) : (() => {
                const typeColors: Record<ReportCmdType, string> = {
                  if:'#7c3aed',elseif:'#7c3aed',else:'#7c3aed',end:'#7c3aed',
                  eachrow:'#059669',variable:'#0891b2',message:'#d97706',
                  expression:'#b45309',sql:'#374151',api:'#4f46e5',link:'#0747bd',post:'#0e7490',refresh:'#059669',plugin:'#0891b2',view:'#be185d',
                }
                const typeLabels: Record<ReportCmdType, string> = {
                  if:'IF',elseif:'ELSE IF',else:'ELSE',end:'END',eachrow:'EACH ROW',refresh:'REFRESH',
                  variable:'VARIABLE',message:'MESSAGE',expression:'SCRIPT',
                  sql:'SQL',api:'API',link:'LINK',post:'POST',plugin:'PLUGIN',view:'VIEW',
                }
                const tc = typeColors[cmd.type] ?? '#374151'
                const tl = typeLabels[cmd.type] ?? cmd.type.toUpperCase()
                const bgHdr = tc + '10'

                // Shared header bar
                const CmdHeader = () => (
                  <div style={{ padding: '10px 16px', borderBottom: '1px solid #e5e7eb', background: bgHdr, display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
                    <div style={{ width: 10, height: 10, borderRadius: '50%', background: tc }} />
                    <span style={{ fontSize: 13, fontWeight: 700, color: tc }}>{tl} command</span>
                    <div style={{ flex: 1 }} />
                    <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Title</div>
                    <input value={cmd.title} onChange={e => updCmd(selCmd, { title: e.target.value })}
                      style={{ padding: '4px 8px', border: `1px solid ${tc}40`, borderRadius: 5, fontSize: 12, outline: 'none', width: 150, background: '#fff', color: '#111' }}
                      onFocus={e => e.currentTarget.style.borderColor = tc}
                      onBlur={e => e.currentTarget.style.borderColor = tc + '40'} />
                  </div>
                )

                const monacoEditor = (lang: 'javascript'|'sql', val: string, onChange: (v:string)=>void) => (
                  <>
                    <div style={{ padding: '5px 16px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{lang === 'sql' ? 'SQL' : 'Script'}</span>
                    </div>
                    <div style={{ flex: 1, overflow: 'hidden' }}>
                      <MonacoEditor height="100%" language={lang} value={val}
                        onChange={v => onChange(v || '')}
                        options={{ minimap:{enabled:false}, fontSize:13, lineNumbers:'on', wordWrap:'on', scrollBeyondLastLine:false, fontFamily:"'JetBrains Mono', monospace", tabSize:2, automaticLayout:true }}
                        theme="vs" />
                    </div>
                  </>
                )

                const inpSt: React.CSSProperties = { width:'100%', padding:'7px 10px', border:'1px solid #d1d5db', borderRadius:6, fontSize:13, outline:'none', background:'#fff', color:'#111', boxSizing:'border-box' }

                if (cmd.type === 'expression') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '5px 16px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Script</span>
                    </div>
                    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                      {/* Monaco editor */}
                      <div style={{ flex: 1, overflow: 'hidden' }}>
                        <MonacoEditor height="100%" language="javascript" value={cmd.script}
                          onChange={v => updCmd(selCmd, { script: v || '' })}
                          options={{ minimap:{enabled:false}, fontSize:13, lineNumbers:'on', wordWrap:'on', scrollBeyondLastLine:false, fontFamily:"'JetBrains Mono', monospace", tabSize:2, automaticLayout:true }}
                          theme="vs" />
                      </div>

                      {/* Helper sidebar — collapsible */}
                      <HelperSidebar
                        columns={columns}
                        params={params}
                        onInsert={s => updCmd(selCmd, { script: (cmd.script ? cmd.script + '\n' : '') + s })}
                      />
                    </div>
                  </>
                )

                if (cmd.type === 'sql') return (
                  <>
                    <CmdHeader />
                    {monacoEditor('sql', cmd.sqlScript ?? '', v => updCmd(selCmd, { sqlScript: v }))}
                  </>
                )

                if (cmd.type === 'if' || cmd.type === 'elseif') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px', flexShrink: 0 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Condition</div>
                      <input value={cmd.condition ?? ''} onChange={e => updCmd(selCmd, { condition: e.target.value })}
                        style={{ ...inpSt, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }} placeholder="e.g. row.amount > 0"
                        onFocus={e => e.currentTarget.style.borderColor = tc}
                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    </div>
                  </>
                )

                if (cmd.type === 'else') return (
                  <>
                    <CmdHeader />
                    <div style={{ flex: 1, display:'flex', alignItems:'center', justifyContent:'center', color:'#9ca3af', fontSize:13 }}>No condition required for Else</div>
                  </>
                )

                if (cmd.type === 'end') return (
                  <>
                    <CmdHeader />
                    <div style={{ flex: 1, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:8, color:'#9ca3af', fontSize:13 }}>
                      <span style={{ fontSize:22, opacity:.35 }}>⌧</span>
                      <span>End — closes the If / Else If / Else block.</span>
                      <span style={{ fontSize:11 }}>Commands after END always execute regardless of condition.</span>
                    </div>
                  </>
                )

                if (cmd.type === 'eachrow') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '5px 16px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Row Source / Expression</span>
                    </div>
                    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                      <div style={{ flex: 1, overflow: 'hidden' }}>
                        <MonacoEditor height="100%" language="javascript" value={cmd.eachRowTarget ?? ''}
                          onChange={v => updCmd(selCmd, { eachRowTarget: v || '' })}
                          options={{ minimap:{enabled:false}, fontSize:13, lineNumbers:'on', wordWrap:'on', scrollBeyondLastLine:false, fontFamily:"'JetBrains Mono', monospace", tabSize:2, automaticLayout:true }}
                          theme="vs" />
                      </div>
                      <HelperSidebar
                        columns={columns}
                        params={params}
                        onInsert={s => updCmd(selCmd, { eachRowTarget: (cmd.eachRowTarget ? cmd.eachRowTarget + '\n' : '') + s })}
                      />
                    </div>
                  </>
                )

                if (cmd.type === 'variable') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px', display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 14 }}>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Variable Name</div>
                        <input value={cmd.varName ?? ''} onChange={e => updCmd(selCmd, { varName: e.target.value })}
                          style={inpSt} placeholder="myVar"
                          onFocus={e => e.currentTarget.style.borderColor = tc}
                          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Value / Expression</div>
                        <input value={cmd.varValue ?? ''} onChange={e => updCmd(selCmd, { varValue: e.target.value })}
                          style={{ ...inpSt, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }} placeholder="e.g. row.amount * 1.18"
                          onFocus={e => e.currentTarget.style.borderColor = tc}
                          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                      </div>
                    </div>
                  </>
                )

                if (cmd.type === 'message') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px' }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Message / Expression</div>
                      <textarea value={cmd.messageText ?? ''} onChange={e => updCmd(selCmd, { messageText: e.target.value })}
                        rows={4}
                        style={{ ...inpSt, fontFamily: "'Outfit', sans-serif", resize: 'vertical' }} placeholder="Message text or JS expression"
                        onFocus={e => e.currentTarget.style.borderColor = tc}
                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    </div>
                  </>
                )

                if (cmd.type === 'api') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: 14, flex: 1, overflowY: 'auto' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Method</div>
                          <select value={cmd.apiMethod ?? 'GET'} onChange={e => updCmd(selCmd, { apiMethod: e.target.value as any })}
                            style={{ ...inpSt, appearance: 'auto', cursor: 'pointer' }}>
                            {['GET','POST','PUT','DELETE'].map(m => <option key={m} value={m}>{m}</option>)}
                          </select>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>URL</div>
                          <input value={cmd.apiUrl ?? ''} onChange={e => updCmd(selCmd, { apiUrl: e.target.value })}
                            style={inpSt} placeholder="https://..."
                            onFocus={e => e.currentTarget.style.borderColor = tc}
                            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Body / Params (JSON)</div>
                        <textarea value={cmd.apiBody ?? ''} onChange={e => updCmd(selCmd, { apiBody: e.target.value })}
                          rows={3} style={{ ...inpSt, fontFamily:"'JetBrains Mono',monospace", fontSize:12, resize:'vertical' }}
                          placeholder='{ "key": value }'
                          onFocus={e => e.currentTarget.style.borderColor = tc}
                          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Result Variable</div>
                        <input value={cmd.apiResultVar ?? ''} onChange={e => updCmd(selCmd, { apiResultVar: e.target.value })}
                          style={inpSt} placeholder="apiResult"
                          onFocus={e => e.currentTarget.style.borderColor = tc}
                          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                      </div>
                    </div>
                  </>
                )

                // plugin command
                if (cmd.type === 'plugin') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: 14, flex: 1, overflowY: 'auto' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Plugin ID</div>
                          <input value={cmd.pluginId ?? ''} onChange={e => updCmd(selCmd, { pluginId: e.target.value })}
                            style={inpSt} placeholder="com.webtel.eway"
                            onFocus={e => e.currentTarget.style.borderColor = tc}
                            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Action</div>
                          <input value={cmd.pluginAction ?? ''} onChange={e => updCmd(selCmd, { pluginAction: e.target.value })}
                            style={inpSt} placeholder="EINVOICE.GENIRN"
                            onFocus={e => e.currentTarget.style.borderColor = tc}
                            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Param (JSON) — supports templates</div>
                        <textarea value={cmd.pluginParam ?? ''} onChange={e => updCmd(selCmd, { pluginParam: e.target.value })}
                          rows={4} style={{ ...inpSt, fontFamily:"'JetBrains Mono',monospace", fontSize:12, resize:'vertical' }}
                          placeholder='{ "id": ${recid}, "gstin": "${gstin}" }'
                          onFocus={e => e.currentTarget.style.borderColor = tc}
                          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Result Variable</div>
                          <input value={cmd.pluginResultVar ?? ''} onChange={e => updCmd(selCmd, { pluginResultVar: e.target.value })}
                            style={inpSt} placeholder="pluginResult"
                            onFocus={e => e.currentTarget.style.borderColor = tc}
                            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>App (optional)</div>
                          <input value={cmd.pluginApp ?? ''} onChange={e => updCmd(selCmd, { pluginApp: e.target.value })}
                            style={inpSt} placeholder="(current app)"
                            onFocus={e => e.currentTarget.style.borderColor = tc}
                            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                        </div>
                      </div>
                    </div>
                  </>
                )

                // view command — Set View / Get View
                if (cmd.type === 'view') {
                  const mode = cmd.viewMode === 'get' ? 'get' : 'set'
                  const vn = cmd.viewName || 'table'
                  const cfgList = vn === 'pivot' ? (viewCfgs?.pivot ?? []) : vn === 'chart' ? (viewCfgs?.chart ?? []) : []
                  const lbl: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', margin: '0 0 8px' }
                  const chip = (on: boolean): React.CSSProperties => ({ padding: '7px 16px', borderRadius: 6, border: `2px solid ${on ? tc : '#e5e7eb'}`, background: on ? tc + '12' : '#f9fafb', color: on ? tc : '#374151', fontSize: 12, fontWeight: 700, cursor: 'pointer' })
                  return (
                    <>
                      <CmdHeader />
                      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}>
                        <div>
                          <div style={lbl}>Mode</div>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <div style={chip(mode === 'set')} onClick={() => updCmd(selCmd, { viewMode: 'set' })}>Set View</div>
                            <div style={chip(mode === 'get')} onClick={() => updCmd(selCmd, { viewMode: 'get' })}>Get Current View</div>
                          </div>
                        </div>
                        {mode === 'set' ? (<>
                          <div>
                            <div style={lbl}>View</div>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              {(['table', 'card', 'pivot', 'chart'] as const).map(v => (
                                <div key={v} style={chip(vn === v)} onClick={() => updCmd(selCmd, { viewName: v, viewConfig: v === vn ? cmd.viewConfig : '' })}>
                                  {v === 'table' ? '☰ Table' : v === 'card' ? '⊞ Card' : v === 'pivot' ? '▦ Pivot' : '📊 Chart'}
                                </div>
                              ))}
                            </div>
                          </div>
                          {(vn === 'pivot' || vn === 'chart') && (
                            <div>
                              <div style={lbl}>{vn === 'pivot' ? 'Pivot' : 'Chart'} Config <span style={{ textTransform: 'none', fontWeight: 400 }}>(name · All · empty = current)</span></div>
                              <input list={`vcfg-${cmd.id}`} value={cmd.viewConfig ?? ''} onChange={e => updCmd(selCmd, { viewConfig: e.target.value })} placeholder="empty = current config"
                                style={{ ...inp, maxWidth: 320 }} />
                              <datalist id={`vcfg-${cmd.id}`}>
                                <option value="All" />
                                {cfgList.map(n => <option key={n} value={n} />)}
                              </datalist>
                            </div>
                          )}
                        </>) : (
                          <div>
                            <div style={lbl}>Result Variable</div>
                            <input value={cmd.viewResultVar ?? ''} onChange={e => updCmd(selCmd, { viewResultVar: e.target.value.replace(/[^\w$]/g, '') })} placeholder="e.g. curView"
                              style={{ ...inp, maxWidth: 320 }} />
                            <div style={{ fontSize: 11, color: '#6b7280', marginTop: 6, lineHeight: 1.6 }}>
                              Variable gets <b>'table' | 'card' | 'pivot' | 'chart'</b>; <b>{(cmd.viewResultVar || 'var') + '_config'}</b> gets the open Pivot / Chart config name.<br />
                              Then: If <code>curView === 'pivot'</code> … · Script: <code>getView()</code>, <code>getViewConfig()</code>, <code>setView('chart', 'All')</code>
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )
                }

                // refresh command
                if (cmd.type === 'refresh') return (
                  <>
                    <CmdHeader />
                    <div style={{ padding: '16px' }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 10 }}>Refresh Target</div>
                      <div style={{ display: 'flex', gap: 10 }}>
                        {(['page', 'data'] as const).map(opt => {
                          const isActive = cmd.refreshTarget === opt || (!cmd.refreshTarget && opt === 'page')
                          return (
                            <div key={opt} onClick={() => updCmd(selCmd, { refreshTarget: opt })}
                              style={{ flex: 1, padding: '12px 14px', borderRadius: 7, border: `2px solid ${isActive ? tc : '#e5e7eb'}`, background: isActive ? tc + '12' : '#f9fafb', cursor: 'pointer' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                <div style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${isActive ? tc : '#d1d5db'}`, background: isActive ? tc : 'transparent', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                  {isActive && <div style={{ width: 5, height: 5, borderRadius: '50%', background: '#fff' }} />}
                                </div>
                                <span style={{ fontSize: 12, fontWeight: 700, color: isActive ? tc : '#374151' }}>
                                  {opt === 'page' ? '↺  Page' : '⟳  Data'}
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: '#6b7280', paddingLeft: 22 }}>
                                {opt === 'page' ? 'Reload full page' : 'Re-fetch data only'}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </>
                )

                // post — POST data to a screen form
                if (cmd.type === 'post') return (
                  <>
                    <CmdHeader />
                    <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
                      <ActionPostEditor
                        cmd={cmd}
                        columns={columns}
                        params={params}
                        app={app}
                        onChange={patch => updCmd(selCmd, patch)}
                      />
                    </div>
                  </>
                )

                // link — full column-link-style editor
                return (
                  <>
                    <CmdHeader />
                    <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
                      <ActionLinkEditor
                        cmd={cmd}
                        columns={columns}
                        params={params}
                        app={app}
                        onChange={patch => updCmd(selCmd, patch)}
                      />
                    </div>
                  </>
                )
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


// ── Task Tab ──────────────────────────────────────────────────────────────────
function TaskTab({ tasks, actions, onChange }: {
  tasks: TaskData[]
  actions: ReportAction[]
  onChange: (t: TaskData[]) => void
}) {
  const [selIdx, setSelIdx] = useState<number>(tasks.length > 0 ? 0 : -1)

  const add = () => {
    const n: TaskData = { key: uid(), caption: '', type: 'Group' }
    onChange([...tasks, n]); setSelIdx(tasks.length)
  }
  const del = (i: number) => {
    onChange(tasks.filter((_, idx) => idx !== i))
    setSelIdx(Math.min(selIdx, tasks.length - 2))
  }
  const upd = (patch: Partial<TaskData>) => {
    if (selIdx < 0) return
    onChange(tasks.map((t, i) => i === selIdx ? { ...t, ...patch } : t))
  }

  const sel = selIdx >= 0 && selIdx < tasks.length ? tasks[selIdx] : null

  // Groups = tasks whose type is 'Group'
  const groups = tasks.filter(t => t.type === 'Group' && t.caption)
  // Action names from the Action tab
  const actionNames = actions.map(a => a.name).filter(Boolean)

  const inp: React.CSSProperties = {
    width: '100%', padding: '9px 12px', border: '1px solid #d1d5db', borderRadius: 6,
    fontSize: 13, outline: 'none', background: '#fff', color: '#111', boxSizing: 'border-box',
  }
  const sel_: React.CSSProperties = { ...inp, appearance: 'auto', cursor: 'pointer' }
  const label_: React.CSSProperties = { fontSize: 13, color: '#ca0c45', marginBottom: 6, display: 'block' }

  return (
    <div style={{ display: 'flex', height: 'calc(100vh - 230px)', minHeight: 360, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>

      {/* Left: task list */}
      <div style={{ width: 200, flexShrink: 0, background: '#e5e7eb', borderRight: '1px solid #d1d5db', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#d1d5db', borderBottom: '1px solid #c4c4c4' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Task List</span>
          <button onClick={add} style={{ width: 22, height: 22, borderRadius: 4, border: '1px solid #9ca3af', background: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, color: '#374151', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {tasks.length === 0
            ? <div style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontSize: 12 }}>Click + to add</div>
            : tasks.map((t, i) => {
              const isActive = selIdx === i
              return (
                <div key={t.key} onClick={() => setSelIdx(i)}
                  style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', borderBottom: '1px solid #d1d5db', background: isActive ? 'rgba(0,0,0,.07)' : 'transparent' }}
                  onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'rgba(0,0,0,.04)' }}
                  onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
                >
                  <span style={{ fontSize: 13, color: '#111827', fontWeight: isActive ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {t.caption || <span style={{ color: '#9ca3af', fontStyle: 'italic' }}>unnamed</span>}
                  </span>
                  <button onClick={e => { e.stopPropagation(); del(i) }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: 15, padding: '0 0 0 6px', flexShrink: 0 }}
                    onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                    onMouseLeave={e => e.currentTarget.style.color = '#6b7280'}>🗑</button>
                </div>
              )
            })
          }
        </div>
      </div>

      {/* Right: detail form */}
      <div style={{ flex: 1, background: '#fff', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#d1d5db', borderBottom: '1px solid #c4c4c4' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Task</span>
          <button style={{ padding: '4px 14px', borderRadius: 5, border: 'none', background: '#374151', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}>
            <span>💾</span> Save
          </button>
        </div>

        <div style={{ flex: 1, padding: '20px 24px', overflowY: 'auto' }}>
          {!sel ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 28, opacity: .2 }}>☑</div>
              <div style={{ fontSize: 13 }}>Select a task or click + to add</div>
            </div>
          ) : (
            <div style={{ maxWidth: 600 }}>

              {/* Type */}
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 13, color: '#374151', marginBottom: 6 }}>Type</div>
                <select value={sel.type}
                  onChange={e => upd({ type: e.target.value as TaskData['type'], group: undefined, action: undefined })}
                  style={sel_}>
                  <option value="Group">Group</option>
                  <option value="Task">Task</option>
                </select>
              </div>

              {/* Caption */}
              <div style={{ marginBottom: 20 }}>
                <label style={label_}>* Caption</label>
                <input value={sel.caption} onChange={e => upd({ caption: e.target.value })}
                  style={inp} placeholder="Caption"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
              </div>

              {/* Group + Action — only for Task type */}
              {sel.type === 'Task' && (
                <>
                  <div style={{ marginBottom: 20 }}>
                    <label style={label_}>* Group</label>
                    <select value={sel.group ?? ''} onChange={e => upd({ group: e.target.value })} style={sel_}>
                      <option value="">-- select group --</option>
                      {groups.map(g => <option key={g.key} value={g.caption}>{g.caption}</option>)}
                    </select>
                  </div>

                  <div style={{ marginBottom: 20 }}>
                    <label style={label_}>* Action</label>
                    <select value={sel.action ?? ''} onChange={e => upd({ action: e.target.value })} style={sel_}>
                      <option value="">-- select action --</option>
                      {actionNames.map(a => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </div>

                  {/* Button colours: a custom colour or the app theme colour (Background and Text) */}
                  {(() => {
                    const isTheme = (v?: string) => (v ?? '').toLowerCase() === 'theme'
                    const THEME_PREVIEW = '#0d5eaa'
                    const ColourField = ({ label, value, def, onChange }: { label: string; value?: string; def: string; onChange: (v: string | undefined) => void }) => (
                      <div>
                        <label style={label_}>{label}</label>
                        <div style={{ display:'flex', gap:8, alignItems:'center', marginTop:4 }}>
                          <select value={isTheme(value) ? 'theme' : 'custom'} onChange={e => onChange(e.target.value === 'theme' ? 'theme' : undefined)}
                            style={{ padding:'6px 8px', border:'1px solid #e5e7eb', borderRadius:5, fontSize:12, background:'#ffffff', color:'#111827', width:'auto', appearance:'auto', cursor:'pointer' }}>
                            <option value="custom" style={{ background:'#ffffff', color:'#111827' }}>Custom colour</option>
                            <option value="theme" style={{ background:'#ffffff', color:'#111827' }}>App theme colour</option>
                          </select>
                          {!isTheme(value) && <>
                            <input type="color" value={value || def} onChange={e => onChange(e.target.value)}
                              style={{ width:36, height:32, border:'1px solid #e5e7eb', borderRadius:5, cursor:'pointer', padding:2, background:'#fff' }} />
                            <input type="text" value={value || ''} placeholder={def} onChange={e => onChange(e.target.value || undefined)}
                              style={{ width:90, padding:'6px 8px', border:'1px solid #e5e7eb', borderRadius:5, fontSize:12, fontFamily:'monospace', background:'#ffffff', color:'#111827' }} />
                            {value && <button onClick={() => onChange(undefined)} style={{ fontSize:11, color:'#9ca3af', background:'none', border:'none', cursor:'pointer' }}>reset</button>}
                          </>}
                        </div>
                      </div>
                    )
                    // the preview shows what css-app draws: by default a white button with grey text
                    const pBg = isTheme(sel.bg) ? THEME_PREVIEW : (sel.bg || '#ffffff')
                    const pFg = isTheme(sel.color) ? THEME_PREVIEW : (sel.color || '#374151')
                    return (
                      <div style={{ display:'flex', gap:20, marginBottom:20, flexWrap:'wrap' }}>
                        <ColourField label="Background Color" value={sel.bg} def="#0747bd" onChange={v => upd({ bg: v })} />
                        <ColourField label="Text Color" value={sel.color} def="#ffffff" onChange={v => upd({ color: v })} />
                        <div style={{ alignSelf:'flex-end', marginBottom:4 }}>
                          <button title={isTheme(sel.bg) || isTheme(sel.color) ? 'In the app: the user’s theme colour' : undefined}
                            style={{ padding:'6px 16px', background: pBg, color: pFg, border:`1px solid ${sel.bg ? pBg : '#d1d5db'}`, borderRadius:5, fontSize:12, fontWeight:600, cursor:'default', fontFamily:"'Outfit',sans-serif" }}>
                            {sel.caption || 'Preview'}
                          </button>
                        </div>
                      </div>
                    )
                  })()}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Report Property Tab ───────────────────────────────────────────────────────
function ReportPropertyTab({ report, onChange }: { report: IViewData; onChange: (p: Partial<IViewData>) => void }) {
  return (
    <div>
      <SectionHeader title="Report Properties" />

      {/* Titles */}
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Titles</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
          {(['title1','title2','title3'] as const).map((k, i) => (
            <div key={k}>
              <FieldLabel>Title {i + 1}</FieldLabel>
              <input value={report[k]} onChange={e => onChange({ [k]: e.target.value } as any)} style={inputStyle(false)}
                placeholder={`Title line ${i + 1}`}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
            </div>
          ))}
        </div>
      </div>

      {/* Display */}
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Display</div>
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
          <CssToggle checked={report.grandTotal} onChange={v => onChange({ grandTotal: v })} label="Grand Total (Σ)" />
          <CssToggle checked={report.hiddenCBox} onChange={v => onChange({ hiddenCBox: v })} label="Hide Checkbox" />
          <CssToggle checked={report.defaultCollapse ?? false} onChange={v => onChange({ defaultCollapse: v })} label="Default Collapse" />
        </div>
      </div>

      {/* Export & View */}
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Export & View</div>
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Export ▾ button in the app: Excel, CSV, PDF, JSON, XML, Image">
            <FieldLabel>Export</FieldLabel>
            <CssToggle checked={report.exportMenu ?? false} onChange={v => onChange({ exportMenu: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Export Excel</FieldLabel>
            <CssToggle checked={report.exportExcel ?? false} onChange={v => onChange({ exportExcel: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Show Column</FieldLabel>
            <CssToggle checked={report.showColumn ?? false} onChange={v => onChange({ showColumn: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Auto Fit Column</FieldLabel>
            <CssToggle checked={report.autoFitColumn ?? true} onChange={v => onChange({ autoFitColumn: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Hide the ☰ Table / ⊞ Cards button in the app toolbar">
            <FieldLabel>Table/Card Button Hidden</FieldLabel>
            <CssToggle checked={report.viewToggleHidden ?? true} onChange={v => onChange({ viewToggleHidden: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="The view the report opens in">
            <FieldLabel>Table/Card Default View</FieldLabel>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['table', 'card'] as const).map(opt => (
                <button key={opt} onClick={() => onChange({ tableCardView: opt })}
                  style={{ padding: '5px 14px', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                    borderColor: (report.tableCardView ?? 'table') === opt ? '#0747bd' : '#d1d5db',
                    background:  (report.tableCardView ?? 'table') === opt ? '#eff6ff' : '#fff',
                    color:       (report.tableCardView ?? 'table') === opt ? '#0747bd' : '#374151' }}>
                  {opt === 'table' ? '☰ Table' : '⊞ Card'}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Card view on desktop: how many cards in one row (phones always show one)">
            <FieldLabel>Cards Per Row</FieldLabel>
            <div style={{ display: 'flex', gap: 4 }}>
              {[1, 2, 3, 4].map(n => (
                <button key={n} onClick={() => onChange({ cardsPerRow: n })}
                  style={{ width: 32, padding: '5px 0', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                    borderColor: (report.cardsPerRow ?? 1) === n ? '#0747bd' : '#d1d5db',
                    background:  (report.cardsPerRow ?? 1) === n ? '#eff6ff' : '#fff',
                    color:       (report.cardsPerRow ?? 1) === n ? '#0747bd' : '#374151' }}>{n}</button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Card view: ▾ / ▸ button on each card — collapsed shows only the card's first line">
            <FieldLabel>Card Expand / Collapse</FieldLabel>
            <div style={{ display: 'flex', gap: 4 }}>
              {([['none', 'Off'], ['expanded', 'Expanded'], ['collapsed', 'Collapsed']] as const).map(([v, l]) => (
                <button key={v} onClick={() => onChange({ cardCollapse: v })}
                  style={{ padding: '5px 10px', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                    borderColor: (report.cardCollapse ?? 'none') === v ? '#0747bd' : '#d1d5db',
                    background:  (report.cardCollapse ?? 'none') === v ? '#eff6ff' : '#fff',
                    color:       (report.cardCollapse ?? 'none') === v ? '#0747bd' : '#374151' }}>{l}</button>
              ))}
            </div>
          </div>
          {(report.cardCollapse ?? 'none') !== 'none' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Cards Per Row > 1: ▾ / ▸ on one card opens / closes every card of that row together">
              <FieldLabel>Collapse Same Row Together</FieldLabel>
              <CssToggle checked={report.cardCollapseRow ?? false} onChange={v => onChange({ cardCollapseRow: v })} />
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Card view: show the row number (1, 2, 3 …) in the corner of each card">
            <FieldLabel>Card Row No</FieldLabel>
            <CssToggle checked={report.cardRowNo ?? false} onChange={v => onChange({ cardRowNo: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Card view: a field whose value is empty / null is not shown in that card">
            <FieldLabel>Card Hide Empty Fields</FieldLabel>
            <CssToggle checked={report.cardHideEmpty ?? true} onChange={v => onChange({ cardHideEmpty: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Every second row tinted with a light shade of the app theme colour">
            <FieldLabel>Alternate Row Color</FieldLabel>
            <CssToggle checked={report.altRowColor ?? false} onChange={v => onChange({ altRowColor: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Grouping</FieldLabel>
            <CssToggle checked={report.grouping ?? false} onChange={v => onChange({ grouping: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Print</FieldLabel>
            <CssToggle checked={report.print ?? false} onChange={v => onChange({ print: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Column Search</FieldLabel>
            <CssToggle checked={report.columnSearch ?? true} onChange={v => onChange({ columnSearch: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Pivot</FieldLabel>
            <CssToggle checked={report.showPivot ?? report.showPivotChart ?? true}
              onChange={v => onChange({ showPivot: v, showChart: report.showChart ?? report.showPivotChart ?? true, showPivotChart: v || (report.showChart ?? report.showPivotChart ?? true) })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Chart</FieldLabel>
            <CssToggle checked={report.showChart ?? report.showPivotChart ?? true}
              onChange={v => onChange({ showChart: v, showPivot: report.showPivot ?? report.showPivotChart ?? true, showPivotChart: v || (report.showPivot ?? report.showPivotChart ?? true) })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Users can change the Pivot's Rows / Columns / Measure (Show Fields, Fields, Clear all)">
            <FieldLabel>Pivot User Config</FieldLabel>
            <CssToggle checked={report.pivotUserConfig ?? true} onChange={v => onChange({ pivotUserConfig: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Users can change the Chart's Rows / Columns / Measure (Show Fields, Fields, Clear all)">
            <FieldLabel>Chart User Config</FieldLabel>
            <CssToggle checked={report.chartUserConfig ?? true} onChange={v => onChange({ chartUserConfig: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Default View</FieldLabel>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['table', 'pivot', 'chart'] as const).map(opt => (
                <button key={opt} onClick={() => onChange({ defaultView: opt })}
                  style={{ padding: '5px 14px', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                    borderColor: (report.defaultView ?? 'table') === opt ? '#0747bd' : '#d1d5db',
                    background:  (report.defaultView ?? 'table') === opt ? '#eff6ff' : '#fff',
                    color:       (report.defaultView ?? 'table') === opt ? '#0747bd' : '#374151',
                  }}>
                  {opt === 'table' ? 'Table' : opt === 'pivot' ? 'Pivot' : 'Chart'}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="How css-app switches between Table, Pivot and Chart">
            <FieldLabel>View Switch</FieldLabel>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['default', 'onebyone', 'tabs'] as const).map(opt => (
                <button key={opt} onClick={() => onChange({ viewSwitch: opt })}
                  style={{ padding: '5px 14px', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                    borderColor: ((report.viewSwitch as string) === 'onebyone' || (report.viewSwitch as string) === 'tabs' ? report.viewSwitch : 'default') === opt ? '#0747bd' : '#d1d5db',
                    background:  ((report.viewSwitch as string) === 'onebyone' || (report.viewSwitch as string) === 'tabs' ? report.viewSwitch : 'default') === opt ? '#eff6ff' : '#fff',
                    color:       ((report.viewSwitch as string) === 'onebyone' || (report.viewSwitch as string) === 'tabs' ? report.viewSwitch : 'default') === opt ? '#0747bd' : '#374151',
                  }}>
                  {opt === 'default' ? 'Default' : opt === 'onebyone' ? 'One By One' : 'Tab'}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Layout */}
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Layout</div>
        <div style={{ display: 'grid', gridTemplateColumns: '200px', gap: 14 }}>
          <div>
            <FieldLabel>Row Height (px)</FieldLabel>
            <input type="number" value={report.rowHeight} min={16} max={80}
              onChange={e => onChange({ rowHeight: +e.target.value })} style={inputStyle(false)}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
          </div>
        </div>
      </div>

      {/* Parameter Column */}
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Parameter Column</div>
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ position: 'relative', width: 180 }}>
            <FieldLabel>Columns</FieldLabel>
            <select
              value={report.paramColumn ? String(report.paramColumn) : ''}
              onChange={e => onChange({ paramColumn: (Number(e.target.value) || 0) as 0|1|2|3|4 })}
              style={{ width: '100%', padding: '8px 28px 8px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, appearance: 'none' as const, background: '#fff', cursor: 'pointer', outline: 'none', fontFamily: "'Outfit', sans-serif", color: '#111' }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
            >
              <option value="">— None —</option>
              {[1,2,3,4].map(n => (
                <option key={n} value={String(n)}>{n} Column{n > 1 ? 's' : ''}</option>
              ))}
            </select>
            <span style={{ position: 'absolute', right: 8, bottom: 10, pointerEvents: 'none', fontSize: 9, color: '#9ca3af' }}>▼</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Param In Header</FieldLabel>
            <CssToggle checked={report.paraminheader ?? false} onChange={v => onChange({ paraminheader: v })} />
          </div>
          {report.paraminheader && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <FieldLabel>Label Layout</FieldLabel>
              <div style={{ display: 'flex', gap: 6 }}>
                {(['left', 'top'] as const).map(opt => (
                  <button key={opt} onClick={() => onChange({ paramheaderlayout: opt })}
                    style={{ padding: '5px 14px', borderRadius: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: '1px solid', fontFamily: "'Outfit',sans-serif",
                      borderColor: (report.paramheaderlayout ?? 'left') === opt ? '#0747bd' : '#d1d5db',
                      background:  (report.paramheaderlayout ?? 'left') === opt ? '#eff6ff' : '#fff',
                      color:       (report.paramheaderlayout ?? 'left') === opt ? '#0747bd' : '#374151',
                    }}>
                    {opt === 'left' ? 'Label Left (B)' : 'Label Top (A)'}
                  </button>
                ))}
              </div>
            </div>
          )}
          {report.paraminheader && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title="Hide the Apply button next to the header params — the report runs when a param changes">
              <FieldLabel>Apply Button Hidden</FieldLabel>
              <CssToggle checked={report.paramApplyHidden ?? false} onChange={v => onChange({ paramApplyHidden: v })} />
            </div>
          )}
        </div>
      </div>

      {/* Pagination */}
      <div style={sectionBox}>
        <div style={sectionBoxTitle}>Pagination</div>
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <FieldLabel>Enable Pagination</FieldLabel>
            <CssToggle checked={report.pagination ?? false} onChange={v => onChange({ pagination: v })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, opacity: report.pagination ? 1 : 0.4, pointerEvents: report.pagination ? 'auto' : 'none' }}>
            <FieldLabel>Per Page Count</FieldLabel>
            <div style={{ position: 'relative', width: 140 }}>
              <select
                value={String(report.perPageCount ?? 20)}
                onChange={e => onChange({ perPageCount: Number(e.target.value) as 10|20|50|100 })}
                style={{ width: '100%', padding: '8px 28px 8px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, appearance: 'none' as const, background: '#fff', cursor: 'pointer', outline: 'none', fontFamily: "'Outfit', sans-serif", color: '#111' }}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
              >
                {[10, 20, 50, 100].map(n => (
                  <option key={n} value={String(n)}>{n} rows</option>
                ))}
              </select>
              <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 9, color: '#9ca3af' }}>▼</span>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, opacity: report.pagination ? 1 : 0.4, pointerEvents: report.pagination ? 'auto' : 'none' }}>
            <FieldLabel>Each Page Call</FieldLabel>
            <CssToggle checked={report.eachPageCall ?? false} onChange={v => onChange({ eachPageCall: v })} />
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Summary Tab ───────────────────────────────────────────────────────────────
// ── Summary Tab ───────────────────────────────────────────────────────────────
// Rows shown under the Grand Total in css-app (table / card view, print, Excel).
// One formula per column cell — see SUMMARY_HELP. Saved in report.summary (summarydata).
interface SummaryRow { id: string; cells: Record<string, string>; color?: string; bold?: boolean; position?: 'header' | 'footer' }   // position: default footer
const SUMMARY_AGG = ['total', 'sum', 'avg', 'min', 'max', 'first', 'last']
const prepSummaryFormula = (f: string) => f.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => i % 2 ? part : part
  .replace(/\bif\s*\(/g, 'iif(')
  .replace(new RegExp(`\\b(${SUMMARY_AGG.join('|')})\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)`, 'g'), "$1('$2')")).join('')
const SUMMARY_HELP: [string, string][] = [
  ['"Opening"', 'text'],
  ['total(debit)', 'Σ of a column (also sum / avg / min / max / first / last)'],
  ['debit', 'same as total(debit) · count = number of rows'],
  ["getRow(0,'OPBAL')", 'value of data row 0 — any SQL column, hidden too'],
  ['f1.debit + f2.debit', 'result of summary row 1 / 2 (earlier cells of the same row too)'],
  ['if(cond, a, b)', 'condition · abs(v) · round(v, 2) · nz(v) · Math.max(…)'],
  ['fromdate', 'report parameters / app variables by name'],
  ['Position', 'Footer (default) = under the Grand Total · Header = first, above the data rows (f1, f2… keep the row order)'],
]

function SummaryTab({ columns, summary, onChange }: { columns: ColumnData[]; summary: any[]; onChange: (rows: SummaryRow[]) => void }) {
  const cols = columns.filter(c => !c.hidden)
  const rows: SummaryRow[] = (Array.isArray(summary) ? summary : []).filter(r => r && typeof r === 'object' && r.cells)
  const [bad, setBad] = useState<Record<string, string>>({})   // `${rowId}|${cname}` → error message
  const newRow = (): SummaryRow => ({ id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, cells: {} })
  const setRows = (next: SummaryRow[]) => onChange(next)
  const setCell = (ri: number, cname: string, v: string) => {
    setRows(rows.map((r, i) => i === ri ? { ...r, cells: { ...r.cells, [cname]: v } } : r))
    const k = `${rows[ri].id}|${cname}`
    if (bad[k]) setBad(b => { const n = { ...b }; delete n[k]; return n })
  }
  const setStyle = (ri: number, patch: Partial<SummaryRow>) => setRows(rows.map((r, i) => i === ri ? { ...r, ...patch } : r))
  const insertAt = (ri: number) => { const n = [...rows]; n.splice(ri, 0, newRow()); setRows(n) }
  const removeAt = (ri: number) => setRows(rows.filter((_, i) => i !== ri))
  const apply = () => {
    const errs: Record<string, string> = {}
    rows.forEach((r, ri) => Object.entries(r.cells ?? {}).forEach(([cname, f]) => {
      const t = String(f ?? '').trim(); if (!t) return
      // eslint-disable-next-line no-new-func
      try { new Function(`"use strict";return (${prepSummaryFormula(t)})`) } catch (e: any) { errs[`${r.id}|${cname}`] = `Row ${ri + 1} · ${cname}: ${e?.message ?? e}` }
    }))
    setBad(errs)
    // drop fully empty rows
    const kept = rows.filter(r => Object.values(r.cells ?? {}).some(v => String(v ?? '').trim()))
    if (kept.length !== rows.length) setRows(kept)
    const n = Object.keys(errs).length
    if (n) toast.error(`${n} formula error(s) — ${Object.values(errs)[0]}`)
    else toast.success(kept.length ? `Summary applied — ${kept.length} row(s). Save the report to keep it.` : 'Summary cleared')
  }
  const th: React.CSSProperties = { padding: '8px 6px', textAlign: 'left', fontSize: 13, fontWeight: 700, color: '#374151', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
  const iconBtn = (color: string): React.CSSProperties => ({ width: 20, height: 20, borderRadius: '50%', border: `1.5px solid ${color}`, background: '#fff', color, fontSize: 14, lineHeight: '15px', fontWeight: 700, cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' })
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#111827' }}>Report Summary</h3>
        <button onClick={apply} style={{ padding: '7px 16px', background: '#0b6cf0', color: '#fff', border: 'none', borderRadius: 4, fontSize: 14, fontWeight: 500, cursor: 'pointer' }}>Apply</button>
      </div>
      {cols.length === 0
        ? <EmptyState icon="Σ" msg="No columns yet. Execute the query in the Basic tab first." />
        : (
          <div style={{ background: '#ebcfb2', borderRadius: 4, padding: '10px 0 10px', overflowX: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 92px 8px 10px' }}>
              <button onClick={() => setRows([...rows, newRow()])} style={{ padding: '4px 8px', background: '#fff', border: '1px solid #d1d5db', borderRadius: 3, fontSize: 13, cursor: 'pointer', color: '#111827' }}>Add Row</button>
            </div>
            <table style={{ borderCollapse: 'separate', borderSpacing: '3px 4px', minWidth: '100%', tableLayout: 'fixed' }}>
              <colgroup>
                <col style={{ width: 28 }} />
                {cols.map(c => <col key={c.cname} style={{ width: Math.max(110, Math.min(260, (c.colWith || 120))) }} />)}
                <col style={{ width: 92 }} />
                <col style={{ width: 64 }} />
                <col style={{ width: 64 }} />
              </colgroup>
              <thead>
                <tr>
                  <th style={{ ...th, textAlign: 'center' }}>#</th>
                  {cols.map(c => <th key={c.cname} style={th} title={c.cname}>{c.caption || c.cname}</th>)}
                  <th style={{ ...th, textAlign: 'center', fontSize: 11 }} title="Footer: under the Grand Total (default) · Header: first, above the data rows">Position</th>
                  <th style={{ ...th, textAlign: 'center', fontSize: 11 }} title="Text colour / bold of the row">Style</th>
                  <th style={{ ...th, textAlign: 'center' }}>#</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={cols.length + 4} style={{ padding: '14px 8px', textAlign: 'center', fontSize: 13, color: '#6b4f33' }}>No summary rows — click <b>Add Row</b>.</td></tr>
                )}
                {rows.map((r, ri) => (
                  <tr key={r.id}>
                    <td style={{ textAlign: 'center', fontSize: 13, color: '#374151' }}>{ri + 1}</td>
                    {cols.map(c => {
                      const k = `${r.id}|${c.cname}`, v = r.cells?.[c.cname] ?? ''
                      return (
                        <td key={c.cname} style={{ padding: 0 }}>
                          <input value={v} onChange={e => setCell(ri, c.cname, e.target.value)} title={bad[k] || v || c.caption}
                            spellCheck={false}
                            style={{ width: '100%', boxSizing: 'border-box', height: 28, padding: '3px 4px', borderRadius: 0, boxShadow: 'none', border: bad[k] ? '1.5px solid #dc2626' : '1px solid transparent', background: bad[k] ? '#fef2f2' : '#fff', fontSize: 13, fontFamily: "'Segoe UI', Arial, sans-serif", color: '#111827', outline: 'none' }}
                            onFocus={e => { if (!bad[k]) e.currentTarget.style.borderColor = '#0b6cf0' }}
                            onBlur={e => { if (!bad[k]) e.currentTarget.style.borderColor = 'transparent' }} />
                        </td>
                      )
                    })}
                    <td style={{ padding: 0 }}>
                      <div style={{ position: 'relative' }}>
                        {/* explicit padding / radius: the global select style (padding 12px 16px) hides the text in a 28px cell */}
                        <select value={r.position === 'header' ? 'header' : 'footer'} onChange={e => setStyle(ri, { position: e.target.value as 'header' | 'footer' })}
                          title="Footer: under the Grand Total · Header: first, above the data rows"
                          style={{ width: '100%', height: 28, boxSizing: 'border-box', padding: '0 20px 0 6px', lineHeight: '26px', borderRadius: 0, border: '1px solid transparent', boxShadow: 'none',
                            background: r.position === 'header' ? '#dbe8ff' : '#fff', fontSize: 13, fontWeight: r.position === 'header' ? 600 : 400, color: r.position === 'header' ? '#0747bd' : '#111827', cursor: 'pointer', outline: 'none' }}>
                          <option value="footer">Footer</option>
                          <option value="header">Header</option>
                        </select>
                        <span style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 9, color: '#6b7280' }}>▼</span>
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <input type="color" value={r.color || '#8b1a1a'} onChange={e => setStyle(ri, { color: e.target.value })} title="Text colour"
                        style={{ width: 24, height: 22, padding: 1, boxSizing: 'border-box', border: '1px solid #d1d5db', borderRadius: 3, cursor: 'pointer', verticalAlign: 'middle', background: '#fff', appearance: 'auto', WebkitAppearance: 'auto' as any, boxShadow: 'none' }} />
                      <button onClick={() => setStyle(ri, { bold: !r.bold })} title="Bold"
                        style={{ marginLeft: 4, width: 22, height: 22, padding: 0, border: '1px solid #d1d5db', borderRadius: 3, cursor: 'pointer', verticalAlign: 'middle', fontWeight: 800, fontSize: 12, background: r.bold ? '#0b6cf0' : '#fff', color: r.bold ? '#fff' : '#374151' }}>B</button>
                    </td>
                    <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <button onClick={() => insertAt(ri + 1)} title="Insert a row below" style={iconBtn('#0b6cf0')}>+</button>
                      <button onClick={() => removeAt(ri)} title="Remove this row" style={{ ...iconBtn('#0b6cf0'), marginLeft: 6 }}>−</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      <div style={{ marginTop: 14, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, padding: '10px 14px' }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 6 }}>Formula help</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 16, rowGap: 3 }}>
          {SUMMARY_HELP.map(([code, txt]) => (
            <Fragment key={code}>
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: '#0747bd' }}>{code}</code>
              <span style={{ fontSize: 12, color: '#6b7280' }}>{txt}</span>
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Placeholder ───────────────────────────────────────────────────────────────
// ── Chart Tab ─────────────────────────────────────────────────────────────────
function ChartTab({ chartConfig, columns, onChange }: {
  chartConfig: { defaultType?: string; xAxis?: string; yAxis?: string[]; title?: string; fields?: PivotData[] }
  columns: ColumnData[]
  onChange: (cfg: any) => void
}) {
  const upd = (patch: any) => onChange({ ...chartConfig, ...patch })
  const chartTypes = ['bar','stacked','line','area','pie'] as const
  // the Chart's own fields — separate from the Pivot tab. Older reports: built from X-Axis / Y-Axis.
  const chartFields: PivotData[] = chartConfig.fields ?? [
    ...(chartConfig.xAxis ? [{ id: 'cx', name: chartConfig.xAxis.toUpperCase(), type: 'Pivot Column' as const, column: chartConfig.xAxis, role: 'row' as const }] : []),
    ...(chartConfig.yAxis ?? []).map((y, i) => ({ id: 'cy' + i, name: y.toUpperCase(), type: 'Pivot Column' as const, column: y, role: 'measure' as const })),
  ]
  const setFields = (f: PivotData[]) => upd({
    fields: f,
    xAxis: f.find(p => p.role === 'row')?.column ?? '',
    yAxis: f.filter(p => p.role === 'measure').map(p => p.column),
  })
  const measCols = columns.filter(c => c.dataType === 'numeric')

  return (
    <div style={{ padding: 24, maxWidth: 1100 }}>
      <SectionHeader title="Chart Configuration" />
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Default Chart Type</div>
        <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
          {chartTypes.map(t => (
            <button key={t} onClick={() => upd({ defaultType: t })}
              style={{ padding:'6px 18px', borderRadius:5, border:'1px solid', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:"'Outfit',sans-serif",
                borderColor: (chartConfig.defaultType||'bar') === t ? '#0747bd' : '#d1d5db',
                background:  (chartConfig.defaultType||'bar') === t ? '#eff6ff' : '#fff',
                color:       (chartConfig.defaultType||'bar') === t ? '#0747bd' : '#374151',
              }}>
              {t.charAt(0).toUpperCase()+t.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <div style={{ ...sectionBox, marginBottom: 20 }}>
        <div style={sectionBoxTitle}>Chart Title (optional)</div>
        <input value={chartConfig.title||''} onChange={e=>upd({ title: e.target.value })}
          placeholder="Leave blank to use report caption"
          style={{ width:'100%', padding:'8px 10px', border:'1px solid #e5e7eb', borderRadius:6, fontSize:13, fontFamily:"'Outfit',sans-serif", boxSizing:'border-box' as const, background:'#fff', color:'#111' }} />
      </div>
      <div style={{ ...sectionBox, marginBottom: 20, padding: 0, overflow: 'hidden' }}>
        <div style={{ ...sectionBoxTitle, padding: '14px 18px 0' }}>Chart Fields — Rows (X axis) · Columns (series) · Measure (Y values)</div>
        <PivotTab pivots={chartFields} columns={columns} onChange={setFields} />
      </div>
      <div style={{ ...sectionBox, background:'#f0f9ff', border:'1px solid #bae6fd' }}>
        <div style={{ fontSize:12, color:'#0369a1', lineHeight:1.6 }}>
          <strong>ℹ In the viewer:</strong> Users can switch chart types dynamically (Bar / Stacked / Line / Area / Pie).
          The settings here only set the <em>defaults</em> when the Chart tab is first opened.
          The Chart Fields here are the Chart's own — separate from the Pivot tab. No fields → the chart opens empty (users pick fields when Chart User Config is on).
          {measCols.length === 0 && <div style={{ marginTop:8, color:'#6b7280' }}>No numeric columns — use ⇄ to move a field to Measure (Count / Value aggregation).</div>}
        </div>
      </div>
    </div>
  )
}

// ── Several named Pivot / Chart configs ──────────────────────────────────────────
// The list is kept in report.pivotViews / report.chartViews; the FIRST one is also written to report.pivot /
// report.chartConfig, so older viewers (and the report's defaults) keep working.
function ViewConfigBar({ kind, views, active, setActive, onChange, mode, onMode }: {
  kind: 'Pivot' | 'Chart'; views: PvViewData[]; active: number; setActive: (i: number) => void; onChange: (v: PvViewData[]) => void
  mode: 'dropdown' | 'tabs'; onMode: (m: 'dropdown' | 'tabs') => void
}) {
  const v = views[active] ?? views[0]
  const set = (patch: Partial<PvViewData>) => onChange(views.map((x, i) => i === active ? { ...x, ...patch } : x))
  const add = () => {
    const n = views.length + 1
    onChange([...views, { id: uid(), name: `${kind.toLowerCase()}${n}`, caption: `${kind} ${n}`, fields: [] }]); setActive(views.length)
  }
  const copy = () => { onChange([...views, { ...v, id: uid(), name: v.name + '_copy', caption: v.caption + ' (copy)', fields: v.fields.map(f => ({ ...f, id: uid() })) }]); setActive(views.length) }
  const del = () => { if (views.length < 2) return; onChange(views.filter((_, i) => i !== active)); setActive(Math.max(0, active - 1)) }
  const makeDefault = () => { if (active === 0) return; const rest = views.filter((_, i) => i !== active); onChange([v, ...rest]); setActive(0) }
  const inp: React.CSSProperties = { padding: '6px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, fontFamily: "'Outfit',sans-serif", background: '#fff', color: '#111', boxSizing: 'border-box', width: '100%' }
  const btn: React.CSSProperties = { padding: '5px 12px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff', color: '#374151', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit',sans-serif", whiteSpace: 'nowrap' }
  return (
    <div style={{ ...sectionBox, margin: '20px 24px 0' }}>
      <div style={{ ...sectionBoxTitle, display: 'flex', alignItems: 'center', gap: 8 }}>{kind} configs <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400, color: '#9ca3af' }}>— with more than one, css-app lets the user pick (dropdown or tabs); the first ★ is the default</span></div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {views.map((x, i) => (
          <button key={x.id} onClick={() => setActive(i)}
            style={{ ...btn, borderColor: i === active ? '#0747bd' : '#d1d5db', background: i === active ? '#eff6ff' : '#fff', color: i === active ? '#0747bd' : '#374151' }}>
            {i === 0 && '★ '}{x.caption || x.name}
          </button>
        ))}
        <button onClick={add} style={{ ...btn, borderStyle: 'dashed', color: '#0747bd' }}>＋ Add</button>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: '#6b7280', alignSelf: 'center' }}>css-app shows as</span>
        {(['dropdown', 'tabs'] as const).map(m => (
          <button key={m} onClick={() => onMode(m)} title={m === 'dropdown' ? 'One by one — pick a config from a dropdown' : 'Each config as its own tab'}
            style={{ ...btn, borderColor: mode === m ? '#0747bd' : '#d1d5db', background: mode === m ? '#eff6ff' : '#fff', color: mode === m ? '#0747bd' : '#374151' }}>
            {m === 'dropdown' ? '▾ Dropdown' : '▭ Tabs'}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '0 0 200px' }}><FieldLabel>Name</FieldLabel><input value={v.name} onChange={e => set({ name: e.target.value.replace(/\s+/g, '_') })} style={inp} /></div>
        <div style={{ flex: '1 1 240px' }}><FieldLabel>Caption</FieldLabel><input value={v.caption} onChange={e => set({ caption: e.target.value })} style={inp} /></div>
        <button onClick={copy} style={btn} title="Copy this config">⧉ Copy</button>
        {active > 0 && <button onClick={makeDefault} style={btn} title="Make this the first (default) config">★ Make default</button>}
        {views.length > 1 && <button onClick={del} style={{ ...btn, color: '#ca0c45', borderColor: '#fca5a5' }}>🗑 Delete</button>}
      </div>
    </div>
  )
}

function PivotViewsTab({ report, upd }: { report: IViewData; upd: (p: Partial<IViewData>) => void }) {
  const [active, setActive] = useState(0)
  const views: PvViewData[] = report.pivotViews?.length ? report.pivotViews : [{ id: 'default', name: 'pivot', caption: 'Pivot', fields: report.pivot ?? [] }]
  const onChange = (list: PvViewData[]) => upd({ pivotViews: list, pivot: list[0]?.fields ?? [] })
  const i = Math.min(active, views.length - 1)
  return (
    <div>
      <ViewConfigBar kind="Pivot" views={views} active={i} setActive={setActive} onChange={onChange} mode={report.pivotViewsMode ?? 'dropdown'} onMode={m => upd({ pivotViewsMode: m })} />
      <PivotTab key={views[i].id} pivots={views[i].fields} columns={report.column} onChange={f => onChange(views.map((x, j) => j === i ? { ...x, fields: f } : x))} />
    </div>
  )
}

function ChartViewsTab({ report, upd }: { report: IViewData; upd: (p: Partial<IViewData>) => void }) {
  const [active, setActive] = useState(0)
  const cc = report.chartConfig ?? {}
  const views: PvViewData[] = report.chartViews?.length ? report.chartViews : [{
    id: 'default', name: 'chart', caption: 'Chart', defaultType: cc.defaultType, title: cc.title,
    fields: cc.fields ?? [
      ...(cc.xAxis ? [{ id: 'cx', name: cc.xAxis.toUpperCase(), type: 'Pivot Column' as const, column: cc.xAxis, role: 'row' as const }] : []),
      ...(cc.yAxis ?? []).map((y, k) => ({ id: 'cy' + k, name: y.toUpperCase(), type: 'Pivot Column' as const, column: y, role: 'measure' as const })),
    ],
  }]
  const onChange = (list: PvViewData[]) => {
    const f = list[0]
    upd({ chartViews: list, chartConfig: { defaultType: f?.defaultType, title: f?.title, fields: f?.fields ?? [],
      xAxis: f?.fields.find(p => p.role === 'row')?.column ?? '', yAxis: (f?.fields ?? []).filter(p => p.role === 'measure').map(p => p.column) } })
  }
  const i = Math.min(active, views.length - 1), v = views[i]
  return (
    <div>
      <ViewConfigBar kind="Chart" views={views} active={i} setActive={setActive} onChange={onChange} mode={report.chartViewsMode ?? 'dropdown'} onMode={m => upd({ chartViewsMode: m })} />
      <ChartTab key={v.id} chartConfig={{ defaultType: v.defaultType, title: v.title, fields: v.fields }} columns={report.column}
        onChange={cfg => onChange(views.map((x, j) => j === i ? { ...x, defaultType: cfg.defaultType, title: cfg.title, fields: cfg.fields ?? x.fields } : x))} />
    </div>
  )
}

function PlaceholderTab({ tab }: { tab: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60%', color: '#9ca3af' }}>
      <div style={{ fontSize: 40, marginBottom: 12, opacity: .3 }}>🚧</div>
      <div style={{ fontSize: 15, fontWeight: 600 }}>{tab}</div>
      <div style={{ fontSize: 13, marginTop: 6 }}>Coming soon</div>
    </div>
  )
}

// ── Shared helpers ────────────────────────────────────────────────────────────
function TopBtn({ icon, label, primary, danger, loading, onClick, disabled, title }: { icon: string; label: string; primary?: boolean; danger?: boolean; loading?: boolean; onClick: () => void; disabled?: boolean; title?: string }) {
  const bg = primary ? '#0747bd' : danger ? '#fff' : '#fff'
  const color = primary ? '#fff' : danger ? '#ca0c45' : '#374151'
  const border = primary ? 'none' : danger ? '1px solid #fca5a5' : '1px solid #e5e7eb'
  return (
    <button onClick={onClick} disabled={loading || disabled} title={title || undefined} style={{ opacity: disabled ? 0.45 : 1, padding: '6px 16px', borderRadius: 7, border, background: bg, color, fontSize: 13, fontWeight: 600, cursor: loading ? 'wait' : disabled ? 'not-allowed' : 'pointer', fontFamily: "'Outfit', sans-serif", display: 'flex', alignItems: 'center', gap: 6, boxShadow: primary ? '0 1px 6px rgba(7,71,189,.25)' : 'none', transition: 'all .12s' }}
      onMouseEnter={e => e.currentTarget.style.background = primary ? '#0636a0' : danger ? '#fff5f5' : '#f9fafb'}
      onMouseLeave={e => e.currentTarget.style.background = bg}
    >
      {loading ? <Spinner light={primary} /> : <span style={{ fontSize: 14 }}>{icon}</span>}
      {label}
    </button>
  )
}

function SectionHeader({ title, count, children }: { title: string; count?: number; children?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#111827' }}>{title}</h3>
        {count !== undefined && <span style={{ background: '#f3f4f6', color: '#6b7280', fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 100 }}>{count}</span>}
      </div>
      {children}
    </div>
  )
}

function AddBtn({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid #0747bd', background: 'rgba(7,71,189,.06)', color: '#0747bd', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit', sans-serif", display: 'flex', alignItems: 'center', gap: 4 }}
      onMouseEnter={e => e.currentTarget.style.background = 'rgba(7,71,189,.12)'}
      onMouseLeave={e => e.currentTarget.style.background = 'rgba(7,71,189,.06)'}
    >+ Add</button>
  )
}

function EmptyState({ icon, msg }: { icon: string; msg: string }) {
  return (
    <div style={{ background: '#fff', borderRadius: 10, border: '1.5px dashed #d1d5db', padding: '52px 24px', textAlign: 'center' }}>
      <div style={{ fontSize: 34, marginBottom: 10, opacity: .25 }}>{icon}</div>
      <div style={{ color: '#9ca3af', fontSize: 13 }}>{msg}</div>
    </div>
  )
}

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 5 }}>
      {required && <span style={{ color: '#ca0c45', marginRight: 3 }}>*</span>}{children}
    </label>
  )
}

function FieldError({ children }: { children: React.ReactNode }) {
  return <div style={{ color: '#ca0c45', fontSize: 11, marginTop: 4 }}>⚠ {children}</div>
}

function CssCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div onClick={() => onChange(!checked)} style={{ width: 16, height: 16, borderRadius: 4, cursor: 'pointer', margin: '0 auto', border: `1.5px solid ${checked ? '#0747bd' : '#d1d5db'}`, background: checked ? '#0747bd' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all .12s' }}>
      {checked && <svg width="9" height="7" viewBox="0 0 9 7" fill="none"><path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    </div>
  )
}

function CssToggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }} onClick={() => onChange(!checked)}>
      <div style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', background: checked ? '#0747bd' : '#d1d5db', transition: 'background .15s', flexShrink: 0 }}>
        <div style={{ position: 'absolute', top: 2, left: checked ? 18 : 2, width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
      </div>
      {label && <span style={{ fontSize: 12, color: '#374151', fontWeight: 500 }}>{label}</span>}
    </div>
  )
}

function CssSelect({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: '1.5px solid #e5e7eb', fontSize: 13, outline: 'none', color: '#111', fontFamily: "'Outfit', sans-serif", background: '#fff', boxSizing: 'border-box', cursor: 'pointer', transition: 'border-color .15s' }}
      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
    >
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

function Spinner({ light }: { light?: boolean }) {
  return <span style={{ display: 'inline-block', width: 12, height: 12, border: `2px solid ${light ? 'rgba(255,255,255,.3)' : '#e5e7eb'}`, borderTopColor: light ? '#fff' : '#0747bd', borderRadius: '50%', animation: 'spin .6s linear infinite' }} />
}

const inputStyle  = (err: boolean): React.CSSProperties => ({ width: '100%', padding: '9px 12px', borderRadius: 7, boxSizing: 'border-box', border: `1.5px solid ${err ? '#ca0c45' : '#e5e7eb'}`, fontSize: 13, outline: 'none', color: '#111', fontFamily: "'Outfit', sans-serif", background: '#fff', transition: 'border-color .15s' })
const inputSm     = (): React.CSSProperties => ({ width: '100%', padding: '7px 10px', borderRadius: 6, border: '1px solid #e5e7eb', fontSize: 12, outline: 'none', color: '#111', fontFamily: "'JetBrains Mono', monospace", background: '#fff', boxSizing: 'border-box' })
const selectSm    = (): React.CSSProperties => ({ width: '100%', padding: '7px 10px', borderRadius: 6, border: '1px solid #e5e7eb', fontSize: 12, outline: 'none', color: '#111', fontFamily: "'Outfit', sans-serif", background: '#fff', boxSizing: 'border-box', cursor: 'pointer' })
const rowCardStyle: React.CSSProperties = { background: '#fff', borderRadius: 8, border: '1px solid #e5e7eb', padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,.04)' }
const delBtnStyle: React.CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 15, padding: '4px 6px', borderRadius: 4 }
const arrowBtn:   React.CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 9, padding: 1, lineHeight: 1 }
const sectionBox: React.CSSProperties = { background: '#fff', borderRadius: 8, border: '1px solid #e5e7eb', padding: '16px 18px' }
const sectionBoxTitle: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.08em', fontFamily: "'JetBrains Mono', monospace", marginBottom: 12 }