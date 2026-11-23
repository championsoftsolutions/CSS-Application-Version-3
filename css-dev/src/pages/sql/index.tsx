import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import MonacoEditor from '@monaco-editor/react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { executeSQLWithParams, execNonQuery, execBatch } from '../../api'
import ResultGrid from './ResultGrid'
import {
  splitStatements, statementAt, isSelect, stmtLabel, paramNames,
  rowsToCsv, ms, prettySql,
} from './sqlUtils'

// ── SQL Editor ───────────────────────────────────────────────────────────────
// A Toad / DBeaver style workbench: schema tree on the left, tabbed SQL editors
// in the middle, results / messages / history below.
//
// Statements are routed by kind — SELECT and friends go to /selectparam (which
// returns rows + column metadata), everything else to /execute (row count only).
// Both are existing server endpoints; nothing new is needed on the back end.

const TC = '#0747bd'
const BORDER = '#e5e8f0'

interface ResultSet {
  cols: string[]
  rows: any[]
  elapsed: number
  label: string      // SELECT · INSERT · CREATE TABLE …
  rowCount?: number  // non-SELECT
  error?: string
  sql: string
}

interface QueryTab {
  id: string
  name: string
  sql: string
}

interface HistoryItem { sql: string; at: number; ok: boolean; rows?: number; ms: number }

interface TableInfo { name: string; type: string }
interface ColumnInfo { name: string; type: string; len?: number | null; nullable?: string }

const uid = () => Math.random().toString(36).slice(2, 9)

// ── localStorage helpers (per app) ──
const lsKey = (app: string | null, what: string) => `css-dev.sqled.${app ?? '_'}.${what}`
function lsGet<T>(app: string | null, what: string, def: T): T {
  try { const raw = localStorage.getItem(lsKey(app, what)); return raw ? JSON.parse(raw) as T : def } catch { return def }
}
function lsSet(app: string | null, what: string, v: any) {
  try { localStorage.setItem(lsKey(app, what), JSON.stringify(v)) } catch { /* quota — ignore */ }
}

