import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { getAppList } from '../api'
import api from '../api/client'
import { Btn, PageHeader, Card } from '../components/ui'

interface App { lable: string; schema: string; dbtype?: string }

interface ChatSlot {
  id:          string
  label:       string    // display name e.g. "Stock Balance"
  keywords:    string[]  // trigger words
  sql:         string    // SELECT query with :param placeholders
  hint:        string    // suggestion chip label
  msgTemplate: string    // e.g. "Hello {username}, your Total Sale Count is {Total Sale Count}"
}

interface ChatbotConfig {
  enabled:    boolean
  botName:    string
  welcome:    string
  noMatchMsg: string
  slots:      ChatSlot[]
}

const DEFAULT_CONFIG: ChatbotConfig = {
  enabled:    false,
  botName:    'CSS Assistant',
  welcome:    'Hi! I can help you query data. Type a keyword below.',
  noMatchMsg: 'Sorry, I did not understand that. Try one of the suggestions.',
  slots:      [],
}

const uid = () => Math.random().toString(36).slice(2, 9)

const inp: React.CSSProperties = {
  width: '100%', padding: '8px 12px', borderRadius: 8,
  border: '1px solid var(--border)', background: 'var(--bg3)',
  color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-body, inherit)', outline: 'none',
}
const lbl: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text2)', marginBottom: 5,
}
const textarea: React.CSSProperties = {
  ...inp, resize: 'vertical', minHeight: 80, lineHeight: 1.5,
  fontFamily: "'JetBrains Mono', monospace", fontSize: 12,
}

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
export default function ChatbotPage() {
  const [apps,         setApps]         = useState<App[]>([])
  const [loadingApps,  setLoadingApps]  = useState(true)
  const [selectedApp,  setSelectedApp]  = useState('')
  const [config,       setConfig]       = useState<ChatbotConfig>(DEFAULT_CONFIG)
  const [loading,      setLoading]      = useState(false)
  const [saving,       setSaving]       = useState(false)
  const [editSlotId,   setEditSlotId]   = useState<string | null>(null)
  const [kwInput,      setKwInput]      = useState('')   // raw comma string — only parsed on blur

  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(({ data }: any) => setApps(data.apps || []))
      .catch(() => toast.error('Could not load applications'))
      .finally(() => setLoadingApps(false))
  }, [])

  const _grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
  const _dbtypes  = Object.keys(_grouped)
  const _activeDb = _dbtypes.find(dt => _grouped[dt].some(a => a.lable === selectedApp)) || _dbtypes[0] || 'postgres'

  const selectApp = (app: string) => {
    setSelectedApp(app); setLoading(true); setEditSlotId(null)
    api.get(`/api/chatbot/${app}/config`)
      .then(({ data }) => setConfig(data.config ? { ...DEFAULT_CONFIG, ...data.config } : DEFAULT_CONFIG))
      .catch(() => toast.error('Failed to load chatbot config'))
      .finally(() => setLoading(false))
  }

  const save = async () => {
    if (!selectedApp) return
    setSaving(true)
    try {
      await api.put(`/api/chatbot/${selectedApp}/config`, config)
      toast.success('Chatbot config saved')
    } catch {
      toast.error('Failed to save')
    } finally { setSaving(false) }
  }

  const setCfg = (patch: Partial<ChatbotConfig>) => setConfig(c => ({ ...c, ...patch }))
  const setSlot = (id: string, patch: Partial<ChatSlot>) =>
    setCfg({ slots: config.slots.map(s => s.id === id ? { ...s, ...patch } : s) })
  const addSlot = () => {
    const ns: ChatSlot = { id: uid(), label: 'New Query', keywords: [], sql: 'SELECT * FROM table_name LIMIT 10', hint: 'Type a keyword', msgTemplate: '' }
    setCfg({ slots: [...config.slots, ns] }); setEditSlotId(ns.id)
  }
  const deleteSlot = (id: string) => { setCfg({ slots: config.slots.filter(s => s.id !== id) }); if (editSlotId === id) setEditSlotId(null) }

  const editSlot = config.slots.find(s => s.id === editSlotId)
  // Sync kwInput when selected slot changes
  useEffect(() => {
    setKwInput(editSlot ? editSlot.keywords.join(', ') : '')
  }, [editSlotId])

  return (
    <div className="animate-in">
      <PageHeader
        title="Chatbot Setup"
        subtitle="Configure keyword-driven data queries for app users"
        action={selectedApp ? <Btn onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn> : undefined}
      />

      {/* App selector */}
      <Card style={{ marginBottom: 20, padding: '20px 24px' }}>
        <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
          Select Application
        </div>
        {loadingApps ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
        ) : (
          <div>
            {/* DB type tabs */}
            <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:12 }}>
              {_dbtypes.map(dt => (
                <button key={dt}
                  onClick={() => { const first = _grouped[dt][0]; if (first) selectApp(first.lable) }}
                  style={{ padding:'7px 18px', cursor:'pointer', border:'none', borderBottom:_activeDb===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', fontWeight:700, fontSize:12, marginBottom:-2, color:_activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:6 }}>
                  <span>{DB_ICONS[dt]||'🗄'}</span>{DB_LABELS[dt]||dt}
                  <span style={{ fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'1px 6px', color:'var(--text3)' }}>{_grouped[dt].length}</span>
                </button>
              ))}
            </div>
            {/* App buttons for active DB type */}
            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              {(_grouped[_activeDb]||[]).map(app => (
                <button key={app.lable} onClick={() => selectApp(app.lable)}
                  style={{ padding:'7px 16px', borderRadius:8, cursor:'pointer', fontFamily:'var(--font-head)', fontWeight:700, fontSize:13, border:`2px solid ${selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--border)'}`, background:selectedApp===app.lable ? (DB_COLORS[_activeDb]||'#1d4ed8')+'15' : 'var(--bg3)', color:selectedApp===app.lable ? DB_COLORS[_activeDb]||'var(--accent)' : 'var(--text2)', transition:'all .15s' }}>
                  {app.lable}
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      {selectedApp && (loading ? (
        <Card style={{ padding: 24, color: 'var(--text3)', fontSize: 13 }}>Loading config…</Card>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

          {/* ── Bot Settings ── */}
          <Card style={{ padding: '20px 24px' }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)', marginBottom: 16 }}>Bot Settings</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 16, alignItems: 'start' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg3)' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Enable Chatbot</div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>Show bot in css-app</div>
                </div>
                <Toggle value={config.enabled} onChange={v => setCfg({ enabled: v })} />
              </div>
              <div>
                <label style={lbl}>Bot Name</label>
                <input value={config.botName} onChange={e => setCfg({ botName: e.target.value })} style={inp} placeholder="CSS Assistant" />
              </div>
              <div>
                <label style={lbl}>Welcome Message</label>
                <input value={config.welcome} onChange={e => setCfg({ welcome: e.target.value })} style={inp} placeholder="Hi! How can I help you?" />
              </div>
              <div>
                <label style={lbl}>No Match Message</label>
                <input value={config.noMatchMsg} onChange={e => setCfg({ noMatchMsg: e.target.value })} style={inp} placeholder="Sorry, I didn't understand that." />
              </div>
            </div>
          </Card>

          {/* ── Query Slots as Tabs ── */}
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            {/* Tab bar */}
            <div style={{ display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--border)', background: 'var(--bg3)', overflowX: 'auto' }}>
              {config.slots.map((slot, i) => (
                <div key={slot.id} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                  <button onClick={() => setEditSlotId(slot.id)} style={{
                    padding: '11px 18px', border: 'none', cursor: 'pointer',
                    fontFamily: 'var(--font-head)', fontWeight: editSlotId === slot.id ? 700 : 500,
                    fontSize: 13,
                    background: 'transparent',
                    color: editSlotId === slot.id ? 'var(--accent)' : 'var(--text2)',
                    borderBottom: editSlotId === slot.id ? '2px solid var(--accent)' : '2px solid transparent',
                    marginBottom: -1, whiteSpace: 'nowrap', transition: 'color .1s',
                  }}>
                    {slot.label || `Slot ${i + 1}`}
                  </button>
                  <button onClick={e => { e.stopPropagation(); deleteSlot(slot.id) }}
                    title="Delete slot"
                    style={{ border: 'none', background: 'transparent', color: 'var(--danger,#ca0c45)', cursor: 'pointer', fontSize: 12, padding: '0 6px 0 0', opacity: 0.5, lineHeight: 1 }}
                    onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
                    onMouseLeave={e => (e.currentTarget.style.opacity = '0.5')}>✕</button>
                </div>
              ))}
              <button onClick={addSlot} style={{
                padding: '10px 16px', border: 'none', background: 'transparent',
                color: 'var(--accent)', cursor: 'pointer', fontSize: 13, fontWeight: 700,
                flexShrink: 0, whiteSpace: 'nowrap', fontFamily: 'inherit',
              }}>+ Add Slot</button>
            </div>

            {/* Tab content */}
            {editSlot ? (
              <div style={{ padding: '24px 24px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16, marginBottom: 20 }}>
                  <div>
                    <label style={lbl}>Slot Label</label>
                    <input value={editSlot.label} onChange={e => setSlot(editSlot.id, { label: e.target.value })} style={inp} placeholder="e.g. Stock Balance" />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Shown as result header</div>
                  </div>
                  <div>
                    <label style={lbl}>Keywords (comma separated)</label>
                    <input
                      value={kwInput}
                      onChange={e => setKwInput(e.target.value)}
                      onBlur={e => setSlot(editSlot.id, { keywords: e.target.value.split(',').map(k => k.trim()).filter(Boolean) })}
                      style={inp} placeholder="stock, balance, qty"
                    />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Triggers this query</div>
                  </div>
                  <div>
                    <label style={lbl}>User Hint</label>
                    <input value={editSlot.hint} onChange={e => setSlot(editSlot.id, { hint: e.target.value })} style={inp} placeholder='e.g. Type "stock" to check stock' />
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Shown as suggestion chip</div>
                  </div>
                </div>

                <div>
                  <label style={lbl}>SQL Query</label>
                  <textarea
                    value={editSlot.sql}
                    onChange={e => setSlot(editSlot.id, { sql: e.target.value })}
                    style={{ ...textarea, minHeight: 140 }}
                    placeholder="SELECT item, qty FROM stock WHERE item ILIKE '%' || :search || '%' LIMIT 50"
                    spellCheck={false}
                  />
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 5, lineHeight: 1.6 }}>
                    Use <code style={{ background: 'var(--bg3)', padding: '1px 5px', borderRadius: 4 }}>:search</code> (user typed text) ·
                    <code style={{ background: 'var(--bg3)', padding: '1px 5px', borderRadius: 4, marginLeft: 4 }}>:username</code> (logged-in user) ·
                    SELECT only — DML is blocked.
                  </div>
                </div>

              <div style={{ marginTop: 16 }}>
                <label style={lbl}>Message Template <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional — for single-row results)</span></label>
                <input
                  value={editSlot.msgTemplate || ''}
                  onChange={e => setSlot(editSlot.id, { msgTemplate: e.target.value })}
                  style={inp}
                  placeholder="Hello {username}, Total Sale Count is {Total Sale Count} and Value is {Total Sale Value}"
                />
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
                  Use {'{'}<code style={{ background: 'var(--bg3)', padding: '1px 4px', borderRadius: 4 }}>column_name</code>{'}'} to insert SQL result values.
                  If blank, always shows table.
                </div>
              </div>

                {/* Keyword preview chips */}
                {editSlot.keywords.length > 0 && (
                  <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 600 }}>Triggers:</span>
                    {editSlot.keywords.map(kw => (
                      <span key={kw} style={{ fontSize: 11, background: 'rgba(7,71,189,.1)', color: 'var(--accent)', padding: '2px 8px', borderRadius: 5, fontWeight: 600 }}>{kw}</span>
                    ))}
                    {editSlot.hint && <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 8 }}>💬 {editSlot.hint}</span>}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ padding: '48px 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: 'var(--text3)' }}>
                <div style={{ fontSize: 28 }}>🤖</div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Click + Add Slot to create a query</div>
              </div>
            )}
          </Card>
        </div>
      ))}
    </div>
  )
}