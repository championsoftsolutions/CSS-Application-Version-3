import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../api/client'

// Admin → Trace builder. Uses forms flagged "Trace = true" in css-dev (Form Properties) and the
// fields flagged "Trace = true" (Field Info). Generates the search / backward / forward SQL for the css-app Trace view.
interface FField { name: string; caption: string }
interface FDoc { table: string; caption: string; fields: FField[] }
interface FForm { name: string; caption: string; traceType: string[]; docs: FDoc[] }
interface Stage { key: string; label: string; color?: string; form: string; table: string
  docF: string; dateF: string; titleF: string; qtyF: string; rateF: string; amtF: string; partyF: string; tagF: string; linkF: string
  searchSql?: string; backSql?: string; fwdSql?: string; endText?: string }
interface TraceDef { title?: string; accent?: string; traceType?: string; backward?: boolean; forward?: boolean; stageMode?: 'dynamic' | 'manual'; script?: string; screens?: string[]; stages: Stage[]; levels?: { label: string; sql: string }[]; levelsBack?: { label: string; sql: string }[]; clickOnly?: boolean }

const inp: React.CSSProperties = { height: 30, padding: '0 8px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, background: 'var(--bg2)', color: 'var(--text)' }
const lbl: React.CSSProperties = { fontSize: 11, fontWeight: 700, opacity: .7, display: 'block', margin: '8px 0 3px' }
const q = (id: string) => '"' + id.replace(/"/g, '') + '"'

const blank = (): Stage => ({ key: '', label: '', form: '', table: '', docF: '', dateF: '', titleF: '', qtyF: '', rateF: '', amtF: '', partyF: '', tagF: '', linkF: '' })

function sel(s: Stage) {
  const c = (f: string, a: string) => f ? `CAST(${q(f)} AS text)` + ` AS ${a}` : `'' AS ${a}`
  const n = (f: string, a: string) => f ? `${q(f)} AS ${a}` : `0 AS ${a}`
  return [c(s.docF, 'docno'), c(s.titleF || s.docF, 'title'), n(s.amtF, 'amount'), n(s.qtyF, 'qty'), n(s.rateF, 'rate'),
    c(s.tagF, 'tag'), c(s.linkF, 'link'), c(s.dateF, 'date'), c(s.partyF, 'party')].join(', ')
}

// First step: stages are created automatically from the forms that carry the selected Trace Type.
// Columns are picked from the form's Trace = true fields by name (docno / date / item / qty / rate / amount / party).
function autoStages(type: string, forms: FForm[]): Stage[] {
  return forms.filter(f => f.traceType.includes(type)).map(f => {
    const d = f.docs[0]; const names = (d?.fields ?? []).map(x => x.name)
    const find = (re: RegExp) => names.find(n => re.test(n)) ?? ''
    const docF = find(/docno|vouno|vno|grn|dcno|pono|^no$/i) || names[0] || ''
    return { ...blank(), key: f.name, label: f.caption, form: f.name, table: d?.table ?? '', docF,
      dateF: find(/date|dt$/i), titleF: find(/item|name|desc|yarn|fabric/i), qtyF: find(/qty|quantity|wt|weight/i),
      rateF: find(/rate|price/i), amtF: find(/amt|amount|value/i), partyF: find(/party|supplier|customer|vendor/i), tagF: '', linkF: '' }
  })
}

// stages: index 0 = newest … last = oldest
function build(stages: Stage[]): Stage[] {
  return stages.map((s, i) => {
    if (!s.table || !s.docF) return s
    const T = q(s.table)
    const older = stages[i + 1], newer = stages[i - 1]
    const search = `SELECT ${sel(s)}\nFROM ${T}\nWHERE (:docno = '' OR CAST(${q(s.docF)} AS text) ILIKE '%' || :docno || '%')` +
      (s.dateF ? `\n  AND (:fromdate = '' OR ${q(s.dateF)} >= CAST(:fromdate AS date))\n  AND (:todate = '' OR ${q(s.dateF)} <= CAST(:todate AS date))` : '') +
      (s.dateF ? `\nORDER BY ${q(s.dateF)} DESC` : '') + '\nLIMIT 200'
    const back = older && older.table && older.docF && s.linkF
      ? `SELECT ${sel(older)}\nFROM ${q(older.table)}\nWHERE CAST(${q(older.docF)} AS text) = CAST(:link AS text)` : ''
    const fwd = newer && newer.table && newer.docF && newer.linkF
      ? `SELECT ${sel(newer)}\nFROM ${q(newer.table)}\nWHERE CAST(${q(newer.linkF)} AS text) = CAST(:docno AS text)` : ''
    return { ...s, searchSql: search, backSql: back, fwdSql: fwd }
  })
}

export default function TracePage() {
  const [apps, setApps] = useState<string[]>([])
  const [app, setApp] = useState('')
  const [forms, setForms] = useState<FForm[]>([])
  const [all, setAll] = useState<any[]>([])
  const [selId, setSelId] = useState('')
  const [si, setSi] = useState(0)
  const [loading, setLoading] = useState(false)
  const [adding, setAdding] = useState(false)
  const [pv, setPv] = useState('')
  const [pvOut, setPvOut] = useState('')
  const [nName, setNName] = useState('')
  const [nCap, setNCap] = useState('')

  useEffect(() => {
    api.get('/api/v3/app/apps').then(({ data }) => {
      const raw = data?.apps ?? data?.data ?? data?.display ?? data ?? []
      const l: string[] = (Array.isArray(raw) ? raw : []).map((a: any) => a.lable ?? a.label).filter(Boolean)
      setApps(l); if (l[0]) setApp(l[0])
    }).catch(() => toast.error('Failed to load apps'))
  }, [])

  const load = async () => {
    if (!app) return
    setLoading(true); setForms([]); setSelId('')
    try {
      const out: FForm[] = []
      // screens come from the csstrace table (written on every form save with Trace = true)
      try {
        const q = await api.post(`/api/app-users/${app}/query`, { sql: 'SELECT TRIM(screenname) AS name, MAX(TRIM(screencaption)) AS caption, TRIM(tracetype) AS tt FROM csstrace GROUP BY 1, 3 ORDER BY 1', params: {} })
        const rows: any[] = q.data?.rows ?? []
        const by = new Map<string, FForm>()
        rows.forEach(r => {
          const n = String(r.name ?? r.NAME ?? ''); if (!n) return
          const f = by.get(n) ?? { name: n, caption: String(r.caption ?? r.CAPTION ?? n), traceType: [], docs: [] }
          f.traceType.push(String(r.tt ?? r.TT ?? '')); by.set(n, f)
        })
        by.forEach(f => out.push(f))
      } catch { /* table missing → scan forms below */ }
      if (!out.length) {
        const list: any[] = (await api.get(`/api/app-users/${app}/forms`)).data?.forms ?? []
        for (const f of list) {
          try {
            const r = (await api.get(`/api/app-users/${app}/forms/${f.name}`)).data
            const fd = r?.form ?? r?.data ?? r
            if (!fd?.trace) continue
            out.push({ name: fd.name ?? f.name, caption: fd.caption ?? f.name, traceType: Array.isArray(fd.traceType) ? fd.traceType : [fd.traceType ?? 'Trace 1'], docs: [] })
          } catch { /* skip */ }
        }
      }
      setForms(out)
      const d = (await api.get(`/api/dashboard/dashboards/${app}`)).data?.data ?? []
      setAll(d); setSelId(d.find((e: any) => e.kind === 'trace')?.id ?? '')
      if (!out.length) toast('No forms with Trace = true (set it in css-dev → Form Properties)')
    } catch { toast.error('Failed to load') } finally { setLoading(false) }
  }
  useEffect(() => { if (app) load() /* eslint-disable-next-line */ }, [app])

  const traces = all.filter(d => d.kind === 'trace')
  // the server answers 200 with { status: false, message } on failure; treat that as an error
  const putDash = async (dashboards: any[]) => {
    const r = (await api.put(`/api/dashboard/dashboards/${app}`, { dashboards })).data
    if (r?.status === false) throw new Error(r.message || "Save failed")
  }
  const cur = traces.find(t => t.id === selId)
  const upd = (fn: (t: TraceDef) => TraceDef) => setAll(a => a.map(d => d.id === selId ? { ...d, trace: fn(d.trace) } : d))
  const setStage = (i: number, p: Partial<Stage>) => upd(t => ({ ...t, stages: t.stages.map((s, k) => k === i ? { ...s, ...p } : s) }))

  const add = () => {
    const name = nName.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')
    if (!name) return toast.error('Name is required')
    if (all.some(d => d.name === name)) return toast.error('Name already exists')
    const caption = nCap.trim() || name
    const e = { id: 'trace_' + Date.now(), name, caption, color: '#16a34a', kind: 'trace', params: [], components: [], rows: [], trace: { title: caption, traceType: '', stages: [] } }
    setAll(a => [...a, e]); setSelId(e.id); setSi(0); setAdding(false); setNName(''); setNCap('')
  }
  const loadPreview = async () => {
    if (!pv) return setPvOut('Select a screen')
    try {
      const r = await api.post(`/api/app-users/${app}/query`, { sql: 'SELECT TRIM(screenname) AS screenname, TRIM(screencaption) AS screencaption, TRIM(tracetype) AS tracetype, TRIM(scrtablename) AS scrtablename, TRIM(postname) AS postname, TRIM(traceeffect) AS traceeffect, TRIM(posttablename) AS posttablename FROM csstrace WHERE TRIM(screenname) = :s', params: { s: pv } })
      setPvOut('screen = ' + JSON.stringify(r.data?.rows ?? [], null, 1) + '\n\n// doc = { docno, title, link, screen, table, key, record: {...}, grids: {...} } is built at run time for the selected Document No')
    } catch (e: any) { setPvOut('ERROR: ' + (e?.response?.data?.error?.errMessage || e?.message)) }
  }
  const del = async () => {
    if (!cur || !confirm(`Delete "${cur.name}"?`)) return
    try {
      const fresh = (await api.get(`/api/dashboard/dashboards/${app}`)).data?.data ?? []
      await putDash(fresh.filter((d: any) => d.id !== cur.id))
      setAll(a => a.filter(d => d.id !== cur.id)); setSelId(''); toast.success('Deleted')
    } catch { toast.error('Delete failed') }
  }
  const save = async () => {
    try {
      const fresh = (await api.get(`/api/dashboard/dashboards/${app}`)).data?.data ?? []
      const built = traces.map(t => ({ ...t, trace: { ...t.trace, stages: [], levels: t.trace.stageMode === 'manual' ? (t.trace.levels ?? []) : undefined, levelsBack: t.trace.stageMode === 'manual' ? (t.trace.levelsBack ?? []).filter((l: { label: string; sql: string }) => l.sql?.trim() || l.label?.trim()) : undefined } }))
      await putDash([...fresh.filter((d: any) => d.kind !== 'trace'), ...built])
      setAll(a => [...a.filter(d => d.kind !== 'trace'), ...built]); toast.success('Saved')
    } catch { toast.error('Save failed') }
  }

  // ── Export / Import ──────────────────────────────────────────────────────────
  // File format: { format: 'css-trace', version: 1, app, exportedAt, traces: [ <dashboard entry without id> ] }
  const exportTraces = (list: any[], what: string) => {
    if (!list.length) return toast.error('Nothing to export')
    const payload = { format: 'css-trace', version: 1, app, exportedAt: new Date().toISOString(), traces: list.map(({ id: _id, ...rest }) => rest) }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `trace_${app}_${what}_${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    toast.success(`Exported ${list.length} trace${list.length === 1 ? '' : 's'}`)
  }
  type ImpRow = { src: any; name: string; caption: string; exists: boolean; action: 'add' | 'replace' | 'copy' | 'skip' }
  const [imp, setImp] = useState<{ file: string; fromApp: string; rows: ImpRow[] } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const cleanName = (s: string) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')
  const readImport = async (f: File) => {
    try {
      const j = JSON.parse(await f.text())
      // accepts the export file, a bare array, or one dashboard entry
      const list: any[] = Array.isArray(j) ? j : Array.isArray(j?.traces) ? j.traces : j?.trace ? [j] : []
      const ok = list.filter(t => t && typeof t === 'object' && t.trace && typeof t.trace === 'object' && cleanName(t.name))
      if (!ok.length) return toast.error('No trace definitions found in this file')
      setImp({ file: f.name, fromApp: String(j?.app ?? ''), rows: ok.map(t => {
        const name = cleanName(t.name); const exists = traces.some(x => x.name === name)
        return { src: t, name, caption: String(t.caption || t.trace?.title || name), exists, action: exists ? 'replace' : 'add' }
      }) })
    } catch { toast.error('Not a valid trace export file (JSON)') }
    finally { if (fileRef.current) fileRef.current.value = '' }
  }
  const applyImport = async () => {
    if (!imp) return
    try {
      const fresh: any[] = (await api.get(`/api/dashboard/dashboards/${app}`)).data?.data ?? []
      const names = new Set(fresh.map(d => d.name))
      const out = [...fresh]; let n = 0, firstId = ''
      imp.rows.forEach((r, i) => {
        if (r.action === 'skip') return
        const body = { ...r.src, kind: 'trace', trace: { ...r.src.trace, stages: r.src.trace.stages ?? [] } }
        const at = out.findIndex(d => d.kind === 'trace' && d.name === r.name)
        if (r.action === 'replace' && at >= 0) {
          out[at] = { ...out[at], ...body, id: out[at].id, name: out[at].name }
          firstId = firstId || out[at].id
        } else {
          let name = r.name
          if (r.action === 'copy' || names.has(name)) { let k = 2; while (names.has(`${r.name}_${k}`)) k++; name = `${r.name}_${k}` }
          const id = 'trace_' + (Date.now() + i).toString(36)  // dashid column is varchar(20)
          out.push({ ...body, id, name, caption: name === r.name ? body.caption : `${body.caption || r.name} (copy)`,
            trace: { ...body.trace, title: name === r.name ? body.trace.title : `${body.trace.title || body.caption || r.name} (copy)` } })
          names.add(name); firstId = firstId || id
        }
        n++
      })
      if (!n) { setImp(null); return toast('Nothing imported (all skipped)') }
      await putDash(out)
      setAll(out); if (firstId) { setSelId(firstId); setSi(0) }
      setImp(null); toast.success(`Imported ${n} trace${n === 1 ? '' : 's'}`)
    } catch (e: any) { toast.error('Import failed: ' + (e?.message || e)) }
  }

  const st: Stage | undefined = cur?.trace.stages[si]
  const form = forms.find(f => f.name === st?.form)
  const doc = form?.docs.find(d => d.table === st?.table)
  const fopts = (v: string, on: (x: string) => void, label: string) => (
    <div><span style={lbl}>{label}</span>
      <select style={{ ...inp, width: 170 }} value={v} onChange={e => on(e.target.value)}>
        <option value="">—</option>{(doc?.fields ?? []).map(f => <option key={f.name} value={f.name}>{f.caption} ({f.name})</option>)}
      </select></div>)

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ marginBottom: 12 }}>Trace Builder</h2>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select style={inp} value={app} onChange={e => setApp(e.target.value)}>{apps.map(a => <option key={a}>{a}</option>)}</select>
        <span style={{ fontSize: 12, opacity: .7 }}>{forms.length} trace form(s)</span>
        <button style={{ ...inp, cursor: 'pointer' }} onClick={() => setAdding(a => !a)}>+ New Trace</button>
        {traces.map(t => <button key={t.id} onClick={() => { setSelId(t.id); setSi(0) }} style={{ ...inp, cursor: 'pointer', fontWeight: t.id === selId ? 700 : 400 }}>{t.trace?.title || t.name}</button>)}
        <span style={{ flex: 1 }} />
        <button style={{ ...inp, cursor: 'pointer' }} disabled={!cur} title={cur ? `Download "${cur.trace?.title || cur.name}" as a .json file` : 'Select a trace first'} onClick={() => cur && exportTraces([cur], cur.name)}>⬇ Export</button>
        <button style={{ ...inp, cursor: 'pointer' }} disabled={!traces.length} title="Download every trace of this application as one .json file" onClick={() => exportTraces(traces, 'all')}>⬇ Export all</button>
        <button style={{ ...inp, cursor: 'pointer' }} disabled={!app} title="Load traces from an exported .json file" onClick={() => fileRef.current?.click()}>⬆ Import</button>
        <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) readImport(f) }} />
      </div>
      {imp && (
        <div style={{ marginTop: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 8 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
            <b>Import traces</b><span style={{ fontSize: 12, opacity: .7 }}>{imp.file}{imp.fromApp ? ` · exported from ${imp.fromApp}` : ''}</span>
            {imp.fromApp && imp.fromApp !== app && <span style={{ fontSize: 12, color: 'var(--warning, #b45309)' }}>⚠ from another application — its SQL / script use that application's tables</span>}
          </div>
          <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%', maxWidth: 820 }}>
            <thead><tr style={{ textAlign: 'left', opacity: .7 }}><th style={{ padding: 4 }}>Name</th><th style={{ padding: 4 }}>Caption</th><th style={{ padding: 4 }}>Type / mode</th><th style={{ padding: 4 }}>Here</th><th style={{ padding: 4 }}>Action</th></tr></thead>
            <tbody>{imp.rows.map((r, i) => (
              <tr key={i} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: 4, fontFamily: 'monospace' }}>{r.name}</td>
                <td style={{ padding: 4 }}>{r.caption}</td>
                <td style={{ padding: 4 }}>{r.src.trace?.traceType || '—'} · {r.src.trace?.stageMode === 'manual' ? `Manual, ${(r.src.trace?.levels ?? []).length + (r.src.trace?.levelsBack ?? []).length} level(s)` : `Dynamic${r.src.trace?.script ? ', script' : ''}`}</td>
                <td style={{ padding: 4 }}>{r.exists ? 'exists' : 'new'}</td>
                <td style={{ padding: 4 }}>
                  <select style={{ ...inp, height: 26 }} value={r.action} onChange={e => setImp(s => s && ({ ...s, rows: s.rows.map((z, k) => k === i ? { ...z, action: e.target.value as ImpRow['action'] } : z) }))}>
                    {r.exists ? <option value="replace">Replace existing</option> : <option value="add">Add new</option>}
                    <option value="copy">Import as copy</option>
                    <option value="skip">Skip</option>
                  </select>
                </td>
              </tr>))}
            </tbody>
          </table>
          <div style={{ fontSize: 11, opacity: .65, marginTop: 6 }}>Import saves straight away. A new trace shows in css-app once a menu item (css-dev → Menu, Dashboard) links to its name.</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button style={{ ...inp, cursor: 'pointer', fontWeight: 700 }} onClick={applyImport}>Import</button>
            <button style={{ ...inp, cursor: 'pointer' }} onClick={() => setImp(null)}>Cancel</button>
          </div>
        </div>
      )}
      {adding && (
        <div style={{ marginTop: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 8, display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div><span style={lbl}>Name * (menu link name, a-z 0-9 _)</span><input style={{ ...inp, width: 200 }} value={nName} onChange={e => setNName(e.target.value)} autoFocus /></div>
          <div><span style={lbl}>Caption (shown title)</span><input style={{ ...inp, width: 240 }} value={nCap} onChange={e => setNCap(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} /></div>
          <button style={{ ...inp, cursor: 'pointer', fontWeight: 700 }} onClick={add}>Add</button>
          <button style={{ ...inp, cursor: 'pointer' }} onClick={() => setAdding(false)}>Cancel</button>
        </div>
      )}
      {cur && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <b>Name</b><input style={{ ...inp, width: 150, opacity: .7 }} value={cur.name} readOnly title="Name is used in Menu → Dashboard link" />
            <b>Caption</b><input style={{ ...inp, width: 220 }} value={cur.trace.title ?? ''} onChange={e => upd(t => ({ ...t, title: e.target.value }))} />
            <b>Colour</b><input type="color" value={cur.trace.accent || '#16a34a'} onChange={e => upd(t => ({ ...t, accent: e.target.value }))} />
            <button style={{ ...inp, cursor: 'pointer', fontWeight: 700 }} onClick={save}>Save</button>
            <button style={{ ...inp, cursor: 'pointer', color: 'var(--danger)' }} onClick={del}>Delete</button>
          </div>
          <div style={{ marginTop: 12 }}>
            <span style={lbl}>Trace Type</span>
            <select style={{ ...inp, width: 200 }} value={cur.trace.traceType ?? ''} onChange={e => upd(t => ({ ...t, traceType: e.target.value, stages: t.stageMode === 'manual' ? t.stages : [] }))}>
              <option value="">— Select —</option>
              {['Trace 1', 'Trace 2', 'Trace 3', 'Trace 4', 'Trace 5'].map(t => <option key={t}>{t}</option>)}
            </select>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 4 }}>
              <div><span style={lbl}>Backward</span>
                <select style={{ ...inp, width: 110 }} value={cur.trace.backward === false ? 'false' : 'true'} onChange={e => upd(t => ({ ...t, backward: e.target.value === 'true' }))}><option value="true">True</option><option value="false">False</option></select></div>
              <div><span style={lbl}>Forward</span>
                <select style={{ ...inp, width: 110 }} value={cur.trace.forward === false ? 'false' : 'true'} onChange={e => upd(t => ({ ...t, forward: e.target.value === 'true' }))}><option value="true">True</option><option value="false">False</option></select></div>
              <div><span style={lbl}>Stage</span>
                <select style={{ ...inp, width: 130 }} value={cur.trace.stageMode ?? 'dynamic'} onChange={e => upd(t => ({ ...t, stageMode: e.target.value as any }))}><option value="dynamic">Dynamic</option><option value="manual">Manual</option></select></div>
              <div><span style={lbl}>Click only</span>
                <select style={{ ...inp, width: 110 }} value={cur.trace.clickOnly ? 'true' : 'false'} onChange={e => upd(t => ({ ...t, clickOnly: e.target.value === 'true' }))}>
                  <option value="false">False</option><option value="true">True</option>
                </select></div>
            </div>
            {(cur.trace.stageMode ?? 'dynamic') === 'dynamic' && (
              <div style={{ marginTop: 10 }}>
                <span style={lbl}>Script — return the condition SQL for the next stage (runs when a Document No / card is selected)</span>
                <textarea spellCheck={false} style={{ width: '100%', maxWidth: 820, minHeight: 190, fontFamily: 'monospace', fontSize: 12, padding: 8, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg2)', color: 'var(--text)', boxSizing: 'border-box' }}
                  placeholder={`// Runs once for every csstrace row of the selected screen. These are plain variables:\n//   screenname, screencaption, tracetype, scrtablename, postname, traceeffect, posttablename\n//   docno (selected Document No, or the clicked card's docno), link, doc, screen, dir ('back'|'fwd'), vars\n//   level (1 = first level after the Document No is selected, 2 = after clicking a level-1 card, 3 = next …)\n// Return the SQL as a string (use backticks). SQL params: :screenname :postname :posttablename :docno :link\n// Columns used by the card: itemdetail→title, rootLabel→tag, docid→docno, docdate→date, qty, rate, nextlev (false = trace ends)\n\nif (posttablename === 'yarnstock') {\n  return \`SELECT a.yarnstockid, a.docid, a.docdate, a.transno, a.transdate,\n     concat_ws(' ', a1.docid, p.proname, c.counts, c1.color, a.shadeno, a.lotno) AS itemdetail,\n     p.proname AS "rootLabel", a.plusqty AS qty, a.rate, a.minusqty, (a.minusqty > 0) AS nextlev\n   FROM yarnstock a\n   INNER JOIN ordmas a1 ON a.iono = a1.ordmasid\n   INNER JOIN processmaster p ON a.process = p.processmasterid\n   INNER JOIN countmaster c ON a.counts = c.countmasterid\n   INNER JOIN colormas c1 ON a.color = c1.colormasid\n   WHERE a.mapname = :screenname AND a.postname = :postname AND a.transno = :docno\`\n}\nreturn null`}
                  value={cur.trace.script ?? ''} onChange={e => upd(t => ({ ...t, script: e.target.value }))} />
                <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <select style={{ ...inp, width: 240 }} value={pv} onChange={e => setPv(e.target.value)}>
                    <option value="">— Screen to preview —</option>
                    {forms.filter(f => f.traceType.includes(cur.trace.traceType)).map(f => <option key={f.name} value={f.name}>{f.caption}</option>)}
                  </select>
                  <button style={{ ...inp, cursor: 'pointer' }} onClick={loadPreview}>Show csstrace data</button>
                </div>
                {pvOut && <pre style={{ marginTop: 6, maxWidth: 820, maxHeight: 220, overflow: 'auto', fontSize: 11, padding: 8, borderRadius: 6, background: 'var(--bg2)', border: '1px solid var(--border)' }}>{pvOut}</pre>}
              </div>
            )}
            {(cur.trace.stageMode ?? 'dynamic') === 'manual' && (() => {
              // Manual levels per direction. `levels` = Forward (and the only list when no direction is
              // switched on — click-through traces); `levelsBack` = Backward. Before, Manual had ONE list,
              // so with Backward = True and Forward = True both buttons ran exactly the same SQL.
              const fwdOn = cur.trace.forward !== false, backOn = cur.trace.backward !== false
              const both = fwdOn && backOn
              const levelList = (key: 'levels' | 'levelsBack', title: string, hint: string) => {
                const list = ((cur.trace[key] ?? []) as { label: string; sql: string }[])
                const set = (fn: (l: { label: string; sql: string }[]) => { label: string; sql: string }[]) => upd(t => ({ ...t, [key]: fn((t[key] ?? []) as { label: string; sql: string }[]) }))
                return (
                  <div style={{ marginTop: 10, padding: both ? '8px 10px' : 0, border: both ? '1px solid var(--border)' : 'none', borderRadius: 8 }}>
                    {title && <div style={{ fontSize: 12, fontWeight: 700, margin: '0 0 2px' }}>{title}</div>}
                    {hint && <div style={{ fontSize: 11, opacity: .65, marginBottom: 6 }}>{hint}</div>}
                    {list.map((l, i) => (
                      <div key={i} style={{ marginBottom: 10 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <b style={{ fontSize: 12 }}>Level {i + 1}</b>
                          <input style={{ ...inp, width: 200 }} placeholder="Label (optional)" value={l.label} onChange={e => set(a => a.map((z, k) => k === i ? { ...z, label: e.target.value } : z))} />
                          <button style={{ ...inp, cursor: 'pointer', color: 'var(--danger)' }} onClick={() => set(a => a.filter((_, k) => k !== i))}>Remove</button>
                        </div>
                        <textarea spellCheck={false} style={{ width: '100%', maxWidth: 760, minHeight: 110, fontFamily: 'monospace', fontSize: 12, padding: 8, border: '1px solid var(--border)', borderRadius: 6, marginTop: 4 }} value={l.sql} onChange={e => set(a => a.map((z, k) => k === i ? { ...z, sql: e.target.value } : z))} placeholder={key === 'levelsBack' ? 'SELECT ... (what produced this card) WHERE ... = :docno' : 'SELECT ... WHERE a.transno = :docno'} />
                      </div>
                    ))}
                    <button style={{ ...inp, cursor: 'pointer' }} onClick={() => set(a => [...a, { label: '', sql: '' }])}>+ Level</button>
                  </div>)
              }
              return (
                <div style={{ marginTop: 10 }}>
                  <p style={{ fontSize: 12, opacity: .7, margin: '0 0 6px' }}>Screen list = csstrace, Document No = same as Dynamic. Level 1 = SQL run when the Document No is searched; Level 2 = SQL run when a Level 1 card is clicked, and so on. Params: :docno :link :screenname :postname :posttablename :tracetype :dir ('fwd' | 'back') and every column of the clicked card (e.g. :docid, :yarnstockid). Useful columns: docno/docid, itemdetail, rootlabel, qty, rate, stageqty, docdate, nextlev (true → › icon), note.</p>
                  {both ? <>
                    {levelList('levels', 'Forward ▶ levels', 'Run when Forward is selected — where the document went.')}
                    {levelList('levelsBack', '◀ Backward levels', 'Run when Backward is selected — what produced the document. Left empty → the Forward levels are used.')}
                  </> : backOn ? levelList('levelsBack', '◀ Backward levels', 'Only Backward is on.')
                    : levelList('levels', fwdOn ? 'Forward ▶ levels' : '', fwdOn ? 'Only Forward is on.' : '')}
                </div>)
            })()}
            {cur.trace.traceType && <div style={{ fontSize: 12, opacity: .7, marginTop: 8 }}>
              Forms with {cur.trace.traceType}: {forms.filter(f => f.traceType.includes(cur.trace.traceType)).map(f => f.caption).join(', ') || 'none'}
            </div>}
          </div>
        </div>
      )}
    </div>
  )
}