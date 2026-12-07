import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { withPartitionFilter } from './partitionFilter'
import { createPortal } from 'react-dom'
import { useFormState } from '../service/FormContext'
import { queryData } from '../../api'
import toast from 'react-hot-toast'
import { appService } from '../../services/AppService'
import ColumnFilterPopup, {
  type ColFilter, makeEmptyFilter, FunnelIcon,
  isFilterActive, applyColFilter, compareFormatted,
} from '../components/ColumnFilterPopup'

interface Props { onClose: () => void }
type SortDir = 'asc' | 'desc'
type SearchMode = 'Contains' | 'Equals' | 'Starts With' | 'Ends With' | 'Not Contains'

interface SearchRow { id: number; col: string; mode: SearchMode; value: string }

interface ColDef {
  name: string; caption: string
  isNum: boolean; isDate: boolean; dateMode?: string
  isBinary?: boolean   // ← rendered as Yes/No pill
  isGrid?: boolean
  gridTable?: string
  gridMasterFk?: string
  isGridRef?: boolean
  gridRefTable?: string
  gridRefPK?: string
  gridRefDisp?: string
  gridRefCrossSchema?: boolean
  hidden?: boolean
}

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  return cssVar || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

function buildSearchQuery(schema: any, appVars: Record<string, any> = {}): { sql: string; cols: ColDef[]; filterParams: string[]; headerColNames: string[] } {
  const resolveC = (c: string) => !c?.includes('{') ? c : c.replace(/\{([^}]+)\}/g, (_: string, k: string) => { const v = appVars[k]; return v != null ? String(v) : `{${k}}` })
  const allDocs = schema.documents || []
  if (!allDocs.length) return { sql: '' as string, cols: [] as ColDef[], filterParams: [] as string[], headerColNames: [] as string[] }
  const masterDoc = allDocs.find((d: any) => !d.asGrid)
  if (!masterDoc)   return { sql: '' as string, cols: [] as ColDef[], filterParams: [] as string[], headerColNames: [] as string[] }

  const tbl   = masterDoc.tableName.toLowerCase()
  const pkCol = `${tbl}id`

  const seen = new Set<string>()
  const headerFields: any[] = []
  const gridFieldDefs: any[] = []

  // Build a visual order map from masterDoc.groups → items (form layout order)
  // So Search For list matches the exact field order visible on the form
  const visualOrderMap = new Map<string, number>()
  const masterGroups = masterDoc.groups || []
  let vIdx = 0
  for (const grp of masterGroups) {
    for (const item of (grp.items || [])) {
      const fname = item.name || item.id
      if (fname && !visualOrderMap.has(fname)) visualOrderMap.set(fname, vIdx++)
    }
  }

  for (const doc of allDocs) {
    for (const f of (doc.fields || [])) {
      if (seen.has(f.name)) continue
      seen.add(f.name)
      if (f.hidden || f.name === 'recid') continue
      if (f.modeOfEntry === 'Image' || f.isImage || f.imgUpload) continue
      if (!f.saveControl && !doc.asGrid) continue
      if (doc.asGrid) {
        // Grid field: only hidden:false (explicit) AND saveControl:true (real DB column)
        if (f.hidden === false && f.saveControl) gridFieldDefs.push({ ...f, _gridTable: doc.tableName.toLowerCase(), _gridMasterFk: `${tbl}id` })
      }
      else headerFields.push(f)
    }
  }

  // Sort header fields by visual form order (groups → items sequence)
  // Fields not in any group keep their original schema order (appended last)
  if (visualOrderMap.size > 0) {
    headerFields.sort((a, b) => {
      const ai = visualOrderMap.has(a.name) ? visualOrderMap.get(a.name)! : 99999
      const bi = visualOrderMap.has(b.name) ? visualOrderMap.get(b.name)! : 99999
      return ai - bi
    })
  }

  const selectParts: string[] = [`t1."${pkCol}" AS "${pkCol}"`]
  const joinParts: string[]   = []
  const cols: ColDef[]        = []
  let joinIdx = 1

  // A header DC kept in another table (einve: dc4 → shipdet) is a 1:1 row whose own
  // PK (<table>id) holds the master id — LEFT JOIN it and read its fields from there.
  const srcOf = new Map<string, string>()          // field name (lc) → table alias
  {
    const aliasOfTbl = new Map<string, string>()
    for (const doc of allDocs) {
      if (doc.asGrid || doc.asPopGrid) continue
      const t = String(doc.tableName || '').trim().toLowerCase()
      if (!t || t === tbl) continue
      if (!aliasOfTbl.has(t)) {
        const a = `x${aliasOfTbl.size + 1}`
        aliasOfTbl.set(t, a)
        joinParts.push(`LEFT JOIN "${t}" ${a} ON ${a}."${t}id" = t1."${pkCol}"`)
      }
      for (const f of doc.fields || []) if (f?.name && !srcOf.has(f.name.toLowerCase())) srcOf.set(f.name.toLowerCase(), aliasOfTbl.get(t)!)
    }
    for (const f of (masterDoc.fields || [])) if (f?.name) srcOf.delete(f.name.toLowerCase())
  }
  const src = (name: string) => srcOf.get(String(name).toLowerCase()) ?? 't1'

  for (const f of headerFields) {
    const isRef = f.isReference && f.sql?.sourceField && f.sql?.sourceTable
    if (isRef) {
      const isCrossSchema1 = String(f.sql.sourceTable).includes('.')
      const refTable   = f.sql.sourceTable.toLowerCase()
      const refPK      = f.sql.sourceField.toLowerCase()
      const dispField  = (f.sql.fields?.length > 1 ? f.sql.fields[1] : (f.sql.fields?.[0] ?? refPK)).toLowerCase()
      const alias      = `j${joinIdx++}`
      joinParts.push(`LEFT JOIN ${isCrossSchema1 ? refTable : `"${refTable}"`} ${alias} ON ${src(f.name)}."${f.name}" = ${alias}."${refPK}"`)
      selectParts.push(`${alias}."${dispField}" AS "${f.name}"`)
    } else {
      selectParts.push(`${src(f.name)}."${f.name}" AS "${f.name}"`)
    }
    cols.push({ name: f.name, caption: resolveC(f.caption || f.name), isNum: f.fieldType === 'numeric', isDate: f.fieldType === 'date' || f.fieldType === 'datetime', dateMode: f.dateMode, isBinary: f.fieldType === 'binary' })
  }

  const filterParams: string[] = []
  const filterClause = schema.filterData
    ? ' AND (' + schema.filterData.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_: string, name: string) => {
        if (!filterParams.includes(name)) filterParams.push(name)
        return `:${name}`
      }) + ')'
    : ''

  const baseSql = [`SELECT ${selectParts.join(', ')}`, `FROM "${tbl}" t1`, ...joinParts, `WHERE t1."tsid" = :tsid${filterClause}`, `ORDER BY t1."${pkCol}" DESC`, `LIMIT 1000`].join(' ')

  for (const f of gridFieldDefs) {
    const isRef = f.isReference && f.sql?.sourceField && f.sql?.sourceTable
    cols.push({
      name: f.name, caption: resolveC(f.caption || f.name),
      isNum: f.fieldType === 'numeric', isDate: f.fieldType === 'date' || f.fieldType === 'datetime', dateMode: f.dateMode,
      isBinary: f.fieldType === 'binary',
      isGrid: true, hidden: f.hidden, gridTable: f._gridTable, gridMasterFk: f._gridMasterFk,
      isGridRef: isRef,
      gridRefCrossSchema: isRef ? String(f.sql.sourceTable).includes('.') : false,
      gridRefTable: isRef ? f.sql.sourceTable.toLowerCase() : undefined,
      gridRefPK:    isRef ? f.sql.sourceField.toLowerCase()  : undefined,
      gridRefDisp:  isRef ? (f.sql.fields?.length > 1 ? f.sql.fields[1] : (f.sql.fields?.[0] ?? f.sql.sourceField)).toLowerCase() : undefined,
    })
  }

  const headerColNames = headerFields.map(f => f.name)
  return { sql: baseSql, cols, filterParams, headerColNames }
}

