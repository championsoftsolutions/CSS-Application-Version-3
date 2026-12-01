import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../../store/auth'
import { getDashboards, saveDashboards, runDashboardQuery, getForms, getReports, getAppProps } from '../../api'
import { downloadPacked, unpackText, pickFileText } from '../../utils/cssPack'
import GridLayout from 'react-grid-layout'
import type { LayoutItem } from 'react-grid-layout'
// @ts-ignore
import 'react-grid-layout/css/styles.css'
import toast from 'react-hot-toast'
import { useEditLock, EditLockBanner } from '../../hooks/useEditLock'

// ── Types ─────────────────────────────────────────────────────────────────────
type ParamType = 'date' | 'select' | 'text' | 'number' | 'expression'
interface DashParam {
  key: string; label: string; type: ParamType; value: string
  options?: string       // comma-separated static options for 'select'
  sql?: string           // SQL that returns rows for 'select' (first col = value, second col = label)
  expression?: string    // JS expression evaluated against app variables for default value
}
type CompType = 'kpi'|'kpis'|'number'|'bar'|'line'|'area'|'donut'|'pie'|'mixed'|'scatter'|'gauge'|'list'|'trend'|'progress'|'heatmap'|'table'|'text'|'tabs'
interface CompConfig {
  prefix?: string; suffix?: string
  format?: 'number'|'lakh'|'lakhs'|'decimal'|'full'|'auto'|'thousands'|'crores'|'accounting'
  commaSeparate?: boolean    // thousands separator
  decimals?: number          // decimal places (0-6)
  titleAlign?: 'left'|'center'|'right'
  subLabelAlign?: 'left'|'center'|'right'
  subLabelBold?: boolean
  deltaLabel?: string
  iconUrl?: string
  iconBg?: string
  iconPosition?: 'left'|'right'|'top'|'none'
  titleFontSize?: number     // card title font size px (default 12)
  valueFontSize?: number     // main value font size px (default 28/36)
  subLabelFontSize?: number  // sub label font size px (default 11)
  color?: string; valuePrefix?: string; columns?: string[]
  showCaption?: boolean    // table: show column headers (default true)
  // Chart Display Options
  showLabels?: boolean      // show data labels on chart
  dualAxis?: boolean         // dual Y-axis for multi-series
  legendPosition?: 'top'|'bottom'|'left'|'right'  // legend position (left/right)
  multiColor?: boolean      // different color per bar/slice
  stacked?: boolean         // stacked bar/area
  showLegend?: boolean      // show legend
  showGrid?: boolean        // show grid lines (default true)
  showTooltip?: boolean     // show tooltip on hover (default true)
  // KPI extended props
  cardBg?: string          // card background color
  valueColor?: string      // main value text color
  prefixColor?: string     // prefix text color
  suffixColor?: string     // suffix text color
  subLabelColor?: string   // delta/sub label text color
  titleColor?: string      // component title text color
  titleBold?: boolean       // bold title
  hideDelta?: boolean      // hide the delta ▲▼ badge
  hideSubLabel?: boolean   // hide the sub-label text
  hidden?: boolean         // hide the entire component
  sparkline?: boolean      // show mini sparkline chart at bottom of KPI card
  sparklineColor?: string  // sparkline line color
  accentBorder?: boolean   // show left accent border
  accentColor?: string     // left border color (default: app primary)
  // List/Progress label & value styling
  labelBold?: boolean; labelColor?: string; labelSize?: number
  valueBold?: boolean; valueColor2?: string; valueSize?: number
  labelPosition?: 'inside' | 'outside' | 'default'  // pie/donut label position
  staticHtml?: string      // static HTML content for text type (overrides SQL)
  // Tabs type
  tabItems?: { label: string; compType: CompType; sql: string; staticHtml: string; config: CompConfig }[]
  _editorTab?: number      // editor-only: active tab index (not saved to viewer)
  autoRefresh?: boolean    // auto-refresh this component on an interval
  refreshInterval?: number // refresh interval in minutes (default 5)
  // KPI Cards (type 'kpis') — one SQL, many cards
  kpisMode?: 'auto'|'row'|'column'   // row = a card per record · column = a card per column of the first record
  kpisPerRow?: number                // fixed cards per row (0 / empty = fit as many as the width allows)
  kpisMinWidth?: number              // smallest card width in px when fitting automatically (default 150)
  kpisGap?: number                   // gap between the cards in px (default 10)
  kpisLabelCol?: string              // row mode: column holding the card title
  kpisValueCol?: string              // row mode: column holding the value
  kpisSubCol?: string                // row mode: column holding the sub label
  kpisDeltaCol?: string              // row mode: column holding the % delta
  kpisColorCol?: string              // row mode: column holding a colour for the card
  kpisSkipCols?: string              // column mode: columns to leave out, comma separated
  kpisTitlePos?: string; kpisTitleAlign?: string; kpisTitleCase?: string; kpisTitleSpacing?: number; kpisTitleItalic?: boolean; kpisTitleBg?: string
  kpisAction?: string
  kpisLayout?: string; kpisLines?: { label?: string; valueCol?: string; pctCol?: string; decimals?: number }[]; kpisHeaderArrow?: boolean; kpisBadgeBg?: string
  kpisSubFormat?: boolean; kpisDeltaInvert?: boolean
  kpisBorderPos?: string; kpisBorderColor?: string; kpisBorderWidth?: number
  kpisRules?: { col?: string; op?: string; val?: string; val2?: string; bg?: string; color?: string; titleColor?: string; borderColor?: string; borderPos?: string; more?: { col?: string; op?: string; val?: string; val2?: string }[]; join?: string }[]
  kpisMultiColor?: boolean           // give each card its own colour from the palette
  // Link & Actions
  linkType?: 'Screen'|'Report'|''    // card-level click link type
  linkName?: string                   // form/report name to open
  linkParam?: string                  // SQL column name to use as param value
  linkPopup?: boolean                 // open card link in popup
  actions?: ActionItem[]             // bottom action buttons
  relations?: CompRelation[]         // component-to-component drill-down relations
}
interface ActionItem {
  id: string
  caption: string
  linkType: 'Screen'|'Report'|''
  linkName: string
  linkParam: string   // SQL column name whose value is passed as param
  popup: boolean      // open in popup dialog or new tab
}
interface CompRelation {
  id: string
  targetId: string    // component ID to re-run when this component row is clicked
  paramMap: string    // comma-separated: sourceCol→targetParam  e.g. "item→style,brname→brname"
  drilldown?: boolean // when true, target card shows drilldown header + Reset button
}
interface Component {
  id: string; type: CompType; title: string; span: number
  sql: string; config: CompConfig
  data?: any; loading?: boolean; error?: string
  drillLabel?: string  // set when drilldown=true: shows Reset button with this label
  x?: number; y?: number; w?: number; h?: number  // grid position
}
interface DashRow {
  id: string; components: Component[]; minHeight?: number
}
interface DashContainer {
  id: string
  title?: string
  titleColor?: string; titleBg?: string; titleSize?: number; titleBold?: boolean
  background?: string; padding?: number; gap?: number
  borderRadius?: number; border?: string; boxShadow?: string
  components: Component[]   // components inside this container
  x?: number; y?: number; w?: number; h?: number
}
interface Dashboard {
  id: string; name: string; color: string
  params: DashParam[]
  useCache?: boolean        // if true: cache component data; if false: always re-query
  rows?: DashRow[]          // legacy row-based layout
  containers?: DashContainer[]  // NEW: grid-layout containers
  components?: Component[]  // flat list — derived from rows, kept for backward compat
  gridCols?: number         // grid columns (default 12)
  gridRowHeight?: number    // grid row height px (default 50)
  gridGap?: number          // grid gap px (default 8)
  fitScreen?: boolean       // css-app: rows share the screen height (no vertical scroll)
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const uid = () => Math.random().toString(36).slice(2, 9)

// Normalise: ensure dashboard always has rows[] (migrate old flat components[])
function normaliseDash(d: any): Dashboard {
  if (d.rows?.length) {
    // Already has rows — derive flat components for backward compat
    const components = d.rows.flatMap((r: DashRow) => r.components)
    return { ...d, components, rows: d.rows }
  }
  // Old format — wrap all components in a single row
  const comps: Component[] = d.components ?? []
  if (!comps.length) return { ...d, rows: [{ id: uid(), components: [] }], components: [] }
  // Group by spans: start new row when cumulative span > 12
  const rows: DashRow[] = []
  let cur: Component[] = []; let sum = 0
  comps.forEach((c: Component) => {
    if (sum + c.span > 12 && cur.length) { rows.push({ id: uid(), components: cur }); cur = []; sum = 0 }
    cur.push(c); sum += c.span
  })
  if (cur.length) rows.push({ id: uid(), components: cur })
  return { ...d, rows, components: comps }
}
const COLORS = ['#0747bd','#1D9E75','#D85A30','#D4537E','#7F77DD','#BA7517','#639922','#E24B4A']

const fmtNum = (v: any, cfg: CompConfig): string => {
  const n = parseFloat(String(v ?? 0)) || 0
  const dec = cfg.decimals ?? (cfg.format === 'decimal' ? 1 : 0)
  const comma = cfg.commaSeparate !== false  // default true
  const fmt = (x: number, d: number) => comma ? x.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }) : x.toFixed(d)
  if (cfg.format === 'lakh' || cfg.format === 'lakhs') {
    const l = n / 100000; return l >= 1 ? fmt(l, Math.max(dec, 2)) + 'L' : fmt(n, dec)
  }
  if (cfg.format === 'crores') {
    const cr = n / 10000000; return cr >= 1 ? fmt(cr, Math.max(dec, 2)) + 'Cr' : fmt(n, dec)
  }
  if (cfg.format === 'thousands') {
    const k = n / 1000; return k >= 1 ? fmt(k, Math.max(dec, 1)) + 'K' : fmt(n, dec)
  }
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

// Oracle-compatible SQL rules applied throughout DEFAULT_DASHBOARDS:
//   1. Every SELECT literal must have FROM DUAL; every UNION branch needs FROM DUAL too.
//   2. Reserved words cannot be unquoted aliases:
//      value → val, desc → descr, max → max_val, row → rw, col → cl
//   3. No non-ASCII characters (₹, emojis) in SQL string literals —
//      Oracle NLS_CHARACTERSET may not support them; use ASCII equivalents.
//   4. data: {} pre-fills the card so it renders instantly before the query runs.
const DEFAULT_DASHBOARDS: Dashboard[] = [{
  id: 'd1', name: 'Overview', color: '#0747bd',
  params: [
    { key: 'start_date', label: 'From', type: 'date', value: new Date().getFullYear() + '-01-01' },
    { key: 'end_date',   label: 'To',   type: 'date', value: new Date().toISOString().slice(0,10) },
  ],
  components: [
    // ── Row 1: KPI Cards ──────────────────────────────────────────────────────
    { id: 'c1', type: 'kpi', title: 'Total Revenue', span: 3,
      // val (not value — reserved), descr (not desc — reserved), prefix ASCII Rs.
      sql: "SELECT 1245000 AS val, 12.5 AS delta, 'vs last month' AS descr, 'Rs.' AS prefix FROM DUAL",
      config: { format: 'lakh', deltaLabel: 'vs last month' },
      data: { value: 1245000, delta: 12.5, desc: 'vs last month', prefix: 'Rs.' } },
    { id: 'c2', type: 'kpi', title: 'Orders', span: 3,
      sql: "SELECT 342 AS val, -3.2 AS delta, 'this month' AS descr FROM DUAL",
      config: { format: 'number', deltaLabel: 'this month' },
      data: { value: 342, delta: -3.2, desc: 'this month' } },
    { id: 'c3', type: 'number', title: 'Active Users', span: 3,
      sql: "SELECT 1892 AS val, 'online now' AS label FROM DUAL",
      config: { color: '#1D9E75' },
      data: { value: 1892, label: 'online now' } },
    { id: 'c4', type: 'gauge', title: 'Target Achievement', span: 3,
      // max → max_val (MAX is an aggregate function — reserved as alias)
      sql: "SELECT 78 AS val, 100 AS max_val, '78% of goal' AS label FROM DUAL",
      config: { color: '#0747bd' },
      data: { value: 78, max: 100, label: '78% of goal' } },
    // ── Row 2: Bar + Line ─────────────────────────────────────────────────────
    { id: 'c5', type: 'bar', title: 'Monthly Sales (Bar)', span: 4,
      // Every UNION branch needs FROM DUAL; val not value
      sql: "SELECT 'Jan' AS label,120 AS val FROM DUAL UNION ALL SELECT 'Feb',95 FROM DUAL UNION ALL SELECT 'Mar',140 FROM DUAL UNION ALL SELECT 'Apr',110 FROM DUAL UNION ALL SELECT 'May',160 FROM DUAL UNION ALL SELECT 'Jun',130 FROM DUAL",
      config: { color: '#0747bd' },
      data: { labels: ['Jan','Feb','Mar','Apr','May','Jun'], values: [120,95,140,110,160,130] } },
    { id: 'c6', type: 'line', title: 'Revenue Trend (Line)', span: 4,
      sql: "SELECT 'Jan' AS label,80 AS val FROM DUAL UNION ALL SELECT 'Feb',110 FROM DUAL UNION ALL SELECT 'Mar',95 FROM DUAL UNION ALL SELECT 'Apr',130 FROM DUAL UNION ALL SELECT 'May',145 FROM DUAL UNION ALL SELECT 'Jun',120 FROM DUAL",
      config: { color: '#1D9E75' },
      data: { labels: ['Jan','Feb','Mar','Apr','May','Jun'], values: [80,110,95,130,145,120] } },
    { id: 'c7', type: 'area', title: 'Units Shipped (Area)', span: 4,
      sql: "SELECT 'Jan' AS label,200 AS val FROM DUAL UNION ALL SELECT 'Feb',180 FROM DUAL UNION ALL SELECT 'Mar',220 FROM DUAL UNION ALL SELECT 'Apr',195 FROM DUAL UNION ALL SELECT 'May',240 FROM DUAL UNION ALL SELECT 'Jun',210 FROM DUAL",
      config: { color: '#7F77DD' },
      data: { labels: ['Jan','Feb','Mar','Apr','May','Jun'], values: [200,180,220,195,240,210] } },
    // ── Row 3: Donut + Pie + Mixed ────────────────────────────────────────────
    { id: 'c8', type: 'donut', title: 'Sales by Region (Donut)', span: 4,
      sql: "SELECT 'North' AS label,35 AS val FROM DUAL UNION ALL SELECT 'South',28 FROM DUAL UNION ALL SELECT 'East',22 FROM DUAL UNION ALL SELECT 'West',15 FROM DUAL",
      config: {},
      data: { labels: ['North','South','East','West'], values: [35,28,22,15] } },
    { id: 'c9', type: 'pie', title: 'Order Status (Pie)', span: 4,
      sql: "SELECT 'Delivered' AS label,60 AS val FROM DUAL UNION ALL SELECT 'In Transit',25 FROM DUAL UNION ALL SELECT 'Pending',10 FROM DUAL UNION ALL SELECT 'Cancelled',5 FROM DUAL",
      config: {},
      data: { labels: ['Delivered','In Transit','Pending','Cancelled'], values: [60,25,10,5] } },
    { id: 'c10', type: 'mixed', title: 'Revenue vs Units (Bar+Line)', span: 4,
      sql: "SELECT 'Q1' AS label,450 AS bar_val,320 AS line_val FROM DUAL UNION ALL SELECT 'Q2',520,380 FROM DUAL UNION ALL SELECT 'Q3',480,350 FROM DUAL UNION ALL SELECT 'Q4',610,420 FROM DUAL",
      config: { color: '#0747bd' },
      data: { labels: ['Q1','Q2','Q3','Q4'], bars: [450,520,480,610], lines: [320,380,350,420] } },
    // ── Row 4: Scatter + Trend + Progress ────────────────────────────────────
    { id: 'c11', type: 'scatter', title: 'Price vs Qty (Scatter)', span: 4,
      sql: "SELECT 10 AS x,25 AS y,'A' AS label FROM DUAL UNION ALL SELECT 20,40,'B' FROM DUAL UNION ALL SELECT 35,30,'C' FROM DUAL UNION ALL SELECT 50,55,'D' FROM DUAL UNION ALL SELECT 65,45,'E' FROM DUAL",
      config: { color: '#D85A30' },
      data: [{ x:10,y:25,label:'A' },{ x:20,y:40,label:'B' },{ x:35,y:30,label:'C' },{ x:50,y:55,label:'D' },{ x:65,y:45,label:'E' }] },
    { id: 'c12', type: 'trend', title: 'Top Products (Trend)', span: 4,
      sql: "SELECT 'Product A' AS label,9533 AS val FROM DUAL UNION ALL SELECT 'Product B',2962 FROM DUAL UNION ALL SELECT 'Product C',2654 FROM DUAL UNION ALL SELECT 'Product D',1697 FROM DUAL UNION ALL SELECT 'Product E',1327 FROM DUAL",
      config: { color: '#E91E8C' },
      data: [{ label:'Product A',val:9533 },{ label:'Product B',val:2962 },{ label:'Product C',val:2654 },{ label:'Product D',val:1697 },{ label:'Product E',val:1327 }] },
    { id: 'c13', type: 'progress', title: 'Department Targets (Progress)', span: 4,
      sql: "SELECT 'Sales' AS label,85 AS val FROM DUAL UNION ALL SELECT 'Marketing',62 FROM DUAL UNION ALL SELECT 'Operations',91 FROM DUAL UNION ALL SELECT 'Finance',74 FROM DUAL",
      config: { color: '#0747bd' },
      data: [{ label:'Sales',val:'85',pct:85 },{ label:'Marketing',val:'62',pct:62 },{ label:'Operations',val:'91',pct:91 },{ label:'Finance',val:'74',pct:74 }] },
    // ── Row 5: Heatmap + List + Table ────────────────────────────────────────
    { id: 'c14', type: 'heatmap', title: 'Sales Heatmap', span: 4,
      // row → rw, col → cl (ROW and COL are reserved in Oracle 12c+)
      sql: "SELECT 'Mon' AS rw,'AM' AS cl,42 AS val FROM DUAL UNION ALL SELECT 'Mon','PM',68 FROM DUAL UNION ALL SELECT 'Tue','AM',55 FROM DUAL UNION ALL SELECT 'Tue','PM',73 FROM DUAL UNION ALL SELECT 'Wed','AM',38 FROM DUAL UNION ALL SELECT 'Wed','PM',81 FROM DUAL",
      config: { color: '#0747bd' },
      data: [{ row:'Mon',col:'AM',val:42 },{ row:'Mon',col:'PM',val:68 },{ row:'Tue',col:'AM',val:55 },{ row:'Tue',col:'PM',val:73 },{ row:'Wed',col:'AM',val:38 },{ row:'Wed',col:'PM',val:81 }] },
    { id: 'c15', type: 'list', title: 'Top Customers (List)', span: 4,
      // No Rs. symbol (non-ASCII); val not value
      sql: "SELECT 'Acme Corp' AS name,'2.4L' AS val,'Active' AS status FROM DUAL UNION ALL SELECT 'Globex','1.8L','Active' FROM DUAL UNION ALL SELECT 'Initech','1.2L','Hold' FROM DUAL UNION ALL SELECT 'Umbrella','0.9L','Active' FROM DUAL",
      config: {},
      data: [{ name:'Acme Corp',value:'2.4L',badge:'Active',btype:'green' },{ name:'Globex',value:'1.8L',badge:'Active',btype:'green' },{ name:'Initech',value:'1.2L',badge:'Hold',btype:'amber' },{ name:'Umbrella',value:'0.9L',badge:'Active',btype:'green' }] },
    { id: 'c16', type: 'table', title: 'Recent Orders (Table)', span: 4,
      // No Rs. symbol (non-ASCII)
      sql: "SELECT 'ORD-001' AS order_id,'Acme' AS customer,'12,500' AS amount,'Delivered' AS status FROM DUAL UNION ALL SELECT 'ORD-002','Globex','8,200','In Transit' FROM DUAL UNION ALL SELECT 'ORD-003','Initech','5,600','Pending' FROM DUAL",
      config: {},
      data: { headers: ['order_id','customer','amount','status'], rows: [['ORD-001','Acme','12,500','Delivered'],['ORD-002','Globex','8,200','In Transit'],['ORD-003','Initech','5,600','Pending']], rawRows: [] } },
    // ── Row 6: Text ───────────────────────────────────────────────────────────
    { id: 'c17', type: 'text', title: 'Dashboard Notes (Text/HTML)', span: 12,
      // No emoji (non-ASCII) in SQL literal; use staticHtml instead for rich content
      sql: "SELECT '<b>Dashboard Overview</b><br/>This is a Text/HTML component. SQL returns HTML content rendered directly in the card.' AS content FROM DUAL",
      config: {},
      data: { content: '<div style="font-size:13px;line-height:1.8;color:#374151"><b>&#128202; Dashboard Overview</b><br/>This is a <b>Text/HTML</b> component — SQL returns HTML which renders directly in the card. Use for notices, instructions, or rich text.</div>' } },
  ]
}]

// ── App variables for the designer preview ────────────────────────────────────
// The viewer binds :login_company and the like from the logged-in session's app variables;
// the designer has no session, so it works them out from App Settings → parameters (static
// values, and Query values run in order) and binds them the same way.
const designerAppVars = { current: {} as Record<string, any> }
// set by DashboardPage on every render — lets the Tabs preview turn rows into widget data
let designerParseCompData: ((type: any, rows: any[]) => any) | null = null

