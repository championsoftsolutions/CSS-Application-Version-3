import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { getAppProps, saveAppProps, execPlugin } from '../../api'
import StartupSqlPanel from './StartupSqlPanel'

// ── Types ─────────────────────────────────────────────────────────────────────
type TabId = 'General' | 'Application Parameters' | 'Mail Settings' | 'Styles'
type ParamType      = 'variable' | 'parameter'
type ParamValueType = 'Value' | 'Expression' | 'Query'

interface Parameter {
  id:        string
  name:      string
  title: string,
  type:      ParamType
  valueType: ParamValueType
  value:     string
  hidden:    boolean
}

interface MailConfig {
  service:             string
  secureConnection:    boolean
  rejectUnauthorized:  boolean
  username:            string
  password:            string
  host:                string
  port:                string
}

interface OthersConfig {
  loginControl:      boolean
  loginStartTime:    string   // 'HH:MM' — login allowed from
  loginEndTime:      string   // 'HH:MM' — login allowed until
  idleSession:       boolean
  idleTimeout:       string   // minutes of inactivity before logout
  idleTimeoutNotify: string   // minutes before timeout to warn
  passwordResetDays: string   // days after which a password must be reset (0 = never)
}

interface AppProps {
  general:    { applicationTitle: string }
  parameters: Parameter[]
  mail:       MailConfig
  others:     OthersConfig
  version:    string
  startupSql?:        string    // run by css-app after login, before parameters / variables
  startupSqlEnabled?: boolean
}

// ── Email service presets ─────────────────────────────────────────────────────
const EMAIL_SERVICES: Record<string, { host: string; port: string }> = {
  'Gmail / Google Workspace':              { host: 'smtp.gmail.com',                              port: '587' },
  'Microsoft Outlook / Hotmail':           { host: 'smtp-mail.outlook.com',                       port: '587' },
  'Microsoft 365 / Outlook 365':          { host: 'smtp.office365.com',                          port: '587' },
  'Yahoo Mail':                            { host: 'smtp.mail.yahoo.com',                         port: '465' },
  'Zoho Mail':                             { host: 'smtp.zoho.in',                                port: '587' },
  'AWS SES Asia Pacific (Mumbai)':         { host: 'email-smtp.ap-south-1.amazonaws.com',        port: '587' },
  'Mailgun':                               { host: 'smtp.mailgun.org',                            port: '587' },
  'SendGrid':                              { host: 'smtp.sendgrid.net',                           port: '587' },
  'Brevo (formerly Sendinblue)':          { host: 'smtp-relay.brevo.com',                        port: '587' },
  'Aliyun Enterprise (mxhichina)':        { host: 'smtp.mxhichina.com',                          port: '465' },
  'Custom SMTP':                           { host: '',                                             port: '' },
}

const DEFAULT_PROPS: AppProps = {
  general:    { applicationTitle: '' },
  parameters: [],
  mail: {
    service: 'Gmail / Google Workspace',
    secureConnection: false,
    rejectUnauthorized: false,
    username: '',
    password: '',
    host: 'smtp.gmail.com',
    port: '587',
  },
  others: {
    loginControl: false,
    loginStartTime: '',
    loginEndTime: '',
    idleSession: false,
    idleTimeout: '',
    idleTimeoutNotify: '',
    passwordResetDays: '',
  },
  version: '2.0.0',
}

