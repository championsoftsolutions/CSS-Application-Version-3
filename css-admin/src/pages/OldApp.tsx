import { useState } from 'react'
import api from '../api/client'
import { Btn, Field, PageHeader } from '../components/ui'
import toast from 'react-hot-toast'

interface OldAppForm {
  lable:         string
  dbtype:        string
  connectString: string
  user:          string
  password:      string
  screenName:    string
}

const empty: OldAppForm = {
  lable: '', dbtype: 'oracle', connectString: '', user: '', password: '', screenName: '',
}

interface ScreenOption { caption: string; name: string }
interface ViewOption   { rname: string; rcaption: string }

type Tab = 'forms' | 'views'

export default function OldApp() {
  const [tab, setTab]               = useState<Tab>('forms')

  // ── Connection state (shared) ─────────────────────────────────────────────
  const [form, setForm]             = useState<OldAppForm>(empty)
  const [testing, setTesting]       = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null)
  const [testPassed, setTestPassed] = useState(false)

  // ── Forms tab ─────────────────────────────────────────────────────────────
  const [screens, setScreens]           = useState<ScreenOption[]>([])
  const [screenSearch, setScreenSearch] = useState('')
  const [loadingScreens, setLoadingScreens] = useState(false)
  const [saving, setSaving]             = useState(false)
  const [preview, setPreview]           = useState<any>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [showFullPreview, setShowFullPreview] = useState(false)
  const [apps, setApps]                 = useState<{lable:string; user:string; dbtype?:string; server?:string}[]>([])
  const [targetApp, setTargetApp]       = useState('')
  const [importing, setImporting]       = useState(false)

  // ── Views tab ─────────────────────────────────────────────────────────────
  const [views, setViews]               = useState<ViewOption[]>([])
  const [viewSearch, setViewSearch]     = useState('')
  const [loadingViews, setLoadingViews] = useState(false)
  const [selectedView, setSelectedView] = useState<ViewOption | null>(null)
  const [viewPreview, setViewPreview]   = useState<any>(null)
  const [loadingViewPreview, setLoadingViewPreview] = useState(false)
  const [targetViewApp, setTargetViewApp] = useState('')
  const [importingView, setImportingView] = useState(false)

  const set = (k: keyof OldAppForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }))
    if (k !== 'screenName' && k !== 'lable') {
      setTestPassed(false); setTestResult(null); setScreens([]); setViews([])
    }
  }

  const parseCS = (cs: string) => {
    const match = cs.trim().match(/^([^:\\/]+):?(\d+)?[\\/:](.+)$/)
    return {
      server:  match ? match[1] : cs,
      port:    match?.[2] || (form.dbtype === 'oracle' ? '1521' : '5432'),
      service: match ? match[3] : cs,
    }
  }

  const handleTest = async () => {
    setTesting(true); setTestResult(null); setScreens([]); setViews([])
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/testconnection', {
        dbtype: form.dbtype, server, port, service, user: form.user, password: form.password,
      })
      setTestResult({ ok: data.success, msg: data.message })
      if (data.success) {
        setTestPassed(true)
        if (tab === 'forms') loadScreens()
        else loadViews()
      }
    } catch (err: any) {
      setTestResult({ ok: false, msg: err.response?.data?.message || 'Test failed' })
    } finally { setTesting(false) }
  }

  const loadApps = async () => {
    try {
      const { data } = await api.get('/api/v3/app/list')
      setApps(data.apps ?? data ?? [])
    } catch {}
  }

  // ── Forms tab logic ────────────────────────────────────────────────────────
  const loadScreens = async () => {
    setLoadingScreens(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      // New route: SELECT NAME, CAPTION FROM TSTRUCTS ORDER BY CREATEDON
      const { data } = await api.post('/api/v3/app/previewtstructs', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password,
        // no screenName → returns full list ordered by CREATEDON
      })
      if (data.success) {
        setScreens((data.rows ?? []).map((r: any) => ({
          caption: r.caption ?? r.CAPTION ?? '',
          name:    r.name    ?? r.NAME    ?? '',
        })))
      } else { toast.error(data.message || 'Failed to load screens') }
    } catch { toast.error('Failed to load screens') }
    finally { setLoadingScreens(false) }
  }

  const loadPreview = async (name: string) => {
    if (!name) { setPreview(null); return }
    setLoadingPreview(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/previewtstructs', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password, screenName: name,
      })
      if (data.success && data.propsJson) {
        setPreview(data.propsJson)
      } else if (data.success && data.propsError) {
        toast.error(`⚠ ${data.name}: ${data.propsError}`)
        setPreview(null)
      } else if (data.success) {
        setPreview({ _raw: true, preview: data.propsPreview, name: data.name, caption: data.caption })
      } else {
        toast.error(data.message || 'Failed to load screen')
        setPreview(null)
      }
    } catch (e: any) {
      toast.error(e?.response?.data?.message || 'Preview failed')
      setPreview(null)
    } finally {
      setLoadingPreview(false)
    }
  }

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!testPassed)      { toast.error('Please test the connection first'); return }
    if (!form.screenName) { toast.error('Please select a screen'); return }
    if (!form.lable)      { toast.error('Please enter an application label'); return }
    setSaving(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/linkoldapp', {
        lable: form.lable, dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password, screenName: form.screenName,
      })
      if (data.success) {
        toast.success(`✓ ${data.message} — ${data.documentCount} DCs, ${data.fieldCount} fields`)
        if (data.scheme) {
          const blob = new Blob([JSON.stringify(data.scheme, null, 2)], { type: 'application/json' })
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
          a.download = `${form.screenName}.json`; a.click(); URL.revokeObjectURL(a.href)
        }
        setForm(empty); setTestPassed(false); setTestResult(null); setScreens([]); setPreview(null)
      } else { toast.error(data.message || 'Link failed') }
    } catch (err: any) { toast.error(err.response?.data?.message || 'Link failed') }
    finally { setSaving(false) }
  }

  // ── Views tab logic ────────────────────────────────────────────────────────
  const loadViews = async () => {
    setLoadingViews(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/queryoldiviews', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password,
      })
      if (data.success) {
        setViews((data.rows ?? []).map((r: any) => ({
          rname:    r.rname    ?? r.RNAME    ?? '',
          rcaption: r.rcaption ?? r.RCAPTION ?? '',
        })))
      } else { toast.error(data.message || 'Failed to load views') }
    } catch { toast.error('Failed to load views') }
    finally { setLoadingViews(false) }
  }

  const loadViewPreview = async (v: ViewOption) => {
    setSelectedView(v); setViewPreview(null)
    setLoadingViewPreview(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/previewoldiview', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password, rname: v.rname,
      })
      if (data.success) setViewPreview(data)
      else toast.error(data.message || 'Preview failed')
    } catch { toast.error('Preview failed') }
    finally { setLoadingViewPreview(false) }
  }

  const importView = async () => {
    if (!selectedView || !targetViewApp) { toast.error('Select a view and target app'); return }
    setImportingView(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/importoldiview', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password,
        rname: selectedView.rname, targetApp: targetViewApp,
      })
      if (data.success) toast.success(`✓ ${data.message}`)
      else toast.error(data.message || 'Import failed')
    } catch (err: any) { toast.error(err.response?.data?.message || 'Import failed') }
    finally { setImportingView(false) }
  }

  // ── Full preview modal ─────────────────────────────────────────────────────
  const FullPreviewModal = () => {
    if (!showFullPreview || !preview) return null
    const docs: any[] = preview?.documents ?? []
    const totalFields = docs.reduce((a: number, d: any) => a + (d.fields?.length ?? 0), 0)
    const selectedScreen = screens.find(s => s.name === form.screenName)
    const allCols = ['#', 'Field', 'Caption', 'Type', 'W', 'Mode', 'Expr', 'Hidden', 'RO', 'Null', 'Ref', 'Fill / SQL']
    return (
      <div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(0,0,0,.6)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ background: 'var(--bg)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '12px 20px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16 }}>{selectedScreen?.caption ?? preview?.name}</div>
              <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{form.screenName} · {totalFields} fields · {docs.length} documents</div>
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center' }}>
              <select value={targetApp} onChange={e => setTargetApp(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)', minWidth: 180 }}>
                <option value="">— Select Application —</option>
                {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype === 'oracle' ? '🔶' : '🐘'} {a.lable}</option>)}
              </select>
              <Btn type="button" loading={importing} disabled={!targetApp}
                onClick={async () => {
                  if (!targetApp) return
                  setImporting(true)
                  try {
                    // Use parsed propsJson (PROPS blob) if available, else linkoldapp fallback
                    if (preview?.documents?.length) {
                      const { data } = await api.post('/api/v3/app/saveschemefromprops', {
                        lable: targetApp, scheme: preview,
                      })
                      if (data.success) {
                        toast.success(`✓ ${data.message} (${data.documentCount} DCs, ${data.fieldCount} fields)`)
                        setShowFullPreview(false)
                      } else toast.error(data.message || 'Save failed')
                    } else {
                      // Fallback: AXPFLDS join
                      const { data } = await api.post('/api/v3/app/linkoldapp', {
                        lable: targetApp, screenName: form.screenName,
                        dbtype: form.dbtype, ...parseCS(form.connectString),
                        user: form.user, password: form.password,
                      })
                      if (data.success) { toast.success(`Scheme saved to "${targetApp}"`); setShowFullPreview(false) }
                      else toast.error(data.message || 'Failed')
                    }
                  } catch (err: any) { toast.error(err.response?.data?.message || 'Failed') }
                  finally { setImporting(false) }
                }}>
                💾 Save to App
              </Btn>
              <Btn type="button" variant="ghost" onClick={() => setShowFullPreview(false)}>✕ Close</Btn>
            </div>
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
            {docs.map((doc: any, di: number) => {
              const isGrid = doc.asGrid ?? false
              const fields: any[] = doc.fields ?? []
              return (
                <div key={di} style={{ marginBottom: 28 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <span style={{ fontWeight: 800, fontSize: 14, fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{(doc.name ?? '').toUpperCase()}</span>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{doc.caption}</span>
                    <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, background: isGrid ? '#dbeafe' : '#dcfce7', color: isGrid ? '#1d4ed8' : '#15803d', fontWeight: 600 }}>{isGrid ? '▦ Grid' : '≡ Header'}</span>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', background: 'var(--bg3)', padding: '2px 8px', borderRadius: 4 }}>{doc.tableName}</span>
                    <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>{fields.length} fields</span>
                  </div>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead><tr style={{ background: 'var(--bg3)' }}>
                        {allCols.map(h => <th key={h} style={{ padding: '6px 8px', textAlign: 'left', fontWeight: 600, color: 'var(--text2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontSize: 10, borderRight: '1px solid var(--border)', textTransform: 'uppercase' }}>{h}</th>)}
                      </tr></thead>
                      <tbody>{fields.map((f: any, fi: number) => {
                        const m = f.modeOfEntry ?? ''
                        const mc = m === 'Select' ? { bg:'#dbeafe', color:'#1d4ed8' } : m === 'Fill' ? { bg:'#fef9c3', color:'#854d0e' } : m === 'Switch' ? { bg:'#fce7f3', color:'#9d174d' } : { bg:'#f3f4f6', color:'#374151' }
                        const detail = f.fillSource ? `← ${f.fillSource}/${f.fillTarget}` : f.sql?.sql ? f.sql.sql.slice(0,50)+'…' : f.listValue ?? '—'
                        return (<tr key={fi} style={{ borderBottom: '1px solid var(--border)', background: fi % 2 === 0 ? 'var(--bg)' : 'var(--bg2)' }}>
                          <td style={{ padding: '4px 8px', color: 'var(--text3)', borderRight: '1px solid var(--border)', textAlign: 'right', width: 28 }}>{fi + 1}</td>
                          <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb', fontWeight: 600, borderRight: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{f.name}</td>
                          <td style={{ padding: '4px 8px', borderRight: '1px solid var(--border)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.caption}</td>
                          <td style={{ padding: '4px 8px', color: 'var(--text3)', borderRight: '1px solid var(--border)', fontFamily: 'var(--font-mono)', fontSize: 10 }}>{f.fieldType}</td>
                          <td style={{ padding: '4px 8px', color: 'var(--text3)', textAlign: 'right', borderRight: '1px solid var(--border)' }}>{f.fieldWidth}</td>
                          <td style={{ padding: '4px 8px', borderRight: '1px solid var(--border)' }}><span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: mc.bg, color: mc.color, fontWeight: 600 }}>{m}</span></td>
                          <td style={{ padding: '4px 8px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>{f.exprMode && f.exprMode !== 'none' ? <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: '#f0f9ff', color: '#0369a1', fontWeight: 600 }}>{f.exprMode}</span> : <span style={{ color: 'var(--border)' }}>○</span>}</td>
                          <td style={{ padding: '4px 8px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>{f.hidden ? <span style={{ color: '#dc2626' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}</td>
                          <td style={{ padding: '4px 8px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>{f.readonly ? <span style={{ color: '#d97706' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}</td>
                          <td style={{ padding: '4px 8px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>{f.allowEmpty ? <span style={{ color: '#16a34a' }}>●</span> : <span style={{ color: '#dc2626' }}>●</span>}</td>
                          <td style={{ padding: '4px 8px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>{f.isReference ? <span style={{ color: '#2563eb' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}</td>
                          <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text3)', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail}</td>
                        </tr>)
                      })}</tbody>
                    </table>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  const filteredScreens = screens.filter(s =>
    s.caption.toLowerCase().includes(screenSearch.toLowerCase()) ||
    s.name.toLowerCase().includes(screenSearch.toLowerCase())
  )
  const filteredViews = views.filter(v =>
    v.rcaption.toLowerCase().includes(viewSearch.toLowerCase()) ||
    v.rname.toLowerCase().includes(viewSearch.toLowerCase())
  )

  // Connection panel is inlined in JSX (not a sub-component) to avoid remount on every render

  return (
    <div style={{ padding: 28, maxWidth: 600 }}>
      <PageHeader title="Link Old Application" subtitle="Connect to an existing Oracle database and import screens or views" />

      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 0, marginBottom: 20, marginTop: 16, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        {([['forms', '📋 Forms (TSTRUCTS)'], ['views', '📊 Views (IVIEWS)']] as [Tab, string][]).map(([t, label]) => (
          <button key={t} onClick={() => {
            setTab(t)
            if (testPassed) { if (t === 'forms') loadScreens(); else loadViews() }
          }}
            style={{
              flex: 1, padding: '11px 0', border: 'none', cursor: 'pointer',
              fontSize: 13, fontWeight: 700,
              background: tab === t ? 'var(--accent)' : 'var(--bg2)',
              color: tab === t ? '#fff' : 'var(--text2)',
              borderRight: t === 'forms' ? '1px solid var(--border)' : 'none',
              transition: 'all .15s',
            }}>
            {label}
          </button>
        ))}
      </div>

      {/* Connection panel — hide after successful connection */}
      {!testPassed && <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22, marginBottom: 16 }}>
        <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 14 }}>
          Database Connection
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="DB Type">
              <select value={form.dbtype} onChange={set('dbtype')}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)' }}>
                <option value="oracle">🔶 Oracle</option>
              </select>
            </Field>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label="Connect String *">
              <input value={form.connectString} onChange={set('connectString')} placeholder="192.168.1.10:1521/ORCL" />
            </Field>
          </div>
          <Field label="Username *">
            <input value={form.user} onChange={set('user')} placeholder="SCOTT" />
          </Field>
          <Field label="Password *">
            <input type="password" value={form.password} onChange={set('password')} placeholder="••••••••" />
          </Field>
        </div>
        {testResult && (
          <div style={{ marginTop: 12, padding: '9px 14px', borderRadius: 8, fontSize: 13, background: testResult.ok ? '#f0fdf4' : '#fef2f2', border: `1px solid ${testResult.ok ? '#86efac' : '#fca5a5'}`, color: testResult.ok ? '#15803d' : '#b91c1c', display: 'flex', alignItems: 'center', gap: 8 }}>
            {testResult.ok ? '✅' : '❌'} {testResult.msg}
          </div>
        )}
        <div style={{ marginTop: 14 }}>
          <Btn type="button" loading={testing} onClick={handleTest}>
            🔌 Test Connection
          </Btn>
        </div>
      </div>}

      {/* Connected banner */}
      {testPassed && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 10, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}>✅</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#15803d' }}>Connected</div>
              <div style={{ fontSize: 11, color: '#4b7c61', fontFamily: 'var(--font-mono)' }}>{form.connectString} · {form.user}</div>
            </div>
          </div>
          <button onClick={() => { setTestPassed(false); setTestResult(null); setScreens([]); setViews([]); setSelectedView(null); setViewPreview(null) }}
            style={{ fontSize: 12, padding: '4px 12px', borderRadius: 6, border: '1px solid #86efac', background: '#fff', color: '#15803d', cursor: 'pointer', fontWeight: 600 }}>
            🔌 Disconnect
          </button>
        </div>
      )}

      {/* ── FORMS TAB ── */}
      {tab === 'forms' && testPassed && (
        <form onSubmit={handleLink} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 14 }}>
              Select Screen — TSTRUCTS
            </div>
            {loadingScreens ? (
              <div style={{ color: 'var(--text3)', fontSize: 13 }}>⏳ Loading screens...</div>
            ) : (
              <>
                <input value={screenSearch} onChange={e => setScreenSearch(e.target.value)}
                  placeholder={`Search ${screens.length} screens...`}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)', marginBottom: 8, boxSizing: 'border-box' as const }} />
                <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                  {filteredScreens.length === 0 ? (
                    <div style={{ padding: '12px 14px', color: 'var(--text3)', fontSize: 13 }}>
                      {screens.length === 0 ? '⚠ No screens found in TSTRUCTS' : 'No results'}
                    </div>
                  ) : filteredScreens.map(s => (
                    <div key={s.name} onClick={() => { setForm(f => ({ ...f, screenName: s.name })); loadPreview(s.name) }}
                      style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 13, background: form.screenName === s.name ? 'var(--accent)' : 'transparent', color: form.screenName === s.name ? '#fff' : 'var(--text)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: form.screenName === s.name ? 600 : 400 }}>{s.caption}</span>
                      <span style={{ fontSize: 11, opacity: 0.7, fontFamily: 'var(--font-mono)' }}>{s.name}</span>
                    </div>
                  ))}
                </div>
                {form.screenName && (
                  <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' as const }}>
                    <span>Selected: <b style={{ color: 'var(--text)' }}>{screens.find(s => s.name === form.screenName)?.caption} ({form.screenName})</b></span>
                    {preview !== null && (
                      <>
                        <button type="button" onClick={() => { setShowFullPreview(true); if (apps.length === 0) loadApps() }}
                          style={{ fontSize: 11, padding: '2px 10px', borderRadius: 4, border: '1px solid var(--accent)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }}>
                          ⛶ Full View
                        </button>
                        <select value={targetApp} onChange={e => setTargetApp(e.target.value)}
                          onClick={() => { if (apps.length === 0) loadApps() }}
                          style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', minWidth: 150 }}>
                          <option value="">— Save to App —</option>
                          {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype === 'oracle' ? '🔶' : '🐘'} {a.lable}</option>)}
                        </select>
                        {targetApp && (
                          <Btn type="button" loading={importing} onClick={async () => {
                            setImporting(true)
                            try {
                              if ((preview as any)?.documents?.length) {
                                const { data } = await api.post('/api/v3/app/saveschemefromprops', { lable: targetApp, scheme: preview })
                                if (data.success) toast.success(`✓ ${data.message}`)
                                else toast.error(data.message || 'Save failed')
                              } else {
                                const { data } = await api.post('/api/v3/app/linkoldapp', {
                                  lable: targetApp, screenName: form.screenName,
                                  dbtype: form.dbtype, ...parseCS(form.connectString),
                                  user: form.user, password: form.password,
                                })
                                if (data.success) toast.success(`✓ Saved to "${targetApp}"`)
                                else toast.error(data.message || 'Failed')
                              }
                            } catch (err: any) { toast.error(err.response?.data?.message || 'Failed') }
                            finally { setImporting(false) }
                          }}>💾 Save</Btn>
                        )}
                      </>
                    )}
                  </div>
                )}
                {(loadingPreview || preview !== null) && (
                  <div style={{ marginTop: 14 }}>
                    <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 8 }}>
                      Screen Structure {loadingPreview ? '⏳' : ''}
                    </div>
                    {loadingPreview ? <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading...</div> : (() => {
                      const scheme: any = preview
                      if (scheme?._raw) {
                        return (
                          <div style={{ background: '#1e1e2e', color: '#cdd6f4', padding: 12, borderRadius: 8, fontSize: 11, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', maxHeight: 200, overflowY: 'auto' }}>
                            {scheme.preview}
                          </div>
                        )
                      }
                      const docs: any[] = scheme?.documents ?? []  // propsJson = { name, caption, documents:[...] }
                      if (!docs.length) return <div style={{ color: 'var(--text3)', fontSize: 12 }}>No documents found in PROPS</div>
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          {docs.map((doc: any, di: number) => {
                            const isGrid = doc.asGrid ?? false
                            const fields: any[] = doc.fields ?? []
                            const modeColor = (m: string) =>
                              m === 'Select' ? { bg: '#dbeafe', color: '#1d4ed8' }
                              : m === 'Fill'   ? { bg: '#fef9c3', color: '#854d0e' }
                              : m === 'Switch' ? { bg: '#fce7f3', color: '#9d174d' }
                              : { bg: '#f3f4f6', color: '#374151' }
                            return (
                              <div key={di} style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                                {/* DC header */}
                                <div style={{ background: 'var(--bg3)', padding: '7px 12px', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border)' }}>
                                  <span style={{ fontWeight: 800, fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{(doc.name ?? '').toUpperCase()}</span>
                                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{doc.caption}</span>
                                  <span style={{ fontSize: 10, padding: '1px 7px', borderRadius: 4, fontWeight: 600, background: isGrid ? '#dbeafe' : '#dcfce7', color: isGrid ? '#1d4ed8' : '#15803d' }}>{isGrid ? '▦ Grid' : '≡ Header'}</span>
                                  <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)', background: 'var(--bg)', padding: '1px 7px', borderRadius: 4 }}>{doc.tableName}</span>
                                  <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>{fields.length} fields</span>
                                </div>
                                {/* Fields table */}
                                <div style={{ overflowX: 'auto' }}>
                                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                    <thead><tr style={{ background: 'var(--bg2)' }}>
                                      {['#','Field','Caption','Type','W','Mode','Expr','Fill / SQL'].map(h => (
                                        <th key={h} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: 'var(--text3)', borderBottom: '1px solid var(--border)', fontSize: 10, whiteSpace: 'nowrap', textTransform: 'uppercase' as const }}>{h}</th>
                                      ))}
                                    </tr></thead>
                                    <tbody>{fields.map((f: any, fi: number) => {
                                      const mc = modeColor(f.modeOfEntry)
                                      const exprLabel = f.exprMode === 'expr' ? 'expr' : f.exprMode === 'sql' ? 'sql' : ''
                                      const fillInfo  = f.fillSource ? `← ${f.fillSource} / ${f.fillTarget}` : ''
                                      const sqlInfo   = f.sql?.sql ? f.sql.sql.slice(0, 40) + (f.sql.sql.length > 40 ? '…' : '') : ''
                                      const listInfo  = f.listValue ?? ''
                                      const detail    = fillInfo || sqlInfo || listInfo
                                      return (
                                      <tr key={fi} style={{ borderBottom: '1px solid var(--border)', background: fi % 2 === 0 ? 'transparent' : 'var(--bg2)' }}>
                                        <td style={{ padding: '4px 8px', color: 'var(--text3)', fontSize: 10, textAlign: 'right', width: 28 }}>{fi+1}</td>
                                        <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb', fontWeight: 600 }}>
                                          {f.hidden && <span style={{ color: '#9ca3af', marginRight: 3 }}>👁</span>}{f.name}
                                        </td>
                                        <td style={{ padding: '4px 8px', color: 'var(--text)', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.caption}</td>
                                        <td style={{ padding: '4px 8px', color: 'var(--text3)', fontFamily: 'var(--font-mono)', fontSize: 10 }}>{f.fieldType}{f.fieldDecimal > 0 ? `.${f.fieldDecimal}` : ''}</td>
                                        <td style={{ padding: '4px 8px', color: 'var(--text3)', textAlign: 'right', fontSize: 11 }}>{f.fieldWidth}</td>
                                        <td style={{ padding: '4px 8px' }}>
                                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, fontWeight: 600, background: mc.bg, color: mc.color }}>{f.modeOfEntry}</span>
                                        </td>
                                        <td style={{ padding: '4px 8px' }}>
                                          {exprLabel && <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: '#f0f9ff', color: '#0369a1', fontWeight: 600 }}>{exprLabel}</span>}
                                        </td>
                                        <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text3)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail || '—'}</td>
                                      </tr>
                                    )})}</tbody>
                                  </table>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )
                    })()}
                  </div>
                )}
              </>
            )}
          </div>

          {form.screenName && (
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
              <Field label="Application Label *">
                <input value={form.lable} onChange={set('lable')} placeholder="e.g. OldGarment" required />
              </Field>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
                <Btn type="button" variant="ghost" onClick={() => { setForm(empty); setTestPassed(false); setTestResult(null); setScreens([]); setPreview(null) }}>Reset</Btn>
                <Btn type="submit" loading={saving}>⬇ Convert & Download Scheme</Btn>
              </div>
            </div>
          )}
        </form>
      )}

      {/* ── VIEWS TAB ── */}
      {tab === 'views' && testPassed && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 14 }}>
              Select View — IVIEWS
            </div>
            {loadingViews ? (
              <div style={{ color: 'var(--text3)', fontSize: 13 }}>⏳ Loading views...</div>
            ) : (
              <>
                <input value={viewSearch} onChange={e => setViewSearch(e.target.value)}
                  placeholder={`Search ${views.length} views...`}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)', marginBottom: 8, boxSizing: 'border-box' as const }} />
                <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                  {filteredViews.length === 0 ? (
                    <div style={{ padding: '12px 14px', color: 'var(--text3)', fontSize: 13 }}>
                      {views.length === 0 ? '⚠ No views found in IVIEWS' : 'No results'}
                    </div>
                  ) : filteredViews.map(v => (
                    <div key={v.rname} onClick={() => loadViewPreview(v)}
                      style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 13, background: selectedView?.rname === v.rname ? 'var(--accent)' : 'transparent', color: selectedView?.rname === v.rname ? '#fff' : 'var(--text)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: selectedView?.rname === v.rname ? 600 : 400 }}>{v.rcaption}</span>
                      <span style={{ fontSize: 11, opacity: 0.7, fontFamily: 'var(--font-mono)' }}>{v.rname}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* View preview */}
          {(loadingViewPreview || viewPreview) && (
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
              <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 14 }}>
                View Preview {loadingViewPreview ? '⏳' : `— ${selectedView?.rcaption}`}
              </div>
              {loadingViewPreview ? (
                <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading preview...</div>
              ) : viewPreview && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {/* SQL */}
                  {viewPreview.row?.sqldata && (
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text2)', marginBottom: 4 }}>SQL Query</div>
                      <pre style={{ background: '#1e1e2e', color: '#cdd6f4', padding: 12, borderRadius: 8, fontSize: 11, overflowX: 'auto', margin: 0, fontFamily: 'var(--font-mono)', maxHeight: 160 }}>
                        {viewPreview.row.sqldata}
                      </pre>
                    </div>
                  )}
                  {/* Columns */}
                  {viewPreview.row?.columnname && (() => {
                    let cols: any[] = []
                    try { cols = JSON.parse(viewPreview.row.columnname) } catch { cols = [] }
                    if (!cols.length) return null
                    return (
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text2)', marginBottom: 4 }}>Columns ({cols.length})</div>
                        <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                            <thead><tr style={{ background: 'var(--bg3)' }}>
                              {['#', 'Field', 'Caption', 'Type', 'Width', 'Total'].map(h => <th key={h} style={{ padding: '5px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text2)', borderBottom: '1px solid var(--border)', fontSize: 11 }}>{h}</th>)}
                            </tr></thead>
                            <tbody>{cols.map((c: any, ci: number) => (
                              <tr key={ci} style={{ borderBottom: '1px solid var(--border)', background: ci % 2 === 0 ? 'transparent' : 'var(--bg2)' }}>
                                <td style={{ padding: '4px 10px', color: 'var(--text3)', textAlign: 'right', width: 32 }}>{ci + 1}</td>
                                <td style={{ padding: '4px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb' }}>{c.fieldname || c.fname || c.name || '—'}</td>
                                <td style={{ padding: '4px 10px' }}>{c.caption || c.fldcaption || '—'}</td>
                                <td style={{ padding: '4px 10px', color: 'var(--text3)' }}>{c.datatype || '—'}</td>
                                <td style={{ padding: '4px 10px', color: 'var(--text3)', textAlign: 'right' }}>{c.datawidth || '—'}</td>
                                <td style={{ padding: '4px 10px', textAlign: 'center' }}>{c.displaytotal === 'T' || c.displaytotal === true ? '✓' : '—'}</td>
                              </tr>
                            ))}</tbody>
                          </table>
                        </div>
                      </div>
                    )
                  })()}
                </div>
              )}
            </div>
          )}

          {/* Import section */}
          {selectedView && !loadingViewPreview && viewPreview?.success && (
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
              <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 14 }}>
                Import to CSS App
              </div>
              <Field label="Target Application *">
                <select value={targetViewApp} onChange={e => setTargetViewApp(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)' }}
                  onClick={() => { if (apps.length === 0) loadApps() }}>
                  <option value="">— Select Application —</option>
                  {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype === 'oracle' ? '🔶' : '🐘'} {a.lable}</option>)}
                </select>
              </Field>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 12 }}>
                <Btn type="button" loading={importingView} disabled={!targetViewApp} onClick={importView}>
                  📥 Import View to App
                </Btn>
              </div>
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)' }}>
                Imports <b>{selectedView.rcaption}</b> → cssiviews table in selected app
              </div>
            </div>
          )}
        </div>
      )}

      <FullPreviewModal />
    </div>
  )
}