function withAppVars(sql: string, params: Record<string, any> | undefined): Record<string, any> {
  const out: Record<string, any> = { ...(params ?? {}) }
  const vars = designerAppVars.current
  for (const m of String(sql || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    const k = m[1]
    if ((out[k] === undefined || out[k] === null || out[k] === '') && vars[k] !== undefined && vars[k] !== null) out[k] = vars[k]
  }
  return out
}
/** strip what a run adds (results, errors, drill state) — the saved dashboard is only its definition */
const stripComp = ({ data, loading, error, drillLabel, truncated, ...c }: any) => c

// ── Main Component ────────────────────────────────────────────────────────────
export function DashboardPage() {
  const { app } = useAuthStore()
  // Dashboards are saved all together, so the whole Dashboards screen is locked for one editor
  const editLock = useEditLock('dashboard', 'all')
  const editLockRef = useRef(editLock); editLockRef.current = editLock
  const [dashboards, setDashboards] = useState<Dashboard[]>(DEFAULT_DASHBOARDS.map(normaliseDash))
  const dashboardsRef = useRef<Dashboard[]>(dashboards); dashboardsRef.current = dashboards   // latest, for timers
  const loadOkRef = useRef(false)          // false until this app's dashboards really loaded
  const saveChainRef = useRef<Promise<any>>(Promise.resolve())   // one save at a time
  const { user } = useAuthStore() as any
  // app variables for previews
  useEffect(() => {
    designerAppVars.current = {}
    if (!app) return
    let dead = false
    ;(async () => {
      try {
        const r = await getAppProps(app)
        const props = r.data?.data ?? r.data ?? {}
        const list: any[] = props?.parameters ?? props?.appProperties?.parameters ?? []
        const vars: Record<string, any> = { username: user?.username ?? '' }
        for (const pv of list) {
          if (!pv?.name) continue
          const vt = String(pv.valueType ?? '').toLowerCase()
          if (vt === 'query' && String(pv.value ?? '').trim()) {
            const sql = String(pv.value).replace(/\{username\}/g, String(user?.username ?? ''))
            const q = await runDashboardQuery(app, sql, withVars(sql, vars)).catch(() => null)
            const row = q?.data?.rows?.[0]
            if (row) vars[pv.name] = row[Object.keys(row)[0]]
          } else if (pv.value !== undefined && pv.value !== null && pv.value !== '') vars[pv.name] = pv.value
        }
        if (!dead) { designerAppVars.current = vars; window.dispatchEvent(new Event('css:dashAppVars')) }
      } catch { /* preview without app variables */ }
    })()
    function withVars(sql: string, vars: Record<string, any>) {
      const out: Record<string, any> = {}
      for (const m of sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) if (vars[m[1]] !== undefined) out[m[1]] = vars[m[1]]
      return out
    }
    return () => { dead = true }
  }, [app, user?.username])
  const [activeId, setActiveId]     = useState<string>('d1')
  const [modal, setModal]           = useState<null|'addDash'|'dashSettings'|'addComp'|'editComp'|'sqlView'|'addContainer'|'editContainer'>(null)
  const [layoutEdit, setLayoutEdit] = useState(false)
  const [editingContainer, setEditingContainer] = useState<DashContainer|null>(null)
  const [targetContainerId, setTargetContainerId] = useState<string|null>(null)
  const containerWidth = 1200  // fixed design width for GridLayout
  const liveLayoutRef = useRef<LayoutItem[]>([])
  const [targetRowId, setTargetRowId] = useState<string|null>(null)
  const [editTarget, setEditTarget] = useState<string|null>(null)
  const [dirty, setDirty]           = useState(false)
  const chartRefs = useRef<Record<string, any>>({})

  const activeDash = dashboards.find(d => d.id === activeId) ?? dashboards[0]

  // ── Load / Save ─────────────────────────────────────────────────────────────
  const OVERVIEW_ID = 'd1'
  const isOverview = activeDash?.id === OVERVIEW_ID

  useEffect(() => {
    // a new app starts clean — the previous app's dashboards must not stay (and be saved into it)
    loadOkRef.current = false
    setDashboards(DEFAULT_DASHBOARDS.map(normaliseDash)); setActiveId(OVERVIEW_ID); setDirty(false)
    if (!app) return
    getDashboards(app).then(r => {
      if (r.data?.status === false) throw new Error(r.data?.message || 'load failed')
      loadOkRef.current = true
      const data: Dashboard[] = r.data?.data
      if (data && data.length) {
        // Always keep Overview as first tab — never from DB
        const withoutOverview = data.filter((d: Dashboard) => d.id !== OVERVIEW_ID && (d as any).kind !== 'trace')
        setDashboards([...DEFAULT_DASHBOARDS.map(normaliseDash), ...withoutOverview])
        setActiveId(withoutOverview[0]?.id ?? OVERVIEW_ID)
      }
    }).catch((e: any) => toast.error(`Dashboards could not be loaded — saving is off until a reload: ${e?.response?.data?.message || e?.message || ''}`))
  }, [app])

  const persist = useCallback((dbs: Dashboard[]) => {
    if (!app) return
    if (editLockRef.current.readOnly) { toast.error(`${editLockRef.current.message} — not saved`); return }
    // the save replaces every stored dashboard — never after a failed load (it would wipe them)
    if (!loadOkRef.current) { toast.error('Dashboards were not loaded — not saved (reload the page)'); return }
    // Never save the Overview dashboard — it's always built-in; never save run results
    const toSave = dbs.filter(d => d.id !== OVERVIEW_ID).map(stripRuntime)
    // Trace definitions live in the same list but are edited in the Trace tab — keep them untouched.
    // If they cannot be read, do NOT save: a [] here would delete them.
    saveChainRef.current = saveChainRef.current.catch(() => {}).then(() =>
      getDashboards(app).then(r => {
        if (r.data?.status === false) throw new Error(r.data?.message || 'could not read trace definitions')
        return (r.data?.data ?? []).filter((d: any) => d.kind === 'trace')
      })
      .then((traces: any[]) => saveDashboards(app, [...toSave.filter((d: any) => d.kind !== 'trace'), ...traces]))
      .then((res: any) => {
        if (res?.data?.status === false) throw new Error(res.data.message || 'Save failed')
        setDirty(false); toast.success('Saved')
      })
      .catch((e: any) => toast.error(`Save failed: ${e?.response?.data?.message || e?.message || ''}`)))
  }, [app])

  const update = (dbs: Dashboard[]) => { setDashboards(dbs); setDirty(true) }

  // ── Export / Import (.cssdash — encoded, an edited file is refused) ─────────
  function stripRuntime(d: Dashboard) { return JSON.parse(JSON.stringify({
    ...d,
    components: (d.components ?? []).map(stripComp),
    rows: (d.rows ?? []).map(r => ({ ...r, components: ((r as any).components ?? []).map(stripComp) })),
    containers: ((d as any).containers ?? []).map((ct: any) => ({ ...ct, components: (ct.components ?? []).map(stripComp) })),
  })) }
  const exportDashboards = (list: Dashboard[], file: string) => {
    const items = list.filter(d => d.id !== OVERVIEW_ID)
    if (!items.length) { toast.error('Nothing to export (Overview is built-in)'); return }
    downloadPacked('CSSDASH1', { type: 'css-dashboards', version: 1, exportedAt: new Date().toISOString(), dashboards: items.map(stripRuntime) }, file)
  }
  const importDashboards = async () => {
    if (editLockRef.current.readOnly) { toast.error(editLockRef.current.message); return }
    const text = await pickFileText('.cssdash'); if (!text) return
    let json: any
    try { json = await unpackText(text, 'CSSDASH1', 'dashboard export (.cssdash)') } catch (e: any) { toast.error(e?.message || 'Not a dashboard export'); return }
    const items: any[] = (Array.isArray(json?.dashboards) ? json.dashboards : []).filter((d: any) => d && d.name && d.id !== OVERVIEW_ID)
    if (!items.length) { toast.error('No dashboard found in the file'); return }
    // same NAME → replaced (keeps its id); otherwise added as a new dashboard
    const byName = new Map(dashboards.filter(d => d.id !== OVERVIEW_ID).map(d => [String(d.name).trim().toLowerCase(), d]))
    const clash = items.filter(it => byName.has(String(it.name).trim().toLowerCase())).map(it => it.name)
    if (clash.length && !window.confirm(`These dashboards already exist and will be REPLACED:\n\n${clash.join(', ')}\n\nContinue?`)) return
    let next = [...dashboards]; let lastId = ''
    items.forEach(it => {
      const ex = byName.get(String(it.name).trim().toLowerCase())
      if (ex) { next = next.map(d => d.id === ex.id ? normaliseDash({ ...it, id: ex.id }) : d); lastId = ex.id }
      else { const nd = normaliseDash({ ...it, id: uid() }); next.push(nd); lastId = nd.id }
    })
    setDashboards(next); persist(next); if (lastId) setActiveId(lastId)
    toast.success(`Imported ${items.length} dashboard${items.length === 1 ? '' : 's'}`)
  }

  // ── Run a single component ───────────────────────────────────────────────────
  const runComp = useCallback(async (dash: Dashboard, compId: string) => {
    if (!app) return
    const paramValues: Record<string, any> = {}
    dash.params.forEach(p => { paramValues[p.key] = p.value })
    const comp = [...(dash.components ?? []), ...((dash as any).containers ?? []).flatMap((ct: any) => ct.components ?? [])].find((c: Component) => c.id === compId)
    if (!comp) return
    try {
      // Skip query if staticHtml is set or sql is empty
      if (comp.config?.staticHtml || !comp.sql?.trim()) {
        setDashboards(prev => prev.map(d => {
          if (d.id !== dash.id) return d
          const updated = (cc: Component) => cc.id === compId ? { ...cc, loading: false, error: undefined } : cc
          return { ...d, components: (d.components ?? []).map(updated), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(updated) })) }
        }))
        return
      }
      const r = await runDashboardQuery(app, comp.sql, withAppVars(comp.sql, paramValues))
      const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
      const rows: any[] = r.data?.rows ?? []
      setDashboards(prev => prev.map(d => {
        if (d.id !== dash.id) return d
        const updated = (c: Component) => c.id === compId ? { ...c, loading: false, error: errMsg || undefined, data: errMsg ? undefined : parseCompData(comp.type, rows) } : c
        return { ...d, components: (d.components ?? []).map(updated), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(updated) })),
          containers: ((d as any).containers ?? []).map((ct: any) => ({ ...ct, components: (ct.components ?? []).map(updated) })) }
      }))
    } catch (e: any) {
      setDashboards(prev => prev.map(d => {
        if (d.id !== dash.id) return d
        const updated = (c: Component) => c.id === compId ? { ...c, loading: false, error: e.message } : c
        return { ...d, components: (d.components ?? []).map(updated), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(updated) })) }
      }))
    }
  }, [app])

  // ── Run all components ───────────────────────────────────────────────────────
  // ── Row + component helpers using rows[] ─────────────────────────────────────
  const updateRows = (dashId: string, rows: DashRow[]) => {
    update(dashboards.map(d => d.id === dashId
      ? { ...d, rows, components: rows.flatMap(r => r.components) }
      : d))
  }
  const addRow = (dashId: string, rowId: string = uid()) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return rowId
    updateRows(dashId, [...(dash.rows ?? []), { id: rowId, components: [] }])
    return rowId
  }
  const deleteRow = (dashId: string, rowId: string) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).filter(r => r.id !== rowId))
  }
  // ── Container CRUD ─────────────────────────────────────────────────────────
  const addContainer = (dashId: string) => {
    const containers = dashboards.find(d => d.id === dashId)?.containers ?? []
    const cols = activeDash?.gridCols ?? 12
    const w = Math.round(cols / 3)
    const occupied = containers.map(c => ({ x: c.x ?? 0, y: c.y ?? 0, w: c.w ?? w }))
    // Place new container at next available x position, y=0
    let nx = 0, ny = 0
    for (let i = 0; i < 100; i++) {
      nx = (i * w) % cols
      ny = Math.floor((i * w) / cols) * 6
      const clash = occupied.some(o => nx < o.x + o.w && nx + w > o.x && ny < o.y + 6 && ny + 6 > o.y)
      if (!clash) break
    }
    const newC: DashContainer = {
      id: uid(), title: 'Container', components: [],
      x: nx, y: ny, w: w, h: 6,
      background: '#fff', borderRadius: 8, padding: 12, gap: 8,
      border: '1px solid #e5e7eb', boxShadow: '0 1px 4px rgba(0,0,0,.08)',
    }
    setDashboards(prev => prev.map(d => d.id === dashId
      ? { ...d, containers: [...(d.containers ?? []), newC] }
      : d
    ))
    setDirty(true)
  }

  const deleteContainer = (dashId: string, ctId: string) => {
    setDashboards(prev => prev.map(d => d.id === dashId
      ? { ...d, containers: (d.containers ?? []).filter((c: DashContainer) => c.id !== ctId) }
      : d
    ))
    setDirty(true)
  }

  const updateContainer = (dashId: string, ct: DashContainer) => {
    setDashboards(prev => prev.map(d => d.id === dashId
      ? { ...d, containers: (d.containers ?? []).map((c: DashContainer) => c.id === ct.id ? ct : c) }
      : d
    ))
    setDirty(true)
  }

  const addCompToContainer = (dashId: string, ctId: string, comp: Component) => {
    setDashboards(prev => prev.map(d => d.id === dashId
      ? { ...d, containers: (d.containers ?? []).map((c: DashContainer) =>
          c.id === ctId ? { ...c, components: [...c.components, comp] } : c
        )}
      : d
    ))
    setDirty(true)
  }

  const updateContainerLayout = (dashId: string, layout: readonly LayoutItem[]) => {
    setDashboards(prev => prev.map(d => {
      if (d.id !== dashId) return d
      const newContainers = (d.containers ?? []).map((ct: DashContainer) => {
        const l = layout.find(ll => ll.i === ct.id)
        return l ? { ...ct, x: l.x, y: l.y, w: l.w, h: l.h } : ct
      })
      return { ...d, containers: newContainers }
    }))
    setDirty(true)
  }

  const addCompToRow = (dashId: string, rowId: string, comp: Component) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).map(r => r.id === rowId ? { ...r, components: [...r.components, comp] } : r))
  }
  const updateCompInRow = (dashId: string, comp: Component) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    // a component in a container lives in containers[].components, not in rows
    const inContainer = ((dash as any).containers ?? []).some((ct: any) => (ct.components ?? []).some((c: Component) => c.id === comp.id))
    if (inContainer) {
      update(dashboards.map(d => d.id === dashId ? { ...d,
        containers: ((d as any).containers ?? []).map((ct: any) => ({ ...ct, components: (ct.components ?? []).map((c: Component) => c.id === comp.id ? comp : c) })) } as any : d))
      return
    }
    updateRows(dashId, (dash.rows ?? []).map(r => ({ ...r, components: r.components.map(c => c.id === comp.id ? comp : c) })))
  }
  const deleteCompFromRow = (dashId: string, compId: string) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).map(r => ({ ...r, components: r.components.filter(c => c.id !== compId) })))
  }

  const moveComp = (dashId: string, compId: string, fromRowId: string, toRowId: string, beforeCompId?: string) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    // Remove from source row
    let moved: Component | undefined
    const rows = (dash.rows ?? []).map(r => {
      if (r.id !== fromRowId) return r
      const idx = r.components.findIndex(c => c.id === compId)
      if (idx === -1) return r
      moved = r.components[idx]
      return { ...r, components: r.components.filter(c => c.id !== compId) }
    })
    if (!moved) return
    const comp = moved
    // Insert into target row before beforeCompId (or at end)
    const newRows = rows.map(r => {
      if (r.id !== toRowId) return r
      const comps = [...r.components]
      const insertIdx = beforeCompId ? comps.findIndex(c => c.id === beforeCompId) : -1
      if (insertIdx === -1) comps.push(comp)
      else comps.splice(insertIdx, 0, comp)
      return { ...r, components: comps }
    })
    updateRows(dashId, newRows)
  }

  const setRowHeight = (dashId: string, rowId: string, minHeight: number) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).map(r => r.id === rowId ? { ...r, minHeight } : r))
  }

  const runAll = useCallback(async (dash: Dashboard) => {
    if (!app) return
    const paramValues: Record<string, any> = {}
    dash.params.forEach(p => { paramValues[p.key] = p.value })

    // container widgets too (they live only in containers[].components)
    const all = [...(dash.components ?? []), ...((dash as any).containers ?? []).flatMap((ct: any) => ct.components ?? [])
      .filter((c: Component) => !(dash.components ?? []).some(x => x.id === c.id))]
    const newComps = await Promise.all(all.map(async (comp: Component) => {
      try {
        // Skip query if staticHtml is set or sql is empty
        if (comp.config?.staticHtml || !comp.sql?.trim())
          return { ...comp, loading: false, error: undefined }
        const r = await runDashboardQuery(app, comp.sql, withAppVars(comp.sql, paramValues))
        const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
        const rows: any[] = r.data?.rows ?? []
        return { ...comp, loading: false, error: errMsg || undefined, data: errMsg ? undefined : parseCompData(comp.type, rows) }
      } catch (e: any) {
        return { ...comp, loading: false, error: e.message }
      }
    }))
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      // Merge only the RESULTS into the current components: the run started from an older
      // snapshot, so replacing whole components reverted edits made while it ran
      const res = new Map(newComps.map((c: any) => [c.id, c]))
      const merge = (c: Component) => { const x: any = res.get(c.id); return x ? { ...c, loading: false, error: x.error, data: x.data } : c }
      return { ...d, components: (d.components ?? []).map(merge), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(merge) })),
        containers: ((d as any).containers ?? []).map((ct: any) => ({ ...ct, components: (ct.components ?? []).map(merge) })) }
    }))
  }, [app])

  useEffect(() => {
    if (activeDash) runAll(activeDash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // ── Per-component auto-refresh intervals ──────────────────────────────────
  useEffect(() => {
    if (!activeDash) return
    const timers: ReturnType<typeof setInterval>[] = [];
    ;(activeDash.components ?? []).forEach((comp: Component) => {
      if (!comp.config.autoRefresh) return
      const mins = Math.max(0.5, comp.config.refreshInterval ?? 5)
      const id = setInterval(() => {
        // the dashboard as it is now (params / SQL edited since the timer was set)
        const dash = dashboardsRef.current.find(d => d.id === activeDash.id)
        if (dash) runComp(dash, comp.id)
      }, mins * 60 * 1000)
      timers.push(id)
    })
    return () => timers.forEach(clearInterval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, (activeDash?.components ?? []).map(c => `${c.id}:${c.config.autoRefresh}:${c.config.refreshInterval}`).join(',')])

  // ── Parse server rows into component data format ─────────────────────────────
  designerParseCompData = (t: any, rows: any[]) => parseCompData(t, rows)
  function parseCompData(type: CompType, rows: any[]): any {
    if (!rows.length) {
      if (['list','trend','progress','scatter','heatmap'].includes(type)) return []
      if (type === 'table')    return { rows: [], headers: [], rawRows: [] }
      if (type === 'gauge')    return { value: 0, max: 100, label: '' }
      if (type === 'number')   return { value: 0, label: '' }
      if (type === 'text')     return { content: '' }
      if ((type as string) === 'tabs') return { content: '' }
      if (type === 'mixed')    return { labels: [], bars: [], lines: [] }
      if ((type as string) === 'kpis') return { rows: [], keys: [] }
      return { labels: [], values: [] }
    }
    // KPI Cards: the rows are kept as they are — which column becomes what is decided
    // at render time, where the component's config is available (see buildKpiCards).
    if ((type as string) === 'kpis') return { rows, keys: Object.keys(rows[0] ?? {}) }
  if (type === 'kpi') {
      // Multiple rows: sum all numeric values for KPI total, sparkline = per-row trend
      const r = rows[0]; const keys = Object.keys(r)
      const ci = (aliases: string[]) => {
        for (const a of aliases) {
          const found = keys.find(k => k.toLowerCase() === a.toLowerCase())
          if (found !== undefined && r[found] !== undefined && r[found] !== null) return r[found]
        }
        return undefined
      }
      const valKey = keys.find((k: string) => ['value','val','total_value','amount','qty'].includes(k.toLowerCase())) ?? keys[1] ?? keys[0]
      const sparkValues = rows.length > 1 ? rows.map((row: any) => parseFloat(row[valKey] ?? 0) || 0) : null
      // Sum all rows for total value
      const totalValue = rows.length > 1
        ? rows.reduce((acc: number, row: any) => acc + (parseFloat(row[valKey] ?? 0) || 0), 0)
        : (ci(['value','val','total_value','amount','qty']) ?? r[keys[1]] ?? r[keys[0]] ?? 0)
      return { ...r, value: totalValue, delta: ci(['delta','change']) ?? null, desc: ci(['desc','descr','label','description']) ?? (keys[2] ? r[keys[2]] : null) ?? null, prefix: ci(['prefix']) ?? null, suffix: ci(['suffix']) ?? null, sparkValues }
    }
    if (type === 'number') {
      const r = rows[0]; const keys = Object.keys(r)
      return { value: r['value'] ?? r['val'] ?? r[keys[0]] ?? 0, label: r['label'] ?? r[keys[1]] ?? '' }
    }
    if (['bar','donut','line','area','pie'].includes(type)) {
      const keys = Object.keys(rows[0]); const lk = keys[0]
      const seriesKeys = keys.slice(1)

      // Pivot detect: 3 cols where col1 = string category, col2 = numeric value
      // e.g. month, buyer, value → pivot by buyer
      if (keys.length === 3) {
        const col1 = keys[1]; const col2 = keys[2]
        const firstVal1 = rows[0][col1]; const firstVal2 = rows[0][col2]
        const col1IsStr = typeof firstVal1 === 'string' && isNaN(Number(firstVal1))
        const col2IsNum = !isNaN(parseFloat(String(firstVal2)))
        if (col1IsStr && col2IsNum) {
          // Pivot: group by col0 (label), col1 = series name, col2 = value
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
      }

      // Column-based multi-series: col0=label, col1..N = series values
      if (seriesKeys.length > 1) {
        return {
          labels: rows.map(r => String(r[lk]??'')),
          series: seriesKeys.map(sk => ({ name: sk, values: rows.map(r => parseFloat(r[sk])||0) })),
          values: rows.map(r => parseFloat(r[seriesKeys[0]])||0)
        }
      }
      const vk = seriesKeys[0] ?? keys[0]
      return { labels: rows.map(r => String(r[lk]??'')), values: rows.map(r => parseFloat(r[vk])||0) }
    }
    if (type === 'mixed') {
      const keys = Object.keys(rows[0])
      return { labels: rows.map(r => String(r[keys[0]]??'')), bars: rows.map(r => parseFloat(r[keys[1]])||0), lines: rows.map(r => parseFloat(r[keys[2]] ?? r[keys[1]])||0) }
    }
    if (type === 'scatter') {
      const keys = Object.keys(rows[0])
      return rows.map(r => ({ ...r, x: parseFloat(r[keys[0]])||0, y: parseFloat(r[keys[1]])||0, label: String(r[keys[2]] ?? r[keys[0]] ?? '') }))
    }
    if (type === 'gauge') {
      const r = rows[0]; const keys = Object.keys(r)
      // Accept max_val alias (Oracle: MAX is a reserved aggregate — use max_val instead)
      const maxV = r['max'] ?? r['max_val'] ?? r[keys[1]] ?? '100'
      return { value: parseFloat(r['val'] ?? r['value'] ?? r[keys[0]])||0, max: parseFloat(maxV)||100, label: String(r['label'] ?? r[keys[2]] ?? '') }
    }
    if (type === 'heatmap') {
      return rows.map(r => { const keys = Object.keys(r); return { ...r, row: String(r[keys[0]]??''), col: String(r[keys[1]]??''), val: parseFloat(r[keys[2]])||0 }})
    }
    if (type === 'text') {
      return rows[0] ? { content: String(Object.values(rows[0])[0] ?? '') } : { content: '' }
    }
    if (type === 'list') {
      const keys = Object.keys(rows[0])
      return rows.map(r => ({ name: String(r['name'] ?? r[keys[0]] ?? ''), value: String(r['value'] ?? r['val'] ?? r['amount'] ?? r[keys[1]] ?? ''), badge: String(r['status'] ?? r['badge'] ?? r['state'] ?? ''), btype: badgeColor(String(r['status'] ?? r['badge'] ?? '')) }))
    }
    if (type === 'table') {
      const hdr = Object.keys(rows[0])
      return { headers: hdr, rows: rows.map(r => Object.values(r).map(v => String(v ?? ''))), rawRows: rows }
    }
    if (type === 'trend') {
      const keys = Object.keys(rows[0])
      return rows.map(r => ({ ...r, label: String(r[keys[0]]??''), val: parseFloat(r[keys[1]]||'0')||0, spark: [parseFloat(r[keys[1]]||'0')] }))
    }
    if (type === 'progress') {
      const keys = Object.keys(rows[0]); const vals = rows.map(r => parseFloat(r[keys[1]])||0); const max = Math.max(...vals, 1)
      return rows.map((r, i) => ({ label: String(r[keys[0]]??''), val: String(vals[i]), pct: Math.round((vals[i]/max)*100) }))
    }
    return rows
  }

  function badgeColor(s: string): string {
    const l = s.toLowerCase()
    if (['active','ok','shipped','success','yes'].includes(l)) return 'green'
    if (['hold','pending','review','warning'].includes(l)) return 'amber'
    if (['inactive','failed','cancelled','no'].includes(l)) return 'red'
    return 'blue'
  }

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: 'flex', gap: 0, height: 'calc(100vh - 108px)', overflow: 'hidden', border: '1px solid #e5e8f0', borderRadius: 12, background: '#fff' }}>
      <Sidebar dashboards={dashboards} activeId={activeId} onSelect={(id: string) => setActiveId(id)}
        onImport={importDashboards} onExportAll={() => exportDashboards(dashboards, 'dashboards_all.cssdash')}
        onExport={(id: string) => { const d = dashboards.find(x => x.id === id); if (d) exportDashboards([d], `dashboard_${String(d.name).replace(/[^A-Za-z0-9_-]+/g, '_')}.cssdash`) }}
        onNew={() => setModal('addDash')} onDelete={(id: string) => {
          if (editLockRef.current.readOnly) { toast.error(editLockRef.current.message); return }
          const nd = dashboards.filter(d => d.id !== id)
          setDashboards(nd); persist(nd)   // delete is saved immediately
          if (activeId === id) setActiveId(nd.find(d => d.id !== OVERVIEW_ID)?.id ?? OVERVIEW_ID)
        }} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
        <EditLockBanner lock={editLock} />
        <Topbar dash={activeDash} dirty={dirty} isOverview={isOverview} lockedMsg={editLock.readOnly ? editLock.message : ''}
          onParamChange={(key: string, val: string) => {
            const next = dashboards.map(d => d.id === activeId
              ? { ...d, params: d.params.map(p => p.key === key ? { ...p, value: val } : p) }
              : d)
            update(next)
            // Re-run with updated params
            const dash = next.find(d => d.id === activeId)
            if (dash) runAll(dash)
          }}
          onRefresh={() => runAll(activeDash)}
          onSave={() => persist(dashboards)}
          onAddComp={isOverview ? undefined : (() => {
              const rows = activeDash?.rows ?? []
              if (rows.length === 0 && activeId) {
                // the row gets THIS id — addRow used to make its own, so the component went nowhere
                const newRowId = addRow(activeId, uid())
                setTargetRowId(newRowId ?? null)
              } else {
                setTargetRowId(rows[rows.length - 1]?.id ?? null)
              }
              setModal('addComp')
            })}
          onSettings={isOverview ? undefined : () => setModal('dashSettings')}
          onAddContainer={isOverview ? undefined : (() => { if (activeId) addContainer(activeId) })}
          layoutEdit={layoutEdit}
          onToggleLayout={isOverview ? undefined : (() => { setLayoutEdit(v => !v); liveLayoutRef.current = [] })} />
        <Canvas dash={activeDash} isReadonly={isOverview} layoutEdit={layoutEdit}
          onCopy={(compId: string) => {
            if (!activeId) return
            const dash = dashboards.find(d => d.id === activeId)
            const comp = (dash?.components ?? []).find(c => c.id === compId)
            if (!comp || !dash) return
            const newComp: Component = { ...comp, id: uid(), title: comp.title + ' (copy)',
              x: (comp.x ?? 0), y: (comp.y ?? 0) + (comp.h ?? 5), data: undefined }
            update(dashboards.map(d => d.id === activeId
              ? { ...d, components: [...(d.components ?? []), newComp],
                  rows: [...(d.rows ?? []), { id: uid(), components: [newComp] }] }
              : d))
          }}
          onAddContainer={() => { if (activeId) addContainer(activeId) }}
          onDeleteContainer={(ctId: string) => { if (activeId) deleteContainer(activeId, ctId) }}
          onEditContainer={(ct: DashContainer) => { setEditingContainer(ct); setModal('editContainer') }}
          onAddCompToContainer={(ctId: string) => { setTargetContainerId(ctId); setModal('addComp') }}
          onDeleteCompFromContainer={(ctId: string, compId: string) => {
            if (activeId) {
              const ct = activeDash?.containers?.find((c: DashContainer) => c.id === ctId)
              if (ct) updateContainer(activeId, { ...ct, components: ct.components.filter((c: Component) => c.id !== compId) })
            }
          }}
          onUpdateContainerLayout={(layout: any) => { if (activeId) updateContainerLayout(activeId, layout) }}
          onUpdateCompLayout={(layout: any[]) => {
            if (!activeId) return
            setDashboards(prev => prev.map(d => {
              if (d.id !== activeId) return d
              const newComps = (d.components ?? []).map((c: Component) => {
                const l = layout.find((ll: any) => ll.i === c.id)
                return l ? { ...c, x: l.x, y: l.y, w: l.w, h: l.h } : c
              })
              return { ...d, components: newComps, rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(rc => { const l = layout.find((ll: any) => ll.i === rc.id); return l ? { ...rc, x: l.x, y: l.y, w: l.w, h: l.h } : rc }) })) }
            }))
            setDirty(true)
          }}
          onEdit={(id: string) => { setEditTarget(id); setModal('editComp') }}
          onDelete={(id: string) => { if (activeId) deleteCompFromRow(activeId, id) }}
          onSqlView={(id: string) => { setEditTarget(id); setModal('sqlView') }}
          onRefreshComp={(id: string, reset?: boolean) => {
              const dash = dashboards.find(d => d.id === activeId)
              if (!dash || !app) return
              if (reset) {
                // Reset drilldown — re-run with original dash params
                const comp = (dash.components ?? []).find(cc => cc.id === id)
                if (!comp) return
                const pv: Record<string,any> = {}; dash.params.forEach(p => { pv[p.key] = p.value })
                runDashboardQuery(app, comp.sql, pv).then(r => {
                  const rows2: any[] = r.data?.rows ?? []
                  setDashboards(prev => prev.map(d => {
                    if (d.id !== activeId) return d
                    const upd = (cc: Component) => cc.id === id ? { ...cc, loading: false, data: parseCompData(cc.type, rows2), drillLabel: undefined } : cc
                    return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
                  }))
                }).catch(() => {})
              } else {
                runComp(dash, id)
              }
            }}
          onDrilldown={(srcComp: Component, rowData: any) => {
              if (!app || !activeId) return
              const dash = dashboards.find(d => d.id === activeId)
              if (!dash) return
              const paramValues: Record<string,any> = {}
              dash.params.forEach(p => { paramValues[p.key] = p.value })
              const rawKeys = Object.keys(rowData).filter(k => !['label','val','spark','name','badge','btype','pct'].includes(k))
              rawKeys.forEach(k => { paramValues[k] = rowData[k] })
              const drillLabel = rawKeys.map(k => `${k}: ${rowData[k]}`).slice(0, 2).join(', ')
              runDashboardQuery(app, srcComp.sql, paramValues).then(r => {
                const rows2: any[] = r.data?.rows ?? []
                setDashboards(prev => prev.map(d => {
                  if (d.id !== activeId) return d
                  const upd = (cc: Component) => cc.id === srcComp.id
                    ? { ...cc, loading: false, data: parseCompData(cc.type, rows2), drillLabel }
                    : cc
                  return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
                }))
              }).catch(() => {})
            }}
          onRelationClick={(sourceComp: Component, rowData: any) => {
              const relations: CompRelation[] = sourceComp.config?.relations ?? []
              const dash = dashboards.find(d => d.id === activeId)
              if (!dash || !relations.length) return
              const paramValues: Record<string,string> = {}
              dash.params.forEach(p => { paramValues[p.key] = p.value })
              relations.forEach(rel => {
                if (!rel.targetId || !app) return
                const overrides: Record<string,string> = {}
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
                    } else {
                      const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === val.toLowerCase())
                      const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
                      overrides[key] = dk ? String(rowData[dk] ?? '') : (rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : (paramValues[val] ?? ''))
                    }
                  }
                })
                const merged: Record<string,string> = { ...paramValues, ...overrides }
                const targetComp = (dash.components ?? []).find((c: Component) => c.id === rel.targetId)
                if (!targetComp) return
                runDashboardQuery(app, targetComp.sql, merged).then(r => {
                  const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
                  const rows2: any[] = r.data?.rows ?? []
                  setDashboards(prev => prev.map(d => {
                    if (d.id !== activeId) return d
                    // Build drill label from overrides for display
                    const drillLabel = rel.drilldown
                      ? Object.entries(overrides).map(([k,v]) => `${k}: ${v}`).join(', ')
                      : undefined
                    const upd = (c: Component) => c.id === rel.targetId
                      ? { ...c, loading: false, error: errMsg||undefined, data: errMsg ? undefined : parseCompData(c.type, rows2), drillLabel }
                      : c
                    return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
                  }))
                }).catch(() => {})
              })
            }}
          onNavigate={(type: string, name: string, params?: Record<string,string>, popup?: boolean) => {
            const paramStr = params ? Object.entries(params).map(([k,v]) => `${k}=${v}`).join(', ') : ''
            toast(`[${type}] ${name}${paramStr ? ' → '+paramStr : ''}${popup ? ' (popup)' : ''}`, { icon: '🔗' })
          }}
          onMoveComp={(compId: string, fromRowId: string, toRowId: string, beforeCompId?: string) => {
              if (activeId) moveComp(activeId, compId, fromRowId, toRowId, beforeCompId)
            }}
          onRowHeight={(rowId: string, h: number) => {
              if (activeId) setRowHeight(activeId, rowId, h)
            }}
          onAddRow={() => { if (activeId) addRow(activeId) }}
          onDeleteRow={(rowId: string) => { if (activeId) deleteRow(activeId, rowId) }}
          onAddComp={(rowId: string) => { setTargetRowId(rowId); setModal('addComp') }}
          chartRefs={chartRefs} />
      </div>

      {modal === 'addDash' && <AddDashModal onClose={() => setModal(null)} onAdd={(dash: Dashboard) => {
        update([...dashboards, dash]); setActiveId(dash.id); setModal(null)
      }} />}
      {modal === 'dashSettings' && activeDash && <DashSettingsModal dash={activeDash} onClose={() => setModal(null)}
        onSave={(updated: Dashboard) => { update(dashboards.map(d => d.id === updated.id ? updated : d)); setModal(null) }} />}
      {modal === 'addComp' && activeDash && <AddCompModal dash={activeDash} onClose={() => { setModal(null); setTargetContainerId(null) }}
        onAdd={(comp: Component) => {
          // If adding to a container
          if (targetContainerId && activeId) {
            addCompToContainer(activeId, targetContainerId, comp)
            setTargetContainerId(null)
            return
          }
          const rowId = targetRowId ?? dashboards.find(d => d.id === activeId)?.rows?.[0]?.id
          if (activeId && rowId) {
            addCompToRow(activeId, rowId, comp)
            // Run the new component after adding
            setTimeout(() => {
              setDashboards(prev => {
                const dash = prev.find(d => d.id === activeId)
                if (dash) runComp(dash, comp.id)
                return prev
              })
            }, 50)
          }
          setModal(null)
        }} />}
      {modal === 'editContainer' && editingContainer && activeId && (
        <EditContainerModal
          container={editingContainer}
          onClose={() => { setModal(null); setEditingContainer(null) }}
          onSave={(ct: DashContainer) => {
            updateContainer(activeId, ct)
            setModal(null); setEditingContainer(null)
          }}
        />
      )}

      {modal === 'editComp' && activeDash && editTarget && <EditCompModal
        comp={[...(activeDash.components ?? []), ...((activeDash as any).containers ?? []).flatMap((ct: any) => ct.components ?? [])].find((c: Component) => c.id === editTarget)!}
        dash={activeDash}
        onClose={() => setModal(null)}
        onSave={(updated: Component) => {
          if (activeId) updateCompInRow(activeId, updated)
          setModal(null)
          // Re-run the updated component with current params
          setTimeout(() => {
            setDashboards(prev => {
              const dash = prev.find(d => d.id === activeId)
              if (dash) runComp(dash, updated.id)
              return prev
            })
          }, 50)
        }} />}
      {modal === 'sqlView' && activeDash && editTarget && <SQLViewModal
        comp={[...(activeDash.components ?? []), ...((activeDash as any).containers ?? []).flatMap((ct: any) => ct.components ?? [])].find((c: Component) => c.id === editTarget)!}
        dash={activeDash}
        onClose={() => setModal(null)} />}
    </div>
  )
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function Sidebar({ dashboards, activeId, onSelect, onNew, onDelete, onImport, onExport, onExportAll }: any) {
  const ieBtn: React.CSSProperties = { background: '#fff', border: '1px solid #d1d5db', borderRadius: 5, color: '#0747bd', fontSize: 11, padding: '1px 6px', cursor: 'pointer', textTransform: 'none', letterSpacing: 0 }
  return (
    <div style={{ width: 200, background: '#f8f9fc', borderRight: '1px solid #e5e8f0', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
      <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid #e5e8f0', fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'flex', alignItems: 'center', gap: 4 }}>
        <span style={{ flex: 1 }}>Dashboards</span>
        {onImport && <button onClick={onImport} title="Import dashboard(s) from a .cssdash file" style={ieBtn}>⤒</button>}
        {onExportAll && <button onClick={onExportAll} title="Export all dashboards to one .cssdash file" style={ieBtn}>⤓</button>}
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: '8px 8px' }}>
        {dashboards.map((d: Dashboard) => (
          <div key={d.id} onClick={() => onSelect(d.id)} style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
            borderRadius: 8, cursor: 'pointer', marginBottom: 2, fontSize: 13,
            background: d.id === activeId ? '#fff' : 'transparent',
            border: d.id === activeId ? '1px solid #e5e8f0' : '1px solid transparent',
            color: d.id === activeId ? '#0d1a3a' : '#6b7280',
            fontWeight: d.id === activeId ? 600 : 400,
          }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: d.color, flexShrink: 0 }} />
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
            {d.id === 'd1' && <span style={{ fontSize: 9, background: '#eff6ff', color: '#0747bd', padding: '1px 4px', borderRadius: 3, fontWeight: 700, flexShrink: 0 }}>●</span>}
            {d.id !== 'd1' && onExport && (
              <span onClick={e => { e.stopPropagation(); onExport(d.id) }} title={`Export "${d.name}" to a .cssdash file`}
                style={{ fontSize: 11, color: '#6b7280', cursor: 'pointer', padding: '0 2px' }}>⤓</span>
            )}
            {d.id !== 'd1' && onDelete && (
              <span onClick={e => { e.stopPropagation(); if (confirm(`Delete dashboard "${d.name}"?`)) onDelete(d.id) }}
                title={`Delete "${d.name}"`}
                style={{ fontSize: 11, color: '#ca0c45', opacity: 0.55, cursor: 'pointer', padding: '0 2px' }}
                onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
                onMouseLeave={e => (e.currentTarget.style.opacity = '0.55')}>🗑</span>
            )}
          </div>
        ))}
      </div>
      <button onClick={onNew} style={{ margin: 8, padding: '8px 12px', border: '1px dashed #d1d5db', borderRadius: 8, background: 'none', fontSize: 12, color: '#9ca3af', cursor: 'pointer', textAlign: 'center' }}>
        + New dashboard
      </button>
    </div>
  )
}

