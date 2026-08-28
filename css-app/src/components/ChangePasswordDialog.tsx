import { useState, useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { apiInstance } from '../api'
import { useAuthStore } from '../store/auth'

interface Props {
  open: boolean
  onClose: () => void
  /**
   * Called after a successful password change. Parent should logout the user
   * and navigate to the login screen — the user re-authenticates with the new
   * password. This is standard security hygiene: ensures the change took
   * effect everywhere, invalidates any stolen session, and forces verification
   * of the new credential.
   */
  onSuccess?: () => void
  primary: string
}

/**
 * Change Password dialog.
 *
 * The server endpoint `/api/app-users/:app/users/me/password` does not yet
 * exist — when it ships it should accept `{ oldPassword, newPassword }` and
 * return 200/4xx. Until then this dialog will surface the server error
 * gracefully (404 → "feature not yet available"). To wire the endpoint:
 *
 *   1. POST  /api/app-users/:app/users/me/password
 *   2. Body  { oldPassword, newPassword }
 *   3. Auth  uses existing JWT — no extra params needed
 *   4. Server validates old password, hashes new password with bcrypt,
 *      writes to cssusers.password
 */
export default function ChangePasswordDialog({ open, onClose, onSuccess, primary }: Props) {
  const { app } = useAuthStore()
  const [oldPwd, setOldPwd]       = useState('')
  const [newPwd, setNewPwd]       = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [showPwd, setShowPwd]     = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const oldRef = useRef<HTMLInputElement>(null)

  // Reset on close so the next open is clean
  useEffect(() => {
    if (!open) {
      setOldPwd(''); setNewPwd(''); setConfirmPwd(''); setShowPwd(false); setSubmitting(false)
    } else {
      // Auto-focus the first field when opened
      setTimeout(() => oldRef.current?.focus(), 50)
    }
  }, [open])

  // Esc closes
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const validate = () => {
    if (!oldPwd) return 'Please enter your current password'
    if (!newPwd) return 'Please enter a new password'
    if (newPwd.length < 6) return 'New password must be at least 6 characters'
    if (newPwd === oldPwd) return 'New password must differ from current password'
    if (newPwd !== confirmPwd) return 'New password and confirmation do not match'
    return null
  }

  const handleSubmit = async () => {
    const err = validate()
    if (err) { toast.error(err); return }
    setSubmitting(true)
    try {
      const res = await apiInstance.post(
        `/api/app-users/${app}/users/me/password`,
        { oldPassword: oldPwd, newPassword: newPwd },
      )
      if (res.data?.status === false) {
        toast.error(res.data?.error?.errMessage || 'Could not change password')
        return
      }
      // Inform user, close dialog, then trigger parent's logout flow.
      // The slight delay (700ms) gives the toast time to render so the user
      // understands why they're being kicked back to the login screen.
      toast.success('Password changed — please sign in again')
      onClose()
      if (onSuccess) {
        setTimeout(onSuccess, 700)
      }
    } catch (e: any) {
      const status = e?.response?.status
      if (status === 404) {
        toast.error('This feature is not yet available on the server')
      } else if (status === 401 || status === 403) {
        toast.error('Current password is incorrect')
      } else {
        toast.error(e?.response?.data?.error?.errMessage || e.message || 'Request failed')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box',
    padding: '10px 12px', fontSize: 13,
    border: '1px solid #d1d5db', borderRadius: 6,
    fontFamily: 'inherit', outline: 'none',
    background: '#fff', color: '#111',
  }
  const labelStyle: React.CSSProperties = {
    display: 'block', fontSize: 12, color: '#6b7280',
    fontWeight: 500, marginBottom: 5,
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        background: 'rgba(15, 23, 42, .45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'Outfit, sans-serif',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        role="dialog" aria-modal="true"
        style={{
          background: '#fff', borderRadius: 10,
          width: 420, maxWidth: '92vw',
          padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,.25)',
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 600, color: '#111827', marginBottom: 18 }}>
          Change Password
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Current Password</label>
          <input ref={oldRef} type={showPwd ? 'text' : 'password'} value={oldPwd}
            onChange={e => setOldPwd(e.target.value)} style={inputStyle}
            onFocus={e => e.currentTarget.style.borderColor = primary}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>
        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>New Password</label>
          <input type={showPwd ? 'text' : 'password'} value={newPwd}
            onChange={e => setNewPwd(e.target.value)} style={inputStyle}
            onFocus={e => e.currentTarget.style.borderColor = primary}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>
        <div style={{ marginBottom: 10 }}>
          <label style={labelStyle}>Confirm New Password</label>
          <input type={showPwd ? 'text' : 'password'} value={confirmPwd}
            onChange={e => setConfirmPwd(e.target.value)} style={inputStyle}
            onKeyDown={e => { if (e.key === 'Enter') handleSubmit() }}
            onFocus={e => e.currentTarget.style.borderColor = primary}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>

        <div
          onClick={() => setShowPwd(v => !v)}
          role="checkbox"
          aria-checked={showPwd}
          tabIndex={0}
          onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setShowPwd(v => !v) } }}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 8,
            fontSize: 12, color: '#6b7280', cursor: 'pointer',
            marginBottom: 22, userSelect: 'none', width: 'fit-content',
          }}>
          {/* Custom SVG checkbox — bypasses the global `input { width:100%; ... }` rule
              in index.css that would otherwise render this as a giant dark pill. */}
          <span style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 16, height: 16, borderRadius: 3,
            border: `1.5px solid ${showPwd ? primary : '#cbd5e1'}`,
            background: showPwd ? primary : '#fff',
            transition: 'background .15s, border-color .15s',
          }}>
            {showPwd && (
              <svg width="10" height="10" viewBox="0 0 9 7" fill="none">
                <path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.6"
                  strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </span>
          Show passwords
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={onClose} disabled={submitting}
            style={{
              padding: '8px 18px', borderRadius: 6,
              border: '1px solid #d1d5db', background: '#fff',
              color: '#374151', fontSize: 13, fontWeight: 500,
              cursor: submitting ? 'default' : 'pointer', fontFamily: 'inherit',
              opacity: submitting ? 0.6 : 1,
            }}>
            Cancel
          </button>
          <button onClick={handleSubmit} disabled={submitting}
            style={{
              padding: '8px 18px', borderRadius: 6,
              border: 'none', background: primary, color: '#fff',
              fontSize: 13, fontWeight: 500,
              cursor: submitting ? 'default' : 'pointer', fontFamily: 'inherit',
              opacity: submitting ? 0.7 : 1,
            }}>
            {submitting ? 'Saving…' : 'Change Password'}
          </button>
        </div>
      </div>
    </div>
  )
}