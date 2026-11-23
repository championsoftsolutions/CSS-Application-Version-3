import { useState, useEffect, useRef } from 'react'
import { useAuthStore } from '../../store/auth'
import { runDashboardQuery, getPlanBoards, savePlanBoard, deletePlanBoard } from '../../api'
import toast from 'react-hot-toast'

// ── Types ─────────────────────────────────────────────────────────────────────
interface PlanBoard {
  id: string
  name: string
  unitSql: string     // Production Units → branchid, produnit, capacity(per day), sd(sunday off?)
  lineSql: string     // Lines            → locmasid, linename, branchid
  orderSql: string    // Orders           → produnit, ckdate, qty
  orderFields: string
}

interface UnitRow  { [key: string]: any }
interface LineRow  { [key: string]: any }
interface OrderRow { [key: string]: any }

// ── Helpers ───────────────────────────────────────────────────────────────────
const today    = () => { const d = new Date(); d.setHours(0,0,0,0); return d }
const addDays  = (d: Date, n: number) => { const r = new Date(d); r.setDate(r.getDate()+n); return r }
const isoDate  = (d: Date) => d.toISOString().slice(0,10)
const MON_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const DAY_LABELS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
const dateRange  = (start: Date, days: number) => Array.from({length:days},(_,i)=>addDays(start,i))

// Case-insensitive field getter — DB may return UPPER or lower keys
function getVal(row: any, ...keys: string[]): any {
  if (!row || typeof row !== 'object') return undefined
  for (const k of keys) {
    if (k in row) return row[k]
    const ku = k.toUpperCase()
    if (ku in row) return row[ku]
    const kl = k.toLowerCase()
    if (kl in row) return row[kl]
  }
  return undefined
}
// Normalize string comparison (trim + lower)
const norm = (s: any) => String(s ?? '').trim().toLowerCase()

// Working days in a month (exclude Sundays, optionally Saturdays)
function workingDaysInMonth(year: number, month: number, skipSunday = true, skipSaturday = false): number {
  const days = new Date(year, month + 1, 0).getDate()
  let count = 0
  for (let d = 1; d <= days; d++) {
    const dow = new Date(year, month, d).getDay()
    if (skipSunday && dow === 0) continue
    if (skipSaturday && dow === 6) continue
    count++
  }
  return count
}

// Heatmap color based on %
function heatColor(pct: number): { bg: string; fg: string } {
  if (pct <= 0)   return { bg: '#f8fafc', fg: '#9ca3af' }
  if (pct < 50)   return { bg: '#c7d2fe', fg: '#1e1b4b' }  // light purple
  if (pct < 80)   return { bg: '#818cf8', fg: '#fff' }      // medium purple
  if (pct < 100)  return { bg: '#3730a3', fg: '#fff' }      // dark blue
  if (pct < 120)  return { bg: '#dc2626', fg: '#fff' }      // red (over)
  if (pct < 150)  return { bg: '#fbbf24', fg: '#1c1917' }   // yellow (very over)
  return           { bg: '#dc2626', fg: '#fff' }             // deep red
}

const EMPTY_BOARD: PlanBoard = {
  id:'', name:'',
  unitSql:'', lineSql:'', orderSql:'', orderFields:'',
}

const VISIBLE_DAYS = 14
const COL_W  = 54
const ROW_H  = 52
const LABEL_W = 160

