import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { mfaStatus, mfaRegenerateBackupCodes } from '../api'

interface Props {
  app:      string
  username: string
  onClose:  () => void
}

/**
 * Signed-in user's two-factor panel:
 *  - how many backup codes are left
 *  - generate a NEW set of 10 (needs the current authenticator code; old set revoked)
 */
export default function TwoFactorModal({ app, username, onClose }: Props) {
  const [status, setStatus] = useState<{ enabled: boolean; backupCodesLeft: number; backupCodesAt: string | null } | null>(null)
  const [code, setCode]     = useState('')
  const [busy, setBusy]     = useState(false)
  const [error, setError]   = useState<string | null>(null)
  const [codes, setCodes]   = useState<string[] | null>(null)
  const [saved, setSaved]   = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    mfaStatus(app)
      .then(({ data }) => setStatus(data))
      .catch(err => setError(err?.response?.data?.message || 'Could not load two-factor status'))
  }, [app])
  useEffect(() => { if (status?.enabled) inputRef.current?.focus() }, [status])

  const regenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(code)) { setError('Enter the 6-digit code from your authenticator app'); return }
    setBusy(true); setError(null)
    try {
      const { data } = await mfaRegenerateBackupCodes(app, code)
      setCodes(data.backupCodes)
      setStatus(s => s ? { ...s, backupCodesLeft: data.backupCodes.length, backupCodesAt: new Date().toISOString() } : s)
      toast.success('New backup codes generated. Old codes no longer work.')
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not generate codes')
      setCode(''); inputRef.current?.focus()
    } finally { setBusy(false) }
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText((codes ?? []).join('\n')); toast.success('Copied'); setSaved(true) }
    catch { toast.error('Copy failed — please write them down') }
  }
  const download = () => {
    const txt = `CSS Dev backup codes\nApp: ${app}\nUser: ${username}\nCreated: ${new Date().toLocaleString()}\n\n` +
      (codes ?? []).join('\n') + '\n\nEach code works once. Previous codes are revoked.\n'
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }))
    a.download = `css-dev-backup-codes-${app}-${username}.txt`
    a.click(); URL.revokeObjectURL(a.href); setSaved(true)
  }
  const tryClose = () => {
    if (codes && !saved && !window.confirm('You have not copied or downloaded the new codes. They will not be shown again. Close anyway?')) return
    onClose()
  }

  const btn: React.CSSProperties = {
    padding: '9px 16px', borderRadius: 8, border: '1px solid #d5dbe8', background: '#fff',
    color: '#0d1a3a', cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif",
  }
  const primary: React.CSSProperties = { ...btn, border: 'none', background: '#0747bd', color: '#fff', fontWeight: 600 }
  const left = status?.backupCodesLeft ?? 0

  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) tryClose() }} style={{
      position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(13,26,58,.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: "'Outfit', sans-serif",
    }}>
      <div role="dialog" aria-modal="true" style={{
        width: 420, maxWidth: 'calc(100vw - 32px)', background: '#fff', borderRadius: 12,
        padding: '22px 24px', boxShadow: '0 20px 50px rgba(13,26,58,.3)', color: '#0d1a3a',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Two-factor authentication</div>
          <button onClick={tryClose} aria-label="Close" style={{ ...btn, padding: '2px 10px', fontSize: 16 }}>×</button>
        </div>

        {!status && !error && <div style={{ fontSize: 13, color: '#5b6478' }}>Loading…</div>}

        {status && !status.enabled && (
          <div style={{ fontSize: 13, color: '#5b6478' }}>Two-factor authentication is not set up for this user.</div>
        )}

        {status?.enabled && !codes && (
          <>
            <div style={{
              padding: '10px 12px', borderRadius: 8, marginBottom: 14, fontSize: 13,
              background: left <= 3 ? 'rgba(202,12,69,.08)' : 'rgba(22,163,74,.08)',
              border: `1px solid ${left <= 3 ? 'rgba(202,12,69,.3)' : 'rgba(22,163,74,.3)'}`,
            }}>
              Backup codes left: <b style={{ color: left <= 3 ? '#ca0c45' : '#16a34a' }}>{left} / 10</b>
              {status.backupCodesAt && (
                <span style={{ color: '#5b6478' }}> · created {new Date(status.backupCodesAt).toLocaleDateString()}</span>
              )}
            </div>
            <form onSubmit={regenerate}>
              <div style={{ fontSize: 13, color: '#5b6478', marginBottom: 10, lineHeight: 1.5 }}>
                Generate a new set of 10 backup codes. <b>All old backup codes stop working.</b>{' '}
                Enter the current 6-digit code from your authenticator app to confirm.
              </div>
              <input
                ref={inputRef} value={code} disabled={busy}
                onChange={e => { setError(null); setCode(e.target.value.replace(/\D/g, '').slice(0, 6)) }}
                inputMode="numeric" autoComplete="one-time-code" placeholder="000000"
                style={{
                  width: '100%', padding: '11px 14px', borderRadius: 8, border: '1.5px solid #d5dbe8',
                  fontFamily: "'JetBrains Mono', monospace", fontSize: 20, letterSpacing: '0.5em',
                  textAlign: 'center', outline: 'none', boxSizing: 'border-box',
                  // index.css gives every <input> the dark theme (background: var(--bg3));
                  // this modal is light, so override explicitly.
                  background: '#fff', color: '#0d1a3a', caretColor: '#0d1a3a',
                }}
              />
              {error && <div style={{ color: '#ca0c45', fontSize: 12, marginTop: 8 }}>{error}</div>}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
                <button type="button" onClick={onClose} style={btn}>Cancel</button>
                <button type="submit" disabled={busy} style={{ ...primary, opacity: busy ? 0.7 : 1 }}>
                  {busy ? 'Generating…' : 'Generate new codes'}
                </button>
              </div>
            </form>
          </>
        )}

        {codes && (
          <>
            <div style={{ fontSize: 13, color: '#5b6478', marginBottom: 12, lineHeight: 1.5 }}>
              Save these now. Each code works once, and they will <b>not</b> be shown again.
            </div>
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: 14, borderRadius: 10,
              background: '#f4f6fb', border: '1px solid #d5dbe8', marginBottom: 14,
              fontFamily: "'JetBrains Mono', monospace", fontSize: 15, textAlign: 'center',
            }}>
              {codes.map(c => <div key={c}>{c}</div>)}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={copy} style={btn}>Copy</button>
              <button onClick={download} style={btn}>Download .txt</button>
              <button onClick={tryClose} style={primary}>Done</button>
            </div>
          </>
        )}

        {error && !status && <div style={{ color: '#ca0c45', fontSize: 13 }}>{error}</div>}
      </div>
    </div>
  )
}