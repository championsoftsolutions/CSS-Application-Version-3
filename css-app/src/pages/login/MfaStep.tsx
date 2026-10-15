import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { mfaSetup, mfaVerify } from '../../api'

// The login page background is light (--bglogin #edf0f7) while --text is near-white,
// so headings / key text need an explicit dark colour to be visible.
const TEXT_DARK = '#0d1a3a'

export interface MfaChallenge {
  app:      string
  username: string
  stage:    'setup' | 'verify'
  mfaToken: string
}

interface Props {
  /** css-app: false — authenticator code only, no backup codes */
  allowBackup?: boolean
  /** text of the cancel link (default: back to the sign-in form) */
  cancelLabel?: string
  challenge: MfaChallenge
  onSuccess: (data: { token: string; user: any; app: string }) => void
  onCancel:  () => void
}

/**
 * Second step of the login (TOTP) — shared with css-dev (same enrolment, same codes).
 *  setup  → QR + manual key → first code → backup codes (shown once) → continue
 *  verify → 6-digit code, or a one-time backup code
 */
export default function MfaStep({ challenge, onSuccess, onCancel, allowBackup = false, cancelLabel = '← Back to sign in' }: Props) {
  const [code, setCode]             = useState('')
  const [useBackup, setUseBackup]   = useState(false)
  const [busy, setBusy]             = useState(false)
  const [error, setError]           = useState<string | null>(null)
  const [qr, setQr]                 = useState<{ qrDataUrl: string | null; secret: string } | null>(null)
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null)
  const [pendingAuth, setPendingAuth] = useState<any>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Setup: fetch QR once
  useEffect(() => {
    if (challenge.stage !== 'setup') return
    let alive = true
    mfaSetup(challenge.app, challenge.mfaToken)
      .then(({ data }) => { if (alive) setQr({ qrDataUrl: data.qrDataUrl, secret: data.secret }) })
      .catch(err => { if (alive) failHard(err) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challenge.mfaToken])

  useEffect(() => { inputRef.current?.focus() }, [useBackup, qr])

  const failHard = (err: any) => {
    const d = err?.response?.data
    // Pending token expired / locked / reset → back to password screen
    if (['MFA_TOKEN_INVALID', 'MFA_LOCKED', 'MFA_NOT_ENROLLED', 'MFA_ALREADY_ENABLED'].includes(d?.code)) {
      toast.error(d?.message || 'Please sign in again.')
      onCancel()
      return true
    }
    setError(d?.message || d?.error || 'Verification failed')
    return false
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const v = code.trim()
    if (!useBackup && !/^\d{6}$/.test(v.replace(/\s/g, ''))) { setError('Enter the 6-digit code'); return }
    if (useBackup && v.replace(/[^A-Za-z0-9]/g, '').length !== 8) { setError('Enter a backup code like ABCD-EFGH'); return }
    setBusy(true); setError(null)
    try {
      const { data } = await mfaVerify(challenge.app, challenge.mfaToken,
        useBackup ? { backupCode: v } : { code: v.replace(/\s/g, '') })
      if (data.backupCodes?.length) {          // first-time setup → show codes before entering
        setBackupCodes(data.backupCodes)
        setPendingAuth(data)
        return
      }
      if (data.usedBackup) {
        toast(`Backup code used. ${data.backupCodesLeft} left.`, { icon: '🔑', duration: 6000 })
      }
      // Running low → remind where to make new ones
      if (typeof data.backupCodesLeft === 'number' && data.backupCodesLeft <= 3) {
        toast(`Only ${data.backupCodesLeft} backup code${data.backupCodesLeft === 1 ? '' : 's'} left. Generate new ones from “Two-factor / Backup codes” in the sidebar.`,
          { icon: '⚠️', duration: 9000 })
      }
      onSuccess(data)
    } catch (err: any) {
      if (!failHard(err)) { setCode(''); inputRef.current?.focus() }
    } finally {
      setBusy(false)
    }
  }

  const copyCodes = async () => {
    try { await navigator.clipboard.writeText((backupCodes ?? []).join('\n')); toast.success('Copied') }
    catch { toast.error('Copy failed — please write them down') }
  }
  const downloadCodes = () => {
    const txt = `CSS Dev backup codes\nApp: ${challenge.app}\nUser: ${challenge.username}\nCreated: ${new Date().toLocaleString()}\n\n` +
      (backupCodes ?? []).join('\n') + '\n\nEach code works once.\n'
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }))
    a.download = `css-dev-backup-codes-${challenge.app}-${challenge.username}.txt`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  // ── styles (match Login.tsx look) ──────────────────────────────────────────
  const label: React.CSSProperties = {
    display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text3)',
    marginBottom: 8, letterSpacing: '0.08em', textTransform: 'uppercase',
  }
  const input: React.CSSProperties = {
    background: 'var(--bg3)', border: '1.5px solid var(--border)', color: 'var(--text)',
    borderRadius: 10, padding: '13px 16px', width: '100%', outline: 'none',
    fontFamily: 'var(--mono, monospace)', fontSize: 22, letterSpacing: useBackup ? '0.15em' : '0.5em',
    textAlign: 'center',
  }
  const primary: React.CSSProperties = {
    width: '100%', padding: '13px 0', borderRadius: 10, border: 'none',
    background: 'var(--blue)', color: '#fff', fontWeight: 600, fontSize: 14,
    cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.7 : 1, fontFamily: 'var(--font)',
  }
  const link: React.CSSProperties = {
    background: 'none', border: 'none', color: 'var(--text2)', cursor: 'pointer',
    fontSize: 12, textDecoration: 'underline', fontFamily: 'var(--font)', padding: 0,
  }

  // ── Backup codes (shown exactly once, after setup) ─────────────────────────
  if (backupCodes) {
    return (
      <div>
        <div style={{ fontSize: 18, fontWeight: 700, color: TEXT_DARK, marginBottom: 6 }}>Save your backup codes</div>
        <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 16, lineHeight: 1.5 }}>
          Use one of these if you lose your phone. Each code works once. They will <b>not</b> be shown again.
        </div>
        <div style={{
          display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: 14, borderRadius: 10,
          background: 'var(--bg3)', border: '1.5px solid var(--border)', marginBottom: 12,
          fontFamily: 'var(--mono, monospace)', fontSize: 15, color: 'var(--text)', textAlign: 'center',
        }}>
          {backupCodes.map(c => <div key={c}>{c}</div>)}
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 18 }}>
          <button type="button" onClick={copyCodes} style={{ ...primary, background: 'var(--bg3)', border: '1.5px solid var(--border)', color: 'var(--text)' }}>Copy</button>
          <button type="button" onClick={downloadCodes} style={{ ...primary, background: 'var(--bg3)', border: '1.5px solid var(--border)', color: 'var(--text)' }}>Download .txt</button>
        </div>
        <button type="button" style={primary} onClick={() => onSuccess(pendingAuth)}>I have saved them — continue</button>
      </div>
    )
  }

  return (
    <form onSubmit={submit}>
      <div style={{ fontSize: 18, fontWeight: 700, color: TEXT_DARK, marginBottom: 6 }}>
        {challenge.stage === 'setup' ? 'Set up two-factor authentication' : 'Two-factor authentication'}
      </div>
      <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 18, lineHeight: 1.5 }}>
        {challenge.stage === 'setup'
          ? <>Scan this QR code with Google Authenticator, Microsoft Authenticator or any TOTP app, then enter the 6-digit code it shows.</>
          : useBackup
            ? <>Enter one of your backup codes for <b>{challenge.username}</b>.</>
            : <>Enter the 6-digit code from your authenticator app for <b>{challenge.username}</b>.</>}
      </div>

      {challenge.stage === 'setup' && (
        <div style={{ textAlign: 'center', marginBottom: 18 }}>
          {!qr && <div style={{ color: 'var(--text2)', fontSize: 13, padding: 40 }}>Generating…</div>}
          {qr?.qrDataUrl && (
            <img src={qr.qrDataUrl} alt="Authenticator QR code" width={200} height={200}
              style={{ background: '#fff', padding: 8, borderRadius: 10 }} />
          )}
          {qr && (
            <div style={{ marginTop: 10 }}>
              <div style={{ ...label, marginBottom: 4 }}>Or enter this key manually</div>
              <div style={{
                fontFamily: 'var(--mono, monospace)', fontSize: 15, fontWeight: 700, color: TEXT_DARK,
                userSelect: 'all', wordBreak: 'normal', overflowWrap: 'normal', letterSpacing: '0.08em',   // wrap between 4-char groups, never inside one
                background: '#fff', border: '1px solid #d5dbe8', borderRadius: 8, padding: '8px 10px', display: 'inline-block',
              }}>
                {qr.secret}
              </div>
            </div>
          )}
        </div>
      )}

      <label style={label}>{useBackup ? 'Backup code' : '6-digit code'}</label>
      <input
        ref={inputRef}
        value={code}
        onChange={e => { setError(null); setCode(useBackup ? e.target.value.toUpperCase().slice(0, 9) : e.target.value.replace(/[^\d]/g, '').slice(0, 6)) }}
        inputMode={useBackup ? 'text' : 'numeric'}
        autoComplete="one-time-code"
        placeholder={useBackup ? 'ABCD-EFGH' : '000000'}
        disabled={busy || (challenge.stage === 'setup' && !qr)}
        style={input}
      />
      {error && <div style={{ color: '#ca0c45', fontSize: 12, marginTop: 8 }}>{error}</div>}

      <button type="submit" disabled={busy} style={{ ...primary, marginTop: 18 }}>
        {busy ? 'Verifying…' : challenge.stage === 'setup' ? 'Verify & enable' : 'Verify'}
      </button>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 14 }}>
        <button type="button" style={link} onClick={onCancel}>{cancelLabel}</button>
        {allowBackup && challenge.stage === 'verify' && (
          <button type="button" style={link} onClick={() => { setUseBackup(b => !b); setCode(''); setError(null) }}>
            {useBackup ? 'Use authenticator code' : 'Lost your phone? Use a backup code'}
          </button>
        )}
      </div>
    </form>
  )
}