import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import api from '../api/client'
import { Btn, Field } from '../components/ui'
import EnvConfigPanel from '../components/EnvConfigPanel'

interface LicenceEntry {
  name: string
  GenKey: string
  licKey: string
}

interface Props {
  onActivated: () => void
}

type Mode = 'loading' | 'activate' | 'view' | 'edit'

export default function LicencePage({ onActivated }: Props) {
  const [mode, setMode]             = useState<Mode>('loading')
  const [tab, setTab]               = useState<'licence' | 'env'>('env')
  const [saving, setSaving]         = useState(false)
  const [deleting, setDeleting]     = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [developer, setDeveloper] = useState<LicenceEntry>({
    name: 'Developer', GenKey: '', licKey: '',
  })
  const [application, setApplication] = useState<LicenceEntry>({
    name: 'Application', GenKey: '', licKey: '',
  })

  // Check licence on mount
  useEffect(() => {
    api.get('/api/licence/check')
      .then(({ data }) => setMode(data.exists ? 'view' : 'activate'))
      .catch(() => setMode('activate'))
  }, [])

  const setDev = (k: keyof LicenceEntry) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDeveloper(f => ({ ...f, [k]: e.target.value }))

  const setApp = (k: keyof LicenceEntry) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setApplication(f => ({ ...f, [k]: e.target.value }))

  const validate = () => {
    if (!developer.name.trim())        { toast.error('Developer name is required');          return false }
    if (!developer.GenKey.trim())      { toast.error('Developer GenKey is required');        return false }
    if (!developer.licKey.trim())      { toast.error('Developer Licence Key is required');   return false }
    if (developer.licKey.length < 20)  { toast.error('Developer Licence Key is too short'); return false }
    if (!application.name.trim())      { toast.error('Application name is required');        return false }
    if (!application.GenKey.trim())    { toast.error('Application GenKey is required');      return false }
    if (!application.licKey.trim())    { toast.error('Application Licence Key is required'); return false }
    if (application.licKey.length < 20){ toast.error('Application Licence Key is too short');return false }
    if (developer.GenKey !== application.GenKey) {
      toast.error('Generation Keys must match for both entries')
      return false
    }
    return true
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!validate()) return
    setSaving(true)
    try {
      await api.post('/api/licence', { developer, application })
      toast.success('Licence activated successfully!')
      setMode('view')
      onActivated()
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save licence')
    } finally { setSaving(false) }
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await api.delete('/api/licence')
      toast.success('Licence removed')
      setDeveloper({ name: 'Developer', GenKey: '', licKey: '' })
      setApplication({ name: 'Application', GenKey: '', licKey: '' })
      setMode('activate')
      setConfirmDelete(false)
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to delete licence')
    } finally { setDeleting(false) }
  }

  // ── Loading ───────────────────────────────────────────────────────────────
  if (mode === 'loading') {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: 'var(--bg)',
        color: 'var(--text3)', fontFamily: 'var(--font-mono)', fontSize: 13,
      }}>
        Checking licence...
      </div>
    )
  }

  // ── View (licence exists) ─────────────────────────────────────────────────
  if (mode === 'view') {
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: 'var(--bg)', padding: '24px',
      }}>
        <div className="animate-in" style={{ width: '100%', maxWidth: 480 }}>

          <div style={{ textAlign: 'center', marginBottom: 20 }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 44, height: 44, borderRadius: 10, marginBottom: 10,
              background: 'linear-gradient(135deg, #22c55e, #16a34a)', fontSize: 26,
            }}>✓</div>
            <h1 style={{ fontFamily: 'var(--font-head)', fontWeight: 800, fontSize: 26, letterSpacing: '-0.5px' }}>
              Licence Active
            </h1>
            <p style={{ color: 'var(--text2)', marginTop: 8, fontSize: 13 }}>
              CSS Web App is licenced and running.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 20 }}>
            {[
              { label: 'Developer',   icon: '◈', bg: 'rgba(7,71,189,.12)',  border: 'rgba(7,71,189,.3)' },
              { label: 'Application', icon: '⬡', bg: 'rgba(124,58,237,.12)', border: 'rgba(124,58,237,.3)' },
            ].map(item => (
              <div key={item.label} style={{
                padding: '18px 20px', borderRadius: 10,
                background: 'var(--bg2)', border: '1px solid var(--border)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                  <div style={{
                    width: 26, height: 26, borderRadius: 6,
                    background: item.bg, border: `1px solid ${item.border}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12,
                  }}>{item.icon}</div>
                  <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 13 }}>
                    {item.label}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{
                    width: 7, height: 7, borderRadius: '50%',
                    background: 'var(--success)', boxShadow: '0 0 6px var(--success)',
                  }} />
                  <span style={{ fontSize: 11, color: 'var(--success)', fontFamily: 'var(--font-mono)' }}>
                    LICENCED
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
            <Btn variant="ghost" style={{ flex: 1 }} onClick={() => setMode('edit')}>
              ✎  Update Keys
            </Btn>
            <Btn style={{ flex: 1 }} onClick={onActivated}>
              Dashboard →
            </Btn>
            <Btn variant="danger" onClick={() => setConfirmDelete(c => !c)}>🗑</Btn>
          </div>

          {confirmDelete && (
            <div className="animate-in" style={{
              padding: '16px', borderRadius: 8,
              background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.3)',
            }}>
              <p style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 12 }}>
                ⚠ Remove the licence file? Re-activation will be required on next login.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <Btn variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Cancel</Btn>
                <Btn variant="danger" size="sm" loading={deleting} onClick={handleDelete}>
                  Yes, Delete Licence
                </Btn>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── Activate / Edit form ──────────────────────────────────────────────────
  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'flex-start',
      justifyContent: 'center', background: 'var(--bg)', padding: '20px 24px',
    }}>
      <div style={{
        position: 'fixed', inset: 0, opacity: 0.03,
        backgroundImage: 'linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px)',
        backgroundSize: '40px 40px', pointerEvents: 'none',
      }} />

      <div className="animate-in" style={{ width: '100%', maxWidth: 640 }}>

        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <div style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 44, height: 44, borderRadius: 10, marginBottom: 10,
            background: 'linear-gradient(135deg, var(--accent), var(--accent2))', fontSize: 24,
          }}>🔑</div>
          <h1 style={{ fontFamily: 'var(--font-head)', fontWeight: 800, fontSize: 26, letterSpacing: '-0.5px' }}>
            {mode === 'edit' ? 'Update Licence' : 'Licence Activation'}
          </h1>
          <p style={{ color: 'var(--text2)', marginTop: 4, fontSize: 12, lineHeight: 1.5 }}>
            {mode === 'edit'
              ? 'Update your licence keys below.'
              : 'No licence file found. Enter your licence keys to activate CSS Web App.'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 14, borderBottom: '1px solid var(--border)' }}>
          {([['env', '⚙ Server Settings (.env)'], ['licence', '🔑 Licence']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} style={{
              padding: '9px 16px', background: 'transparent', cursor: 'pointer', fontSize: 13, fontWeight: 700,
              color: tab === k ? 'var(--text)' : 'var(--text2)', border: 'none',
              borderBottom: tab === k ? '2px solid var(--accent)' : '2px solid transparent', marginBottom: -1,
            }}>{l}</button>
          ))}
        </div>

        {tab === 'licence' && (
        <form onSubmit={handleSubmit}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>

            {/* Developer */}
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
              <div style={{
                padding: '14px 20px', borderBottom: '1px solid var(--border)',
                background: 'var(--bg3)', display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <div style={{
                  width: 28, height: 28, borderRadius: 7,
                  background: 'rgba(7,71,189,.15)', border: '1px solid rgba(7,71,189,.3)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13,
                }}>◈</div>
                <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 14 }}>Developer</span>
              </div>
              <div style={{ padding: '14px 16px' }}>
                <Field label="Name">
                  <input value={developer.name} onChange={setDev('name')} placeholder="Developer" required />
                </Field>
                <Field label="Generation Key">
                  <input value={developer.GenKey} onChange={setDev('GenKey')}
                    placeholder="l*zz^2j4u%ii..." required
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }} />
                </Field>
                <Field label="Licence Key">
                  <textarea value={developer.licKey} onChange={setDev('licKey')}
                    placeholder="U2FsdGVkX19..." required rows={4}
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 11, resize: 'vertical', lineHeight: 1.5 }} />
                </Field>
              </div>
            </div>

            {/* Application */}
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
              <div style={{
                padding: '14px 20px', borderBottom: '1px solid var(--border)',
                background: 'var(--bg3)', display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <div style={{
                  width: 28, height: 28, borderRadius: 7,
                  background: 'rgba(124,58,237,.15)', border: '1px solid rgba(124,58,237,.3)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13,
                }}>⬡</div>
                <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 14 }}>Application</span>
              </div>
              <div style={{ padding: '14px 16px' }}>
                <Field label="Name">
                  <input value={application.name} onChange={setApp('name')} placeholder="Application" required />
                </Field>
                <Field label="Generation Key">
                  <input value={application.GenKey} onChange={setApp('GenKey')}
                    placeholder="l*zz^2j4u%ii..." required
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }} />
                </Field>
                <Field label="Licence Key">
                  <textarea value={application.licKey} onChange={setApp('licKey')}
                    placeholder="U2FsdGVkX19..." required rows={4}
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 11, resize: 'vertical', lineHeight: 1.5 }} />
                </Field>
              </div>
            </div>

          </div>

          {/* GenKey match indicator */}
          {developer.GenKey && application.GenKey && (
            <div style={{
              marginTop: 12, padding: '9px 14px', borderRadius: 7,
              background: developer.GenKey === application.GenKey ? 'rgba(34,197,94,.08)' : 'rgba(239,68,68,.08)',
              border: `1px solid ${developer.GenKey === application.GenKey ? 'rgba(34,197,94,.25)' : 'rgba(239,68,68,.25)'}`,
              fontSize: 12, fontFamily: 'var(--font-mono)',
              color: developer.GenKey === application.GenKey ? 'var(--success)' : 'var(--danger)',
            }}>
              {developer.GenKey === application.GenKey
                ? '✓  Generation keys match'
                : '✗  Generation keys do not match'}
            </div>
          )}


          <div style={{
            marginTop: 10, padding: '10px 14px', borderRadius: 8,
            background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)',
            display: 'flex', gap: 10, alignItems: 'flex-start',
          }}>
            <span style={{ fontSize: 16, flexShrink: 0 }}>⚠</span>
            <p style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.6 }}>
              Licence keys are case-sensitive and tied to your server environment.
              Contact <strong style={{ color: 'var(--text)' }}>Champion Soft Solutions</strong> if you need a new key.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            {mode === 'edit' && (
              <Btn variant="ghost" type="button" style={{ flex: 1 }} onClick={() => setMode('view')}>
                Cancel
              </Btn>
            )}
            <Btn type="submit" loading={saving} style={{ flex: 1, padding: '13px', fontSize: 14 }}>
              {mode === 'edit' ? 'Update Licence' : 'Activate Licence'}
            </Btn>
          </div>
        </form>
        )}
        {tab === 'env' && <EnvConfigPanel alwaysOpen />}
      </div>
    </div>
  )
}