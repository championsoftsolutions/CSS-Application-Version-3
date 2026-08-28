import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../../store/auth'
import { getDashboards, saveDashboards, runDashboardQuery, getForms, getReports } from '../../api'
import toast from 'react-hot-toast'

// ── Types ─────────────────────────────────────────────────────────────────────
type ParamType = 'date' | 'select' | 'text' | 'number' | 'expression'
interface DashParam {
  key: string; label: string; type: ParamType; value: string
  options?: string       // comma-separated static options for 'select'
  sql?: string           // SQL that returns rows for 'select' (first col = value, second col = label)
  expression?: string    // JS expression evaluated against app variables for default value
}
type CompType = 'kpi'|'number'|'bar'|'line'|'area'|'donut'|'pie'|'mixed'|'scatter'|'gauge'|'list'|'trend'|'progress'|'heatmap'|'table'|'text'|'tabs'
interface CompConfig {
  prefix?: string; suffix?: string; format?: 'number'|'lakh'|'decimal'; deltaLabel?: string
  color?: string; valuePrefix?: string; columns?: string[]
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
  staticHtml?: string      // static HTML content for text type (overrides SQL)
  // Tabs type
  tabItems?: { label: string; compType: CompType; sql: string; staticHtml: string; config: CompConfig }[]
  _editorTab?: number      // editor-only: active tab index (not saved to viewer)
  autoRefresh?: boolean    // auto-refresh this component on an interval
  refreshInterval?: number // refresh interval in minutes (default 5)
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
}
interface DashRow {
  id: string; components: Component[]; minHeight?: number
}
interface Dashboard {
  id: string; name: string; color: string
  params: DashParam[]
  rows?: DashRow[]          // components grouped into rows (migrated from components[] if absent)
  components?: Component[]  // flat list — derived from rows, kept for backward compat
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
  const n = parseFloat(v) || 0
  if (cfg.format === 'lakh') { const l = n / 100000; return l >= 1 ? l.toFixed(2) + 'L' : n.toLocaleString('en-IN') }
  if (cfg.format === 'decimal') return n.toFixed(1)
  return Math.round(n).toLocaleString('en-IN')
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

// ── Main Component ────────────────────────────────────────────────────────────
export function DashboardPage() {
  const { app } = useAuthStore()
  const [dashboards, setDashboards] = useState<Dashboard[]>(DEFAULT_DASHBOARDS.map(normaliseDash))
  const [activeId, setActiveId]     = useState<string>('d1')
  const [modal, setModal]           = useState<null|'addDash'|'dashSettings'|'addComp'|'editComp'|'sqlView'>(null)
  const [targetRowId, setTargetRowId] = useState<string|null>(null)
  const [editTarget, setEditTarget] = useState<string|null>(null)
  const [dirty, setDirty]           = useState(false)
  const chartRefs = useRef<Record<string, any>>({})

  const activeDash = dashboards.find(d => d.id === activeId) ?? dashboards[0]

  // ── Load / Save ─────────────────────────────────────────────────────────────
  const OVERVIEW_ID = 'd1'
  const isOverview = activeDash?.id === OVERVIEW_ID

  useEffect(() => {
    if (!app) return
    getDashboards(app).then(r => {
      const data: Dashboard[] = r.data?.data
      if (data && data.length) {
        // Always keep Overview as first tab — never from DB
        const withoutOverview = data.filter((d: Dashboard) => d.id !== OVERVIEW_ID)
        setDashboards([...DEFAULT_DASHBOARDS.map(normaliseDash), ...withoutOverview])
        setActiveId(withoutOverview[0]?.id ?? OVERVIEW_ID)
      }
    }).catch(() => {})
  }, [app])

  const persist = useCallback((dbs: Dashboard[]) => {
    if (!app) return
    // Never save the Overview dashboard — it's always built-in
    const toSave = dbs.filter(d => d.id !== OVERVIEW_ID)
    saveDashboards(app, toSave).then(() => { setDirty(false); toast.success('Saved') }).catch(() => toast.error('Save failed'))
  }, [app])

  const update = (dbs: Dashboard[]) => { setDashboards(dbs); setDirty(true) }

  // ── Run a single component ───────────────────────────────────────────────────
  const runComp = useCallback(async (dash: Dashboard, compId: string) => {
    if (!app) return
    const paramValues: Record<string, any> = {}
    dash.params.forEach(p => { paramValues[p.key] = p.value })
    const comp = (dash.components ?? []).find(c => c.id === compId)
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
      const r = await runDashboardQuery(app, comp.sql, paramValues)
      const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
      const rows: any[] = r.data?.rows ?? []
      setDashboards(prev => prev.map(d => {
        if (d.id !== dash.id) return d
        const updated = (c: Component) => c.id === compId ? { ...c, loading: false, error: errMsg || undefined, data: errMsg ? undefined : parseCompData(comp.type, rows) } : c
        return { ...d, components: (d.components ?? []).map(updated), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(updated) })) }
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
  const addRow = (dashId: string) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, [...(dash.rows ?? []), { id: uid(), components: [] }])
  }
  const deleteRow = (dashId: string, rowId: string) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).filter(r => r.id !== rowId))
  }
  const addCompToRow = (dashId: string, rowId: string, comp: Component) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
    updateRows(dashId, (dash.rows ?? []).map(r => r.id === rowId ? { ...r, components: [...r.components, comp] } : r))
  }
  const updateCompInRow = (dashId: string, comp: Component) => {
    const dash = dashboards.find(d => d.id === dashId)
    if (!dash) return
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

    const newComps = await Promise.all((dash.components ?? []).map(async comp => {
      try {
        // Skip query if staticHtml is set or sql is empty
        if (comp.config?.staticHtml || !comp.sql?.trim())
          return { ...comp, loading: false, error: undefined }
        const r = await runDashboardQuery(app, comp.sql, paramValues)
        const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
        const rows: any[] = r.data?.rows ?? []
        return { ...comp, loading: false, error: errMsg || undefined, data: errMsg ? undefined : parseCompData(comp.type, rows) }
      } catch (e: any) {
        return { ...comp, loading: false, error: e.message }
      }
    }))
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      // Update both components[] and rows[] so Canvas re-renders
      const compMap = new Map(newComps.map(c => [c.id, c]))
      const newRows = (d.rows ?? []).map(r => ({ ...r, components: r.components.map(c => compMap.get(c.id) ?? c) }))
      return { ...d, components: newComps, rows: newRows }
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
        const dash = dashboards.find(d => d.id === activeDash.id)
        if (dash) runComp(dash, comp.id)
      }, mins * 60 * 1000)
      timers.push(id)
    })
    return () => timers.forEach(clearInterval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, (activeDash?.components ?? []).map(c => `${c.id}:${c.config.autoRefresh}:${c.config.refreshInterval}`).join(',')])

  // ── Parse server rows into component data format ─────────────────────────────
  function parseCompData(type: CompType, rows: any[]): any {
    if (!rows.length) {
      if (['list','trend','progress','scatter','heatmap'].includes(type)) return []
      if (type === 'table')    return { rows: [], headers: [], rawRows: [] }
      if (type === 'gauge')    return { value: 0, max: 100, label: '' }
      if (type === 'number')   return { value: 0, label: '' }
      if (type === 'text')     return { content: '' }
      if ((type as string) === 'tabs') return { content: '' }
      if (type === 'mixed')    return { labels: [], bars: [], lines: [] }
      return { labels: [], values: [] }
    }
    if (type === 'kpi') {
      const r = rows[0]; const keys = Object.keys(r)
      const ci = (aliases: string[]) => {
        for (const a of aliases) {
          const found = keys.find(k => k.toLowerCase() === a.toLowerCase())
          if (found !== undefined && r[found] !== undefined && r[found] !== null) return r[found]
        }
        return undefined
      }
      // 'descr' alias accepted alongside 'desc' (Oracle: DESC is a reserved keyword)
      // 'max_val' accepted alongside 'max' (Oracle: MAX is a reserved aggregate function)
      return { ...r, value: ci(['value','val']) ?? r[keys[0]] ?? 0, delta: ci(['delta','change']) ?? null, desc: ci(['desc','descr','label','description']) ?? (keys[2] ? r[keys[2]] : null) ?? null, prefix: ci(['prefix']) ?? (keys[3] ? r[keys[3]] : null) ?? null, suffix: ci(['suffix']) ?? (keys[4] ? r[keys[4]] : null) ?? null }
    }
    if (type === 'number') {
      const r = rows[0]; const keys = Object.keys(r)
      return { value: r['value'] ?? r['val'] ?? r[keys[0]] ?? 0, label: r['label'] ?? r[keys[1]] ?? '' }
    }
    if (['bar','donut','line','area','pie'].includes(type)) {
      const keys = Object.keys(rows[0]); const lk = keys[0]; const vk = keys[1] ?? keys[0]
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
        onNew={() => setModal('addDash')} onDelete={(id: string) => {
          const nd = dashboards.filter(d => d.id !== id)
          update(nd); if (activeId === id) setActiveId(nd[0]?.id ?? '')
        }} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <Topbar dash={activeDash} dirty={dirty} isOverview={isOverview}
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
                const newRowId = uid()
                addRow(activeId)
                setTargetRowId(newRowId)
              } else {
                setTargetRowId(rows[rows.length - 1]?.id ?? null)
              }
              setModal('addComp')
            })}
          onSettings={isOverview ? undefined : () => setModal('dashSettings')} />
        <Canvas dash={activeDash} isReadonly={isOverview}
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
      {modal === 'addComp' && activeDash && <AddCompModal dash={activeDash} onClose={() => setModal(null)}
        onAdd={(comp: Component) => {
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
      {modal === 'editComp' && activeDash && editTarget && <EditCompModal
        comp={(activeDash.components ?? []).find(c => c.id === editTarget)!}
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
        comp={(activeDash.components ?? []).find(c => c.id === editTarget)!}
        dash={activeDash}
        onClose={() => setModal(null)} />}
    </div>
  )
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function Sidebar({ dashboards, activeId, onSelect, onNew, onDelete }: any) {
  return (
    <div style={{ width: 200, background: '#f8f9fc', borderRight: '1px solid #e5e8f0', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
      <div style={{ padding: '14px 16px 10px', borderBottom: '1px solid #e5e8f0', fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Dashboards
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
            {dashboards.length > 1 && d.id !== 'd1' && (
              <span onClick={e => { e.stopPropagation(); if (confirm('Delete this dashboard?')) onDelete(d.id) }}
                style={{ fontSize: 11, color: '#ca0c45', opacity: 0, cursor: 'pointer', padding: '0 2px' }}
                onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
                onMouseLeave={e => (e.currentTarget.style.opacity = '0')}>✕</span>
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
function Topbar({ dash, dirty, isOverview, onParamChange, onRefresh, onSave, onAddComp, onSettings }: any) {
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
        {onSettings && <IBtn icon="⚙" title="Settings" onClick={onSettings} />}
        {dirty && !isOverview && <IBtn icon="💾" title="Save dashboards" label="Save" onClick={onSave} accent />}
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

// ── Canvas ─────────────────────────────────────────────────────────────────────
function Canvas({ dash, onEdit, onDelete, onSqlView, onRefreshComp, onNavigate, onAddRow, onDeleteRow, onAddComp, onRelationClick, onDrilldown, onMoveComp, onRowHeight, chartRefs, isReadonly }: any) {
  // drag state: which comp is being dragged
  const drag = useRef<{ compId: string; fromRowId: string } | null>(null)
  const [overRowId, setOverRowId]   = useState<string|null>(null)
  const [overCompId, setOverCompId] = useState<string|null>(null)

  if (!dash) return null
  const rows: DashRow[] = dash.rows ?? []
  if (!rows.length || rows.every((r: DashRow) => !r.components.length)) return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', gap: 10, fontSize: 13 }}>
      <span style={{ fontSize: 32 }}>⊞</span>
      <p>No components yet — click <strong>+ Component</strong> to add one</p>
    </div>
  )

  const onDragStart = (compId: string, rowId: string) => {
    drag.current = { compId, fromRowId: rowId }
  }

  const onDrop = (toRowId: string, beforeCompId?: string) => {
    if (!drag.current) return
    const { compId, fromRowId } = drag.current
    drag.current = null; setOverRowId(null); setOverCompId(null)
    if (compId === beforeCompId) return
    onMoveComp(compId, fromRowId, toRowId, beforeCompId)
  }

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: 16, background: '#f0f2f7', display: 'flex', flexDirection: 'column', gap: 12 }}>
      {rows.map((row: DashRow, ri: number) => (
        <div key={row.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
          onDragOver={e => { e.preventDefault(); setOverRowId(row.id) }}
          onDrop={e => { e.preventDefault(); onDrop(row.id) }}>
          {/* Row header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em' }}>Row {ri + 1}</span>
            <div style={{ flex: 1, height: 1, background: '#e5e8f0' }} />
            {/* Row height selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
              <span style={{ fontSize: 10, color: '#9ca3af' }}>H:</span>
              <select value={row.minHeight ?? 120} onChange={e => onRowHeight(row.id, Number(e.target.value))}
                style={{ fontSize: 11, border: '1px solid #e5e8f0', borderRadius: 4, padding: '1px 4px', background: '#fff', color: '#374151', cursor: 'pointer' }}>
                {[80, 100, 120, 150, 180, 220, 260, 300, 350, 400, 500, 600, 700, 800].map(h =>
                  <option key={h} value={h}>{h}px</option>
                )}
                <option value={9999}>Full ↕</option>
              </select>
            </div>
            <button onClick={() => onAddComp(row.id)} title="Add component to this row"
              style={{ fontSize: 11, padding: '2px 8px', border: '1px solid #e5e8f0', borderRadius: 5, background: '#fff', color: '#6b7280', cursor: 'pointer' }}>+ Add</button>
            <button onClick={() => onDeleteRow(row.id)} title="Delete row"
              style={{ fontSize: 11, padding: '2px 6px', border: '1px solid #fca5a5', borderRadius: 5, background: '#fff', color: '#ca0c45', cursor: 'pointer' }}>✕ Row</button>
          </div>
          {/* Row grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 12,
            gridAutoRows: row.minHeight === 9999 ? 'calc(100vh - 160px)' : `${row.minHeight ?? 120}px`,
            alignItems: 'stretch',
            background: overRowId === row.id && drag.current?.fromRowId !== row.id ? 'rgba(7,71,189,.04)' : 'transparent',
            borderRadius: 8, border: overRowId === row.id && drag.current?.fromRowId !== row.id ? '2px dashed #0747bd' : '2px solid transparent',
            transition: 'all .15s' }}>
            {row.components.map((comp: Component) => (
              <div key={comp.id}
                draggable
                onDragStart={e => { e.stopPropagation(); onDragStart(comp.id, row.id) }}
                onDragOver={e => { e.preventDefault(); e.stopPropagation(); setOverCompId(comp.id); setOverRowId(row.id) }}
                onDrop={e => { e.preventDefault(); e.stopPropagation(); onDrop(row.id, comp.id) }}
                onDragEnd={() => { drag.current = null; setOverRowId(null); setOverCompId(null) }}
                style={{
                  gridColumn: `span ${comp.span || 6}`,
                  opacity: drag.current?.compId === comp.id ? 0.4 : 1,
                  outline: overCompId === comp.id && drag.current?.compId !== comp.id ? '2px solid #0747bd' : 'none',
                  borderRadius: 12, transition: 'opacity .15s, outline .1s',
                  cursor: 'grab', display: 'flex', flexDirection: 'column', height: '100%',
                }}>
                <CompCard comp={comp} onEdit={onEdit} onDelete={onDelete} onSqlView={onSqlView}
                  onRefreshComp={onRefreshComp} onNavigate={onNavigate} chartRefs={chartRefs}
                  dashParams={dash?.params} onRelationClick={onRelationClick} onDrilldown={onDrilldown} />
              </div>
            ))}
            {row.components.length === 0 && (
              <div style={{ gridColumn: 'span 12', padding: 20, textAlign: 'center', color: '#d1d5db', fontSize: 12, border: '1px dashed #e5e8f0', borderRadius: 8, cursor: 'pointer' }}
                onClick={() => onAddComp(row.id)}>
                Empty row — click + Add to add a component
              </div>
            )}
          </div>
        </div>
      ))}
      {/* Add row button — hidden for built-in Overview */}
      {!isReadonly && <button onClick={onAddRow}
        style={{ border: '1px dashed #d1d5db', background: 'none', borderRadius: 10, padding: '10px', fontSize: 12, color: '#9ca3af', cursor: 'pointer', textAlign: 'center' }}>
        + Add Row
      </button>}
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

  return (
    <div style={{ ...spanStyle, background: cardBg, border: cardBorder, borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', position: 'relative', opacity: comp.config?.hidden ? 0.4 : 1 }}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div style={{ padding: '12px 14px 6px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 12, color: comp.config?.titleColor || defaultTitleColor, fontWeight: comp.config?.titleBold ? 700 : 400 }}>{comp.title}</span>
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
        style={{ padding: '4px 14px 14px', flex: 1, overflow: 'auto', minHeight: 0, cursor: comp.config?.linkType && comp.config?.linkName ? 'pointer' : 'default' }}>
        {comp.loading ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
         : comp.error  ? <div style={{ color: '#ca0c45', fontSize: 11 }}>{comp.error}</div>
         : <CompBody comp={comp} chartRefs={chartRefs} onRowClick={(rowData: any) => {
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
function ChartCanvas({ comp, onRowClick }: { comp: Component; onRowClick?: (rowData: any) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { type, config, data } = comp
  const PALETTE: string[] = ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50']
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return
    const win = window as any; if (!win.Chart) return
    const color = config.color || '#0747bd'
    const d: any = data || { labels: [], values: [] }
    let chart: any = null
    const onClick = (labels: string[], values: number[]) => onRowClick ? (_: any, els: any[]) => {
      if (els.length) { const i = els[0].index; onRowClick({ item: labels[i]??'', label: labels[i]??'', value: String(values[i]??0), val: values[i]??0 }) }
    } : undefined
    if (type === 'bar') {
      chart = new win.Chart(canvas, { type: 'bar', data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: color, borderRadius: 4, borderSkipped: false }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'line' || type === 'area') {
      chart = new win.Chart(canvas, { type: 'line', data: { labels: d.labels||[], datasets: [{ data: d.values||[], borderColor: color, backgroundColor: type==='area' ? color+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'donut') {
      chart = new win.Chart(canvas, { type: 'doughnut', data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'pie') {
      chart = new win.Chart(canvas, { type: 'pie', data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onClick(d.labels||[], d.values||[]) } })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      chart = new win.Chart(canvas, { type: 'scatter', data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color+'cc', pointRadius: 5 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) onRowClick(rows2[els[0].index]??{}) } : undefined } })
    } else if (type === 'mixed') {
      const dm: any = data || { labels: [], bars: [], lines: [] }
      chart = new win.Chart(canvas, { type: 'bar', data: { labels: dm.labels||[], datasets: [{ type: 'bar' as const, data: dm.bars||[], backgroundColor: color+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' }, { type: 'line' as const, data: dm.lines||[], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } }, scales: { x: { grid: { display: false } }, y: { position: 'left' as const }, y1: { grid: { display: false }, position: 'right' as const } } } })
    }
    return () => { try { chart?.destroy() } catch {} }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <canvas ref={canvasRef} role="img" aria-label={comp.title} style={{ cursor: onRowClick ? 'pointer' : 'default', width: '100%', height: '100%' }} />
}

// ── CompBody ──────────────────────────────────────────────────────────────────
function CompBody({ comp, chartRefs, onRowClick }: { comp: Component; chartRefs: any; onRowClick?: (rowData: any) => void }) {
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
    const onChartClick = onRowClick ? (_: any, elements: any[]) => {
      if (!elements.length) return
      const idx = elements[0].index
      const label = (d.labels||[])[idx] ?? ''; const value = (d.values||[])[idx] ?? 0
      onRowClick({ item: label, label, value: String(value), val: value })
    } : undefined
    if (type === 'bar') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: color, borderRadius: 4, borderSkipped: false }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onChartClick }
      })
    } else if (type === 'donut') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'doughnut',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50'], hoverOffset: 4 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onChartClick }
      })
    } else if (type === 'pie') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'pie',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50'], hoverOffset: 4 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onChartClick }
      })
    } else if (type === 'line' || type === 'area') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'line',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], borderColor: color, backgroundColor: type === 'area' ? color+'33' : 'transparent', fill: type === 'area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onChartClick }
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
    return (
      <div>
        <div style={{ fontSize: 28, fontWeight: 800, lineHeight: 1 }}>
          {prefix && <span style={{ color: prefixColor }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor }}>{suffix}</span>}
        </div>
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
          {!config.hideDelta && delta !== null && delta !== undefined && (
            <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 10, background: up ? '#dcfce7' : '#fee2e2', color: up ? '#16a34a' : '#dc2626' }}>
              {up ? '▲' : '▼'} {Math.abs(parseFloat(delta)).toFixed(1)}%
            </span>
          )}
          {!config.hideSubLabel && subText && <span style={{ fontSize: 11, color: subLabelColor }}>{subText}</span>}
        </div>
      </div>
    )
  }
  if (['bar','donut','line','area','pie','scatter','mixed'].includes(type)) {
    const chartKey = `${comp.id}-${type}-${JSON.stringify(data)?.length ?? 0}`
    return <div style={{ position: 'relative', height: 180 }}><ChartCanvas key={chartKey} comp={comp} onRowClick={onRowClick} /></div>
  }
  if (type === 'list') {
    const rows: any[] = Array.isArray(data) ? data : []
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }} style={{ display: 'flex', alignItems: 'center', padding: '6px 0', borderBottom: i < rows.length-1 ? '1px solid #f3f4f6' : 'none', gap: 8, fontSize: 12, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 18, color: '#d1d5db', textAlign: 'right', flexShrink: 0 }}>{i+1}</span>
            <span style={{ flex: 1, color: '#0d1a3a' }}>{r.name}</span>
            <span style={{ color: '#374151', fontVariantNumeric: 'tabular-nums' }}>{r.value}</span>
            {r.badge && <span style={{ padding: '2px 7px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: r.btype==='green'?'#dcfce7':r.btype==='amber'?'#fef3c7':r.btype==='red'?'#fee2e2':'#dbeafe', color: r.btype==='green'?'#16a34a':r.btype==='amber'?'#b45309':r.btype==='red'?'#dc2626':'#1d4ed8' }}>{r.badge}</span>}
          </div>
        ))}
      </div>
    )
  }
  if (type === 'table') {
    const d: any = data || {}
    const cfg: any = comp.config || {}
    const cols: string[] = cfg.columns || Object.keys((d.rows||[[]])[0]||{})
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr>{cols.map((c:string) => <th key={c} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e8f0', whiteSpace: 'nowrap' }}>{c}</th>)}</tr></thead>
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
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 80, color: '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0 }}>{r.label}</span>
            <div style={{ flex: 1, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${r.pct}%`, height: '100%', background: color, borderRadius: 3, transition: 'width .4s' }} />
            </div>
            <span style={{ width: 44, textAlign: 'right', color: '#374151', fontVariantNumeric: 'tabular-nums' }}>{r.val}</span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'trend') {
    const rows: any[] = Array.isArray(data) ? data : []; const color = config.color || '#0747bd'
    const maxVal = Math.max(...rows.map(r => r.val || 0), 1)
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: i<rows.length-1?'1px solid #f3f4f6':'none', fontSize: 12, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: color, flexShrink: 0 }} />
            <span style={{ flex: 1, color: '#6b7280' }}>{r.label}</span>
            <div style={{ width: 60, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden', flexShrink: 0 }}>
              <div style={{ width: `${Math.max(2, Math.round((r.val / maxVal) * 100))}%`, height: '100%', background: color, borderRadius: 3 }} />
            </div>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: '#0d1a3a', minWidth: 48, textAlign: 'right' }}>
              {Number.isInteger(r.val) ? r.val.toLocaleString('en-IN') : r.val.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
            </span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'tabs') {
    return <TabsPreview config={config} />
  }
  return <div style={{ color: '#9ca3af', fontSize: 12 }}>No data</div>
}

function TabsPreview({ config }: { config: any }) {
  const tabItems: any[] = config?.tabItems ?? []
  const [activeTab, setActiveTab] = useState(0)
  const tab = tabItems[activeTab]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e5e8f0', marginBottom: 8, flexShrink: 0 }}>
        {tabItems.map((t: any, i: number) => (
          <button key={i} onClick={() => setActiveTab(i)}
            style={{ padding: '5px 14px', fontSize: 12, border: 'none', borderBottom: activeTab===i ? '2px solid #0747bd' : '2px solid transparent',
              marginBottom: -2, background: 'none', cursor: 'pointer', fontWeight: activeTab===i ? 600 : 400,
              color: activeTab===i ? '#0747bd' : '#6b7280' }}>
            {t.label || `Tab ${i+1}`}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 12 }}>
        {tab ? `${tab.compType || 'table'} — ${tab.sql?.trim() ? 'SQL configured' : 'No SQL'}` : 'No tabs configured'}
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
const FRow = ({ children }: any) => <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>{children}</div>
const inp: any = { width: '100%', padding: '8px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', color: '#0d1a3a', background: '#fff', boxSizing: 'border-box' as any }
const BtnPrim = ({ onClick, children }: any) => <button onClick={onClick} style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: '#0747bd', color: '#fff', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600 }}>{children}</button>
const BtnSec  = ({ onClick, children }: any) => <button onClick={onClick} style={{ padding: '8px 18px', borderRadius: 8, border: '1px solid #e5e8f0', background: '#fff', color: '#374151', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>{children}</button>

function AddDashModal({ onClose, onAdd }: any) {
  const [name, setName] = useState('New Dashboard')
  const [color, setColor] = useState('#0747bd')
  return (
    <Modal title="New dashboard" onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => { const rid = uid(); onAdd({ id: uid(), name, color, params: [{ key: 'date', label: 'Date', type: 'date', value: new Date().toISOString().slice(0,10) }], rows: [{ id: rid, components: [] }], components: [] }) }}>Create</BtnPrim></>}>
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
  const [span, setSpan]   = useState(3)
  const [sql, setSql]     = useState(DEFAULT_SQL['kpi'])
  const handleTypeChange = (t: CompType) => { setType(t); setSql(DEFAULT_SQL[t] ?? DEFAULT_SQL['kpi']) }
  const paramHints = dash.params.map((p: DashParam) => `{{${p.key}}}`).join(', ')
  return (
    <Modal title="Add component" onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => onAdd({ id: uid(), type, title, span, sql, config: { prefix: '', suffix: '', format: 'number', deltaLabel: '' }, data: null })}>Add</BtnPrim></>}>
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
      <FRow>
        <FL label="Title"><input value={title} onChange={e => setTitle(e.target.value)} style={inp} /></FL>
        <FL label="Column span (3–12)">
          <select value={span} onChange={e => setSpan(Number(e.target.value))} style={inp}>
            {[3,4,6,8,12].map(v => <option key={v} value={v}>{v} — {({3:'Quarter',4:'Third',6:'Half',8:'Two-thirds',12:'Full'})[v]}</option>)}
          </select>
        </FL>
      </FRow>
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
        style={{ flex: 1, padding: '7px 10px', border: '1px solid #e5e8f0', borderRadius: 8, fontSize: 12, fontFamily: 'monospace', color: '#0d1a3a', background: '#fff', outline: 'none' }}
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
  return (
    <Modal title={`Edit — ${c.title} (${COMP_TYPES.find(ct => ct.t === c.type)?.label ?? c.type})`} onClose={onClose} footer={<><BtnSec onClick={onClose}>Cancel</BtnSec><BtnPrim onClick={() => onSave(c)}>Save</BtnPrim></>}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 120px', gap: 10 }}>
        <FL label="Title"><input value={c.title} onChange={e => set('title',e.target.value)} style={inp} /></FL>
        <FL label="Component Type">
          <select value={c.type} onChange={e => set('type', e.target.value as CompType)} style={inp}>
            {COMP_TYPES.map(ct => (
              <option key={ct.t} value={ct.t}>{ct.label}</option>
            ))}
          </select>
        </FL>
        <FL label="Column span">
          <select value={c.span} onChange={e => set('span',Number(e.target.value))} style={inp}>
            {[3,4,6,8,12].map(v => <option key={v} value={v}>{v} columns</option>)}
          </select>
        </FL>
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
      {c.type !== 'tabs' && (
        <FL label="SQL query">
          <textarea value={c.sql} onChange={e => set('sql',e.target.value)} rows={5} style={{ ...inp, fontFamily: 'monospace', fontSize: 11, resize: 'vertical', lineHeight: 1.5, background: '#fff' }} />
          {paramHints && <span style={{ fontSize: 11, color: '#9ca3af' }}>Params: <code>{paramHints}</code></span>}
        </FL>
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

              </div>
            )}
          </>
        )
      })()}
      {(c.type === 'kpi' || c.type === 'number') && (
        <>
          <FRow>
            <FL label="Value prefix"><input value={c.config.prefix||''} onChange={e => setCfg('prefix',e.target.value)} style={inp} placeholder="or SQL: '₹' AS prefix" /></FL>
            <FL label="Value suffix"><input value={c.config.suffix||''} onChange={e => setCfg('suffix',e.target.value)} style={inp} placeholder="or SQL: ' kg' AS suffix" /></FL>
          </FRow>
          <FL label="Delta / sub label"><input value={c.config.deltaLabel||''} onChange={e => setCfg('deltaLabel',e.target.value)} style={inp} placeholder="or SQL: '...' AS desc" /></FL>
        </>
      )}
      {(c.type !== 'kpi' && c.type !== 'number' && c.type !== 'tabs') && (
        <FL label="Accent color (Bar/Donut/Progress/Trend)"><ColorInput value={c.config.color||'#0747bd'} onChange={v => setCfg('color',v)} /></FL>
      )}
      {c.type === 'kpi' && <>
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12, marginTop: 2 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>KPI Colors</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            <FL label="Card background"><ColorInput value={c.config.cardBg||'#ffffff'} onChange={v => setCfg('cardBg',v)} /></FL>
            <FL label="Value color"><ColorInput value={c.config.valueColor||'#0d1a3a'} onChange={v => setCfg('valueColor',v)} /></FL>
            <FL label="Prefix color"><ColorInput value={c.config.prefixColor||'#0d1a3a'} onChange={v => setCfg('prefixColor',v)} /></FL>
            <FL label="Suffix color"><ColorInput value={c.config.suffixColor||'#0d1a3a'} onChange={v => setCfg('suffixColor',v)} /></FL>
            <FL label="Sub label color"><ColorInput value={c.config.subLabelColor||'#9ca3af'} onChange={v => setCfg('subLabelColor',v)} /></FL>
          </div>
        </div>
        <div style={{ borderTop: '1px solid #f3f4f6', paddingTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>KPI Options</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {([
              ['hideDelta',    'Hide delta badge'],
              ['hideSubLabel', 'Hide sub label'],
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
      {(c.type==='table') && <FL label="Column headers (comma-separated)">
        <input value={(c.config.columns||[]).join(',')} onChange={e => setCfg('columns',e.target.value.split(',').map((s:string)=>s.trim()))} style={inp} placeholder="Col1,Col2,Col3" />
      </FL>}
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