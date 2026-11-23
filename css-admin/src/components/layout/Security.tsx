import { useState, useEffect } from 'react'
import { useAuthStore } from '../../store/auth'
import toast from 'react-hot-toast'
import { getAppList, getAppProps, saveAppProps, getPlugins } from '../../api'
import api from '../../api/client'
import { Btn, PageHeader, Card } from '../../components/ui'

interface App { lable: string; schema: string; dbtype?: string }

interface OthersConfig {
  loginControl:      boolean
  loginStartTime:    string
  loginEndTime:      string
  idleSession:       boolean
  idleTimeout:       string
  idleTimeoutNotify: string
  passwordResetDays: string
  notifications:     boolean
  chat:              boolean
  esslEnabled:       boolean
  aiAgent:           boolean
  dpdpEnabled:       boolean
}

const DEFAULT_OTHERS: OthersConfig = {
  loginControl: false, loginStartTime: '', loginEndTime: '',
  idleSession: false, idleTimeout: '', idleTimeoutNotify: '',
  passwordResetDays: '',
  notifications: false,
  chat: false,
  esslEnabled: false,
  aiAgent: false,
  dpdpEnabled: false,
}

// Shared input style (admin dark theme via CSS vars)
const inp: React.CSSProperties = {
  width: '100%', padding: '9px 12px', borderRadius: 8,
  border: '1px solid var(--border)', background: 'var(--bg3)',
  color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-body, inherit)', outline: 'none',
}
const lbl: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text2)', marginBottom: 6 }
const hint: React.CSSProperties = { fontSize: 12, color: 'var(--text3)', marginTop: 6 }

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div onClick={() => onChange(!value)} style={{
      width: 44, height: 24, borderRadius: 12, cursor: 'pointer', flexShrink: 0,
      background: value ? 'var(--accent)' : 'var(--border)', position: 'relative', transition: 'background .2s',
    }}>
      <div style={{
        position: 'absolute', top: 2, left: value ? 22 : 2, width: 20, height: 20,
        borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.3)', transition: 'left .2s',
      }} />
    </div>
  )
}


