import { useState } from 'react'
import toast from 'react-hot-toast'
import { Btn, Modal } from '../../components/ui'
import { resetUserMfa, unlockUserMfa, regenUserBackupCodes } from '../../api'

export interface MfaInfo {
  enabled: boolean
  setupPending: boolean
  backupCodesLeft: number
  enabledAt: string | null
  backupCodesAt: string | null
  locked: boolean
  lockUntil: number | null
  failCount: number
}

/** css-dev two-factor status + admin actions for one user. */
export default function UserMfaModal({ app, username, info, onClose, onChanged, build = 'T', appmfa = 'F' }: {
  app: string
  username: string
  info: MfaInfo | undefined
  /** 'T' = css-dev access (backup codes are used only there) */
  build?: string
  /** 'T' = "2FA (css-app)" is on for this user */
  appmfa?: string
  onClose: () => void
  onChanged: () => void
}) {
  const [busy, setBusy]             = useState<string | null>(null)
  const devUser = String(build).toUpperCase() === 'T'        // css-dev uses backup codes; css-app does not
  const appUser = String(appmfa).toUpperCase() === 'T'
  const where = devUser && appUser ? 'css-dev / css-app' : devUser ? 'css-dev' : 'css-app'
  const [codes, setCodes]           = useState<string[] | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  const run = async (key: string, fn: () => Promise<any>, ok: string) => {
    setBusy(key)
    try { const r = await fn(); toast.success(ok); onChanged(); return r }
    catch (err: any) { toast.error(err?.response?.data?.message || 'Action failed'); return null }
    finally { setBusy(null) }
  }

  const doUnlock = () => run('unlock', () => unlockUserMfa(app, username), 'Unlocked')
  const doRegen  = async () => {
    const r = await run('regen', () => regenUserBackupCodes(app, username), 'New backup codes generated — old codes revoked')
    if (r?.data?.backupCodes) setCodes(r.data.backupCodes)
  }
  const doReset  = async () => {
    const r = await run('reset', () => resetUserMfa(app, username), `Two-factor reset — ${username} will set it up again (new QR code) on the next ${where} sign-in`)
    if (r) { setConfirmReset(false); onClose() }
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText((codes ?? []).join('\n')); toast.success('Copied') }
    catch { toast.error('Copy failed') }
  }
  const download = () => {
    const txt = `CSS Dev backup codes\nApp: ${app}\nUser: ${username}\nCreated: ${new Date().toLocaleString()}\n\n` +
      (codes ?? []).join('\n') + '\n\nEach code works once. Previous codes are revoked.\n'
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }))
    a.download = `css-dev-backup-codes-${app}-${username}.txt`
    a.click(); URL.revokeObjectURL(a.href)
  }

  const row = (label: string, value: React.ReactNode) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
      <span style={{ color: 'var(--text3)' }}>{label}</span>
      <span style={{ color: 'var(--text)', fontWeight: 600 }}>{value}</span>
    </div>
  )
  const fmt = (d: string | null) => d ? new Date(d).toLocaleString() : '—'
  const left = info?.backupCodesLeft ?? 0

  return (
    <Modal open onClose={onClose} title={`Two-factor · ${username}`} width={460}>
      {codes ? (
        <>
          <p style={{ color: 'var(--text2)', fontSize: 13, marginBottom: 12, lineHeight: 1.5 }}>
            Give these to <b>{username}</b> securely. Each code works once. They will <b>not</b> be shown again.
          </p>
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: 14, borderRadius: 10,
            background: 'var(--bg3)', border: '1px solid var(--border)', marginBottom: 16,
            fontFamily: 'var(--font-mono)', fontSize: 15, textAlign: 'center', color: 'var(--text)',
          }}>
            {codes.map(c => <div key={c}>{c}</div>)}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" onClick={copy}>Copy</Btn>
            <Btn variant="ghost" onClick={download}>Download .txt</Btn>
            <Btn onClick={onClose}>Done</Btn>
          </div>
        </>
      ) : confirmReset ? (
        <>
          <p style={{ color: 'var(--text2)', fontSize: 13, marginBottom: 20, lineHeight: 1.5 }}>
            Reset two-factor for <b>{username}</b>? {devUser ? 'Their authenticator entry and all backup codes stop working.' : 'Their authenticator entry stops working.'} On the next {where} sign-in they scan a new QR code.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" onClick={() => setConfirmReset(false)}>Cancel</Btn>
            <Btn variant="danger" disabled={busy === 'reset'} onClick={doReset}>{busy === 'reset' ? 'Resetting…' : 'Reset 2FA'}</Btn>
          </div>
        </>
      ) : (
        <>
          <div style={{ marginBottom: 18 }}>
            {row('Status',
              info?.enabled ? <span style={{ color: '#15803d' }}>Enabled</span>
              : info?.setupPending ? <span style={{ color: '#b45309' }}>Setup started, not finished</span>
              : <span style={{ color: 'var(--text3)' }}>Not set up</span>)}
            {row('Applies to', where)}
            {row('2FA (css-app)', appUser ? <span style={{ color: '#15803d' }}>On</span> : <span>Off</span>)}
            {devUser && info?.enabled && row('Backup codes left',
              <span style={{ color: left <= 3 ? '#b91c1c' : '#15803d' }}>{left} / 10</span>)}
            {info?.enabled && row('Enabled on', fmt(info.enabledAt))}
            {devUser && info?.enabled && row('Backup codes created', fmt(info.backupCodesAt))}
            {row('Locked',
              info?.locked
                ? <span style={{ color: '#b91c1c' }}>Yes — until {new Date(info.lockUntil!).toLocaleTimeString()}</span>
                : 'No')}
          </div>
          {devUser && <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 16, lineHeight: 1.5 }}>
            Backup codes are stored only as hashes, so existing codes cannot be viewed. Generate a new set to hand over.
          </div>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {info?.locked && (
              <Btn variant="ghost" disabled={busy === 'unlock'} onClick={doUnlock}>{busy === 'unlock' ? 'Unlocking…' : 'Unlock'}</Btn>
            )}
            {devUser && info?.enabled && (
              <Btn variant="ghost" disabled={busy === 'regen'} onClick={doRegen}>{busy === 'regen' ? 'Generating…' : 'New backup codes'}</Btn>
            )}
            {(info?.enabled || info?.setupPending) && (
              <Btn variant="danger" onClick={() => setConfirmReset(true)}>Reset 2FA</Btn>
            )}
            <Btn onClick={onClose}>Close</Btn>
          </div>
        </>
      )}
    </Modal>
  )
}