// Apply mode operator to SQL expression
function modeExpr(expr: string, mode: SearchMode, paramName: string): string {
  switch (mode) {
    case 'Equals':       return `CAST(${expr} AS TEXT) = :${paramName}`
    case 'Starts With':  return `CAST(${expr} AS TEXT) ILIKE :${paramName}`
    case 'Ends With':    return `CAST(${expr} AS TEXT) ILIKE :${paramName}`
    case 'Not Contains': return `CAST(${expr} AS TEXT) NOT ILIKE :${paramName}`
    default:              return `CAST(${expr} AS TEXT) ILIKE :${paramName}`  // Contains
  }
}
function modeValue(val: string, mode: SearchMode): string {
  switch (mode) {
    case 'Equals':       return val
    case 'Starts With':  return `${val}%`
    case 'Ends With':    return `%${val}`
    default:              return `%${val}%`
  }
}

// Build final SQL with all search conditions + visible grid columns in SELECT
function buildMultiSearchSql(
  baseSql: string, rows: SearchRow[], cols: ColDef[], visibleGridCols: ColDef[] = [],
  partitionActive?: { field: string; cols: Record<string, string> }
): { sql: string; extraParams: Record<string, string> } {
  const extraParams: Record<string, string> = {}

  const gridRows = rows.filter(r => {
    if (!r.col || !r.value.trim()) return false
    return cols.find(c => c.name === r.col)?.isGrid
  })

  let sql = baseSql

  // Unified alias map — one entry per grid table, shared across search + display cols
  const gridTableAlias = new Map<string, string>()
  const gridJoinParts: string[] = []
  const selectExtras: string[] = []
  const whereClauses: string[] = []
  let aliasIdx = 0

  // Helper: get or create alias for a grid table
  const getGridAlias = (gridTable: string, masterFk: string) => {
    if (!gridTableAlias.has(gridTable)) {
      const alias = `g${aliasIdx++}`
      gridTableAlias.set(gridTable, alias)
      // partitioned form: also match the grid's partition column (finyeardc2 = t1.finyear) —
      // always true for real rows, and lets PostgreSQL read only that year's grid partition
      const pcol = partitionActive?.cols?.[gridTable]
      const pJoin = pcol && /^[A-Za-z_][A-Za-z0-9_]*$/.test(pcol) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(partitionActive!.field)
        ? ` AND ${alias}."${pcol}" = t1."${partitionActive!.field}"` : ''
      gridJoinParts.push(`LEFT JOIN "${gridTable}" ${alias} ON t1."${masterFk}" = ${alias}."${masterFk}"${pJoin}`)
    }
    return gridTableAlias.get(gridTable)!
  }

  // Track ref JOINs to avoid duplicates
  const refJoined = new Set<string>()

  // ── Search condition grid cols (WHERE filter) ──────────────────────────────
  gridRows.forEach((r, idx) => {
    const col = cols.find(c => c.name === r.col)!
    const paramName = `sv${idx}`
    extraParams[paramName] = modeValue(r.value.trim(), r.mode)
    const gAlias = getGridAlias(col.gridTable!, col.gridMasterFk!)

    let filterExpr: string
    if (col.isGridRef && col.gridRefTable && col.gridRefPK && col.gridRefDisp) {
      const rAlias = `grs${idx}`
      if (!refJoined.has(rAlias)) {
        refJoined.add(rAlias)
        gridJoinParts.push(`LEFT JOIN ${col.gridRefCrossSchema ? col.gridRefTable : `"${col.gridRefTable}"`} ${rAlias} ON ${gAlias}."${col.name}" = ${rAlias}."${col.gridRefPK}"`)
      }
      filterExpr = `${rAlias}."${col.gridRefDisp}"`
      if (!selectExtras.find(s => s.endsWith(`AS "${col.name}"`)))
        selectExtras.push(`${rAlias}."${col.gridRefDisp}" AS "${col.name}"`)
    } else {
      filterExpr = `${gAlias}."${col.name}"`
      if (!selectExtras.find(s => s.endsWith(`AS "${col.name}"`)))
        selectExtras.push(`${gAlias}."${col.name}" AS "${col.name}"`)
    }
    whereClauses.push(modeExpr(filterExpr, r.mode, paramName))
  })

  // ── Visible grid cols (SELECT display — not already added by search) ───────
  visibleGridCols.forEach((col, vIdx) => {
    if (selectExtras.find(s => s.endsWith(`AS "${col.name}"`))) return  // already added
    const gAlias = getGridAlias(col.gridTable!, col.gridMasterFk!)

    if (col.isGridRef && col.gridRefTable && col.gridRefPK && col.gridRefDisp) {
      const rAlias = `grv${vIdx}`
      if (!refJoined.has(rAlias)) {
        refJoined.add(rAlias)
        gridJoinParts.push(`LEFT JOIN ${col.gridRefCrossSchema ? col.gridRefTable : `"${col.gridRefTable}"`} ${rAlias} ON ${gAlias}."${col.name}" = ${rAlias}."${col.gridRefPK}"`)
      }
      selectExtras.push(`${rAlias}."${col.gridRefDisp}" AS "${col.name}"`)
    } else {
      selectExtras.push(`${gAlias}."${col.name}" AS "${col.name}"`)
    }
  })

  // Inject grid JOINs
  if (gridJoinParts.length) {
    sql = sql.replace(' WHERE ', ` ${gridJoinParts.join(' ')} WHERE `)
  }

  // Inject SELECT extras (single DISTINCT)
  if (selectExtras.length) {
    sql = sql.replace('SELECT ', `SELECT DISTINCT ${selectExtras.join(', ')}, `)
  } else if (gridJoinParts.length) {
    sql = sql.replace('SELECT ', 'SELECT DISTINCT ')
  }

  // Inject WHERE conditions
  if (whereClauses.length) {
    sql = sql.replace(' ORDER BY ', ` AND ${whereClauses.join(' AND ')} ORDER BY `)
  }

  return { sql, extraParams }
}

