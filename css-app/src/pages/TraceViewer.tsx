// ── Stock Trace / Genealogy viewer ──────────────────────────────────────────
// Output side of the css-dev "Trace" designer. A trace is an ordered list of STAGES (newest → oldest),
// e.g. END PRO GRN → MUL FAB REC → KNIT DC GRN → YARN PO GRN. Every stage owns SQL:
//   searchSql : find documents of this stage            params  :docno :fromdate :todate
//   backSql   : rows of the OLDER stage for a clicked row   params  :link + every column of the clicked row
//   fwdSql    : rows of the NEWER stage for a clicked row   (same params)
// Rows use these column aliases (extra columns are kept and can be used as :params):
//   docno, title, amount, qty, rate, pct (share of the stage, 0-100), tag, link, date, party, note
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppService } from '../services/AppServiceContext'
import { apiInstance } from '../api'

export interface DocField { name: string; caption: string; cat: string; alias?: string; sqlText?: string; srcField?: string; isRef?: boolean }
export interface DocDef { table: string; caption: string; grid: boolean; link: string; fields: DocField[] }

export interface TraceStage {
  key: string; label: string; color?: string
  searchSql?: string; backSql?: string; fwdSql?: string
  table?: string; keyF?: string; paramF?: string; tagF?: string; docs?: DocDef[]; docF?: string; tfields?: string[]; tcaps?: Record<string, string>; fmeta?: Record<string, { cat: string; alias: string; sqlText?: string; srcField?: string; isRef?: boolean }>; dateF?: string; mk?: (docF: string) => string   // first DC table, chosen Trace field, all Trace = true fields
  endText?: string            // shown when the trace cannot go any further from this stage
}
export interface TraceDef {
  title?: string
  backward?: boolean; forward?: boolean; stageMode?: 'dynamic' | 'manual'; script?: string; screens?: string[]
  traceType?: string          // Trace 1 … Trace 5 — screens (forms) with this Trace Type are listed
  accent?: string             // main colour (default green)
  stages: TraceStage[]
  clickOnly?: boolean          // next level loads only when a card is clicked
  levels?: { label?: string; sql: string }[]   // Manual: SQL per tree level (Forward, or the only list)
  levelsBack?: { label?: string; sql: string }[]   // Manual: Backward levels (empty → levels are used)
  background?: string         // page background (CSS value)
}

type Row = Record<string, any>
interface Col { stage: number; rows: Row[]; sel: number | null; label?: string; screen?: string; sig?: string }

const isTrue = (v: any) => v === true || v === 't' || v === 'true' || v === 'T' || v === 1 || v === '1'
const num = (v: any) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isFinite(n) ? n : 0 }
const fmt = (v: any, d = 2) => num(v).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: d })
const pick = (r: Row, k: string) => { const key = Object.keys(r).find(x => x.toLowerCase() === k); return key ? r[key] : undefined }

const DATE_OPTS: [string, string][] = [['any', 'Any date (latest)'], ['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['lmonth', 'Last month'], ['quarter', 'This quarter'], ['lquarter', 'Last quarter'], ['year', 'This year'], ['lyear', 'Last year'], ['custom', 'Custom']]
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function dateRange(mode: string, from: string, to: string): [string, string] {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth()
  switch (mode) {
    case 'today': return [iso(n), iso(n)]
    case 'week': { const s = new Date(n); s.setDate(n.getDate() - ((n.getDay() + 6) % 7)); const e = new Date(s); e.setDate(s.getDate() + 6); return [iso(s), iso(e)] }
    case 'month': return [iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))]
    case 'lmonth': return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))]
    case 'quarter': { const q = Math.floor(m / 3) * 3; return [iso(new Date(y, q, 1)), iso(new Date(y, q + 3, 0))] }
    case 'lquarter': { const q = Math.floor(m / 3) * 3 - 3; return [iso(new Date(y, q, 1)), iso(new Date(y, q + 3, 0))] }
    case 'year': return [`${y}-01-01`, `${y}-12-31`]
    case 'lyear': return [`${y - 1}-01-01`, `${y - 1}-12-31`]
    case 'custom': return [from, to]
    default: return ['', '']
  }
}

// select / FK lookups (value → label) are fetched once per app+SQL and reused
const LK_CACHE = new Map<string, Promise<Map<string, string> | null>>()

