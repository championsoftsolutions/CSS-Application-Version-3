import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { getAppSetting, saveAppSetting, getAppList } from '../api'
import { PageHeader, Card, Btn, Field } from '../components/ui'

const defaultSetting = {
  companytitle: '',
  companydescription: '',
  logoPath: '/app/clogo.png',
  allowMobile: true,
  allowDesktop: true,
  allowTablet: true,
  messages: [],
  // default message set dynamically from app name
  theme: {
    light: { primary: '#0d5eaa', secondary: '' },
    dark: {},
    form:   { font: 'Calibri', fontSize: '14px', background: '#0d5eaa', color: 'white' },
    report: { font: 'Calibri', fontSize: '14px', background: '#0d5eaa', color: 'white' },
  },
  notifications: false,
  notificationsConfig: {},
}

export default function AppSetting() {
  const [apps, setApps]         = useState<string[]>([])
  const [selectedApp, setSelectedApp] = useState('')
  const [setting, setSetting] = useState<any>(defaultSetting)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving]   = useState(false)
  const [msgInput, setMsgInput] = useState('')
  const [editMsgIdx, setEditMsgIdx] = useState<number | null>(null)

  // Load app list on mount
  useEffect(() => {
    getAppList().then(({ data }: any) => {
      const list = (data?.apps || []).map((a: any) => a.lable || a.name || String(a))
      setApps(list)
      if (list.length === 1) setSelectedApp(list[0])
    }).catch(() => {})
  }, [])

  // Load setting when selectedApp changes
  useEffect(() => {
    if (!selectedApp) return
    setLoading(true)
    getAppSetting(selectedApp === '__common__' ? undefined : selectedApp)
      .then(({ data }: any) => {
        const s = data?.settings || data || defaultSetting
        setSetting({ ...defaultSetting, ...s,
          theme: { ...defaultSetting.theme, ...(s.theme || {}),
            light:  { ...defaultSetting.theme.light,  ...(s.theme?.light  || {}) },
            form:   { ...defaultSetting.theme.form,   ...(s.theme?.form   || {}) },
            report: { ...defaultSetting.theme.report, ...(s.theme?.report || {}) },
          },
          messages: s.messages?.length ? s.messages : [`Welcome To CSS ${selectedApp && selectedApp !== '__common__' ? selectedApp : ''} Application`.replace(/  +/g, ' ').trim()],
        })
      })
      .catch(() => toast.error('Failed to load settings'))
      .finally(() => setLoading(false))
  }, [selectedApp])

  const save = async () => {
    setSaving(true)
    try {
      // Strip server-only fields before saving
      const { licence, licenceMSG, licData, status, message, ...cleanSetting } = setting
      await saveAppSetting(cleanSetting, selectedApp === '__common__' ? undefined : selectedApp)
      toast.success('Settings saved!')
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Save failed')
    } finally { setSaving(false) }
  }

  const set = (path: string, val: any) => {
    setSetting((prev: any) => {
      const next = { ...prev }
      const keys = path.split('.')
      let obj = next
      for (let i = 0; i < keys.length - 1; i++) {
        obj[keys[i]] = { ...obj[keys[i]] }
        obj = obj[keys[i]]
      }
      obj[keys[keys.length - 1]] = val
      return next
    })
  }

  const addMessage = () => {
    if (!msgInput.trim()) return
    if (editMsgIdx !== null) {
      setSetting((p: any) => {
        const msgs = [...(p.messages || [])]
        msgs[editMsgIdx] = msgInput.trim()
        return { ...p, messages: msgs }
      })
      setEditMsgIdx(null)
    } else {
      setSetting((p: any) => ({ ...p, messages: [...(p.messages || []), msgInput.trim()] }))
    }
    setMsgInput('')
  }

  const removeMessage = (i: number) =>
    setSetting((p: any) => ({ ...p, messages: p.messages.filter((_: any, idx: number) => idx !== i) }))

  const inp: React.CSSProperties = {
    width: '100%', padding: '8px 10px', borderRadius: 6,
    border: '1px solid var(--border)', background: 'var(--bg2)',
    color: 'var(--text)', fontSize: 13, boxSizing: 'border-box',
  }
  const sectionTitle = (t: string) => (
    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase',
      letterSpacing: '.06em', marginBottom: 12, marginTop: 4 }}>{t}</div>
  )

  return (
    <div className="animate-in">
      <PageHeader title="App Settings" subtitle="Configure css-app appearance, theme and behaviour"
        action={<Btn loading={saving} onClick={save} disabled={!selectedApp}>💾 Save Settings</Btn>} />

      {/* App Selector */}
      <div style={{ marginBottom: 20 }}>
        <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text3)',
          textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Application</label>
        <select value={selectedApp} onChange={e => setSelectedApp(e.target.value)}
          style={{ padding: '8px 12px', borderRadius: 7, border: '1px solid var(--border)',
            background: 'var(--bg2)', color: 'var(--text)', fontSize: 13, minWidth: 220, cursor: 'pointer' }}>
          <option value="">— Select Application —</option>
          <option value="__common__">Common (app.setting.json)</option>
          {apps.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>

      {!selectedApp ? (
        <div style={{ color: 'var(--text3)', fontSize: 13, padding: '40px 0', textAlign: 'center' }}>
          Select an application to configure its settings
        </div>
      ) : loading ? (
        <div style={{ color: 'var(--text3)', padding: 40, textAlign: 'center' }}>Loading…</div>
      ) : (
      <div style={{ display: 'grid', gap: 20 }}>

        {/* ── Company Info ── */}
        <Card style={{ padding: 24 }}>
          {sectionTitle('Company Information')}
          <div style={{ display: 'grid', gap: 14 }}>
            <Field label="Company Title">
              <input style={inp} value={setting.companytitle}
                onChange={e => set('companytitle', e.target.value)}
                placeholder="NETWORK CLOTHING COMPANY PVT LTD" />
            </Field>
            <Field label="Company Description (HTML)">
              <textarea style={{ ...inp, minHeight: 100, resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                value={setting.companydescription}
                onChange={e => set('companydescription', e.target.value)}
                placeholder="<p>Company description HTML...</p>" />
            </Field>
            <Field label="Logo Path">
              <input style={inp} value={setting.logoPath}
                onChange={e => set('logoPath', e.target.value)}
                placeholder="/app/clogo.png" />
            </Field>
            <Field label="Login Page Background Image">
              <input style={inp} value={setting.loginBackgroundPath ?? ''}
                onChange={e => set('loginBackgroundPath', e.target.value)}
                placeholder="/app/bg-garment.jpg" />
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
                Behind the login page (designs 1, 2, 4, 5; design 3 keeps its denim look). Empty = plain colour.
                Put the file in css-app <code>public/</code> — e.g. <code>public/bg-garment.jpg</code> → <code>/app/bg-garment.jpg</code>. About 1920×1080, under 300 KB.
              </div>
            </Field>
            <Field label="Layout Background Image (after login)">
              <input style={inp} value={setting.backgroundPath ?? ''}
                onChange={e => set('backgroundPath', e.target.value)}
                placeholder="/app/background.png" />
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
                Behind the main screen after login (menu page). Empty = plain.
              </div>
            </Field>
            <Field label="Login Page Design">
              <select style={inp} value={String(setting.loginDesign ?? 2)}
                onChange={e => set('loginDesign', Number(e.target.value))}>
                <option value="1">Design 1 — classic (wave header, card on the right)</option>
                <option value="2">Design 2 — centred card with woven brand panel (default)</option>
                <option value="3">Design 3 — sewn label on denim</option>
                <option value="4">Design 4 — corporate split (brand panel + sign-in panel)</option>
                <option value="5">Design 5 — centred card on a lit background</option>
              </select>
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
                Preview any design without saving: add <code>?design=1</code> … <code>?design=5</code> to the login address.
              </div>
            </Field>
          </div>
        </Card>

        {/* ── Theme ── */}
        <Card style={{ padding: 24 }}>
          {sectionTitle('Theme')}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <Field label="Primary Colour">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="color" value={setting.theme?.light?.primary || '#0d5eaa'}
                  onChange={e => set('theme.light.primary', e.target.value)}
                  style={{ width: 44, height: 34, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', background: 'var(--bg2)' }} />
                <input style={{ ...inp, flex: 1 }} value={setting.theme?.light?.primary || ''}
                  onChange={e => set('theme.light.primary', e.target.value)} placeholder="#0d5eaa" />
              </div>
            </Field>

          </div>
          <div style={{ marginTop: 16 }}>
            {sectionTitle('Form Theme')}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 14 }}>
              <Field label="Font">
                <input style={inp} value={setting.theme?.form?.font || ''}
                  onChange={e => set('theme.form.font', e.target.value)} placeholder="Calibri" />
              </Field>
              <Field label="Font Size">
                <input style={inp} value={setting.theme?.form?.fontSize || ''}
                  onChange={e => set('theme.form.fontSize', e.target.value)} placeholder="14px" />
              </Field>
              <Field label="Text Size">
                <select style={inp} value={setting.theme?.form?.textSize || 'Normal'}
                  onChange={e => set('theme.form.textSize', e.target.value)}>
                  <option value="Small">Small</option>
                  <option value="Normal">Normal</option>
                  <option value="Large">Large</option>
                </select>
              </Field>
              <Field label="Text Weight">
                <select style={inp} value={setting.theme?.form?.fontWeight || 'Regular'}
                  onChange={e => set('theme.form.fontWeight', e.target.value)}>
                  <option value="Regular">Regular</option>
                  <option value="Bolder">Bolder</option>
                  <option value="Boldest">Boldest</option>
                </select>
              </Field>
              <Field label="Background">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="color" value={setting.theme?.form?.background || '#0d5eaa'}
                    onChange={e => set('theme.form.background', e.target.value)}
                    style={{ width: 34, height: 34, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', background: 'var(--bg2)' }} />
                  <input style={{ ...inp, flex: 1 }} value={setting.theme?.form?.background || ''}
                    onChange={e => set('theme.form.background', e.target.value)} placeholder="#0d5eaa" />
                </div>
              </Field>
              <Field label="Text Colour">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="color" value={setting.theme?.form?.color || '#ffffff'}
                    onChange={e => set('theme.form.color', e.target.value)}
                    style={{ width: 34, height: 34, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', background: 'var(--bg2)' }} />
                  <input style={{ ...inp, flex: 1 }} value={setting.theme?.form?.color || ''}
                    onChange={e => set('theme.form.color', e.target.value)} placeholder="white" />
                </div>
              </Field>
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            {sectionTitle('Report Theme')}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 14 }}>
              <Field label="Font">
                <input style={inp} value={setting.theme?.report?.font || ''}
                  onChange={e => set('theme.report.font', e.target.value)} placeholder="Calibri" />
              </Field>
              <Field label="Font Size">
                <input style={inp} value={setting.theme?.report?.fontSize || ''}
                  onChange={e => set('theme.report.fontSize', e.target.value)} placeholder="14px" />
              </Field>
              <Field label="Background">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="color" value={setting.theme?.report?.background || '#0d5eaa'}
                    onChange={e => set('theme.report.background', e.target.value)}
                    style={{ width: 34, height: 34, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', background: 'var(--bg2)' }} />
                  <input style={{ ...inp, flex: 1 }} value={setting.theme?.report?.background || ''}
                    onChange={e => set('theme.report.background', e.target.value)} placeholder="#0d5eaa" />
                </div>
              </Field>
              <Field label="Text Colour">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="color" value={setting.theme?.report?.color || '#ffffff'}
                    onChange={e => set('theme.report.color', e.target.value)}
                    style={{ width: 34, height: 34, padding: 2, border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', background: 'var(--bg2)' }} />
                  <input style={{ ...inp, flex: 1 }} value={setting.theme?.report?.color || ''}
                    onChange={e => set('theme.report.color', e.target.value)} placeholder="white" />
                </div>
              </Field>
            </div>
          </div>
        </Card>



        {/* ── Messages ── */}
        <Card style={{ padding: 24 }}>
          {sectionTitle('Login Page Messages')}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input style={{ ...inp, flex: 1 }} value={msgInput}
              onChange={e => setMsgInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), addMessage())}
              placeholder="Type a message and press Enter or Add" />
            <Btn onClick={addMessage}>{editMsgIdx !== null ? '✎ Update' : '+ Add'}</Btn>
          </div>
          {(setting.messages || []).length === 0 ? (
            <div style={{ color: 'var(--text3)', fontSize: 12 }}>No messages</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(setting.messages || []).map((m: string, i: number) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10,
                  padding: '8px 12px', background: editMsgIdx === i ? 'rgba(7,71,189,.08)' : 'var(--bg3)', borderRadius: 6,
                  border: editMsgIdx === i ? '1px solid var(--accent)' : '1px solid transparent' }}>
                  <span style={{ flex: 1, fontSize: 13 }}>{m}</span>
                  <button onClick={() => { setEditMsgIdx(i); setMsgInput(m) }}
                    title="Edit"
                    style={{ background: 'none', border: 'none', cursor: 'pointer',
                      color: 'var(--accent)', fontSize: 13, lineHeight: 1 }}>✎</button>
                  <button onClick={() => { removeMessage(i); if (editMsgIdx === i) { setEditMsgIdx(null); setMsgInput('') } }}
                    title="Delete"
                    style={{ background: 'none', border: 'none', cursor: 'pointer',
                      color: '#dc2626', fontSize: 16, lineHeight: 1 }}>×</button>
                </div>
              ))}
            </div>
          )}
        </Card>



        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Btn loading={saving} onClick={save} disabled={!selectedApp}>💾 Save Settings</Btn>
        </div>
      </div>
      )}
    </div>
  )
}