// ── Styles ────────────────────────────────────────────────────────────────────
const inp: React.CSSProperties = {
  width:'100%', border:'1px solid #d1d5db', borderRadius:6,
  padding:'6px 10px', fontSize:12, fontFamily:"'Outfit',sans-serif",
  outline:'none', boxSizing:'border-box',
}
const btn = (bg: string, color = '#fff'): React.CSSProperties => ({
  padding:'6px 14px', border:'none', borderRadius:6, background:bg,
  color, fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:"'Outfit',sans-serif",
})
function FL({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom:10 }}>
      <div style={{ fontSize:11, color:'#6b7280', marginBottom:3, fontWeight:600 }}>{label}</div>
      {children}
    </div>
  )
}
function ModalTab({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} style={{
      padding:'8px 16px', border:'none', borderRadius:'6px 6px 0 0',
      background: active ? '#fff' : 'transparent',
      color: active ? '#0747bd' : '#6b7280',
      fontWeight: active ? 700 : 400, fontSize:12, cursor:'pointer',
      borderBottom: active ? '2px solid #0747bd' : '2px solid transparent',
      fontFamily:"'Outfit',sans-serif",
    }}>{label}</button>
  )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function PlanningPage() {
  const { app } = useAuthStore()

  // Boards
  const [boards, setBoards]       = useState<PlanBoard[]>([])
  const [selId,  setSelId]        = useState<string|null>(null)
  const [editing, setEditing]     = useState<PlanBoard|null>(null)
  const [showEdit, setShowEdit]   = useState(false)
  const [saving,  setSaving]      = useState(false)
  const [loadingBoards, setLoadingBoards] = useState(false)
  const [modalTab, setModalTab]   = useState(0)

  // Data
  const [units,  setUnits]        = useState<UnitRow[]>([])
  const [lines,  setLines]        = useState<LineRow[]>([])
  const [orders, setOrders]       = useState<OrderRow[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)

  // View state
  const [view, setView]           = useState<'heatmap' | 'gantt'>('heatmap')
  const [selUnit, setSelUnit]     = useState<string|null>(null)
  const [viewStart, setViewStart] = useState<Date>(today())

  // Drag (gantt)
  const dragOrder = useRef<OrderRow|null>(null)
  const [dragOverCell, setDragOverCell] = useState<{line:string;date:string}|null>(null)

  // Cell drill-down
  const [cellModal, setCellModal] = useState<{uname:string; mk:string; rows:OrderRow[]} | null>(null)

  const selected = boards.find(b => b.id === selId) ?? null
  const todayStr = isoDate(today())
  const viewEnd  = addDays(viewStart, VISIBLE_DAYS - 1)
  const dates    = dateRange(viewStart, VISIBLE_DAYS)

  // ── Load boards ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!app) return
    setLoadingBoards(true)
    getPlanBoards(app).then(res => {
      const list: PlanBoard[] = (res?.data?.boards ?? []).map((b: any) => ({
        id:          String(b.boardid ?? b.id ?? ''),
        name:        b.boardname ?? b.name ?? '',
        unitSql:     b.unitsql ?? b.unitSql ?? '',
        lineSql:     b.linesql ?? b.lineSql ?? '',
        orderSql:    b.ordersql ?? b.orderSql ?? '',
        orderFields: b.orderfields ?? b.orderFields ?? '',
      }))
      setBoards(list)
    }).catch(() => {}).finally(() => setLoadingBoards(false))
  }, [app])

  // ── Load Units ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!selected?.unitSql || !app) { setUnits([]); return }
    runDashboardQuery(app, selected.unitSql, {}).then(res => {
      setUnits(Array.isArray(res?.data?.rows) ? res.data.rows : [])
    }).catch(() => setUnits([]))
  }, [selected, app])

  // ── Load Lines ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!selected?.lineSql || !app) { setLines([]); return }
    runDashboardQuery(app, selected.lineSql, {}).then(res => {
      setLines(Array.isArray(res?.data?.rows) ? res.data.rows : [])
    }).catch(() => setLines([]))
  }, [selected, app])

  // ── Load Orders ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!selected?.orderSql || !app) { setOrders([]); return }
    setLoadingOrders(true)
    runDashboardQuery(app, selected.orderSql, {}).then(res => {
      setOrders(Array.isArray(res?.data?.rows) ? res.data.rows : [])
    }).catch(() => setOrders([])).finally(() => setLoadingOrders(false))
  }, [selected, app])

  // ── Heatmap computation ───────────────────────────────────────────────────────
  const heatData = (() => {
    if (!units.length || !orders.length) return null

    // Build unitMap keyed by norm(produnit) — the common join key across all 3 SQLs
    // Units SQL:  branchid, branch as produnit, 480 capacity, false sd
    // Lines SQL:  branchname as produnit, branchid
    // Orders SQL: branchname as produnit, ckdate, qty
    const unitMap: Record<string, { name:string; cap:number; skipSun:boolean }> = {}
    const normToName: Record<string, string> = {}  // norm(produnit) → display name

    for (const u of units) {
      // Extract clean name from produnit — handles:
      // 1. Normal string: "HEAD OFFICE"
      // 2. PostgreSQL composite tuple: (id,code,"HEAD OFFICE",...)
      function extractName(raw: any): string {
        if (raw == null) return ''
        const s = String(raw).trim()
        if (!s.startsWith('(')) return s  // normal string
        // Tuple: extract quoted strings — skip timestamps, pick first valid name
        const quoted = [...s.matchAll(/"([^"]+)"/g)].map(m => m[1])
        const isTimestamp = (v: string) => /^\d{4}-\d{2}-\d{2}/.test(v)
        const isOnlyDigits = (v: string) => /^\d+$/.test(v)
        // First quoted string that is NOT a timestamp or pure digits
        const nameQ = quoted.find(q => !isTimestamp(q) && !isOnlyDigits(q) && q.trim().length > 1)
        if (nameQ) return nameQ.trim()
        // Try unquoted comma-separated values
        const parts = s.replace(/^\(|\)$/g,'').split(',')
        for (const p of parts) {
          const t = p.trim()
          if (t && !isOnlyDigits(t) && !isTimestamp(t) && t.length > 1) return t
        }
        return ''
      }

      let name = extractName(getVal(u, 'produnit', 'branchname', 'branch', 'name'))
      const cap    = Number(getVal(u, 'capacity') ?? 480)
      const sdRaw  = getVal(u, 'sd')
      const sundayWorking = sdRaw === true || sdRaw === 1 || sdRaw === 'true' || sdRaw === 't' || sdRaw === 'TRUE'
      if (!name) continue
      const nkey = norm(name)
      if (!unitMap[nkey]) {
        unitMap[nkey] = { name, cap, skipSun: !sundayWorking }
        normToName[nkey] = name
      }
    }

    // Fixed 12 months: current month → next 11 months
    const now = new Date()
    const monthList: string[] = []
    for (let i = 0; i < 12; i++) {
      const y = now.getFullYear() + Math.floor((now.getMonth() + i) / 12)
      const m = (now.getMonth() + i) % 12 + 1
      monthList.push(`${y}-${String(m).padStart(2,'0')}`)
    }

    // result: displayName → monthKey → { qty, cap, pct }
    const result: Record<string, Record<string, { qty:number; cap:number; pct:number }>> = {}

    for (const info of Object.values(unitMap)) {
      result[info.name] = {}
      for (const mk of monthList) {
        const [y, m] = mk.split('-').map(Number)
        const wdays  = workingDaysInMonth(y, m - 1, info.skipSun)
        result[info.name][mk] = { qty:0, cap: wdays * info.cap, pct:0 }
      }
    }

    // Sum SAM minutes — totsam = total minutes for order (sam × qty)
    // If totsam not present, fallback: sam × qty, else qty
    for (const ord of orders) {
      const ck  = getVal(ord, 'ckdate')
      const pu  = String(getVal(ord, 'produnit', 'branchname') ?? '').trim()
      if (!ck || !pu) continue
      const d = new Date(ck)
      if (isNaN(d.getTime())) continue
      const mk = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`
      const displayName = normToName[norm(pu)]
      if (!displayName) continue
      if (result[displayName]?.[mk] === undefined) continue
      // SAM minutes: prefer totsam, else sam×qty, else qty
      const totsam = getVal(ord, 'totsam')
      const sam    = getVal(ord, 'sam')
      const qty    = Number(getVal(ord, 'qty', 'ordqty') ?? 0)
      let mins = 0
      if (totsam != null && Number(totsam) > 0) {
        mins = Number(totsam)
      } else if (sam != null && Number(sam) > 0 && qty > 0) {
        mins = Number(sam) * qty
      } else {
        mins = qty  // fallback if no SAM columns yet
      }
      result[displayName][mk].qty += mins
    }

    // Calc pct
    for (const uname of Object.keys(result)) {
      for (const mk of Object.keys(result[uname])) {
        const cell = result[uname][mk]
        cell.pct = cell.cap > 0 ? Math.round((cell.qty / cell.cap) * 100) : 0
      }
    }

    return { result, monthList }
  })()

  // ── Board CRUD ───────────────────────────────────────────────────────────────
  const openNew  = () => { setEditing({ ...EMPTY_BOARD }); setModalTab(0); setShowEdit(true) }
  const openEdit = (b: PlanBoard) => { setEditing({ ...b }); setModalTab(0); setShowEdit(true) }

  const handleDelete = async (b: PlanBoard) => {
    if (!app || !b.id) return
    if (!confirm(`Delete board "${b.name}"?`)) return
    try {
      await deletePlanBoard(app, b.id)
      setBoards(p => p.filter(x => x.id !== b.id))
      if (selId === b.id) setSelId(null)
      toast.success('Board deleted')
    } catch { toast.error('Delete failed') }
  }

  const handleSave = async () => {
    if (!editing || !app) return
    if (!editing.name.trim()) { toast.error('Board name required'); return }
    setSaving(true)
    try {
      const payload = {
        id: editing.id || undefined, name: editing.name,
        unitSql: editing.unitSql, lineSql: editing.lineSql,
        orderSql: editing.orderSql, orderFields: editing.orderFields,
      }
      const res = await savePlanBoard(app, payload)
      const savedId = String(res?.data?.id ?? editing.id ?? '')
      const listRes = await getPlanBoards(app)
      const list: PlanBoard[] = (listRes?.data?.boards ?? []).map((b: any) => ({
        id:          String(b.boardid ?? b.id ?? ''),
        name:        b.boardname ?? b.name ?? '',
        unitSql:     b.unitsql ?? b.unitSql ?? '',
        lineSql:     b.linesql ?? b.lineSql ?? '',
        orderSql:    b.ordersql ?? b.orderSql ?? '',
        orderFields: b.orderfields ?? b.orderFields ?? '',
      }))
      setBoards(list)
      setSelId(savedId || list[list.length - 1]?.id || null)
      setShowEdit(false)
      toast.success('Board saved')
    } catch { toast.error('Save failed') }
    finally { setSaving(false) }
  }

  const setCfg = (k: keyof PlanBoard, v: any) => setEditing(e => e ? { ...e, [k]: v } : e)

  // ── Gantt helpers ─────────────────────────────────────────────────────────────
  const filteredLines = selUnit
    ? lines.filter(l => String(getVal(l, 'branchid') ?? '') === selUnit)
    : lines

  const lineName   = (l: LineRow)  => String(getVal(l, 'linename', 'name', 'line_name') ?? Object.values(l)[1] ?? '')
  // Lines filtered by branchid (unit SQL: branchid; lines SQL: branchid)
  const orderTitle = (o: OrderRow) => String(getVal(o, 'iono', 'order_no', 'ordno', 'ename') ?? Object.values(o)[0] ?? '')

  const orderFieldList = selected?.orderFields
    ? selected.orderFields.split(',').map(s => s.trim()).filter(Boolean)
    : []

  // Unallocated orders for sidebar
  const unallocOrders = orders.filter(o => {
    const pu = String(o.produnit ?? o.PRODUNIT ?? '')
    if (!selUnit) return true
    const uid = units.find(u => String(u.branchid ?? u.BRANCHID ?? '') === selUnit)
    return uid ? String(uid.produnit ?? uid.PRODUNIT ?? '') === pu : true
  })

  const onDragStart = (ord: OrderRow) => { dragOrder.current = ord }
  const onDragEnd   = () => { dragOrder.current = null; setDragOverCell(null) }
  const onDrop      = (line: string, date: string) => {
    const ord = dragOrder.current
    if (!ord) return
    setDragOverCell(null)
    toast.success(`${orderTitle(ord)} → ${line} @ ${date}`, { duration: 3000 })
  }

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div style={{ fontFamily:"'Outfit',sans-serif", height:'100%', display:'flex', flexDirection:'column' }}>

      {/* Top bar */}
      <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:12 }}>
        <div style={{ fontSize:18, fontWeight:800, color:'#0d1a3a', flex:1 }}>📋 Planning Board</div>
        <button style={btn('#0747bd')} onClick={openNew}>＋ New Board</button>
      </div>

      <div style={{ display:'flex', gap:12, flex:1, minHeight:0 }}>

        {/* ── Board list ── */}
        <div style={{ width:180, flexShrink:0, display:'flex', flexDirection:'column', gap:5 }}>
          {loadingBoards && <div style={{ fontSize:12, color:'#9ca3af', padding:'10px 0' }}>Loading…</div>}
          {!loadingBoards && boards.length === 0 && (
            <div style={{ fontSize:12, color:'#9ca3af', padding:'10px 0' }}>No boards yet.<br />+ New Board click செய்யுங்கள்.</div>
          )}
          {boards.map(b => (
            <div key={b.id} onClick={() => setSelId(b.id)} style={{
              padding:'9px 12px', borderRadius:8, cursor:'pointer',
              background: selId === b.id ? '#0747bd' : '#fff',
              color: selId === b.id ? '#fff' : '#0d1a3a',
              border: selId === b.id ? '1px solid #0747bd' : '1px solid #e5e8f0',
              fontSize:13, fontWeight: selId === b.id ? 700 : 400,
              display:'flex', alignItems:'center', justifyContent:'space-between', gap:6,
            }}>
              <span style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{b.name}</span>
              <span style={{ display:'flex', gap:4, flexShrink:0 }}>
                <span onClick={e => { e.stopPropagation(); openEdit(b) }} style={{ opacity:.7, cursor:'pointer' }}>✏️</span>
                <span onClick={e => { e.stopPropagation(); handleDelete(b) }} style={{ opacity:.7, cursor:'pointer' }}>🗑️</span>
              </span>
            </div>
          ))}
        </div>

        {/* ── Main area ── */}
        {!selected && (
          <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', color:'#9ca3af', fontSize:14 }}>
            ← Select a board or create one
          </div>
        )}

        {selected && (
          <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', gap:8 }}>

            {/* View toggle */}
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              <div style={{ display:'flex', border:'1px solid #e5e8f0', borderRadius:8, overflow:'hidden' }}>
                <button onClick={() => setView('heatmap')} style={{
                  padding:'6px 16px', border:'none', fontSize:12, fontWeight:600, cursor:'pointer',
                  background: view === 'heatmap' ? '#0747bd' : '#fff',
                  color: view === 'heatmap' ? '#fff' : '#6b7280',
                  fontFamily:"'Outfit',sans-serif",
                }}>🗓 Month Heatmap</button>
                <button onClick={() => setView('gantt')} style={{
                  padding:'6px 16px', border:'none', fontSize:12, fontWeight:600, cursor:'pointer',
                  background: view === 'gantt' ? '#0747bd' : '#fff',
                  color: view === 'gantt' ? '#fff' : '#6b7280',
                  fontFamily:"'Outfit',sans-serif",
                }}>📊 Line Gantt</button>
              </div>
              {loadingOrders && <span style={{ fontSize:11, color:'#9ca3af' }}>Loading orders…</span>}
            </div>

            {/* ══════════════════════════════ HEATMAP VIEW ══════════════════════════════ */}
            {view === 'heatmap' && (
              <div style={{ flex:1, overflowY:'auto' }}>
                {!heatData && (
                  <div style={{ padding:32, color:'#9ca3af', fontSize:13, textAlign:'center' }}>
                    Units SQL + Orders SQL configure செய்யுங்கள்
                  </div>
                )}
                {heatData && (
                  <div>
                    {/* Legend */}
                    <div style={{ display:'flex', gap:8, marginBottom:12, flexWrap:'wrap', alignItems:'center' }}>
                      <span style={{ fontSize:11, color:'#6b7280', fontWeight:600 }}>Allocation %:</span>
                      {[
                        { label:'< 50%', bg:'#c7d2fe', fg:'#1e1b4b' },
                        { label:'50–80%', bg:'#818cf8', fg:'#fff' },
                        { label:'80–100%', bg:'#3730a3', fg:'#fff' },
                        { label:'100–120%', bg:'#dc2626', fg:'#fff' },
                        { label:'> 120%', bg:'#fbbf24', fg:'#1c1917' },
                      ].map(l => (
                        <div key={l.label} style={{ display:'flex', alignItems:'center', gap:4 }}>
                          <div style={{ width:14, height:14, borderRadius:3, background:l.bg }} />
                          <span style={{ fontSize:10, color:'#6b7280' }}>{l.label}</span>
                        </div>
                      ))}
                    </div>

                    {/* Debug: show column names + sample produnit values if 0% */}
                    {heatData && Object.values(heatData.result).every(m => Object.values(m).every(c => c.qty === 0)) && units.length > 0 && (
                      <div style={{ background:'#fef2f2', border:'1px solid #fecaca', borderRadius:6, padding:'8px 12px', marginBottom:8, fontSize:11, color:'#991b1b', lineHeight:1.7 }}>
                        <b>⚠️ All 0% — produnit match debug:</b><br />
                        Unit SQL columns: <code>{Object.keys(units[0]).join(', ')}</code><br />
                        Unit produnit row: <code>{String(getVal(units[0],'produnit','branch','branchname')??'?').slice(0,120)}</code><br />
                        {orders.length > 0 && <>
                          Order SQL columns: <code>{Object.keys(orders[0]).join(', ')}</code><br />
                          Order produnit sample: <code>{String(getVal(orders[0],'produnit','branchname')??'?')}</code><br />
                          Unit keys: <code>{Object.keys(heatData?.result ?? {}).join(' | ') || 'none extracted'}</code>
                        </>}
                      </div>
                    )}

                    {/* Heatmap table */}
                    <div style={{ background:'#fff', border:'1px solid #e5e8f0', borderRadius:12, overflow:'hidden' }}>
                      <table style={{ borderCollapse:'collapse', width:'100%' }}>
                        <thead>
                          <tr>
                            <th style={{ padding:'10px 16px', background:'#f8fafc', borderBottom:'1px solid #e5e8f0', textAlign:'left', fontSize:11, color:'#6b7280', fontWeight:700, width:160 }}>
                              UNIT
                            </th>
                            {heatData.monthList.map(mk => {
                              const [y, m] = mk.split('-').map(Number)
                              return (
                                <th key={mk} style={{ padding:'10px 16px', background:'#f8fafc', borderBottom:'1px solid #e5e8f0', borderLeft:'1px solid #e5e8f0', textAlign:'center', fontSize:12, color:'#374151', fontWeight:700, minWidth:120 }}>
                                  {MON_LABELS[m-1].toUpperCase()} {y}
                                </th>
                              )
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(heatData.result).map(([uname, months]) => (
                            <tr key={uname} style={{ borderBottom:'1px solid #f0f2f5' }}>
                              <td style={{ padding:'14px 16px', fontSize:13, fontWeight:600, color:'#0d1a3a', background:'#fafbfc', borderRight:'1px solid #e5e8f0', whiteSpace:'nowrap' }}>
                                {uname}
                              </td>
                              {heatData.monthList.map(mk => {
                                const cell = months[mk] ?? { qty:0, cap:0, pct:0 }
                                const { bg, fg } = heatColor(cell.pct)
                                const [y, m] = mk.split('-').map(Number)
                                const wdays = workingDaysInMonth(y, m-1, true)
                                const handleCellClick = () => {
                                  if (!cell.qty) return
                                  const rows = orders.filter(ord => {
                                    const pu = String(getVal(ord,'produnit','branchname')??'').trim()
                                    if (norm(pu) !== norm(uname)) return false
                                    const ck = getVal(ord,'ckdate')
                                    if (!ck) return false
                                    const d = new Date(ck)
                                    if (isNaN(d.getTime())) return false
                                    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}` === mk
                                  })
                                  setCellModal({ uname, mk, rows })
                                }
                                return (
                                  <td key={mk} style={{ padding:0, borderLeft:'1px solid #e5e8f0', textAlign:'center' }}>
                                    <div style={{
                                      margin:6, borderRadius:8,
                                      background: bg,
                                      padding:'12px 8px',
                                      cursor: cell.qty > 0 ? 'pointer' : 'default',
                                    }}
                                    onClick={handleCellClick}
                                    title={`${uname} | ${MON_LABELS[m-1]} ${y}\nSAM: ${cell.qty.toLocaleString()} mins\nCapacity: ${cell.cap.toLocaleString()} mins (${wdays} days × ${Math.round(cell.cap/wdays)} mins/day)\nAllocation: ${cell.pct}%`}>
                                      <div style={{ fontSize:18, fontWeight:800, color:fg, lineHeight:1 }}>
                                        {cell.pct > 0 ? `${cell.pct}%` : '—'}
                                      </div>
                                      {cell.qty > 0 && (
                                        <div style={{ fontSize:10, color: fg === '#fff' ? 'rgba(255,255,255,.7)' : '#6b7280', marginTop:3 }}>
                                          {cell.qty.toLocaleString()} mins
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                )
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                  </div>
                )}
              </div>
            )}

            {/* ══════════════════════════════ GANTT VIEW ══════════════════════════════ */}
            {view === 'gantt' && (
              <div style={{ flex:1, minWidth:0, display:'flex', gap:10 }}>

                {/* Left: Units + Orders */}
                <div style={{ width:220, flexShrink:0, display:'flex', flexDirection:'column', gap:8 }}>

                  {/* Production Units */}
                  {units.length > 0 && (
                    <div style={{ background:'#fff', border:'1px solid #e5e8f0', borderRadius:10, overflow:'hidden' }}>
                      <div style={{ padding:'8px 12px', background:'#f8fafc', borderBottom:'1px solid #e5e8f0', fontSize:11, fontWeight:700, color:'#6b7280' }}>
                        🏭 PRODUCTION UNITS
                      </div>
                      <div style={{ maxHeight:160, overflowY:'auto' }}>
                        <div onClick={() => setSelUnit(null)} style={{
                          padding:'7px 12px', fontSize:12, cursor:'pointer',
                          background: selUnit === null ? '#eff6ff' : '',
                          color: selUnit === null ? '#0747bd' : '#374151',
                          fontWeight: selUnit === null ? 700 : 400,
                          borderBottom:'1px solid #f0f2f5',
                        }}>All Units</div>
                        {units.map((u, i) => {
                          const uid   = String(getVal(u, 'branchid') ?? i)
                          const uname = String(getVal(u, 'produnit', 'branch', 'branchname', 'name') ?? uid).trim()
                          return (
                            <div key={uid} onClick={() => setSelUnit(uid)} style={{
                              padding:'7px 12px', fontSize:12, cursor:'pointer',
                              background: selUnit === uid ? '#eff6ff' : '',
                              color: selUnit === uid ? '#0747bd' : '#374151',
                              fontWeight: selUnit === uid ? 700 : 400,
                              borderBottom:'1px solid #f0f2f5',
                            }}>{uname}</div>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Unallocated Orders */}
                  <div style={{ flex:1, background:'#fff', border:'1px solid #e5e8f0', borderRadius:10, overflow:'hidden', display:'flex', flexDirection:'column', minHeight:0 }}>
                    <div style={{ padding:'8px 12px', background:'#fef3c7', borderBottom:'1px solid #fde68a', fontSize:11, fontWeight:700, color:'#92400e', flexShrink:0, display:'flex', alignItems:'center', gap:6 }}>
                      📦 ORDERS
                      {unallocOrders.length > 0 && (
                        <span style={{ background:'#f59e0b', color:'#fff', borderRadius:10, padding:'1px 7px', fontSize:10 }}>{unallocOrders.length}</span>
                      )}
                    </div>
                    <div style={{ flex:1, overflowY:'auto', padding:6 }}>
                      {unallocOrders.length === 0 && (
                        <div style={{ fontSize:11, color:'#9ca3af', padding:8, textAlign:'center' }}>No orders</div>
                      )}
                      {unallocOrders.slice(0, 50).map((ord, i) => {
                        const title = orderTitle(ord)
                        const dispFields = orderFieldList.length > 0 ? orderFieldList : Object.keys(ord).slice(0, 4)
                        return (
                          <div key={i} draggable onDragStart={() => onDragStart(ord)} onDragEnd={onDragEnd}
                            style={{ background:'#fffbeb', border:'1px solid #fde68a', borderRadius:7, padding:'7px 10px', marginBottom:5, cursor:'grab', boxShadow:'0 1px 3px rgba(0,0,0,.06)' }}>
                            <div style={{ fontSize:12, fontWeight:700, color:'#92400e', marginBottom:3 }}>{title}</div>
                            {dispFields.slice(1).map(f => (
                              <div key={f} style={{ display:'flex', justifyContent:'space-between', fontSize:10, color:'#6b7280', marginBottom:1 }}>
                                <span style={{ fontWeight:600, textTransform:'uppercase', fontSize:9 }}>{f.replace(/_/g,' ')}</span>
                                <span style={{ color:'#374151' }}>{ord[f] != null ? String(ord[f]) : '—'}</span>
                              </div>
                            ))}
                            <div style={{ fontSize:9, color:'#d97706', marginTop:3, textAlign:'right' }}>⬅ drag to line</div>
                          </div>
                        )
                      })}
                      {unallocOrders.length > 50 && (
                        <div style={{ fontSize:10, color:'#9ca3af', textAlign:'center', padding:6 }}>+{unallocOrders.length - 50} more orders…</div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Gantt grid */}
                <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', gap:8 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, flexShrink:0 }}>
                    <button style={btn('#f3f4f6','#0d1a3a')} onClick={() => setViewStart(d => addDays(d, -7))}>‹ Prev</button>
                    <button style={btn('#f3f4f6','#0d1a3a')} onClick={() => setViewStart(today())}>Today</button>
                    <button style={btn('#f3f4f6','#0d1a3a')} onClick={() => setViewStart(d => addDays(d, 7))}>Next ›</button>
                    <span style={{ fontSize:12, color:'#6b7280', marginLeft:4 }}>
                      {MON_LABELS[viewStart.getMonth()]} {viewStart.getDate()} – {MON_LABELS[viewEnd.getMonth()]} {viewEnd.getDate()}, {viewEnd.getFullYear()}
                    </span>
                  </div>

                  <div style={{ flex:1, overflowX:'auto', overflowY:'auto', border:'1px solid #e5e8f0', borderRadius:10, background:'#fff' }}>
                    <table style={{ borderCollapse:'collapse', minWidth:LABEL_W + COL_W * VISIBLE_DAYS, tableLayout:'fixed' }}>
                      <thead>
                        <tr>
                          <th style={{ width:LABEL_W, minWidth:LABEL_W, padding:'8px 12px', background:'#f8fafc', borderRight:'2px solid #e5e8f0', borderBottom:'1px solid #e5e8f0', fontSize:11, color:'#6b7280', fontWeight:700, textAlign:'left', position:'sticky', left:0, zIndex:2 }}>LINE</th>
                          {dates.map(d => {
                            const ds = isoDate(d)
                            const isToday = ds === todayStr
                            const isWknd  = d.getDay() === 0 || d.getDay() === 6
                            return (
                              <th key={ds} style={{ width:COL_W, minWidth:COL_W, padding:'4px 2px', background: isToday ? '#eff6ff' : isWknd ? '#fafafa' : '#f8fafc', borderBottom:'1px solid #e5e8f0', borderRight:'1px solid #f0f0f0', textAlign:'center', verticalAlign:'bottom' }}>
                                <div style={{ fontSize:9, color:'#9ca3af' }}>
                                  {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()]}
                                </div>
                                <div style={{ fontSize:12, fontWeight: isToday ? 800 : 500, width:24, height:24, borderRadius:'50%', margin:'0 auto', display:'flex', alignItems:'center', justifyContent:'center', background: isToday ? '#0747bd' : 'transparent', color: isToday ? '#fff' : isWknd ? '#d1d5db' : '#374151' }}>
                                  {d.getDate()}
                                </div>
                                {d.getDate() === 1 && <div style={{ fontSize:9, color:'#0747bd', fontWeight:700 }}>{MON_LABELS[d.getMonth()]}</div>}
                              </th>
                            )
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLines.length === 0 && (
                          <tr><td colSpan={VISIBLE_DAYS + 1} style={{ padding:32, textAlign:'center', color:'#9ca3af', fontSize:13 }}>
                            Lines SQL configure செய்யுங்கள்
                          </td></tr>
                        )}
                        {filteredLines.map((line, li) => {
                          const lname = lineName(line)
                          return (
                            <tr key={li} style={{ borderBottom:'1px solid #f0f2f5' }}>
                              <td style={{ padding:'4px 12px', fontSize:12, fontWeight:600, color:'#374151', background:'#fafbfc', borderRight:'2px solid #e5e8f0', position:'sticky', left:0, zIndex:1, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', maxWidth:LABEL_W, height:ROW_H }}>
                                {lname}
                              </td>
                              {dates.map(cellDate => {
                                const ds = isoDate(cellDate)
                                const isToday    = ds === todayStr
                                const isWknd     = cellDate.getDay() === 0 || cellDate.getDay() === 6
                                const isDragOver = dragOverCell?.line === lname && dragOverCell?.date === ds
                                return (
                                  <td key={ds}
                                    onDragOver={e => { e.preventDefault(); setDragOverCell({ line: lname, date: ds }) }}
                                    onDragLeave={() => setDragOverCell(null)}
                                    onDrop={() => onDrop(lname, ds)}
                                    style={{ width:COL_W, minWidth:COL_W, height:ROW_H, padding:0, background: isDragOver ? '#dbeafe' : isToday ? '#eff6ff' : isWknd ? '#fafafa' : '#fff', borderRight:'1px solid #f0f2f5', outline: isDragOver ? '2px dashed #0747bd' : 'none', transition:'background .1s' }}
                                  />
                                )
                              })}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Modal ── */}
      {showEdit && editing && (
        <div onClick={() => setShowEdit(false)} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:1000 }}>
          <div onClick={e => e.stopPropagation()} style={{ background:'#fff', borderRadius:12, boxShadow:'0 8px 40px rgba(0,0,0,.22)', width:520, maxWidth:'96vw', maxHeight:'90vh', overflow:'auto', display:'flex', flexDirection:'column' }}>

            <div style={{ background:'#0d1a3a', padding:'14px 18px', display:'flex', alignItems:'center', justifyContent:'space-between', flexShrink:0 }}>
              <div style={{ color:'#fff', fontWeight:700, fontSize:14 }}>
                {boards.find(b => b.id === editing.id) ? 'Edit Board' : 'New Planning Board'}
              </div>
              <button onClick={() => setShowEdit(false)} style={{ border:'none', background:'rgba(255,255,255,.15)', color:'#fff', borderRadius:'50%', width:26, height:26, cursor:'pointer', fontSize:15, display:'flex', alignItems:'center', justifyContent:'center' }}>×</button>
            </div>

            <div style={{ padding:'14px 18px 0', flexShrink:0 }}>
              <FL label="Board Name">
                <input value={editing.name} onChange={e => setCfg('name', e.target.value)} placeholder="e.g. Sewing Floor Plan" style={inp} />
              </FL>
            </div>

            <div style={{ display:'flex', padding:'0 18px', borderBottom:'1px solid #e5e8f0', flexShrink:0, background:'#f8fafc' }}>
              {['🏭 Units SQL', '📐 Lines SQL', '📦 Orders SQL'].map((t, i) => (
                <ModalTab key={i} label={t} active={modalTab === i} onClick={() => setModalTab(i)} />
              ))}
            </div>

            <div style={{ padding:'16px 18px', flex:1, overflowY:'auto' }}>
              {modalTab === 0 && (
                <div>
                  <div style={{ fontSize:11, color:'#6b7280', marginBottom:10, lineHeight:1.6, background:'#f0f9ff', padding:'8px 10px', borderRadius:6, border:'1px solid #bae6fd' }}>
                    <b>Production Units SQL</b><br />
                    Required: <code>branchid</code>, <code>produnit</code> (name), <code>capacity</code> (qty/day), <code>sd</code> (true=Sunday working)
                  </div>
                  <FL label="SQL Query">
                    <textarea value={editing.unitSql} onChange={e => setCfg('unitSql', e.target.value)}
                      rows={7} placeholder={'SELECT branchid, produnit, 480 capacity, false sd\nFROM branch\nORDER BY 1'}
                      style={{ ...inp, fontFamily:'monospace', fontSize:11, resize:'vertical', lineHeight:1.6 }} />
                  </FL>
                </div>
              )}
              {modalTab === 1 && (
                <div>
                  <div style={{ fontSize:11, color:'#6b7280', marginBottom:10, lineHeight:1.6, background:'#f0f9ff', padding:'8px 10px', borderRadius:6, border:'1px solid #bae6fd' }}>
                    <b>Lines SQL</b> — Gantt Y-axis rows<br />
                    Required: <code>locmasid</code>, <code>linename</code>, <code>branchid</code> (unit filter)
                  </div>
                  <FL label="SQL Query">
                    <textarea value={editing.lineSql} onChange={e => setCfg('lineSql', e.target.value)}
                      rows={7} placeholder={'SELECT a.locmasid, a.name linename, a1.branchname produnit, a1.branchid\nFROM locmas a, branch a1\nWHERE a.unit = a1.branchid\nORDER BY a1.branchid, a.name'}
                      style={{ ...inp, fontFamily:'monospace', fontSize:11, resize:'vertical', lineHeight:1.6 }} />
                  </FL>
                </div>
              )}
              {modalTab === 2 && (
                <div>
                  <div style={{ fontSize:11, color:'#6b7280', marginBottom:10, lineHeight:1.6, background:'#fffbeb', padding:'8px 10px', borderRadius:6, border:'1px solid #fde68a' }}>
                    <b>Orders SQL</b> — Heatmap + sidebar orders<br />
                    Required: <code>produnit</code> (unit name), <code>ckdate</code> (allocation date), <code>qty</code>
                  </div>
                  <FL label="SQL Query">
                    <textarea value={editing.orderSql} onChange={e => setCfg('orderSql', e.target.value)}
                      rows={8} placeholder={'SELECT ename,iono,a.docdate,a.buyer,a.borddt,a.ponum,\n  a.podate,stylenumber,stylecategory,packdesc,\n  a2.branchname produnit,shipdate,combo,\n  sum(ordqty) qty,sum(prodqty) prodqty,\n  a.shipdate-10 ckdate\nFROM orderentry_view a,ordmas a1,branch a2\nWHERE a.ordmasid=a1.ordmasid\n  AND a1.produnit=a2.branchid\nGROUP BY ename,iono,...'}
                      style={{ ...inp, fontFamily:'monospace', fontSize:11, resize:'vertical', lineHeight:1.6 }} />
                  </FL>
                  <FL label="Order card columns (comma-separated; blank = first 4)">
                    <input value={editing.orderFields} onChange={e => setCfg('orderFields', e.target.value)}
                      placeholder="iono, buyer, qty, shipdate" style={inp} />
                  </FL>
                </div>
              )}
            </div>

            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'12px 18px', borderTop:'1px solid #e5e8f0', flexShrink:0 }}>
              <div style={{ display:'flex', gap:6 }}>
                {modalTab > 0 && <button style={btn('#f3f4f6','#374151')} onClick={() => setModalTab(t => t - 1)}>← Back</button>}
                {modalTab < 2 && <button style={btn('#0747bd')} onClick={() => setModalTab(t => t + 1)}>Next →</button>}
              </div>
              <div style={{ display:'flex', gap:8 }}>
                <button style={btn('#f3f4f6','#374151')} onClick={() => setShowEdit(false)}>Cancel</button>
                <button style={btn('#16a34a')} onClick={handleSave} disabled={saving}>
                  {saving ? 'Saving…' : '💾 Save Board'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Cell Gantt Modal ── */}
      {cellModal && (() => {
        const [y, m] = cellModal.mk.split('-').map(Number)
        const title  = `${cellModal.uname} — ${MON_LABELS[m-1]} ${y}`
        const rows   = cellModal.rows

        // Date range: min(ckdate) → max(shipdate) across all orders
        const allDates: Date[] = []
        for (const o of rows) {
          const ck = new Date(getVal(o,'ckdate')); if (!isNaN(ck.getTime())) allDates.push(ck)
          const sh = new Date(getVal(o,'shipdate')); if (!isNaN(sh.getTime())) allDates.push(sh)
        }
        const minD = allDates.length ? new Date(Math.min(...allDates.map(d=>d.getTime()))) : new Date(y,m-1,1)
        const maxD = allDates.length ? new Date(Math.max(...allDates.map(d=>d.getTime()))) : new Date(y,m,0)
        // pad 2 days each side
        minD.setDate(minD.getDate()-2); maxD.setDate(maxD.getDate()+2)
        const totalDays = Math.round((maxD.getTime()-minD.getTime())/86400000)+1
        const ganttDates = Array.from({length:totalDays},(_,i)=>{ const d=new Date(minD); d.setDate(d.getDate()+i); return d })

        const ROW_H   = 36
        const LBL_W   = 220
        const DAY_W   = 28
        const fmtD    = (d: Date) => `${d.getDate()} ${MON_LABELS[d.getMonth()]}`
        const dayIdx  = (d: Date) => Math.round((d.getTime()-minD.getTime())/86400000)

        // label: iono + buyer + stylenumber
        const rowLabel = (o: any) => [
          getVal(o,'iono'), getVal(o,'buyer'), getVal(o,'stylenumber')
        ].filter(Boolean).join(' · ') || `Order ${rows.indexOf(o)+1}`

        // sort by ckdate
        const sorted = [...rows].sort((a,b)=>{
          const da=new Date(getVal(a,'ckdate')||0), db=new Date(getVal(b,'ckdate')||0)
          return da.getTime()-db.getTime()
        })

        const totalW = LBL_W + DAY_W * totalDays

        return (
          <div onClick={() => setCellModal(null)}
            style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.55)', display:'flex', alignItems:'flex-start', justifyContent:'center', zIndex:2000, paddingTop:32, overflowY:'auto' }}>
            <div onClick={e => e.stopPropagation()}
              style={{ background:'#fff', borderRadius:12, boxShadow:'0 8px 40px rgba(0,0,0,.28)', width:'95vw', maxWidth:1300, maxHeight:'90vh', display:'flex', flexDirection:'column' }}>

              {/* Header */}
              <div style={{ padding:'14px 20px', borderBottom:'1px solid #e5e8f0', display:'flex', alignItems:'center', justifyContent:'space-between', flexShrink:0 }}>
                <div>
                  <div style={{ fontSize:15, fontWeight:700, color:'#0d1a3a' }}>📊 {title} — Order Gantt</div>
                  <div style={{ fontSize:11, color:'#6b7280', marginTop:2 }}>{rows.length} orders · <span style={{color:'#059669'}}>■ Start (ckdate)</span> → <span style={{color:'#dc2626'}}>■ Ship date</span></div>
                </div>
                <button onClick={() => setCellModal(null)} style={{ border:'none', background:'none', fontSize:20, cursor:'pointer', color:'#6b7280' }}>✕</button>
              </div>

              {/* Gantt */}
              <div style={{ overflowX:'auto', overflowY:'auto', flex:1 }}>
                {rows.length === 0 ? (
                  <div style={{ padding:24, textAlign:'center', color:'#9ca3af' }}>No orders found</div>
                ) : (
                  <div style={{ minWidth:totalW, position:'relative' }}>

                    {/* Date header */}
                    <div style={{ display:'flex', borderBottom:'2px solid #e5e8f0', background:'#f8fafc', position:'sticky', top:0, zIndex:10 }}>
                      <div style={{ width:LBL_W, minWidth:LBL_W, padding:'8px 12px', fontSize:11, fontWeight:700, color:'#374151', borderRight:'1px solid #e5e8f0', flexShrink:0 }}>
                        ORDER
                      </div>
                      {ganttDates.map((d,i) => {
                        const isToday = isoDate(d) === todayStr
                        const isSun   = d.getDay() === 0
                        const isMon   = d.getDay() === 1
                        return (
                          <div key={i} style={{
                            width:DAY_W, minWidth:DAY_W, textAlign:'center', fontSize:9, fontWeight: isMon?700:400,
                            color: isToday?'#0747bd' : isSun?'#dc2626' : '#6b7280',
                            borderLeft: isMon ? '2px solid #c7d2fe' : '1px solid #f0f2f5',
                            background: isToday ? '#eff6ff' : isSun ? '#fef2f2' : 'transparent',
                            padding:'4px 0', lineHeight:1.3, flexShrink:0,
                          }}>
                            <div>{d.getDate()}</div>
                            <div style={{fontSize:8}}>{MON_LABELS[d.getMonth()].slice(0,3)}</div>
                          </div>
                        )
                      })}
                    </div>

                    {/* Rows */}
                    {sorted.map((ord, i) => {
                      const ckD  = new Date(getVal(ord,'ckdate')||'')
                      const shD  = new Date(getVal(ord,'shipdate')||'')
                      const hasCk = !isNaN(ckD.getTime())
                      const hasSh = !isNaN(shD.getTime())
                      const startIdx = hasCk ? dayIdx(ckD) : 0
                      const endIdx   = hasSh ? dayIdx(shD) : totalDays-1
                      const barLeft  = LBL_W + startIdx * DAY_W
                      const barW     = Math.max(1, (endIdx - startIdx + 1)) * DAY_W
                      const totsam   = Number(getVal(ord,'totsam')??0)
                      const qty      = Number(getVal(ord,'qty','ordqty')??0)

                      // color by totsam % of monthly capacity (approx)
                      const barBg = '#3b82f6'

                      return (
                        <div key={i} style={{ display:'flex', height:ROW_H, borderBottom:'1px solid #f0f2f5', position:'relative', background: i%2===0?'#fff':'#fafbfc', alignItems:'center' }}>
                          {/* Label */}
                          <div style={{ width:LBL_W, minWidth:LBL_W, padding:'0 10px', fontSize:11, color:'#0d1a3a', borderRight:'1px solid #e5e8f0', flexShrink:0, overflow:'hidden', whiteSpace:'nowrap', textOverflow:'ellipsis' }}
                            title={`${rowLabel(ord)}\nQty: ${qty.toLocaleString()}\nSAM: ${totsam.toLocaleString()} mins\nStart: ${hasCk?fmtD(ckD):'?'} → Ship: ${hasSh?fmtD(shD):'?'}`}>
                            {rowLabel(ord)}
                          </div>
                          {/* Day grid lines */}
                          {ganttDates.map((_,di) => (
                            <div key={di} style={{
                              position:'absolute', left: LBL_W + di*DAY_W, top:0, width:DAY_W, height:'100%',
                              borderLeft: ganttDates[di].getDay()===1 ? '2px solid #c7d2fe' : '1px solid #f0f2f5',
                              background: ganttDates[di].getDay()===0 ? 'rgba(254,242,242,.6)' : isoDate(ganttDates[di])===todayStr ? 'rgba(239,246,255,.8)' : 'transparent',
                              pointerEvents:'none',
                            }}/>
                          ))}
                          {/* Bar */}
                          {(hasCk || hasSh) && (
                            <div style={{
                              position:'absolute',
                              left: barLeft + 2,
                              width: barW - 4,
                              height: 22,
                              top: (ROW_H-22)/2,
                              background: barBg,
                              borderRadius: 5,
                              display:'flex', alignItems:'center', paddingLeft:6, overflow:'hidden',
                              boxShadow:'0 1px 3px rgba(0,0,0,.15)',
                            }}>
                              <span style={{ fontSize:9, color:'#fff', fontWeight:600, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                                {qty>0 ? `${qty.toLocaleString()} pcs` : ''}{totsam>0 ? ` · ${totsam.toLocaleString()}m` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div style={{ padding:'10px 20px', borderTop:'1px solid #e5e8f0', display:'flex', gap:24, fontSize:11, color:'#6b7280', flexShrink:0 }}>
                <span>📦 {rows.length} orders</span>
                <span>📐 Total SAM: <b style={{color:'#0747bd'}}>{rows.reduce((s,o)=>s+Number(getVal(o,'totsam')??0),0).toLocaleString()} mins</b></span>
                <span>📦 Total Qty: <b style={{color:'#374151'}}>{rows.reduce((s,o)=>s+Number(getVal(o,'qty','ordqty')??0),0).toLocaleString()}</b></span>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}