export default function SqlEditorPage() {
  const { app } = useAuthStore()

  // ── Tabs ──
  const [tabs, setTabs] = useState<QueryTab[]>(() => {
    const saved = lsGet<QueryTab[]>(app, 'tabs', [])
    return saved.length ? saved : [{ id: uid(), name: 'Query 1', sql: '' }]
  })
  const [activeId, setActiveId] = useState<string>(() => lsGet<string>(app, 'active', '') || '')
  const active = tabs.find(t => t.id === activeId) ?? tabs[0]
  useEffect(() => { if (!tabs.find(t => t.id === activeId)) setActiveId(tabs[0]?.id ?? '') }, [tabs, activeId])
  useEffect(() => { lsSet(app, 'tabs', tabs); lsSet(app, 'active', activeId) }, [tabs, activeId, app])

  const setSql = (sql: string) => setTabs(ts => ts.map(t => t.id === active?.id ? { ...t, sql } : t))

  const addTab = () => {
    const n = tabs.length + 1
    const t = { id: uid(), name: `Query ${n}`, sql: '' }
    setTabs(ts => [...ts, t]); setActiveId(t.id)
  }
  const closeTab = (id: string) => {
    setTabs(ts => {
      const next = ts.filter(t => t.id !== id)
      return next.length ? next : [{ id: uid(), name: 'Query 1', sql: '' }]
    })
  }

  // ── Results / messages ──
  const [results,  setResults]  = useState<ResultSet[]>([])
  const [resIdx,   setResIdx]   = useState(0)
  const [messages, setMessages] = useState<string[]>([])
  const [running,  setRunning]  = useState(false)
  const [bottomTab, setBottomTab] = useState<'result' | 'messages' | 'history' | 'pending'>('result')
  const [history, setHistory] = useState<HistoryItem[]>(() => lsGet<HistoryItem[]>(app, 'history', []))
  useEffect(() => { lsSet(app, 'history', history.slice(0, 200)) }, [history, app])

  // ── Params bar (:name tokens in the statement about to run) ──
  const [paramVals, setParamVals] = useState<Record<string, string>>({})

  // ── Transaction mode ────────────────────────────────────────────────────
  // Manual (the default): a write is queued instead of being sent. Commit runs
  // the whole queue on one connection in one transaction; Rollback throws it
  // away. Auto-commit sends each write on its own, which cannot be undone.
  // SELECTs always run live — they are read-only and never touch the queue.
  const [autoCommit, setAutoCommit] = useState<boolean>(() => lsGet<boolean>(app, 'autoCommit', false))
  useEffect(() => { lsSet(app, 'autoCommit', autoCommit) }, [autoCommit, app])
  const [pending, setPending] = useState<{ sql: string; params: Record<string, any> }[]>([])

  // ── Editor ──
  const edRef = useRef<any>(null)
  const monacoRef = useRef<any>(null)
  const runRef = useRef<(mode: 'stmt' | 'script') => void>(() => {})

  // ── Layout split ──
  const [editorH, setEditorH] = useState(() => lsGet<number>(app, 'editorH', 300))
  const dragH = useRef<{ y: number; h: number } | null>(null)
  useEffect(() => {
    const move = (e: MouseEvent) => { const d = dragH.current; if (d) setEditorH(Math.max(100, Math.min(window.innerHeight - 240, d.h + e.clientY - d.y))) }
    const up = () => { if (dragH.current) { dragH.current = null; lsSet(app, 'editorH', editorH) } }
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up)
    return () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up) }
  }, [editorH, app])

  // ── Schema browser ──────────────────────────────────────────────────────
  const [tables,   setTables]   = useState<TableInfo[]>([])
  const [schemaErr, setSchemaErr] = useState('')
  const [loadingSchema, setLoadingSchema] = useState(false)
  const [search,   setSearch]   = useState('')
  const [openTbl,  setOpenTbl]  = useState<string | null>(null)
  const [colsOf,   setColsOf]   = useState<Record<string, ColumnInfo[]>>({})
  const [sideW,    setSideW]    = useState(() => lsGet<number>(app, 'sideW', 240))
  const dragW = useRef<{ x: number; w: number } | null>(null)
  useEffect(() => {
    const move = (e: MouseEvent) => { const d = dragW.current; if (d) setSideW(Math.max(160, Math.min(520, d.w + e.clientX - d.x))) }
    const up = () => { if (dragW.current) { dragW.current = null; lsSet(app, 'sideW', sideW) } }
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up)
    return () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up) }
  }, [sideW, app])

  /** Run the first candidate query that the database accepts. */
  const tryQueries = useCallback(async (cands: { sql: string; params?: Record<string, any> }[]) => {
    for (const c of cands) {
      try {
        const res = await executeSQLWithParams(app!, c.sql, c.params ?? {})
        const body: any = res?.data ?? res
        if (body?.status === false) continue
        const rows = body?.Data?.[0] ?? body?.rows ?? []
        return rows as any[]
      } catch { /* try the next dialect */ }
    }
    return null
  }, [app])

  const loadTables = useCallback(async () => {
    if (!app) return
    setLoadingSchema(true); setSchemaErr('')
    // PostgreSQL / MSSQL → MySQL → Oracle (the server rewrites information_schema for Oracle)
    const rows = await tryQueries([
      { sql: `select table_name, table_type from information_schema.tables where table_schema = current_schema() order by table_name` },
      { sql: `select table_name, table_type from information_schema.tables where table_schema = database() order by table_name` },
      { sql: `select table_name, 'BASE TABLE' as table_type from information_schema.tables where table_schema = current_schema() order by table_name` },
    ])
    setLoadingSchema(false)
    if (!rows) { setSchemaErr('Could not read the schema list'); return }
    setTables(rows.map((r: any) => ({
      name: String(r.table_name ?? r.TABLE_NAME ?? ''),
      type: String(r.table_type ?? r.TABLE_TYPE ?? 'BASE TABLE'),
    })).filter(t => t.name))
  }, [app, tryQueries])

  useEffect(() => { loadTables() }, [loadTables])

  const loadColumns = useCallback(async (table: string) => {
    if (colsOf[table]) return
    const rows = await tryQueries([
      { sql: `select column_name, data_type, character_maximum_length, is_nullable from information_schema.columns where table_schema = current_schema() and table_name = :t order by ordinal_position`, params: { t: table } },
      { sql: `select column_name, data_type, character_maximum_length, is_nullable from information_schema.columns where table_schema = database() and table_name = :t order by ordinal_position`, params: { t: table } },
      { sql: `select column_name, data_type, character_maximum_length from information_schema.columns where table_schema = current_schema() and table_name = :t`, params: { t: table } },
    ])
    setColsOf(m => ({
      ...m,
      [table]: (rows ?? []).map((r: any) => ({
        name: String(r.column_name ?? r.COLUMN_NAME ?? ''),
        type: String(r.data_type ?? r.DATA_TYPE ?? ''),
        len:  r.character_maximum_length ?? null,
        nullable: r.is_nullable ?? undefined,
      })).filter((c: ColumnInfo) => c.name),
    }))
  }, [colsOf, tryQueries])

  const toggleTable = (t: string) => {
    setOpenTbl(cur => (cur === t ? null : t))
    loadColumns(t)
  }

  const shownTables = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? tables.filter(t => t.name.toLowerCase().includes(q)) : tables
  }, [tables, search])

  // ── Insert helpers ──
  const insertAtCursor = (text: string) => {
    const ed = edRef.current
    if (!ed) { setSql((active?.sql ?? '') + text); return }
    const sel = ed.getSelection()
    ed.executeEdits('insert', [{ range: sel, text, forceMoveMarkers: true }])
    ed.focus()
  }
  const selectFrom = (t: string) => {
    const sql = `SELECT *\nFROM ${t}\nLIMIT 100;`
    if (!active?.sql.trim()) setSql(sql)
    else insertAtCursor((active.sql.endsWith('\n') ? '' : '\n\n') + sql)
    setTimeout(() => runRef.current('stmt'), 60)
  }

  // ── Params detected in the statement at the cursor ──
  const curStmtSql = useCallback((): { sql: string; isSel: boolean } | null => {
    const ed = edRef.current
    const text = active?.sql ?? ''
    if (!text.trim()) return null
    let sql = ''
    if (ed) {
      const sel = ed.getSelection()
      const selected = sel && !sel.isEmpty() ? ed.getModel()?.getValueInRange(sel) : ''
      if (selected && selected.trim()) sql = selected.trim()
      else {
        const off = ed.getModel()?.getOffsetAt(ed.getPosition()) ?? 0
        sql = statementAt(text, off)?.sql ?? ''
      }
    } else {
      sql = splitStatements(text)[0]?.sql ?? ''
    }
    if (!sql.trim()) return null
    return { sql, isSel: isSelect(sql) }
  }, [active?.sql])

  const neededParams = useMemo(() => {
    const cur = curStmtSql()
    return cur ? paramNames(cur.sql) : []
  }, [curStmtSql, active?.sql])

  // ── Execute ─────────────────────────────────────────────────────────────
  const runOne = useCallback(async (sql: string): Promise<ResultSet> => {
    const t0 = performance.now()
    const label = stmtLabel(sql)
    const names = paramNames(sql)
    const params: Record<string, any> = {}
    for (const n of names) params[n] = paramVals[n] ?? ''
    try {
      if (isSelect(sql)) {
        const res = await executeSQLWithParams(app!, sql, params)
        const body: any = res?.data ?? res
        const elapsed = performance.now() - t0
        if (body?.status === false) return { cols: [], rows: [], elapsed, label, error: body?.message || 'Query failed', sql }
        const rows: any[] = body?.Data?.[0] ?? body?.rows ?? []
        const meta: any[] = body?.Data?.[1] ?? []
        const cols = meta.length ? meta.map((m: any) => String(m.name)) : Object.keys(rows[0] ?? {})
        return { cols, rows, elapsed, label, sql }
      }
      const res = await execNonQuery(app!, sql, params)
      const body: any = res?.data ?? res
      const elapsed = performance.now() - t0
      if (body?.status === false) return { cols: [], rows: [], elapsed, label, error: body?.message || 'Statement failed', sql }
      return { cols: [], rows: [], elapsed, label: String(body?.command || label), rowCount: Number(body?.rowCount ?? 0), sql }
    } catch (e: any) {
      const elapsed = performance.now() - t0
      const msg = e?.response?.data?.message || e?.message || 'Request failed'
      return { cols: [], rows: [], elapsed, label, error: msg, sql }
    }
  }, [app, paramVals])

  const run = useCallback(async (mode: 'stmt' | 'script') => {
    if (!app) { toast.error('No application selected'); return }
    if (running) return
    const text = active?.sql ?? ''
    if (!text.trim()) { toast('Nothing to run', { icon: 'ℹ️' }); return }

    let list: string[] = []
    if (mode === 'script') {
      list = splitStatements(text).map(s => s.sql)
    } else {
      const cur = curStmtSql()
      if (!cur) { toast('Put the cursor in a statement', { icon: 'ℹ️' }); return }
      list = [cur.sql]
    }
    if (!list.length) { toast('Nothing to run', { icon: 'ℹ️' }); return }

    // Manual commit: writes go to the queue, reads still run live.
    if (!autoCommit) {
      const writes = list.filter(s => !isSelect(s))
      const reads  = list.filter(s => isSelect(s))
      if (writes.length) {
        setPending(p => [...p, ...writes.map(sql => {
          const ps: Record<string, any> = {}
          for (const n of paramNames(sql)) ps[n] = paramVals[n] ?? ''
          return { sql, params: ps }
        })])
        const stampQ = new Date().toLocaleTimeString()
        setMessages(m => [...m, ...writes.map(s => `[${stampQ}] ⊕ queued — ${stmtLabel(s)} (not sent yet; press Commit)`)])
        setBottomTab('messages')
        toast(`${writes.length} statement${writes.length === 1 ? '' : 's'} queued — press Commit`, { icon: '⊕' })
      }
      if (!reads.length) return
      list = reads   // run the SELECTs normally below
    }

    setRunning(true)
    setMessages([])
    const out: ResultSet[] = []
    const logs: string[] = []
    const stamp = () => new Date().toLocaleTimeString()

    for (const sql of list) {
      const r = await runOne(sql)
      out.push(r)
      if (r.error) {
        logs.push(`[${stamp()}] ✖ ${r.label} — ${r.error}`)
        setMessages([...logs])
        setResults([...out]); setResIdx(out.length - 1)
        setHistory(h => [{ sql, at: Date.now(), ok: false, ms: r.elapsed }, ...h].slice(0, 200))
        setBottomTab('messages')
        setRunning(false)
        return   // stop the script at the first error, like Toad's default
      }
      logs.push(r.cols.length
        ? `[${stamp()}] ✔ ${r.label} — ${r.rows.length.toLocaleString()} row${r.rows.length === 1 ? '' : 's'} in ${ms(r.elapsed)}`
        : `[${stamp()}] ✔ ${r.label} — ${r.rowCount ?? 0} row${r.rowCount === 1 ? '' : 's'} affected in ${ms(r.elapsed)}`)
      setHistory(h => [{ sql, at: Date.now(), ok: true, rows: r.cols.length ? r.rows.length : r.rowCount, ms: r.elapsed }, ...h].slice(0, 200))
    }

    setMessages(logs)
    setResults(out)
    // show the last statement that produced a grid, else the last one
    const lastGrid = [...out].reverse().find(r => r.cols.length)
    setResIdx(lastGrid ? out.indexOf(lastGrid) : out.length - 1)
    setBottomTab(lastGrid ? 'result' : 'messages')
    setRunning(false)
  }, [app, active?.sql, curStmtSql, runOne, running, autoCommit, paramVals])

  runRef.current = run

  // ── Commit / Rollback / Preview the queued writes ───────────────────────
  const sendBatch = useCallback(async (dryRun: boolean) => {
    if (!app || !pending.length || running) return
    setRunning(true)
    const t0 = performance.now()
    const stamp = () => new Date().toLocaleTimeString()
    try {
      const res = await execBatch(app, pending, dryRun)
      const body: any = res?.data ?? res
      const list: any[] = body?.results ?? []
      const logs: string[] = []
      const grids: ResultSet[] = []

      list.forEach((r, i) => {
        const sql = pending[i]?.sql ?? ''
        if (r.ok === false) { logs.push(`[${stamp()}] ✖ ${stmtLabel(sql)} — ${r.error}`); return }
        logs.push(`[${stamp()}] ${dryRun ? '◌' : '✔'} ${r.command} — ${r.rowCount ?? 0} row${r.rowCount === 1 ? '' : 's'}`)
        if (r.cols?.length) grids.push({ cols: r.cols, rows: r.rows ?? [], elapsed: 0, label: r.command, sql })
      })

      if (body?.status === false) {
        const at = typeof body.failedAt === 'number' ? body.failedAt + 1 : '?'
        logs.push(`[${stamp()}] ⟲ ROLLED BACK — statement ${at} failed, nothing was changed`)
        toast.error(`Rolled back — statement ${at} failed`)
      } else if (dryRun) {
        logs.push(`[${stamp()}] ⟲ PREVIEW — rolled back, nothing was changed (${ms(performance.now() - t0)})`)
        toast('Preview only — rolled back', { icon: '◌' })
      } else {
        logs.push(`[${stamp()}] ✔ COMMIT — ${pending.length} statement${pending.length === 1 ? '' : 's'} committed (${ms(performance.now() - t0)})`)
        toast.success(`Committed ${pending.length} statement${pending.length === 1 ? '' : 's'}`)
        setPending([])
      }

      setMessages(logs)
      setHistory(h => [
        ...pending.map(p => ({ sql: p.sql, at: Date.now(), ok: body?.status !== false && !dryRun, ms: 0 })),
        ...h,
      ].slice(0, 200))
      if (grids.length) { setResults(grids); setResIdx(grids.length - 1); setBottomTab('result') }
      else setBottomTab('messages')
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Request failed'
      setMessages([`[${stamp()}] ✖ ${msg}`])
      setBottomTab('messages')
      toast.error(msg)
    } finally {
      setRunning(false)
    }
  }, [app, pending, running])

  // Leaving with uncommitted work is almost always a mistake
  useEffect(() => {
    if (!pending.length) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [pending.length])

  // Keyboard: Ctrl/Cmd+Enter = statement · Ctrl/Cmd+Shift+Enter = whole script · F5 = statement
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (e.key === 'F5' || (mod && e.key === 'Enter')) {
        e.preventDefault()
        runRef.current(e.shiftKey ? 'script' : 'stmt')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onMount = (editor: any, monaco: any) => {
    edRef.current = editor
    monacoRef.current = monaco
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current('stmt'))
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => runRef.current('script'))
    editor.addCommand(monaco.KeyCode.F5, () => runRef.current('stmt'))
  }

  // Table / column names as Monaco completions
  useEffect(() => {
    const monaco = monacoRef.current
    if (!monaco || !tables.length) return
    const prov = monaco.languages.registerCompletionItemProvider('sql', {
      provideCompletionItems: () => {
        const items = tables.map(t => ({
          label: t.name,
          kind: monaco.languages.CompletionItemKind.Struct,
          insertText: t.name,
          detail: t.type === 'VIEW' ? 'view' : 'table',
        }))
        for (const [tbl, cs] of Object.entries(colsOf)) {
          for (const c of cs) items.push({
            label: c.name,
            kind: monaco.languages.CompletionItemKind.Field,
            insertText: c.name,
            detail: `${tbl}.${c.type}`,
          })
        }
        return { suggestions: items }
      },
    })
    return () => prov.dispose()
  }, [tables, colsOf])

  const cur = results[resIdx]

  const exportCsv = () => {
    if (!cur?.cols.length) return
    const blob = new Blob(['﻿' + rowsToCsv(cur.cols, cur.rows)], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `query_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }

  // ── styles ──
  const btn = (primary = false, danger = false): React.CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 7,
    border: `1px solid ${primary ? TC : danger ? '#fca5a5' : BORDER}`,
    background: primary ? TC : '#fff', color: primary ? '#fff' : danger ? '#dc2626' : '#374151',
    fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit',sans-serif", whiteSpace: 'nowrap',
  })
  const bottomTabBtn = (on: boolean): React.CSSProperties => ({
    padding: '6px 14px', border: 'none', borderBottom: `2px solid ${on ? TC : 'transparent'}`,
    background: 'transparent', color: on ? TC : '#6b7280', fontSize: 12.5, fontWeight: on ? 700 : 500,
    cursor: 'pointer', fontFamily: "'Outfit',sans-serif",
  })

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, background: '#f0f2f7', fontFamily: "'Outfit',sans-serif" }}>

      {/* ── Schema sidebar ─────────────────────────────────────────────── */}
      <aside style={{ width: sideW, flexShrink: 0, background: '#fff', borderRight: `1px solid ${BORDER}`, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{ padding: '10px 12px 8px', borderBottom: `1px solid ${BORDER}` }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.07em' }}>Schema</span>
            <button onClick={() => { setColsOf({}); loadTables() }} title="Reload"
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#9ca3af', fontSize: 14, padding: 0 }}>↻</button>
          </div>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter tables…"
            style={{ width: '100%', padding: '6px 9px', border: `1px solid ${BORDER}`, borderRadius: 6, fontSize: 12.5, outline: 'none', fontFamily: "'Outfit',sans-serif", background: '#fff', color: '#111' }} />
        </div>
        <div style={{ flex: 1, overflow: 'auto', minHeight: 0, padding: '4px 0' }}>
          {loadingSchema && <div style={{ padding: 14, fontSize: 12, color: '#9ca3af' }}>Loading…</div>}
          {schemaErr && !loadingSchema && <div style={{ padding: 14, fontSize: 12, color: '#dc2626' }}>{schemaErr}</div>}
          {!loadingSchema && !schemaErr && !shownTables.length && (
            <div style={{ padding: 14, fontSize: 12, color: '#9ca3af' }}>{tables.length ? 'No match' : 'No tables'}</div>
          )}
          {shownTables.map(t => {
            const open = openTbl === t.name
            const cs = colsOf[t.name]
            return (
              <div key={t.name}>
                <div onClick={() => toggleTable(t.name)}
                  onDoubleClick={() => insertAtCursor(t.name)}
                  title={`${t.name} — click to expand, double-click to insert`}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', cursor: 'pointer', fontSize: 12.5, color: '#1f2937', background: open ? '#f3f6ff' : 'transparent' }}
                  onMouseEnter={e => { if (!open) e.currentTarget.style.background = '#f8fafc' }}
                  onMouseLeave={e => { if (!open) e.currentTarget.style.background = 'transparent' }}>
                  <span style={{ width: 9, color: '#9ca3af', fontSize: 9, flexShrink: 0 }}>{open ? '▾' : '▸'}</span>
                  <span style={{ color: t.type === 'VIEW' ? '#7c3aed' : '#0b5ea8', fontSize: 11, flexShrink: 0 }}>{t.type === 'VIEW' ? '◳' : '▦'}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{t.name}</span>
                  <span onClick={e => { e.stopPropagation(); selectFrom(t.name) }} title="SELECT * FROM this table"
                    style={{ color: TC, fontSize: 11, fontWeight: 700, padding: '0 3px', flexShrink: 0, opacity: .75 }}>▶</span>
                </div>
                {open && (
                  <div style={{ padding: '2px 0 6px 26px', background: '#fbfcfe' }}>
                    {!cs && <div style={{ fontSize: 11.5, color: '#9ca3af', padding: '2px 8px' }}>Loading…</div>}
                    {cs && !cs.length && <div style={{ fontSize: 11.5, color: '#9ca3af', padding: '2px 8px' }}>No columns</div>}
                    {cs?.map(c => (
                      <div key={c.name} onDoubleClick={() => insertAtCursor(c.name)}
                        title={`${c.name} ${c.type}${c.len ? `(${c.len})` : ''}${c.nullable === 'NO' ? ' NOT NULL' : ''} — double-click to insert`}
                        style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px', fontSize: 11.5, cursor: 'pointer', borderRadius: 4 }}
                        onMouseEnter={e => e.currentTarget.style.background = '#eef2fb'}
                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#374151' }}>{c.name}</span>
                        <span style={{ color: '#9ca3af', fontSize: 10.5, flexShrink: 0 }}>{c.type}{c.len ? `(${c.len})` : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <div style={{ padding: '6px 12px', borderTop: `1px solid ${BORDER}`, fontSize: 11, color: '#9ca3af' }}>
          {tables.length} object{tables.length === 1 ? '' : 's'}
        </div>
      </aside>

      {/* sidebar resize handle */}
      <div onMouseDown={e => { dragW.current = { x: e.clientX, w: sideW } }}
        style={{ width: 5, cursor: 'col-resize', background: 'transparent', flexShrink: 0 }} />

      {/* ── Main ───────────────────────────────────────────────────────── */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>

        {/* Toolbar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#fff', borderBottom: `1px solid ${BORDER}`, flexWrap: 'wrap' }}>
          <button onClick={() => run('stmt')} disabled={running} style={{ ...btn(true), opacity: running ? .6 : 1 }}
            title="Run the statement at the cursor (or the selection) — Ctrl+Enter / F5">
            {running ? '◷' : '▶'} Run
          </button>
          <button onClick={() => run('script')} disabled={running} style={{ ...btn(), opacity: running ? .6 : 1 }}
            title="Run every statement in this tab — Ctrl+Shift+Enter">
            ▶▶ Run Script
          </button>
          <span style={{ width: 1, height: 20, background: BORDER }} />

          {/* Transaction mode */}
          <label title={autoCommit
            ? 'Auto-commit ON — every INSERT / UPDATE / DELETE is written immediately and cannot be undone'
            : 'Manual commit — writes are queued until you press Commit'}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 7,
              border: `1px solid ${autoCommit ? '#fca5a5' : BORDER}`, background: autoCommit ? '#fff5f5' : '#fff', cursor: 'pointer' }}>
            <input type="checkbox" checked={autoCommit}
              onChange={e => {
                if (!e.target.checked) { setAutoCommit(false); return }
                if (pending.length) { toast.error('Commit or roll back the queued statements first'); return }
                setAutoCommit(true)
              }}
              style={{ cursor: 'pointer', margin: 0 }} />
            <span style={{ fontSize: 12.5, fontWeight: 600, color: autoCommit ? '#b91c1c' : '#374151' }}>
              {autoCommit ? 'Auto-commit' : 'Manual commit'}
            </span>
          </label>

          {!autoCommit && pending.length > 0 && (
            <>
              <span style={{ padding: '4px 10px', borderRadius: 11, background: '#fef3c7', border: '1px solid #fcd34d',
                color: '#92400e', fontSize: 12, fontWeight: 700 }}>
                {pending.length} pending
              </span>
              <button onClick={() => sendBatch(true)} disabled={running} style={btn()}
                title="Run the queued statements in a transaction and roll back — shows what they would do">
                ◌ Preview
              </button>
              <button onClick={() => sendBatch(false)} disabled={running}
                style={{ ...btn(), borderColor: '#86efac', background: '#f0fdf4', color: '#15803d' }}
                title="Run every queued statement in one transaction and keep the result">
                ✔ Commit
              </button>
              <button onClick={() => { setPending([]); toast('Queue discarded', { icon: '⟲' }) }} disabled={running}
                style={btn(false, true)} title="Throw the queued statements away — nothing was sent to the database">
                ⟲ Rollback
              </button>
            </>
          )}

          <span style={{ width: 1, height: 20, background: BORDER }} />
          <button onClick={() => setSql(prettySql(active?.sql ?? ''))} style={btn()} title="Tidy the SQL in this tab">⌁ Format</button>
          <button onClick={() => { setSql(''); edRef.current?.focus() }} style={btn()} title="Clear this tab">✕ Clear</button>
          <span style={{ flex: 1 }} />
          {(cur?.cols.length ?? 0) > 0 && (
            <button onClick={exportCsv} style={btn()} title="Download the grid as CSV">⤓ CSV</button>
          )}
          <span style={{ fontSize: 11.5, color: '#9ca3af' }}>{app}</span>
        </div>

        {/* Query tabs */}
        <div style={{ display: 'flex', alignItems: 'stretch', background: '#eef1f7', borderBottom: `1px solid ${BORDER}`, overflowX: 'auto' }}>
          {tabs.map(t => {
            const on = t.id === active?.id
            return (
              <div key={t.id} onClick={() => setActiveId(t.id)}
                onDoubleClick={() => {
                  const n = prompt('Tab name', t.name)
                  if (n && n.trim()) setTabs(ts => ts.map(x => x.id === t.id ? { ...x, name: n.trim() } : x))
                }}
                style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '7px 10px 7px 13px', cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap',
                  background: on ? '#fff' : 'transparent', color: on ? '#0d1a3a' : '#6b7280', fontWeight: on ? 600 : 500,
                  borderRight: `1px solid ${BORDER}`, borderBottom: on ? '2px solid #fff' : 'none', marginBottom: on ? -1 : 0 }}>
                <span>{t.name}</span>
                <span onClick={e => { e.stopPropagation(); closeTab(t.id) }} title="Close"
                  style={{ color: '#9ca3af', fontSize: 13, lineHeight: 1, padding: '0 2px' }}>×</span>
              </div>
            )
          })}
          <button onClick={addTab} title="New query tab"
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#6b7280', fontSize: 16, padding: '0 14px' }}>+</button>
        </div>

        {/* Editor */}
        <div style={{ height: editorH, flexShrink: 0, background: '#fff', minHeight: 0 }}>
          <MonacoEditor
            height="100%"
            language="sql"
            theme="vs"
            value={active?.sql ?? ''}
            onChange={(v?: string) => setSql(v ?? '')}
            onMount={onMount}
            options={{
              fontSize: 13,
              fontFamily: "'JetBrains Mono','Consolas',monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              renderLineHighlight: 'line',
              automaticLayout: true,
              tabSize: 2,
              wordWrap: 'on',
              suggestOnTriggerCharacters: true,
              padding: { top: 8, bottom: 8 },
            }}
          />
        </div>

        {/* Params bar */}
        {neededParams.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', background: '#fffbeb', borderTop: '1px solid #fde68a', borderBottom: '1px solid #fde68a', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#92400e', textTransform: 'uppercase', letterSpacing: '.05em' }}>Params</span>
            {neededParams.map(p => (
              <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                <span style={{ color: '#92400e', fontFamily: "'JetBrains Mono',monospace" }}>:{p}</span>
                <input value={paramVals[p] ?? ''} onChange={e => setParamVals(v => ({ ...v, [p]: e.target.value }))}
                  style={{ width: 130, padding: '3px 7px', border: '1px solid #fcd34d', borderRadius: 5, fontSize: 12, outline: 'none', background: '#fff', color: '#111' }} />
              </label>
            ))}
          </div>
        )}

        {/* Split handle */}
        <div onMouseDown={e => { dragH.current = { y: e.clientY, h: editorH } }}
          style={{ height: 6, cursor: 'row-resize', background: '#e9edf5', borderTop: `1px solid ${BORDER}`, borderBottom: `1px solid ${BORDER}`, flexShrink: 0 }} />

        {/* Bottom panel */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}>
          <div style={{ display: 'flex', alignItems: 'center', borderBottom: `1px solid ${BORDER}`, paddingRight: 12 }}>
            <button onClick={() => setBottomTab('result')}   style={bottomTabBtn(bottomTab === 'result')}>Results</button>
            <button onClick={() => setBottomTab('messages')} style={bottomTabBtn(bottomTab === 'messages')}>
              Messages{messages.length ? ` (${messages.length})` : ''}
            </button>
            <button onClick={() => setBottomTab('history')}  style={bottomTabBtn(bottomTab === 'history')}>History</button>
            {pending.length > 0 && (
              <button onClick={() => setBottomTab('pending')} style={bottomTabBtn(bottomTab === 'pending')}>
                Pending ({pending.length})
              </button>
            )}

            {/* one chip per statement when a script produced several results */}
            {bottomTab === 'result' && results.length > 1 && (
              <div style={{ display: 'flex', gap: 5, marginLeft: 14, overflowX: 'auto' }}>
                {results.map((r, i) => (
                  <button key={i} onClick={() => setResIdx(i)}
                    style={{ padding: '2px 9px', borderRadius: 11, border: `1px solid ${i === resIdx ? TC : BORDER}`,
                      background: i === resIdx ? '#eff6ff' : '#fff', color: r.error ? '#dc2626' : i === resIdx ? TC : '#6b7280',
                      fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: "'Outfit',sans-serif" }}>
                    {i + 1}. {r.label}
                  </button>
                ))}
              </div>
            )}
            <span style={{ flex: 1 }} />
            {bottomTab === 'result' && cur && !cur.error && (
              <span style={{ fontSize: 11.5, color: '#6b7280' }}>
                {cur.cols.length
                  ? `${cur.rows.length.toLocaleString()} row${cur.rows.length === 1 ? '' : 's'}`
                  : `${cur.rowCount ?? 0} affected`} · {ms(cur.elapsed)}
              </span>
            )}
            {bottomTab === 'history' && history.length > 0 && (
              <button onClick={() => setHistory([])} style={{ ...btn(false, true), padding: '3px 9px', fontSize: 11.5 }}>Clear</button>
            )}
          </div>

          <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
            {bottomTab === 'result' && (
              cur?.error ? (
                <div style={{ padding: 16 }}>
                  <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '12px 14px' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: '#b91c1c', marginBottom: 5 }}>{cur.label} failed</div>
                    <div style={{ fontSize: 12.5, color: '#7f1d1d', fontFamily: "'JetBrains Mono',monospace", whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{cur.error}</div>
                  </div>
                </div>
              ) : cur && !cur.cols.length ? (
                <div style={{ padding: 20, fontSize: 13, color: '#374151' }}>
                  <b style={{ color: '#059669' }}>✔ {cur.label}</b> — {cur.rowCount ?? 0} row{cur.rowCount === 1 ? '' : 's'} affected in {ms(cur.elapsed)}
                </div>
              ) : (
                <ResultGrid cols={cur?.cols ?? []} rows={cur?.rows ?? []} empty={cur ? 'Query returned no rows' : 'Run a query to see results'} />
              )
            )}

            {bottomTab === 'messages' && (
              <div style={{ height: '100%', overflow: 'auto', padding: '10px 14px', fontSize: 12.5, fontFamily: "'JetBrains Mono','Consolas',monospace", lineHeight: 1.75 }}>
                {!messages.length && <span style={{ color: '#9ca3af', fontFamily: "'Outfit',sans-serif" }}>No messages yet</span>}
                {messages.map((m, i) => (
                  <div key={i} style={{ color: m.includes('✖') ? '#b91c1c' : '#374151', whiteSpace: 'pre-wrap' }}>{m}</div>
                ))}
              </div>
            )}

            {bottomTab === 'pending' && (
              <div style={{ height: '100%', overflow: 'auto' }}>
                <div style={{ padding: '9px 14px', background: '#fffbeb', borderBottom: '1px solid #fde68a', fontSize: 12.5, color: '#92400e' }}>
                  Not sent to the database yet. <b>Commit</b> runs them all in one transaction · <b>Rollback</b> discards them.
                </div>
                {pending.map((p, i) => (
                  <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 14px', borderBottom: '1px solid #f1f3f7' }}>
                    <span style={{ color: '#9ca3af', fontSize: 11, width: 18, flexShrink: 0, textAlign: 'right' }}>{i + 1}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontFamily: "'JetBrains Mono',monospace", color: '#374151', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {p.sql}
                    </span>
                    <button onClick={() => setPending(ps => ps.filter((_, k) => k !== i))} title="Remove from the queue"
                      style={{ border: '1px solid #fca5a5', borderRadius: 4, background: '#fff5f5', color: '#dc2626', fontSize: 12, cursor: 'pointer', padding: '1px 7px', flexShrink: 0 }}>✕</button>
                  </div>
                ))}
              </div>
            )}

            {bottomTab === 'history' && (
              <div style={{ height: '100%', overflow: 'auto' }}>
                {!history.length && <div style={{ padding: 20, fontSize: 13, color: '#9ca3af' }}>Nothing run yet</div>}
                {history.map((h, i) => (
                  <div key={i}
                    onDoubleClick={() => { setSql(h.sql); setBottomTab('result'); edRef.current?.focus() }}
                    title="Double-click to load into the editor"
                    style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 14px', borderBottom: '1px solid #f1f3f7', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                    <span style={{ color: h.ok ? '#059669' : '#dc2626', fontSize: 12, flexShrink: 0, width: 12 }}>{h.ok ? '✔' : '✖'}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontFamily: "'JetBrains Mono',monospace", color: '#374151', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {h.sql.replace(/\s+/g, ' ')}
                    </span>
                    <span style={{ fontSize: 11, color: '#9ca3af', flexShrink: 0 }}>
                      {h.rows !== undefined ? `${h.rows} · ` : ''}{ms(h.ms)} · {new Date(h.at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}