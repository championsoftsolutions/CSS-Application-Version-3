import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { getDashboards, saveDashboards, runDashboardQuery } from '../../api'

interface Stage { key: string; label: string; color?: string; searchSql?: string; backSql?: string; fwdSql?: string; endText?: string }
interface TraceDef { title?: string; accent?: string; stages: Stage[] }
interface TraceEntry { id: string; name: string; color: string; kind: 'trace'; params: any[]; components: any[]; rows: any[]; trace: TraceDef }

const GUIDE = `Stage order: NEWEST first → OLDEST last (e.g. END PRO GRN, MUL FAB REC, KNIT DC GRN, YARN PO GRN).
Column aliases: docno, title, amount, qty, rate, pct (0-100 share of stage), tag, link, date, party, note.
Search SQL params: :docno  :fromdate  :todate
Backward / Forward SQL params: :link and every column of the clicked row (e.g. :docno), plus application variables.
Use CAST(x AS numeric) instead of x::numeric. Only SELECT.`

const mono: React.CSSProperties = { fontFamily: 'monospace', fontSize: 12, width: '100%', minHeight: 90, padding: 8, border: '1px solid #cbd5e1', borderRadius: 6, boxSizing: 'border-box', resize: 'vertical' }
const inp: React.CSSProperties = { height: 30, padding: '0 8px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }
const lbl: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: '#475569', margin: '8px 0 3px', display: 'block' }