// ── Topbar ────────────────────────────────────────────────────────────────────
function Topbar({ dash, dirty, isOverview, onParamChange, onRefresh, onSave, onAddComp, onSettings, onAddContainer, layoutEdit, onToggleLayout, lockedMsg }: any) {
  if (!dash) return null
  return (
    <div style={{ padding: '10px 16px', borderBottom: '1px solid #e5e8f0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: '#fff', flexShrink: 0 }}>
      <span style={{ fontWeight: 700, fontSize: 15, color: '#0d1a3a', marginRight: 4 }}>{dash.name}</span>
      {dash.params.map((p: DashParam) => (
        <ParamPill key={p.key} param={p} onChange={val => onParamChange(p.key, val)} />
      ))}
      <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
        <IBtn icon="↺" title="Refresh all" onClick={onRefresh} />
        {onAddComp && <IBtn icon="⊞" title="Add component" label="+ Component" onClick={onAddComp} accent />}
        {onAddContainer && <IBtn icon="▣" title="Add container" label="+ Container" onClick={onAddContainer} />}
        {onToggleLayout && <IBtn icon="⤢" title="Toggle layout edit" label={layoutEdit ? 'Lock Layout' : 'Edit Layout'} onClick={onToggleLayout} style={{ background: layoutEdit ? '#f59e0b' : undefined, color: layoutEdit ? '#fff' : undefined }} />}
        {onSettings && <IBtn icon="⚙" title="Settings" onClick={onSettings} />}
        {dirty && !isOverview && (lockedMsg
          ? <IBtn icon="🔒" title={lockedMsg} label="Save" onClick={() => toast.error(lockedMsg)} style={{ opacity: .5, cursor: 'not-allowed' }} />
          : <IBtn icon="💾" title="Save dashboards" label="Save" onClick={onSave} accent />)}
      </div>
    </div>
  )
}

// ── CustomSelect for ParamPill ───────────────────────────────────────────────
function CustomSelect({ value, opts, onChange }: { value: string; opts: {val:string;label:string}[]; onChange: (v: string) => void }) {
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
      <div onClick={() => setOpen(o => !o)} style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', minWidth: 60, maxWidth: 180 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#0d1a3a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {current?.label || value || '—'}
        </span>
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ flexShrink: 0, color: '#9ca3af', transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none' }}>
          <path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
        </svg>
      </div>
      {open && createPortal(
        <div style={{ position: 'fixed',
          top: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.bottom + 4 : 0 })(),
          left: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.left : 0 })(),
          minWidth: Math.max(140, ref.current?.getBoundingClientRect()?.width ?? 140),
          background: '#fff', border: '1px solid #e5e8f0', borderRadius: 8,
          boxShadow: '0 6px 20px rgba(0,0,0,.12)', zIndex: 9999, maxHeight: 240, overflowY: 'auto' }}>
          {opts.map((o, i) => (
            <div key={o.val}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); onChange(o.val); setOpen(false) }}
              style={{ padding: '8px 12px', fontSize: 12, cursor: 'pointer',
                color: o.val === value ? '#0747bd' : '#0d1a3a',
                background: o.val === value ? '#eff6ff' : 'transparent',
                fontWeight: o.val === value ? 600 : 400,
                borderBottom: i < opts.length - 1 ? '1px solid #f3f4f6' : 'none' }}
              onMouseEnter={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = '#f8fafc' }}
              onMouseLeave={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}>
              {o.label}
            </div>
          ))}
        </div>, document.body
      )}
    </div>
  )
}

