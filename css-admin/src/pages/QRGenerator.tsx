import { useState, useEffect } from 'react'
import api from '../api/client'
import toast from 'react-hot-toast'

interface App { lable: string; label?: string }

export default function QRGenerator() {
  const [apps, setApps]         = useState<App[]>([])
  const [selectedApp, setSelectedApp] = useState('')
  const [users, setUsers]       = useState<any[]>([])
  const [selectedUser, setSelectedUser] = useState('')
  const [qrUrl, setQrUrl]       = useState('')
  const [loginUrl, setLoginUrl] = useState('')
  const [loading, setLoading]   = useState(false)

  // Load apps
  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(({ data }) => {
        // Handle various response shapes: { data: [] } or { display: [] } or []
        const raw = data?.apps ?? data?.data ?? data?.display ?? data ?? []
        const list: App[] = Array.isArray(raw) ? raw : []
        setApps(list)
        if (list.length > 0) setSelectedApp(list[0].lable)
      })
      .catch(() => toast.error('Failed to load apps'))
  }, [])

  // Load users when app changes
  useEffect(() => {
    if (!selectedApp) return
    setUsers([])
    setSelectedUser('')
    setQrUrl('')
    api.get(`/api/app-users/${selectedApp}`)
      .then(({ data }) => {
        const list = data?.users ?? data?.data ?? []
        setUsers(list)
        if (list.length > 0) setSelectedUser(list[0].username)
      })
      .catch(() => toast.error('Failed to load users'))
  }, [selectedApp])

  const generate = async () => {
    if (!selectedApp || !selectedUser) return
    setLoading(true)
    try {
      const { data } = await api.post(`/api/app-users/${selectedApp}/qr/generate`, {
        username: selectedUser,
      })
      if (data?.status) {
        // Build full URL from current host
        const base = `${window.location.protocol}//${window.location.host}`
        const fullUrl = `${base}${data.url}`
        setLoginUrl(fullUrl)
        // Use qrserver.com free API to render QR image
        setQrUrl(`https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(fullUrl)}`)
        toast.success('QR Code generated!')
      } else {
        toast.error('Failed to generate QR')
      }
    } catch {
      toast.error('Error generating QR token')
    } finally {
      setLoading(false)
    }
  }

  const download = () => {
    if (!qrUrl) return
    const a = document.createElement('a')
    a.href = qrUrl
    a.download = `QR_${selectedApp}_${selectedUser}.png`
    a.target = '_blank'
    a.click()
  }

  const copyUrl = () => {
    navigator.clipboard.writeText(loginUrl)
    toast.success('URL copied!')
  }

  return (
    <div style={{ maxWidth: 560 }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 22, fontWeight: 700, color: 'var(--text)' }}>
        QR Login Generator
      </h2>
      <p style={{ margin: '0 0 28px', fontSize: 13, color: 'var(--text3)' }}>
        Generate a secure QR code for direct login — no password in URL.
      </p>

      {/* App select */}
      <div style={{ marginBottom: 16 }}>
        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text3)', marginBottom: 6 }}>
          APPLICATION
        </label>
        <select
          value={selectedApp}
          onChange={e => setSelectedApp(e.target.value)}
          style={{
            width: '100%', padding: '8px 12px', borderRadius: 8,
            border: '1px solid var(--border)', background: 'var(--bg2)',
            color: 'var(--text)', fontSize: 13,
          }}
        >
          {apps.map(a => (
            <option key={a.lable} value={a.lable}>{a.label ?? a.lable}</option>
          ))}
        </select>
      </div>

      {/* User select */}
      <div style={{ marginBottom: 24 }}>
        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text3)', marginBottom: 6 }}>
          USER
        </label>
        <select
          value={selectedUser}
          onChange={e => setSelectedUser(e.target.value)}
          style={{
            width: '100%', padding: '8px 12px', borderRadius: 8,
            border: '1px solid var(--border)', background: 'var(--bg2)',
            color: 'var(--text)', fontSize: 13,
          }}
        >
          {users.length === 0
            ? <option value="">— No users —</option>
            : users.map((u: any) => (
              <option key={u.username} value={u.username}>{u.username}</option>
            ))
          }
        </select>
      </div>

      {/* Generate button */}
      <button
        onClick={generate}
        disabled={loading || !selectedApp || !selectedUser}
        style={{
          width: '100%', padding: '10px 0', borderRadius: 8, border: 'none',
          background: 'var(--accent)', color: '#fff', fontSize: 14,
          fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer',
          opacity: loading ? 0.7 : 1, marginBottom: 28,
        }}
      >
        {loading ? 'Generating…' : '⬛ Generate QR Code'}
      </button>

      {/* QR Result */}
      {qrUrl && (
        <div style={{
          background: 'var(--bg2)', border: '1px solid var(--border)',
          borderRadius: 12, padding: 24, textAlign: 'center',
        }}>
          <img
            src={qrUrl}
            alt="QR Code"
            style={{ width: 220, height: 220, borderRadius: 8, marginBottom: 16 }}
          />

          <div style={{
            background: 'var(--bg)', borderRadius: 8, padding: '10px 12px',
            fontSize: 11, color: 'var(--text3)', wordBreak: 'break-all',
            textAlign: 'left', marginBottom: 16, border: '1px solid var(--border)',
          }}>
            {loginUrl}
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              onClick={copyUrl}
              style={{
                flex: 1, padding: '8px 0', borderRadius: 8, border: '1px solid var(--border)',
                background: 'var(--bg)', color: 'var(--text)', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}
            >
              📋 Copy URL
            </button>
            <button
              onClick={download}
              style={{
                flex: 1, padding: '8px 0', borderRadius: 8, border: 'none',
                background: 'var(--accent)', color: '#fff', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}
            >
              ⬇ Download QR
            </button>
          </div>
        </div>
      )}
    </div>
  )
}