const uid = () => `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

// ── Shared input styles ───────────────────────────────────────────────────────
const inp: React.CSSProperties = {
  width: '100%', padding: '9px 12px',
  border: '1px solid #e5e7eb', borderRadius: 6,
  fontSize: 13, fontFamily: "'Outfit', sans-serif",
  color: '#111', background: '#fff', outline: 'none',
}

const sel: React.CSSProperties = {
  ...inp, appearance: 'none' as const, cursor: 'pointer', paddingRight: 32,
}

// ── Main component ────────────────────────────────────────────────────────────
export default function SettingsPage() {
  const { app } = useAuthStore()
  const [activeTab, setActiveTab]   = useState<TabId>('General')
  const [props, setProps]           = useState<AppProps>(DEFAULT_PROPS)
  const [loading, setLoading]       = useState(true)
  const [saving, setSaving]         = useState(false)

  // Load appprops on mount
  useEffect(() => {
    if (!app) return
    getAppProps(app)
      .then(({ data }) => {
        if (data.appprops) {
          setProps(p => ({
            ...p,
            ...data.appprops,
            mail: { ...DEFAULT_PROPS.mail, ...(data.appprops.mail || {}) },
            others: { ...DEFAULT_PROPS.others, ...(data.appprops.others || {}) },
          }))
        }
      })
      .catch(() => toast.error('Failed to load settings'))
      .finally(() => setLoading(false))
  }, [app])

  const handleSave = async () => {
    if (!app) return
    setSaving(true)
    try {
      await saveAppProps(app, props)
      toast.success('Settings saved successfully')
    } catch {
      toast.error('Failed to save settings')
    } finally {
      setSaving(false)
    }
  }

  const TABS: TabId[] = ['General', 'Application Parameters', 'Mail Settings', 'Styles']

  return (
    <div style={{
      margin: '-28px -28px',
      display: 'flex', flexDirection: 'column',
      minHeight: 'calc(100vh - 52px)',
      fontFamily: "'Outfit', sans-serif",
      background: '#fff',
    }}>
      {/* ── Tab bar ────────────────────────────────────────────────────────── */}
      <div style={{
        display: 'flex', alignItems: 'center',
        borderBottom: '1px solid #e5e7eb',
        padding: '0 24px',
        background: '#fff', flexShrink: 0,
      }}>
        {TABS.map(tab => (
          <button key={tab} onClick={() => setActiveTab(tab)} style={{
            padding: '14px 16px', border: 'none', background: 'none',
            cursor: 'pointer', fontSize: 14, fontWeight: activeTab === tab ? 600 : 400,
            color: activeTab === tab ? '#111' : '#6b7280',
            borderBottom: activeTab === tab ? '2px solid #111' : '2px solid transparent',
            fontFamily: "'Outfit', sans-serif", whiteSpace: 'nowrap',
            marginBottom: -1, transition: 'color .15s',
          }}>
            {tab}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button onClick={handleSave} disabled={saving || loading} style={{
          padding: '8px 24px', borderRadius: 8, border: 'none',
          background: saving ? '#555' : '#111', color: '#fff',
          fontSize: 14, fontWeight: 600, cursor: saving ? 'wait' : 'pointer',
          fontFamily: "'Outfit', sans-serif", transition: 'background .15s',
        }}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>

      {/* ── Tab content ────────────────────────────────────────────────────── */}
      {loading ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 14 }}>
          Loading settings...
        </div>
      ) : (
        <div style={{ flex: 1, overflow: 'auto' }}>
          {activeTab === 'General'                && <GeneralTab    props={props} setProps={setProps} />}
          {activeTab === 'Application Parameters' && <ParametersArea props={props} setProps={setProps} app={app ?? ''} />}
          {activeTab === 'Mail Settings'          && <MailTab       props={props} setProps={setProps} app={app || ''} />}
          {activeTab === 'Styles'                 && <PlaceholderTab label="Styles" />}
        </div>
      )}
    </div>
  )
}

// ── General Tab ───────────────────────────────────────────────────────────────
function GeneralTab({ props, setProps }: { props: AppProps; setProps: React.Dispatch<React.SetStateAction<AppProps>> }) {
  return (
    <div style={{ padding: '28px 28px' }}>
      <div style={{ maxWidth: 500 }}>
        <label style={{ display: 'block', fontWeight: 600, fontSize: 14, color: '#111', marginBottom: 10 }}>
          Application Title
        </label>
        <input
          value={props.general.applicationTitle}
          onChange={e => setProps(p => ({ ...p, general: { ...p.general, applicationTitle: e.target.value } }))}
          style={inp}
          onFocus={e => e.currentTarget.style.borderColor = '#111'}
          onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
        />
        <p style={{ marginTop: 10, fontSize: 13, color: '#9ca3af', lineHeight: 1.6 }}>
          This is the title of your application. It will be used in the header of the application.
        </p>
      </div>
    </div>
  )
}

// ── Application Parameters: sub-tabs "Parameters" and "Run SQL" ───────────────
function ParametersArea({ props, setProps }: { props: AppProps; setProps: React.Dispatch<React.SetStateAction<AppProps>>; app?: string }) {
  const [sub, setSub] = useState<'params' | 'sql'>('params')
  const tab = (id: 'params' | 'sql', label: string) => (
    <button onClick={() => setSub(id)} style={{ padding: '8px 14px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13,
      fontWeight: sub === id ? 700 : 500, color: sub === id ? '#111827' : '#6b7280', borderBottom: `2px solid ${sub === id ? '#111827' : 'transparent'}` }}>{label}</button>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ display: 'flex', gap: 4, borderBottom: '1px solid #e5e7eb', padding: '0 12px', flexShrink: 0 }}>
        {tab('params', 'Parameters')}
        {tab('sql', 'Startup SQL (runs in css-app before parameters)')}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {sub === 'params' ? <ParametersTab props={props} setProps={setProps} />
          : <StartupSqlPanel value={props.startupSql ?? ''} enabled={props.startupSqlEnabled !== false}
              onChange={v => setProps(p => ({ ...p, startupSql: v }))}
              onEnabled={v => setProps(p => ({ ...p, startupSqlEnabled: v }))} />}
      </div>
    </div>
  )
}

// ── Application Parameters Tab ────────────────────────────────────────────────
function ParametersTab({ props, setProps }: { props: AppProps; setProps: React.Dispatch<React.SetStateAction<AppProps>> }) {
  const [selectedId, setSelectedId] = useState<string | null>(() => props.parameters[0]?.id ?? null)
  const [typeOpen, setTypeOpen]      = useState(false)
  const [vtOpen, setVtOpen]          = useState(false)

  const params    = props.parameters
  const selected  = params.find(p => p.id === selectedId) ?? null

  const setParams = (fn: (prev: Parameter[]) => Parameter[]) =>
    setProps(p => ({ ...p, parameters: fn(p.parameters) }))

  const addParam = () => {
    const np: Parameter = { id: uid(), name: 'new_param',title:'new_param', type: 'parameter', valueType: 'Value', value: '', hidden: false }
    setParams(prev => [...prev, np])
    setSelectedId(np.id)
  }

  const deleteParam = (id: string) => {
    setParams(prev => prev.filter(p => p.id !== id))
    if (selectedId === id) setSelectedId(params.find(p => p.id !== id)?.id ?? null)
  }

  const patchSelected = (patch: Partial<Parameter>) => {
    if (!selectedId) return
    setParams(prev => prev.map(p => p.id === selectedId ? { ...p, ...patch } : p))
  }

  const TypeBadge = ({ t }: { t: ParamType }) => (
    <span style={{
      padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      background: t === 'variable' ? '#eff6ff' : '#f0fdf4',
      color: t === 'variable' ? '#1d4ed8' : '#15803d',
      border: `1px solid ${t === 'variable' ? '#bfdbfe' : '#bbf7d0'}`,
    }}>{t}</span>
  )

  const VtBadge = ({ vt }: { vt: ParamValueType }) => (
    <span style={{
      padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      background: '#f9fafb', color: '#6b7280', border: '1px solid #e5e7eb',
    }}>{vt}</span>
  )

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 'calc(100vh - 100px)' }}>

      {/* ── Left panel ── */}
      <div style={{
        width: 330, borderRight: '1px solid #e5e7eb', flexShrink: 0,
        display: 'flex', flexDirection: 'column',
      }}>
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '16px 16px 12px', borderBottom: '1px solid #f3f4f6',
        }}>
          <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>Parameters</span>
          <button onClick={addParam} style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '6px 14px', borderRadius: 20, border: 'none',
            background: '#111', color: '#fff', fontSize: 13, fontWeight: 600,
            cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
          }}>
            <span style={{ fontSize: 16, lineHeight: 1 }}>+</span> Add
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          {params.length === 0 ? (
            <div style={{ padding: '32px 16px', textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>
              No parameters yet. Click + Add to create one.
            </div>
          ) : params.map(p => (
            <div key={p.id} onClick={() => setSelectedId(p.id)} style={{
              padding: '12px 14px', cursor: 'pointer', position: 'relative',
              borderBottom: '1px solid #f3f4f6',
              background: selectedId === p.id ? '#f0f9ff' : '#fff',
              borderLeft: `3px solid ${selectedId === p.id ? '#0747bd' : 'transparent'}`,
              transition: 'all .1s',
            }}
              onMouseEnter={e => { if (selectedId !== p.id) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
              onMouseLeave={e => { if (selectedId !== p.id) (e.currentTarget as HTMLElement).style.background = '#fff' }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                {/* Gear icon */}
                <span style={{ color: '#9ca3af', fontSize: 14, marginTop: 1, flexShrink: 0 }}>⚙</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, color: '#111', marginBottom: 4 }}>{p.name}</div>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 4 }}>
                    <TypeBadge t={p.type} />
                    <VtBadge vt={p.valueType} />
                  </div>
                  <div style={{
                    fontSize: 11, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace",
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    maxWidth: 220,
                  }}>
                    {p.value || '—'}
                  </div>
                </div>
                <button onClick={e => { e.stopPropagation(); deleteParam(p.id) }} style={{
                  background: 'none', border: '1px solid #e5e7eb', borderRadius: 5,
                  cursor: 'pointer', color: '#9ca3af',
                  width: 26, height: 26, display: 'flex', alignItems: 'center',
                  justifyContent: 'center', flexShrink: 0, padding: 0,
                  transition: 'all .15s',
                }}
                  onMouseEnter={e => {
                    e.currentTarget.style.borderColor = '#fca5a5'
                    e.currentTarget.style.color = '#ca0c45'
                    e.currentTarget.style.background = '#fff1f2'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.borderColor = '#e5e7eb'
                    e.currentTarget.style.color = '#9ca3af'
                    e.currentTarget.style.background = 'none'
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Right panel ── */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '24px 32px' }}>
        {!selected ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
            <span style={{ fontSize: 32 }}>⚙</span>
            <span style={{ fontSize: 14 }}>Select a parameter to edit</span>
          </div>
        ) : (
          <>
            {/* Edit card */}
            <div style={{ border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden', maxWidth: 600, marginBottom: 24 }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #e5e7eb', background: '#fafafa' }}>
                <div style={{ fontWeight: 700, fontSize: 15, color: '#111' }}>Edit Parameter</div>
                <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 3 }}>Changes save automatically</div>
              </div>

              <div style={{ padding: '20px' }}>

                {/* Type */}
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Type</label>
                  <div style={{ position: 'relative' }}>
                    <button onClick={() => { setTypeOpen(o => !o); setVtOpen(false) }} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      width: 180, padding: '9px 12px', border: '1px solid #e5e7eb',
                      borderRadius: 6, background: '#fff', cursor: 'pointer',
                      fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                    }}>
                      {selected.type === 'variable' ? 'Variable' : 'Parameter'}
                      <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                    </button>
                    {typeOpen && (
                      <div style={{
                        position: 'absolute', top: '100%', left: 0, zIndex: 50,
                        background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                        boxShadow: '0 4px 16px rgba(0,0,0,.1)', minWidth: 180, marginTop: 4,
                      }}>
                        {(['variable', 'parameter'] as ParamType[]).map(t => (
                          <button key={t} onClick={() => { patchSelected({ type: t }); setTypeOpen(false) }} style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            width: '100%', padding: '10px 14px', border: 'none', background: 'none',
                            cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif",
                            color: '#111', textTransform: 'capitalize',
                            borderRadius: t === 'variable' ? '8px 8px 0 0' : '0 0 8px 8px',
                          }}
                            onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                            onMouseLeave={e => e.currentTarget.style.background = 'none'}
                          >
                            {t === 'variable' ? 'Variable' : 'Parameter'}
                            {selected.type === t && <span style={{ fontSize: 12, color: '#0747bd' }}>✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Name */}
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Name</label>
                  <input
                    value={selected.name}
                    onChange={e => patchSelected({ name: e.target.value })}
                    style={{ ...inp, maxWidth: 460 }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                  />
                </div>

                  <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Title</label>
                  <input
                    value={selected.title || selected.name}
                    onChange={e => patchSelected({ title: e.target.value })}
                    style={{ ...inp, maxWidth: 460 }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                  />
                </div>

                {/* Value Type */}
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Value Type</label>
                  <div style={{ position: 'relative' }}>
                    <button onClick={() => { setVtOpen(o => !o); setTypeOpen(false) }} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      width: 180, padding: '9px 12px', border: '1px solid #e5e7eb',
                      borderRadius: 6, background: '#fff', cursor: 'pointer',
                      fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                    }}>
                      {selected.valueType}
                      <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                    </button>
                    {vtOpen && (
                      <div style={{
                        position: 'absolute', top: '100%', left: 0, zIndex: 50,
                        background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                        boxShadow: '0 4px 16px rgba(0,0,0,.1)', minWidth: 180, marginTop: 4,
                      }}>
                        {(['Value', 'Expression', 'Query'] as ParamValueType[]).map((vt, i, arr) => (
                          <button key={vt} onClick={() => { patchSelected({ valueType: vt }); setVtOpen(false) }} style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            width: '100%', padding: '10px 14px', border: 'none', background: 'none',
                            cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                            borderRadius: i === 0 ? '8px 8px 0 0' : i === arr.length - 1 ? '0 0 8px 8px' : '0',
                          }}
                            onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                            onMouseLeave={e => e.currentTarget.style.background = 'none'}
                          >
                            {vt}
                            {selected.valueType === vt && <span style={{ fontSize: 12, color: '#0747bd' }}>✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Value / Expression / Query content */}
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>
                    {selected.valueType === 'Value' ? 'Value' : selected.valueType === 'Expression' ? 'Expression' : 'SQL Query'}
                  </label>
                  {selected.valueType === 'Value' ? (
                    <input
                      value={selected.value}
                      onChange={e => patchSelected({ value: e.target.value })}
                      style={{ ...inp, maxWidth: 460 }}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                    />
                  ) : (
                    <textarea
                      value={selected.value}
                      onChange={e => patchSelected({ value: e.target.value })}
                      rows={4}
                      style={{
                        ...inp, maxWidth: 460, resize: 'vertical', lineHeight: 1.6,
                        fontFamily: "'JetBrains Mono', monospace", fontSize: 12,
                      }}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                    />
                  )}
                </div>

                {/* Hidden property */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
                  onClick={() => patchSelected({ hidden: !selected.hidden })}>
                  {/* Small toggle */}
                  <div style={{
                    width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
                    background: selected.hidden ? '#374151' : '#e5e7eb',
                    position: 'relative', transition: 'background .2s', flexShrink: 0,
                    border: `1px solid ${selected.hidden ? '#374151' : '#d1d5db'}`,
                  }}>
                    <div style={{
                      position: 'absolute', top: 2,
                      left: selected.hidden ? 17 : 2,
                      width: 14, height: 14, borderRadius: '50%',
                      background: '#fff',
                      boxShadow: '0 1px 3px rgba(0,0,0,.2)',
                      transition: 'left .2s',
                    }} />
                  </div>
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#374151', userSelect: 'none' }}>
                    Hidden Property
                  </span>
                </div>
              </div>
            </div>

            {/* Preview card */}
            <div style={{ border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden', maxWidth: 600 }}>
              <div style={{ padding: '14px 20px', borderBottom: '1px solid #e5e7eb', background: '#fafafa' }}>
                <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>Preview</span>
              </div>
              <div style={{ padding: '16px 20px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 24px' }}>
                {[
                  { label: 'Name',       value: selected.name },
                  { label: 'Type',       value: selected.type === 'variable' ? 'Variable' : 'Parameter' },
                  { label: 'Value Type', value: selected.valueType },
                  { label: 'Hidden',     value: selected.hidden ? 'Yes' : 'No' },
                ].map(row => (
                  <div key={row.label}>
                    <span style={{ fontSize: 13, color: '#6b7280' }}>{row.label}: </span>
                    <span style={{ fontSize: 13, color: '#111', fontWeight: 500 }}>{row.value}</span>
                  </div>
                ))}
                <div style={{ gridColumn: '1 / -1' }}>
                  <span style={{ fontSize: 13, color: '#6b7280' }}>Value: </span>
                  <span style={{
                    fontSize: 12, color: '#374151',
                    fontFamily: "'JetBrains Mono', monospace",
                  }}>{selected.value || '—'}</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Mail Settings helpers (module-scope: stable identity → inputs keep focus) ──
const MailToggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <div onClick={() => onChange(!value)} style={{
    width: 44, height: 24, borderRadius: 12, cursor: 'pointer',
    background: value ? '#374151' : '#d1d5db', position: 'relative', transition: 'background .2s',
    flexShrink: 0,
  }}>
    <div style={{
      position: 'absolute', top: 2, left: value ? 22 : 2,
      width: 20, height: 20, borderRadius: '50%',
      background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)',
      transition: 'left .2s',
    }} />
  </div>
)

const MailSectionBox = ({ children }: { children: React.ReactNode }) => (
  <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden', marginBottom: 10 }}>
    {children}
  </div>
)

const MailToggleRow = ({
  label, hint, value, onChange,
}: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void }) => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px' }}>
    <div>
      <div style={{ fontSize: 14, fontWeight: 500, color: '#111' }}>{label}</div>
      <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 2 }}>{hint}</div>
    </div>
    <MailToggle value={value} onChange={onChange} />
  </div>
)

// ── Mail Settings Tab ─────────────────────────────────────────────────────────
function MailTab({ props, setProps, app }: { props: AppProps; setProps: React.Dispatch<React.SetStateAction<AppProps>>; app: string }) {
  const [serviceOpen, setServiceOpen] = useState(false)
  const [testEmail, setTestEmail] = useState('')
  const [testing, setTesting]     = useState(false)
  const mail = props.mail

  const setMail = (patch: Partial<MailConfig>) =>
    setProps(p => ({ ...p, mail: { ...p.mail, ...patch } }))

  const selectService = (service: string) => {
    const preset = EMAIL_SERVICES[service]
    setMail({ service, host: preset.host, port: preset.port })
    setServiceOpen(false)
  }

  // Send a test email via the Mail plugin using the CURRENT (even unsaved)
  // settings. Requires the "Mail Service" plugin to be installed (Admin → Plugins).
  const sendTest = async () => {
    const to = (testEmail || mail.username || '').trim()
    if (!app) { toast.error('No application selected'); return }
    if (!to) { toast.error('Enter a recipient email'); return }
    setTesting(true)
    try {
      const res = await execPlugin(app, 'com.css.mail', 'MAIL.TEST', { to, config: mail })
      const out = res?.data
      if (out && out.status) toast.success(`Test email sent to ${to}`)
      else toast.error(out?.message || 'Failed to send test email')
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e?.message || 'Failed to send test email')
    } finally { setTesting(false) }
  }

  return (
    <div style={{ padding: '28px 28px' }}>
      <div style={{ maxWidth: 520 }}>
        <h2 style={{ fontWeight: 700, fontSize: 18, color: '#111', marginBottom: 20 }}>SMTP Options</h2>

        {/* Email Service */}
        <div style={{ marginBottom: 16 }}>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#111', marginBottom: 8 }}>
            Email Service
          </label>
          <div style={{ position: 'relative' }}>
            <button onClick={() => setServiceOpen(o => !o)} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              width: 260, padding: '9px 14px', border: '1px solid #e5e7eb',
              borderRadius: 8, background: '#fff', cursor: 'pointer',
              fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
            }}>
              {mail.service}
              <span style={{ fontSize: 9, color: '#9ca3af', marginLeft: 8 }}>▼</span>
            </button>

            {serviceOpen && (
              <div style={{
                position: 'absolute', top: '100%', left: 0, zIndex: 50,
                background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                boxShadow: '0 4px 20px rgba(0,0,0,.1)', width: 260, marginTop: 4,
              }}>
                {Object.keys(EMAIL_SERVICES).map((svc, i, arr) => (
                  <button key={svc} onClick={() => selectService(svc)} style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    width: '100%', padding: '10px 14px', border: 'none', background: 'none',
                    cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                    textAlign: 'left',
                    borderRadius: i === 0 ? '8px 8px 0 0' : i === arr.length - 1 ? '0 0 8px 8px' : '0',
                  }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                    onMouseLeave={e => e.currentTarget.style.background = 'none'}
                  >
                    {svc}
                    {mail.service === svc && <span style={{ fontSize: 12, color: '#0747bd' }}>✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
          <p style={{ fontSize: 12, color: '#9ca3af', marginTop: 8 }}>
            Select your email provider or custom SMTP
          </p>
        </div>

        {/* Secure Connection */}
        <MailSectionBox>
          <MailToggleRow
            label="Secure Connection"
            hint="Use SSL/TLS for the connection"
            value={mail.secureConnection}
            onChange={v => setMail({ secureConnection: v })}
          />
        </MailSectionBox>

        {/* Authentication */}
        <MailSectionBox>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid #f3f4f6' }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: '#111' }}>Authentication</div>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 6 }}>Username</label>
              <input
                type="email" value={mail.username} placeholder="user@example.com"
                onChange={e => setMail({ username: e.target.value })}
                style={inp}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 6 }}>Password</label>
              <input
                type="password" value={mail.password} placeholder="••••••••"
                onChange={e => setMail({ password: e.target.value })}
                style={inp}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
              />
            </div>
          </div>
        </MailSectionBox>

        {/* Reject Unauthorized */}
        <MailSectionBox>
          <MailToggleRow
            label="Reject Unauthorized"
            hint="Reject unauthorized TLS certificates"
            value={mail.rejectUnauthorized}
            onChange={v => setMail({ rejectUnauthorized: v })}
          />
        </MailSectionBox>

        {/* Custom SMTP host/port */}
        {mail.service === 'Custom SMTP' && (
          <MailSectionBox>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid #f3f4f6' }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#111' }}>Server</div>
            </div>
            <div style={{ padding: '14px 16px', display: 'flex', gap: 12 }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 6 }}>Host</label>
                <input
                  value={mail.host} placeholder="smtp.example.com"
                  onChange={e => setMail({ host: e.target.value })}
                  style={inp}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                />
              </div>
              <div style={{ width: 100 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 6 }}>Port</label>
                <input
                  value={mail.port} placeholder="587"
                  onChange={e => setMail({ port: e.target.value })}
                  style={inp}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                />
              </div>
            </div>
          </MailSectionBox>
        )}

        {/* Send test email */}
        <MailSectionBox>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid #f3f4f6' }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: '#111' }}>Send Test Email</div>
            <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 2 }}>
              Uses the settings above (save first to persist). Requires the “Mail Service” plugin to be installed.
            </div>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', gap: 12, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 6 }}>Recipient</label>
              <input
                type="email" value={testEmail} placeholder={mail.username || 'test@example.com'}
                onChange={e => setTestEmail(e.target.value)}
                style={inp}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
              />
            </div>
            <button onClick={sendTest} disabled={testing}
              style={{
                padding: '10px 18px', borderRadius: 8, border: 'none',
                background: '#0747bd', color: '#fff', fontWeight: 600, fontSize: 13,
                cursor: testing ? 'default' : 'pointer', opacity: testing ? 0.6 : 1,
                whiteSpace: 'nowrap', fontFamily: "'Outfit', sans-serif",
              }}>
              {testing ? 'Sending…' : 'Send Test Email'}
            </button>
          </div>
        </MailSectionBox>
      </div>
    </div>
  )
}

// ── Placeholder for unbuilt tabs ──────────────────────────────────────────────
function PlaceholderTab({ label }: { label: string }) {
  return (
    <div style={{
      flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
      flexDirection: 'column', gap: 10, padding: '60px',
      color: '#9ca3af',
    }}>
      <div style={{ fontSize: 32, opacity: .3 }}>⊙</div>
      <div style={{ fontSize: 14 }}>{label} — coming soon</div>
    </div>
  )
}