const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function Security() {
  const [apps, setApps]               = useState<App[]>([])
  const [loadingApps, setLoadingApps] = useState(true)
  const [selectedApp, setSelectedApp] = useState('')
  const [fullProps, setFullProps]     = useState<any>(null)   // whole appprops (preserve on save)
  const [others, setOthers]           = useState<OthersConfig>(DEFAULT_OTHERS)
  const isSuperAdmin = useAuthStore(s => s.user)?.role === 'superadmin'
  const [loading, setLoading]         = useState(false)
  const [saving, setSaving]           = useState(false)
  const [esslInstalled, setEsslInstalled] = useState(false)

  // Check if ESSL plugin is installed
  useEffect(() => {
    getPlugins()
      .then(({ data }) => {
        const essl = (data.data || []).find((p: any) => p.id === 'com.css.essl')
        setEsslInstalled(essl?.installed === true)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(({ data }: any) => setApps(data.apps || []))
      .catch(() => toast.error('Could not load applications'))
      .finally(() => setLoadingApps(false))
  }, [])

  const _grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
  const _dbtypes = Object.keys(_grouped)
  const _activeDb = _dbtypes.find(dt => _grouped[dt].some(a => a.lable === selectedApp)) || _dbtypes[0] || 'postgres'

  const selectApp = (app: string) => {
    setSelectedApp(app)
    setLoading(true)
    getAppProps(app)
      .then(({ data }) => {
        const props = data.appprops ?? {}
        setFullProps(props)
        setOthers({ ...DEFAULT_OTHERS, ...(props.others || {}) })
      })
      .catch(() => toast.error('Failed to load settings'))
      .finally(() => setLoading(false))
  }

  const set = (patch: Partial<OthersConfig>) => setOthers(o => ({ ...o, ...patch }))

  const handleSave = async () => {
    if (!selectedApp) return
    setSaving(true)
    try {
      // Preserve general/parameters/mail/version — only replace `others`
      await saveAppProps(selectedApp, { ...(fullProps ?? {}), others })
      toast.success('Security settings saved')
    } catch {
      toast.error('Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="animate-in">
      <PageHeader
        title="Security"
        subtitle="Login control, idle session & password policy per application"
        action={selectedApp ? <Btn onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn> : undefined}
      />

      {/* Application selector */}
      <Card style={{ marginBottom: 20, padding: '20px 24px' }}>
        <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
          Select Application
        </div>
        {loadingApps ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading applications...</div>
        ) : apps.length === 0 ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>No applications found. Create one first.</div>
        ) : (
          <div>
            <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:12 }}>
              {_dbtypes.map(dt => (
                <button key={dt}
                  onClick={() => { const first = _grouped[dt][0]; if (first) selectApp(first.lable) }}
                  style={{ padding:'7px 18px', cursor:'pointer', border:'none', borderBottom:_activeDb===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', fontWeight:700, fontSize:12, marginBottom:-2, color:_activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s' }}>
                  {DB_ICONS[dt]||'🗄'} {DB_LABELS[dt]||dt}
                  <span style={{ marginLeft:5, fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'1px 6px', color:'var(--text3)' }}>{_grouped[dt].length}</span>
                </button>
              ))}
            </div>
            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              {(_grouped[_activeDb]||[]).map(app => (
                <button key={app.lable} onClick={() => selectApp(app.lable)}
                  style={{ padding:'7px 16px', borderRadius:8, cursor:'pointer', fontFamily:'var(--font-head)', fontWeight:700, fontSize:13, border:`2px solid ${selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--border)'}`, background:selectedApp===app.lable ? (DB_COLORS[_activeDb]||'#1d4ed8')+'15' : 'var(--bg3)', color:selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--text2)', transition:'all .15s' }}>
                  {app.lable}
                  <span style={{ marginLeft:6, fontSize:10, fontFamily:'var(--font-mono)', color:selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--text3)', fontWeight:400 }}>{app.schema}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      {selectedApp && (loading ? (
        <Card style={{ padding: 24, color: 'var(--text3)', fontSize: 13 }}>Loading settings…</Card>
      ) : (
        <div style={{ maxWidth: 960, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 20, alignItems: 'start' }}>

          {/* Login Control */}
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Login Control</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Restrict login to an allowed time window</div>
              </div>
              <Toggle value={others.loginControl} onChange={v => set({ loginControl: v })} />
            </div>
            {others.loginControl && (
              <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={lbl}>Login Start Time</label>
                  <input type="time" value={others.loginStartTime} onChange={e => set({ loginStartTime: e.target.value })} style={inp} />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={lbl}>Login End Time</label>
                  <input type="time" value={others.loginEndTime} onChange={e => set({ loginEndTime: e.target.value })} style={inp} />
                </div>
              </div>
            )}
          </Card>

          {/* Idle Session */}
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Idle Session</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Auto-logout after a period of inactivity</div>
              </div>
              <Toggle value={others.idleSession} onChange={v => set({ idleSession: v })} />
            </div>
            {others.idleSession && (
              <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={lbl}>TimeOut (minutes)</label>
                  <input type="number" min={1} value={others.idleTimeout} onChange={e => set({ idleTimeout: e.target.value })} style={inp} placeholder="15" />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={lbl}>TimeOut Notify (minutes)</label>
                  <input type="number" min={0} value={others.idleTimeoutNotify} onChange={e => set({ idleTimeoutNotify: e.target.value })} style={inp} placeholder="2" />
                </div>
              </div>
            )}
          </Card>

          {/* Password Policy */}
          <Card style={{ padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)', marginBottom: 14 }}>Password Policy</div>
            <label style={lbl}>Password Reset Days</label>
            <input type="number" min={0} value={others.passwordResetDays} onChange={e => set({ passwordResetDays: e.target.value })} style={{ ...inp, maxWidth: 220 }} placeholder="90" />
            <div style={hint}>Force a password change after this many days (0 = never)</div>
          </Card>

          {/* Notifications — superadmin only */}
          {isSuperAdmin && (
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Notifications</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Enable in-app notifications for this application</div>
              </div>
              <Toggle value={others.notifications} onChange={v => set({ notifications: v })} />
            </div>
          </Card>
          )}

          {/* Chat — superadmin only */}
          {isSuperAdmin && (
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Chat</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Enable WhatsApp-style chat icon (requires com.css.chat plugin)</div>
              </div>
              <Toggle value={others.chat ?? false} onChange={v => set({ chat: v })} />
            </div>
          </Card>
          )}

          {/* AI Agent — superadmin only */}
          {isSuperAdmin && (
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>🤖 AI Agent</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Enable AI Agent button in the application toolbar</div>
              </div>
              <Toggle value={others.aiAgent ?? false} onChange={v => set({ aiAgent: v })} />
            </div>
          </Card>
          )}

          {/* eSSL Log Downloader — superadmin only */}
          {isSuperAdmin && (
          <Card style={{ padding: 0, overflow: 'hidden', opacity: esslInstalled ? 1 : 0.6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>🖐 eSSL Log Downloader</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
                  Show this application in the Punching Machine setup page
                </div>
              </div>
              {esslInstalled
                ? <Toggle value={others.esslEnabled ?? false} onChange={v => set({ esslEnabled: v })} />
                : (
                  <span style={{
                    fontSize: 11, fontWeight: 600, color: 'var(--danger)',
                    background: 'rgba(239,68,68,0.1)', padding: '4px 10px',
                    borderRadius: 6, border: '1px solid rgba(239,68,68,0.3)',
                    whiteSpace: 'nowrap',
                  }}>
                    Plugin Not Installed
                  </span>
                )
              }
            </div>
            {!esslInstalled && (
              <div style={{ padding: '10px 20px', borderTop: '1px solid var(--border)', background: 'rgba(239,68,68,0.05)' }}>
                <div style={{ fontSize: 12, color: 'var(--danger)' }}>
                  ⚠ Install the <strong>ESSL Biometric</strong> plugin from the Plugins page first.
                </div>
              </div>
            )}
            {esslInstalled && others.esslEnabled && (
              <div style={{ padding: '10px 20px', borderTop: '1px solid var(--border)', background: 'rgba(7,71,189,0.05)' }}>
                <div style={{ fontSize: 12, color: 'var(--accent)' }}>
                  ✓ This application will appear in Punching Machine → Application selector
                </div>
              </div>
            )}
          </Card>
          )}


          {/* DPDP — Digital Personal Data Protection */}
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>🛡️ DPDP Audit</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
                  Enable Digital Personal Data Protection audit for this application — logs VIEW, EDIT, DELETE, EXPORT events for PII fields
                </div>
              </div>
              <Toggle value={others.dpdpEnabled ?? false} onChange={v => set({ dpdpEnabled: v })} />
            </div>
            {others.dpdpEnabled && (
              <div style={{ padding: '10px 20px', borderTop: '1px solid var(--border)', background: 'rgba(139,92,246,0.05)' }}>
                <div style={{ fontSize: 12, color: '#7c3aed' }}>
                  ✓ DPDP Audit panel enabled — forms with <strong>DPDP Audit</strong> prop will show the shield button. PII fields will be encrypted and masked in list view.
                </div>
              </div>
            )}
            {!others.dpdpEnabled && (
              <div style={{ padding: '10px 20px', borderTop: '1px solid var(--border)', background: 'rgba(107,114,128,0.05)' }}>
                <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                  ⚠ DPDP Audit is disabled — PII encryption and audit logging will not work for this application.
                </div>
              </div>
            )}
          </Card>

        </div>
      ))}
    </div>
  )
}