function ParamPill({ param, onChange }: { param: DashParam; onChange: (v: string) => void }) {
  const { app } = useAuthStore()
  const [opts, setOpts] = useState<{val:string;label:string}[]>([])
  const s: any = { border: 'none', background: 'transparent', fontSize: 12, color: '#0d1a3a', padding: 0, outline: 'none', fontFamily: 'inherit' }
  useEffect(() => {
    if (param.type !== 'select' || !param.sql?.trim() || !app) return
    runDashboardQuery(app, param.sql, {}).then(r => {
      const rows: any[] = r.data?.rows ?? []
      if (!rows.length) return
      const keys = Object.keys(rows[0])
      setOpts(rows.map(row => ({ val: String(row[keys[0]] ?? ''), label: String(row[keys[1]] ?? row[keys[0]] ?? '') })))
    }).catch(() => {})
  }, [param.sql, param.type, app])
  // a plain name (login_company) is an app variable — resolved once they have loaded
  useEffect(() => {
    const expr = param.expression?.trim()
    if (!expr || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(expr)) return
    const apply = () => { const v = designerAppVars.current[expr]; if (v !== undefined && v !== null && !param.value) onChange(String(v)) }
    apply()
    window.addEventListener('css:dashAppVars', apply)
    return () => window.removeEventListener('css:dashAppVars', apply)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [param.expression])
  useEffect(() => {
    const expr = param.expression?.trim()
    if (!expr || /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(expr)) return
    try {
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; try { return (${expr}) } catch(e) { return undefined }`)()
      if (result !== undefined && result !== null) onChange(String(result))
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const selectOpts = opts.length ? opts : (param.options || '').split(',').filter(Boolean).map(o => ({ val: o.trim(), label: o.trim() }))
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: '1px solid #e5e8f0', borderRadius: 6, padding: '3px 10px', height: 30, boxSizing: 'border-box' as const }}>
      <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap', fontWeight: 500 }}>{param.label}</span>
      <span style={{ color: '#e5e8f0' }}>|</span>
      {param.type === 'date' && <input type="date" value={param.value} onChange={e => onChange(e.target.value)} style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, cursor: 'pointer' }} />}
      {param.type === 'select' && <CustomSelect value={param.value} opts={selectOpts} onChange={onChange} />}
      {(param.type === 'text' || param.type === 'number') && <input type={param.type} value={param.value} onChange={e => onChange(e.target.value)} style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, width: 90 }} />}
    </div>
  )
}


function IBtn({ icon, title, label, onClick, accent }: any) {
  return (
    <button onClick={onClick} title={title} style={{
      display: 'flex', alignItems: 'center', gap: 4,
      padding: label ? '6px 12px' : '6px 10px', borderRadius: 7,
      border: accent ? 'none' : '1px solid #e5e8f0',
      background: accent ? '#0747bd' : '#fff',
      color: accent ? '#fff' : '#374151', fontSize: 12, fontWeight: 500,
      cursor: 'pointer', fontFamily: 'inherit',
    }}>
      <span>{icon}</span>{label}
    </button>
  )
}

// Default grid position when a component has no saved x/y: pack by `span`, row height = tallest type in the row
const TYPE_H: Record<string, number> = { kpi: 3, kpis: 4, number: 3, gauge: 3, text: 3 }
function autoLayout(comps: Component[], cols: number): Record<string, { x: number; y: number; w: number; h: number }> {
  const out: Record<string, { x: number; y: number; w: number; h: number }> = {}
  let x = 0, y = 0, rowH = 0, row: string[] = []
  const closeRow = () => { row.forEach(id => { out[id].h = out[id].h || rowH }); y += rowH; x = 0; rowH = 0; row = [] }
  comps.forEach(c => {
    const w = Math.max(1, Math.min(cols, c.w ?? (c.span ? Math.round(c.span * cols / 12) : Math.round(cols * 2 / 3))))
    const h = c.h ?? TYPE_H[c.type as string] ?? 5
    if (x + w > cols && row.length) closeRow()
    out[c.id] = { x, y, w, h: 0 }
    row.push(c.id); x += w; rowH = Math.max(rowH, h)
  })
  if (row.length) closeRow()
  return out
}

// ── Canvas ─────────────────────────────────────────────────────────────────────
function Canvas({ dash, onEdit, onDelete, onCopy, onSqlView, onRefreshComp, onNavigate, onAddComp, onRelationClick, onDrilldown, chartRefs, isReadonly, layoutEdit, onAddCompToContainer, onEditContainer, onDeleteContainer, onDeleteCompFromContainer, onUpdateContainerLayout, onUpdateCompLayout }: any) {
  // Measure the real canvas width (sidebar + app menu take space — window width overflowed)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(1200)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => { const w = el.clientWidth - 32; if (w > 100) setContainerWidth(w) }   // minus padding 16+16
    measure()
    const ro = new ResizeObserver(measure); ro.observe(el)
    return () => ro.disconnect()
  }, [dash?.id])

  if (!dash) return null
  const allComps: Component[] = dash.components ?? []
  const hasContainers = (dash.containers ?? []).length > 0
  const hasComps = allComps.length > 0
  if (!hasComps && !hasContainers) return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', gap: 10, fontSize: 13 }}>
      <span style={{ fontSize: 32 }}>⊞</span>
      <p>No components yet — click <strong>+ Component</strong> to add one</p>
    </div>
  )

  // Components without a saved position (e.g. built-in Overview) are packed left→right using `span`
  const gCols = dash.gridCols ?? 12
  const autoPos = autoLayout(allComps, gCols)
  const compLayout = allComps.map((c) => {
    const a = autoPos[c.id]
    const placed = c.x != null && c.y != null
    // a KPI / number / text card may be as low as 1 row (every widget was held at 3 rows, so a
    // KPI card could not be made shorter); charts / tables keep 2 rows
    const minH = ['kpi', 'kpis', 'number', 'text'].includes(c.type) ? 1 : 2
    return { i: c.id, x: placed ? c.x! : a.x, y: placed ? c.y! : a.y, w: c.w ?? a.w, h: c.h ?? a.h, minW: 1, minH }
  })
  const ctLayout = (dash.containers ?? []).map((ct: any) => ({
    i: ct.id, x: ct.x ?? 0, y: ct.y ?? 0, w: ct.w ?? 4, h: ct.h ?? 6,
    minW: 2, minH: 3,
  }))

  return (
    <div ref={wrapRef} style={{ flex: 1, overflow: 'auto', padding: 16, background: '#f0f2f7', position: 'relative' }}>
      <style>{`.react-grid-layout{background:transparent!important}.react-grid-item.react-grid-placeholder{background:#0747bd!important;opacity:.15;border-radius:8px}.react-grid-item>.react-resizable-handle{width:16px!important;height:16px!important;bottom:4px!important;right:4px!important;background:rgba(7,71,189,.25);border-radius:3px;border:none;opacity:0}.react-grid-item:hover>.react-resizable-handle{opacity:1}.react-grid-item>.react-resizable-handle::after{border-right:2px solid rgba(7,71,189,.8)!important;border-bottom:2px solid rgba(7,71,189,.8)!important;width:8px!important;height:8px!important;right:2px!important;bottom:2px!important}`}</style>
      {layoutEdit && <div style={{ position: 'absolute', inset: 16, pointerEvents: 'none', zIndex: 0, background: 'repeating-linear-gradient(90deg,rgba(7,71,189,.03) 0,rgba(7,71,189,.03) calc(8.333% - 6px),transparent calc(8.333% - 6px),transparent 8.333%)', borderRadius: 8 }} />}
      <GridLayout
        key={dash.id}
        className="layout"
        layout={[...compLayout, ...ctLayout]}
        width={containerWidth}
        gridConfig={{ cols: dash.gridCols ?? 12, rowHeight: dash.gridRowHeight ?? 50, margin: [dash.gridGap ?? 8, dash.gridGap ?? 8] as [number,number], containerPadding: [0,0] as [number,number] }}
        dragConfig={{ enabled: !!layoutEdit, bounded: false, handle: '.item-drag-handle' }}
        resizeConfig={{ enabled: !!layoutEdit, handles: ['se'] as any }}
        autoSize
        onLayoutChange={(newLayout: readonly any[]) => {
          if (!layoutEdit) return
          if (onUpdateCompLayout) onUpdateCompLayout(newLayout)
          if (onUpdateContainerLayout) onUpdateContainerLayout(newLayout)
        }}
      >
        {allComps.map((comp: Component) => (
          <div key={comp.id} style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 12, background: comp.config?.cardBg || '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.08)', border: '1px solid #e5e7eb', height: '100%' }}>
            {layoutEdit && (
              <div className="item-drag-handle" style={{ height: 24, background: 'rgba(7,71,189,.07)', cursor: 'grab', display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px', flexShrink: 0, borderRadius: '12px 12px 0 0', borderBottom: '1px solid #e5e7eb' }}>
                <svg width="12" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>
                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{comp.title}</span>
                <button onMouseDown={e => e.stopPropagation()} onClick={() => onSqlView?.(comp.id)} style={{ fontSize: 10, padding: '1px 5px', border: 'none', background: '#f1f5f9', color: '#64748b', borderRadius: 3, cursor: 'pointer' }}>SQL</button>
                <button onMouseDown={e => e.stopPropagation()} onClick={() => onCopy?.(comp.id)} title="Duplicate" style={{ fontSize: 10, padding: '1px 5px', border: 'none', background: '#dcfce7', color: '#16a34a', borderRadius: 3, cursor: 'pointer' }}>⧉</button>
                <button onMouseDown={e => e.stopPropagation()} onClick={() => onEdit?.(comp.id)} style={{ fontSize: 10, padding: '1px 5px', border: 'none', background: '#e0e7ff', color: '#3730a3', borderRadius: 3, cursor: 'pointer' }}>✏</button>
                <button onMouseDown={e => e.stopPropagation()} onClick={() => onDelete?.(comp.id)} style={{ fontSize: 10, padding: '1px 5px', border: 'none', background: '#fee2e2', color: '#ef4444', borderRadius: 3, cursor: 'pointer' }}>✕</button>
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
              <CompCard comp={comp} onEdit={onEdit} onDelete={onDelete} onSqlView={onSqlView}
                onRefreshComp={onRefreshComp} onNavigate={onNavigate} chartRefs={chartRefs}
                dashParams={dash?.params} onRelationClick={onRelationClick} onDrilldown={onDrilldown} />
            </div>
          </div>
        ))}
        {(dash.containers ?? []).map((ct: any) => (
          <div key={ct.id} style={{ background: ct.background ?? '#fff', borderRadius: ct.borderRadius ?? 8, border: ct.border ?? '1px solid #e5e7eb', boxShadow: ct.boxShadow ?? '0 1px 4px rgba(0,0,0,.08)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div className="item-drag-handle" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', flexShrink: 0, background: ct.titleBg ?? (layoutEdit ? 'rgba(7,71,189,.06)' : 'transparent'), cursor: layoutEdit ? 'grab' : 'default', borderBottom: ct.title || layoutEdit ? '1px solid #f0f4ff' : 'none', minHeight: ct.title || layoutEdit ? 32 : 0 }}>
              {layoutEdit && <svg width="12" height="8" viewBox="0 0 20 8" fill="#94a3b8"><circle cx="4" cy="2" r="1.5"/><circle cx="10" cy="2" r="1.5"/><circle cx="16" cy="2" r="1.5"/><circle cx="4" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="16" cy="6" r="1.5"/></svg>}
              {ct.title && <span style={{ fontSize: ct.titleSize ?? 13, fontWeight: ct.titleBold ? 700 : 600, color: ct.titleColor ?? '#374151', flex: 1 }}>{ct.title}</span>}
              {layoutEdit && (
                <div style={{ display: 'flex', gap: 4, marginLeft: 'auto' }} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
                  <button onMouseDown={e => e.stopPropagation()} onClick={() => onAddCompToContainer?.(ct.id)} style={{ fontSize: 11, padding: '2px 7px', borderRadius: 4, border: '1px solid #0747bd', background: '#0747bd', color: '#fff', cursor: 'pointer' }}>+ Comp</button>
                  <button onMouseDown={e => e.stopPropagation()} onClick={() => onEditContainer?.(ct)} style={{ fontSize: 11, padding: '2px 7px', borderRadius: 4, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', cursor: 'pointer' }}>⚙</button>
                  <button onMouseDown={e => e.stopPropagation()} onClick={() => onDeleteContainer?.(ct.id)} style={{ fontSize: 11, padding: '2px 7px', borderRadius: 4, border: '1px solid #fecaca', background: '#fff', color: '#ef4444', cursor: 'pointer' }}>✕</button>
                </div>
              )}
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: ct.padding ?? 12, display: 'flex', flexWrap: 'wrap', gap: ct.gap ?? 8, alignContent: 'flex-start' }}>
              {(ct.components ?? []).map((comp: Component) => (
                <div key={comp.id} style={{ flex: '1 1 200px', minWidth: 180, position: 'relative' }}>
                  <DashComp comp={comp}
                    onEdit={layoutEdit ? () => onEdit?.(comp.id) : undefined}
                    onDelete={layoutEdit ? () => onDeleteCompFromContainer?.(ct.id, comp.id) : undefined}
                  />
                </div>
              ))}
              {(ct.components ?? []).length === 0 && (
                <div style={{ width: '100%', textAlign: 'center', padding: 24, color: '#94a3b8', fontSize: 13 }}>
                  {layoutEdit ? 'Click "+ Comp" to add' : 'No components'}
                </div>
              )}
            </div>
          </div>
        ))}
      </GridLayout>
    </div>
  )
}

// ── ActionMenu — bottom-right icon that opens a popup list of actions ────────────
function ActionMenu({ actions, comp, darkBg, onNavigate, dashParams }: { actions: ActionItem[]; comp: Component; darkBg: boolean; onNavigate: any; dashParams?: DashParam[] }) {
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
    const menuH = actions.filter(a => a.linkType && a.linkName).length * 44
    if (spaceBelow > menuH + 10) {
      setPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
    } else {
      setPos({ top: rect.top - menuH - 4, right: window.innerWidth - rect.right })
    }
  }

  const buildParams = (linkParam: string): Record<string,string> | undefined => {
    if (!linkParam.trim()) return undefined
    const cols = linkParam.split(',').map(c => c.trim()).filter(Boolean)
    const result: Record<string,string> = {}
    const data = comp.data as any ?? {}
    const paramMap: Record<string,string> = {}
    dashParams?.forEach(p => { paramMap[p.key] = p.value })
    cols.forEach(col => {
      // Look in SQL result first (case-insensitive), then dashboard params
      const dataKey = Object.keys(data).find(k => k.toLowerCase() === col.toLowerCase())
      result[col] = dataKey ? String(data[dataKey] ?? '') : (paramMap[col] ?? '')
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


// ── isDarkColor — returns true if hex color is dark (luminance < 0.4) ─────────
function isDarkColor(hex: string): boolean {
  const h = hex.replace('#', '')
  if (h.length !== 6) return false
  const r = parseInt(h.slice(0,2),16) / 255
  const g = parseInt(h.slice(2,4),16) / 255
  const b = parseInt(h.slice(4,6),16) / 255
  // sRGB luminance
  const lum = 0.2126*r + 0.7152*g + 0.0722*b
  return lum < 0.45
}

// ── CompCard ──────────────────────────────────────────────────────────────────
function CompCard({ comp, onEdit, onDelete, onSqlView, onRefreshComp, onNavigate, chartRefs, dashParams, onRelationClick, onDrilldown }: any) {
  const spanStyle: any = { gridColumn: `span ${comp.span || 6}` }
  const [hover, setHover] = useState(false)

  const cardBg  = comp.config?.cardBg || '#fff'
  const darkBg  = isDarkColor(cardBg)
  const iconNorm   = darkBg ? 'rgba(255,255,255,.75)' : '#6b7280'
  const iconDelete = darkBg ? 'rgba(255,200,200,.9)'  : '#ca0c45'
  const iconHoverBg = darkBg ? 'rgba(255,255,255,.15)' : '#f3f4f6'
  const defaultTitleColor = darkBg ? 'rgba(255,255,255,.7)' : '#9ca3af'
  const cardBorder = darkBg ? 'none' : '1px solid #e5e8f0'

  const accentBorder = comp.config?.accentBorder
  const accentColor  = comp.config?.accentColor || '#0747bd'
  return (
    <div style={{ ...spanStyle, background: cardBg, border: cardBorder, borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', position: 'relative', opacity: comp.config?.hidden ? 0.4 : 1,
      borderLeft: accentBorder ? `4px solid ${accentColor}` : cardBorder }}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div style={{ padding: '12px 14px 6px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: comp.config?.titleFontSize ?? 12, color: comp.config?.titleColor || defaultTitleColor, fontWeight: comp.config?.titleBold ? 700 : 400 }}>{comp.title}</span>
          {comp.config?.hidden && (
            <span style={{ fontSize: 10, background: '#f3f4f6', color: '#9ca3af', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}>Hidden</span>
          )}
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
        <div style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
          {/* Refresh — always visible */}
          {comp.drillLabel && (
            <button title="Reset drilldown" onClick={e => { e.stopPropagation(); onRefreshComp(comp.id, true) }}
              style={{ border: '1px solid #fca5a5', background: '#fff5f5', cursor: 'pointer', color: '#ca0c45', fontSize: 10, padding: '2px 6px', borderRadius: 5, fontWeight: 600, fontFamily: 'inherit' }}>
              ↩ Reset
            </button>
          )}
          <button title="Refresh" onClick={() => onRefreshComp(comp.id)}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: iconNorm, fontSize: 13, padding: '3px 7px', borderRadius: 5, transition: 'background .1s', lineHeight: 1 }}>
            ↺
          </button>
          {/* Edit / SQL / Delete — hover only */}
          {hover && ([['✎','Edit',onEdit],['⊞','SQL',onSqlView],['✕','Delete',onDelete]] as [string,string,any][]).map(([ic,tl,fn]) => (
            <button key={tl} title={tl} onClick={() => fn(comp.id)}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: tl==='Delete' ? iconDelete : iconNorm, fontSize: 13, padding: '3px 7px', borderRadius: 5, transition: 'background .1s' }}>{ic}</button>
          ))}
        </div>
      </div>
      {/* Card link — whole card body clickable if linkType set */}
      <div
        onClick={comp.config?.linkType && comp.config?.linkName
          ? () => {
              let params: Record<string,string> | undefined = undefined
              if (comp.config.linkParam?.trim()) {
                const cols = comp.config.linkParam.split(',').map((c: string) => c.trim()).filter(Boolean)
                const d = comp.data ?? {}
                const pm: Record<string,string> = {}
                dashParams?.forEach((p: DashParam) => { pm[p.key] = p.value })
                params = {}
                cols.forEach((col: string) => {
                  const dk = Object.keys(d).find(k => k.toLowerCase() === col.toLowerCase())
                  params![col] = dk ? String((d as any)[dk] ?? '') : (pm[col] ?? '')
                })
              }
              onNavigate(comp.config.linkType, comp.config.linkName, params, comp.config.linkPopup)
            }
          : undefined}
        style={{ padding: '4px 14px 14px', flex: 1, overflow: 'hidden', minHeight: 0, cursor: comp.config?.linkType && comp.config?.linkName ? 'pointer' : 'default' }}>
        {comp.loading ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
         : comp.error  ? <div style={{ color: '#ca0c45', fontSize: 11 }}>{comp.error}</div>
         : <CompBody comp={comp} chartRefs={chartRefs} dashParams={dashParams} onRowClick={(rowData: any) => {
             if (comp.config?.linkType && comp.config?.linkName)
               onNavigate(comp.config.linkType, comp.config.linkName, undefined, comp.config.linkPopup)
             if (comp.config?.relations?.length) onRelationClick?.(comp, rowData)
           }} />}
      </div>
      {/* Action popup icon — bottom-right, only when actions exist */}
      {comp.config?.actions && comp.config.actions.length > 0 && (
        <ActionMenu actions={comp.config.actions} comp={comp} darkBg={darkBg} onNavigate={onNavigate} dashParams={dashParams} />
      )}
    </div>
  )
}

// ── ChartCanvas — isolated so unmount destroys canvas DOM node fully ──────────
let _ChartLib: any = null
async function getChart() {
  if (_ChartLib) return _ChartLib
  // Try window.Chart first (CDN), then import from npm
  if ((window as any).Chart) { _ChartLib = (window as any).Chart; return _ChartLib }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const importFn = new Function('m', 'return import(m)') as (m: string) => Promise<any>
  const mod = await importFn('chart.js')
  const ChartJS = mod.Chart || mod.default
  if (ChartJS?.register && mod.registerables) ChartJS.register(...mod.registerables)
  _ChartLib = ChartJS
  ;(window as any).Chart = ChartJS  // cache globally
  return _ChartLib
}

function ChartCanvas({ comp, onRowClick }: { comp: Component; onRowClick?: (rowData: any) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { type, config, data } = comp
  const PALETTE: string[] = ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50']
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return
    let chart: any = null
    let destroyed = false
    getChart().then(ChartCtor => {
      if (destroyed || !canvasRef.current) return
      const win = { Chart: ChartCtor }
      if (!win.Chart) return
    const color = config.color || '#0747bd'
    const d: any = data || { labels: [], values: [] }
    let chart: any = null
    // Display options
    const showLabels  = !!(config as any).showLabels
    const multiColor  = !!(config as any).multiColor
    const stacked     = !!(config as any).stacked
    const showLegend  = !!(config as any).showLegend
    const showGrid    = (config as any).showGrid    !== false  // default true
    const showTooltip = (config as any).showTooltip !== false  // default true
    const barColors   = multiColor ? PALETTE.slice(0, (d.values||[]).length) : color
    const gridColor   = showGrid ? 'rgba(0,0,0,.06)' : 'transparent'
    const legendPos   = (config as any).legendPosition || 'top'
    const chartLayout = { padding: { left: 0, right: 0, top: 24, bottom: 16 } }
    const tickFmt = (v: any) => fmtNum(v, config)
    const yAxis = { min: 0, grid: { display: showGrid, color: gridColor }, ticks: { font: { size: 10 }, color: '#0d1a3a', callback: tickFmt } }
    const xAxis = { grid: { display: false }, offset: true, ticks: { font: { size: 10 }, color: '#0d1a3a', maxRotation: 0, minRotation: 0, autoSkip: true, autoSkipPadding: 20 } }
    const xLabelPlugin = { id: 'cssXLabelsNoop' }   // native x labels (old custom plugin hid first/last and drew labels twice)
    const tooltipFmt = { callbacks: { label: (ctx: any) => `${ctx.dataset.label || ''} ${tickFmt(ctx.raw)}`.trim() } }
    const labelPlugin = showLabels ? {
      id: 'cssDataLabels',
      afterDatasetsDraw: (ch: any) => {
        const ctx = ch.ctx
        const chartType = ch.config.type
        const placed: { x: number; y: number; w: number }[] = []
        ch.data.datasets.forEach((_: any, di: number) => {
          const meta = ch.getDatasetMeta(di)
          meta.data.forEach((el: any, i: number) => {
            const rawVal = ch.data.datasets[di].data[i]
            if (rawVal == null) return
            const displayVal = fmtNum(rawVal, config)
            const { x, y, width, height } = el.getProps(['x','y','width','height'], true)
            ctx.save()
            ctx.font = `bold 11px 'Outfit', sans-serif`
            ctx.textAlign = 'center'
            if (chartType === 'bar') {
              const barH = Math.abs(height ?? 0)
              const inside = barH > 30
              ctx.textBaseline = inside ? 'middle' : 'bottom'
              ctx.fillStyle = inside ? '#fff' : '#374151'
              ctx.fillText(displayVal, x, inside ? (y + barH / 2) : (y - 4))
            } else {
              const tw = ctx.measureText(displayVal).width
              const above = di % 2 === 0
              let labelY = above ? y - 10 : y + 18
              const overlaps = placed.some(p => Math.abs(p.x - x) < (tw / 2 + p.w / 2 + 4) && Math.abs(p.y - labelY) < 14)
              if (overlaps) labelY = above ? y + 18 : y - 10
              placed.push({ x, y: labelY, w: tw })
              ctx.textBaseline = 'middle'
              ctx.fillStyle = '#374151'
              ctx.fillText(displayVal, x, labelY)
            }
            ctx.restore()
          })
        })
      }
    } : { id: 'noop' }
    const tooltipPlugin = showTooltip ? {} : { tooltip: { enabled: false } }
    const onClick = (labels: string[], values: number[]) => onRowClick ? (_: any, els: any[]) => {
      if (els.length) { const i = els[0].index; onRowClick({ item: labels[i]??'', label: labels[i]??'', value: String(values[i]??0), val: values[i]??0 }) }
    } : undefined
    if (type === 'bar') {
      const barDS2 = d.series
        ? d.series.map((s: any, si: number) => ({ label: s.name, data: s.values, backgroundColor: PALETTE[si % PALETTE.length], borderRadius: stacked ? 0 : 4, borderSkipped: false, stack: stacked ? 'stack0' : `s${si}` }))
        : [{ data: d.values||[], backgroundColor: barColors, borderRadius: 4, borderSkipped: false }]
      chart = new win.Chart(canvas, { type: 'bar', data: { labels: d.labels||[], datasets: barDS2 },
        plugins: [...(showLabels ? [labelPlugin] : []), xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout,
          plugins: { legend: { display: d.series ? true : showLegend, position: legendPos as any }, ...tooltipPlugin, tooltip: { ...tooltipPlugin.tooltip, ...tooltipFmt, mode: 'index' as const, intersect: false } },
          scales: { x: { ...xAxis, offset: true, stacked }, y: { ...yAxis, stacked } },
          onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'line' || type === 'area') {
      chart = new win.Chart(canvas, { type: 'line', data: { labels: d.labels||[], datasets: [{ data: d.values||[], borderColor: color, backgroundColor: type==='area' ? color+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color }] },
        plugins: [...(showLabels ? [labelPlugin] : []), xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout, plugins: { legend: { display: showLegend, position: legendPos as any }, ...tooltipPlugin, tooltip: { ...tooltipPlugin.tooltip, ...tooltipFmt } },
          scales: { x: xAxis, y: yAxis },
          onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'donut' || type === 'pie') {
      const __arcLbl = (() => {
        const lpos = (config as any).labelPosition || 'default'
        if (lpos === 'default') return { id: 'noopArc' }
        return {
          id: 'cssArcLbl',
          afterDatasetsDraw: (ch: any) => {
            const ctx2 = ch.ctx; const ds = ch.data.datasets[0]
            const total = (ds.data as number[]).reduce((a: number, b: number) => a + b, 0)
            ch.getDatasetMeta(0).data.forEach((el: any, i: number) => {
              const val = ds.data[i] as number; if (!val) return
              const pct = Math.round((val / total) * 100); if (pct <= 3) return
              const label = `${tickFmt(val)} (${pct}%)`
              if (lpos === 'inside') {
                const pos = el.tooltipPosition()
                ctx2.save(); ctx2.font = 'bold 11px Outfit, sans-serif'
                ctx2.fillStyle = '#fff'; ctx2.textAlign = 'center' as const; ctx2.textBaseline = 'middle' as const
                ctx2.fillText(label, pos.x, pos.y); ctx2.restore()
              } else {
                // outside — draw line + label
                const angle = (el.startAngle + el.endAngle) / 2
                const r = el.outerRadius; const x0 = ch.chartArea.left + ch.chartArea.width / 2; const y0 = ch.chartArea.top + ch.chartArea.height / 2
                const x1 = x0 + Math.cos(angle) * (r + 6); const y1 = y0 + Math.sin(angle) * (r + 6)
                const x2 = x0 + Math.cos(angle) * (r + 18); const y2 = y0 + Math.sin(angle) * (r + 18)
                const x3 = x2 + (Math.cos(angle) > 0 ? 10 : -10); const y3 = y2
                ctx2.save(); ctx2.strokeStyle = '#6b7280'; ctx2.lineWidth = 1
                ctx2.beginPath(); ctx2.moveTo(x1, y1); ctx2.lineTo(x2, y2); ctx2.lineTo(x3, y3); ctx2.stroke()
                ctx2.font = '10px Outfit, sans-serif'; ctx2.fillStyle = '#0d1a3a'
                ctx2.textAlign = (Math.cos(angle) > 0 ? 'left' : 'right') as CanvasTextAlign; ctx2.textBaseline = 'middle' as const
                ctx2.fillText(label, x3 + (Math.cos(angle) > 0 ? 3 : -3), y3); ctx2.restore()
              }
            })
          }
        }
      })()
      chart = new win.Chart(canvas, { type: type === 'donut' ? 'doughnut' : 'pie', data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] },
        plugins: [(config as any).labelPosition && (config as any).labelPosition !== 'default' ? __arcLbl : { id: 'noopArc2' }],
        options: { responsive: true, maintainAspectRatio: false, layout: chartLayout, plugins: { legend: { display: showLegend !== false, position: legendPos as any, labels: { font: { size: 11 }, boxWidth: 10 } }, ...tooltipPlugin, tooltip: { ...tooltipPlugin.tooltip, ...tooltipFmt } }, onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      chart = new win.Chart(canvas, { type: 'scatter', data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color+'cc', pointRadius: 5 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) onRowClick(rows2[els[0].index]??{}) } : undefined } })
    } else if (type === 'mixed') {
      const dm: any = data || { labels: [], bars: [], lines: [] }
      chart = new win.Chart(canvas, { type: 'bar', data: { labels: dm.labels||[], datasets: [{ type: 'bar' as const, data: dm.bars||[], backgroundColor: color+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' }, { type: 'line' as const, data: dm.lines||[], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } }, scales: { x: { grid: { display: false } }, y: { position: 'left' as const }, y1: { grid: { display: false }, position: 'right' as const } } } })
    }
    }) // end getChart().then
    return () => { try { chart?.destroy() } catch {} }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <canvas ref={canvasRef} role="img" aria-label={comp.title} style={{ cursor: onRowClick ? 'pointer' : 'default', width: '100%', height: '100%' }} />
}

// ── CompBody ──────────────────────────────────────────────────────────────────
// ── KPI Cards (type 'kpis') — one SQL, several cards ─────────────────────────
// row mode    : every record is a card (a label column and a value column)
// column mode : the columns of the first record are the cards (column name = card title)
// auto        : one record with more than two columns → column mode, otherwise row mode
interface KpiRule { col?: string; op?: string; val?: string; val2?: string; bg?: string; color?: string; titleColor?: string; borderColor?: string; borderPos?: string; more?: { col?: string; op?: string; val?: string; val2?: string }[]; join?: string }

function kpiCondOk(card: { value: any; title?: string; row?: any }, r: { col?: string; op?: string; val?: string; val2?: string }): boolean {
  const num = (x: any) => { const s = String(x ?? '').replace(/,/g, '').trim(); return s !== '' && isFinite(Number(s)) ? Number(s) : NaN }
  const c = String(r.col ?? '').trim()
  let actual: any = card.value
  if (c) {
    if (c.toLowerCase() === 'title') actual = card.title
    else { const k = Object.keys(card.row ?? {}).find(k => k.toLowerCase() === c.toLowerCase()); actual = k ? card.row[k] : undefined }
  }
  const op = r.op || '>='
  const a = num(actual), b = num(r.val), b2 = num(r.val2)
  const sa = String(actual ?? '').trim().toLowerCase(), sb = String(r.val ?? '').trim().toLowerCase()
  const bothNum = !isNaN(a) && !isNaN(b)
  switch (op) {
    case '>':  return bothNum && a >  b
    case '>=': return bothNum && a >= b
    case '<':  return bothNum && a <  b
    case '<=': return bothNum && a <= b
    case '=':  return bothNum ? a === b : sa === sb
    case '!=': return bothNum ? a !== b : sa !== sb
    case 'between': return !isNaN(a) && !isNaN(b) && !isNaN(b2) && a >= Math.min(b, b2) && a <= Math.max(b, b2)
    case 'contains': return sb !== '' && sa.includes(sb)
  }
  return false
}

/** First rule that matches the card wins. A rule holds one condition (col/op/val) plus optional `more`
 *  conditions, joined by rule.join: 'and' (default, all must match) or 'or' (any one). */
function kpiRuleFor(card: { value: any; title?: string; row?: any }, rules?: KpiRule[]): KpiRule | undefined {
  if (!Array.isArray(rules)) return undefined
  for (const r of rules) {
    if (!r || (!r.bg && !r.color && !r.titleColor && !r.borderColor && !r.borderPos)) continue
    const conds = [r, ...(Array.isArray(r.more) ? r.more : [])]
    const ok = r.join === 'or' ? conds.some(c => kpiCondOk(card, c)) : conds.every(c => kpiCondOk(card, c))
    if (ok) return r
  }
  return undefined
}
function kpiTitleCss(config: any, d: { size: number; weight: number; spacing: string; align: string; color: string }): Record<string, any> {
  const tc = config?.kpisTitleCase
  return {
    fontSize: config?.titleFontSize ?? d.size,
    fontWeight: config?.titleBold === true ? Math.max(d.weight, 700) : (config?.titleBold === false ? 500 : d.weight),
    fontStyle: config?.kpisTitleItalic ? 'italic' : 'normal',
    textTransform: tc === 'none' ? 'none' : tc === 'lower' ? 'lowercase' : tc === 'capitalize' ? 'capitalize' : 'uppercase',
    letterSpacing: config?.kpisTitleSpacing !== undefined && config?.kpisTitleSpacing !== '' && config?.kpisTitleSpacing !== null ? `${Number(config.kpisTitleSpacing)}px` : d.spacing,
    textAlign: config?.kpisTitleAlign || d.align,
    color: d.color,
  }
}

function kpiBorderStyle(config: any, accent: string, rule?: { borderColor?: string; borderPos?: string }): Record<string, string> {
  const pos: string = rule?.borderPos || config?.kpisBorderPos || (config?.accentBorder === false ? 'none' : 'left')
  if (pos === 'none') return {}
  const w = Number(config?.kpisBorderWidth) || 3
  const v = `${w}px solid ${rule?.borderColor || config?.kpisBorderColor || accent}`
  if (pos === 'all') return { border: v }
  const side = { left: 'borderLeft', right: 'borderRight', top: 'borderTop', bottom: 'borderBottom' }[pos] || 'borderLeft'
  return { [side]: v }
}

const KPIS_PALETTE = ['#0747bd','#1D9E75','#D85A30','#D4537E','#7F77DD','#BA7517','#639922','#E24B4A']
interface KpiCard { title: string; value: any; sub?: any; delta?: any; color?: string; row: any }
function buildKpiCards(data: any, config: any): KpiCard[] {
  const rows: any[] = Array.isArray(data?.rows) ? data.rows : []
  if (!rows.length) return []
  const keys: string[] = (data?.keys?.length ? data.keys : Object.keys(rows[0] ?? {})) as string[]
  if (!keys.length) return []
  const col = (name?: string) => name ? keys.find(k => k.toLowerCase() === String(name).trim().toLowerCase()) : undefined
  const mode = config?.kpisMode && config.kpisMode !== 'auto'
    ? config.kpisMode
    : (rows.length === 1 && keys.length > 2 ? 'column' : 'row')
  const pretty = (k: string) => k.replace(/[_.]+/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())
  if (mode === 'column') {
    const r = rows[0]
    const skip = String(config?.kpisSkipCols ?? '').split(',').map((x: string) => x.trim().toLowerCase()).filter(Boolean)
    return keys.filter(k => !skip.includes(k.toLowerCase()))
      .map(k => ({ title: pretty(k), value: r[k], row: { ...r, label: pretty(k), value: r[k] } }))
  }
  const labelCol = col(config?.kpisLabelCol) ?? keys[0]
  const valueCol = col(config?.kpisValueCol)
    ?? keys.find(k => ['value','val','amount','qty','total','cnt','count'].includes(k.toLowerCase()))
    ?? keys[1] ?? keys[0]
  const subCol   = col(config?.kpisSubCol)
  const deltaCol = col(config?.kpisDeltaCol) ?? keys.find(k => ['delta','change'].includes(k.toLowerCase()))
  const colorCol = col(config?.kpisColorCol) ?? keys.find(k => ['color','colour'].includes(k.toLowerCase()))
  return rows.map(r => ({
    title: String(r[labelCol] ?? ''),
    value: r[valueCol],
    sub:   subCol   ? r[subCol]   : undefined,
    delta: deltaCol ? r[deltaCol] : undefined,
    color: colorCol ? String(r[colorCol] ?? '') || undefined : undefined,
    row: r,
  }))
}
function KpiCardsBody({ config, data, onRowClick }: { config: any; data: any; onRowClick?: (row: any) => void }) {
  const cards = buildKpiCards(data, config)
  if (!cards.length) return <div style={{ fontSize: 12, color: '#9ca3af', padding: 8 }}>No data</div>
  const perRow = Number(config?.kpisPerRow) || 0
  const minW   = Number(config?.kpisMinWidth) || 150
  const gap    = Number(config?.kpisGap) || 10
  return (
    <div style={{ display: 'grid', gap,
      gridTemplateColumns: perRow > 0 ? `repeat(${perRow}, minmax(0, 1fr))` : `repeat(auto-fit, minmax(${minW}px, 1fr))` }}>
      {cards.map((c, i) => {
        const accent = c.color
          || (config?.kpisMultiColor ? KPIS_PALETTE[i % KPIS_PALETTE.length] : (config?.accentColor || config?.color || '#0747bd'))
        const v = c.value
        const rule = kpiRuleFor(c, config?.kpisRules)
        if (config?.kpisLayout === 'panel') {
          // Panel card: a header (title) over a coloured body of lines — label · value · % badge
          const lines: any[] = Array.isArray(config?.kpisLines) ? config.kpisLines : []
          const get = (r: any, n?: string) => { if (!n) return undefined; const k = Object.keys(r ?? {}).find(k => k.toLowerCase() === String(n).trim().toLowerCase()); return k ? r[k] : undefined }
          const bodyBg = rule?.bg || accent
          const bodyFg = rule?.color || config?.valueColor || '#ffffff'
          const headFg = rule?.titleColor || config?.titleColor || accent
          const tpos = config?.kpisTitlePos || 'top'
          const inside = tpos === 'inside'
          const titleEl = (
            <div key="t" title={c.title} style={{ ...kpiTitleCss(config, { size: 13, weight: 800, spacing: '.08em', align: 'center', color: inside ? bodyFg : headFg }),
              padding: inside ? '0 0 2px' : '7px 8px', background: inside ? undefined : (config?.kpisTitleBg || undefined), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {c.title}{config?.kpisHeaderArrow ? <span style={{ fontSize: '0.75em', marginLeft: 6 }}>▶</span> : null}
            </div>
          )
          const edge = rule?.borderColor || config?.kpisBorderColor || '#e5e7eb'
          return (
            <div key={i}
              onClick={onRowClick ? () => onRowClick({ ...c.row, item: c.title, label: c.title, value: v, val: v }) : undefined}
              style={{ background: config?.cardBg || '#fff', border: `1px solid ${edge}`, borderRadius: 8, overflow: 'hidden', minWidth: 0,
                display: 'flex', flexDirection: 'column', cursor: onRowClick ? 'pointer' : 'default' }}>
              {tpos === 'top' && titleEl}
              <div style={{ background: bodyBg, color: bodyFg, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                {inside && titleEl}
                {!lines.length && <div style={{ fontSize: 11, opacity: .85 }}>Add lines in the card settings</div>}
                {lines.map((ln: any, li: number) => {
                  const lv = get(c.row, ln.valueCol)
                  const pv = get(c.row, ln.pctCol)
                  const lNum = lv !== null && lv !== undefined && lv !== '' && /^-?[\d.,]+$/.test(String(lv).trim())
                  const hasPct = pv !== null && pv !== undefined && pv !== '' && isFinite(parseFloat(String(pv)))
                  return (
                    <div key={li} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 8px', minWidth: 0 }}>
                      <span style={{ fontSize: config?.subLabelFontSize ?? 10, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', flex: '1 0 auto',
                        whiteSpace: 'nowrap' }}>{ln.label}</span>
                      <span style={{ fontSize: config?.valueFontSize ?? 15, fontWeight: 800, whiteSpace: 'nowrap' }}>
                        {lv === null || lv === undefined || lv === '' ? '--' : (lNum ? fmtNum(lv, { ...config, decimals: ln.decimals ?? config?.decimals ?? 0 }) : String(lv))}
                      </span>
                      {hasPct && <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: config?.kpisBadgeBg || '#16a34a', color: '#fff', whiteSpace: 'nowrap' }}>
                        {parseFloat(String(pv)).toFixed(1)}%
                      </span>}
                    </div>
                  )
                })}
              </div>
              {tpos === 'bottom' && titleEl}
            </div>
          )
        }
        const isNum = v !== null && v !== undefined && v !== '' && /^-?[\d.,]+$/.test(String(v).trim())
        const hasDelta = !config?.hideDelta && c.delta !== null && c.delta !== undefined && c.delta !== ''
        const up = parseFloat(String(c.delta)) >= 0                       // arrow direction
        const good = config?.kpisDeltaInvert ? !up : up                   // colour: green = good
        const subIsNum = c.sub !== null && c.sub !== undefined && /^-?[\d.,]+$/.test(String(c.sub).trim())
        const subTxt = config?.kpisSubFormat && subIsNum ? fmtNum(c.sub, config) : String(c.sub ?? '')
        const hasSub = !config?.hideSubLabel && c.sub !== null && c.sub !== undefined && String(c.sub) !== ''
        return (
          <div key={i}
            onClick={onRowClick ? () => onRowClick({ ...c.row, item: c.title, label: c.title, value: v, val: v }) : undefined}
            style={{ background: rule?.bg || config?.cardBg || '#fff', border: '1px solid #e8ecf5', borderRadius: 10,
              padding: '10px 12px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4,
              ...kpiBorderStyle(config, accent, rule),
              cursor: onRowClick ? 'pointer' : 'default' }}>
            <div title={c.title} style={{ ...kpiTitleCss(config, { size: 11, weight: 600, spacing: '.03em', align: 'left', color: rule?.titleColor || config?.titleColor || '#6b7280' }),
              order: config?.kpisTitlePos === 'bottom' ? 3 : 0, background: config?.kpisTitleBg || undefined,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</div>
            <div style={{ order: 1, fontSize: config?.valueFontSize ?? 22, fontWeight: 800, lineHeight: 1.15,
              color: rule?.color || config?.valueColor || '#0d1a3a', wordBreak: 'break-word' }}>
              {config?.prefix ? <span style={{ color: config?.prefixColor || undefined }}>{config.prefix}</span> : null}
              {v === null || v === undefined || v === '' ? '--' : (isNum ? fmtNum(v, config) : String(v))}
              {config?.suffix ? <span style={{ color: config?.suffixColor || undefined }}>{config.suffix}</span> : null}
            </div>
            {(hasDelta || hasSub) && (
              <div style={{ order: 2, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {hasDelta && (
                  <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 10,
                    background: good ? '#dcfce7' : '#fee2e2', color: good ? '#16a34a' : '#dc2626' }}>
                    {up ? '▲' : '▼'} {Math.abs(parseFloat(String(c.delta))).toFixed(1)}%
                  </span>
                )}
                {hasSub && <span style={{ fontSize: config?.subLabelFontSize ?? 10, color: config?.subLabelColor || ((rule?.bg || config?.cardBg) ? (rule?.titleColor || config?.titleColor || '#6b7280') : '#9ca3af'), opacity: 0.9,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subTxt}</span>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function CompBody({ comp, chartRefs, onRowClick, dashParams }: { comp: Component; chartRefs: any; onRowClick?: (rowData: any) => void; dashParams?: DashParam[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { type, config, data } = comp

  useEffect(() => {
    const CHART_TYPES = ['bar','donut','line','area','pie','scatter','mixed']
    if (!CHART_TYPES.includes(type) || !canvasRef.current) return
    const win = window as any
    if (!win.Chart) return
    // Destroy existing chart (by ref or canvas lookup)
    if (chartRefs.current[comp.id]) { try { chartRefs.current[comp.id].destroy() } catch {} delete chartRefs.current[comp.id] }
    const existing = win.Chart.getChart?.(canvasRef.current)
    if (existing) { try { existing.destroy() } catch {} }
    const d = (data as any) || { labels: [], values: [] }
    const color = config.color || '#0747bd'
    const PALETTE2: string[] = ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50']
    // Display options
    const _showLabels  = !!(config as any).showLabels
    const _showLegend  = !!(config as any).showLegend
    const _multiColor  = !!(config as any).multiColor
    const _stacked     = !!(config as any).stacked
    const _showGrid    = (config as any).showGrid    !== false
    const _showTooltip = (config as any).showTooltip !== false
    const _dualAxis    = !!(config as any).dualAxis
    const _barColors   = _multiColor ? PALETTE2.slice(0, (d.values||[]).length) : color
    const _gridColor   = _showGrid ? 'rgba(0,0,0,.06)' : 'transparent'
    const _legendPos   = (config as any).legendPosition || 'top'
    const _chartLayout = { padding: { left: 0, right: 0, top: 24, bottom: 16 } }
    const _tickFmt     = (v: any) => fmtNum(v, config)
    const _yAxis       = { min: 0, grid: { display: _showGrid, color: _gridColor }, ticks: { font: { size: 10 }, color: '#0d1a3a', callback: _tickFmt } }
    const _xAxis        = { grid: { display: false }, offset: true, ticks: { font: { size: 10 }, color: '#0d1a3a', maxRotation: 0, minRotation: 0, autoSkip: true, autoSkipPadding: 20 } }
    const _xLabelPlugin = { id: 'cssXLabels2Noop' }   // native x labels (old custom plugin hid first/last and drew labels twice)
    const _ttPlugin    = _showTooltip ? {} : { tooltip: { enabled: false } }
    const _ttFmt       = { callbacks: { label: (ctx: any) => `${ctx.dataset.label || ''} ${_tickFmt(ctx.raw)}`.trim() } }
    const _labelPlugin = _showLabels ? {
      id: 'cssDataLabels2',
      afterDatasetsDraw: (ch: any) => {
        const ctx2 = ch.ctx
        const chartType2 = ch.config.type
        const placed2: { x: number; y: number; w: number }[] = []
        ch.data.datasets.forEach((_: any, di: number) => {
          const meta = ch.getDatasetMeta(di)
          meta.data.forEach((el: any, i: number) => {
            const rawVal = ch.data.datasets[di].data[i]
            if (rawVal == null) return
            const lbl = _tickFmt(rawVal)
            const props = el.getProps(['x','y','width','height'], true)
            ctx2.save()
            ctx2.font = 'bold 11px Outfit, sans-serif'
            ctx2.textAlign = 'center'
            if (chartType2 === 'bar') {
              const barH = Math.abs(props.height ?? 0)
              const inside = barH > 30
              ctx2.textBaseline = inside ? 'middle' : 'bottom'
              ctx2.fillStyle = inside ? '#fff' : '#374151'
              ctx2.fillText(lbl, props.x, inside ? (props.y + barH / 2) : (props.y - 4))
            } else {
              const tw = ctx2.measureText(lbl).width
              const above = di % 2 === 0
              let labelY = above ? props.y - 10 : props.y + 18
              const overlaps = placed2.some(p => Math.abs(p.x - props.x) < (tw / 2 + p.w / 2 + 4) && Math.abs(p.y - labelY) < 14)
              if (overlaps) labelY = above ? props.y + 18 : props.y - 10
              placed2.push({ x: props.x, y: labelY, w: tw })
              ctx2.textBaseline = 'middle'
              ctx2.fillStyle = '#374151'
              ctx2.fillText(lbl, props.x, labelY)
            }
            ctx2.restore()
          })
        })
      }
    } : { id: 'noop2' }
    const onChartClick = onRowClick ? (_: any, elements: any[]) => {
      if (!elements.length) return
      const idx = elements[0].index
      const label = (d.labels||[])[idx] ?? ''; const value = (d.values||[])[idx] ?? 0
      onRowClick({ item: label, label, value: String(value), val: value })
    } : undefined
    if (type === 'bar') {
      const barDatasets = d.series
        ? d.series.map((s: any, si: number) => ({
            label: s.name, data: s.values,
            backgroundColor: PALETTE2[si % PALETTE2.length],
            borderRadius: _stacked ? 0 : 4,
            borderSkipped: false,
            stack: _stacked ? 'stack0' : `s${si}`,
          }))
        : [{ data: d.values||[], backgroundColor: _barColors, borderRadius: 4, borderSkipped: false }]
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d.labels||[], datasets: barDatasets },
        plugins: [...(_showLabels ? [_labelPlugin] : []), _xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: _chartLayout,
          plugins: { legend: { display: d.series ? true : _showLegend, position: _legendPos as any }, ..._ttPlugin, tooltip: { ..._ttPlugin.tooltip, ..._ttFmt, mode: 'index' as const, intersect: false } },
          scales: { x: { ..._xAxis, offset: true, stacked: _stacked }, y: { ..._yAxis, stacked: _stacked } },
          onClick: onChartClick }
      })
    } else if (type === 'line' || type === 'area') {
      const lineDatasets = d.series
        ? d.series.map((s: any, si: number) => ({
            label: s.name, data: s.values,
            borderColor: PALETTE2[si % PALETTE2.length],
            backgroundColor: type==='area' ? PALETTE2[si % PALETTE2.length]+'33' : 'transparent',
            fill: type==='area', tension: 0.4, pointRadius: 3,
            pointBackgroundColor: PALETTE2[si % PALETTE2.length],
            yAxisID: _dualAxis ? (si === 0 ? 'y' : 'y1') : 'y'
          }))
        : [{ label: undefined as any, data: d.values||[], borderColor: color, backgroundColor: type==='area' ? color+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, clip: false, pointBackgroundColor: color, yAxisID: 'y' }]
      const dualScales = _dualAxis && d.series?.length > 1 ? {
        x: _xAxis,
        y:  { ..._yAxis, position: 'left' as const, title: { display: true, text: d.series[0]?.name || '', font: { size: 10 } } },
        y1: { ..._yAxis, position: 'right' as const, grid: { drawOnChartArea: false }, title: { display: true, text: d.series[1]?.name || '', font: { size: 10 } } }
      } : { x: _xAxis, y: _yAxis }
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'line',
        data: { labels: d.labels||[], datasets: lineDatasets },
        plugins: [...(_showLabels ? [_labelPlugin] : []), _xLabelPlugin],
        options: { responsive: true, maintainAspectRatio: false, layout: _chartLayout, plugins: { legend: { display: d.series ? true : _showLegend, position: _legendPos as any }, ..._ttPlugin, tooltip: { ..._ttPlugin.tooltip, ..._ttFmt } }, scales: dualScales, onClick: onChartClick }
      })
    } else if (type === 'donut' || type === 'pie') {
      const _lpos = (config as any).labelPosition || 'default'
      const __arcLbl2 = _lpos === 'default' ? { id: 'noopArc3' } : {
        id: 'cssArcLbl2',
        afterDatasetsDraw: (ch: any) => {
          const ctx2 = ch.ctx; const ds = ch.data.datasets[0]
          const total = (ds.data as number[]).reduce((a: number, b: number) => a + b, 0)
          ch.getDatasetMeta(0).data.forEach((el: any, i: number) => {
            const val = ds.data[i] as number; if (!val) return
            const pct = Math.round((val / total) * 100); if (pct <= 3) return
            const label = `${_tickFmt(val)} (${pct}%)`
            if (_lpos === 'inside') {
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
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: type === 'donut' ? 'doughnut' : 'pie',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE2, hoverOffset: 4 }] },
        plugins: _lpos !== 'default' ? [__arcLbl2] : [],
        options: { responsive: true, maintainAspectRatio: false, layout: _chartLayout, plugins: { legend: { display: _showLegend !== false, position: _legendPos as any, labels: { font: { size: 11 }, boxWidth: 10 } }, ..._ttPlugin, tooltip: { ..._ttPlugin.tooltip, ..._ttFmt } }, onClick: onChartClick }
      })

    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'scatter',
        data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color+'cc', pointRadius: 5 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { color: 'rgba(0,0,0,.04)' } }, y: { grid: { color: 'rgba(0,0,0,.04)' } } }, onClick: onRowClick ? (_: any, elements: any[]) => { if (elements.length) onRowClick(rows2[elements[0].index] ?? {}) } : undefined }
      })
    } else if (type === 'mixed') {
      const d2 = (data as any) || { labels: [], bars: [], lines: [] }
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d2.labels||[], datasets: [
          { type: 'bar' as const, data: d2.bars||[], backgroundColor: color+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' },
          { type: 'line' as const, data: d2.lines||[], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }
        ]},
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } }, scales: { x: { grid: { display: false } }, y: { position: 'left' }, y1: { grid: { display: false }, position: 'right' } } }
      })
    }
    return () => { try { chartRefs.current[comp.id]?.destroy(); delete chartRefs.current[comp.id] } catch {} }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, type, config.color])

  // ── Icon helper (shared by kpi + number renderers) ────────────────────────
  const _iconUrl      = (config as any).iconUrl ?? ''
  const _iconBg       = (config as any).iconBg ?? '#f3f4f6'
  const _iconPosition = (config as any).iconPosition ?? 'none'
  const _iconSz       = (config as any).iconSize ?? 40
  const iconPosition  = _iconPosition
  const iconEl = _iconUrl && _iconPosition !== 'none' ? (
    <div style={{ width: _iconSz, height: _iconSz, borderRadius: '50%', background: _iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: _iconSz * 0.5 }}>
      {(_iconUrl.startsWith('http') || _iconUrl.startsWith('/') || _iconUrl.startsWith('data:'))
        ? <img src={_iconUrl} alt="" style={{ width: _iconSz * 0.6, height: _iconSz * 0.6, objectFit: 'contain' as const }} />
        : <span>{_iconUrl}</span>
      }
    </div>
  ) : null

  if (type === 'number') {
    const d: any = data || {}
    const val = d.value ?? '—'
    const labelText = d.label ?? ''
    const prefix  = d.prefix  != null ? String(d.prefix)  : (config.prefix  || '')
    const suffix  = d.suffix  != null ? String(d.suffix)  : (config.suffix  || '')
    const strVal  = String(val)
    const isNumeric = val !== '—' && /^-?[\d.,]+$/.test(strVal.trim())
    const valueColor    = config.valueColor    || '#0d1a3a'
    const prefixColor   = config.prefixColor   || valueColor
    const suffixColor   = config.suffixColor   || valueColor
    const subLabelColor = config.subLabelColor || '#9ca3af'
    const titleAlign    = (config as any).titleAlign    || 'left'
    const subLabelAlign = (config as any).subLabelAlign || 'left'
    const subLabelBold  = (config as any).subLabelBold  || false
    const numContent = (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: (config as any).valueFontSize ?? 36, fontWeight: 800, lineHeight: 1, textAlign: titleAlign as any }}>
          {prefix && <span style={{ color: prefixColor, fontSize: ((config as any).valueFontSize ?? 36) * 0.6 }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor, fontSize: ((config as any).valueFontSize ?? 36) * 0.6 }}>{suffix}</span>}
        </div>
        {labelText && (
          <div style={{ marginTop: 6, fontSize: (config as any).subLabelFontSize ?? 11, color: subLabelColor, fontWeight: subLabelBold ? 700 : 400, textAlign: subLabelAlign as any }}>
            {labelText}
          </div>
        )}
      </div>
    )
    if (iconPosition === 'top') return (
      <div style={{ display:'flex', flexDirection:'column', gap: 8 }}>
        {iconEl}{numContent}
      </div>
    )
    return (
      <div style={{ display:'flex', alignItems:'center', gap:12, flexDirection: iconPosition === 'right' ? 'row-reverse' : 'row' }}>
        {iconEl}{numContent}
      </div>
    )
  }
  if ((type as string) === 'kpis') return <KpiCardsBody config={config} data={data} onRowClick={onRowClick} />
  if (type === 'kpi') {
    const d: any = data || {}
    const val = d.value ?? '—'
    const delta = d.delta
    // SQL result columns override config — SQL wins, config is fallback
    const prefix  = d.prefix  != null ? String(d.prefix)  : (config.prefix  || '')
    const suffix  = d.suffix  != null ? String(d.suffix)  : (config.suffix  || '')
    const subText = d.desc    != null ? String(d.desc)    : (config.deltaLabel || '')
    // If SQL returned a pre-formatted string (non-numeric), use it directly
    // Only apply fmtNum if value is a pure number — strings like '4 / 6,20,141' should render as-is
    const strVal = String(val)
    const isNumeric = val !== '—' && /^-?[\d.,]+$/.test(strVal.trim())
    const display = val === '—' ? '—' : prefix + (isNumeric ? fmtNum(val, config) : strVal) + suffix
    const up = parseFloat(delta) >= 0
    const valueColor    = config.valueColor    || '#0d1a3a'
    const prefixColor   = config.prefixColor   || valueColor
    const suffixColor   = config.suffixColor   || valueColor
    const subLabelColor = config.subLabelColor || '#9ca3af'
    const titleAlign    = (config as any).titleAlign    || 'left'
    const subLabelAlign = (config as any).subLabelAlign || 'left'
    const subLabelBold  = (config as any).subLabelBold  || false
    const kpiContent = (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: (config as any).valueFontSize ?? 28, fontWeight: 800, lineHeight: 1, textAlign: titleAlign as any }}>
          {prefix && <span style={{ color: prefixColor }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor }}>{suffix}</span>}
        </div>
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, justifyContent: subLabelAlign === 'center' ? 'center' : subLabelAlign === 'right' ? 'flex-end' : 'flex-start' }}>
          {!config.hideDelta && delta !== null && delta !== undefined && (
            <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 10, background: up ? '#dcfce7' : '#fee2e2', color: up ? '#16a34a' : '#dc2626' }}>
              {up ? '▲' : '▼'} {Math.abs(parseFloat(delta)).toFixed(1)}%
            </span>
          )}
          {!config.hideSubLabel && subText && <span style={{ fontSize: (config as any).subLabelFontSize ?? 11, color: subLabelColor, fontWeight: subLabelBold ? 700 : 400 }}>{subText}</span>}
        </div>
      </div>
    )
    // Sparkline SVG
    const sparkVals: number[] = d.sparkValues ?? []
    const sparklineEl = config.sparkline && sparkVals.length > 1 ? (() => {
      const W = 300; const H = 40
      const mn = Math.min(...sparkVals); const mx = Math.max(...sparkVals)
      const range = mx - mn || 1
      const pts = sparkVals.map((v, i) => {
        const x = (i / (sparkVals.length - 1)) * W
        const y = H - ((v - mn) / range) * (H - 4) - 2
        return `${x},${y}`
      }).join(' ')
      const lineColor = (config as any).sparklineColor || config.valueColor || '#0747bd'
      return (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 40, display: 'block', marginTop: 4 }} preserveAspectRatio="none">
          <polyline points={pts} fill="none" stroke={lineColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
        </svg>
      )
    })() : null

    if (iconPosition === 'top') return (
      <div style={{ display:'flex', flexDirection:'column', gap: 8 }}>
        {iconEl}{kpiContent}{sparklineEl}
      </div>
    )
    return (
      <div style={{ display:'flex', flexDirection:'column' }}>
        <div style={{ display:'flex', alignItems:'center', gap:12, flexDirection: iconPosition === 'right' ? 'row-reverse' : 'row' }}>
          {iconEl}{kpiContent}
        </div>
        {sparklineEl}
      </div>
    )
  }
  if (['bar','donut','line','area','pie','scatter','mixed'].includes(type)) {
    const chartKey = `${comp.id}-${type}-${JSON.stringify(data)?.length ?? 0}`
    return <div style={{ position: 'relative', height: 180 }}><ChartCanvas key={chartKey} comp={comp} onRowClick={onRowClick} /></div>
  }
  if (type === 'list') {
    const rows: any[] = Array.isArray(data) ? data : []
    const lblColor = (config as any).labelColor || '#0d1a3a'
    const lblBold  = (config as any).labelBold  ? 700 : 400
    const lblSize  = (config as any).labelSize  || 12
    const valColor = (config as any).valueColor2 || '#374151'
    const valBold  = (config as any).valueBold  ? 700 : 400
    const valSize  = (config as any).valueSize  || 12
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }} style={{ display: 'flex', alignItems: 'center', padding: '6px 0', borderBottom: i < rows.length-1 ? '1px solid #f3f4f6' : 'none', gap: 8, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 18, color: '#d1d5db', textAlign: 'right', flexShrink: 0, fontSize: 11 }}>{i+1}</span>
            <span style={{ flex: 1, color: lblColor, fontWeight: lblBold, fontSize: lblSize }}>{r.name}</span>
            <span style={{ color: valColor, fontWeight: valBold, fontSize: valSize, fontVariantNumeric: 'tabular-nums' }}>{/^-?[\d.,]+$/.test(String(r.value ?? "").trim()) ? fmtNum(r.value, config) : String(r.value ?? "")}</span>
            {r.badge && <span style={{ padding: '2px 7px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: r.btype==='green'?'#dcfce7':r.btype==='amber'?'#fef3c7':r.btype==='red'?'#fee2e2':'#dbeafe', color: r.btype==='green'?'#16a34a':r.btype==='amber'?'#b45309':r.btype==='red'?'#dc2626':'#1d4ed8' }}>{r.badge}</span>}
          </div>
        ))}
      </div>
    )
  }
  if (type === 'table') {
    const d: any = data || {}
    const cfg: any = comp.config || {}
    const showCaption = cfg.showCaption !== false  // default true
    // Use SQL alias names (headers from parseCompData) or fallback to columns config
    const cols: string[] = d.headers?.length ? d.headers : (cfg.columns || Object.keys((d.rows||[[]])[0]||{}))
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          {showCaption && (
            <thead><tr>{cols.map((c:string) => <th key={c} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e8f0', whiteSpace: 'nowrap' }}>{c}</th>)}</tr></thead>
          )}
          <tbody>{(d.rows||[]).map((row: string[], i: number) => (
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
    const rows: any[] = Array.isArray(data) ? data : []
    const color = config.color || '#0747bd'
    const lblColor2 = (config as any).labelColor || '#6b7280'
    const lblBold2  = (config as any).labelBold  ? 700 : 400
    const lblSize2  = (config as any).labelSize  || 12
    const valColor2 = (config as any).valueColor2 || '#374151'
    const valBold2  = (config as any).valueBold  ? 700 : 400
    const valSize2  = (config as any).valueSize  || 12
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 80, color: lblColor2, fontWeight: lblBold2, fontSize: lblSize2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0 }}>{r.label}</span>
            <div style={{ flex: 1, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${r.pct}%`, height: '100%', background: color, borderRadius: 3, transition: 'width .4s' }} />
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
    const lblColor3 = (config as any).labelColor || '#6b7280'
    const lblBold3  = (config as any).labelBold  ? 700 : 400
    const lblSize3  = (config as any).labelSize  || 12
    const valColor3 = (config as any).valueColor2 || '#0d1a3a'
    const valBold3  = (config as any).valueBold  ? 700 : 400
    const valSize3  = (config as any).valueSize  || 12
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: i<rows.length-1?'1px solid #f3f4f6':'none', cursor: onRowClick ? 'pointer' : 'default' }}>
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
    return <TabsPreview comp={comp} dashParams={dashParams} />
  }
  return <div style={{ color: '#9ca3af', fontSize: 12 }}>No data</div>
}

function TabsPreview({ comp, dashParams }: { comp: Component; dashParams?: DashParam[] }) {
  const { app } = useAuthStore()
  const config: any = comp.config ?? {}
  const tabItems: any[] = config?.tabItems ?? []
  const [activeTab, setActiveTab] = useState(0)
  const [tabComps, setTabComps] = useState<Record<number, any>>({})
  const [loading, setLoading] = useState<Record<number, boolean>>({})
  const chartRefs = useRef<Record<string, any>>({})
  const tab = tabItems[activeTab]

  // filters or a tab's SQL / type changed → every tab runs again
  const paramsKey = JSON.stringify((dashParams ?? []).map(p => `${p.key}=${p.value}`))
  const tabsKey = JSON.stringify(tabItems.map(t => `${t.compType}|${t.sql}|${t.staticHtml ?? ''}`))
  useEffect(() => { setTabComps({}) }, [paramsKey, tabsKey])

  useEffect(() => {
    if (!tab || tabComps[activeTab]) return
    const type = tab.compType || 'table'
    const id = `${comp.id}_tab_${activeTab}`
    const cfg = Object.keys(tab.config || {}).length ? tab.config : config
    const parse = (rows: any[]) => designerParseCompData ? designerParseCompData(type, rows) : { rows }
    if (tab.staticHtml?.trim()) {
      setTabComps(d => ({ ...d, [activeTab]: { id, type: 'text', title: '', sql: '', config: { ...cfg, staticHtml: tab.staticHtml }, data: { content: tab.staticHtml } } }))
      return
    }
    if (!tab.sql?.trim() || !app) {
      setTabComps(d => ({ ...d, [activeTab]: { id, type, title: '', sql: '', config: cfg, data: parse([]) } }))
      return
    }
    let dead = false
    const idx = activeTab
    const bind: Record<string, any> = {}
    for (const p of (dashParams ?? [])) bind[p.key] = p.value
    setLoading(l => ({ ...l, [idx]: true }))
    runDashboardQuery(app, tab.sql, withAppVars(tab.sql, bind))
      .then(r => {
        if (dead) return
        if (r.data?.status === false) {
          setTabComps(d => ({ ...d, [idx]: { id, type, title: '', sql: tab.sql, config: cfg, error: String(r.data.message || 'Query error') } }))
          return
        }
        const rows: any[] = r.data?.rows ?? []
        setTabComps(d => ({ ...d, [idx]: { id, type, title: '', sql: tab.sql, config: cfg, data: parse(rows) } }))
      })
      .catch((e: any) => { if (!dead) setTabComps(d => ({ ...d, [idx]: { id, type, title: '', sql: tab.sql, config: cfg, error: e?.response?.data?.message || e?.message || 'Query failed' } })) })
      .finally(() => setLoading(l => ({ ...l, [idx]: false })))
    return () => { dead = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, paramsKey, tabsKey, app, tabComps[activeTab] === undefined])

  const active = tabComps[activeTab]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e5e8f0', marginBottom: 8, flexShrink: 0 }}>
        {tabItems.map((t: any, i: number) => (
          <button key={i} onClick={e => { e.stopPropagation(); setActiveTab(i) }}
            style={{ padding: '5px 14px', fontSize: 12, border: 'none', borderBottom: activeTab===i ? '2px solid #0747bd' : '2px solid transparent',
              marginBottom: -2, background: 'none', cursor: 'pointer', fontWeight: activeTab===i ? 600 : 400,
              color: activeTab===i ? '#0747bd' : '#6b7280' }}>
            {t.label || `Tab ${i+1}`}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative' }}>
        {!tab ? <div style={{ color: '#9ca3af', fontSize: 12, textAlign: 'center', paddingTop: 12 }}>No tabs configured</div>
         : loading[activeTab] || !active ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
         : active.error ? <div style={{ color: '#ca0c45', fontSize: 11 }}>{active.error}</div>
         : active.type === 'tabs' ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Tabs inside Tabs is not supported</div>
         : <CompBody comp={active} chartRefs={chartRefs} dashParams={dashParams} />}
      </div>
    </div>
  )
}

// ── Modals ────────────────────────────────────────────────────────────────────
function Modal({ title, children, onClose, footer }: any) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 }}
>
      <div style={{ background: '#fff', borderRadius: 14, padding: 24, width: 680, maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 700, fontSize: 15, color: '#0d1a3a' }}>{title}</span>
          <button onClick={onClose} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 18, color: '#9ca3af' }}>✕</button>
        </div>
        {children}
        {footer && <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 8, borderTop: '1px solid #f3f4f6' }}>{footer}</div>}
      </div>
    </div>
  )
}

const FL = ({ label, children }: any) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
    <label style={{ fontSize: 12, color: '#6b7280' }}>{label}</label>
    {children}
  </div>
)
const FRow  = ({ children }: any) => <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>{children}</div>
const FRow3 = ({ children }: any) => <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>{children}</div>
const FRow4 = ({ children }: any) => <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 10 }}>{children}</div>
const inp: any = { width: '100%', padding: '8px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', color: '#0d1a3a', background: '#fff', boxSizing: 'border-box' as any }
const BtnPrim = ({ onClick, children }: any) => <button onClick={onClick} style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: '#0747bd', color: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600 }}>{children}</button>
const BtnSec  = ({ onClick, children }: any) => <button onClick={onClick} style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #e5e8f0', background: '#fff', color: '#374151', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>{children}</button>

// ── DashComp — lightweight component card for inside containers ──────────────
function DashComp({ comp, onEdit, onDelete }: { comp: Component; onEdit?: () => void; onDelete?: () => void }) {
  return (
    <div style={{ background:'#f8fafc', border:'1px solid #e5e7eb', borderRadius:6, padding:'8px 10px', position:'relative', fontSize:12 }}>
      <div style={{ fontWeight:600, color:'#374151', marginBottom:2, paddingRight: (onEdit||onDelete) ? 40 : 0 }}>{comp.title}</div>
      <div style={{ color:'#94a3b8', fontSize:11 }}>{comp.type}</div>
      {(onEdit || onDelete) && (
        <div style={{ position:'absolute', top:4, right:4, display:'flex', gap:2 }}>
          {onEdit && <button onClick={onEdit} style={{ fontSize:10, padding:'1px 5px', border:'none', background:'#e0e7ff', color:'#3730a3', borderRadius:3, cursor:'pointer' }}>✏</button>}
          {onDelete && <button onClick={onDelete} style={{ fontSize:10, padding:'1px 5px', border:'none', background:'#fee2e2', color:'#ef4444', borderRadius:3, cursor:'pointer' }}>✕</button>}
        </div>
      )}
    </div>
  )
}

// ── EditContainerModal ────────────────────────────────────────────────────────
function EditContainerModal({ container, onClose, onSave }: { container: DashContainer; onClose: () => void; onSave: (c: DashContainer) => void }) {
  const [ec, setEc] = useState<DashContainer>({ ...container })
  const patch = (p: Partial<DashContainer>) => setEc(prev => ({ ...prev, ...p }))
  const IS: React.CSSProperties = { width:'100%', padding:'6px 10px', border:'1px solid #d1d5db', borderRadius:6, fontSize:13, outline:'none', fontFamily:'Outfit,sans-serif' }
  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:2000, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div style={{ background:'#fff', borderRadius:12, width:'min(500px,96vw)', maxHeight:'90vh', display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
        <div style={{ padding:'13px 20px', borderBottom:'1px solid #e5e7eb', display:'flex', justifyContent:'space-between', alignItems:'center', background:'#f8fafc', borderRadius:'12px 12px 0 0', flexShrink:0 }}>
          <span style={{ fontWeight:700, fontSize:15, color:'#0d1a3a' }}>Edit Container</span>
          <button onClick={onClose} style={{ background:'none', border:'none', fontSize:18, cursor:'pointer', color:'#6b7280' }}>✕</button>
        </div>
        <div style={{ flex:1, overflow:'auto', padding:'16px 20px', display:'flex', flexDirection:'column', gap:12 }}>
          {/* Title */}
          <div>
            <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>TITLE</label>
            <input style={IS} value={ec.title ?? ''} onChange={e => patch({ title: e.target.value })} placeholder="Container title" />
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
            <div>
              <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>BACKGROUND</label>
              <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                <input type="color" value={ec.background ?? '#ffffff'} onChange={e => patch({ background: e.target.value })} style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:2 }} />
                <input style={{ ...IS, flex:1 }} value={ec.background ?? '#ffffff'} onChange={e => patch({ background: e.target.value })} />
              </div>
            </div>
            <div>
              <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>TITLE COLOR</label>
              <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                <input type="color" value={ec.titleColor ?? '#374151'} onChange={e => patch({ titleColor: e.target.value })} style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:2 }} />
                <input style={{ ...IS, flex:1 }} value={ec.titleColor ?? '#374151'} onChange={e => patch({ titleColor: e.target.value })} />
              </div>
            </div>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:10 }}>
            <div>
              <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>BORDER RADIUS</label>
              <input type="number" min={0} max={32} style={IS} value={ec.borderRadius ?? 8} onChange={e => patch({ borderRadius: Number(e.target.value) })} />
            </div>
            <div>
              <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>PADDING</label>
              <input type="number" min={0} max={48} style={IS} value={ec.padding ?? 12} onChange={e => patch({ padding: Number(e.target.value) })} />
            </div>
            <div>
              <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>GAP</label>
              <input type="number" min={0} max={32} style={IS} value={ec.gap ?? 8} onChange={e => patch({ gap: Number(e.target.value) })} />
            </div>
          </div>
          <div>
            <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>BORDER</label>
            <input style={IS} value={ec.border ?? '1px solid #e5e7eb'} onChange={e => patch({ border: e.target.value })} placeholder="e.g. 1px solid #e5e7eb" />
          </div>
          <div>
            <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:4 }}>BOX SHADOW</label>
            <input style={IS} value={ec.boxShadow ?? ''} onChange={e => patch({ boxShadow: e.target.value })} placeholder="e.g. 0 2px 8px rgba(0,0,0,.1)" />
          </div>
          <div>
            <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', fontSize:13, color:'#374151' }}>
              <input type="checkbox" checked={!!ec.titleBold} onChange={e => patch({ titleBold: e.target.checked })} />
              Title Bold
            </label>
          </div>
        </div>
        <div style={{ padding:'12px 20px', borderTop:'1px solid #e5e7eb', display:'flex', justifyContent:'flex-end', gap:8, flexShrink:0 }}>
          <button onClick={onClose} style={{ padding:'7px 18px', borderRadius:8, border:'1px solid #e5e7eb', background:'#fff', color:'#374151', fontSize:13, cursor:'pointer' }}>Cancel</button>
          <button onClick={() => onSave(ec)} style={{ padding:'7px 18px', borderRadius:8, border:'none', background:'#0747bd', color:'#fff', fontSize:13, fontWeight:600, cursor:'pointer' }}>Save</button>
        </div>
      </div>
    </div>
  )
}

function AddDashModal({ onClose, onAdd }: any) {
  const [name, setName] = useState('New Dashboard')
  const [color, setColor] = useState('#0747bd')
  return (
    <Modal title="New dashboard" onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => { const rid = uid(); onAdd({ id: uid(), name, color, gridCols: 24, params: [{ key: 'date', label: 'Date', type: 'date', value: new Date().toISOString().slice(0,10) }], rows: [{ id: rid, components: [] }], components: [] }) }}>Create</BtnPrim></>}>
      <FRow><FL label="Name"><input value={name} onChange={e => setName(e.target.value)} style={inp} /></FL>
      <FL label="Accent color"><input type="color" value={color} onChange={e => setColor(e.target.value)} style={{ ...inp, height: 36, padding: 2, cursor: 'pointer' }} /></FL></FRow>
    </Modal>
  )
}

function DashSettingsModal({ dash, onClose, onSave }: any) {
  const [d, setD] = useState<Dashboard>({ ...dash, params: dash.params.map((p: DashParam) => ({ ...p })) })
  const set = (k: string, v: any) => setD(prev => ({ ...prev, [k]: v }))
  const setParam = (i: number, k: string, v: string) => setD(prev => ({ ...prev, params: prev.params.map((p, pi) => pi === i ? { ...p, [k]: v } : p) }))
  return (
    <Modal title={`Settings — ${d.name}`} onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => onSave(d)}>Save</BtnPrim></>}>
      <FRow>
        <FL label="Dashboard name"><input value={d.name} onChange={e => set('name', e.target.value)} style={inp} /></FL>
        <FL label="Accent color"><input type="color" value={d.color} onChange={e => set('color', e.target.value)} style={{ ...inp, height: 36, padding: 2, cursor: 'pointer' }} /></FL>
      </FRow>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid #f3f4f6', marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Cache</span>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={d.useCache !== false}
            onChange={e => set('useCache', e.target.checked)}
            style={{ width: 14, height: 14, accentColor: '#0747bd', cursor: 'pointer' }}
          />
          <span style={{ fontSize: 12, color: '#6b7280' }}>
            {d.useCache !== false
              ? 'Enabled — component data cached for faster load'
              : 'Disabled — always re-query from DB on open'}
          </span>
        </label>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid #f3f4f6', marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Fit to screen</span>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input type="checkbox" checked={!!d.fitScreen} onChange={e => set('fitScreen', e.target.checked)}
            style={{ width: 14, height: 14, accentColor: '#0747bd', cursor: 'pointer' }} />
          <span style={{ fontSize: 12, color: '#6b7280' }}>
            {d.fitScreen ? 'On — in css-app the rows share the screen height (no scrolling)' : 'Off — fixed row height, the page scrolls when it is taller than the screen'}
          </span>
        </label>
      </div>
      <FL label="Parameters (used as {{key}} in SQL)">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 100px 28px', gap: 6 }}>
            {['Key','Label','Type',''].map(h => <span key={h} style={{ fontSize: 10, color: '#9ca3af', textTransform: 'uppercase', padding: '0 2px' }}>{h}</span>)}
          </div>
          {d.params.map((p: DashParam, i: number) => (
            <div key={i} style={{ border: '1px solid #e5e8f0', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr 100px 28px', gap: 6, alignItems: 'center' }}>
                <input value={p.key} onChange={e => setParam(i,'key',e.target.value)} style={{ ...inp, fontFamily: 'monospace', fontSize: 11 }} placeholder="key" />
                <input value={p.label} onChange={e => setParam(i,'label',e.target.value)} style={inp} placeholder="Label" />
                <select value={p.type} onChange={e => setParam(i,'type',e.target.value as ParamType)} style={inp}>
                  {(['date','select','text','number'] as ParamType[]).map(t => <option key={t}>{t}</option>)}
                </select>
                <button onClick={() => setD(prev => ({ ...prev, params: prev.params.filter((_,pi) => pi !== i) }))}
                  style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#ca0c45', fontSize: 14, padding: 0 }}>✕</button>
              </div>
              {/* Default value */}
              <FL label="Default value">
                <input value={p.value} onChange={e => setParam(i,'value',e.target.value)} style={inp} placeholder={p.type === 'date' ? 'YYYY-MM-DD or TODAY-7' : 'default value'} />
              </FL>
              {/* SQL — for select type: query that returns options */}
              {p.type === 'select' && (
                <FL label="Options SQL (SELECT val, label FROM ... — leave blank for static options)">
                  <textarea value={p.sql||''} onChange={e => setParam(i,'sql',e.target.value)}
                    style={{ ...inp, height: 56, resize: 'vertical', fontFamily: 'monospace', fontSize: 11, whiteSpace: 'pre' }}
                    placeholder={"SELECT branchname AS val, branchname AS label FROM branch ORDER BY branchname"} />
                </FL>
              )}
              {/* Static options — for select without SQL */}
              {p.type === 'select' && !p.sql?.trim() && (
                <FL label="Static options (comma-separated)">
                  <input value={p.options||''} onChange={e => setParam(i,'options',e.target.value)} style={inp} placeholder="ALL,Option A,Option B" />
                </FL>
              )}
              {/* Expression — JS expression for computed default */}
              <FL label="Expression — app variable or JS (e.g. login_branch or new Date().toISOString().slice(0,10))">
                <input value={p.expression||''} onChange={e => setParam(i,'expression',e.target.value)} style={{ ...inp, fontFamily: 'monospace', fontSize: 11 }}
                  placeholder="login_branch  or  new Date().toISOString().slice(0,10)" />
              </FL>
            </div>
          ))}
          <button onClick={() => setD(prev => ({ ...prev, params: [...prev.params, { key: 'p'+uid().slice(0,4), label: 'Param', type: 'text', value: '', sql: '', expression: '' }] }))}
            style={{ border: '1px dashed #d1d5db', background: 'none', borderRadius: 8, padding: '7px', fontSize: 12, color: '#9ca3af', cursor: 'pointer' }}>+ Add parameter</button>
        </div>
      </FL>
    </Modal>
  )
}

const COMP_TYPES: { t: CompType; label: string; icon: React.ReactNode }[] = [
  { t:'kpi',      label:'KPI Card',    icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="10" width="5" height="10" rx="1"/><rect x="9.5" y="6" width="5" height="14" rx="1"/><rect x="16" y="3" width="5" height="17" rx="1"/></svg> },
  { t:'kpis',     label:'KPI Cards',   icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg> },
  { t:'number',   label:'Big Number',  icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><text x="3" y="18" fontSize="16" fontWeight="bold" fill="currentColor" stroke="none">42</text></svg> },
  { t:'bar',      label:'Bar Chart',   icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><line x1="4" y1="20" x2="20" y2="20"/><rect x="5" y="12" width="4" height="8" rx="1"/><rect x="11" y="6" width="4" height="14" rx="1"/><rect x="17" y="9" width="4" height="11" rx="1"/></svg> },
  { t:'line',     label:'Line Chart',  icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><polyline points="3 17 8 10 13 13 21 5"/></svg> },
  { t:'area',     label:'Area Chart',  icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><polyline points="3 17 8 10 13 13 21 5"/><path d="M3 17 L3 20 L21 20 L21 5 L13 13 L8 10 Z" fill="currentColor" opacity="0.2" stroke="none"/></svg> },
  { t:'donut',    label:'Donut Chart', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><line x1="12" y1="3" x2="12" y2="8"/><line x1="20.5" y1="7.5" x2="16.2" y2="10"/></svg> },
  { t:'pie',      label:'Pie Chart',   icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><line x1="12" y1="12" x2="12" y2="3"/><line x1="12" y1="12" x2="20.5" y2="7.5"/></svg> },
  { t:'mixed',    label:'Bar+Line',    icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="4" y="12" width="3" height="8" rx="1"/><rect x="9" y="8" width="3" height="12" rx="1"/><rect x="14" y="10" width="3" height="10" rx="1"/><polyline points="4 10 9 6 14 8 21 3" stroke="#D85A30"/></svg> },
  { t:'scatter',  label:'Scatter',     icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="6" cy="16" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="15" cy="13" r="1.5"/><circle cx="19" cy="7" r="1.5"/><circle cx="13" cy="18" r="1.5"/></svg> },
  { t:'gauge',    label:'Gauge',       icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 17A7 7 0 0 1 19 17"/><line x1="12" y1="17" x2="15" y2="11"/><circle cx="12" cy="17" r="1.5" fill="currentColor"/></svg> },
  { t:'list',     label:'Ranked List', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="5" cy="6" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="5" cy="18" r="1.5"/></svg> },
  { t:'trend',    label:'Trend List',  icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><polyline points="4 17 9 12 13 15 20 7"/><polyline points="15 7 20 7 20 12"/></svg> },
  { t:'progress', label:'Progress',    icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="12" x2="14" y2="12"/><line x1="3" y1="16" x2="17" y2="16"/><circle cx="17" cy="12" r="3"/><circle cx="21" cy="16" r="3"/></svg> },
  { t:'heatmap',  label:'Heat Map',    icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.8"/><rect x="9" y="3" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.4"/><rect x="15" y="3" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.9"/><rect x="3" y="9" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.3"/><rect x="9" y="9" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.7"/><rect x="15" y="9" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.5"/><rect x="3" y="15" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.6"/><rect x="9" y="15" width="4" height="4" rx="0.5" fill="currentColor" opacity="0.2"/><rect x="15" y="15" width="4" height="4" rx="0.5" fill="currentColor" opacity="1"/></svg> },
  { t:'table',    label:'Data Table',  icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="9" x2="9" y2="21"/></svg> },
  { t:'tabs',     label:'Tabs',        icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="7" width="18" height="14" rx="2"/><path d="M3 11h18M3 7h4v4H3zM7 7h4v4H7z" strokeWidth="1.5"/></svg> },
  { t:'text',     label:'Text / HTML', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="14" y2="12"/><line x1="4" y1="17" x2="18" y2="17"/></svg> },
]

// Oracle-compatible defaults: FROM DUAL on every branch, no reserved-word aliases,
// no non-ASCII characters. Shown in the Add Component modal SQL editor.
const DEFAULT_SQL: Record<string, string> = {
  kpi:      "SELECT 0 AS val, 0 AS delta FROM DUAL",
  kpis:     "SELECT 0 AS orders, 0 AS pending, 0 AS approved, 0 AS rejected FROM DUAL",
  number:   "SELECT 0 AS val, 'Label' AS label FROM DUAL",
  bar:      "SELECT 'A' AS label, 100 AS val FROM DUAL UNION ALL SELECT 'B', 80 FROM DUAL UNION ALL SELECT 'C', 60 FROM DUAL",
  line:     "SELECT 'Jan' AS label, 100 AS val FROM DUAL UNION ALL SELECT 'Feb', 120 FROM DUAL UNION ALL SELECT 'Mar', 90 FROM DUAL",
  area:     "SELECT 'Jan' AS label, 100 AS val FROM DUAL UNION ALL SELECT 'Feb', 120 FROM DUAL UNION ALL SELECT 'Mar', 90 FROM DUAL",
  donut:    "SELECT 'A' AS label, 40 AS val FROM DUAL UNION ALL SELECT 'B', 30 FROM DUAL UNION ALL SELECT 'C', 30 FROM DUAL",
  pie:      "SELECT 'A' AS label, 40 AS val FROM DUAL UNION ALL SELECT 'B', 30 FROM DUAL UNION ALL SELECT 'C', 30 FROM DUAL",
  mixed:    "SELECT 'Jan' AS label, 100 AS bar_val, 80 AS line_val FROM DUAL UNION ALL SELECT 'Feb', 120, 95 FROM DUAL",
  scatter:  "SELECT 10 AS x, 20 AS y, 'Point A' AS label FROM DUAL UNION ALL SELECT 30, 50, 'Point B' FROM DUAL",
  gauge:    "SELECT 72 AS val, 100 AS max_val, 'Score' AS label FROM DUAL",
  list:     "SELECT 'Item 1' AS name, '100' AS val FROM DUAL UNION ALL SELECT 'Item 2', '80' FROM DUAL",
  trend:    "SELECT 'Jan' AS label, 1200 AS val FROM DUAL UNION ALL SELECT 'Feb', 1500 FROM DUAL UNION ALL SELECT 'Mar', 1100 FROM DUAL",
  progress: "SELECT 'Task A' AS label, 80 AS val FROM DUAL UNION ALL SELECT 'Task B', 60 FROM DUAL UNION ALL SELECT 'Task C', 90 FROM DUAL",
  heatmap:  "SELECT 'Row1' AS rw, 'ColA' AS cl, 10 AS val FROM DUAL UNION ALL SELECT 'Row1', 'ColB', 30 FROM DUAL UNION ALL SELECT 'Row2', 'ColA', 50 FROM DUAL",
  table:    "SELECT 'R1' AS col1, 'A' AS col2, 100 AS col3 FROM DUAL UNION ALL SELECT 'R2', 'B', 200 FROM DUAL",
  text:     "SELECT '<b>Hello</b> World' AS content FROM DUAL",
}

function AddCompModal({ dash, onClose, onAdd }: any) {
  const [type, setType] = useState<CompType>('kpi')
  const [title, setTitle] = useState('New Component')
  const [sql, setSql]     = useState(DEFAULT_SQL['kpi'])
  const handleTypeChange = (t: CompType) => { setType(t); setSql(DEFAULT_SQL[t] ?? DEFAULT_SQL['kpi']) }
  const paramHints = dash.params.map((p: DashParam) => `{{${p.key}}}`).join(', ')
  return (
    <Modal title="Add component" onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => onAdd({ id: uid(), type, title, span: 4, sql, config: { prefix: '', suffix: '', format: 'number', deltaLabel: '' }, data: null })}>Add</BtnPrim></>}>
      <FL label="Type">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6,1fr)', gap: 6 }}>
          {COMP_TYPES.map(ct => (
            <div key={ct.t} onClick={() => handleTypeChange(ct.t)} style={{ border: `1px solid ${type===ct.t?'#0747bd':'#e5e8f0'}`, background: type===ct.t?'rgba(7,71,189,.06)':'#fff', borderRadius: 6, padding: '7px 4px', cursor: 'pointer', textAlign: 'center' }}>
              <div style={{ fontSize: 18 }}>{ct.icon}</div>
              <div style={{ fontSize: 11, color: type===ct.t?'#0747bd':'#6b7280', marginTop: 3 }}>{ct.label}</div>
            </div>
          ))}
        </div>
      </FL>
      <FL label="Title"><input value={title} onChange={e => setTitle(e.target.value)} style={inp} /></FL>
      <FL label="SQL query">
        <textarea value={sql} onChange={e => setSql(e.target.value)} rows={4} style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', lineHeight: 1.5, background: '#fff' }} />
        {paramHints && <span style={{ fontSize: 11, color: '#9ca3af' }}>Params available: <code>{paramHints}</code></span>}
      </FL>
    </Modal>
  )
}

function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => { setText(value) }, [value])
  const commit = (v: string) => {
    const hex = v.startsWith('#') ? v : '#' + v
    if (/^#[0-9a-fA-F]{6}$/.test(hex)) { onChange(hex); setText(hex) }
    else setText(value)  // reset invalid input
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
      <input type="color" value={value} onChange={e => onChange(e.target.value)}
        style={{ width: 36, height: 34, padding: 2, border: '1px solid #e5e8f0', borderRadius: 6, cursor: 'pointer', flexShrink: 0 }} />
      <input type="text" value={text}
        onChange={e => setText(e.target.value)}
        onBlur={e => commit(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && commit((e.target as HTMLInputElement).value)}
        placeholder="#000000"
        maxLength={7}
        style={{ flex: 1, minWidth: 0, width: '100%', padding: '7px 6px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 12, fontFamily: 'monospace', color: '#0d1a3a', background: '#fff', outline: 'none' }}
      />
    </div>
  )
}

// ── LinkNameSelect — loads screens or reports list dynamically ────────────────
interface LinkOption { value: string; label: string }
function LinkNameSelect({ type, value, onChange }: { type: string; value: string; onChange: (v: string) => void }) {
  const { app } = useAuthStore()
  const [options, setOptions] = useState<LinkOption[]>([])
  useEffect(() => {
    if (!type || !app) { setOptions([]); return }
    if (type === 'Screen') {
      getForms(app).then(r => {
        const forms: any[] = r.data?.forms ?? []
        setOptions(forms.map((f: any) => ({ value: f.name, label: f.caption ? `${f.caption} (${f.name})` : f.name })))
      }).catch(() => setOptions([]))
    } else if (type === 'Report') {
      getReports(app).then(r => {
        const reports: any[] = r.data?.reports ?? r.data?.data ?? []
        setOptions(reports.map((rp: any) => ({ value: rp.rname, label: rp.rcaption ? `${rp.rcaption} (${rp.rname})` : rp.rname })))
      }).catch(() => setOptions([]))
    }
  }, [type, app])
  if (!type) return <input value={value} disabled style={{ width: '100%', padding: '8px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 13, color: '#9ca3af', background: '#f9fafb', boxSizing: 'border-box' as any }} placeholder="Select type first" />
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
      style={{ width: '100%', padding: '8px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 13, color: '#0d1a3a', background: '#fff', boxSizing: 'border-box' as any, outline: 'none' }}>
      <option value="">— Select {type} —</option>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

function EditCompModal({ comp, dash, onClose, onSave }: any) {
  const [c, setC] = useState<Component>({ ...comp, config: { ...comp.config } })
  const set = (k: string, v: any) => setC(prev => ({ ...prev, [k]: v }))
  const setCfg = (k: string, v: any) => setC(prev => ({ ...prev, config: { ...prev.config, [k]: v } }))
  const paramHints = dash.params.map((p: DashParam) => `{{${p.key}}}`).join(', ')
  const [showFilePicker, setShowFilePicker] = useState(false)
  const [commonFiles, setCommonFiles]       = useState<{ name: string; url: string }[]>([])
  const [filesLoading, setFilesLoading]     = useState(false)
  const openFilePicker = async () => {
    setShowFilePicker(true); setFilesLoading(true)
    try {
      const r = await fetch('/api/common-files')
      const d = await r.json()
      setCommonFiles((d.files ?? []).filter((f: any) => !f.isDir))
    } catch { setCommonFiles([]) }
    finally { setFilesLoading(false) }
  }
  return (
    <Modal title={`Edit — ${c.title} (${COMP_TYPES.find(ct => ct.t === c.type)?.label ?? c.type})`} onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => onSave(c)}>Save</BtnPrim></>}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 10 }}>
        <FL label="Title"><input value={c.title} onChange={e => set('title',e.target.value)} style={inp} /></FL>
        <FL label="Component Type">
          <select value={c.type} onChange={e => set('type', e.target.value as CompType)} style={inp}>
            {COMP_TYPES.map(ct => (
              <option key={ct.t} value={ct.t}>{ct.label}</option>
            ))}
          </select>
        </FL>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <FL label="Title color"><ColorInput value={c.config.titleColor||'#9ca3af'} onChange={v => setCfg('titleColor',v)} /></FL>
          {c.type !== 'tabs' && <FL label="Title bold">
            <div onClick={() => setCfg('titleBold', !c.config.titleBold)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: `1px solid ${c.config.titleBold ? '#0747bd' : '#e5e8f0'}`, background: c.config.titleBold ? '#eff6ff' : '#fff', userSelect: 'none' as const, marginTop: 2 }}>
              <div style={{ width: 32, height: 18, borderRadius: 9, background: c.config.titleBold ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                <div style={{ position: 'absolute', top: 2, left: c.config.titleBold ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
              </div>
              <span style={{ fontSize: 12, fontWeight: 700, color: c.config.titleBold ? '#0747bd' : '#374151' }}>Bold</span>
            </div>
          </FL>}
        </div>
      </div>
      {c.type !== 'tabs' && (
        <>
          <FL label="SQL query">
            <textarea value={c.sql} onChange={e => set('sql',e.target.value)} rows={5} style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', lineHeight: 1.5, background: '#fff' }} />
            {paramHints && <span style={{ fontSize: 11, color: '#9ca3af' }}>Params: <code>{paramHints}</code></span>}
          </FL>
          <FL label="Card Background Color">
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              <input type="color" value={c.config.cardBg||'#ffffff'} onChange={e => setCfg('cardBg', e.target.value)}
                style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:2 }} />
              <input style={{ ...inp, flex:1 }} value={c.config.cardBg||'#ffffff'} onChange={e => setCfg('cardBg', e.target.value)} />
            </div>
          </FL>
        </>
      )}
      {c.type === 'text' && (
        <FL label="Static HTML (optional — overrides SQL for full HTML pages)">
          <textarea
            value={c.config.staticHtml || ''}
            onChange={e => setCfg('staticHtml', e.target.value || undefined)}
            rows={8}
            placeholder="Paste full HTML here (with <script> tags). Leave empty to use SQL query instead."
            style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', lineHeight: 1.5, background: '#fff' }}
          />
          <span style={{ fontSize: 11, color: '#9ca3af' }}>Full HTML pages render in an iframe so JavaScript executes. Plain HTML snippets render inline.</span>
        </FL>
      )}
      {c.type === 'tabs' && (() => {
        type TabItem = { label: string; compType: CompType; sql: string; staticHtml: string; config: CompConfig }
        const tabItems: TabItem[] = c.config.tabItems ?? [{ label: 'Tab 1', compType: 'table' as CompType, sql: '', staticHtml: '', config: {} }]
        const activeIdx: number = c.config._editorTab ?? 0
        const setTabs = (items: TabItem[]) => setCfg('tabItems', items)
        return (
          <>
            {/* ── Top row: Title Bold + Accent Color + Auto Refresh ── */}
            <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.04em' }}>Title bold</span>
                <div onClick={() => setCfg('titleBold', !c.config.titleBold)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: `1px solid ${c.config.titleBold ? '#0747bd' : '#e5e8f0'}`, background: c.config.titleBold ? '#eff6ff' : '#fff', userSelect: 'none' as const }}>
                  <div style={{ width: 32, height: 18, borderRadius: 9, background: c.config.titleBold ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                    <div style={{ position: 'absolute', top: 2, left: c.config.titleBold ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 700, color: c.config.titleBold ? '#0747bd' : '#374151' }}>Bold</span>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.04em' }}>Accent color</span>
                <ColorInput value={c.config.color||'#0747bd'} onChange={v => setCfg('color',v)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.04em' }}>BG Color</span>
                <ColorInput value={c.config.cardBg||'#ffffff'} onChange={v => setCfg('cardBg',v)} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.04em' }}>Auto refresh</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div onClick={() => setCfg('autoRefresh', !c.config.autoRefresh)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', padding: '6px 10px', borderRadius: 8, border: `1px solid ${c.config.autoRefresh ? '#0747bd' : '#e5e8f0'}`, background: c.config.autoRefresh ? '#eff6ff' : '#fff', userSelect: 'none' as const }}>
                    <div style={{ width: 32, height: 18, borderRadius: 9, background: c.config.autoRefresh ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                      <div style={{ position: 'absolute', top: 2, left: c.config.autoRefresh ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                    </div>
                    <span style={{ fontSize: 12, color: c.config.autoRefresh ? '#0747bd' : '#374151' }}>On</span>
                  </div>
                  {c.config.autoRefresh && (
                    <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', maxWidth: 160 }}>
                      {[1,2,3,5,10,15,30,60].map(m => (
                        <div key={m} onClick={() => setCfg('refreshInterval', m)}
                          style={{ padding: '3px 7px', fontSize: 11, borderRadius: 5, cursor: 'pointer',
                            border: `1px solid ${(c.config.refreshInterval??5)===m?'#0747bd':'#e5e8f0'}`,
                            background: (c.config.refreshInterval??5)===m?'rgba(7,71,189,.1)':'#fff',
                            color: (c.config.refreshInterval??5)===m?'#0747bd':'#374151', fontWeight: (c.config.refreshInterval??5)===m?700:400 }}>
                          {m}m
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
            <FL label="Tab Items">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8, alignItems: 'center' }}>
                {tabItems.map((tab, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <button onClick={() => setCfg('_editorTab', i)}
                      style={{ padding: '4px 12px', fontSize: 12, borderRadius: 5, border: `1.5px solid ${activeIdx===i?'#0747bd':'#e5e8f0'}`, background: activeIdx===i?'rgba(7,71,189,.08)':'#fff', cursor: 'pointer', fontWeight: activeIdx===i?700:400 }}>
                      {tab.label || `Tab ${i+1}`}
                    </button>
                    {tabItems.length > 1 && (
                      <span onClick={() => { const items=tabItems.filter((_,j)=>j!==i); setTabs(items); setCfg('_editorTab',Math.min(activeIdx,items.length-1)) }}
                        style={{ fontSize: 11, color: '#ef4444', cursor: 'pointer', lineHeight: 1 }}>×</span>
                    )}
                  </div>
                ))}
                <button onClick={() => { const items: TabItem[]=[...tabItems,{label:`Tab ${tabItems.length+1}`,compType:'table' as CompType,sql:'',staticHtml:'',config:{}}]; setTabs(items); setCfg('_editorTab',items.length-1) }}
                  style={{ padding: '4px 10px', fontSize: 12, borderRadius: 5, border: '1.5px dashed #0747bd', color: '#0747bd', background: 'none', cursor: 'pointer' }}>+ Add Tab</button>
              </div>
            </FL>
            {tabItems[activeIdx] && (
              <div style={{ border: '1.5px solid #e5e8f0', borderRadius: 8, padding: '12px 14px', background: '#fafbff' }}>
                <FRow>
                  <FL label="Tab Label">
                    <input value={tabItems[activeIdx].label}
                      onChange={e => { const items=[...tabItems]; items[activeIdx]={...items[activeIdx],label:e.target.value}; setTabs(items) }}
                      style={inp} placeholder="Tab 1" />
                  </FL>
                  <FL label="Component Type">
                    <select value={tabItems[activeIdx].compType || 'table'}
                      onChange={e => { const items=[...tabItems]; items[activeIdx]={...items[activeIdx],compType:e.target.value as CompType}; setTabs(items) }}
                      style={{ ...inp, cursor: 'pointer' }}>
                      {COMP_TYPES.filter(ct => ct.t !== 'tabs').map(ct => (
                        <option key={ct.t} value={ct.t}>{ct.label}</option>
                      ))}
                    </select>
                  </FL>
                </FRow>
                <FL label="SQL Query">
                  <textarea value={tabItems[activeIdx].sql}
                    onChange={e => { const items=[...tabItems]; items[activeIdx]={...items[activeIdx],sql:e.target.value}; setTabs(items) }}
                    rows={5} style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', minHeight: 80 }} placeholder="SELECT ..." />
                </FL>
                {(tabItems[activeIdx].compType === 'table' || !tabItems[activeIdx].compType) && (
                  <div style={{ display:'flex', alignItems:'center', gap:10, marginTop:8 }}>
                    <span style={{ fontSize:12, color:'#374151', fontWeight:500 }}>Show Caption:</span>
                    <div onClick={() => {
                      const items=[...tabItems]
                      const cur = (items[activeIdx].config as any)?.showCaption
                      items[activeIdx]={ ...items[activeIdx], config: { ...(items[activeIdx].config||{}), showCaption: cur === false ? true : false } }
                      setTabs(items)
                    }} style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'5px 10px', borderRadius:8,
                      border:`1px solid ${(tabItems[activeIdx].config as any)?.showCaption !== false ? '#0747bd' : '#e5e8f0'}`,
                      background: (tabItems[activeIdx].config as any)?.showCaption !== false ? '#eff6ff' : '#fff', userSelect:'none' as const }}>
                      <div style={{ width:28, height:16, borderRadius:8, background: (tabItems[activeIdx].config as any)?.showCaption !== false ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                        <div style={{ position:'absolute', top:2, left: (tabItems[activeIdx].config as any)?.showCaption !== false ? 12 : 2, width:12, height:12, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                      </div>
                      <span style={{ fontSize:12, color: (tabItems[activeIdx].config as any)?.showCaption !== false ? '#0747bd' : '#374151' }}>
                        {(tabItems[activeIdx].config as any)?.showCaption !== false ? 'On (SQL alias)' : 'Off'}
                      </span>
                    </div>
                  </div>
                )}

              </div>
            )}
          </>
        )
      })()}
      {c.type === 'kpis' && (
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12, marginTop: 2 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>KPI Cards — one SQL, many cards</div>
          <FRow3>
            <FL label="Card mode">
              <select value={(c.config as any).kpisMode || 'auto'} onChange={e => setCfg('kpisMode', e.target.value)} style={inp}>
                <option value="auto">Auto (1 row → columns)</option>
                <option value="row">Row — a card per record</option>
                <option value="column">Column — a card per column</option>
              </select>
            </FL>
            <FL label="Cards per row (0 = auto fit)">
              <input type="number" min={0} max={12} value={(c.config as any).kpisPerRow ?? 0} onChange={e => setCfg('kpisPerRow', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Min card width (px)">
              <input type="number" min={80} max={600} value={(c.config as any).kpisMinWidth ?? 150} onChange={e => setCfg('kpisMinWidth', Number(e.target.value))} style={inp} />
            </FL>
          </FRow3>
          <div style={{ height: 10 }} />
          <FRow4>
            <FL label="Title column (row mode)"><input value={(c.config as any).kpisLabelCol||''} onChange={e => setCfg('kpisLabelCol', e.target.value)} style={inp} placeholder="1st column" /></FL>
            <FL label="Value column (row mode)"><input value={(c.config as any).kpisValueCol||''} onChange={e => setCfg('kpisValueCol', e.target.value)} style={inp} placeholder="value / 2nd column" /></FL>
            <FL label="Sub label column"><input value={(c.config as any).kpisSubCol||''} onChange={e => setCfg('kpisSubCol', e.target.value)} style={inp} placeholder="optional" /></FL>
            <FL label="Delta % column"><input value={(c.config as any).kpisDeltaCol||''} onChange={e => setCfg('kpisDeltaCol', e.target.value)} style={inp} placeholder="delta" /></FL>
          </FRow4>
          <div style={{ height: 10 }} />
          <FRow3>
            <FL label="Colour column (row mode)"><input value={(c.config as any).kpisColorCol||''} onChange={e => setCfg('kpisColorCol', e.target.value)} style={inp} placeholder="color" /></FL>
            <FL label="Skip columns (column mode)"><input value={(c.config as any).kpisSkipCols||''} onChange={e => setCfg('kpisSkipCols', e.target.value)} style={inp} placeholder="id, dept_code" /></FL>
            <FL label="Gap between cards (px)">
              <input type="number" min={0} max={40} value={(c.config as any).kpisGap ?? 10} onChange={e => setCfg('kpisGap', Number(e.target.value))} style={inp} />
            </FL>
          </FRow3>
          <div style={{ height: 10 }} />
          <FRow3>
            <FL label="Border position">
              <select value={(c.config as any).kpisBorderPos || ((c.config as any).accentBorder === false ? 'none' : 'left')} onChange={e => setCfg('kpisBorderPos', e.target.value)} style={inp}>
                <option value="left">Left</option><option value="right">Right</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="all">All sides</option><option value="none">None</option>
              </select>
            </FL>
            <FL label="Border colour (blank = card accent)">
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="color" value={(c.config as any).kpisBorderColor || '#0747bd'} onChange={e => setCfg('kpisBorderColor', e.target.value)} style={{ ...inp, padding: 2, height: 30, width: 50 }} />
                <button onClick={() => setCfg('kpisBorderColor', '')} style={{ border: 'none', background: 'none', color: '#6b7280', cursor: 'pointer' }}>✕</button>
              </div>
            </FL>
            <FL label="Border width (px)"><input type="number" min={1} max={12} value={(c.config as any).kpisBorderWidth ?? 3} onChange={e => setCfg('kpisBorderWidth', Number(e.target.value))} style={inp} /></FL>
          </FRow3>
          <div style={{ height: 10 }} />
          <div onClick={() => setCfg('kpisMultiColor', !(c.config as any).kpisMultiColor)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8,
              border: `1px solid ${(c.config as any).kpisMultiColor ? '#0747bd' : '#e5e8f0'}`, background: (c.config as any).kpisMultiColor ? '#eff6ff' : '#fff', userSelect: 'none' }}>
            <div style={{ width: 32, height: 18, borderRadius: 9, background: (c.config as any).kpisMultiColor ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0 }}>
              <div style={{ position: 'absolute', top: 2, left: (c.config as any).kpisMultiColor ? 14 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
            </div>
            <span style={{ fontSize: 12, color: '#374151' }}>A different colour per card</span>
          </div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8 }}>
            {([['kpisSubFormat', 'Format the sub label as a number'], ['kpisDeltaInvert', 'Delta: a rise is bad (red ▲)']] as [string, string][]).map(([k, label]) => (
              <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#374151', cursor: 'pointer' }}>
                <input type="checkbox" checked={!!(c.config as any)[k]} onChange={e => setCfg(k, e.target.checked)} />{label}
              </label>
            ))}
          </div>
          <div style={{ height: 10 }} />
          <div style={{ marginTop: 12, border: '1px solid #e5e8f0', borderRadius: 8, overflow: 'hidden' }}>
            <div style={{ padding: '8px 10px', background: '#f9fafb', borderBottom: '1px solid #eef0f3', fontSize: 11.5, fontWeight: 700, color: '#374151' }}>
              Card click action <span style={{ fontWeight: 400, color: '#9ca3af' }}>— a script run when a card is clicked (overrides the Link settings)</span>
            </div>
            <div style={{ padding: '5px 10px', background: '#f0f9ff', borderBottom: '1px solid #e0f2fe', fontSize: 10.5, color: '#0369a1', lineHeight: 1.6 }}>
              <b>card</b> = clicked card: <code>card.title</code> · <code>card.value</code> · <code>card.natofgrp</code> (any SQL column). Helpers: <code>openReport(name, {'{'}p: v{'}'}, popup)</code> · <code>openScreen(name, params, popup)</code> · <code>openIn('Container title', 'bslib', {'{'}…{'}'}, 'report')</code> (shows it inside the container with that Title) · <code>getVar('x')</code> · <code>toast.info(..)</code>. Application variables like <code>login_company</code> work by name.
            </div>
            <textarea value={(c.config as any).kpisAction || ''} onChange={e => setCfg('kpisAction', e.target.value)} spellCheck={false}
              placeholder={"if (card.natofgrp === 'Liabilities') {\n  openIn('reports', 'bslib', { grpname: 'ALL', comp: login_company, brname: login_branch, edate: login_finEdate }, 'report')\n}"}
              style={{ width: '100%', minHeight: 140, border: 'none', outline: 'none', padding: 10, fontFamily: "'JetBrains Mono', monospace", fontSize: 12.5, resize: 'vertical', boxSizing: 'border-box' }} />
          </div>
          <div style={{ marginTop: 12, border: '1px solid #e5e8f0', borderRadius: 8, padding: 10 }}>
            <div style={{ fontSize: 12.0, fontWeight: 700, color: '#374151', marginBottom: 6 }}>Title — position and style</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Position</span>
              <select style={{ ...inp, width: 150 }} value={(c.config as any).kpisTitlePos || 'top'} onChange={e => setCfg('kpisTitlePos', e.target.value)}>
                <option value="top">Top</option><option value="bottom">Bottom</option><option value="inside">Inside body (panel)</option>
              </select>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Align</span>
              <select style={{ ...inp, width: 100 }} value={(c.config as any).kpisTitleAlign || ''} onChange={e => setCfg('kpisTitleAlign', e.target.value)}>
                <option value="">Default</option><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
              </select>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Case</span>
              <select style={{ ...inp, width: 120 }} value={(c.config as any).kpisTitleCase || 'upper'} onChange={e => setCfg('kpisTitleCase', e.target.value)}>
                <option value="upper">UPPERCASE</option><option value="none">As typed</option><option value="lower">lowercase</option><option value="capitalize">Capitalize</option>
              </select>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Size</span>
              <input type="number" min={8} max={40} style={{ ...inp, width: 60 }} value={(c.config as any).titleFontSize ?? ''} placeholder="auto" onChange={e => setCfg('titleFontSize', e.target.value === '' ? undefined : Number(e.target.value))} />
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Letter spacing (px)</span>
              <input type="number" min={0} max={10} step={0.5} style={{ ...inp, width: 60 }} value={(c.config as any).kpisTitleSpacing ?? ''} placeholder="auto" onChange={e => setCfg('kpisTitleSpacing', e.target.value === '' ? undefined : Number(e.target.value))} />
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#374151', cursor: 'pointer' }}>
                <input type="checkbox" checked={(c.config as any).titleBold !== false} onChange={e => setCfg('titleBold', e.target.checked ? undefined : false)} />Bold
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#374151', cursor: 'pointer' }}>
                <input type="checkbox" checked={!!(c.config as any).kpisTitleItalic} onChange={e => setCfg('kpisTitleItalic', e.target.checked)} />Italic
              </label>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Title colour</span>
              <input type="color" value={(c.config as any).titleColor || '#6b7280'} onChange={e => setCfg('titleColor', e.target.value)} style={{ width: 32, height: 26, padding: 1, border: '1px solid #d1d5db', borderRadius: 4 }} />
              <button onClick={() => setCfg('titleColor', '')} title="Default colour" style={{ border: 'none', background: 'none', color: '#6b7280', cursor: 'pointer', fontSize: 10.5 }}>✕</button>
              <span style={{ fontSize: 10.5, color: '#6b7280' }}>Title background</span>
              <input type="color" value={(c.config as any).kpisTitleBg || '#ffffff'} onChange={e => setCfg('kpisTitleBg', e.target.value)} style={{ width: 32, height: 26, padding: 1, border: '1px solid #d1d5db', borderRadius: 4 }} />
              <button onClick={() => setCfg('kpisTitleBg', '')} title="No background" style={{ border: 'none', background: 'none', color: '#6b7280', cursor: 'pointer', fontSize: 10.5 }}>✕</button>
            </div>
          </div>
          {(() => {
            const lines: any[] = ((c.config as any).kpisLines ?? []) as any[]
            const setLines = (v: any[]) => setCfg('kpisLines', v)
            const upd = (i: number, patch: any) => setLines(lines.map((x: any, xi: number) => xi === i ? { ...x, ...patch } : x))
            const lab: React.CSSProperties = { fontSize: 10.5, color: '#6b7280' }
            return (
              <div style={{ marginTop: 12, border: '1px solid #e5e8f0', borderRadius: 8, padding: 10 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ ...lab, fontWeight: 700, color: '#374151' }}>Card layout</span>
                  <select style={{ ...inp, width: 300 }} value={(c.config as any).kpisLayout || 'card'} onChange={e => setCfg('kpisLayout', e.target.value)}>
                    <option value="card">Simple — title, one value, sub label, delta</option>
                    <option value="panel">Panel — header + coloured body with several lines</option>
                  </select>
                </div>
                {(c.config as any).kpisLayout === 'panel' && (<>
                  <div style={{ ...lab, margin: '8px 0 4px' }}>Header = Title column (Row mode). Body colour = Colour column / card accent. Each line: label · value column · % column.</div>
                  {lines.map((ln: any, li: number) => (
                    <div key={li} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 5, flexWrap: 'wrap' }}>
                      <input style={{ ...inp, width: 90 }} value={ln.label ?? ''} placeholder="Label (TASK)" onChange={e => upd(li, { label: e.target.value })} />
                      <input style={{ ...inp, width: 130 }} value={ln.valueCol ?? ''} placeholder="value column" onChange={e => upd(li, { valueCol: e.target.value })} />
                      <input style={{ ...inp, width: 130 }} value={ln.pctCol ?? ''} placeholder="% column (optional)" onChange={e => upd(li, { pctCol: e.target.value })} />
                      <span style={lab}>Decimals</span>
                      <input type="number" min={0} max={4} style={{ ...inp, width: 56 }} value={ln.decimals ?? 0} onChange={e => upd(li, { decimals: Number(e.target.value) })} />
                      <button onClick={() => setLines(lines.filter((_: any, xi: number) => xi !== li))} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 14 }}>🗑</button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>
                    <button onClick={() => setLines([...lines, { label: '', valueCol: '', pctCol: '', decimals: 0 }])}
                      style={{ fontSize: 11.0, padding: '4px 10px', border: '1px dashed #0747bd', borderRadius: 6, background: '#eff6ff', color: '#0747bd', cursor: 'pointer' }}>+ Add line</button>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#374151', cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!(c.config as any).kpisHeaderArrow} onChange={e => setCfg('kpisHeaderArrow', e.target.checked)} />Show ▶ on the header
                    </label>
                    <span style={lab}>% badge colour</span>
                    <input type="color" value={(c.config as any).kpisBadgeBg || '#16a34a'} onChange={e => setCfg('kpisBadgeBg', e.target.value)} style={{ width: 32, height: 26, padding: 1, border: '1px solid #d1d5db', borderRadius: 4 }} />
                  </div>
                </>)}
              </div>
            )
          })()}
          <div style={{ height: 10 }} />
          <div style={{ border: '1px solid #e5e8f0', borderRadius: 8, padding: 10 }}>
            <div style={{ fontSize: 12.0, fontWeight: 700, color: '#374151', marginBottom: 6 }}>Condition colours — Card background / Value / Title / Border (colour + position)</div>
            {(() => {
              const rules: any[] = ((c.config as any).kpisRules ?? []) as any[]
              const setRules = (v: any[]) => setCfg('kpisRules', v)
              const updRule = (ri: number, patch: any) => setRules(rules.map((x: any, xi: number) => xi === ri ? { ...x, ...patch } : x))
              // condition 0 is the rule's own col/op/val; the rest live in rule.more — all joined by rule.join (and / or)
              const updCond = (ri: number, ci: number, patch: any) => ci < 0
                ? updRule(ri, patch)
                : updRule(ri, { more: (rules[ri].more ?? []).map((x: any, xi: number) => xi === ci ? { ...x, ...patch } : x) })
              const mini: React.CSSProperties = { width: 30, height: 28, padding: 1, border: '1px solid #d1d5db', borderRadius: 4 }
              const lab: React.CSSProperties = { fontSize: 10.5, color: '#6b7280' }
              const clr = (on: boolean): React.CSSProperties => ({ fontSize: 10.5, border: 'none', background: 'none', color: on ? '#6b7280' : '#d1d5db', cursor: 'pointer' })
              const condRow = (ri: number, ci: number, cd: any) => (
                <div key={ci} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
                  <span style={{ ...lab, width: 34, textAlign: 'right' }}>{ci < 0 ? 'If' : (rules[ri].join === 'or' ? 'or' : 'and')}</span>
                  <input value={cd.col || ''} onChange={e => updCond(ri, ci, { col: e.target.value })} style={{ ...inp, width: 100 }} placeholder="value" title="Column to test (blank = the card value, 'title' = card title)" />
                  <select value={cd.op || '>='} onChange={e => updCond(ri, ci, { op: e.target.value })} style={{ ...inp, width: 86 }}>
                    {['>','>=','<','<=','=','!=','between','contains'].map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                  <input value={cd.val ?? ''} onChange={e => updCond(ri, ci, { val: e.target.value })} style={{ ...inp, width: 80 }} placeholder="value" />
                  {cd.op === 'between' && <input value={cd.val2 ?? ''} onChange={e => updCond(ri, ci, { val2: e.target.value })} style={{ ...inp, width: 80 }} placeholder="and" />}
                  {ci >= 0 && <button title="Remove this condition" onClick={() => updRule(ri, { more: (rules[ri].more ?? []).filter((_: any, xi: number) => xi !== ci) })} style={{ ...clr(true), color: '#dc2626' }}>✕</button>}
                </div>
              )
              return (<>
                {rules.map((r: any, ri: number) => (
                  <div key={ri} style={{ border: '1px solid #e5e8f0', borderRadius: 8, padding: 8, marginBottom: 8, background: '#fafbfc' }}>
                    {condRow(ri, -1, r)}
                    {(r.more ?? []).map((cd: any, ci: number) => condRow(ri, ci, cd))}
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '2px 0 6px 40px' }}>
                      <button onClick={() => updRule(ri, { more: [...(r.more ?? []), { col: '', op: '=', val: '' }] })}
                        style={{ fontSize: 10.5, padding: '2px 8px', border: '1px dashed #0747bd', borderRadius: 5, background: '#eff6ff', color: '#0747bd', cursor: 'pointer' }}>+ Add condition</button>
                      {(r.more ?? []).length > 0 && <>
                        <span style={lab}>match</span>
                        <select value={r.join === 'or' ? 'or' : 'and'} onChange={e => updRule(ri, { join: e.target.value })} style={{ ...inp, width: 150 }}>
                          <option value="and">ALL conditions (and)</option>
                          <option value="or">ANY condition (or)</option>
                        </select>
                      </>}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', borderTop: '1px dashed #e5e8f0', paddingTop: 6 }}>
                      <span style={lab}>Bg</span>
                      <input type="color" value={r.bg || '#ffffff'} onChange={e => updRule(ri, { bg: e.target.value })} style={mini} />
                      <button onClick={() => updRule(ri, { bg: '' })} title="No background" style={clr(!!r.bg)}>✕</button>
                      <span style={lab}>Value</span>
                      <input type="color" value={r.color || '#000000'} onChange={e => updRule(ri, { color: e.target.value })} style={mini} />
                      <button onClick={() => updRule(ri, { color: '' })} title="No value colour" style={clr(!!r.color)}>✕</button>
                      <span style={lab}>Title</span>
                      <input type="color" value={r.titleColor || '#6b7280'} onChange={e => updRule(ri, { titleColor: e.target.value })} style={mini} />
                      <button onClick={() => updRule(ri, { titleColor: '' })} title="No title colour" style={clr(!!r.titleColor)}>✕</button>
                      <span style={lab}>Border</span>
                      <input type="color" value={r.borderColor || '#0747bd'} onChange={e => updRule(ri, { borderColor: e.target.value })} style={mini} />
                      <button onClick={() => updRule(ri, { borderColor: '' })} title="No border colour" style={clr(!!r.borderColor)}>✕</button>
                      <select value={r.borderPos || ''} onChange={e => updRule(ri, { borderPos: e.target.value })} style={{ ...inp, width: 130 }} title="Border position for this rule">
                        <option value="">Position: default</option>
                        <option value="left">Left</option><option value="right">Right</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="all">All sides</option><option value="none">None</option>
                      </select>
                      <button onClick={() => setRules(rules.filter((_: any, xi: number) => xi !== ri))} title="Delete this rule" style={{ marginLeft: 'auto', border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontSize: 14 }}>🗑</button>
                    </div>
                  </div>
                ))}
                <button onClick={() => setRules([...rules, { col: '', op: '<', val: '0', bg: '#fee2e2', color: '#dc2626' }])}
                  style={{ fontSize: 11.0, padding: '4px 10px', border: '1px dashed #0747bd', borderRadius: 6, background: '#eff6ff', color: '#0747bd', cursor: 'pointer' }}>+ Add rule</button>
              </>)
            })()}
            <div style={{ fontSize: 10.5, color: '#9ca3af', marginTop: 6 }}>Rules are checked top to bottom — the first rule that matches wins. One rule can hold several conditions (all / any). Column blank = the card value; <code>title</code> = card title; or any column of the record.</div>
          </div>
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 10, lineHeight: 1.7 }}>
            <b>Column mode</b> — one record, every column becomes a card:
            <code style={{ background:'#f3f4f6', padding:'1px 5px', borderRadius:4 }}>SELECT COUNT(*) AS orders, SUM(pending) AS pending FROM ...</code><br/>
            <b>Row mode</b> — a card per record:
            <code style={{ background:'#f3f4f6', padding:'1px 5px', borderRadius:4 }}>SELECT status AS label, COUNT(*) AS value, '+5' AS delta FROM ... GROUP BY status</code>
          </div>
        </div>
      )}
      {(c.type === 'kpi' || c.type === 'number') && (
        <>
          <FRow>
            <FL label="Value prefix"><input value={c.config.prefix||''} onChange={e => setCfg('prefix',e.target.value)} style={inp} placeholder="₹ or SQL: prefix" /></FL>
            <FL label="Value suffix"><input value={c.config.suffix||''} onChange={e => setCfg('suffix',e.target.value)} style={inp} placeholder="kg or SQL: suffix" /></FL>
          </FRow>
          <FRow4>
            <FL label="Icon (URL / emoji / file)">
              <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                <input value={(c.config as any).iconUrl||''} onChange={e => setCfg('iconUrl', e.target.value)} style={{ ...inp, flex:1 }} placeholder="emoji or https://..." />
                {/* Server common files picker */}
                <button onClick={openFilePicker} title="Pick from server data/common"
                  style={{ width:32, height:32, border:'1px solid #0747bd', borderRadius:6, background:'#eff6ff', color:'#0747bd', cursor:'pointer', fontSize:14, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center' }}>
                  {(c.config as any).iconUrl && !((c.config as any).iconUrl.startsWith('http') || (c.config as any).iconUrl.startsWith('data:') || (c.config as any).iconUrl.startsWith('/'))
                    ? (c.config as any).iconUrl
                    : (c.config as any).iconUrl ? <img src={(c.config as any).iconUrl} style={{ width:20, height:20, objectFit:'contain' }} alt="" /> : '☰'
                  }
                </button>
                {/* Local upload */}
                <label title="Upload local image" style={{ width:32, height:32, border:'1px solid #e5e8f0', borderRadius:6, background:'#f8fafc', cursor:'pointer', flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center', fontSize:14, color:'#6b7280' }}>
                  +
                  <input type="file" accept="image/*,image/svg+xml" style={{ display:'none' }} onChange={e => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    const reader = new FileReader()
                    reader.onload = ev => setCfg('iconUrl', ev.target?.result as string)
                    reader.readAsDataURL(file)
                    e.target.value = ''
                  }} />
                </label>
                {(c.config as any).iconUrl && (
                  <button onClick={() => setCfg('iconUrl', '')} title="Clear"
                    style={{ width:32, height:32, border:'1px solid #fca5a5', borderRadius:6, background:'#fff', color:'#ef4444', cursor:'pointer', fontSize:13, flexShrink:0 }}>
                    x
                  </button>
                )}
              </div>
              {/* Server file picker popup */}
              {showFilePicker && (
                <div style={{ position:'fixed', inset:0, zIndex:3000, background:'rgba(0,0,0,.4)', display:'flex', alignItems:'center', justifyContent:'center' }}>
                  <div style={{ background:'#fff', borderRadius:12, width:'min(480px,96vw)', maxHeight:'70vh', display:'flex', flexDirection:'column', boxShadow:'0 24px 64px rgba(0,0,0,.25)' }}>
                    <div style={{ padding:'12px 16px', borderBottom:'1px solid #e5e7eb', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                      <span style={{ fontWeight:700, fontSize:14, color:'#0d1a3a' }}>data/common</span>
                      <button onClick={() => setShowFilePicker(false)} style={{ background:'none', border:'none', fontSize:18, cursor:'pointer', color:'#6b7280' }}>x</button>
                    </div>
                    <div style={{ flex:1, overflow:'auto', padding:12 }}>
                      {filesLoading ? (
                        <div style={{ textAlign:'center', padding:24, color:'#9ca3af' }}>Loading...</div>
                      ) : commonFiles.length === 0 ? (
                        <div style={{ textAlign:'center', padding:24, color:'#9ca3af', fontSize:13 }}>No files in data/common</div>
                      ) : (
                        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(100px, 1fr))', gap:8 }}>
                          {commonFiles.map(f => (
                            <div key={f.url} onClick={() => { setCfg('iconUrl', f.url); setShowFilePicker(false) }}
                              style={{ border:'2px solid #e5e7eb', borderRadius:8, padding:8, cursor:'pointer', textAlign:'center', background:'#fafafa' }}
                              onMouseEnter={e => (e.currentTarget.style.borderColor='#0747bd')}
                              onMouseLeave={e => (e.currentTarget.style.borderColor='#e5e7eb')}>
                              <div style={{ height:48, display:'flex', alignItems:'center', justifyContent:'center', marginBottom:4 }}>
                                {/\.(png|jpg|jpeg|gif|svg|webp|ico)$/i.test(f.name)
                                  ? <img src={f.url} style={{ maxWidth:48, maxHeight:48, objectFit:'contain' }} alt={f.name} />
                                  : <span style={{ fontSize:28 }}>📄</span>
                                }
                              </div>
                              <div style={{ fontSize:10, color:'#374151', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{f.name}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </FL>
            <FL label="Icon Position">
              <select value={(c.config as any).iconPosition||'none'} onChange={e => setCfg('iconPosition', e.target.value)} style={inp}>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="top">Top</option>
                <option value="none">None (Hidden)</option>
              </select>
            </FL>
            <FL label="Icon Size (px)">
              <input type="number" min={16} max={120} step={4}
                value={(c.config as any).iconSize ?? 40}
                onChange={e => setCfg('iconSize', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Icon Background">
              <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                <input type="color" value={(c.config as any).iconBg||'#f3f4f6'} onChange={e => setCfg('iconBg', e.target.value)}
                  style={{ width:36, height:28, border:'1px solid #d1d5db', borderRadius:4, cursor:'pointer', padding:2 }} />
                <input style={{ ...inp, flex:1 }} value={(c.config as any).iconBg||'#f3f4f6'} onChange={e => setCfg('iconBg', e.target.value)} />
              </div>
            </FL>
          </FRow4>
          <FRow3>
            <FL label="Number Format">
              <select value={c.config.format||'number'} onChange={e => setCfg('format', e.target.value)} style={inp}>
                <option value="number">Default (Rounded)</option>
                <option value="full">Full</option>
                <option value="auto">Auto (K/L/Cr)</option>
                <option value="thousands">Thousands (K)</option>
                <option value="accounting">Accounting (negative in brackets)</option>
                <option value="lakh">Lakhs (L)</option>
                <option value="crores">Crores (Cr)</option>
                <option value="decimal">Decimal</option>
              </select>
            </FL>
            <FL label="Decimal Places">
              <input type="number" min={0} max={6} value={c.config.decimals ?? 0} onChange={e => setCfg('decimals', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Comma Separate">
              <div onClick={() => setCfg('commaSeparate', !(c.config.commaSeparate !== false))}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8,
                  border:`1px solid ${c.config.commaSeparate !== false ? '#0747bd' : '#e5e8f0'}`,
                  background: c.config.commaSeparate !== false ? '#eff6ff' : '#fff', userSelect:'none' as const, marginTop:2 }}>
                <div style={{ width:32, height:18, borderRadius:9, background: c.config.commaSeparate !== false ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left: c.config.commaSeparate !== false ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color: c.config.commaSeparate !== false ? '#0747bd' : '#374151' }}>
                  {c.config.commaSeparate !== false ? 'On' : 'Off'}
                </span>
              </div>
            </FL>
          </FRow3>
          <FRow3>
            <FL label="Delta / sub label"><input value={c.config.deltaLabel||''} onChange={e => setCfg('deltaLabel',e.target.value)} style={inp} placeholder="or SQL: '...' AS desc" /></FL>
            <FL label="Sub Label Align">
              <select value={(c.config as any).subLabelAlign||'left'} onChange={e => setCfg('subLabelAlign', e.target.value)} style={inp}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </FL>
            <FL label="Sub Label Bold">
              <div onClick={() => setCfg('subLabelBold', !(c.config as any).subLabelBold)}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8,
                  border:`1px solid ${(c.config as any).subLabelBold ? '#0747bd' : '#e5e8f0'}`,
                  background: (c.config as any).subLabelBold ? '#eff6ff' : '#fff', userSelect:'none' as const, marginTop:2 }}>
                <div style={{ width:32, height:18, borderRadius:9, background: (c.config as any).subLabelBold ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left:(c.config as any).subLabelBold ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color:(c.config as any).subLabelBold ? '#0747bd' : '#374151' }}>
                  {(c.config as any).subLabelBold ? 'Bold' : 'Normal'}
                </span>
              </div>
            </FL>
          </FRow3>
        </>
      )}
      {(c.type !== 'kpi' && c.type !== 'kpis' && c.type !== 'number' && c.type !== 'tabs') && (
        <FL label="Accent color (Bar/Donut/Progress/Trend)"><ColorInput value={c.config.color||'#0747bd'} onChange={v => setCfg('color',v)} /></FL>
      )}
      {(['list','trend','progress'].includes(c.type)) && (
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12, marginTop: 4 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Label Style</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
            <FL label="Label Color"><ColorInput value={(c.config as any).labelColor||'#6b7280'} onChange={v => setCfg('labelColor',v)} /></FL>
            <FL label="Label Size (px)"><input type="number" min={8} max={32} value={(c.config as any).labelSize||12} onChange={e => setCfg('labelSize', Number(e.target.value))} style={inp} /></FL>
            <FL label="Label Bold">
              <div onClick={() => setCfg('labelBold', !(c.config as any).labelBold)}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8, border:`1px solid ${(c.config as any).labelBold ? '#0747bd' : '#e5e8f0'}`, background: (c.config as any).labelBold ? '#eff6ff' : '#fff', userSelect:'none' as const }}>
                <div style={{ width:28, height:16, borderRadius:8, background: (c.config as any).labelBold ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left:(c.config as any).labelBold ? 12 : 2, width:12, height:12, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color:(c.config as any).labelBold ? '#0747bd' : '#374151' }}>Bold</span>
              </div>
            </FL>
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Value Style</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 12 }}>
            <FL label="Value Color"><ColorInput value={(c.config as any).valueColor2||'#374151'} onChange={v => setCfg('valueColor2',v)} /></FL>
            <FL label="Value Size (px)"><input type="number" min={8} max={48} value={(c.config as any).valueSize||12} onChange={e => setCfg('valueSize', Number(e.target.value))} style={inp} /></FL>
            <FL label="Value Bold">
              <div onClick={() => setCfg('valueBold', !(c.config as any).valueBold)}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8, border:`1px solid ${(c.config as any).valueBold ? '#0747bd' : '#e5e8f0'}`, background: (c.config as any).valueBold ? '#eff6ff' : '#fff', userSelect:'none' as const }}>
                <div style={{ width:28, height:16, borderRadius:8, background: (c.config as any).valueBold ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left:(c.config as any).valueBold ? 12 : 2, width:12, height:12, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color:(c.config as any).valueBold ? '#0747bd' : '#374151' }}>Bold</span>
              </div>
            </FL>
          </div>
          <FRow3>
            <FL label="Number Format">
              <select value={c.config.format||'number'} onChange={e => setCfg('format', e.target.value)} style={inp}>
                <option value="number">Default</option>
                <option value="full">Full</option>
                <option value="auto">Auto (K/L/Cr)</option>
                <option value="thousands">Thousands (K)</option>
                <option value="accounting">Accounting (negative in brackets)</option>
                <option value="lakh">Lakhs (L)</option>
                <option value="crores">Crores (Cr)</option>
                <option value="decimal">Decimal</option>
              </select>
            </FL>
            <FL label="Decimal Places"><input type="number" min={0} max={6} value={c.config.decimals??0} onChange={e => setCfg('decimals', Number(e.target.value))} style={inp} /></FL>
            <FL label="Comma Separate">
              <div onClick={() => setCfg('commaSeparate', !(c.config.commaSeparate !== false))}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8, border:`1px solid ${c.config.commaSeparate !== false ? '#0747bd' : '#e5e8f0'}`, background: c.config.commaSeparate !== false ? '#eff6ff' : '#fff', userSelect:'none' as const, marginTop:2 }}>
                <div style={{ width:32, height:18, borderRadius:9, background: c.config.commaSeparate !== false ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left: c.config.commaSeparate !== false ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color: c.config.commaSeparate !== false ? '#0747bd' : '#374151' }}>{c.config.commaSeparate !== false ? 'On' : 'Off'}</span>
              </div>
            </FL>
          </FRow3>
        </div>
      )}
      {(['bar','line','area','donut','pie','mixed','scatter'].includes(c.type)) && (
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12, marginTop: 4 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Number Format</div>
          <FRow3>
            <FL label="Number Format">
              <select value={c.config.format||'number'} onChange={e => setCfg('format', e.target.value)} style={inp}>
                <option value="number">Default (Rounded)</option>
                <option value="full">Full</option>
                <option value="auto">Auto (K/L/Cr)</option>
                <option value="thousands">Thousands (K)</option>
                <option value="accounting">Accounting (negative in brackets)</option>
                <option value="lakh">Lakhs (L)</option>
                <option value="crores">Crores (Cr)</option>
                <option value="decimal">Decimal</option>
              </select>
            </FL>
            <FL label="Decimal Places">
              <input type="number" min={0} max={6} value={c.config.decimals ?? 0} onChange={e => setCfg('decimals', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Comma Separate">
              <div onClick={() => setCfg('commaSeparate', !(c.config.commaSeparate !== false))}
                style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8,
                  border:`1px solid ${c.config.commaSeparate !== false ? '#0747bd' : '#e5e8f0'}`,
                  background: c.config.commaSeparate !== false ? '#eff6ff' : '#fff', userSelect:'none' as const, marginTop:2 }}>
                <div style={{ width:32, height:18, borderRadius:9, background: c.config.commaSeparate !== false ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                  <div style={{ position:'absolute', top:2, left: c.config.commaSeparate !== false ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <span style={{ fontSize:12, color: c.config.commaSeparate !== false ? '#0747bd' : '#374151' }}>
                  {c.config.commaSeparate !== false ? 'On' : 'Off'}
                </span>
              </div>
            </FL>
          </FRow3>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10, marginTop: 12 }}>Display Options</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {([
              ['showLabels',  'Show Labels'],
              ['multiColor',  'Multi-Color'],
              ['stacked',     'Stacked'],
              ['showLegend',  'Legend'],
              ['showGrid',    'Grid'],
              ['showTooltip', 'Tooltip'],
              ['dualAxis',    'Dual Y-Axis'],
            ] as [string, string][]).map(([key, label]) => {
              // showGrid and showTooltip default true
              const defaultOn = key === 'showGrid' || key === 'showTooltip'
              const on = (c.config as any)[key] !== undefined ? !!(c.config as any)[key] : defaultOn
              return (
                <div key={key} onClick={() => setCfg(key, !on)}
                  style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', padding:'5px 10px', borderRadius:8,
                    border:`1px solid ${on ? '#0747bd' : '#e5e8f0'}`, background: on ? '#eff6ff' : '#fff', userSelect:'none' as const }}>
                  <div style={{ width:28, height:16, borderRadius:8, background: on ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0, transition:'background .15s' }}>
                    <div style={{ position:'absolute', top:2, left: on ? 12 : 2, width:12, height:12, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                  </div>
                  <span style={{ fontSize:12, color: on ? '#0747bd' : '#374151', fontWeight: on ? 600 : 400 }}>{label}</span>
                </div>
              )
            })}
          </div>
          {(c.config as any).showLegend && (
            <div style={{ marginTop: 10, display:'flex', alignItems:'center', gap:8 }}>
              <span style={{ fontSize:11, color:'#6b7280', fontWeight:600 }}>Legend Position:</span>
              <select value={(c.config as any).legendPosition||'top'} onChange={e => setCfg('legendPosition', e.target.value)} style={{ ...inp, width:'auto', minWidth:100 }}>
                <option value="top">Top</option>
                <option value="bottom">Bottom</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
              </select>
            </div>
          )}
          {(['donut','pie'].includes(c.type)) && (
            <div style={{ marginTop: 10, display:'flex', alignItems:'center', gap:8 }}>
              <span style={{ fontSize:11, color:'#6b7280', fontWeight:600 }}>Label Position:</span>
              <select value={(c.config as any).labelPosition||'default'} onChange={e => setCfg('labelPosition', e.target.value)} style={{ ...inp, width:'auto', minWidth:120 }}>
                <option value="default">Default (Hide)</option>
                <option value="inside">Inside Slice</option>
                <option value="outside">Outside (Line)</option>
              </select>
            </div>
          )}
        </div>
      )}
      {(c.type === 'kpi' || c.type === 'kpis' || c.type === 'number') && <>
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12, marginTop: 2 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>KPI Colors</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            <FL label="Card background"><ColorInput value={c.config.cardBg||'#ffffff'} onChange={v => setCfg('cardBg',v)} /></FL>
            <FL label="Value color"><ColorInput value={c.config.valueColor||'#0d1a3a'} onChange={v => setCfg('valueColor',v)} /></FL>
            <FL label="Prefix color"><ColorInput value={c.config.prefixColor||'#0d1a3a'} onChange={v => setCfg('prefixColor',v)} /></FL>
            <FL label="Suffix color"><ColorInput value={c.config.suffixColor||'#0d1a3a'} onChange={v => setCfg('suffixColor',v)} /></FL>
            <FL label="Sub label color"><ColorInput value={c.config.subLabelColor||'#9ca3af'} onChange={v => setCfg('subLabelColor',v)} /></FL>
            {(c.config as any).sparkline && <FL label="Sparkline color"><ColorInput value={(c.config as any).sparklineColor||'#0747bd'} onChange={v => setCfg('sparklineColor',v)} /></FL>}
            <FL label="Accent border color">
              <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                <div onClick={() => setCfg('accentBorder', !(c.config as any).accentBorder)}
                  style={{ width:32, height:18, borderRadius:9, background: (c.config as any).accentBorder ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0, cursor:'pointer', transition:'background .15s' }}>
                  <div style={{ position:'absolute', top:2, left: (c.config as any).accentBorder ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
                </div>
                <ColorInput value={(c.config as any).accentColor||'#0747bd'} onChange={v => setCfg('accentColor',v)} />
              </div>
            </FL>
            <FL label="Title Align">
              <select value={(c.config as any).titleAlign||'left'} onChange={e => setCfg('titleAlign', e.target.value)} style={inp}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </FL>
          </div>
        </div>
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Font Sizes</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            <FL label="Title size (px)">
              <input type="number" min={8} max={48} value={(c.config as any).titleFontSize ?? 12} onChange={e => setCfg('titleFontSize', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Value size (px)">
              <input type="number" min={12} max={120} value={(c.config as any).valueFontSize ?? (c.type === 'number' ? 36 : 28)} onChange={e => setCfg('valueFontSize', Number(e.target.value))} style={inp} />
            </FL>
            <FL label="Sub label size (px)">
              <input type="number" min={8} max={32} value={(c.config as any).subLabelFontSize ?? 11} onChange={e => setCfg('subLabelFontSize', Number(e.target.value))} style={inp} />
            </FL>
          </div>
        </div>
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>KPI Options</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {([
              ['hideDelta',    'Hide delta badge'],
              ['hideSubLabel', 'Hide sub label'],
              ['sparkline',    'Sparkline chart'],
            ] as [string, string][]).map(([key, label]) => {
              const on = !!(c.config as any)[key]
              return (
                <div key={key} onClick={() => setCfg(key, !on)}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: `1px solid ${on ? '#0747bd' : '#e5e8f0'}`, background: on ? '#eff6ff' : '#fff', userSelect: 'none' }}>
                  {/* Toggle track */}
                  <div style={{ width: 32, height: 18, borderRadius: 9, background: on ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                    <div style={{ position: 'absolute', top: 2, left: on ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 500, color: on ? '#0747bd' : '#374151' }}>{label}</span>
                </div>
              )
            })}
          </div>
        </div>
      </>}
      {/* ── Link ── */}
      <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Card Link (click card to open)</div>
        <FRow>
          <FL label="Link type">
            <select value={c.config.linkType||''} onChange={e => setCfg('linkType', e.target.value)} style={inp}>
              <option value="">— None —</option>
              <option value="Screen">Screen</option>
              <option value="Report">Report</option>
            </select>
          </FL>
          <FL label="Link name">
            <LinkNameSelect type={c.config.linkType||''} value={c.config.linkName||''} onChange={v => setCfg('linkName', v)} />
          </FL>
        </FRow>
        {c.config.linkType && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 10 }}>
            <FL label="Param value (SQL column name)">
              <input value={c.config.linkParam||''} onChange={e => setCfg('linkParam', e.target.value)} style={inp} placeholder="e.g. value, desc" />
            </FL>
            <FL label="Open in popup">
              <div onClick={() => setCfg('linkPopup', !c.config.linkPopup)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '8px 12px', borderRadius: 8, border: `1px solid ${c.config.linkPopup ? '#0747bd' : '#e5e8f0'}`, background: c.config.linkPopup ? '#eff6ff' : '#fff', userSelect: 'none' as const, marginTop: 2 }}>
                <div style={{ width: 32, height: 18, borderRadius: 9, background: c.config.linkPopup ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                  <div style={{ position: 'absolute', top: 2, left: c.config.linkPopup ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                </div>
                <span style={{ fontSize: 12, fontWeight: 500, color: c.config.linkPopup ? '#0747bd' : '#374151' }}>Popup</span>
              </div>
            </FL>
          </div>
        )}
      </div>
      {/* ── Actions ── */}
      <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em' }}>Action Buttons</div>
          <button onClick={() => setCfg('actions', [...(c.config.actions||[]), { id: uid(), caption: 'Action', linkType: 'Screen', linkName: '', linkParam: '', popup: false }])}
            style={{ fontSize: 12, padding: '4px 10px', borderRadius: 6, border: '1px solid #e5e8f0', background: '#fff', color: '#374151', cursor: 'pointer' }}>+ Add</button>
        </div>
        {(c.config.actions||[]).map((act: ActionItem, i: number) => (
          <div key={act.id} style={{ display: 'grid', gridTemplateColumns: '1fr 90px 1fr 1fr 80px 28px', gap: 6, marginBottom: 8, alignItems: 'end' }}>
            <FL label={i===0?'Caption':''}>
              <input value={act.caption} onChange={e => setCfg('actions', (c.config.actions||[]).map((a: ActionItem) => a.id===act.id ? {...a, caption: e.target.value} : a))} style={inp} placeholder="Caption" />
            </FL>
            <FL label={i===0?'Type':''}>
              <select value={act.linkType} onChange={e => setCfg('actions', (c.config.actions||[]).map((a: ActionItem) => a.id===act.id ? {...a, linkType: e.target.value as any, linkName: ''} : a))} style={inp}>
                <option value="Screen">Screen</option>
                <option value="Report">Report</option>
              </select>
            </FL>
            <FL label={i===0?'Name':''}>
              <LinkNameSelect type={act.linkType} value={act.linkName} onChange={v => setCfg('actions', (c.config.actions||[]).map((a: ActionItem) => a.id===act.id ? {...a, linkName: v} : a))} />
            </FL>
            <FL label={i===0?'Param (SQL col)':''}>
              <input value={act.linkParam} onChange={e => setCfg('actions', (c.config.actions||[]).map((a: ActionItem) => a.id===act.id ? {...a, linkParam: e.target.value} : a))} style={inp} placeholder="col name" />
            </FL>
            <FL label={i===0?'Popup':''}>
              <div onClick={() => setCfg('actions', (c.config.actions||[]).map((a: ActionItem) => a.id===act.id ? {...a, popup: !act.popup} : a))}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', padding: '7px 8px', borderRadius: 8, border: `1px solid ${act.popup ? '#0747bd' : '#e5e8f0'}`, background: act.popup ? '#eff6ff' : '#fff', userSelect: 'none' as const, height: 36, boxSizing: 'border-box' as const }}>
                <div style={{ width: 28, height: 16, borderRadius: 8, background: act.popup ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                  <div style={{ position: 'absolute', top: 2, left: act.popup ? 13 : 2, width: 12, height: 12, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 2px rgba(0,0,0,.2)' }} />
                </div>
                <span style={{ fontSize: 11, color: act.popup ? '#0747bd' : '#6b7280' }}>{act.popup ? 'On' : 'Off'}</span>
              </div>
            </FL>
            <button onClick={() => setCfg('actions', (c.config.actions||[]).filter((a: ActionItem) => a.id !== act.id))}
              style={{ border: 'none', background: 'transparent', color: '#ca0c45', cursor: 'pointer', fontSize: 14, padding: '0 4px', alignSelf: 'center', marginTop: i===0 ? 16 : 0 }}>✕</button>
          </div>
        ))}
        {(!c.config.actions||c.config.actions.length===0) && (
          <div style={{ fontSize: 12, color: '#d1d5db', padding: '8px 0' }}>No action buttons — click + Add to create one</div>
        )}
      </div>
      {/* ── Visibility ── */}
      <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Visibility</div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {([['hidden', 'Hide component'], ['drilldown', 'Drilldown (row click filters self)']] as [string,string][]).map(([key, label]) => {
            const on = !!(c.config as any)[key]
            return (
              <div key={key} onClick={() => setCfg(key, !on)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: `1px solid ${on ? '#ca0c45' : '#e5e8f0'}`, background: on ? '#fff5f5' : '#fff', userSelect: 'none' as const }}>
                <div style={{ width: 32, height: 18, borderRadius: 9, background: on ? '#ca0c45' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                  <div style={{ position: 'absolute', top: 2, left: on ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                </div>
                <span style={{ fontSize: 12, fontWeight: 500, color: on ? '#ca0c45' : '#374151' }}>{label}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Relations ── */}
      <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em' }}>Component Relations</div>
            <div style={{ fontSize: 11, color: '#d1d5db', marginTop: 2 }}>On row click → re-run another component with mapped params</div>
          </div>
          <button onClick={() => setCfg('relations', [...(c.config.relations||[]), { id: uid(), targetId: '', paramMap: '' }])}
            style={{ fontSize: 12, padding: '4px 10px', borderRadius: 6, border: '1px solid #e5e8f0', background: '#fff', color: '#374151', cursor: 'pointer' }}>+ Add</button>
        </div>
        {(c.config.relations||[]).map((rel: CompRelation, i: number) => (
          <div key={rel.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 28px', gap: 6, marginBottom: 8, alignItems: 'end' }}>
            <FL label={i===0?'Target Component':''}>
              <select value={rel.targetId}
                onChange={e => setCfg('relations', (c.config.relations||[]).map((r: CompRelation) => r.id===rel.id ? {...r, targetId: e.target.value} : r))}
                style={inp}>
                <option value="">— Select component —</option>
                {(dash.rows ?? []).flatMap((row: DashRow) => row.components)
                  .filter((comp: Component) => comp.id !== c.id)
                  .map((comp: Component) => (
                    <option key={comp.id} value={comp.id}>{comp.title} ({comp.type})</option>
                  ))}
              </select>
            </FL>
            <FL label={i===0?'Param map (srcCol→targetParam)':''}>
              <input value={rel.paramMap}
                onChange={e => setCfg('relations', (c.config.relations||[]).map((r: CompRelation) => r.id===rel.id ? {...r, paramMap: e.target.value} : r))}
                style={inp} placeholder="item→style, brname→brname" />
            </FL>
            <button onClick={() => setCfg('relations', (c.config.relations||[]).filter((r: CompRelation) => r.id !== rel.id))}
              style={{ border: 'none', background: 'transparent', color: '#ca0c45', cursor: 'pointer', fontSize: 14, padding: '0 4px', alignSelf: 'center', marginTop: i===0 ? 16 : 0 }}>✕</button>
          </div>
        ))}
        {(!c.config.relations||c.config.relations.length===0) && (
          <div style={{ fontSize: 12, color: '#d1d5db', padding: '4px 0' }}>No relations — click + Add to create one</div>
        )}
      </div>
      {/* ── Auto Refresh ── */}
      {c.type !== 'tabs' && <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>Auto Refresh</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {/* Toggle */}
          <div onClick={() => setCfg('autoRefresh', !c.config.autoRefresh)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: `1px solid ${c.config.autoRefresh ? '#0747bd' : '#e5e8f0'}`, background: c.config.autoRefresh ? '#eff6ff' : '#fff', userSelect: 'none' as const }}>
            <div style={{ width: 32, height: 18, borderRadius: 9, background: c.config.autoRefresh ? '#0747bd' : '#d1d5db', position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
              <div style={{ position: 'absolute', top: 2, left: c.config.autoRefresh ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
            </div>
            <span style={{ fontSize: 12, fontWeight: 500, color: c.config.autoRefresh ? '#0747bd' : '#374151' }}>Auto refresh</span>
          </div>
          {/* Interval minutes — only shown when autoRefresh is on */}
          {c.config.autoRefresh && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, color: '#6b7280' }}>Every</span>
              <select value={c.config.refreshInterval ?? 5} onChange={e => setCfg('refreshInterval', Number(e.target.value))}
                style={{ padding: '6px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 13, background: '#fff', color: '#0d1a3a', outline: 'none', fontFamily: 'inherit' }}>
                {[1, 2, 3, 5, 10, 15, 30, 60].map(m => (
                  <option key={m} value={m}>{m} {m === 1 ? 'minute' : 'minutes'}</option>
                ))}
              </select>
            </div>
          )}
        </div>
        {c.config.autoRefresh && (
          <p style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
            Component SQL will re-run every {c.config.refreshInterval ?? 5} minute{(c.config.refreshInterval ?? 5) === 1 ? '' : 's'} automatically.
          </p>
        )}
      </div>}
      {(c.type==='table') && <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          <FL label="Show Caption">
            <div onClick={() => setCfg('showCaption', c.config.showCaption === false ? true : false)}
              style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', padding:'6px 12px', borderRadius:8,
                border:`1px solid ${c.config.showCaption !== false ? '#0747bd' : '#e5e8f0'}`,
                background: c.config.showCaption !== false ? '#eff6ff' : '#fff', userSelect:'none' as const }}>
              <div style={{ width:32, height:18, borderRadius:9, background: c.config.showCaption !== false ? '#0747bd' : '#d1d5db', position:'relative', flexShrink:0 }}>
                <div style={{ position:'absolute', top:2, left: c.config.showCaption !== false ? 14 : 2, width:14, height:14, borderRadius:'50%', background:'#fff', transition:'left .15s' }} />
              </div>
              <span style={{ fontSize:12, color: c.config.showCaption !== false ? '#0747bd' : '#374151' }}>
                {c.config.showCaption !== false ? 'On (SQL alias)' : 'Off'}
              </span>
            </div>
          </FL>
        </div>
        <FL label="Column headers override (comma-separated)">
          <input value={(c.config.columns||[]).join(',')} onChange={e => setCfg('columns',e.target.value.split(',').map((s:string)=>s.trim()))} style={inp} placeholder="Leave blank to use SQL alias names" />
        </FL>
      </>}
    </Modal>
  )
}

function SQLViewModal({ comp, dash, onClose }: any) {
  return (
    <Modal title={`SQL — ${comp.title}`} onClose={onClose} footer={<BtnSec onClick={onClose}>Close</BtnSec>}>
      <FL label="Query">
        <textarea readOnly value={comp.sql} rows={8} style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', background: '#f8f9fc', color: '#0d1a3a' }} />
      </FL>
      {dash.params.length > 0 && (
        <FL label="Current parameter values">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr>{['Token','Label','Value'].map(h => <th key={h} style={{ padding: '5px 8px', textAlign: 'left', color: '#9ca3af', borderBottom: '1px solid #e5e8f0', fontWeight: 500 }}>{h}</th>)}</tr></thead>
            <tbody>{dash.params.map((p: DashParam) => (
              <tr key={p.key}>
                <td style={{ padding: '5px 8px', fontFamily: 'monospace', fontSize: 11, color: '#0747bd' }}>{`{{${p.key}}}`}</td>
                <td style={{ padding: '5px 8px', color: '#374151' }}>{p.label}</td>
                <td style={{ padding: '5px 8px', fontFamily: 'monospace', fontSize: 11 }}>{p.value || '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </FL>
      )}
    </Modal>
  )
}

export default DashboardPage