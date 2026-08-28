import { useState, useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import api from '../../api/client'
import { PageHeader, Card, Btn, Field, Modal } from '../../components/ui'

interface App { lable: string; schema: string; user?: string; dbtype?: string }

const DB_ICONS: Record<string, string> = {
  postgres: '🐘', oracle: '🔶', mssql: '🪟', mysql: '🐬',
}
const DB_LABELS: Record<string, string> = {
  postgres: 'PostgreSQL', oracle: 'Oracle', mssql: 'SQL Server', mysql: 'MySQL',
}
const DB_COLORS: Record<string, string> = {
  postgres: '#1d4ed8', oracle: '#b45309', mssql: '#0f766e', mysql: '#be123c',
}
const DB_PORTS: Record<string, string> = {
  postgres: '5432', oracle: '1521', mssql: '1433', mysql: '3306',
}

interface ConvertForm {
  targetLable: string
  targetDbtype: string
  targetServer: string
  targetPort: string
  targetService: string
  targetSuperUser: string
  targetSuperPassword: string
  targetNewUser: string
  targetNewPassword: string
}

const emptyForm: ConvertForm = {
  targetLable: '', targetDbtype: 'postgres',
  targetServer: '127.0.0.1', targetPort: '5432',
  targetService: 'postgres', targetSuperUser: 'postgres',
  targetSuperPassword: '', targetNewUser: '', targetNewPassword: '',
}

interface ConvertEvent {
  type: string; message: string; count?: number; total?: number; rows?: number; name?: string; phase?: string
}

const CSS_TABLE_NAMES = new Set(['cssforms','cssdocuments','cssdcfields','csspages','cssusers',
  'cssuseraccess','cssusergroups','cssconnections','cssiviews','cssfilldatas','cssfilldatamaps',
  'cssdashboards','csscardpermissions','cssauditlog','chat_room','chat_member','chat_message',
  'chat_read','csschatbot','dpdp_audit_log','dpdp_consent_log','dpdp_data_requests','notification_table'])

function calcSummary(evs: ConvertEvent[]) {
  const s: Record<string,{count:number;rows:number}> = {
    sequences:{count:0,rows:0}, css_tables:{count:0,rows:0}, form_tables:{count:0,rows:0},
    views:{count:0,rows:0}, functions:{count:0,rows:0}, procedures:{count:0,rows:0},
    triggers:{count:0,rows:0}, css_data:{count:0,rows:0}, form_data:{count:0,rows:0},
  }
  for (const ev of evs) {
    const t   = (ev.type||'').toLowerCase()
    const msg = (ev.message||'')
    const mlo = msg.toLowerCase()
    const nmRaw = msg.match(/^(?:Sequence|Table(?:[ ]+DDL)?|Tables?|View|Views?|Function|Functions?|Procedure|Trigger|Data|Indexes?|FK[ ]+Constraints?):[ ]*(\w+)/i)
    const nm = (ev.name || nmRaw?.[1] || '').toLowerCase()
    const ph = (ev.phase||'').toLowerCase()
    if (t === 'sequence') s.sequences.count++
    else if (t === 'view' && nm) s.views.count++
    else if (t === 'function' && nm) {
      if (/procedure/i.test(mlo)) s.procedures.count++
      else if (/trigger/i.test(mlo)) s.triggers.count++
      else s.functions.count++
    }
    else if (t === 'table' && (ph === 'ddl' || /^Table(?:[\s]+DDL)?:/i.test(msg)) && nm) {
      if (CSS_TABLE_NAMES.has(nm)) { s.css_tables.count++ } else { s.form_tables.count++ }
    }
    else if (t === 'ddl' && /^Tables?:/i.test(msg) && nm) {
      if (CSS_TABLE_NAMES.has(nm)) { s.css_tables.count++ } else { s.form_tables.count++ }
    }
    else if (t === 'table' && (ph === 'data' || /^Data:/i.test(msg)) && nm) {
      const rows = ev.rows||0
      if (CSS_TABLE_NAMES.has(nm)) { s.css_data.count++; s.css_data.rows += rows }
      else { s.form_data.count++; s.form_data.rows += rows }
    }
    else if (t === 'data' && /^Data:/i.test(msg) && nm) {
      const rows = ev.rows||0
      if (CSS_TABLE_NAMES.has(nm)) { s.css_data.count++; s.css_data.rows += rows }
      else { s.form_data.count++; s.form_data.rows += rows }
    }
    else if (t === 'ddl' || t === 'view' || t === 'function') {
      const viewM  = mlo.match(/^views.*?\((\d+)\)/i)
      const fnM    = mlo.match(/^functions.*?\((\d+)\)/i)
      const procM  = mlo.match(/^procedures.*?\((\d+)\)/i)
      const trigM  = msg.match(/^triggers.*?\((\d+)\)/i)
      const seqM   = msg.match(/^sequences.*?\((\d+)\)/i)
      if (viewM  && !nm)  s.views.count      += parseInt(viewM[1])
      if (fnM    && !nm)  s.functions.count  += parseInt(fnM[1])
      if (procM  && !nm)  s.procedures.count += parseInt(procM[1])
      if (trigM  && !nm)  s.triggers.count   += parseInt(trigM[1])
      if (seqM   && !nm)  s.sequences.count  += parseInt(seqM[1])
    }
  }
  return s
}

const COMPARE_ROWS = [
  {key:'sequences',   label:'Sequences'},
  {key:'css_tables',  label:'CSS Tables'},
  {key:'form_tables', label:'Form Tables'},
  {key:'views',       label:'Views'},
  {key:'procedures',  label:'Procedures'},
  {key:'functions',   label:'Functions'},
  {key:'triggers',    label:'Triggers'},
  {key:'css_data',    label:'CSS Data Rows'},
  {key:'form_data',   label:'Form Data Rows'},
]

function ConvertCompareTable({ exportEvents, importEvents }: { exportEvents: ConvertEvent[], importEvents: ConvertEvent[] }) {
  const exp = calcSummary(exportEvents)
  const imp = calcSummary(importEvents)
  const rows = COMPARE_ROWS.filter(r => (exp[r.key]?.count||0) > 0 || (imp[r.key]?.count||0) > 0)
  if (!rows.length) return null
  const th: React.CSSProperties = { padding:'7px 12px', textAlign:'right' as const, fontWeight:700, color:'#fff', fontSize:12 }
  const td0: React.CSSProperties = { padding:'5px 10px', fontSize:12, borderTop:'1px solid #f1f5f9', color:'#334155' }
  const tdn = (bg?: string): React.CSSProperties => ({ padding:'5px 12px', textAlign:'right' as const, fontSize:12, borderTop:'1px solid #f1f5f9', fontWeight:600, background:bg||'transparent' })
  return (
    <div style={{ border:'1px solid #e2e8f0', borderRadius:8, overflow:'hidden', marginBottom:12 }}>
      <table style={{ width:'100%', borderCollapse:'collapse' }}>
        <thead>
          <tr style={{ background:'#1e293b' }}>
            <th style={{ ...th, textAlign:'left' as const, width:'36%' }}>Object Type</th>
            <th style={{ ...th, background:'#0f766e' }} colSpan={2}>Export</th>
            <th style={{ ...th, background:'#1d4ed8' }} colSpan={2}>Import</th>
            <th style={{ ...th, background:'#6d28d9', width:60 }}>Match</th>
          </tr>
          <tr style={{ background:'#334155', fontSize:11 }}>
            <th style={{ ...th, textAlign:'left' as const, color:'#94a3b8' }}> </th>
            <th style={{ ...th, color:'#6ee7b7' }}>Count</th><th style={{ ...th, color:'#6ee7b7' }}>Rows</th>
            <th style={{ ...th, color:'#93c5fd' }}>Count</th><th style={{ ...th, color:'#93c5fd' }}>Rows</th>
            <th style={{ ...th, color:'#c4b5fd' }}> </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const e = exp[row.key]; const im = imp[row.key]
            const match = e?.count === im?.count
            const val = (n: number, isRow?: boolean) => n > 0 ? (isRow ? n.toLocaleString() : n) : <span style={{color:'#cbd5e1'}}>—</span>
            return (
              <tr key={row.key} style={{ background: i%2===0 ? '#fff' : '#f8fafc' }}>
                <td style={td0}>{row.label}</td>
                <td style={{ ...tdn('#f0fdf4'), color:'#065f46' }}>{val(e?.count||0)}</td>
                <td style={{ ...tdn('#f0fdf4'), color:'#374151', fontWeight:400 }}>{val(e?.rows||0, true)}</td>
                <td style={{ ...tdn('#eff6ff'), color: match ? '#1e40af' : '#dc2626' }}>{val(im?.count||0)}</td>
                <td style={{ ...tdn('#eff6ff'), color:'#374151', fontWeight:400 }}>{val(im?.rows||0, true)}</td>
                <td style={{ ...tdn('#faf5ff'), textAlign:'center' as const, fontSize:16 }}>
                  {(e?.count||0)===0 && (im?.count||0)===0 ? '' : match ? '✅' : '⚠️'}
                </td>
              </tr>
            )
          })}
          <tr style={{ background:'#f0fdf4', borderTop:'2px solid #86efac' }}>
            <td style={{ ...td0, fontWeight:700, color:'#166534' }}>Total</td>
            <td style={{ ...tdn('#dcfce7'), color:'#166534' }}>{rows.reduce((s,r)=>s+(exp[r.key]?.count||0),0)}</td>
            <td style={{ ...tdn('#dcfce7'), color:'#166534' }}>{rows.reduce((s,r)=>s+(exp[r.key]?.rows||0),0).toLocaleString()}</td>
            <td style={{ ...tdn('#dbeafe'), color:'#1e40af' }}>{rows.reduce((s,r)=>s+(imp[r.key]?.count||0),0)}</td>
            <td style={{ ...tdn('#dbeafe'), color:'#1e40af' }}>{rows.reduce((s,r)=>s+(imp[r.key]?.rows||0),0).toLocaleString()}</td>
            <td style={{ ...tdn('#f3e8ff'), textAlign:'center' as const }}></td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export default function ConvertDatabase() {
  const [apps, setApps]             = useState<App[]>([])
  const [loading, setLoading]       = useState(true)
  const [activeDb, setActiveDb]     = useState<string>('')
  const [srcApp, setSrcApp]         = useState<App | null>(null)
  const [form, setForm]             = useState<ConvertForm>(emptyForm)
  const [converting, setConverting] = useState(false)
  const [convertMode, setConvertMode] = useState<'full'|'structure'>('full')
  const [progress, setProgress]     = useState<ConvertEvent[]>([])
  const [exportEvents, setExportEvents] = useState<ConvertEvent[]>([])
  const [importEvents, setImportEvents] = useState<ConvertEvent[]>([])
  const [done, setDone]             = useState(false)
  const [error, setError]           = useState<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.get('/api/v3/app/apps').then(r => {
      setApps((r.data?.apps ?? r.data ?? []).map((a: any) => ({ ...a, schema: a.schema || a.user })))
    }).catch(() => {}).finally(() => setLoading(false))
  }, [])

  const set = (k: keyof ConvertForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }))

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [progress])

  // DB grouping
  const _grouped  = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
  const _dbtypes  = Object.keys(_grouped)
  const _activeDb = (activeDb && _grouped[activeDb]) ? activeDb : (_dbtypes[0]||'postgres')

  const startConvert = async () => {
    if (!srcApp) return
    if (!form.targetLable || !form.targetNewUser || !form.targetNewPassword || !form.targetSuperPassword) {
      toast.error('Please fill all required fields'); return
    }
    setConverting(true); setProgress([]); setExportEvents([]); setImportEvents([]); setDone(false); setError(null)
    try {
      setProgress([{ type: 'start', message: 'Starting conversion...' }])
      const _authRaw = localStorage.getItem('css-auth') || '{}'
      const _authState = JSON.parse(_authRaw)
      const token = _authState?.token || _authState?.state?.token || ''
      const exportRes = await fetch(`/api/export/${srcApp.lable}/progress?mode=${convertMode}&token=${encodeURIComponent(token)}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!exportRes.ok) throw new Error(`Export failed (${exportRes.status})`)
      if (!exportRes.body) throw new Error('Export: no response body')
      const exportReader = exportRes.body!.getReader()
      const exportDecoder = new TextDecoder()
      let exportBuf = '', exportToken = '', exportDone = false
      setProgress([{ type: 'start', message: `Exporting ${srcApp.lable} (${convertMode === 'structure' ? 'Structure Only' : 'Full'})…` }])
      while (!exportDone) {
        const { done: sd, value } = await exportReader.read()
        if (sd) break
        exportBuf += exportDecoder.decode(value, { stream: true })
        const lines = exportBuf.split('\n'); exportBuf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const ev = JSON.parse(line.slice(6))
          if (ev.type === 'done') { exportToken = ev.token; exportDone = true }
          else if (ev.type === 'error') { throw new Error(ev.message) }
          else {
            const evObj = { type: ev.type, message: ev.message||'', count: ev.count, total: ev.total, rows: ev.rows, name: ev.name, phase: ev.phase }
            setProgress(p => [...p, evObj]); setExportEvents(p => [...p, evObj])
          }
        }
      }
      if (!exportToken) throw new Error('Export did not complete — no download token received.')
      setProgress(p => [...p, { type: 'pack', message: 'Export complete ✓ — Starting import into target DB…' }])
      const zipRes = await fetch(`/api/export/${srcApp.lable}/download/${exportToken}`, { headers: { Authorization: `Bearer ${token}` } })
      const zipBlob = await zipRes.blob()
      const zipFile = new File([zipBlob], `${srcApp.lable}_convert.zip`)
      const fd = new FormData()
      fd.append('file', zipFile)
      fd.append('lable', form.targetLable); fd.append('dbtype', form.targetDbtype)
      fd.append('server', form.targetServer); fd.append('port', form.targetPort)
      fd.append('service', form.targetService); fd.append('user', form.targetSuperUser)
      fd.append('password', form.targetSuperPassword); fd.append('newUser', form.targetNewUser)
      fd.append('NewPassword', form.targetNewPassword)
      fd.append('srcDbtype', srcApp?.dbtype || 'postgres'); fd.append('targetDb', form.targetDbtype)
      const startRes = await api.post('/api/import/start', fd, { headers: { 'Content-Type': 'multipart/form-data', 'Authorization': `Bearer ${token}` } })
      const importToken = startRes.data?.token
      if (!importToken) throw new Error('Import start failed: ' + (startRes.data?.message || JSON.stringify(startRes.data)))
      const importRes = await fetch(`/api/import/progress/${importToken}?token=${encodeURIComponent(token)}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!importRes.ok) throw new Error('Import SSE failed (' + importRes.status + ')')
      if (!importRes.body) throw new Error('Import: no response body')
      const importReader = importRes.body!.getReader()
      const importDecoder = new TextDecoder()
      let importBuf = ''
      while (true) {
        const { done: id, value } = await importReader.read()
        if (id) break
        importBuf += importDecoder.decode(value, { stream: true })
        const lines = importBuf.split('\n'); importBuf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const ev = JSON.parse(line.slice(6))
          if (ev.type === 'done') { setDone(true) }
          else if (ev.type === 'error') { throw new Error(ev.message) }
          else {
            const evObj = { type: ev.type, message: ev.message||'', count: ev.count, total: ev.total, rows: ev.rows, name: ev.name, phase: ev.phase }
            setProgress(p => [...p, evObj]); setImportEvents(p => [...p, evObj])
          }
        }
      }
      setProgress(p => [...p, { type: 'done', message: `✅ Conversion complete! ${srcApp.lable} → ${form.targetLable} (${DB_LABELS[form.targetDbtype]})` }])
      setDone(true); toast.success('Database converted successfully!')
    } catch (err: any) {
      const msg = err?.message || String(err) || 'Conversion failed'
      setError(msg); setProgress(p => [...p, { type: 'error', message: msg }])
    } finally { setConverting(false) }
  }

  const typeColor = (t: string) => ({
    start:'#6366f1', export:'#0ea5e9', schema:'#8b5cf6', ddl:'#7c3aed', data:'#059669',
    file:'#d97706', pack:'#0891b2', done:'#16a34a', error:'#dc2626', warn:'#f59e0b',
    files:'#d97706', ownership:'#6b7280',
  }[t] || '#6b7280')

  const typeBadge = (t: string) => ({
    start:'🚀 START', export:'📤 EXPORT', schema:'🏗 SCHEMA', ddl:'📋 DDL', data:'📄 DATA',
    file:'📁 FILE', pack:'📦 PACK', done:'✅ DONE', error:'❌ ERROR', warn:'⚠ WARN',
    files:'📁 FILES', ownership:'🔑 OWN',
  }[t] || t.toUpperCase())

  return (
    <div>
      <PageHeader title="Convert Database" subtitle="Migrate an app between database engines" />

      {/* ── 1. Source app selector with horizontal DB tabs ── */}
      <Card style={{ marginBottom: 24 }}>
        <div style={{ fontWeight:700, fontSize:15, marginBottom:16, color:'var(--text)' }}>
          1. Select Source Application
        </div>
        {loading ? (
          <div style={{ color:'var(--text3)', fontSize:13 }}>Loading apps…</div>
        ) : (
          <div>
            {/* DB type tabs */}
            <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:14 }}>
              {_dbtypes.map(dt => (
                <button key={dt} onClick={() => setActiveDb(dt)}
                  style={{ padding:'8px 18px', cursor:'pointer', border:'none', borderBottom:_activeDb===dt?`3px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'3px solid transparent', background:'transparent', marginBottom:-2, fontWeight:700, fontSize:13, color:_activeDb===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:6 }}>
                  <span style={{ fontSize:16 }}>{DB_ICONS[dt]||'🗄'}</span>
                  {DB_LABELS[dt]||dt}
                  <span style={{ fontSize:11, background:_activeDb===dt?(DB_COLORS[dt]||'#1d4ed8')+'18':'var(--bg3)', color:_activeDb===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', borderRadius:20, padding:'1px 8px', marginLeft:2 }}>
                    {_grouped[dt]?.length||0}
                  </span>
                </button>
              ))}
            </div>
            {/* App cards for active tab */}
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(200px,1fr))', gap:10 }}>
              {(_grouped[_activeDb]||[]).map(app => {
                const dt = app.dbtype || 'postgres'
                const selected = srcApp?.lable === app.lable
                return (
                  <div key={app.lable}
                    onClick={() => { setSrcApp(app); setForm(f => ({ ...f, targetLable: app.lable+'_converted', targetNewUser: (app.schema||app.lable)+'_new' })) }}
                    style={{ border:selected?`2px solid ${DB_COLORS[dt]}`:'1.5px solid var(--border)', borderRadius:10, padding:'12px 14px', cursor:'pointer', background:selected?`${DB_COLORS[dt]}10`:'var(--bg)', transition:'all .15s' }}>
                    <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:4 }}>
                      <span style={{ fontSize:18 }}>{DB_ICONS[dt]||'🗄'}</span>
                      <span style={{ fontWeight:700, fontSize:14 }}>{app.lable}</span>
                    </div>
                    <div style={{ fontSize:11, color:'var(--text3)' }}>{DB_LABELS[dt]||dt} · schema: {app.user||app.schema}</div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </Card>

      {srcApp && form.targetDbtype && srcApp.dbtype !== form.targetDbtype && (
        <div style={{ marginBottom:16, padding:'12px 16px', borderRadius:10, background:'#f0f9ff', border:'1px solid #bae6fd', fontSize:13, color:'#075985' }}>
          <div style={{ fontWeight:700, marginBottom:6 }}>Cross-DB Conversion Notes:</div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'4px 16px' }}>
            <div>📋 <strong>Views</strong> — SQL syntax rewritten for target DB</div>
            <div>⚡ <strong>Functions/Procedures</strong> — exported as SQL comments (manual rewrite needed)</div>
            <div>🔑 <strong>Constraints</strong> — PK, UNIQUE, NOT NULL, FK preserved</div>
            <div>🔢 <strong>Data Types</strong> — VARCHAR→VARCHAR2, TEXT→CLOB, BOOL→T/F</div>
            <div>📊 <strong>Sequences</strong> — converted to IDENTITY columns</div>
            <div>📄 <strong>Indexes</strong> — recreated with target-compatible syntax</div>
          </div>
        </div>
      )}

      {srcApp && (
        <>
          {/* Conversion arrow */}
          <div style={{ display:'flex', alignItems:'center', gap:16, marginBottom:24 }}>
            <div style={{ flex:1, padding:'12px 20px', borderRadius:10, border:`2px solid ${DB_COLORS[srcApp.dbtype||'postgres']}`, background:`${DB_COLORS[srcApp.dbtype||'postgres']}10`, display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:24 }}>{DB_ICONS[srcApp.dbtype||'postgres']}</span>
              <div>
                <div style={{ fontWeight:700 }}>{srcApp.lable}</div>
                <div style={{ fontSize:12, color:'var(--text3)' }}>{DB_LABELS[srcApp.dbtype||'postgres']}</div>
              </div>
            </div>
            <div style={{ fontSize:28, color:'var(--text3)' }}>→</div>
            <div style={{ flex:1, padding:'12px 20px', borderRadius:10, border:`2px solid ${DB_COLORS[form.targetDbtype]}`, background:`${DB_COLORS[form.targetDbtype]}10`, display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:24 }}>{DB_ICONS[form.targetDbtype]}</span>
              <div>
                <div style={{ fontWeight:700 }}>{form.targetLable||'—'}</div>
                <div style={{ fontSize:12, color:'var(--text3)' }}>{DB_LABELS[form.targetDbtype]}</div>
              </div>
            </div>
          </div>

          {/* Mode selector */}
          <Card style={{ marginBottom:16 }}>
            <div style={{ fontWeight:700, fontSize:15, marginBottom:14 }}>2. Conversion Mode</div>
            <div style={{ display:'flex', gap:12 }}>
              {([['full','📦 Full Convert','Schema + all data + views + functions'],['structure','🏗 Structure Only','Schema + CSS forms/pages only (no business data)']] as const).map(([mode,label,desc]) => (
                <div key={mode} onClick={() => setConvertMode(mode)}
                  style={{ flex:1, padding:'14px 16px', borderRadius:10, cursor:'pointer', border:convertMode===mode?'2px solid #6366f1':'1.5px solid var(--border)', background:convertMode===mode?'#6366f110':'var(--bg)', transition:'all .15s' }}>
                  <div style={{ fontWeight:700, fontSize:14, marginBottom:4 }}>{label}</div>
                  <div style={{ fontSize:12, color:'var(--text3)' }}>{desc}</div>
                </div>
              ))}
            </div>
            {convertMode === 'structure' && (
              <div style={{ marginTop:12, padding:'10px 14px', borderRadius:8, background:'#fef9c3', border:'1px solid #fde047', fontSize:12, color:'#713f12' }}>
                ⚠ Structure Only: exports CSS designer tables + DDL. Business data tables will be empty in target.
              </div>
            )}
          </Card>

          {/* Target config */}
          <Card style={{ marginBottom:24 }}>
            <div style={{ fontWeight:700, fontSize:15, marginBottom:16 }}>3. Target Database Configuration</div>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:14 }}>
              <div style={{ gridColumn:'1/-1' }}>
                <Field label="Target DB Type">
                  <select value={form.targetDbtype}
                    onChange={e => setForm(f => ({ ...f, targetDbtype: e.target.value, targetPort: DB_PORTS[e.target.value]||'5432' }))}
                    style={{ width:'100%', padding:'8px 12px', borderRadius:8, border:'1px solid var(--border)', fontSize:13 }}>
                    {Object.entries(DB_LABELS).map(([k,v]) => <option key={k} value={k}>{DB_ICONS[k]} {v}</option>)}
                  </select>
                </Field>
              </div>
              <div style={{ gridColumn:'1/-1' }}>
                <Field label="New App Label *">
                  <input value={form.targetLable} onChange={set('targetLable')} placeholder="e.g. MyApp_Oracle" required />
                </Field>
              </div>
              <Field label="Server *">
                <input value={form.targetServer} onChange={set('targetServer')} placeholder={form.targetDbtype==='oracle'?'127.0.0.1':'localhost'} />
                {form.targetDbtype==='oracle' && <div style={{fontSize:11,color:'#b45309',marginTop:3}}>⚠ Use 127.0.0.1 instead of localhost for Oracle</div>}
              </Field>
              <Field label="Port">
                <input value={form.targetPort} onChange={set('targetPort')} placeholder={DB_PORTS[form.targetDbtype]} />
              </Field>
              <div style={{ gridColumn:'1/-1' }}>
                <Field label={form.targetDbtype==='oracle'?'Service Name / SID *':'Database Name *'}>
                  <input value={form.targetService} onChange={set('targetService')} placeholder={form.targetDbtype==='oracle'?'xe':'postgres'} />
                </Field>
              </div>
              <Field label={form.targetDbtype==='oracle'?'Admin User *':'Superuser *'}>
                <input value={form.targetSuperUser} onChange={set('targetSuperUser')} placeholder={form.targetDbtype==='oracle'?'system':'postgres'} />
              </Field>
              <Field label="Superuser Password *">
                <input type="password" value={form.targetSuperPassword} onChange={set('targetSuperPassword')} />
              </Field>
              <Field label="New Schema / Role *">
                <input value={form.targetNewUser} onChange={set('targetNewUser')} placeholder="e.g. myapp_ora" />
              </Field>
              <Field label="Schema Password *">
                <input type="password" value={form.targetNewPassword} onChange={set('targetNewPassword')} />
              </Field>
            </div>
            <div style={{ marginTop:20, display:'flex', justifyContent:'flex-end' }}>
              <Btn onClick={startConvert} disabled={converting}
                style={{ background:'#6366f1', color:'#fff', padding:'10px 28px', fontSize:14, fontWeight:600 }}>
                {converting ? '⏳ Converting…' : '⚡ Start Conversion'}
              </Btn>
            </div>
          </Card>

          {/* Progress */}
          {(progress.length > 0 || converting) && (
            <Card>
              <div style={{ fontWeight:700, fontSize:15, marginBottom:12 }}>
                {done ? (error ? '❌ Conversion Failed' : '✅ Conversion Complete') : '⏳ Converting…'}
              </div>
              <div ref={logRef} style={{ background:'#f8fafc', borderRadius:8, border:'1px solid #e2e8f0', padding:12, maxHeight:360, overflowY:'auto', fontFamily:'monospace' }}>
                {progress.map((ev, i) => (
                  <div key={i} style={{ display:'flex', gap:12, alignItems:'flex-start', padding:'4px 0', borderBottom:'1px solid #f1f5f9' }}>
                    <span style={{ background:typeColor(ev.type)+'20', color:typeColor(ev.type), borderRadius:5, padding:'2px 7px', fontSize:10, fontWeight:700, whiteSpace:'nowrap', flexShrink:0, minWidth:80, textAlign:'center' }}>{typeBadge(ev.type)}</span>
                    <span style={{ fontSize:12, color:ev.type==='error'?'#dc2626':'#374151', flex:1 }}>
                      {ev.message}
                      {ev.count && ev.total ? <span style={{ color:'#94a3b8', marginLeft:8 }}>{ev.count}/{ev.total}</span> : null}
                      {ev.rows !== undefined ? <span style={{ color:'#94a3b8', marginLeft:8 }}>{ev.rows} rows</span> : null}
                    </span>
                  </div>
                ))}
              </div>
              {(done || error) && (
                <div style={{ marginTop:12 }}>
                  {done && !error && <ConvertCompareTable exportEvents={exportEvents} importEvents={importEvents} />}
                </div>
              )}
              {(done || error) && (
                <div style={{ marginTop:8, display:'flex', justifyContent:'flex-end', gap:10 }}>
                  <Btn variant="ghost" onClick={() => {
                    const txt = progress.map(e => `${typeBadge(e.type).padEnd(14)} ${e.message}`).join('\n')
                    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt],{type:'text/plain'}))
                    a.download = `${srcApp?.lable}_to_${form.targetLable}_convert.txt`; a.click()
                  }}>📄 Download Log</Btn>
                  {!error && <Btn style={{ background:'#16a34a', color:'#fff' }}
                    onClick={() => { setSrcApp(null); setProgress([]); setDone(false); setForm(emptyForm) }}>✅ Done</Btn>}
                  {error && <Btn variant="danger" onClick={() => startConvert()}>↻ Retry</Btn>}
                </div>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  )
}