import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { login } from '../api'
import { useAuthStore } from '../store/auth'
import { Btn, Field } from '../components/ui'

export default function Login() {
  const [email, setEmail]       = useState('admin@css.com')
  const [password, setPassword] = useState('')
  const [loading, setLoading]   = useState(false)
  const [mustSetPassword, setMustSetPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const setAuth  = useAuthStore(s => s.setAuth)
  const navigate = useNavigate()

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      const { data } = await login(email, password)
      setAuth(data.token, data.user)
      if (data.mustSetPassword) {
        setMustSetPassword(true)
      } else {
        navigate('/dashboard')
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Login failed')
    } finally {
      setLoading(false)
    }
  }

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newPassword || newPassword.length < 4) return toast.error('Minimum 4 characters')
    setSaving(true)
    try {
      await import('../api/client').then(m => m.default.put('/api/auth/password', { password: newPassword }))
      toast.success('Password set! Redirecting...')
      setMustSetPassword(false)
      navigate('/dashboard')
    } catch { toast.error('Failed to set password') }
    finally { setSaving(false) }
  }

  if (mustSetPassword) return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
      <div style={{ width: '100%', maxWidth: 400, padding: 32 }}>
        <h2 style={{ fontWeight: 700, fontSize: 22, marginBottom: 8 }}>Set Your Password</h2>
        <p style={{ color: 'var(--text3)', fontSize: 13, marginBottom: 24 }}>Your account has no password. Please set one to continue.</p>
        <form onSubmit={handleSetPassword}>
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.06em', display: 'block', marginBottom: 6 }}>New Password</label>
          <input
            type="password" autoFocus required minLength={4}
            value={newPassword} onChange={e => setNewPassword(e.target.value)}
            placeholder="Enter new password"
            style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', fontSize: 14, marginBottom: 16, outline: 'none' }}
          />
          <button type="submit" disabled={saving}
            style={{ width: '100%', padding: '11px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 14, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.7 : 1 }}>
            {saving ? 'Saving…' : 'Set Password & Continue'}
          </button>
        </form>
      </div>
    </div>
  )

  return (
    <div style={{
      minHeight: '100vh', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
      background: 'var(--bg)',
    }}>
      {/* Grid background */}
      <div style={{
        position: 'fixed', inset: 0, opacity: 0.03,
        backgroundImage: 'linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px)',
        backgroundSize: '40px 40px',
        pointerEvents: 'none',
      }} />

      <div className="animate-in" style={{
        width: 400, background: 'var(--bg2)',
        border: '1px solid var(--border)', borderRadius: 14,
        boxShadow: '0 0 80px rgba(7,71,189,.08)',
        overflow: 'hidden',
      }}>
        {/* Header strip */}
        <div style={{
          height: 4,
          background: 'linear-gradient(90deg, var(--accent), var(--accent2))',
        }} />

        <div style={{ padding: '36px' }}>
          <div style={{ marginBottom: 32, textAlign: 'center' }}>
            <div style={{
              fontFamily: 'var(--font-head)', fontWeight: 800,
              fontSize: 28, letterSpacing: '-1px',
            }}>
              CSS<span style={{ color: 'var(--accent)' }}>·</span>Admin
            </div>
            <div style={{ color: 'var(--text3)', fontSize: 13, marginTop: 8 }}>
              Champion Soft Solutions — Admin Panel
            </div>
          </div>

          <form onSubmit={handleLogin}>
            <Field label="Email">
              <input
                type="email" value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="admin@css.com"
                required
              />
            </Field>
            <Field label="Password">
              <input
                type="password" value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="••••••••"
                required
              />
            </Field>
            <Btn type="submit" loading={loading} style={{ width: '100%', marginTop: 8, padding: '12px' }}>
              Sign In
            </Btn>
          </form>
        </div>
      </div>
    </div>
  )
}