function fmtCell(val: any, col: ColDef): string {
  if (col.isBinary) {
    if (val === null || val === undefined || val === '') return 'No'
    return isBinaryYes(val) ? 'Yes' : 'No'
  }
  if (val === null || val === undefined || val === '') return '—'
  if (col.isDate) {
    const d = new Date(val)
    if (isNaN(d.getTime())) return String(val)
    return `${d.getDate().toString().padStart(2,'0')}/${(d.getMonth()+1).toString().padStart(2,'0')}/${d.getFullYear()}`
  }
  if (col.isNum) { const n = Number(val); return isNaN(n) ? String(val) : new Intl.NumberFormat('en-IN').format(n) }
  return String(val)
}

function isBinaryYes(val: any): boolean {
  return val === true || val === 1 || val === '1' || val === 'true' || val === 'T' || val === 'Y'
}

// ── Binary value pill (Yes / No) ──────────────────────────────────────────────
function BinaryTag({ yes }: { yes: boolean }) {
  const bg = yes ? '#dcfce7' : '#f3f4f6'
  const color = yes ? '#15803d' : '#6b7280'
  const border = yes ? '#86efac' : '#d1d5db'
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4,
      padding: '2px 8px', borderRadius: 999,
      fontSize: 11, fontWeight: 600, fontFamily: 'Outfit, sans-serif',
      background: bg, color, border: `1px solid ${border}`,
      lineHeight: '14px', whiteSpace: 'nowrap',
    }}>
      <span style={{ fontSize: 9 }}>{yes ? '●' : '○'}</span>
      {yes ? 'Yes' : 'No'}
    </span>
  )
}

const MODES: SearchMode[] = ['Contains', 'Equals', 'Starts With', 'Ends With', 'Not Contains']
let _uid = 0
const uid = () => ++_uid

