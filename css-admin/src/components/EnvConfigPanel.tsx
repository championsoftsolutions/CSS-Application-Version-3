import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../api/client'
import { Btn } from './ui'

interface EnvKey {
  key: string; group: string; label: string; desc: string; secret: boolean; required: boolean
  default: string; builtin: string; enum: string[] | null; warning: string; canGenerate: boolean
  gen: string; set: boolean; length: number; value: string; weak: boolean; pendingRestart: boolean
}

const inp: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, fontSize: 12, fontFamily: 'var(--font-mono, monospace)',
  background: 'var(--bg2, transparent)', border: '1px solid var(--border)', color: 'var(--text)', boxSizing: 'border-box',
}

export default function EnvConfigPanel({ defaultOpen = false, alwaysOpen = false }: { defaultOpen?: boolean; alwaysOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen || alwaysOpen)
  const [keys, setKeys] = useState<EnvKey[]>([])
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ 'Security & Secrets': true, Database: true })
  const [envFile, setEnvFile] = useState('.env')
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [restart, setRestart] = useState(false)
  const [denied, setDenied] = useState('')

  const load = () =>
    api.get('/api/licence/env')
      .then(r => { setKeys(r.data.keys); setEnvFile(r.data.envFile)
        // pre-fill the default for every non-secret key that is not yet in .env, so Save writes it
        const pre: Record<string, string> = {}
        ;(r.data.keys as EnvKey[]).forEach(k => { if (!k.secret && !k.set && k.default) pre[k.key] = k.default })
        setEdits(pre); setErrors({}); setDenied('') })
      .catch(e => setDenied(e.response?.data?.message || 'Cannot load .env keys'))

  useEffect(() => { if (open && !keys.length && !denied) load() }, [open]) // eslint-disable-line

  const groups = useMemo(() => {
    const m: Record<string, EnvKey[]> = {}
    keys.forEach(k => { (m[k.group] ||= []).push(k) })
    return m
  }, [keys])

  const changed = Object.keys(edits).filter(k => {
    const def = keys.find(x => x.key === k)
    return def && edits[k] !== (def.secret ? (revealed[k] ?? '') : def.value)
  })

  const save = async () => {
    setSaving(true); setErrors({})
    try {
      const values: Record<string, string> = {}
      changed.forEach(k => { values[k] = edits[k] })
      const r = await api.post('/api/licence/env', { values })
      toast.success(r.data.message || 'Saved')
      if (r.data.restartRequired) setRestart(true)
      await load()
    } catch (e: any) {
      setErrors(e.response?.data?.errors || {})
      toast.error(e.response?.data?.message || 'Save failed')
    } finally { setSaving(false) }
  }

  return (
    <div style={{ marginTop: 0, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
      <button type="button" onClick={() => !alwaysOpen && setOpen(o => !o)} style={{
        width: '100%', textAlign: 'left', padding: '12px 14px', background: 'transparent', border: 'none',
        color: 'var(--text)', cursor: 'pointer', fontWeight: 700, fontSize: 13, display: 'flex', justifyContent: 'space-between',
      }}>
        <span>⚙ Server Settings ({envFile}) — JWT_SECRET, EXPORT_SECRET, DB_ENCRYPT_KEY …</span>
        {!alwaysOpen && <span>{open ? '▾' : '▸'}</span>}
      </button>

      {open && (
        <div style={{ padding: '0 14px 14px' }}>
          {denied && <p style={{ color: 'var(--danger, #ef4444)', fontSize: 12 }}>{denied}</p>}
          {restart && (
            <p style={{ fontSize: 12, padding: '8px 10px', borderRadius: 6, background: 'rgba(245,158,11,.1)', border: '1px solid rgba(245,158,11,.3)' }}>
              ⚠ Saved. <strong>Restart the server</strong> (all PM2 workers) for the changes to take full effect.
            </p>
          )}
          {Object.entries(groups).map(([g, list]) => (
            <div key={g} style={{ marginTop: 10 }}>
              <div onClick={() => setOpenGroups(s => ({ ...s, [g]: !s[g] }))}
                style={{ cursor: 'pointer', fontWeight: 700, fontSize: 12, color: 'var(--text2)', padding: '4px 0' }}>
                {openGroups[g] ? '▾' : '▸'} {g}
              </div>
              {openGroups[g] && list.map(k => {
                const val = k.key in edits ? edits[k.key] : (k.secret ? '' : k.value)
                const dflt = k.default || (k.builtin ? `${k.builtin} (built-in)` : k.secret ? '' : '(empty)')
                return (
                  <div key={k.key} style={{ margin: '8px 0 12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
                      <label style={{ fontWeight: 600 }}>{k.key}{k.required && <span style={{ color: '#ef4444' }}> *</span>}
                        <span style={{ fontWeight: 400, color: 'var(--text2)' }}> · {k.label}</span></label>
                      <span style={{ color: k.set ? '#22c55e' : 'var(--text2)' }}>
                        {k.set ? (k.secret ? `set (${k.length} chars)` : 'set') : 'not set'}{k.weak ? ' · ⚠ weak' : ''}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {k.enum ? (
                        <select style={inp} value={val} onChange={e => setEdits(s => ({ ...s, [k.key]: e.target.value }))}>
                          <option value="">(default{k.default ? `: ${k.default}` : ''})</option>
                          {k.enum.map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input style={inp} type={k.secret && !shown[k.key] ? 'password' : 'text'} autoComplete="off" value={val}
                          placeholder={k.secret ? (k.set ? 'unchanged — type to replace' : dflt) : dflt}
                          onChange={e => setEdits(s => ({ ...s, [k.key]: e.target.value }))} />
                      )}
                      {k.secret && <Btn type="button" variant="ghost" size="sm" onClick={async () => {
                        if (!shown[k.key] && k.set && !(k.key in edits)) {
                          try { const r = await api.get(`/api/licence/env/reveal/${k.key}`); setRevealed(s => ({ ...s, [k.key]: r.data.value })); setEdits(s => ({ ...s, [k.key]: r.data.value })) } catch { toast.error('Cannot read value') }
                        }
                        setShown(s => ({ ...s, [k.key]: !s[k.key] }))
                      }}>{shown[k.key] ? 'Hide' : 'Show'}</Btn>}
                    </div>
                    {k.desc && <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 2 }}>{k.desc}</div>}
                    {k.default !== '' || k.builtin ? <div style={{ fontSize: 11, color: 'var(--text2)' }}>Default: <code>{k.default || k.builtin}</code></div> : null}
                    {k.warning && k.key in edits && <div style={{ fontSize: 11, color: '#f59e0b' }}>⚠ {k.warning}</div>}
                    {errors[k.key] && <div style={{ fontSize: 11, color: '#ef4444' }}>{errors[k.key]}</div>}
                  </div>
                )
              })}
            </div>
          ))}
          {keys.length > 0 && (
            <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
              <Btn type="button" variant="ghost" style={{ flex: 1 }} onClick={load}>Reset</Btn>
              <Btn type="button" style={{ flex: 2 }} loading={saving} disabled={!changed.length} onClick={save}>
                Save {changed.length ? `${changed.length} change(s)` : ''} to {envFile}
              </Btn>
            </div>
          )}
        </div>
      )}
    </div>
  )
}