// Searchable single-select used for the screen list
function SearchSelect({ options, value, onChange, placeholder, width = 200, accent, busy }: {
  options: { v: string; label: string }[]; value: string; onChange: (v: string) => void
  placeholder: string; width?: number; accent: string; busy?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const cur = options.find(o => o.v === value)
  const box: React.CSSProperties = { boxSizing: 'border-box', height: 28, padding: '0 8px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12, background: '#fff', fontFamily: 'inherit', color: '#0f172a' }
  return (
    <div style={{ position: 'relative', width, flex: 'none' }}>
      <div onClick={() => setOpen(o => !o)} style={{ ...box, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', width: '100%' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: cur ? '#0f172a' : '#64748b' }}>{busy && !options.length ? 'Loading screens…' : (cur?.label || placeholder)}</span>
        <span style={{ fontSize: 9, color: '#64748b' }}>▼</span>
      </div>
      {open && (<>
        <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
        <div style={{ position: 'absolute', top: 32, left: 0, minWidth: '100%', width: 260, maxHeight: 320, overflow: 'auto', background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.18)', zIndex: 41 }}>
          <input autoFocus placeholder="Search screen…" value={q} onChange={e => setQ(e.target.value)} style={{ ...box, width: 'calc(100% - 12px)', margin: 6 }} />
          {options.filter(o => !q || o.label.toLowerCase().includes(q.toLowerCase())).map(o => (
            <div key={o.v} onClick={() => { onChange(o.v); setOpen(false); setQ('') }}
              style={{ padding: '7px 12px', fontSize: 13, fontWeight: o.v === value ? 700 : 500, color: o.v === value ? accent : '#0f172a', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', background: o.v === value ? '#f0fdf4' : '#fff' }}
              onMouseEnter={e => (e.currentTarget.style.background = '#f1f5f9')} onMouseLeave={e => (e.currentTarget.style.background = o.v === value ? '#f0fdf4' : '#fff')}>{o.label}</div>
          ))}
          {!options.length && <div style={{ padding: 12, fontSize: 12, color: '#64748b' }}>No screens</div>}
        </div>
      </>)}
    </div>
  )
}

export default function TraceViewer({ def, name }: { def: TraceDef; name?: string }) {
  const svc = useAppService() as any
  const app = svc?.appName ?? ''
  const themeColor = (() => { try { return getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim() } catch { return '' } })()
  const accent = themeColor || def.accent || '#16a34a'
  const [autoSt, setAutoSt] = useState<TraceStage[]>([])
  const [stLoading, setStLoading] = useState(false)
  // Manual = one SQL per tree level (css-admin → Level SQL). Screen list + Document No work exactly like Dynamic.
  const levelsDef: { label?: string; sql: string }[] = def.stageMode === 'manual' ? ((def as any).levels ?? []).filter((l: any) => l?.sql?.trim()) : []
  const levelsBackDef: { label?: string; sql: string }[] = def.stageMode === 'manual' ? ((def as any).levelsBack ?? []).filter((l: any) => l?.sql?.trim()) : []
  const isManual = levelsDef.length > 0 || levelsBackDef.length > 0
  // Manual: the level list for the chosen direction — Backward has its own list (css-admin → Backward
  // levels); when it is empty the Forward list is used, as before (one list = both directions)
  const levelsFor = (d: 'back' | 'fwd') => d === 'back' ? (levelsBackDef.length ? levelsBackDef : levelsDef) : (levelsDef.length ? levelsDef : levelsBackDef)
  const scriptedMode = isManual || (def.stageMode !== 'manual' && !!def.script?.trim())
  const traceRowsRef = useRef<Row[]>([])
  const stages = (!def.traceType ? (def.stages ?? []) : autoSt).map((x: any, i: number) => ({ ...x, label: x.label || x.form || x.key || `Stage ${i + 1}` }))

  const [typeIdx, setTypeIdx] = useState(-1)
  const [docno, setDocno] = useState('')
  const [rangeMode, setRangeMode] = useState<string>('any')
  const [from, setFrom] = useState(''); const [to, setTo] = useState('')
  const [dir, setDir] = useState<'back' | 'fwd'>(def.backward === false && def.forward !== false ? 'fwd' : 'back')
  const [view, setView] = useState<'tree' | 'list'>('tree')
  // List view: nodes the user folded ("ci-ri" keys); Expand all clears it, Collapse all fills it
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // path chips box open / closed (remembered in this browser)
  const [pathOpen, setPathOpen] = useState<boolean>(() => { try { return localStorage.getItem('css_trace_path_open') !== '0' } catch { return true } })
  const [cols, setCols] = useState<Col[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [searched, setSearched] = useState(false)
  const runId = useRef(0)
  const [docField, setDocField] = useState('')
  const [docOpts, setDocOpts] = useState<{ v: string; label: string; date: string; cards: { alias: string; val: string }[] }[]>([])
  const [ddOpen, setDdOpen] = useState(false)
  const [ddQ, setDdQ] = useState('')
  const [optBusy, setOptBusy] = useState(false)
  const [detail, setDetail] = useState<{ caption: string; grid: boolean; cols: string[]; rows: string[][] }[]>([])
  const [detBusy, setDetBusy] = useState(false)

  // Screens (forms) whose Form Properties → Trace = true and Trace Type = this trace's type
  useEffect(() => {
    if (!def.traceType || !app) return
    let dead = false
    setStLoading(true)
    ;(async () => {
      const out: TraceStage[] = []
      try {
        // screen list comes from the csstrace table (written when a form is saved with Trace = true)
        let list: any[] = []
        const manual = false
        try {
          const rs = await run('SELECT TRIM(screenname) AS screenname, TRIM(screencaption) AS screencaption, TRIM(tracetype) AS tracetype, TRIM(scrtablename) AS scrtablename, TRIM(postname) AS postname, TRIM(traceeffect) AS traceeffect, TRIM(posttablename) AS posttablename FROM csstrace WHERE tracetype = :t ORDER BY 1', { t: def.traceType })
          traceRowsRef.current = rs
          const seen = new Map<string, string>(); rs.forEach(r => { if (r.screenname && !seen.has(String(r.screenname))) seen.set(String(r.screenname), String(r.scrtablename ?? '')) })
          list = Array.from(seen, ([name, tbl]) => ({ name, tbl }))
        } catch { /* table missing → fall back below */ }
        // manual: only the screens picked in css-admin, in that order
        if (!list.length && !manual) list = (await apiInstance.get(`/api/app-users/${app}/forms`)).data?.forms ?? []
        for (const f of list) {
          try {
            const r = (await apiInstance.get(`/api/app-users/${app}/forms/${f.name}`)).data
            const fd = r?.form ?? r?.data ?? r
            if (!fd?.trace || (!manual && !(Array.isArray(fd.traceType) ? fd.traceType : [fd.traceType ?? 'Trace 1']).includes(def.traceType))) continue
            const d = (fd.documents ?? [])[0]; if (!d?.tableName) continue
            const ORD: Record<string, number> = { Number: 0, Date: 1, Param: 2, Card: 3 }
            const names: string[] = (d.fields ?? []).filter((x: any) => x.trace).sort((a: any, b: any) => (ORD[a.traceCategory] ?? 4) - (ORD[b.traceCategory] ?? 4)).map((x: any) => x.name)
            const fmeta: Record<string, any> = {}
            ;(d.fields ?? []).forEach((x: any) => {
              if (!x.trace) return
              // select / FK field: its own list SQL gives value → label (same as the form's dropdown)
              const sq = x.selectMode === 'sql' ? x.sql : (x.listConfig?.type === 'sql' ? x.listConfig?.sql : undefined)
              const sqlText = sq?.sql ? String(sq.sql) : ''
              fmeta[x.name] = { cat: x.traceCategory || '', alias: x.traceAlias || '', sqlText, srcField: sq?.sourceField || '', isRef: x.isReference === true }
            })
            const tcaps: Record<string, string> = {}; (d.fields ?? []).forEach((x: any) => { if (x.trace) tcaps[x.name] = x.caption || x.name })
            const find = (re: RegExp) => names.find(n => re.test(n)) ?? ''
            const catOf = (c: string) => (d.fields ?? []).find((x: any) => x.trace && x.traceCategory === c)?.name ?? ''
            // Trace Category set in the form designer wins: Param → document key, Date → date filter field
            const docF = catOf('Param') || find(/docno|docnum|vouno|vno|grnno|dcno|pono|^no$/i) || names.find(n => !/date/i.test(n)) || names[0] || ''
            const dateF = catOf('Date') || find(/date|dt$/i), qid = (x: string) => '"' + x.replace(/"/g, '') + '"'
            const col = (fl: string, a: string) => fl ? `CAST(${qid(fl)} AS text) AS ${a}` : `'' AS ${a}`
            const num = (fl: string, a: string) => fl ? `${qid(fl)} AS ${a}` : `0 AS ${a}`
            const t = find(/item|name|desc|yarn|fabric/i), qf = find(/qty|quantity|wt|weight/i), rf = find(/rate|price/i), af = find(/amt|amount|value/i), pf = find(/party|supplier|customer|vendor/i)
            // hidden primary key convention: <table>id (yarngrnmas → yarngrnmasid)
            // Document No list table = csstrace.scrtablename (falls back to the screen's first DC table)
            const tblName = String(f.tbl || '').trim() || String(d.tableName)
            const keyGuess = tblName.toLowerCase() + 'id'
            // the primary key is not in the form schema — it is always <table>id (yarngrnmas → yarngrnmasid)
            const keyF = keyGuess
            const paramF = catOf('Param')
            const tagF = (d.fields ?? []).find((x: any) => x.trace && String(x.traceAlias ?? '').toLowerCase() === 'rootlabel')?.name ?? ''
            const mk = (dF: string) => dF ? `SELECT ${col(dF, 'docno')}, ${col(paramF || t || dF, 'title')}, ${col(tagF, 'tag')}, ${col(keyF, 'link')}, ${num(af, 'amount')}, ${num(qf, 'qty')}, ${num(rf, 'rate')}, ${col(dateF, 'date')}, ${col(pf, 'party')} FROM ${qid(tblName)} WHERE (:docno = '' OR CAST(${qid(keyF || dF)} AS text) = :docno)` +
              (dateF ? ` AND (:fromdate = '' OR ${qid(dateF)} >= CAST(:fromdate AS date)) AND (:todate = '' OR ${qid(dateF)} <= CAST(:todate AS date)) ORDER BY ${qid(dateF)} DESC` : '') + ' LIMIT 200' : ''
            const searchSql = mk(docF)
            const lc = (v: any) => String(v ?? '').toLowerCase()
            const docs: DocDef[] = (fd.documents ?? []).map((dd: any, di: number) => {
              const fl = (dd.fields ?? []).filter((x: any) => x.trace).sort((a: any, b: any) => (ORD[a.traceCategory] ?? 4) - (ORD[b.traceCategory] ?? 4)).map((x: any) => {
                const sq = x.selectMode === 'sql' ? x.sql : (x.listConfig?.type === 'sql' ? x.listConfig?.sql : undefined)
                return { name: x.name, alias: x.traceAlias || '', caption: x.caption || x.name, cat: x.traceCategory || '', sqlText: sq?.sql ? String(sq.sql) : '', srcField: sq?.sourceField || '', isRef: x.isReference === true }
              })
              // grid ↔ header match: grid column that holds the header key (<header table>id / header doc id)
              const cands = [keyGuess]
              const link = di === 0 ? '' : ((dd.fields ?? []).find((x: any) => cands.includes(lc(x.name)))?.name ?? keyGuess)
              return { table: di === 0 ? tblName : dd.tableName, caption: dd.caption || dd.name || dd.tableName, grid: di > 0 || !!dd.asGrid, link, fields: fl }
            }).filter((x: DocDef, i: number, arr: DocDef[]) => x.table && x.fields.length && arr.findIndex(y => y.table === x.table && y.grid === x.grid) === i)
            out.push({ key: fd.name ?? f.name, label: fd.caption || fd.name || f.name, searchSql, mk, table: tblName, keyF, paramF, tagF, docF, dateF, tfields: names, tcaps, fmeta, docs })
          } catch { /* skip form */ }
        }
      } catch { /* ignore */ }
      // manual stages: keep the admin's order / label / colour / end text, and use the typed SQL instead of the generated one
      const fin = out
      if (!dead) { setAutoSt(fin); setStLoading(false) }
    })()
    return () => { dead = true }
    // eslint-disable-next-line
  }, [def.traceType, app])

  // Document No list = records of the selected screen's first DC table, from the Trace = true field
  useEffect(() => {
    const st = stages[typeIdx]
    setDocno(''); setDocOpts([])
    if (!st?.table) { setDocField(''); return }
    setDocField(st.tfields?.find((f: string) => st.fmeta?.[f]?.cat === 'Number') || st.docF || st.tfields?.[0] || '')
    // eslint-disable-next-line
  }, [typeIdx, autoSt])
  useEffect(() => {
    const st = stages[typeIdx]
    if (!st?.table || !docField) { setDocOpts([]); return }
    let dead = false
    setOptBusy(true)
    const qn = (x: string) => '"' + x.replace(/"/g, '') + '"'
    const dF = st.dateF && st.dateF !== docField ? st.dateF : ''
    const dr = dateRange(rangeMode, from, to)
    const all = Array.from(new Set([docField, ...(st.tfields ?? [])])).filter(x => x !== dF && st.fmeta?.[x]?.cat !== 'Card')
    // FK / select fields: join the source table and show its display column instead of the raw id
    const disp = (x: string) => `CAST(m.${qn(x)} AS text)`
    const sel = [`CAST(m.${qn(st.keyF || docField)} AS text) AS rv`, ...all.map((x, i) => `${disp(x)} AS c${i}`), dF ? `CAST(m.${qn(dF)} AS text) AS dt` : `'' AS dt`].join(', ')
    const lookups: Record<string, Map<string, string>> = {}
    const loadLookups = async () => {
      for (const x of all) {
        const m = st.fmeta?.[x]; if (!m?.sqlText) continue
        const mp = await getLk(m.sqlText, m.srcField, m.isRef)
        if (mp) lookups[x] = mp
      }
    }
    loadLookups().then(() => run(`SELECT DISTINCT ${sel} FROM ${qn(st.table)} m WHERE m.${qn(docField)} IS NOT NULL${dF && dr[0] ? ` AND m.${qn(dF)} >= CAST(:fromdate AS date)` : ''}${dF && dr[1] ? ` AND m.${qn(dF)} <= CAST(:todate AS date)` : ''} ORDER BY ${dF ? 'dt DESC, ' : ''}rv DESC LIMIT 2000`, { fromdate: dr[0], todate: dr[1] })
      .then(rows => { if (!dead) setDocOpts(rows.map(r => {
        const dt = String(r.dt ?? '').slice(0, 10).split('-')
        const has = (x: any) => x !== null && x !== undefined && x !== ''
        const main = all.map((x, i) => ({ x, val: lookups[x]?.get(String(r['c' + i])) ?? r['c' + i] })).filter(o => has(o.val) && st.fmeta?.[o.x]?.cat !== 'Card')
        const cards = all.map((x, i) => ({ x, val: r['c' + i] })).filter(o => has(o.val) && st.fmeta?.[o.x]?.cat === 'Card')
          .map(o => ({ alias: st.fmeta?.[o.x]?.alias || st.tcaps?.[o.x] || o.x, val: String(o.val) }))
        return { v: String(r.rv ?? ''), label: main.map(o => o.val).join('  ·  '), date: dt.length === 3 ? `${dt[2]}/${dt[1]}/${dt[0]}` : '', cards }
      }).filter(o => o.v)) }))
      .catch(e => { if (!dead) setErr(e?.response?.data?.error?.errMessage || e?.message || 'Failed to load document list') })
      .finally(() => { if (!dead) setOptBusy(false) })
    return () => { dead = true }
    // eslint-disable-next-line
  }, [typeIdx, docField, autoSt, rangeMode, from, to])

  // Selected document → its record: header (first DC) trace fields + every grid DC that matches the header key
  useEffect(() => {
    const st = stages[typeIdx]
    if (scriptedMode || typeIdx < 0 || !st?.docs?.length || !docno) { setDetail([]); return }
    let dead = false
    setDetBusy(true)
    const qn = (x: string) => '"' + x.replace(/"/g, '') + '"'
    ;(async () => {
      const out: { caption: string; grid: boolean; cols: string[]; rows: string[][] }[] = []
      for (const dc of (st.docs ?? []) as DocDef[]) {
        try {
          const where = !dc.grid ? (st.keyF || st.docF || '') : dc.link
          if (!where) continue
          const rs = await run(`SELECT ${dc.fields.map((f, i) => `CAST(${qn(f.name)} AS text) AS c${i}`).join(', ')} FROM ${qn(dc.table)} WHERE CAST(${qn(where)} AS text) = :docno LIMIT 500`, { docno })
          const maps: (Map<string, string> | null)[] = []
          for (const f of dc.fields) {
            if (!f.sqlText) { maps.push(null); continue }
            try {
              const lr = await run(f.sqlText, {}); if (!lr.length) { maps.push(null); continue }
              const cs = Object.keys(lr[0]); const sf = (f.srcField || '').toLowerCase()
              const vc = cs.find(c => c.toLowerCase() === sf) ?? cs[0]
              const lcn = f.isRef === false ? vc : (cs.length > 1 ? (cs.find(c => c !== vc) ?? vc) : vc)
              const mp = new Map<string, string>(); lr.forEach(r => mp.set(String(r[vc]), String(r[lcn] ?? r[vc] ?? ''))); maps.push(mp)
            } catch { maps.push(null) }
          }
          out.push({ caption: dc.caption, grid: dc.grid, cols: dc.fields.map(f => f.caption),
            rows: rs.map(r => dc.fields.map((_f, i) => { const raw = r['c' + i]; return raw === null || raw === undefined ? '' : (maps[i]?.get(String(raw)) ?? String(raw)) })) })
        } catch { /* skip DC */ }
      }
      if (!dead) { setDetail(out); setDetBusy(false) }
    })()
    return () => { dead = true }
    // eslint-disable-next-line
  }, [docno, typeIdx, autoSt])

  // ── SQL runner: :name → the clicked row / search box / application variables ──
  const run = async (sql: string, ctx: Record<string, any>): Promise<Row[]> => {
    const q = (sql || '').trim().replace(/;\s*$/, '')
    if (!q) return []
    const names = Array.from(new Set<string>((q.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(x => x.slice(1))))
    const vars = svc?.variables ?? {}
    const params: Record<string, any> = {}
    names.forEach(n => {
      const k = Object.keys(ctx).find(x => x.toLowerCase() === n.toLowerCase())
      params[n] = k !== undefined && ctx[k] !== null && ctx[k] !== undefined ? ctx[k] : (vars[n] ?? '')
    })
    const res = await apiInstance.post(`/api/app-users/${app}/query`, { sql: q, params })
    if (res.data?.status === false) throw new Error(res.data?.error?.errMessage || res.data?.message || 'Query failed')
    return res.data?.rows ?? []
  }

  const getLk = (sqlText: string, srcField?: string, isRef?: boolean) => {
    const key = `${svc?.appName ?? ''}|${sqlText}`
    if (!LK_CACHE.has(key)) {
      LK_CACHE.set(key, (async () => {
        try {
          const rs = await run(sqlText, {}); if (!rs.length) return null
          const cs = Object.keys(rs[0]); const sf = (srcField || '').toLowerCase()
          const vc = cs.find(c => c.toLowerCase() === sf) ?? cs[0]
          const lc = isRef === false ? vc : (cs.length > 1 ? (cs.find(c => c !== vc) ?? vc) : vc)
          const mp = new Map<string, string>(); rs.forEach(r => mp.set(String(r[vc]), String(r[lc] ?? r[vc] ?? ''))); return mp
        } catch { return null }
      })())
    }
    return LK_CACHE.get(key)!
  }

  // follow the first row of every next stage (auto-trace) until the chain ends
  const extend = async (start: Col[], id: number): Promise<Col[]> => {
    let out = start
    const scripted = scriptedMode
    for (let guard = 0; guard < 30; guard++) {
      const last = out[out.length - 1]
      if (!last || last.sel === null) break
      const st = stages[last.stage]
      if (scripted) {
        // Dynamic script → condition SQL. ctx: screen (csstrace rows of this screen), doc (selected record as one object), dir, vars
        const row = last.rows[last.sel]
        const screenKey = last.screen || st?.key || ''
        { const nv = pick(row, 'nextlev'); if (nv !== undefined && nv !== null && !isTrue(nv)) break }
        const trows: Row[] = traceRowsRef.current.filter(r => String(r.screenname).trim() === String(screenKey).trim())
        const link = pick(row, 'link') ?? pick(row, 'docno')
        const record: Row = row; const grids: Record<string, Row[]> = {}
        const doc = { ...row, level: out.length, link, screen: screenKey, table: st?.table ?? '', key: st?.keyF ?? '', record, grids }
        // the script runs once per csstrace row of the screen; its columns are plain variables:
        // screenname, screencaption, tracetype, scrtablename, postname, traceeffect, posttablename  (+ docno, link, screen, doc, dir, vars)
        const docno = pick(row, 'docno')
        const bag: Row[] = []; const seenQ = new Set<string>()
        for (const tr of (trows.length ? trows : [{} as Row])) {
          const V: Record<string, any> = { screenname: '', screencaption: '', tracetype: '', scrtablename: '', postname: '', traceeffect: '', posttablename: '' }
          Object.keys(tr).forEach(k => { V[k.toLowerCase()] = tr[k] })
          let res: any
          if (isManual) { const lv = levelsFor(dir)[out.length - 1]; res = lv ? { sql: lv.sql } : null }
          else try { res = new Function('screen', 'doc', 'dir', 'vars', 'docno', 'link', 'level', ...Object.keys(V), `${def.script}\n`)(trows, doc, dir, svc?.variables ?? {}, docno, link, out.length, ...Object.values(V)) }
          catch (e: any) { setErr('Trace script error: ' + (e?.message || e)); return out }
          const items: any[] = (Array.isArray(res) ? res : [res]).filter(Boolean).map((x: any) => typeof x === 'string' ? { sql: x } : x).filter((x: any) => x?.sql)
          for (const it of items) {
            const prm = { ...record, ...row, ...(it.params ?? {}), ...V, docno, link, dir }   // :dir = 'fwd' | 'back'
            // csstrace rows of one screen repeat the same table → run identical SQL + params only once
            const dk = String(it.sql) + JSON.stringify(prm); if (seenQ.has(dk)) continue; seenQ.add(dk)
            const rs = await run(String(it.sql), prm)
            if (id !== runId.current) return out
            rs.forEach(r => bag.push(r))
          }
        }
        if (!bag.length) break
        // normalise the common column names so the card view works: itemdetail→title, rootlabel→tag, docid→docno, docdate→date, qty×rate→amount
        const norm = bag.map(r0 => {
          const r: Row = { ...r0 }; const g = (k: string) => { const kk = Object.keys(r0).find(x => x.toLowerCase() === k); return kk ? r0[kk] : undefined }
          if (g('title') === undefined && g('itemdetail') !== undefined) r.title = g('itemdetail')
          if (g('tag') === undefined && g('rootlabel') !== undefined) r.tag = g('rootlabel')
          if (g('docno') === undefined && g('docid') !== undefined) r.docno = g('docid')
          if (g('date') === undefined && g('docdate') !== undefined) r.date = g('docdate')
          if (g('amount') === undefined && g('qty') !== undefined) r.amount = num(g('qty')) * num(g('rate'))
          if (g('link') === undefined) r.link = r.docno ?? g('docid')
          return r
        })
        // stop when this level returns the same rows as an earlier level (otherwise the script would loop for ever)
        const sig = norm.map(r => [pick(r, 'yarnstockid'), pick(r, 'docno'), pick(r, 'title'), pick(r, 'qty'), pick(r, 'rate')].join('~')).join('|')
        if (out.some(c => c.sig === sig) || out.length > 12) break
        const tot = norm.reduce((a, r) => a + num(r.amount), 0)
        // % of stage = qty ÷ the SQL's `stageqty` column; without stageqty it falls back to the row's share of the stage total
        norm.forEach(r => {
          const sk = Object.keys(r).find(k => k.toLowerCase() === 'stageqty')
          if (sk && num(r[sk])) r.pct = (num(r.qty) / num(r[sk])) * 100
          else if (r.pct === undefined && tot) r.pct = (num(r.amount) / tot) * 100
        })
        out = [...out, { stage: last.stage, rows: norm, sel: (def as any).clickOnly ? null : 0, label: (isManual && levelsFor(dir)[out.length - 1]?.label) || (Array.from(new Set(norm.map(r => String(r.rootlabel ?? r.tag ?? '')).filter(Boolean))).join(' / ') || 'Result'), screen: '', sig }]
        // nextlev = false → this level ends the trace
        continue
      }
      const nextIdx = dir === 'back' ? last.stage + 1 : last.stage - 1
      const sql = dir === 'back' ? st?.backSql : st?.fwdSql
      if (!st || !sql?.trim() || nextIdx < 0 || nextIdx >= stages.length) break
      const row = last.rows[last.sel]
      const rows = await run(sql, { ...row, link: pick(row, 'link') ?? pick(row, 'docno') })
      if (id !== runId.current) return out
      if (!rows.length) break
      out = [...out, { stage: nextIdx, rows, sel: 0 }]
    }
    return out
  }

  // card data: Param / tag ids → names (field's own list SQL) and qty / rate / amount from the grid DC's Card fields
  const enrich = async (rows: Row[], st: any) => {
    const lookup = async (name?: string) => {
      const m = name ? st.fmeta?.[name] : null
      return m?.sqlText ? getLk(m.sqlText, m.srcField, m.isRef) : null
    }
    const [pm, tm] = await Promise.all([lookup(st.paramF), lookup(st.tagF)])
    // grid aggregation
    const qn = (x: string) => '"' + x.replace(/"/g, '') + '"'
    const grid = (st.docs ?? []).find((g: DocDef) => g.grid && g.fields.some(f => (f.alias || '').toLowerCase() === 'qty') && g.fields.some(f => (f.alias || '').toLowerCase() === 'rate'))
    let agg = new Map<string, { q: number; a: number }>()
    const keys = scriptedMode ? [] : Array.from(new Set(rows.map(r => String(pick(r, 'link') ?? '')).filter(Boolean))).slice(0, 300)
    if (grid && keys.length) {
      const qf = grid.fields.find((f: DocField) => (f.alias || '').toLowerCase() === 'qty')!.name
      const rf = grid.fields.find((f: DocField) => (f.alias || '').toLowerCase() === 'rate')!.name
      try {
        const ar = await run(`SELECT CAST(${qn(grid.link)} AS text) AS k, SUM(COALESCE(${qn(qf)},0)) AS q, SUM(COALESCE(${qn(qf)},0) * COALESCE(${qn(rf)},0)) AS a FROM ${qn(grid.table)} WHERE CAST(${qn(grid.link)} AS text) IN (${keys.map(k => `'${k.replace(/'/g, "''")}'`).join(',')}) GROUP BY 1`, {})
        agg = new Map(ar.map(r => [String(r.k), { q: num(r.q), a: num(r.a) }]))
      } catch { /* optional */ }
    }
    // title = Card field with alias itemDetail (grid DC) — not the Param value
    const titles = new Map<string, string>()
    const tg = (st.docs ?? []).find((g: DocDef) => g.grid && g.fields.some(f => (f.alias || '').toLowerCase() === 'itemdetail'))
    if (tg && keys.length) {
      const tf = tg.fields.find((f: DocField) => (f.alias || '').toLowerCase() === 'itemdetail')!
      try {
        const tr = await run(`SELECT CAST(${qn(tg.link)} AS text) AS k, STRING_AGG(DISTINCT CAST(${qn(tf.name)} AS text), ', ') AS t FROM ${qn(tg.table)} WHERE CAST(${qn(tg.link)} AS text) IN (${keys.map(k => `'${k.replace(/'/g, "''")}'`).join(',')}) GROUP BY 1`, {})
        let lm: Map<string, string> | null = null
        if (tf.sqlText) {
          try {
            const lr = await run(tf.sqlText, {}); if (lr.length) {
              const cs = Object.keys(lr[0]); const sf = (tf.srcField || '').toLowerCase(); const vc = cs.find(c => c.toLowerCase() === sf) ?? cs[0]
              const lc = cs.length > 1 ? (cs.find(c => c !== vc) ?? vc) : vc
              lm = new Map(); lr.forEach(r => lm!.set(String(r[vc]), String(r[lc] ?? r[vc] ?? '')))
            }
          } catch { /* raw */ }
        }
        tr.forEach(r => titles.set(String(r.k), lm ? String(r.t ?? '').split(', ').map(x => lm!.get(x) ?? x).join(', ') : String(r.t ?? '')))
      } catch { /* optional */ }
    }
    rows.forEach(r => {
      const tk = Object.keys(r).find(k => k.toLowerCase() === 'title')
      const tt = titles.get(String(pick(r, 'link') ?? ''))
      if (tk && tt) r[tk] = tt
      else if (tk && pm) r[tk] = pm.get(String(r[tk])) ?? r[tk]
      const gk = Object.keys(r).find(k => k.toLowerCase() === 'tag'); if (gk && tm) r[gk] = tm.get(String(r[gk])) ?? r[gk]
      const a = agg.get(String(pick(r, 'link') ?? ''))
      if (a) { r.qty = a.q; r.amount = a.a; r.rate = a.q ? a.a / a.q : 0 }
    })
  }

  // one card per grid line item (itemDetail / qty / rate Card fields) of the selected document
  const expandLines = async (rows: Row[], st: any): Promise<Row[]> => {
    const grids: DocDef[] = (st.docs ?? []).filter((g: DocDef) => g.grid)
    const al = (g: DocDef, a: string) => g.fields.find(f => (f.alias || '').toLowerCase() === a)
    const g = grids.find(x => al(x, 'itemdetail') && al(x, 'qty') && al(x, 'rate'))
    if (!g) return rows
    const qn = (x: string) => '"' + x.replace(/"/g, '') + '"'
    const tf = al(g, 'itemdetail')!, qf = al(g, 'qty')!, rf = al(g, 'rate')!
    const keys = Array.from(new Set(rows.map(r => String(pick(r, 'link') ?? '')).filter(Boolean)))
    if (!keys.length) return rows
    let lm: Map<string, string> | null = null
    if (tf.sqlText) {
      try {
        const lr = await run(tf.sqlText, {}); if (lr.length) {
          const cs = Object.keys(lr[0]); const sf = (tf.srcField || '').toLowerCase(); const vc = cs.find(c => c.toLowerCase() === sf) ?? cs[0]
          const lc = cs.length > 1 ? (cs.find(c => c !== vc) ?? vc) : vc
          lm = new Map(); lr.forEach(r => lm!.set(String(r[vc]), String(r[lc] ?? r[vc] ?? '')))
        }
      } catch { /* raw */ }
    }
    try {
      const lr = await run(`SELECT CAST(${qn(g.link)} AS text) AS k, CAST(${qn(tf.name)} AS text) AS t, COALESCE(${qn(qf.name)},0) AS q, COALESCE(${qn(rf.name)},0) AS r FROM ${qn(g.table)} WHERE CAST(${qn(g.link)} AS text) IN (${keys.map(k => `'${k.replace(/'/g, "''")}'`).join(',')})`, {})
      if (!lr.length) return rows
      const out: Row[] = []
      rows.forEach(h => {
        const mine = lr.filter(x => String(x.k) === String(pick(h, 'link') ?? ''))
        const total = mine.reduce((a, x) => a + num(x.q) * num(x.r), 0)
        mine.forEach(x => {
          const amt = num(x.q) * num(x.r)
          out.push({ ...h, title: lm ? (lm.get(String(x.t)) ?? x.t) : x.t, qty: num(x.q), rate: num(x.r), amount: amt, pct: total ? (amt / total) * 100 : 0 })
        })
      })
      return out.length ? out : rows
    } catch { return rows }
  }

  const search = async () => {
    const st = stages[typeIdx]
    if (!st) { setErr('Select a screen first'); return }
    const id = ++runId.current
    setBusy(true); setErr(''); setSearched(true)
    try {
      const rows = await run((st.mk && docField ? st.mk(docField) : st.searchSql) || '', { docno: docno.trim(), fromdate: dateRange(rangeMode, from, to)[0], todate: dateRange(rangeMode, from, to)[1] })
      if (id !== runId.current) return
      await enrich(rows, st)
      if (id !== runId.current) return
      const shown = docno.trim() && !scriptedMode ? await expandLines(rows, st) : rows
      if (id !== runId.current) return
      const first: Col[] = shown.length ? [{ stage: typeIdx, rows: shown, sel: 0 }] : []
      setCols(first)
      if (first.length) { const full = await extend(first, id); if (id === runId.current) setCols(full) }
    } catch (e: any) { setErr(e?.response?.data?.error?.errMessage || e?.message || 'Search failed'); setCols([]) }
    finally { if (id === runId.current) setBusy(false) }
  }

  const pickRow = async (ci: number, ri: number) => {
    const id = ++runId.current
    const base = cols.slice(0, ci + 1).map((c, i) => i === ci ? { ...c, sel: ri } : c)
    setCols(base); setBusy(true); setErr('')
    try { const full = await extend(base, id); if (id === runId.current) setCols(full) }
    catch (e: any) { setErr(e?.response?.data?.error?.errMessage || e?.message || 'Trace failed') }
    finally { if (id === runId.current) setBusy(false) }
  }

  const reset = () => { runId.current++; setCols([]); setDocno(''); setSearched(false); setErr(''); setBusy(false) }
  // choosing a Document No shows its card view straight away
  useEffect(() => { if (docno && typeIdx >= 0) search() /* eslint-disable-next-line */ }, [docno])
  // changing direction re-traces the current selection
  useEffect(() => { if (cols.length) search() /* eslint-disable-next-line */ }, [dir])

  // ── derived ──
  // path = the cards actually chosen; a column nobody clicked yet (Click only) is not part of it
  const path = cols.filter(c => c.sel !== null && c.sel !== undefined)
    .map(c => ({ stage: c.label ? { ...stages[c.stage], label: c.label } : stages[c.stage], row: c.rows[c.sel as number] })).filter(p => p.row)
  // a card's tag often repeats its stage label ("Knit Yarn Del: … ◦ Knit Yarn Del") — show it only when it adds something
  const sameText = (a: any, b: any) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
  // script mode: the SEARCHED column is hidden; the Document card sums the first result column instead.
  // Except when the search returned several documents ("— All —"): then that column stays, one card per
  // document, so any of them can be clicked (before, only the first document was ever traced).
  const multiDocs = scriptedMode && (cols[0]?.rows.length ?? 0) > 1
  const v0 = scriptedMode && cols.length > 1 && !multiDocs ? 1 : 0
  const first = cols[v0]
  const total = first ? first.rows.reduce((s, r) => s + num(pick(r, 'amount')), 0) : 0
  const qtyTotal = first ? first.rows.reduce((s, r) => s + num(pick(r, 'qty')), 0) : 0
  const lastCol = cols[cols.length - 1]
  const lastSel = lastCol?.sel !== null && lastCol ? lastCol.rows[lastCol.sel as number] : undefined
  const lastStage = lastCol ? stages[lastCol.stage] : undefined
  // Bottom detail = the card clicked last, wherever it is. With Click only the newest column has
  // nothing selected yet, so the panel used to vanish as soon as a mid-level card was clicked.
  // (columns hidden in script mode — the searched document row, no qty/rate — never fill the panel)
  const focusIdx = (() => { for (let i = cols.length - 1; i >= v0; i--) if (cols[i].sel !== null && cols[i].sel !== undefined && cols[i].rows[cols[i].sel as number]) return i; return -1 })()
  const focusCol = focusIdx >= 0 ? cols[focusIdx] : undefined
  const focusSel = focusCol ? focusCol.rows[focusCol.sel as number] : undefined
  const focusLabel = focusCol ? (focusIdx === 0 ? stages[focusCol.stage]?.label : (focusCol.label ?? stages[focusCol.stage]?.label)) : ''
  const ended = !!lastCol && (() => {
    if (scriptedMode) return lastSel ? !isTrue(pick(lastSel as Row, 'nextlev')) : false
    const nextIdx = dir === 'back' ? lastCol.stage + 1 : lastCol.stage - 1
    const sql = dir === 'back' ? lastStage?.backSql : lastStage?.fwdSql
    return !sql?.trim() || nextIdx < 0 || nextIdx >= stages.length || cols.length === 0 ? true : false
  })()

  // ── connectors ──
  const wrapRef = useRef<HTMLDivElement>(null)
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const docRef = useRef<HTMLDivElement>(null)
  const [lines, setLines] = useState<{ d: string; on: boolean }[]>([])
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || view !== 'tree') { setLines([]); return }
    const wr = wrap.getBoundingClientRect()
    const at = (el: HTMLElement | null, side: 'l' | 'r') => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: (side === 'r' ? r.right : r.left) - wr.left + wrap.scrollLeft, y: r.top + r.height / 2 - wr.top + wrap.scrollTop }
    }
    const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => { const m = (a.x + b.x) / 2; return `M${a.x},${a.y} C${m},${a.y} ${m},${b.y} ${b.x},${b.y}` }
    const out: { d: string; on: boolean }[] = []
    if (cols[v0]) {
      const a = at(docRef.current, 'r')
      cols[v0].rows.forEach((_, ri) => { const b = at(cardRefs.current[`${v0}-${ri}`], 'l'); if (a && b) out.push({ d: curve(a, b), on: cols[v0].sel === ri }) })
    }
    cols.forEach((c, ci) => {
      if (c.sel === null || !cols[ci + 1]) return
      const a = at(cardRefs.current[`${ci}-${c.sel}`], 'r')
      cols[ci + 1].rows.forEach((_, ri) => { const b = at(cardRefs.current[`${ci + 1}-${ri}`], 'l'); if (a && b) out.push({ d: curve(a, b), on: cols[ci + 1].sel === ri }) })
    })
    setLines(out); setSize({ w: wrap.scrollWidth, h: wrap.scrollHeight })
  }, [cols, view, busy])

  const colTitle = (ci: number) => ci === 0 ? 'SEARCHED' : (cols[ci].label ?? stages[cols[ci].stage]?.label ?? '').toUpperCase()

  const input: React.CSSProperties = { boxSizing: 'border-box', height: 28, padding: '0 8px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12, background: '#fff', fontFamily: 'inherit' }
  const btn = (on?: boolean): React.CSSProperties => ({ height: 26, padding: '0 10px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', border: '1px solid #cbd5e1', background: on ? '#f0fdf4' : '#fff', color: on ? accent : '#334155', fontFamily: 'inherit' })

  const Card = ({ ci, ri, r }: { ci: number; ri: number; r: Row }) => {
    const sel = cols[ci].sel === ri
    const title = pick(r, 'title') ?? pick(r, 'docno') ?? ''
    const pct = Math.max(0, Math.min(100, num(pick(r, 'pct'))))
    const tag = pick(r, 'tag')
    const st = stages[cols[ci].stage]
    return (
      <div ref={el => { cardRefs.current[`${ci}-${ri}`] = el }} onClick={() => pickRow(ci, ri)}
        style={{ width: 228, background: sel ? '#f0fdf4' : '#fff', border: `1px solid ${sel ? accent : '#e2e8f0'}`, boxShadow: sel ? `0 0 0 1px ${accent}` : 'none', borderRadius: 8, padding: `8px ${isTrue(pick(r, 'nextlev')) ? 24 : 10}px 8px 10px`, cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 3, position: 'relative', zIndex: 1 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <div title={String(title)} style={{ flex: 1, fontSize: 11.5, fontWeight: 700, color: sel ? accent : '#0f172a', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{String(title)}</div>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap' }}>{num(pick(r, 'amount')) ? fmt(pick(r, 'amount')) : ''}</div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: '#64748b', fontFamily: 'monospace' }}>
          <span>{String(pick(r, 'docno') ?? '')}</span>{pick(r, 'pct') !== undefined && <span>{pct < 1 && pct > 0 ? '<1' : Math.round(pct)}% of stage</span>}
        </div>
        {tag ? <span style={{ alignSelf: 'flex-start', fontSize: 9.5, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: (st?.color || '#2563eb') + '1f', color: st?.color || '#2563eb' }}>◦ {String(tag)}</span> : null}
        {(num(pick(r, 'qty')) || num(pick(r, 'rate'))) ? <div style={{ fontSize: 10, color: '#475569', fontFamily: 'monospace' }}>qty {fmt(pick(r, 'qty'))}{pick(r, 'rate') !== undefined ? <> &nbsp;@ {fmt(pick(r, 'rate'))}</> : null}</div> : null}
        {isTrue(pick(r, 'nextlev')) && <span title="Next level" style={{ position: 'absolute', right: 7, top: '50%', transform: 'translateY(-50%)', fontSize: 20, width: 12, textAlign: 'center', fontWeight: 800, color: sel ? accent : '#64748b', lineHeight: 1 }}>›</span>}
        {pick(r, 'pct') !== undefined && <div style={{ height: 4, background: '#e2e8f0', borderRadius: 3, overflow: 'hidden' }}><div style={{ width: `${pct}%`, minWidth: pct > 0 ? 3 : 0, height: '100%', background: accent }} /></div>}
      </div>
    )
  }

  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 16, background: def.background || `linear-gradient(135deg, color-mix(in srgb, ${accent} 22%, #fff) 0%, color-mix(in srgb, ${accent} 10%, #fff) 50%, color-mix(in srgb, ${accent} 18%, #fff) 100%)`, fontFamily: "'Outfit', sans-serif" }}>
      <style>{'@keyframes css-spin{to{transform:rotate(360deg)}}'}</style>
      {/* header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        {/* title keeps one line; the controls move to the next row when they do not fit beside it
            (before, the title was squeezed into 260px and broke over three lines) */}
        <div style={{ flex: '1 0 auto', minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap' }}>{def.title || name || 'Stock Trace'}</div>
          {first && <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 2, flexWrap: 'wrap' }}>
            {total ? <span style={{ fontSize: 24, fontWeight: 800, color: accent }}>{fmt(total)}</span> : null}
            <span style={{ fontSize: 11, color: '#475569' }}>{multiDocs ? `All documents (${first.rows.length})` : `${String(pick(first.rows[0], 'docno') ?? docno)} · ${first.rows.length} rows`} · {cols.length} stage{cols.length === 1 ? '' : 's'} in path</span>
          </div>}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <SearchSelect accent={accent} busy={stLoading} width={200} placeholder="— Select screen —" value={typeIdx < 0 ? '' : String(typeIdx)} options={stages.map((x, k) => ({ v: String(k), label: x.label }))} onChange={v => setTypeIdx(v === '' ? -1 : Number(v))} />
          <select style={{ ...input, width: 150, flex: 'none', color: '#0f172a' }} value={rangeMode} onChange={e => { setRangeMode(e.target.value); setDocno('') }}>
            {DATE_OPTS.map(([v, l]) => <option key={v} value={v} style={{ color: '#0f172a', background: '#fff' }}>{l}</option>)}
          </select>
          {rangeMode === 'custom' && <><input type="date" title="From" style={{ ...input, width: 128, flex: 'none' }} value={from} onChange={e => setFrom(e.target.value)} /><span style={{ fontSize: 11, color: '#64748b' }}>to</span><input type="date" title="To" style={{ ...input, width: 128, flex: 'none' }} value={to} onChange={e => setTo(e.target.value)} /></>}
          {(stages[typeIdx]?.tfields ?? []).filter((f: string) => stages[typeIdx].fmeta?.[f]?.cat !== 'Card').length > 1 && (
            <select style={{ ...input, width: 140, flex: 'none', color: '#0f172a' }} value={docField} onChange={e => { setDocField(e.target.value); setDocno('') }}>
              {stages[typeIdx].tfields!.filter((f: string) => stages[typeIdx].fmeta?.[f]?.cat !== 'Card').map((f: string) => <option key={f} value={f}>{stages[typeIdx].tcaps?.[f] || f}{stages[typeIdx].fmeta?.[f]?.cat ? ` (${stages[typeIdx].fmeta![f].cat})` : ''}</option>)}
            </select>
          )}
{typeIdx >= 0 && !stages[typeIdx]?.table ? (
            <input style={{ ...input, width: 190, flex: 'none' }} value={docno} placeholder="Document no" onChange={e => setDocno(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') search() }} />
          ) : (
          <div style={{ position: 'relative', width: 220, flex: 'none' }}>
            <div onClick={() => { if (typeIdx >= 0) setDdOpen(o => !o) }} style={{ ...input, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: typeIdx < 0 ? 'not-allowed' : 'pointer', color: '#0f172a', width: '100%', opacity: typeIdx < 0 ? .6 : 1 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{optBusy ? 'Loading…' : (docOpts.find(o => o.v === docno)?.label || '— Document No (all) —')}</span><span style={{ fontSize: 9, color: '#64748b' }}>▼</span>
            </div>
            {ddOpen && (<>
              <div onClick={() => setDdOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
              <div style={{ position: 'absolute', top: 32, left: 0, width: 280, maxHeight: 340, overflow: 'auto', background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.18)', zIndex: 41 }}>
                <input autoFocus placeholder="Search…" value={ddQ} onChange={e => setDdQ(e.target.value)} style={{ ...input, width: 'calc(100% - 12px)', margin: 6 }} />
                <div onClick={() => { setDocno(''); setDdOpen(false) }} style={{ padding: '6px 12px', fontSize: 12, color: '#64748b', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}>— All —</div>
                {docOpts.filter(o => !ddQ || (o.label + ' ' + o.date).toLowerCase().includes(ddQ.toLowerCase())).slice(0, 300).map(o => (
                  <div key={o.v + '|' + o.label + '|' + o.date} onClick={() => { setDocno(o.v); setDdOpen(false); setDdQ('') }}
                    style={{ padding: '7px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: o.v === docno ? '#f0fdf4' : '#fff' }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#f1f5f9')} onMouseLeave={e => (e.currentTarget.style.background = o.v === docno ? '#f0fdf4' : '#fff')}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{o.label}</div>
                      {o.date && <div style={{ fontSize: 12, color: '#64748b' }}>{o.date}</div>}
                    </div>
                    <span style={{ width: 4, height: 16, borderRadius: 2, background: accent, flex: 'none' }} />
                  </div>
                ))}
              </div>
            </>)}
          </div>
          )}
          <button onClick={search} style={{ ...btn(), height: 28, background: '#fff', color: '#0f172a', borderRadius: 6 }}>Search</button>
          {(def.backward !== false || def.forward !== false) && (
            <span style={{ display: 'inline-flex' }}>
              {def.backward !== false && <button onClick={() => setDir('back')} style={{ ...btn(dir === 'back'), borderRadius: def.forward !== false ? '6px 0 0 6px' : 6 }}>◀ Backward</button>}
              {def.forward !== false && <button onClick={() => setDir('fwd')} style={{ ...btn(dir === 'fwd'), borderRadius: def.backward !== false ? '0 6px 6px 0' : 6, borderLeft: def.backward !== false ? 'none' : undefined }}>Forward ▶</button>}
            </span>
          )}
          <span style={{ display: 'inline-flex' }}>
            <button onClick={() => setView('tree')} style={{ ...btn(view === 'tree'), borderRadius: '6px 0 0 6px' }}>Tree</button>
            <button onClick={() => setView('list')} style={{ ...btn(view === 'list'), borderRadius: '0 6px 6px 0', borderLeft: 'none' }}>List</button>
          </span>
          {view === 'list' && cols.length > 0 && <span style={{ display: 'inline-flex', gap: 4 }}>
            <button onClick={() => setCollapsed(new Set())} style={{ ...btn(), borderRadius: 6 }}>Expand all</button>
            <button onClick={() => setCollapsed(new Set(cols.flatMap((c, ci) => c.sel !== null && c.sel !== undefined && cols[ci + 1] ? [`${ci}-${c.sel}`] : [])))} style={{ ...btn(), borderRadius: 6 }}>Collapse all</button>
          </span>}
          <button onClick={reset} style={{ ...btn(), borderRadius: 6 }}>↺ Reset</button>
        </div>
      </div>

      {err && <div style={{ marginTop: 10, padding: '8px 12px', background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 8, fontSize: 12 }}>{err}</div>}

      {/* path chips */}
      {path.length > 0 && (() => {
        const chipOf = (p: typeof path[number], i: number) => (
          <span key={i} style={{ fontSize: 11, padding: '3px 9px', border: '1px solid #cbd5e1', borderRadius: 14, background: '#fff', color: '#334155' }}>
            <span>{p.stage?.label}: </span><b style={{ color: accent }}>{String(pick(p.row, 'docno') ?? '')}</b>
            {pick(p.row, 'tag') && !sameText(pick(p.row, 'tag'), p.stage?.label) ? <span style={{ color: '#2563eb' }}> ◦ {String(pick(p.row, 'tag'))}</span> : null}
          </span>)
        return (
          <div style={{ marginTop: 12, background: 'rgba(255,255,255,.85)', border: '1px solid #e2e8f0', borderRadius: 8, padding: '6px 10px' }}>
            {/* expand / collapse the path; collapsed it shows only where the trace stands now */}
            <div onClick={() => setPathOpen(o => { const n = !o; try { localStorage.setItem('css_trace_path_open', n ? '1' : '0') } catch { /* ignore */ } return n })}
              style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none', minHeight: 24, flexWrap: pathOpen ? 'nowrap' : 'wrap' }}
              title={pathOpen ? 'Collapse the path' : 'Expand the path'}>
              <span style={{ fontSize: 11, color: '#64748b', width: 10 }}>{pathOpen ? '▾' : '▸'}</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#475569', letterSpacing: '.04em' }}>PATH</span>
              <span style={{ fontSize: 10.5, color: '#64748b', background: '#eef1f5', borderRadius: 8, padding: '0 7px' }}>{path.length} step{path.length === 1 ? '' : 's'}</span>
              {!pathOpen && <>{path.length > 1 && <span style={{ fontSize: 11, color: '#94a3b8' }}>…</span>}{chipOf(path[path.length - 1], path.length - 1)}</>}
            </div>
            {pathOpen && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>{path.map(chipOf)}</div>}
          </div>)
      })()}

      {/* canvas */}
      <div style={{ marginTop: 10, background: 'rgba(255,255,255,.9)', border: '1px solid #e2e8f0', borderRadius: 10, minHeight: 200, overflow: 'hidden' }}>
        {busy && !cols.length && <div style={{ padding: 24, display: 'flex', gap: 10, alignItems: 'center', color: '#64748b', fontSize: 13 }}><span style={{ width: 18, height: 18, border: '2.5px solid #dbe3f5', borderTopColor: accent, borderRadius: '50%', animation: 'css-spin .8s linear infinite' }} />Searching…</div>}
        {!busy && !cols.length && <div style={{ padding: 28, textAlign: 'center', color: '#64748b', fontSize: 13 }}>{searched && !err ? 'No documents found' : 'Choose a document type, enter the document no and press Search'}</div>}
        {cols.length > 0 && view === 'tree' && (
          <div ref={wrapRef} style={{ position: 'relative', overflow: 'auto', padding: '16px 20px', display: 'flex', gap: 56, alignItems: 'flex-start', minHeight: 200 }}>
            <svg style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', zIndex: 0 }} width={size.w} height={size.h}>
              {lines.filter(l => !l.on).map((l, i) => <path key={'o' + i} d={l.d} fill="none" stroke="#cbd5e1" strokeWidth={1.5} />)}
              {lines.filter(l => l.on).map((l, i) => <path key={'n' + i} d={l.d} fill="none" stroke={accent} strokeWidth={3} />)}
            </svg>
            <div style={{ alignSelf: 'center', zIndex: 1 }}>
              <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', letterSpacing: '.08em', marginBottom: 6 }}>DOCUMENT</div>
              <div ref={docRef} style={{ width: 150, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px' }}>
                <div style={{ fontSize: 9.5, color: '#64748b', fontFamily: 'monospace' }}>{multiDocs ? 'All documents' : String(pick(cols[0].rows[0], 'docno') ?? docno)}</div>
                {total ? <div style={{ fontSize: 22, fontWeight: 800, color: '#0f172a' }}>{fmt(total)}</div> : null}
                <div style={{ fontSize: 10, color: '#475569' }}>{multiDocs ? `${first.rows.length} documents — click one` : <>{first.rows.length} rows &nbsp; qty {fmt(qtyTotal)}</>}</div>
              </div>
            </div>
            {cols.map((c, ci) => ci < v0 ? null : (
              <div key={ci} style={{ zIndex: 1 }}>
                <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', letterSpacing: '.08em', marginBottom: 6 }}>{colTitle(ci)}{ci === 0 ? <span style={{ marginLeft: 6, background: '#e2e8f0', borderRadius: 8, padding: '0 6px' }}>{c.rows.length}</span> : null}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {c.rows.map((r, ri) => <Card key={ri} ci={ci} ri={ri} r={r} />)}
                </div>
              </div>
            ))}
            {busy && <div style={{ position: 'absolute', right: 14, top: 10, width: 16, height: 16, border: '2.5px solid #dbe3f5', borderTopColor: accent, borderRadius: '50%', animation: 'css-spin .8s linear infinite' }} />}
          </div>
        )}
        {cols.length > 0 && view === 'list' && (
          // List = the trace as an indented, collapsible tree (TBSS style): each node shows the item,
          // its stage + process chips, document, date, qty × rate = value, the cost roll-up against the
          // stock it came from and the end note. An issue DC that has receipts is folded into them
          // ("DC …" line) instead of being a node of its own; a DC with nothing received back stays a node.
          <div style={{ overflow: 'auto', padding: '12px 16px' }}>
            {(() => {
              const render = (ci: number, depth: number, dcRow: Row | null, priorStk: Row | null): React.ReactNode => {
                const c = cols[ci]; if (!c) return null
                return c.rows.map((r, ri) => {
                  const isSel = c.sel === ri
                  const next = isSel ? cols[ci + 1] : undefined
                  const isIss = String(pick(r, 'node') ?? '') === 'iss'
                  // a selected DC with received stock: show the receipts here, carrying "DC …"
                  if (isIss && next && next.rows.length) return <Fragment key={ci + '-' + ri}>{render(ci + 1, depth, r, priorStk)}</Fragment>
                  const key = ci + '-' + ri
                  const hasKids = !!(next && next.rows.length)
                  const canGrow = !hasKids && isTrue(pick(r, 'nextlev'))
                  const open = !collapsed.has(key)
                  const stage = String(pick(r, 'transtype') ?? (ci === 0 ? (stages[c.stage]?.label ?? '') : (c.label ?? stages[c.stage]?.label ?? '')))
                  const tag = pick(r, 'tag')
                  const isRoot = ci === v0
                  const blankNums = scriptedMode && ci === 0 && !num(pick(r, 'qty')) && !num(pick(r, 'amount'))
                  const rate = num(pick(r, 'rate')), pRate = priorStk ? num(pick(priorStk, 'rate')) : 0
                  const showRoll = !isIss && dcRow && priorStk && rate > 0 && pRate > 0 && Math.abs(rate - pRate) > 0.004
                  const chip = (bg: string, fg: string): React.CSSProperties => ({ fontSize: 10.5, fontWeight: 600, padding: '1px 8px', borderRadius: 10, background: bg, color: fg, whiteSpace: 'nowrap' })
                  return (
                    <div key={key} style={depth ? { marginLeft: 10, paddingLeft: 16, borderLeft: '1px dashed #cbd5e1' } : undefined}>
                      <div onClick={() => { if (!isSel || canGrow) pickRow(ci, ri) }}
                        style={{ padding: '8px 10px', margin: '2px 0', borderRadius: 8, cursor: 'pointer', background: isSel ? '#f0fdf4' : 'transparent', border: `1px solid ${isSel ? accent + '55' : 'transparent'}` }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                          <span onClick={e => { if (!hasKids) return; e.stopPropagation(); setCollapsed(s => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n }) }}
                            style={{ width: 12, color: '#64748b', fontSize: 11, cursor: hasKids ? 'pointer' : 'default', flex: 'none' }}>{hasKids ? (open ? '▾' : '▸') : canGrow ? '›' : ''}</span>
                          <span style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>{String(pick(r, 'title') ?? pick(r, 'docno') ?? '')}</span>
                          {stage ? <span style={chip('#eef1f5', '#475569')}>{stage}</span> : null}
                          {tag && !sameText(tag, stage) ? <span style={isRoot ? chip('#dcfce7', '#15803d') : chip('#e0f2fe', '#0369a1')}>{isRoot ? '' : '⚙ '}{String(tag)}</span> : null}
                          <span style={{ fontFamily: 'monospace', fontSize: 12, color: '#475569' }}>{String(pick(r, 'docno') ?? '')}</span>
                          {pick(r, 'date') && !dcRow ? <span style={{ fontSize: 12, color: '#64748b' }}>{String(pick(r, 'date')).slice(0, 10)}</span> : null}
                        </div>
                        {dcRow && !isIss ? <div style={{ marginLeft: 20, marginTop: 4, fontSize: 12, color: '#475569', fontStyle: 'italic' }}>
                          {/* the DC number only when it differs from the document itself (End Pro GRN issues and receives on one document) */}
                          {sameText(pick(dcRow, 'docno'), pick(r, 'docno')) ? null : <>DC {String(pick(dcRow, 'docno') ?? '')} </>}
                          <span style={{ fontStyle: 'normal', marginLeft: 6, color: '#64748b' }}>{String(pick(r, 'date') ?? pick(dcRow, 'date') ?? '').slice(0, 10)}</span></div> : null}
                        {!blankNums && <div style={{ marginLeft: 20, marginTop: 3, fontSize: 12, color: '#334155', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                          <span>qty {fmt(pick(r, 'qty'))}</span><span>rate {rate ? fmt(rate) : '—'}</span><b>= {fmt(pick(r, 'amount'))}</b></div>}
                        {showRoll ? <div style={{ marginLeft: 20, marginTop: 2, fontSize: 11.5, color: '#64748b' }}>
                          {fmt(rate)} = prior stock {fmt(pRate)} + this stage {fmt(rate - pRate)}</div> : null}
                        {pick(r, 'note') ? <div style={{ marginLeft: 20, marginTop: 3, fontSize: 11.5, color: '#b45309', fontStyle: 'italic' }}>⤷ {String(pick(r, 'note'))}</div> : null}
                      </div>
                      {hasKids && open ? render(ci + 1, depth + 1, null, isIss ? priorStk : r) : null}
                    </div>
                  )
                })
              }
              return render(v0, 0, null, null)
            })()}
          </div>
        )}
      </div>

      {/* selected document record: header trace fields + matching grid DCs */}
      {docno && (detBusy || detail.length > 0) && (
        <div style={{ marginTop: 10, background: 'rgba(255,255,255,.92)', border: '1px solid #e2e8f0', borderRadius: 10, padding: '12px 14px' }}>
          {detBusy && !detail.length && <div style={{ fontSize: 12, color: '#64748b' }}>Loading record…</div>}
          {detail.map((dc, di) => (
            <div key={di} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', letterSpacing: '.08em', marginBottom: 6 }}>{dc.caption.toUpperCase()}{dc.grid ? ` · ${dc.rows.length} rows` : ''}</div>
              {!dc.grid ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))', gap: '8px 16px' }}>
                  {dc.cols.map((c, i) => <div key={i}><div style={{ fontSize: 10, color: '#94a3b8' }}>{c}</div><div style={{ fontSize: 13, fontWeight: 600, color: '#0f172a' }}>{dc.rows[0]?.[i] || '—'}</div></div>)}
                </div>
              ) : (
                <div style={{ overflow: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead><tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}>{dc.cols.map((c, i) => <th key={i} style={{ padding: '6px 10px', fontWeight: 700, borderBottom: '1px solid #e2e8f0' }}>{c}</th>)}</tr></thead>
                    <tbody>{dc.rows.map((r, ri) => <tr key={ri} style={{ borderBottom: '1px solid #f1f5f9' }}>{r.map((v, i) => <td key={i} style={{ padding: '5px 10px' }}>{v}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* selected row detail */}
      {focusSel && (
        <div style={{ marginTop: 10, background: 'rgba(255,255,255,.92)', border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', fontSize: 12, color: '#0f172a' }}>
          <div style={{ fontWeight: 700 }}>{String(pick(focusSel, 'title') ?? pick(focusSel, 'docno') ?? '')}
            {focusLabel ? <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 600, padding: '1px 8px', borderRadius: 10, background: '#e2e8f0', color: '#475569' }}>{focusLabel}</span> : null}
            {pick(focusSel, 'tag') && !sameText(pick(focusSel, 'tag'), focusLabel) ? <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, padding: '1px 8px', borderRadius: 10, background: '#dcfce7', color: '#15803d' }}>{String(pick(focusSel, 'tag'))}</span> : null}
            <span style={{ marginLeft: 8, fontFamily: 'monospace', fontWeight: 500, color: '#475569' }}>{String(pick(focusSel, 'docno') ?? '')}</span>
            {pick(focusSel, 'party') ? <span style={{ marginLeft: 8, fontStyle: 'italic', color: '#475569' }}>{String(pick(focusSel, 'party'))}</span> : null}
            {pick(focusSel, 'date') ? <span style={{ marginLeft: 8, color: '#64748b' }}>{String(pick(focusSel, 'date')).slice(0, 10)}</span> : null}
          </div>
          <div style={{ marginTop: 3, color: '#475569' }}>qty {fmt(pick(focusSel, 'qty'))} &nbsp; rate {fmt(pick(focusSel, 'rate'))} &nbsp; = {fmt(pick(focusSel, 'amount'))}</div>
          {pick(focusSel, 'note') ? <div style={{ marginTop: 3, color: '#64748b' }}>{String(pick(focusSel, 'note'))}</div> : null}
          {ended && focusIdx === cols.length - 1 && <div style={{ marginTop: 4, color: '#b45309', fontStyle: 'italic', fontSize: 11 }}>↳ {lastStage?.endText || (dir === 'back' ? 'No earlier stage — the trace starts here' : 'No later stage — the trace ends here')}</div>}
        </div>
      )}
    </div>
  )
}