export default function SearchDialog({ onClose }: Props) {
  const svc      = useFormState()
  const schema   = svc.schema
  const primary  = getPrimary()

  const [records,     setRecords]     = useState<any[]>([])
  const [loading,     setLoading]     = useState(false)
  const [sortCol,     setSortCol]     = useState('')
  const [sortDir,     setSortDir]     = useState<SortDir>('asc')
  const [page,        setPage]        = useState(1)
  const [pageSize,    setPageSize]    = useState(10)
  const [isServerSearch, setIsServerSearch] = useState(false)
  const [visibleCols, setVisibleCols] = useState<string[]>([])
  const [showColMenu, setShowColMenu] = useState(false)
  const colMenuRef = useRef<HTMLDivElement>(null)
  const colBtnRef  = useRef<HTMLButtonElement>(null)
  const [colMenuPos, setColMenuPos] = useState<{ top: number; left: number } | null>(null)

  // ── Window: drag, resize, minimize, maximize, freeze ────────────────────
  const _isMobileInit = window.innerWidth <= 900
  const DEFAULT_W = _isMobileInit ? window.innerWidth : Math.min(window.innerWidth * 0.85, 1200)
  const DEFAULT_H = _isMobileInit ? window.innerHeight : Math.min(window.innerHeight * 0.88, 700)
  const [winPos,  setWinPos]  = useState({ x: _isMobileInit ? 0 : (window.innerWidth  - DEFAULT_W) / 2, y: _isMobileInit ? 0 : (window.innerHeight - DEFAULT_H) / 2 })
  const [winSize, setWinSize] = useState({ w: DEFAULT_W, h: DEFAULT_H })
  const [minimized,  setMinimized]  = useState(false)
  const [maximized,  setMaximized]  = useState(false)
  const [frozenCols, setFrozenCols] = useState(1)   // number of data cols frozen (left of #)
  const dragRef   = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)
  const resizeRef = useRef<{ startX: number; startY: number; origW: number; origH: number } | null>(null)
  const winRef    = useRef<HTMLDivElement>(null)

  const prevSize = useRef({ x: 0, y: 0, w: DEFAULT_W, h: DEFAULT_H })

  const startDrag = useCallback((e: React.MouseEvent) => {
    if (maximized) return
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: winPos.x, origY: winPos.y }
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return
      setWinPos({ x: dragRef.current.origX + ev.clientX - dragRef.current.startX, y: Math.max(0, dragRef.current.origY + ev.clientY - dragRef.current.startY) })
    }
    const onUp = () => { dragRef.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
  }, [maximized, winPos])

  const startResize = useCallback((e: React.MouseEvent) => {
    if (maximized) return
    e.preventDefault(); e.stopPropagation()
    resizeRef.current = { startX: e.clientX, startY: e.clientY, origW: winSize.w, origH: winSize.h }
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      setWinSize({ w: Math.max(400, resizeRef.current.origW + ev.clientX - resizeRef.current.startX), h: Math.max(200, resizeRef.current.origH + ev.clientY - resizeRef.current.startY) })
    }
    const onUp = () => { resizeRef.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
  }, [maximized, winSize])

  const toggleMaximize = () => {
    if (!maximized) {
      prevSize.current = { x: winPos.x, y: winPos.y, w: winSize.w, h: winSize.h }
      setWinPos({ x: 0, y: 0 }); setWinSize({ w: window.innerWidth, h: window.innerHeight }); setMaximized(true); setMinimized(false)
    } else {
      setWinPos({ x: prevSize.current.x, y: prevSize.current.y }); setWinSize({ w: prevSize.current.w, h: prevSize.current.h }); setMaximized(false)
    }
  }

  // Mobile detection
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 900)
  useEffect(() => {
    const h = () => setIsMobile(window.innerWidth <= 900)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  // Multi-search rows
  // Default search field: first non-hidden field with allowDuplicate=false in dc1
  // (the master/header document — first non-grid doc). dc1 fields are unique keys
  // like Voucher Number, PO Number etc. Searching dc2+ grids by default is not useful.
  const _getDefaultSearchCol = () => {
    const docs = schema.documents ?? []
    const masterDoc = docs.find((d: any) => !d.asGrid) ?? docs[0]
    const fields = masterDoc?.fields ?? []
    // allowDuplicate can be stored as boolean false OR integer 0 — use loose check.
    // AutoGenerate fields (e.g. docid / CO Number) ARE valid search targets — include them.
    // Prefer non-AutoGenerate first, then fall back to AutoGenerate if nothing else found.
    const f =
      fields.find((f: any) => !f.hidden && !f.allowDuplicate && f.modeOfEntry !== 'AutoGenerate') ??
      fields.find((f: any) => !f.hidden && !f.allowDuplicate)
    return f?.name ?? ''
  }
  const defaultSearchCol = useMemo(_getDefaultSearchCol, [schema])

  const [searchRows, setSearchRows] = useState<SearchRow[]>(() => [{ id: uid(), col: _getDefaultSearchCol(), mode: 'Contains', value: '' }])

  // Per-column funnel filters (client-side)
  const [colFilters, setColFilters] = useState<Record<string, ColFilter>>({})
  const [openFilterCol, setOpenFilterCol] = useState<string | null>(null)
  const filterAnchors = useRef<Record<string, HTMLButtonElement | null>>({})

  const { sql, cols, filterParams, headerColNames } = useMemo(() => buildSearchQuery(schema, (svc as any).appVars ?? {}), [schema, svc])

  const headerDoc = schema.documents.find((d: any) => !d.asGrid)
  const tbl   = headerDoc?.tableName ?? schema.name.trim()
  const pkCol = `${tbl}id`
  const getRowId = (row: any) => Number(row[pkCol] ?? row[pkCol.toUpperCase()] ?? row['recid'] ?? 0)

  // Init visible cols (header fields only by default)
  useEffect(() => {
    if (headerColNames.length && visibleCols.length === 0) setVisibleCols(headerColNames)
  }, [headerColNames])

  // Close col menu on outside click
  useEffect(() => {
    if (!showColMenu) return
    const h = (e: MouseEvent) => { if (colMenuRef.current && !colMenuRef.current.contains(e.target as Node)) setShowColMenu(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [showColMenu])

  // ── Run search ────────────────────────────────────────────────────────────
  const runSearch = async (rows: SearchRow[]) => {
    if (!sql) return
    setLoading(true)
    setPage(1)
    try {
      const appVars: Record<string, any> = (svc as any).appVars ?? {}
      const baseParams: Record<string, any> = { tsid: schema.name.trim() }
      for (const p of filterParams) baseParams[p] = appVars[p] ?? appVars[p.toLowerCase()] ?? (p.toLowerCase() === "username" ? appVars["user_name"] ?? appVars["login_user"] : undefined) ?? null

      const activeRows = rows.filter(r => r.col && r.value.trim())

      // Auto-show grid cols that are being searched
      for (const r of activeRows) {
        const col = cols.find(c => c.name === r.col)
        if (col?.isGrid && !visibleCols.includes(r.col)) {
          setVisibleCols(prev => [...prev, r.col])
        }
      }

      // Include currently visible grid columns in the SQL so their values are fetched.
      // These may differ from the searched cols — e.g. user searched "accountname" but
      // also has "amount" toggled on in Columns panel.
      const visibleGridCols = cols.filter(c =>
        c.isGrid && c.hidden === false && visibleCols.includes(c.name)
      )
      const { sql: finalSql, extraParams } = buildMultiSearchSql(sql, activeRows, cols, visibleGridCols, (schema as any).partitionActive)

      // Option A: Server-side search — when user has typed search values, remove LIMIT
      // so ALL matching records are returned (not just first 1000).
      // When no search values, keep LIMIT 1000 for the initial browse load.
      const serverSideSql = activeRows.length > 0
        ? finalSql.replace(/\s+LIMIT\s+\d+\s*$/i, '')   // remove LIMIT for targeted search
        : finalSql                                         // keep LIMIT 1000 for browse

      // canAll=false → inject WHERE clause to restrict to current user's records
      const canAll = (svc as any).permCanAll
      const appVarsS: Record<string,any> = (svc as any).appVars ?? {}
      let searchSql = serverSideSql
      let searchParams = { ...baseParams, ...extraParams }
      if (!canAll) {
        const currentUser = String(appVarsS['username'] ?? appVarsS['login_user'] ?? '').trim()
        if (currentUser) {
          searchParams = { ...searchParams, __canall_user: currentUser }
          const upper = searchSql.toUpperCase()
          const orderIdx = upper.lastIndexOf('ORDER BY')
          const limitIdx = upper.lastIndexOf('LIMIT')
          const insertIdx = orderIdx > 0 ? orderIdx : limitIdx > 0 ? limitIdx : searchSql.length
          const beforeInsert = searchSql.slice(0, insertIdx).trimEnd()
          const afterInsert  = searchSql.slice(insertIdx)
          const hasWhere = upper.slice(0, insertIdx).includes('WHERE')
          const userClause = hasWhere
            ? ` AND (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
            : ` WHERE (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
          searchSql = beforeInsert + userClause + afterInsert
        }
      }
      // Table Partition filter (Form Properties): only the current partition value (e.g. login_finyear)
      ;({ sql: searchSql, params: searchParams } = withPartitionFilter(searchSql, searchParams, svc))
      const res = await queryData(svc.appName, searchSql, searchParams)
      const raw: any[] = res?.data?.rows ?? res?.data?.data ?? []
      setIsServerSearch(activeRows.length > 0)
      setRecords(raw.map(r => { const o: any = {}; for (const k in r) o[k.toLowerCase()] = r[k]; return o }))
    } catch (e: any) {
      toast.error(e.message || 'Search failed')
    } finally {
      setLoading(false)
    }
  }

  // Load all on mount
  useEffect(() => { if (sql) runSearch([]) }, [sql])

  // ── Client-side filter for header fields ──────────────────────────────────
  const displayed = useMemo(() => {
    let rows = [...records]
    const headerConditions = searchRows.filter(r => {
      if (!r.col || !r.value.trim()) return false
      const col = cols.find(c => c.name === r.col)
      return !col?.isGrid
    })
    for (const r of headerConditions) {
      const q = r.value.toLowerCase()
      rows = rows.filter(row => {
        const v = String(row[r.col] ?? '').toLowerCase()
        switch (r.mode) {
          case 'Equals':       return v === q
          case 'Starts With':  return v.startsWith(q)
          case 'Ends With':    return v.endsWith(q)
          case 'Not Contains': return !v.includes(q)
          default:              return v.includes(q)
        }
      })
    }
    // Per-column funnel filters (client-side, on top of multi-search)
    const activeFunnels = Object.entries(colFilters).filter(([, f]) => isFilterActive(f))
    if (activeFunnels.length > 0) {
      rows = rows.filter(row =>
        activeFunnels.every(([colName, f]) => {
          const cd = cols.find(c => c.name === colName)
          if (!cd) return true
          return applyColFilter(fmtCell(row[colName], cd), f, cd)
        })
      )
    }
    if (sortCol) {
      const cd = cols.find(c => c.name === sortCol)
      rows.sort((a, b) => {
        const av = a[sortCol] ?? '', bv = b[sortCol] ?? ''
        const cmp = cd?.isNum ? Number(av) - Number(bv) : String(av).localeCompare(String(bv))
        return sortDir === 'asc' ? cmp : -cmp
      })
    }
    return rows
  }, [records, searchRows, colFilters, sortCol, sortDir, cols])

  const paged = useMemo(() => displayed.slice((page-1)*pageSize, page*pageSize), [displayed, page, pageSize])
  const totalPages = Math.max(1, Math.ceil(displayed.length / pageSize))

  // ── Search row helpers ────────────────────────────────────────────────────
  const addRow    = () => setSearchRows(prev => [...prev, { id: uid(), col: '', mode: 'Contains', value: '' }])
  const removeRow = (id: number) => setSearchRows(prev => prev.length > 1 ? prev.filter(r => r.id !== id) : prev)
  const updateRow = (id: number, patch: Partial<SearchRow>) =>
    setSearchRows(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r))

  const handleGo = () => runSearch(searchRows)
  const handleClear = () => {
    setSearchRows([{ id: uid(), col: defaultSearchCol, mode: 'Contains', value: '' }])
    runSearch([])
  }

  const visCols = cols.filter(c => visibleCols.includes(c.name))
  const toggleCol = (name: string) => {
    const col = cols.find(c => c.name === name)
    setVisibleCols(prev => {
      const next = prev.includes(name) ? prev.filter(c => c !== name) : [...prev, name]
      // Re-run search when a grid col is toggled so its values are fetched from DB
      if (col?.isGrid) {
        const visibleGridCols = cols.filter(c =>
          c.isGrid && c.hidden === false && next.includes(c.name)
        )
        const activeRows = searchRows.filter(r => r.col && r.value.trim())
        const appVars: Record<string, any> = (svc as any).appVars ?? {}
        const baseParams: Record<string, any> = { tsid: schema.name.trim() }
        for (const p of filterParams) baseParams[p] = appVars[p] ?? appVars[p.toLowerCase()] ?? (p.toLowerCase() === "username" ? appVars["user_name"] ?? appVars["login_user"] : undefined) ?? null
        const { sql: finalSql, extraParams } = buildMultiSearchSql(sql, activeRows, cols, visibleGridCols, (schema as any).partitionActive)
        const colToggleSql = activeRows.length > 0
          ? finalSql.replace(/\s+LIMIT\s+\d+\s*$/i, '')
          : finalSql
        ;(() => {
          const canAllT = (svc as any).permCanAll
          const avT: Record<string,any> = (svc as any).appVars ?? {}
          let tSql = colToggleSql
          let tParams = { ...baseParams, ...extraParams }
          if (!canAllT) {
            const cuT = String(avT['username'] ?? avT['login_user'] ?? '').trim()
            if (cuT) {
              tParams = { ...tParams, __canall_user: cuT }
              const upper = tSql.toUpperCase()
              const oi = upper.lastIndexOf('ORDER BY'), li = upper.lastIndexOf('LIMIT')
              const ii = oi > 0 ? oi : li > 0 ? li : tSql.length
              const hw = upper.slice(0, ii).includes('WHERE')
              const uc = hw
                ? ` AND (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
                : ` WHERE (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
              tSql = tSql.slice(0, ii).trimEnd() + uc + tSql.slice(ii)
            }
          }
          ;({ sql: tSql, params: tParams } = withPartitionFilter(tSql, tParams, svc))
          queryData(svc.appName, tSql, tParams)
            .then(res => {
              const raw: any[] = res?.data?.rows ?? res?.data?.data ?? []
              setRecords(raw.map(r => { const o: any = {}; for (const k in r) o[k.toLowerCase()] = r[k]; return o }))
            })
            .catch(() => {})
        })()
      }
      return next
    })
  }

  const inp: React.CSSProperties = { padding: '4px 8px', border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', color: '#111', fontSize: 13, fontFamily: 'Outfit, sans-serif', outline: 'none' }
  const btn: React.CSSProperties = { padding: '4px 12px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', fontSize: 13, fontFamily: 'Outfit, sans-serif' }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, pointerEvents: 'none' }}>
      <div ref={winRef} style={{
        position: 'absolute',
        left: maximized ? 0 : winPos.x, top: maximized ? 0 : winPos.y,
        width: maximized ? '100vw' : winSize.w, height: minimized ? 'auto' : (maximized ? '100vh' : winSize.h),
        background: '#fff', display: 'flex', flexDirection: 'column',
        fontFamily: 'Outfit, sans-serif',
        borderRadius: (maximized || isMobile) ? 0 : 8,
        overflow: minimized ? 'hidden' : 'hidden',
        boxShadow: '0 24px 64px rgba(0,0,0,.35)',
        border: '1px solid #e5e7eb',
        pointerEvents: 'all',
        transition: maximized ? 'none' : undefined,
        minWidth: 320,
      }}>

        {/* ── Header (drag handle) ── */}
        <div
          onMouseDown={startDrag}
          style={{ padding: '8px 12px', borderBottom: '1px solid #e5e7eb', background: primary,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            cursor: maximized ? 'default' : 'move', flexShrink: 0, userSelect: 'none' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>🔍 Search — {schema.caption}</span>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            {/* Minimize — hidden on mobile */}
            {!isMobile && <button onMouseDown={e => e.stopPropagation()} onClick={() => setMinimized(p => !p)}
              title={minimized ? 'Restore' : 'Minimize'}
              style={{ width: 24, height: 24, borderRadius: 4, border: 'none', background: 'rgba(255,255,255,0.2)', color: '#fff', cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>
              {minimized ? '▲' : '▬'}
            </button>}
            {/* Maximize — hidden on mobile (already fullscreen) */}
            {!isMobile && <button onMouseDown={e => e.stopPropagation()} onClick={toggleMaximize}
              title={maximized ? 'Restore' : 'Maximize'}
              style={{ width: 24, height: 24, borderRadius: 4, border: 'none', background: 'rgba(255,255,255,0.2)', color: '#fff', cursor: 'pointer', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {maximized ? '❐' : '⛶'}
            </button>}
            {/* Close */}
            <button onMouseDown={e => e.stopPropagation()} onClick={onClose}
              title="Close"
              style={{ width: 24, height: 24, borderRadius: 4, border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>
              ✕
            </button>
          </div>
        </div>

        {!minimized && <>
        {/* ── Search panel: stacked on mobile, side-by-side on desktop ── */}
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', borderBottom: '1px solid #e5e7eb' }}>

          {/* ── Search rows ── */}
          <div style={{ width: isMobile ? '100%' : '80%', flexShrink: 0, padding: '10px 14px 10px', background: '#fafafa', minWidth: 0 }}>

            {/* Labels — hidden on mobile (labels shown inline instead) */}
            {!isMobile && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px 1fr 60px', gap: 8, marginBottom: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Search For</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Mode</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Value</span>
              <span />
            </div>
            )}

            {searchRows.map((row, idx) => {
              if (isMobile) return (
                /* ── Mobile: stacked layout per row ── */
                <div key={row.id} style={{ marginBottom: 10, padding: '8px 10px', background: '#fff', borderRadius: 6, border: '1px solid #e5e7eb' }}>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                    <select value={row.col} onChange={e => updateRow(row.id, { col: e.target.value, value: '' })}
                      style={{ ...inp, flex: 1 }}>
                      <option value="">— Field —</option>
                      <optgroup label="Form Fields">
                        {cols.filter(c => !c.isGrid).map(c => <option key={c.name} value={c.name}>{c.caption}</option>)}
                      </optgroup>
                      {cols.some(c => c.isGrid) && (
                        <optgroup label="Grid Fields">
                          {cols.filter(c => c.isGrid && c.hidden === false).map(c => <option key={c.name} value={c.name}>{c.caption}</option>)}
                        </optgroup>
                      )}
                    </select>
                    <select value={row.mode} onChange={e => updateRow(row.id, { mode: e.target.value as SearchMode })}
                      style={{ ...inp, width: 110, flexShrink: 0 }}>
                      {MODES.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input value={row.value} onChange={e => updateRow(row.id, { value: e.target.value })}
                      onKeyDown={e => { if (e.key === 'Enter') handleGo() }}
                      placeholder="Enter value..."
                      style={{ ...inp, flex: 1, boxSizing: 'border-box' as const }}
                      onFocus={e => e.currentTarget.style.borderColor = primary}
                      onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    <button onClick={() => removeRow(row.id)} title="Remove"
                      style={{ width: 28, height: 28, borderRadius: '50%', border: 'none', flexShrink: 0,
                        background: searchRows.length === 1 ? '#e5e7eb' : '#dc2626',
                        color: searchRows.length === 1 ? '#9ca3af' : '#fff',
                        cursor: searchRows.length === 1 ? 'not-allowed' : 'pointer',
                        fontSize: 16, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>－</button>
                    {idx === searchRows.length - 1 && (
                      <button onClick={addRow} title="Add"
                        style={{ width: 28, height: 28, borderRadius: '50%', border: 'none', flexShrink: 0,
                          background: '#16a34a', color: '#fff', cursor: 'pointer',
                          fontSize: 18, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>＋</button>
                    )}
                  </div>
                </div>
              )
              return (
                /* ── Desktop: grid layout ── */
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: '1fr 130px 1fr 60px', gap: 8, marginBottom: 5, alignItems: 'center' }}>

                <select value={row.col} onChange={e => updateRow(row.id, { col: e.target.value, value: '' })}
                  style={{ ...inp, width: '100%' }}>
                  <option value="">— Field —</option>
                  <optgroup label="Form Fields">
                    {cols.filter(c => !c.isGrid).map(c => <option key={c.name} value={c.name}>{c.caption}</option>)}
                  </optgroup>
                  {cols.some(c => c.isGrid) && (
                    <optgroup label="Grid Fields">
                      {cols.filter(c => c.isGrid && c.hidden === false).map(c => <option key={c.name} value={c.name}>{c.caption}</option>)}
                    </optgroup>
                  )}
                </select>

                <select value={row.mode} onChange={e => updateRow(row.id, { mode: e.target.value as SearchMode })}
                  style={{ ...inp, width: '100%' }}>
                  {MODES.map(m => <option key={m} value={m}>{m}</option>)}
                </select>

                <input value={row.value} onChange={e => updateRow(row.id, { value: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') handleGo() }}
                  placeholder="Enter value..."
                  style={{ ...inp, width: '100%', boxSizing: 'border-box' }}
                  onFocus={e => e.currentTarget.style.borderColor = primary}
                  onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />

                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                  <button onClick={() => removeRow(row.id)} title="Remove"
                    style={{ width: 26, height: 26, borderRadius: '50%', border: 'none', flexShrink: 0,
                      background: searchRows.length === 1 ? '#e5e7eb' : '#dc2626',
                      color: searchRows.length === 1 ? '#9ca3af' : '#fff',
                      cursor: searchRows.length === 1 ? 'not-allowed' : 'pointer',
                      fontSize: 16, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>－</button>
                  {idx === searchRows.length - 1 && (
                    <button onClick={addRow} title="Add"
                      style={{ width: 26, height: 26, borderRadius: '50%', border: 'none', flexShrink: 0,
                        background: '#16a34a', color: '#fff', cursor: 'pointer',
                        fontSize: 18, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>＋</button>
                  )}
                </div>
              </div>
              )
            })}
          </div>

          {/* ── Action panel: Go · Clear · Columns — right on desktop, bottom bar on mobile ── */}
          <div style={{
            width: isMobile ? '100%' : '20%',
            flexShrink: 0,
            borderLeft: isMobile ? 'none' : '1px solid #e5e7eb',
            borderTop: isMobile ? '1px solid #e5e7eb' : 'none',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: isMobile ? 'row' : 'column',
            justifyContent: isMobile ? 'flex-start' : 'flex-start',
            alignItems: isMobile ? 'center' : undefined,
            gap: 6, background: '#f3f4f6',
          }}>

            {/* Row 1: Go + Clear */}
            <div style={{ display: 'flex', gap: 6, width: '100%' }}>
              <button onClick={handleGo} disabled={loading}
                style={{ flex: 1, padding: '5px 10px', borderRadius: 5, border: 'none', background: primary,
                  color: '#fff', fontWeight: 700, fontSize: 13, whiteSpace: 'nowrap',
                  cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'Outfit, sans-serif', opacity: loading ? 0.7 : 1 }}>
                {loading ? '…' : 'Go'}
              </button>
              <button onClick={handleClear} style={{ ...btn, flex: 1, whiteSpace: 'nowrap', padding: '5px 8px', textAlign: 'center' }}>Clear</button>
            </div>
            {/* Row 2: Columns + Freeze */}
            <div style={{ display: 'flex', gap: 6, width: '100%', alignItems: 'center' }}>
              <div ref={colMenuRef} style={{ position: 'relative', flex: 1 }}>
                <button ref={colBtnRef} onClick={() => {
                    if (!showColMenu && colBtnRef.current) {
                      const r = colBtnRef.current.getBoundingClientRect()
                      setColMenuPos({ top: r.bottom + 6, left: r.right - 220 })
                    }
                    setShowColMenu(p => !p)
                  }}
                  style={{ ...btn, whiteSpace: 'nowrap', padding: '5px 10px',
                    borderColor: showColMenu ? primary : '#d1d5db', color: showColMenu ? primary : '#374151' }}>
                  Columns ▼
                </button>
              {showColMenu && colMenuPos && createPortal(
                <div ref={colMenuRef} style={{ position: 'fixed', top: colMenuPos.top, left: colMenuPos.left,
                  background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                  boxShadow: '0 8px 24px rgba(0,0,0,.18)', zIndex: 99999, width: 220, overflow: 'hidden' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '8px 12px', borderBottom: '1px solid #f3f4f6', background: '#f9fafb' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Columns</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => setVisibleCols(cols.map(c => c.name))}
                        style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, border: `1px solid ${primary}`, background: 'transparent', color: primary, cursor: 'pointer' }}>All</button>
                      <button onClick={() => setVisibleCols([])}
                        style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: 'transparent', color: '#6b7280', cursor: 'pointer' }}>None</button>
                      <button onClick={() => setShowColMenu(false)}
                        style={{ fontSize: 13, border: 'none', background: 'none', color: '#9ca3af', cursor: 'pointer', lineHeight: 1 }}>✕</button>
                    </div>
                  </div>
                  <div style={{ maxHeight: 280, overflowY: 'auto', padding: '4px 0' }}>
                    {cols.map(c => {
                      const isVis = visibleCols.includes(c.name)
                      return (
                        <div key={c.name} onClick={() => toggleCol(c.name)}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', cursor: 'pointer' }}
                          onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                          onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                          <div style={{ width: 30, height: 17, borderRadius: 9, background: isVis ? primary : '#d1d5db',
                            position: 'relative', flexShrink: 0, transition: 'background .15s' }}>
                            <div style={{ position: 'absolute', top: 2, left: isVis ? 14 : 2, width: 13, height: 13,
                              borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
                          </div>
                          <span style={{ fontSize: 12, color: isVis ? '#111' : '#9ca3af', fontWeight: isVis ? 500 : 400 }}>
                            {c.caption}{c.isGrid ? ' 🔗' : ''}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>,
                document.body
              )}
              </div>
              {/* Freeze select in Row 2 */}
              <select value={frozenCols} onChange={e => setFrozenCols(Number(e.target.value))}
                title="Freeze columns"
                style={{ ...inp, padding: '4px 6px', width: 70, fontSize: 12, flexShrink: 0 }}>
                {[0,1,2,3,4,5].map(n => <option key={n} value={n}>{n === 0 ? 'Off' : `${n} col`}</option>)}
              </select>
            </div>{/* end Row 2 */}
          </div>
        </div>

        {/* ── Table ── */}
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative' }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>Searching…</div>
          ) : (<>
          <table style={{ width: 'max-content', minWidth: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ width: 40, minWidth: 40, padding: '9px 12px', background: primary, color: '#fff',
                  position: 'sticky', top: 0, left: 0, zIndex: frozenCols > 0 ? 3 : 2, textAlign: 'center', fontSize: 11,
                  boxShadow: frozenCols > 0 ? '2px 0 4px rgba(0,0,0,0.08)' : undefined }}>#</th>
                {visCols.map((c, ci) => {
                  const f = colFilters[c.name] ?? makeEmptyFilter(c)
                  const fActive = isFilterActive(f)
                  const isFrozen = ci < frozenCols
                  // Compute left offset for frozen cols: 40px (#) + sum of prev frozen col widths (approx 130px each)
                  const frozenLeft = isFrozen ? 40 + ci * 130 : undefined
                  return (
                    <th key={c.name}
                      style={{ padding: '9px 12px', minWidth: 130, background: primary, color: '#fff',
                        position: 'sticky', top: 0, zIndex: isFrozen ? 3 : 1,
                        left: isFrozen ? frozenLeft : undefined,
                        whiteSpace: 'nowrap', fontSize: 11, fontWeight: 700, textAlign: c.isNum ? 'right' : 'left', userSelect: 'none',
                        boxShadow: isFrozen && ci === frozenCols - 1 ? '2px 0 4px rgba(0,0,0,0.08)' : undefined }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%', justifyContent: c.isNum ? 'flex-end' : 'flex-start' }}>
                        <span onClick={() => { setSortCol(c.name); setSortDir(d => d === 'asc' ? 'desc' : 'asc') }}
                          style={{ cursor: 'pointer', flex: c.isNum ? 'unset' : 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {c.caption}
                          {sortCol === c.name && <span style={{ marginLeft: 4 }}>{sortDir === 'asc' ? '▲' : '▼'}</span>}
                        </span>
                        <FunnelIcon
                          active={fActive}
                          dark
                          title={`Filter ${c.caption}`}
                          onClick={e => {
                            e.stopPropagation()
                            filterAnchors.current[c.name] = e.currentTarget
                            setOpenFilterCol(prev => prev === c.name ? null : c.name)
                          }} />
                      </div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {displayed.length === 0 ? (
                <tr><td colSpan={visCols.length + 1} style={{ padding: 32, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic' }}>No records found</td></tr>
              ) : paged.map((row, i) => {
                const id = getRowId(row)
                return (
                  <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <td style={{ textAlign: 'center', padding: '7px 12px', cursor: 'pointer',
                        position: frozenCols > 0 ? 'sticky' : undefined, left: frozenCols > 0 ? 0 : undefined,
                        background: '#fff', zIndex: frozenCols > 0 ? 2 : undefined,
                        boxShadow: frozenCols > 0 ? '2px 0 4px rgba(0,0,0,0.08)' : undefined }}
                      onClick={async () => { await svc.openForm(id); onClose() }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 5, background: '#eef2ff', color: primary, fontSize: 13 }}>✏️</span>
                    </td>
                    {visCols.map((c, ci) => {
                      const rawVal = row[c.name]
                      const isFrozen = ci < frozenCols
                      const frozenLeft = isFrozen ? 40 + ci * 130 : undefined
                      const frozenStyle: React.CSSProperties = isFrozen ? {
                        position: 'sticky', left: frozenLeft, background: '#fff', zIndex: 1,
                        boxShadow: ci === frozenCols - 1 ? '2px 0 4px rgba(0,0,0,0.08)' : undefined,
                      } : {}
                      if (c.isBinary) {
                        return (
                          <td key={c.name} style={{ padding: '7px 12px', minWidth: 130, whiteSpace: 'nowrap', textAlign: c.isNum ? 'right' : 'left', ...frozenStyle }}>
                            <BinaryTag yes={isBinaryYes(rawVal)} />
                          </td>
                        )
                      }
                      return (
                        <td key={c.name} style={{ padding: '7px 12px', minWidth: 130, fontSize: 13, color: '#374151', whiteSpace: 'nowrap', textAlign: c.isNum ? 'right' : 'left', ...frozenStyle }}>
                          {fmtCell(rawVal, c)}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
          </>)}
        </div>

        {/* ── Pagination ── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 14px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: '#6b7280' }}>
            {isServerSearch
              ? <><b style={{ color: primary }}>{displayed.length}</b> server results
                  <span style={{ marginLeft: 6, fontSize: 11, color: '#16a34a', fontWeight: 600 }}>● All matching</span></>
              : displayed.length === records.length
                ? <><b style={{ color: '#374151' }}>{displayed.length}</b> records
                    <span style={{ marginLeft: 6, fontSize: 11, color: '#9ca3af' }}>(first 1000)</span></>
                : <><b style={{ color: primary }}>{displayed.length}</b> / {records.length} records</>}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button onClick={() => setPage(1)} disabled={page===1} style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', color: page===1?'#d1d5db':'#374151', cursor: page===1?'not-allowed':'pointer', fontSize: 12 }}>«</button>
            <button onClick={() => setPage(p => Math.max(1, p-1))} disabled={page===1} style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', color: page===1?'#d1d5db':'#374151', cursor: page===1?'not-allowed':'pointer', fontSize: 12 }}>‹</button>
            <span style={{ padding: '4px 14px', border: `1px solid ${primary}`, borderRadius: 4, color: primary, fontWeight: 600, fontSize: 12, minWidth: 80, textAlign: 'center', whiteSpace: 'nowrap', display: 'inline-block' }}>{page} / {totalPages}</span>
            <button onClick={() => setPage(p => Math.min(totalPages, p+1))} disabled={page>=totalPages} style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', color: page>=totalPages?'#d1d5db':'#374151', cursor: page>=totalPages?'not-allowed':'pointer', fontSize: 12 }}>›</button>
            <button onClick={() => setPage(totalPages)} disabled={page>=totalPages} style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: '#fff', color: page>=totalPages?'#d1d5db':'#374151', cursor: page>=totalPages?'not-allowed':'pointer', fontSize: 12 }}>»</button>
            <select value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1) }}
              style={{ padding: '4px 8px', border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', color: '#374151', fontSize: 12, marginLeft: 4 }}>
              {[10,25,50,100].map(n => <option key={n} value={n}>{n}/page</option>)}
            </select>
          </div>
        </div>
        </> /* end !minimized body */}

        {/* ── Resize handle (bottom-right corner) ── */}
        {!maximized && !minimized && (
          <div onMouseDown={startResize}
            style={{ position: 'absolute', bottom: 0, right: 0, width: 14, height: 14, cursor: 'se-resize', zIndex: 10,
              borderTop: '2px solid #d1d5db', borderLeft: '2px solid #d1d5db',
              borderRadius: '0 0 8px 0', background: 'transparent' }} />
        )}
      </div>

      {/* ── Per-column filter popup (portaled outside the dialog window) ── */}
      {openFilterCol && filterAnchors.current[openFilterCol] && (() => {
        const col = cols.find(c => c.name === openFilterCol)
        if (!col) return null
        const f = colFilters[openFilterCol] ?? makeEmptyFilter(col)
        return (
          <ColumnFilterPopup
            anchorEl={filterAnchors.current[openFilterCol]!}
            colName={openFilterCol}
            colCaption={col.caption}
            col={col}
            filter={f}
            getDistinctValues={() => {
              const set = new Set<string>()
              for (const r of records) set.add(fmtCell(r[openFilterCol], col))
              return Array.from(set).sort((a, b) => compareFormatted(a, b, col))
            }}
            onChange={next => setColFilters(prev => ({ ...prev, [openFilterCol]: next }))}
            onClear={() => {
              setColFilters(prev => {
                const next = { ...prev }
                delete next[openFilterCol]
                return next
              })
              setOpenFilterCol(null)
            }}
            onClose={() => setOpenFilterCol(null)}
          />
        )
      })()}
    </div>
  )
}