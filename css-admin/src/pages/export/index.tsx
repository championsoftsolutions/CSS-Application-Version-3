import React, { useState, useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { getAppList, importApp, grantApp } from '../../api'
import api from '../../api/client'
import { PageHeader, Card, Btn, Field, Modal } from '../../components/ui'

interface App { lable: string; schema: string; dbtype?: string; user?: string }

const emptyImport = {
  lable: '', server: 'localhost', service: '', port: '5432',
  user: 'postgres', password: '', newUser: '', NewPassword: '',
  dbtype: 'postgres',
}

// ── Summary helpers ───────────────────────────────────────────────────────────
interface SumRow { ok: number; rows: number }
interface Summary { [key: string]: SumRow }

function buildSummary(events: Array<{type:string;name?:string;message?:string;rows?:number}>): Summary {
  const s: Summary = {
    sequences:{ok:0,rows:0}, css_tables:{ok:0,rows:0}, form_tables:{ok:0,rows:0},
    views:{ok:0,rows:0}, functions:{ok:0,rows:0}, procedures:{ok:0,rows:0},
    triggers:{ok:0,rows:0}, css_data:{ok:0,rows:0}, form_data:{ok:0,rows:0},
  }
  const CSS_TABLES = new Set(['cssforms','cssdocuments','cssdcfields','csspages','cssusers',
    'cssuseraccess','cssusergroups','cssconnections','cssiviews','cssfilldatas','cssfilldatamaps',
    'cssdashboards','csscardpermissions','cssauditlog','chat_room','chat_member','chat_message',
    'chat_read','csschatbot','dpdp_audit_log','dpdp_consent_log','dpdp_data_requests','notification_table'])
  for (const ev of events) {
    const t   = (ev.type||'').toLowerCase()
    const msg = (ev.message||ev.name||'').toLowerCase()
    const nm  = (ev.name||'').toLowerCase()
    if (t === 'sequence') s.sequences.ok++
    else if (t === 'view') s.views.ok++
    else if (t === 'trigger') { if (nm) s.triggers.ok++ }   // per-trigger events carry a name
    else if (t === 'function') {
      if (/procedure/i.test(msg)) s.procedures.ok++
      else if (/trigger/i.test(msg)) s.triggers.ok++
      else s.functions.ok++
    }
    else if (t === 'data' && nm) {
      const isCss = CSS_TABLES.has(nm)
      if (isCss) { s.css_data.ok++; s.css_data.rows += ev.rows||0 }
      else        { s.form_data.ok++; s.form_data.rows += ev.rows||0 }
    }
    else if ((t === 'ddl' || t === 'table' || t === 'schema') && nm) {
      const isCss = CSS_TABLES.has(nm)
      if (isCss) s.css_tables.ok++
      else s.form_tables.ok++
    }
  }
  return s
}

const SUMMARY_DEF = [
  { key:'sequences',   label:'Sequences'      },
  { key:'css_tables',  label:'CSS Tables'     },
  { key:'form_tables', label:'Form Tables'    },
  { key:'views',       label:'Views'          },
  { key:'procedures',  label:'Procedures'     },
  { key:'functions',   label:'Functions'      },
  { key:'triggers',    label:'Triggers'       },
  { key:'css_data',    label:'CSS Data Rows'  },
  { key:'form_data',   label:'Form Data Rows' },
]

function CompareTable({
  exportEvents, importEvents
}: {
  exportEvents?: Array<{type:string;name?:string;message?:string;rows?:number}>,
  importEvents?: Array<{type:string;name?:string;message?:string;rows?:number}>,
}) {
  const exp = exportEvents ? buildSummary(exportEvents) : null
  const imp = importEvents ? buildSummary(importEvents) : null
  if (!exp && !imp) return null
  const cell = (v: number, isRow?: boolean) =>
    v > 0 ? (isRow ? v.toLocaleString() : v) : <span style={{color:'#cbd5e1'}}>—</span>
  const thStyle: React.CSSProperties = {padding:'6px 12px',textAlign:'right',fontWeight:700,color:'#fff',fontSize:12}
  const tdObj: React.CSSProperties = {padding:'5px 10px',color:'#334155',fontSize:12,borderTop:'1px solid #f1f5f9'}
  const tdNum: React.CSSProperties = {padding:'5px 12px',textAlign:'right',fontSize:12,borderTop:'1px solid #f1f5f9'}
  return (
    <div style={{marginTop:12,border:'1px solid #e2e8f0',borderRadius:8,overflow:'hidden'}}>
      <table style={{width:'100%',borderCollapse:'collapse'}}>
        <thead>
          <tr style={{background:'#1e293b'}}>
            <th style={{...thStyle,textAlign:'left',width:'35%'}}>Object Type</th>
            {exp && <th style={thStyle} colSpan={2}>Export</th>}
            {imp && <th style={{...thStyle,background:'#1e40af'}} colSpan={2}>Import</th>}
          </tr>
          <tr style={{background:'#334155'}}>
            <th style={{...thStyle,textAlign:'left',fontSize:11}}>  </th>
            {exp && <><th style={{...thStyle,fontSize:11,color:'#94a3b8'}}>Count</th><th style={{...thStyle,fontSize:11,color:'#94a3b8'}}>Rows</th></>}
            {imp && <><th style={{...thStyle,fontSize:11,color:'#93c5fd',background:'#1e40af'}}>Count</th><th style={{...thStyle,fontSize:11,color:'#93c5fd',background:'#1e40af'}}>Rows</th></>}
          </tr>
        </thead>
        <tbody>
          {SUMMARY_DEF.map((row, i) => {
            const eVal = exp?.[row.key]; const iVal = imp?.[row.key]
            if ((eVal?.ok||0) === 0 && (iVal?.ok||0) === 0) return null
            const mismatch = exp && imp && eVal && iVal && eVal.ok !== iVal.ok
            return (
              <tr key={row.key} style={{background: i%2===0 ? '#fff' : '#f8fafc'}}>
                <td style={tdObj}>{row.label}</td>
                {exp && <><td style={{...tdNum,color:mismatch?'#dc2626':'#1d4ed8',fontWeight:600}}>{cell(eVal?.ok||0)}</td><td style={{...tdNum,color:'#64748b'}}>{cell(eVal?.rows||0,true)}</td></>}
                {imp && <><td style={{...tdNum,color:mismatch?'#dc2626':'#059669',fontWeight:600,background:'#f0f9ff'}}>{cell(iVal?.ok||0)}</td><td style={{...tdNum,color:'#64748b',background:'#f0f9ff'}}>{cell(iVal?.rows||0,true)}</td></>}
              </tr>
            )
          })}
          <tr style={{background:'#f0fdf4',borderTop:'2px solid #86efac'}}>
            <td style={{...tdObj,fontWeight:700,color:'#166534'}}>Total</td>
            {exp && <><td style={{...tdNum,fontWeight:700,color:'#166534'}}>{Object.values(exp).reduce((s,v)=>s+v.ok,0)}</td><td style={{...tdNum,fontWeight:700,color:'#166534'}}>{Object.values(exp).reduce((s,v)=>s+v.rows,0).toLocaleString()}</td></>}
            {imp && <><td style={{...tdNum,fontWeight:700,color:'#166534',background:'#f0f9ff'}}>{Object.values(imp).reduce((s,v)=>s+v.ok,0)}</td><td style={{...tdNum,fontWeight:700,color:'#166534',background:'#f0f9ff'}}>{Object.values(imp).reduce((s,v)=>s+v.rows,0).toLocaleString()}</td></>}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function SummaryTable({events,title}:{events:Array<{type:string;name?:string;message?:string;rows?:number}>;title:string}) {
  return <CompareTable exportEvents={events} />
}

// ── DB type grouping constants ────────────────────────────────────────────────
const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }

export default function ExportImport() {
  const [apps, setApps]             = useState<App[]>([])
  const [activeDb, setActiveDb]       = useState<string>('')
  const [loading, setLoading]       = useState(true)
  const [exporting, setExporting]   = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importing, setImporting]   = useState(false)
  const [connTesting, setConnTesting] = useState(false)
  const [connSteps, setConnSteps]     = useState<{ name: string; ok: boolean; message: string }[]>([])
  const [connTestedKey, setConnTestedKey] = useState('')
  const [form, setForm]             = useState(emptyImport)
  const [zipFile, setZipFile]       = useState<File | null>(null)
  const [zipInfo, setZipInfo]       = useState<any>(null)
  const fileRef    = useRef<HTMLInputElement>(null)
  const logScrollRef = useRef<HTMLDivElement>(null)

  const [importResult, setImportResult] = useState<{ type: 'success'|'error', message: string, detail?: string } | null>(null)
  const [grantOpen, setGrantOpen]   = useState(false)
  const [grantApp2, setGrantApp2]   = useState<App | null>(null)
  const [grantCreds, setGrantCreds] = useState({ user: 'postgres', password: '' })
  const [granting, setGranting]     = useState(false)

  useEffect(() => {
    api.get('/api/v3/app/apps').then(r => setApps(r.data?.apps ?? r.data ?? [])).catch(() => {}).finally(() => setLoading(false))
  }, [])

  const onZipSelect = async (file: File) => {
    setZipFile(file); setZipInfo(null)
    try {
      const { default: JSZip } = await import('jszip').catch(() => ({ default: null }))
      if (!JSZip) return
      const zip = await JSZip.loadAsync(file)
      const mf = zip.file('manifest.json')
      if (mf) {
        const txt = await mf.async('string')
        const mfData = JSON.parse(txt)
        setZipInfo(mfData)
        if (mfData.dbtype) setForm(f => ({ ...f, dbtype: mfData.dbtype }))
      }
    } catch (_) {}
  }

  const [exportProgress, setExportProgress] = React.useState<{
    app: string; mode: string; events: Array<{type:string;name?:string;message:string;count?:number;total?:number;rows?:number;phase?:string}>;
    done: boolean; token?: string; filename?: string; error?: string;
  } | null>(null)

  const [importProgress, setImportProgress] = React.useState<{
    events: Array<{type:string;name?:string;message:string;count?:number;total?:number;rows?:number}>;
    done: boolean; error?: string; result?: {lable:string;tables:number;rows:number;functions:number};
  } | null>(null)
  const logImportScrollRef = useRef<HTMLDivElement>(null)
  React.useEffect(() => { if (logImportScrollRef.current) logImportScrollRef.current.scrollTop = logImportScrollRef.current.scrollHeight }, [importProgress?.events?.length])
  React.useEffect(() => { if (logScrollRef.current) logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight }, [exportProgress?.events?.length])

  const handleExport = async (app: string, mode: 'full'|'structure') => {
    const key = `${app}:${mode}`
    setExporting(key)
    const label = mode === 'full' ? 'Full Export' : 'Structure Only'
    const toastId = toast.loading(`Exporting "${app}" (${label})…`)
    try {
      setExportProgress({ app, mode, events: [], done: false })
      const _authRaw = localStorage.getItem('css-auth') || '{}'
      const _authState = JSON.parse(_authRaw)
      const token = _authState?.token || _authState?.state?.token || ''
      const sseRes = await fetch(`/api/export/${app}/progress?mode=${mode}&token=${encodeURIComponent(token)}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!sseRes.ok || !sseRes.body) throw new Error('Export stream failed')
      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      await new Promise<void>((resolve, reject) => {
        const pump = async () => {
          try {
            while (true) {
              const { done: streamDone, value } = await reader.read()
              if (streamDone) { resolve(); break }
              buf += decoder.decode(value, { stream: true })
              const lines = buf.split("\n"); buf = lines.pop() ?? ''
              for (const line of lines) {
                if (!line.startsWith('data: ')) continue
                const ev = JSON.parse(line.slice(6))
                setExportProgress(prev => {
                  if (!prev) return prev
                  const events = [...prev.events, ev]
                  if (ev.type === 'done') { window.location.href = `/api/export/${app}/download/${ev.token}`; resolve(); return { ...prev, events, done: true, token: ev.token, filename: ev.filename } }
                  if (ev.type === 'error') { reject(new Error(ev.message)); return { ...prev, events, done: true, error: ev.message } }
                  return { ...prev, events }
                })
              }
            }
          } catch (e: any) { reject(e) }
        }
        pump()
      })
      toast.success('Export downloaded successfully', { id: toastId })
    } catch (err: any) {
      const msg = err.response?.data instanceof Blob
        ? await err.response.data.text().then((t: string) => { try { return JSON.parse(t).message } catch { return t } })
        : err.response?.data?.message || err.message || 'Export failed'
      toast.error(msg, { id: toastId })
    } finally { setExporting(null) }
  }

  // Import is allowed only after a successful test of the CURRENT connection details (any edit invalidates it)
  const connKey = JSON.stringify([form.dbtype, form.server, form.port, form.service, form.user, form.password, form.newUser])
  const connTested = connTestedKey === connKey
  const handleConnTest = async () => {
    setConnTesting(true); setConnSteps([]); setConnTestedKey('')
    try {
      const r = await api.post('/api/import/test-connection', form)
      setConnSteps(r.data.steps || [])
      if (r.data.success) setConnTestedKey(connKey)
    } catch (err: any) {
      setConnSteps([{ name: 'Test', ok: false, message: err.response?.data?.message || err.message }])
    } finally { setConnTesting(false) }
  }

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!connTested) return toast.error('Run Test Connection first')
    if (!zipFile) return toast.error('Select a ZIP file first')
    setImporting(true); setImportResult(null)
    try {
      const fd = new FormData()
      fd.append('file', zipFile)
      Object.entries(form).forEach(([k, v]) => fd.append(k, v))
      const startRes = await api.post('/api/import/start', fd, { timeout: 120_000 })
      const { token } = startRes.data
      if (!token) throw new Error('No import token received')
      setImportOpen(false)
      setImportProgress({ events: [], done: false })
      const _authRaw = localStorage.getItem('css-auth') || '{}'
      const _authState = JSON.parse(_authRaw)
      const jwtToken = _authState?.token || _authState?.state?.token || ''
      const sseRes = await fetch(`/api/import/progress/${token}?token=${encodeURIComponent(jwtToken)}`, { headers: { Authorization: `Bearer ${jwtToken}` } })
      if (!sseRes.ok || !sseRes.body) throw new Error('Import stream failed')
      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      await new Promise<void>((resolve, reject) => {
        const pump = async () => {
          try {
            while (true) {
              const { done: sd, value } = await reader.read()
              if (sd) { resolve(); break }
              buf += decoder.decode(value, { stream: true })
              const lines = buf.split('\n'); buf = lines.pop() ?? ''
              for (const line of lines) {
                if (!line.startsWith('data: ')) continue
                const ev = JSON.parse(line.slice(6))
                setImportProgress(prev => {
                  if (!prev) return prev
                  const events = [...prev.events, ev]
                  if (ev.type === 'done') { resolve(); api.get('/api/v3/app/apps').then(r => setApps(r.data?.apps ?? r.data ?? [])).catch(()=>{}); setZipFile(null); setZipInfo(null); setForm(emptyImport); return { ...prev, events, done: true, result: ev } }
                  if (ev.type === 'error') { reject(new Error(ev.message)); return { ...prev, events, done: true, error: ev.message } }
                  return { ...prev, events }
                })
              }
            }
          } catch(e: any) { reject(e) }
        }
        pump()
      })
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message || 'Import failed'
      toast.error(msg)
      setImportProgress(prev => prev ? { ...prev, done: true, error: msg } : null)
    } finally { setImporting(false) }
  }

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!grantApp2) return
    setGranting(true)
    const toastId = toast.loading(`Fixing grants for "${grantApp2.lable}"…`)
    try {
      const { data } = await grantApp(grantApp2.lable, grantCreds.user, grantCreds.password)
      toast.success(data.message, { id: toastId })
      setGrantOpen(false); setGrantApp2(null); setGrantCreds({ user:'postgres', password:'' })
    } catch (err: any) {
      toast.error(err.response?.data?.message || err.message || 'Failed', { id: toastId })
    } finally { setGranting(false) }
  }

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }))


  return (
    <div className="animate-in">
      <PageHeader
        title="Export / Import"
        subtitle="Download or restore application schemas"
        action={<Btn onClick={() => setImportOpen(true)}>⬆ Import from ZIP</Btn>}
      />

      {/* ── Export cards grouped by DB type ── */}
      {loading ? (
        <div style={{ color:'var(--text3)', padding:32, textAlign:'center' }}>Loading…</div>
      ) : apps.length === 0 ? (
        <div style={{ color:'var(--text3)', padding:32, textAlign:'center' }}>No applications found</div>
      ) : (
        <div>
          {/* ── Horizontal DB type tabs ── */}
          {(() => {
            const _grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
            const _dbtypes  = Object.keys(_grouped)
            const _activeDb = (activeDb && _grouped[activeDb]) ? activeDb : (_dbtypes[0]||'postgres')
            return (
              <div>
                <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:20 }}>
                  {_dbtypes.map(dt => (
                    <button key={dt} onClick={() => setActiveDb(dt)}
                      style={{ padding:'10px 20px', cursor:'pointer', border:'none', borderBottom:_activeDb===dt?`3px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'3px solid transparent', background:'transparent', marginBottom:-2, fontWeight:700, fontSize:13, color:_activeDb===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:6 }}>
                      <span style={{ fontSize:16 }}>{DB_ICONS[dt]||'🗄'}</span>
                      {DB_LABELS[dt]||dt}
                      <span style={{ fontSize:11, background:_activeDb===dt?(DB_COLORS[dt]||'#1d4ed8')+'18':'var(--bg3)', color:_activeDb===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', borderRadius:20, padding:'1px 8px', marginLeft:2 }}>{_grouped[dt].length}</span>
                    </button>
                  ))}
                </div>
                <div style={{ display:'grid', gap:20, gridTemplateColumns:'repeat(auto-fill,minmax(360px,1fr))' }}>
                  {(_grouped[_activeDb]||[]).map(app => (
                    <Card key={app.lable} style={{ padding:'24px', display:'flex', flexDirection:'column', gap:16, borderTop:`3px solid ${DB_COLORS[_activeDb]||'var(--accent)'}` }}>
                      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                        <div>
                          <div style={{ fontWeight:700, fontSize:16 }}>{DB_ICONS[app.dbtype||'postgres']} {app.lable}</div>
                          <div style={{ fontSize:11, color:'var(--text3)', fontFamily:'var(--font-mono)', marginTop:3 }}>schema: {app.schema || app.user || app.lable.toLowerCase()}</div>
                        </div>
                        <div style={{ width:40, height:40, borderRadius:'50%', background:'linear-gradient(135deg,var(--accent),var(--accent2))', display:'flex', alignItems:'center', justifyContent:'center', fontSize:18, color:'#fff' }}>⬡</div>
                      </div>
                      <div style={{ fontSize:12, color:'var(--text2)', background:'var(--bg3)', borderRadius:8, padding:'12px 14px', lineHeight:1.9 }}>
                        <div style={{ fontWeight:600, marginBottom:4, color:'var(--text)', fontSize:11, textTransform:'uppercase', letterSpacing:'.05em' }}>ZIP Contents</div>
                        <div>📄 <b>schema.sql</b> — tables, views, sequences, indexes</div>
                        <div>⚙️ &nbsp;functions &amp; stored procedures</div>
                        <div>📦 &nbsp;all table data <span style={{ color:'var(--text3)' }}>(Full only)</span></div>
                        <div>🗂 CSS tables + admin user <span style={{ color:'var(--text3)' }}>(Structure Only)</span></div>
                        <div>📁 {app.lable}.cssjs &amp; _appprops.json</div>
                        <div>📋 manifest.json</div>
                      </div>
                      <div style={{ display:'flex', gap:10 }}>
                        <Btn loading={exporting === `${app.lable}:full`} onClick={() => handleExport(app.lable, 'full')} style={{ flex:1, justifyContent:'center' }}>⬇ Full Export</Btn>
                        <Btn variant="ghost" loading={exporting === `${app.lable}:structure`} onClick={() => handleExport(app.lable, 'structure')} style={{ flex:1, justifyContent:'center' }}>⬇ Structure Only</Btn>
                        <Btn variant="ghost" onClick={() => { setGrantApp2(app); setGrantOpen(true) }} style={{ justifyContent:'center' }} title="Fix permission errors on imported apps">🔑</Btn>
                      </div>
                      <div style={{ fontSize:11, color:'var(--text3)', textAlign:'center' }}>Full = schema + all data &nbsp;·&nbsp; Structure Only = schema + CSS tables + admin user</div>
                    </Card>
                  ))}
                </div>
              </div>
            )
          })()}
        </div>
      )}


      {/* ── Export Progress Modal ── */}
      {exportProgress && (
        <div style={{ position:'fixed', inset:0, zIndex:1000, background:'rgba(100,116,139,0.25)', backdropFilter:'blur(6px)', display:'flex', alignItems:'flex-start', justifyContent:'center', padding:'60px 20px 20px' }}>
          <div style={{ background:'#fff', borderRadius:16, width:640, maxHeight:'85vh', display:'flex', flexDirection:'column', boxShadow:'0 24px 80px rgba(0,0,0,0.35)', overflow:'hidden' }}>
            <div style={{ padding:'18px 24px', borderBottom:'1px solid #f1f5f9', display:'flex', justifyContent:'space-between', alignItems:'center', background: exportProgress.error ? '#fef2f2' : exportProgress.done ? '#f0fdf4' : '#f8fafc' }}>
              <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                <div style={{ width:38, height:38, borderRadius:10, display:'flex', alignItems:'center', justifyContent:'center', fontSize:18, background: exportProgress.error ? '#fee2e2' : exportProgress.done ? '#dcfce7' : '#e0e7ff' }}>{exportProgress.error ? '❌' : exportProgress.done ? '✅' : '📦'}</div>
                <div>
                  <div style={{ fontSize:15, fontWeight:700, color:'#0f172a' }}>{exportProgress.error ? 'Export Failed' : exportProgress.done ? 'Export Complete' : 'Exporting Database…'}</div>
                  <div style={{ fontSize:12, color:'#64748b', marginTop:1 }}><span style={{ fontWeight:600, color:'#334155' }}>{exportProgress.app}</span>{' · '}{exportProgress.mode === 'full' ? 'Full Export' : 'Structure Only'}</div>
                </div>
              </div>
              {exportProgress.done && <button onClick={() => setExportProgress(null)} style={{ border:'1px solid #e2e8f0', background:'#fff', borderRadius:8, padding:'6px 16px', cursor:'pointer', fontSize:13, fontWeight:500, color:'#374151' }}>✕ Close</button>}
            </div>
            <div ref={logScrollRef} style={{ flex:1, overflowY:'auto', padding:'4px 0', background:'#f8fafc', minHeight:300, maxHeight:'55vh', scrollBehavior:'smooth' }}>
              {exportProgress.events.map((ev, i) => {
                const cfg: Record<string, {icon:string;bg:string;label:string;badge:string}> = {
                  start:{icon:'🚀',bg:'#ede9fe',label:'#5b21b6',badge:'#7c3aed'}, sequence:{icon:'🔢',bg:'#fef3c7',label:'#92400e',badge:'#d97706'},
                  table:{icon:'🗃',bg:'#ede9fe',label:'#4c1d95',badge:'#7c3aed'}, ddl:{icon:'🏗',bg:'#f3e8ff',label:'#6b21a8',badge:'#9333ea'},
                  view:{icon:'👁',bg:'#dbeafe',label:'#1e40af',badge:'#3b82f6'}, function:{icon:'⚡',bg:'#fce7f3',label:'#9d174d',badge:'#ec4899'},
                  trigger:{icon:'🔔',bg:'#ffe4e6',label:'#9f1239',badge:'#f43f5e'}, warn:{icon:'⚠️',bg:'#fffbeb',label:'#92400e',badge:'#f59e0b'},
                  file:{icon:'📄',bg:'#f0fdf4',label:'#166534',badge:'#22c55e'}, pack:{icon:'🗜',bg:'#fff7ed',label:'#9a3412',badge:'#f97316'},
                  done:{icon:'✅',bg:'#dcfce7',label:'#166534',badge:'#16a34a'}, error:{icon:'❌',bg:'#fee2e2',label:'#991b1b',badge:'#dc2626'},
                }
                const isData = ev.phase === 'data'; const isDdl = ev.type === 'table' && ev.phase === 'ddl'
                const cfgKey = isData ? 'file' : isDdl ? 'ddl' : ev.type
                const c = cfg[cfgKey] || {icon:'▸',bg:'#f1f5f9',label:'#475569',badge:'#94a3b8'}
                return (
                  <div key={i} style={{ display:'flex', alignItems:'center', gap:10, padding:'7px 20px', borderBottom:'1px solid #f1f5f9', background: i%2===0?'#fff':'#f8fafc', fontSize:13 }}>
                    <span style={{ minWidth:72, textAlign:'center', fontSize:10, fontWeight:700, letterSpacing:.5, padding:'2px 6px', borderRadius:5, textTransform:'uppercase', background:c.bg, color:c.badge }}>{c.icon} {isData?'DATA':isDdl?'DDL':ev.type.toUpperCase()}</span>
                    <span title={ev.message || ev.name} style={{ flex:1, fontWeight:500, color:c.label, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:(ev.type==='warn'||ev.type==='error')?'normal':'nowrap', wordBreak:(ev.type==='warn'||ev.type==='error')?'break-word':'normal' }}>{(ev.type==='warn'||ev.type==='error') ? (ev.message || ev.name) : (ev.name || ev.message)}</span>
                    {ev.total && ev.count && <span style={{ fontSize:11, color:'#94a3b8', background:'#f1f5f9', borderRadius:20, padding:'1px 8px', flexShrink:0 }}>{ev.count} / {ev.total}</span>}
                    {ev.rows !== undefined && isData && <span style={{ fontSize:11, fontWeight:600, color:ev.rows>0?'#3b82f6':'#94a3b8', background:ev.rows>0?'#dbeafe':'#f1f5f9', borderRadius:20, padding:'1px 8px', flexShrink:0 }}>{ev.rows.toLocaleString()} rows</span>}
                  </div>
                )
              })}
              {!exportProgress.done && <div style={{ padding:'10px 20px', display:'flex', alignItems:'center', gap:10, color:'#64748b', fontSize:13 }}><div style={{ display:'flex', gap:4 }}>{[0,1,2].map(n => <div key={n} style={{ width:6, height:6, borderRadius:'50%', background:'#3b82f6', animation:`bounce 1.2s ease-in-out ${n*0.15}s infinite` }}/>)}</div>Processing…</div>}
            </div>
            {exportProgress.done && (
              <div style={{ padding:'14px 24px', borderTop:'1px solid #f1f5f9', background: exportProgress.error ? '#fef2f2' : '#f0fdf4', display:'flex', alignItems:'center', gap:10 }}>
                {exportProgress.error ? <span style={{ fontSize:13, color:'#dc2626', fontWeight:500 }}>❌ {exportProgress.error}</span> : (
                  <>
                    <div style={{ flex:1 }}><div style={{ fontSize:13, color:'#166534', fontWeight:500, marginBottom:6 }}>✅ <strong>{exportProgress.filename}</strong> — Download started automatically</div></div>
                    <button onClick={() => { const lines = exportProgress.events.map(ev => { const type=(ev.phase==='data'?'DATA':ev.type.toUpperCase()).padEnd(10); const name=(ev.name||ev.message||'').padEnd(40); const extra=ev.total&&ev.count?`${ev.count}/${ev.total}`:ev.rows!==undefined?`${ev.rows} rows`:''; return `${type} ${name} ${extra}` }); const txt=['CSS Platform V3 — Export Log',`App    : ${exportProgress.app}`,`Mode   : ${exportProgress.mode}`,`File   : ${exportProgress.filename}`,`Date   : ${new Date().toISOString()}`,'─'.repeat(60),...lines,'─'.repeat(60),`Total events: ${exportProgress.events.length}`].join('\n'); const blob=new Blob([txt],{type:'text/plain'}); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=`${exportProgress.app}_export_log.txt`; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url) }} style={{ border:'1px solid #6366f1', background:'#6366f1', color:'#fff', borderRadius:8, padding:'6px 14px', cursor:'pointer', fontSize:13, fontWeight:500 }}>📄 Log</button>
                    <button onClick={() => { window.location.href = `/api/export/${exportProgress.app}/download/${exportProgress.token}` }} style={{ border:'1px solid #16a34a', background:'#16a34a', color:'#fff', borderRadius:8, padding:'6px 14px', cursor:'pointer', fontSize:13, fontWeight:500 }}>⬇ ZIP</button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Import Progress Modal ── */}
      {importProgress && (
        <div style={{ position:'fixed', inset:0, zIndex:1001, background:'rgba(100,116,139,0.25)', backdropFilter:'blur(6px)', display:'flex', alignItems:'flex-start', justifyContent:'center', padding:'60px 20px 20px' }}>
          <div style={{ background:'#fff', borderRadius:16, width:640, maxHeight:'85vh', display:'flex', flexDirection:'column', boxShadow:'0 24px 80px rgba(0,0,0,0.35)', overflow:'hidden' }}>
            <div style={{ padding:'18px 24px', borderBottom:'1px solid #f1f5f9', display:'flex', justifyContent:'space-between', alignItems:'center', background: importProgress.error ? '#fef2f2' : importProgress.done ? '#f0fdf4' : '#f8fafc' }}>
              <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                <div style={{ width:38, height:38, borderRadius:10, display:'flex', alignItems:'center', justifyContent:'center', fontSize:18, background: importProgress.error ? '#fee2e2' : importProgress.done ? '#dcfce7' : '#dbeafe' }}>{importProgress.error ? '❌' : importProgress.done ? '✅' : '📥'}</div>
                <div>
                  <div style={{ fontSize:15, fontWeight:700, color:'#0f172a' }}>{importProgress.error ? 'Import Failed' : importProgress.done ? 'Import Complete' : 'Importing Application…'}</div>
                  <div style={{ fontSize:12, color:'#64748b', marginTop:1 }}>{importProgress.result?.lable || form.lable}{importProgress.done && !importProgress.error && ` · ${importProgress.result?.tables} tables · ${importProgress.result?.rows?.toLocaleString()} rows`}</div>
                </div>
              </div>
              {importProgress.done && <button onClick={() => setImportProgress(null)} style={{ border:'1px solid #e2e8f0', background:'#fff', borderRadius:8, padding:'6px 16px', cursor:'pointer', fontSize:13, fontWeight:500, color:'#374151' }}>✕ Close</button>}
            </div>
            <div ref={logImportScrollRef} style={{ flex:1, overflowY:'auto', padding:'4px 0', background:'#f8fafc', minHeight:300, maxHeight:'55vh', scrollBehavior:'smooth' }}>
              {importProgress.events.map((ev, i) => {
                const cfgI: Record<string,{icon:string;bg:string;label:string;badge:string}> = {
                  start:{icon:'🚀',bg:'#ede9fe',label:'#5b21b6',badge:'#7c3aed'}, extract:{icon:'📂',bg:'#fef3c7',label:'#92400e',badge:'#d97706'},
                  read:{icon:'📖',bg:'#dbeafe',label:'#1e40af',badge:'#3b82f6'}, schema:{icon:'🏗',bg:'#f3e8ff',label:'#6b21a8',badge:'#9333ea'},
                  ddl:{icon:'🏗',bg:'#f3e8ff',label:'#6b21a8',badge:'#9333ea'}, function:{icon:'⚡',bg:'#fce7f3',label:'#9d174d',badge:'#ec4899'},
                  data:{icon:'🗃',bg:'#dcfce7',label:'#166534',badge:'#22c55e'}, ownership:{icon:'🔑',bg:'#fff7ed',label:'#9a3412',badge:'#f97316'},
                  grants:{icon:'🔓',bg:'#f0f9ff',label:'#075985',badge:'#0ea5e9'}, files:{icon:'📄',bg:'#f0fdf4',label:'#166534',badge:'#22c55e'},
                  scheduler:{icon:'⏱',bg:'#fef9c3',label:'#854d0e',badge:'#ca8a04'}, warn:{icon:'⚠️',bg:'#fffbeb',label:'#92400e',badge:'#f59e0b'},
                  view:{icon:'👁',bg:'#dbeafe',label:'#1e40af',badge:'#3b82f6'},
                  trigger:{icon:'🔔',bg:'#ffe4e6',label:'#9f1239',badge:'#f43f5e'}, done:{icon:'✅',bg:'#dcfce7',label:'#166534',badge:'#16a34a'}, error:{icon:'❌',bg:'#fee2e2',label:'#991b1b',badge:'#dc2626'},
                }
                const c = cfgI[ev.type] || {icon:'▸',bg:'#f1f5f9',label:'#475569',badge:'#94a3b8'}
                return (
                  <div key={i} style={{ display:'flex', alignItems:'center', gap:10, padding:'7px 20px', borderBottom:'1px solid #f1f5f9', background:i%2===0?'#fff':'#f8fafc', fontSize:13 }}>
                    <span style={{ minWidth:80, textAlign:'center', fontSize:10, fontWeight:700, letterSpacing:.5, padding:'2px 6px', borderRadius:5, textTransform:'uppercase', background:c.bg, color:c.badge }}>{c.icon} {ev.type}</span>
                    {/* warn / error: the reason is in `message` — never hide it behind the bare name */}
                    <span title={ev.message || ev.name} style={{ flex:1, fontWeight:500, color:c.label,
                      overflow:'hidden', textOverflow:'ellipsis',
                      whiteSpace:(ev.type==='warn'||ev.type==='error')?'normal':'nowrap',
                      wordBreak:(ev.type==='warn'||ev.type==='error')?'break-word':'normal' }}>
                      {(ev.type==='warn'||ev.type==='error') ? (ev.message || ev.name) : (ev.name || ev.message)}</span>
                    {ev.total && ev.count && <span style={{ fontSize:11, color:'#94a3b8', background:'#f1f5f9', borderRadius:20, padding:'1px 8px', flexShrink:0 }}>{ev.count}/{ev.total}</span>}
                    {ev.rows !== undefined && ev.type==='data' && <span style={{ fontSize:11, fontWeight:600, color:ev.rows>0?'#3b82f6':'#94a3b8', background:ev.rows>0?'#dbeafe':'#f1f5f9', borderRadius:20, padding:'1px 8px', flexShrink:0 }}>{ev.rows.toLocaleString()} rows</span>}
                  </div>
                )
              })}
              {!importProgress.done && <div style={{ padding:'10px 20px', display:'flex', alignItems:'center', gap:10, color:'#64748b', fontSize:13 }}><div style={{ display:'flex', gap:4 }}>{[0,1,2].map(n => <div key={n} style={{ width:6, height:6, borderRadius:'50%', background:'#3b82f6', animation:`bounce 1.2s ease-in-out ${n*0.15}s infinite` }}/>)}</div>Processing…</div>}
            </div>
            {importProgress.done && (
              <div style={{ padding:'14px 24px', borderTop:'1px solid #f1f5f9', background: importProgress.error ? '#fef2f2' : '#f0fdf4', display:'flex', alignItems:'center', gap:10 }}>
                {importProgress.error
                  ? <span style={{ fontSize:13, color:'#dc2626', fontWeight:500, flex:1 }}>❌ {importProgress.error}</span>
                  : <div style={{ flex:1 }}><div style={{ fontSize:13, color:'#166534', fontWeight:500, marginBottom:6 }}>✅ Application <strong>{importProgress.result?.lable}</strong> imported — {importProgress.result?.rows?.toLocaleString()} rows across {importProgress.result?.tables} tables</div></div>
                }
                <button onClick={() => { const lines = importProgress.events.map(ev => { const type=ev.type.toUpperCase().padEnd(12); const name=((ev.type==='warn'||ev.type==='error' ? (ev.message||ev.name) : (ev.name||ev.message))||'').padEnd(45); const extra=ev.total&&ev.count?`${ev.count}/${ev.total}`:ev.rows!==undefined?`${ev.rows} rows`:''; return `${type} ${name} ${extra}` }); const txt=['CSS Platform V3 — Import Log',`App    : ${importProgress.result?.lable || form.lable}`,`Schema : ${importProgress.result?.lable || form.lable}`,`Date   : ${new Date().toISOString()}`,`Tables : ${importProgress.result?.tables ?? '-'}`,`Rows   : ${importProgress.result?.rows?.toLocaleString() ?? '-'}`,'─'.repeat(60),...lines,'─'.repeat(60),`Total events: ${importProgress.events.length}`,importProgress.error?`ERROR: ${importProgress.error}`:'Status: SUCCESS'].join('\n'); const blob=new Blob([txt],{type:'text/plain'}); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=`${importProgress.result?.lable||form.lable}_import_log.txt`; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url) }} style={{ border:'1px solid #6366f1', background:'#6366f1', color:'#fff', borderRadius:8, padding:'6px 14px', cursor:'pointer', fontSize:13, fontWeight:500, flexShrink:0 }}>📄 Log</button>
              </div>
            )}
          </div>
        </div>
      )}

      <style>{`@keyframes bounce { 0%,80%,100% { transform: translateY(0); opacity:.4; } 40% { transform: translateY(-6px); opacity:1; } }`}</style>

      {/* ── Import modal ── */}
      <Modal open={importOpen} onClose={() => { setImportOpen(false); setZipFile(null); setZipInfo(null); setImportResult(null) }} title="Import Application from ZIP" width={560}>
        <form onSubmit={handleImport}>
          {importResult && (
            <div style={{ marginBottom:16, padding:'12px 16px', borderRadius:8, background:importResult.type==='success'?'rgba(34,197,94,.08)':'rgba(239,68,68,.08)', border:`1px solid ${importResult.type==='success'?'rgba(34,197,94,.3)':'rgba(239,68,68,.3)'}` }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:importResult.detail?6:0 }}>
                <span style={{ fontSize:16 }}>{importResult.type==='success'?'✅':'❌'}</span>
                <span style={{ fontWeight:600, fontSize:13, color:importResult.type==='success'?'#16a34a':'#dc2626' }}>{importResult.message}</span>
              </div>
              {importResult.detail && <div style={{ fontSize:12, color:'var(--text2)', fontFamily:'var(--font-mono)', lineHeight:1.6, marginTop:4 }}>{importResult.detail}</div>}
            </div>
          )}
          <div style={{ marginBottom:20 }}>
            <div style={{ fontSize:13, fontWeight:600, marginBottom:8 }}>Export ZIP File</div>
            <div onClick={() => fileRef.current?.click()} style={{ border:`2px dashed var(--border)`, borderRadius:10, padding:'20px', textAlign:'center', cursor:'pointer', background:zipFile?'var(--bg3)':'transparent', transition:'all .15s' }} onMouseEnter={e => (e.currentTarget.style.borderColor='var(--accent)')} onMouseLeave={e => (e.currentTarget.style.borderColor='var(--border)')}>
              <div style={{ fontSize:28, marginBottom:6 }}>📦</div>
              {zipFile ? <div><div style={{ fontWeight:600, fontSize:13 }}>{zipFile.name}</div><div style={{ fontSize:11, color:'var(--text3)' }}>{(zipFile.size/1024/1024).toFixed(1)} MB</div></div> : <div style={{ color:'var(--text3)', fontSize:13 }}>Click to select a CSS V3 export ZIP</div>}
            </div>
            <input ref={fileRef} type="file" accept=".zip" style={{ display:'none' }} onChange={e => e.target.files?.[0] && onZipSelect(e.target.files[0])} />
          </div>
          {zipInfo && (
            <div style={{ fontSize:12, background:'rgba(34,197,94,.08)', border:'1px solid rgba(34,197,94,.2)', borderRadius:8, padding:'10px 14px', marginBottom:16, lineHeight:1.8 }}>
              <div style={{ fontWeight:700, color:'var(--success)', marginBottom:4 }}>✓ Valid Export ZIP</div>
              <div>Original app: <b>{zipInfo.app}</b> &nbsp;·&nbsp; Schema: <b>{zipInfo.schema}</b></div>
              <div>Exported: {new Date(zipInfo.exportedAt).toLocaleString()}</div>
              <div>Mode: <b>{zipInfo.mode==="structure"?"Structure Only":zipInfo.mode==="ddl"?"DDL Only":"Full Export"}</b></div>
              {zipInfo.encrypted && <div>🔒 <b>Encrypted</b> (AES-256-CBC)</div>}
            </div>
          )}
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
            <div style={{ gridColumn:'1/-1' }}><Field label="New App Label *"><input value={form.lable} onChange={set('lable')} placeholder="e.g. pos2" required /></Field></div>
            <div style={{ gridColumn:'1/-1' }}>
              <Field label="DB Type *">
                <select value={form.dbtype} onChange={e => setForm(f => ({ ...f, dbtype: e.target.value }))} style={{ width:'100%', padding:'8px 12px', borderRadius:8, border:'1px solid #e2e8f0', fontSize:13 }}>
                  <option value="postgres">PostgreSQL</option><option value="oracle">Oracle</option><option value="mssql">SQL Server (MSSQL)</option><option value="mysql">MySQL / MariaDB</option>
                </select>
              </Field>
            </div>
            <Field label="DB Host *"><input value={form.server} onChange={set('server')} placeholder="localhost" required /></Field>
            <Field label="Port"><input value={form.port} onChange={set('port')} placeholder={form.dbtype==='oracle'?'1521':form.dbtype==='mssql'?'1433':form.dbtype==='mysql'?'3306':'5432'} /></Field>
            <div style={{ gridColumn:'1/-1' }}><Field label={form.dbtype==='oracle'?'Service Name / SID *':'Database Name *'}><input value={form.service} onChange={set('service')} placeholder={form.dbtype==='oracle'?'xe':form.dbtype==='mssql'?'master':form.dbtype==='mysql'?'mysql':'postgres'} required /></Field></div>
            <Field label={form.dbtype==='oracle'?'Admin User *':'Superuser *'}><input value={form.user} onChange={set('user')} placeholder={form.dbtype==='oracle'?'system':form.dbtype==='mssql'?'sa':form.dbtype==='mysql'?'root':'postgres'} required /></Field>
            <Field label="Superuser Password *"><input type="password" value={form.password} onChange={set('password')} placeholder="••••••••" required /></Field>
            <Field label="New Schema/Role *"><input value={form.newUser} onChange={set('newUser')} placeholder="pos2" required /></Field>
            <Field label="Schema Password *"><input type="password" value={form.NewPassword} onChange={set('NewPassword')} placeholder="••••••••" required /></Field>
          </div>
          {connSteps.length > 0 && (
            <div style={{ marginTop:16, padding:'10px 12px', borderRadius:8, border:'1px solid var(--border)', fontSize:12, lineHeight:1.7 }}>
              {connSteps.map(x => (
                <div key={x.name} style={{ color: x.ok ? 'var(--success)' : 'var(--danger, #dc2626)' }}>
                  {x.ok ? '✔' : '✖'} <strong>{x.name}</strong> — {x.message}
                </div>
              ))}
            </div>
          )}
          <div style={{ display:'flex', gap:10, justifyContent:'flex-end', marginTop:20 }}>
            <Btn variant="ghost" type="button" onClick={() => setImportOpen(false)}>Cancel</Btn>
            <Btn variant="ghost" type="button" loading={connTesting} onClick={handleConnTest}
              disabled={!form.server || !form.service || !form.user || !form.password || !form.newUser}>
              {connTested ? '✔ Tested' : 'Test Connection'}
            </Btn>
            <Btn type="submit" loading={importing} disabled={!connTested || !zipFile}>⬆ Import Application</Btn>
          </div>
        </form>
      </Modal>

      {/* ── Fix Grants modal ── */}
      <Modal open={grantOpen} onClose={() => setGrantOpen(false)} title={`Fix Permissions — ${grantApp2?.lable}`} width={420}>
        <div style={{ fontSize:13, color:'var(--text2)', marginBottom:16, lineHeight:1.7 }}>Grants <code>ALL PRIVILEGES</code> on all tables, sequences and functions in schema <b>{grantApp2?.schema || grantApp2?.lable}</b> to the schema role. Use this to fix <b>permission denied</b> errors after importing.</div>
        <form onSubmit={handleGrant}>
          <Field label="Superuser"><input value={grantCreds.user} onChange={e => setGrantCreds(g => ({ ...g, user: e.target.value }))} placeholder="postgres" required /></Field>
          <Field label="Superuser Password"><input type="password" value={grantCreds.password} onChange={e => setGrantCreds(g => ({ ...g, password: e.target.value }))} placeholder="••••••••" required /></Field>
          <div style={{ display:'flex', gap:10, justifyContent:'flex-end', marginTop:16 }}>
            <Btn variant="ghost" type="button" onClick={() => setGrantOpen(false)}>Cancel</Btn>
            <Btn type="submit" loading={granting}>🔑 Fix Grants</Btn>
          </div>
        </form>
      </Modal>
    </div>
  )
}