export function TracePage() {
  const { app } = useAuthStore() as any
  const [all, setAll] = useState<any[]>([])
  const [selId, setSelId] = useState('')
  const [si, setSi] = useState(0)
  const [testDoc, setTestDoc] = useState('')
  const [testOut, setTestOut] = useState('')

  const load = () => getDashboards(app).then(r => { const d = r.data?.data ?? []; setAll(d); setSelId(x => x || d.find((e: any) => e.kind === 'trace')?.id || '') }).catch(() => {})
  useEffect(() => { if (app) load() /* eslint-disable-next-line */ }, [app])

  const traces: TraceEntry[] = all.filter(d => d.kind === 'trace')
  const cur = traces.find(t => t.id === selId)
  const setCur = (fn: (t: TraceEntry) => TraceEntry) => setAll(a => a.map(d => d.id === selId ? fn(d) : d))
  const setTrace = (patch: Partial<TraceDef>) => setCur(t => ({ ...t, trace: { ...t.trace, ...patch } }))
  const setStage = (i: number, patch: Partial<Stage>) => setCur(t => ({ ...t, trace: { ...t.trace, stages: t.trace.stages.map((s, k) => k === i ? { ...s, ...patch } : s) } }))

  const add = () => {
    const name = prompt('Trace name (menu tab name)?')?.trim(); if (!name) return
    const e: TraceEntry = { id: 'trace_' + Date.now(), name, color: '#16a34a', kind: 'trace', params: [], components: [], rows: [], trace: { title: name, stages: [{ key: 's1', label: 'Stage 1' }] } }
    setAll(a => [...a, e]); setSelId(e.id); setSi(0)
  }
  const del = () => { if (!cur || !confirm(`Delete trace "${cur.name}"?`)) return; setAll(a => a.filter(d => d.id !== cur.id)); setSelId('') }
  const save = async () => {
    try {
      const fresh = (await getDashboards(app)).data?.data ?? []
      const others = fresh.filter((d: any) => d.kind !== 'trace')
      await saveDashboards(app, [...others, ...traces]); toast.success('Saved')
    } catch { toast.error('Save failed') }
  }
  const test = async (sql?: string, extra: Record<string, any> = {}) => {
    if (!sql?.trim()) return setTestOut('SQL is empty')
    const q = sql.trim().replace(/;\s*$/, '')
    const names = Array.from(new Set((q.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map(x => x.slice(1))))
    const params: Record<string, any> = {}; names.forEach(n => { params[n] = extra[n] ?? (n === 'docno' || n === 'link' ? testDoc : '') })
    try { const r = await runDashboardQuery(app, q, params, 20); const rows = r.data?.rows ?? r.data?.data ?? []; setTestOut(`${rows.length} row(s)\n` + JSON.stringify(rows.slice(0, 3), null, 1)) }
    catch (e: any) { setTestOut('ERROR: ' + (e?.response?.data?.error?.errMessage || e?.response?.data?.message || e?.message)) }
  }

  const st = cur?.trace.stages[si]
  return (
    <div style={{ display: 'flex', height: '100%', fontFamily: 'inherit' }}>
      <div style={{ width: 210, borderRight: '1px solid #e2e8f0', padding: 10, overflow: 'auto' }}>
        <button onClick={add} style={{ ...inp, width: '100%', cursor: 'pointer', background: '#0747bd', color: '#fff', border: 'none', fontWeight: 700 }}>+ New Trace</button>
        {traces.map(t => <div key={t.id} onClick={() => { setSelId(t.id); setSi(0) }} style={{ marginTop: 6, padding: '7px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 13, background: t.id === selId ? '#e0e7ff' : '#f8fafc' }}>{t.name}</div>)}
        {!traces.length && <p style={{ fontSize: 12, color: '#94a3b8' }}>No traces yet</p>}
      </div>
      {!cur ? <div style={{ flex: 1, padding: 30, color: '#64748b' }}>Create or select a Trace. In Menu Builder link it as a <b>Dashboard</b> menu using this name.</div> : (
        <div style={{ flex: 1, padding: 14, overflow: 'auto' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <b>Name</b><input style={{ ...inp, width: 160 }} value={cur.name} onChange={e => setCur(t => ({ ...t, name: e.target.value }))} />
            <b>Title</b><input style={{ ...inp, width: 200 }} value={cur.trace.title ?? ''} onChange={e => setTrace({ title: e.target.value })} />
            <b>Colour</b><input type="color" value={cur.trace.accent || '#16a34a'} onChange={e => setTrace({ accent: e.target.value })} />
            <button onClick={save} style={{ ...inp, cursor: 'pointer', background: '#16a34a', color: '#fff', border: 'none', fontWeight: 700, padding: '0 16px' }}>Save</button>
            <button onClick={del} style={{ ...inp, cursor: 'pointer', color: '#b91c1c' }}>Delete</button>
          </div>
          <pre style={{ background: '#f1f5f9', padding: 8, borderRadius: 6, fontSize: 11, whiteSpace: 'pre-wrap', margin: '10px 0' }}>{GUIDE}</pre>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {cur.trace.stages.map((s, i) => <button key={i} onClick={() => setSi(i)} style={{ ...inp, cursor: 'pointer', background: i === si ? '#0747bd' : '#fff', color: i === si ? '#fff' : '#334155' }}>{i + 1}. {s.label}</button>)}
            <button style={{ ...inp, cursor: 'pointer' }} onClick={() => { setTrace({ stages: [...cur.trace.stages, { key: 's' + (cur.trace.stages.length + 1), label: 'Stage ' + (cur.trace.stages.length + 1) }] }); setSi(cur.trace.stages.length) }}>+ Stage</button>
            {cur.trace.stages.length > 1 && <>
              <button style={{ ...inp, cursor: 'pointer' }} disabled={si === 0} onClick={() => { const a = [...cur.trace.stages];[a[si - 1], a[si]] = [a[si], a[si - 1]]; setTrace({ stages: a }); setSi(si - 1) }}>◀</button>
              <button style={{ ...inp, cursor: 'pointer' }} disabled={si === cur.trace.stages.length - 1} onClick={() => { const a = [...cur.trace.stages];[a[si + 1], a[si]] = [a[si], a[si + 1]]; setTrace({ stages: a }); setSi(si + 1) }}>▶</button>
              <button style={{ ...inp, cursor: 'pointer', color: '#b91c1c' }} onClick={() => { setTrace({ stages: cur.trace.stages.filter((_, k) => k !== si) }); setSi(0) }}>Remove</button></>}
          </div>
          {st && <div style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div><span style={lbl}>Label</span><input style={inp} value={st.label} onChange={e => setStage(si, { label: e.target.value })} /></div>
              <div><span style={lbl}>Key</span><input style={inp} value={st.key} onChange={e => setStage(si, { key: e.target.value })} /></div>
              <div><span style={lbl}>Tag colour</span><input type="color" value={st.color || '#2563eb'} onChange={e => setStage(si, { color: e.target.value })} /></div>
            </div>
            {([['searchSql', 'Search SQL (:docno :fromdate :todate)'], ['backSql', 'Backward SQL → older stage (:link + row columns)'], ['fwdSql', 'Forward SQL → newer stage (:link + row columns)']] as const).map(([k, t]) => (
              <div key={k}><span style={lbl}>{t}</span><textarea style={mono} value={(st as any)[k] ?? ''} onChange={e => setStage(si, { [k]: e.target.value } as any)} />
                <button style={{ ...inp, cursor: 'pointer', marginTop: 3 }} onClick={() => test((st as any)[k])}>Test</button></div>
            ))}
            <span style={lbl}>"Trace ends" text</span><input style={{ ...inp, width: 360 }} value={st.endText ?? ''} placeholder="Raw material purchase — trace ends here" onChange={e => setStage(si, { endText: e.target.value })} />
            <span style={lbl}>Test document no</span><input style={inp} value={testDoc} onChange={e => setTestDoc(e.target.value)} />
            {testOut && <pre style={{ background: '#0f172a', color: '#e2e8f0', padding: 8, borderRadius: 6, fontSize: 11, maxHeight: 220, overflow: 'auto' }}>{testOut}</pre>}
          </div>}
        </div>
      )}
    </div>
  )
}