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

export default function OldApp() {
  const [form, setForm]             = useState<OldAppForm>(empty)
  const [testing, setTesting]       = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null)
  const [testPassed, setTestPassed] = useState(false)
  const [screens, setScreens]       = useState<ScreenOption[]>([])
  const [screenSearch, setScreenSearch] = useState('')
  const [loadingScreens, setLoadingScreens] = useState(false)
  const [saving, setSaving]         = useState(false)
  const [preview, setPreview]       = useState<any[]>([])
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [showFullPreview, setShowFullPreview] = useState(false)
  const [apps, setApps]             = useState<{lable:string; user:string; dbtype?:string}[]>([])
  const [targetApp, setTargetApp]   = useState('')
  const [importing, setImporting]   = useState(false)

  const set = (k: keyof OldAppForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }))
    if (k !== 'screenName' && k !== 'lable') {
      setTestPassed(false); setTestResult(null); setScreens([])
    }
  }

  const handleTest = async () => {
    setTesting(true); setTestResult(null); setScreens([])
    try {
      // Parse connectString into host:port/service for the testconnection endpoint
      // e.g. "103.185.85.222:1521/xe" → server=103.185.85.222, port=1521, service=xe
      const cs = form.connectString.trim()
      const match = cs.match(/^([^:\/]+):?(\d+)?[\/:](.+)$/)
      const server  = match ? match[1] : cs
      const port    = match?.[2] || (form.dbtype === 'oracle' ? '1521' : '5432')
      const service = match ? match[3] : cs

      const { data } = await api.post('/api/v3/app/testconnection', {
        dbtype: form.dbtype,
        server, port, service,
        user: form.user, password: form.password,
      })
      setTestResult({ ok: data.success, msg: data.message })
      if (data.success) { setTestPassed(true); loadScreens() }
    } catch (err: any) {
      setTestResult({ ok: false, msg: err.response?.data?.message || 'Test failed' })
    } finally { setTesting(false) }
  }

  // Load app list whenever Full View is opened
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const loadApps = async () => {
    try {
      const { data } = await api.get('/api/v3/app/list')
      setApps(data.apps ?? data ?? [])
    } catch {}
  }

  // Trigger load when full preview opens
  const openFullPreview = () => {
    setShowFullPreview(true)
    if (apps.length === 0) loadApps()
  }

  const parseCS = (cs: string) => {
    const match = cs.trim().match(/^([^:\/]+):?(\d+)?[\/:](.+)$/)
    return {
      server:  match ? match[1] : cs,
      port:    match?.[2] || (form.dbtype === 'oracle' ? '1521' : '5432'),
      service: match ? match[3] : cs,
    }
  }

  const loadScreens = async () => {
    setLoadingScreens(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/queryolddb', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password,
        sql: 'select caption, name from tstructs order by updatedon',
      })
      setScreens((data.rows ?? []).map((r: any) => ({
        caption: r.caption ?? r.CAPTION ?? '',
        name:    r.name    ?? r.NAME    ?? '',
      })))
    } catch { toast.error('Failed to load screens') }
    finally { setLoadingScreens(false) }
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
        lable: form.lable, dbtype: form.dbtype,
        server, port, service,
        user: form.user, password: form.password,
        screenName: form.screenName,
      })
      if (data.success) {
        toast.success(`✓ ${data.message} — ${data.documentCount} DCs, ${data.fieldCount} fields`)
        // Download the converted scheme JSON for import in css-dev
        if (data.scheme) {
          const blob = new Blob([JSON.stringify(data.scheme, null, 2)], { type: 'application/json' })
          const url  = URL.createObjectURL(blob)
          const a    = document.createElement('a')
          a.href = url; a.download = `${form.screenName}.json`
          a.click(); URL.revokeObjectURL(url)
        }
        setForm(empty); setTestPassed(false); setTestResult(null); setScreens([])
      } else { toast.error(data.message || 'Link failed') }
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Link failed')
    } finally { setSaving(false) }
  }

  const loadPreview = async (name: string) => {
    if (!name) { setPreview([]); return }
    setLoadingPreview(true)
    try {
      const { server, port, service } = parseCS(form.connectString)
      const { data } = await api.post('/api/v3/app/previewoldscreen', {
        dbtype: form.dbtype, server, port, service,
        user: form.user, password: form.password, screenName: name,
      })
      setPreview(data.rows ?? [])
    } catch { setPreview([]) }
    finally { setLoadingPreview(false) }
  }

  // ── Full screen preview modal ──────────────────────────────────────────────
  const FullPreviewModal = () => {
    if (!showFullPreview || preview.length === 0) return null
    const dcGroups: Record<string, any[]> = {}
    preview.forEach(r => {
      const dc = r.dname || 'dc1'
      if (!dcGroups[dc]) dcGroups[dc] = []
      dcGroups[dc].push(r)
    })
    const selectedScreen = screens.find(s => s.name === form.screenName)
    const allCols = ['#', 'Field', 'Caption', 'Type', 'Width', 'Dec', 'Mode', 'Hidden', 'Readonly', 'Allow Empty', 'Reference', 'SQL / List Values']

    return (
      <div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(0,0,0,.6)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ background: 'var(--bg)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Header */}
          <div style={{ padding: '12px 20px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16 }}>{selectedScreen?.caption}</div>
              <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{form.screenName}  ·  {preview.length} fields  ·  {Object.keys(dcGroups).length} documents</div>
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center' }}>
              {/* App selector + Save button */}
              <select
                value={targetApp}
                onChange={e => setTargetApp(e.target.value)}

                style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)', minWidth: 180 }}>
                <option value="">— Select Application —</option>
                {apps.map(a => (
                  <option key={a.lable} value={a.lable}>{a.lable} ({a.dbtype ?? 'pg'})</option>
                ))}
              </select>
              <Btn type="button" loading={importing} disabled={!targetApp}
                onClick={async () => {
                  if (!targetApp) return
                  setImporting(true)
                  try {
                    const { data } = await api.post('/api/v3/app/linkoldapp', {
                      lable: targetApp, screenName: form.screenName,
                      dbtype: form.dbtype,
                      ...parseCS(form.connectString),
                      user: form.user, password: form.password,
                      targetApp,
                    })
                    if (data.success) {
                      toast.success(`Scheme saved to "${targetApp}"`)
                      setShowFullPreview(false)
                    } else { toast.error(data.message || 'Failed') }
                  } catch (err: any) { toast.error(err.response?.data?.message || 'Failed') }
                  finally { setImporting(false) }
                }}>
                💾 Save to App
              </Btn>
              <Btn type="button" variant="ghost" onClick={() => setShowFullPreview(false)}>✕ Close</Btn>
            </div>
          </div>

          {/* Body — one tab per DC */}
          <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
            {Object.entries(dcGroups).map(([dc, fields]) => {
              const first  = fields[0]
              const isGrid = (first.asgrid ?? 'F') === 'T'
              return (
                <div key={dc} style={{ marginBottom: 28 }}>
                  {/* DC title */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                    <span style={{ fontWeight: 800, fontSize: 14, fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{dc.toUpperCase()}</span>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{first.dccaption}</span>
                    <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, background: isGrid ? '#dbeafe' : '#dcfce7', color: isGrid ? '#1d4ed8' : '#15803d', fontWeight: 600 }}>
                      {isGrid ? '▦ Grid' : '≡ Header'}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', background: 'var(--bg3)', padding: '2px 8px', borderRadius: 4 }}>
                      {first.tablename}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>{fields.length} fields</span>
                  </div>

                  {/* Full fields table */}
                  <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ background: 'var(--bg3)' }}>
                          {allCols.map(h => (
                            <th key={h} style={{ padding: '7px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontSize: 11, borderRight: '1px solid var(--border)' }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map((f, fi) => {
                          const isSel = f.modeofentry === 'select'
                          const modeColor = isSel ? { bg: '#dbeafe', color: '#1d4ed8' }
                            : f.modeofentry === 'input' ? { bg: '#f3f4f6', color: '#374151' }
                            : { bg: '#fef9c3', color: '#854d0e' }
                          return (
                            <tr key={fi} style={{ borderBottom: '1px solid var(--border)', background: fi % 2 === 0 ? 'var(--bg)' : 'var(--bg2)' }}>
                              <td style={{ padding: '5px 10px', color: 'var(--text3)', borderRight: '1px solid var(--border)', textAlign: 'right', width: 32 }}>{fi + 1}</td>
                              <td style={{ padding: '5px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb', fontWeight: 600, borderRight: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{f.fname}</td>
                              <td style={{ padding: '5px 10px', borderRight: '1px solid var(--border)' }}>{f.fldcaption}</td>
                              <td style={{ padding: '5px 10px', color: 'var(--text3)', borderRight: '1px solid var(--border)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>{f.datatype}</td>
                              <td style={{ padding: '5px 10px', color: 'var(--text3)', textAlign: 'right', borderRight: '1px solid var(--border)' }}>{f.datawidth}</td>
                              <td style={{ padding: '5px 10px', color: 'var(--text3)', textAlign: 'right', borderRight: '1px solid var(--border)' }}>{f.flddecimal || '—'}</td>
                              <td style={{ padding: '5px 10px', borderRight: '1px solid var(--border)' }}>
                                <span style={{ fontSize: 10, padding: '2px 7px', borderRadius: 4, background: modeColor.bg, color: modeColor.color, fontWeight: 600 }}>{f.modeofentry}</span>
                              </td>
                              <td style={{ padding: '5px 10px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>
                                {(f.hidden ?? 'F') === 'T' ? <span style={{ color: '#dc2626' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}
                              </td>
                              <td style={{ padding: '5px 10px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>
                                {(f.readonly ?? 'F') === 'T' ? <span style={{ color: '#d97706' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}
                              </td>
                              <td style={{ padding: '5px 10px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>
                                {(f.allowempty ?? 'T') === 'T' ? <span style={{ color: '#16a34a' }}>●</span> : <span style={{ color: '#dc2626' }}>●</span>}
                              </td>
                              <td style={{ padding: '5px 10px', textAlign: 'center', borderRight: '1px solid var(--border)' }}>
                                {(f.isreference ?? 'F') === 'T' ? <span style={{ color: '#2563eb' }}>●</span> : <span style={{ color: 'var(--border)' }}>○</span>}
                              </td>
                              <td style={{ padding: '5px 10px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text3)', maxWidth: 320, wordBreak: 'break-word' }}>
                                {f.fldsql || f.listvalues || '—'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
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

  return (
    <div style={{ padding: 28, maxWidth: 560 }}>
      <PageHeader title="Link Old Application" subtitle="Connect to an existing Oracle database and import its screen" />

      <form onSubmit={handleLink} style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* DB Type + Connect String + Credentials */}
        <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
          <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 14 }}>
            Database Connection
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="DB Type">
                <select value={form.dbtype} onChange={set('dbtype')}
                  style={{ width:'100%', padding:'8px 12px', borderRadius:8, border:'1px solid var(--border)', fontSize:13, background:'var(--bg)', color:'var(--text)' }}>
                  <option value="oracle">🔶 Oracle</option>
                  <option value="postgres">🐘 PostgreSQL</option>
                  <option value="mssql">🪟 SQL Server</option>
                  <option value="mysql">🐬 MySQL</option>
                </select>
              </Field>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Connect String *">
                <input value={form.connectString} onChange={set('connectString')} required
                  placeholder="192.168.1.10:1521/ORCL" />
              </Field>
            </div>
            <Field label="Username *">
              <input value={form.user} onChange={set('user')} placeholder="SCOTT" required />
            </Field>
            <Field label="Password *">
              <input type="password" value={form.password} onChange={set('password')} placeholder="••••••••" required />
            </Field>
          </div>

          {testResult && (
            <div style={{
              marginTop: 12, padding: '9px 14px', borderRadius: 8, fontSize: 13,
              background: testResult.ok ? '#f0fdf4' : '#fef2f2',
              border: `1px solid ${testResult.ok ? '#86efac' : '#fca5a5'}`,
              color: testResult.ok ? '#15803d' : '#b91c1c',
              display: 'flex', alignItems: 'center', gap: 8,
            }}>
              {testResult.ok ? '✅' : '❌'} {testResult.msg}
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <Btn type="button" loading={testing} onClick={handleTest}
              style={{ background: testPassed ? '#15803d' : undefined }}>
              {testPassed ? '✅ Connected' : '🔌 Test Connection'}
            </Btn>
          </div>
        </div>

        {/* Screen selector */}
        {testPassed && (
          <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 14 }}>
              Select Screen
            </div>
            {loadingScreens ? (
              <div style={{ color: 'var(--text3)', fontSize: 13 }}>⏳ Loading screens...</div>
            ) : (
              <>
                {/* Search */}
                <input
                  value={screenSearch} onChange={e => setScreenSearch(e.target.value)}
                  placeholder={`Search ${screens.length} screens...`}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)', marginBottom: 8, boxSizing: 'border-box' }}
                />
                {/* List */}
                <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                  {filteredScreens.length === 0 ? (
                    <div style={{ padding: '12px 14px', color: 'var(--text3)', fontSize: 13 }}>
                      {screens.length === 0 ? '⚠ No screens found in tstructs' : 'No results'}
                    </div>
                  ) : filteredScreens.map(s => (
                    <div key={s.name}
                      onClick={() => {
                        setForm(f => ({ ...f, screenName: s.name }))
                        loadPreview(s.name)
                      }}
                      style={{
                        padding: '9px 14px', cursor: 'pointer', fontSize: 13,
                        background: form.screenName === s.name ? 'var(--accent)' : 'transparent',
                        color: form.screenName === s.name ? '#fff' : 'var(--text)',
                        borderBottom: '1px solid var(--border)',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                      }}>
                      <span style={{ fontWeight: form.screenName === s.name ? 600 : 400 }}>{s.caption}</span>
                      <span style={{ fontSize: 11, opacity: 0.7, fontFamily: 'var(--font-mono)' }}>{s.name}</span>
                    </div>
                  ))}
                </div>
                {form.screenName && (
                  <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span>Selected: <b style={{ color: 'var(--text)' }}>{screens.find(s => s.name === form.screenName)?.caption} ({form.screenName})</b></span>
                    {preview.length > 0 && (
                      <button type="button" onClick={openFullPreview}
                        style={{ fontSize: 11, padding: '2px 10px', borderRadius: 4, border: '1px solid var(--accent)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }}>
                        ⛶ Full View
                      </button>
                    )}
                  </div>
                )}

                {/* ── Structure Preview ── */}
                {(loadingPreview || preview.length > 0) && (
                  <div style={{ marginTop: 14 }}>
                    <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 8 }}>
                      Screen Structure {loadingPreview ? '⏳' : `— ${preview.length} fields`}
                    </div>
                    {loadingPreview ? (
                      <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading structure...</div>
                    ) : (() => {
                      // Group fields by DC
                      const dcGroups: Record<string, any[]> = {}
                      preview.forEach(r => {
                        const dc = r.dname || 'dc1'
                        if (!dcGroups[dc]) dcGroups[dc] = []
                        dcGroups[dc].push(r)
                      })
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          {Object.entries(dcGroups).map(([dc, fields]) => {
                            const first = fields[0]
                            const isGrid = (first.asgrid ?? 'F') === 'T'
                            return (
                              <div key={dc} style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                                {/* DC header */}
                                <div style={{
                                  background: 'var(--bg3)', padding: '6px 12px',
                                  display: 'flex', alignItems: 'center', gap: 8,
                                  borderBottom: '1px solid var(--border)',
                                }}>
                                  <span style={{ fontWeight: 700, fontSize: 12, fontFamily: 'var(--font-mono)' }}>{dc.toUpperCase()}</span>
                                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>{first.dccaption}</span>
                                  <span style={{ fontSize: 10, color: isGrid ? '#2563eb' : '#16a34a', background: isGrid ? '#dbeafe' : '#dcfce7', padding: '1px 6px', borderRadius: 4 }}>
                                    {isGrid ? 'Grid' : 'Header'}
                                  </span>
                                  <span style={{ fontSize: 10, color: 'var(--text3)', marginLeft: 'auto' }}>{first.tablename}</span>
                                </div>
                                {/* Fields table */}
                                <div style={{ overflowX: 'auto' }}>
                                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                    <thead>
                                      <tr style={{ background: 'var(--bg2)' }}>
                                        {['Field', 'Caption', 'Type', 'Width', 'Mode', 'SQL/List'].map(h => (
                                          <th key={h} style={{ padding: '5px 10px', textAlign: 'left', fontWeight: 600, color: 'var(--text2)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontSize: 11 }}>{h}</th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {fields.map((f, fi) => (
                                        <tr key={fi} style={{ borderBottom: '1px solid var(--border)', background: fi % 2 === 0 ? 'transparent' : 'var(--bg2)' }}>
                                          <td style={{ padding: '4px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb' }}>{f.fname}</td>
                                          <td style={{ padding: '4px 10px' }}>{f.fldcaption}</td>
                                          <td style={{ padding: '4px 10px', color: 'var(--text3)' }}>{f.datatype}</td>
                                          <td style={{ padding: '4px 10px', color: 'var(--text3)', textAlign: 'right' }}>{f.datawidth}{f.flddecimal > 0 ? `.${f.flddecimal}` : ''}</td>
                                          <td style={{ padding: '4px 10px' }}>
                                            <span style={{
                                              fontSize: 10, padding: '1px 6px', borderRadius: 4,
                                              background: f.modeofentry === 'select' ? '#dbeafe' : f.modeofentry === 'input' ? '#f3f4f6' : '#fef9c3',
                                              color: f.modeofentry === 'select' ? '#1d4ed8' : f.modeofentry === 'input' ? '#374151' : '#854d0e',
                                            }}>{f.modeofentry}</span>
                                          </td>
                                          <td style={{ padding: '4px 10px', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text3)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {f.fldsql || f.listvalues || '—'}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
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
        )}

        {/* App label + submit */}
        {testPassed && form.screenName && (
          <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 22 }}>
            <Field label="Application Label *">
              <input value={form.lable} onChange={set('lable')} placeholder="e.g. OldGarment" required />
            </Field>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
              <Btn type="button" variant="ghost" onClick={() => { setForm(empty); setTestPassed(false); setTestResult(null); setScreens([]) }}>
                Reset
              </Btn>
              <Btn type="submit" loading={saving}>⬇ Convert & Download Scheme</Btn>
            </div>
          </div>
        )}
      </form>
      <FullPreviewModal />
    </div>
  )
}