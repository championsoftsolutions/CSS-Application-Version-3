/**
 * useEditLock — "this screen is already open by {username}" for css-dev editors.
 *
 *   const lock = useEditLock('form', formName)
 *   <EditLockBanner lock={lock} />
 *   <button disabled={lock.readOnly} …>Save</button>
 *
 * The first tab to open an item holds the lock (server: /api/edit-locks). It refreshes it every
 * 25 s and releases it on close. Others get readOnly + lockedBy and re-check every 20 s; when the
 * item is free they take it over automatically and Save works again.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../api'
import { useAuthStore } from '../store/auth'

export type EditLockType = 'form' | 'report' | 'dashboard' | 'cview'

/** One id per browser tab (also sent as X-Edit-Client on every API call — see api/index.ts). */
export function editClientId(): string {
  try {
    let id = sessionStorage.getItem('css-dev-client')
    if (!id) { id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; sessionStorage.setItem('css-dev-client', id) }
    return id
  } catch { return 'no-session-storage' }
}

// Tab closing → release all of this tab's locks (keepalive fetch can carry the auth header)
let unloadHooked = false
function hookUnload() {
  if (unloadHooked || typeof window === 'undefined') return
  unloadHooked = true
  window.addEventListener('pagehide', () => {
    const token = (useAuthStore.getState() as any)?.token
    if (!token) return
    try {
      fetch('/api/edit-locks/release-all', {
        method: 'POST', keepalive: true,
        headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
          // same CSRF double-submit header the axios client sends (CSRF_ENFORCE=true)
          'X-CSRF-Token': document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1] ?? '',
        },
        body: JSON.stringify({ clientId: editClientId() }),
      })
    } catch { /* closing anyway */ }
  })
}

export interface EditLockState {
  status: 'off' | 'checking' | 'mine' | 'locked'
  readOnly: boolean                         // true only when someone else has it open
  lockedBy: { username: string; since: string } | null
  message: string                           // "This screen is already open by admin" ('' when not locked)
  retry: () => void
}

const HEARTBEAT_MS = 25_000, RECHECK_MS = 20_000

export function useEditLock(type: EditLockType, name: string | number | null | undefined): EditLockState {
  const app = useAuthStore(s => s.app) || ''
  const key = name === null || name === undefined || String(name).trim() === '' ? '' : String(name).trim()
  const [status, setStatus] = useState<EditLockState['status']>(key ? 'checking' : 'off')
  const [lockedBy, setLockedBy] = useState<EditLockState['lockedBy']>(null)
  const statusRef = useRef(status); statusRef.current = status
  const [tick, setTick] = useState(0)

  const body = useCallback(() => ({ app, type, name: key, clientId: editClientId() }), [app, type, key])

  useEffect(() => {
    if (!app || !key) { setStatus('off'); setLockedBy(null); return }
    hookUnload()
    let alive = true
    setStatus('checking')
    const ask = async (path: 'acquire' | 'heartbeat') => {
      try {
        const { data } = await api.post(`/api/edit-locks/${path}`, body())
        if (!alive) return
        if (data?.ok) {
          if (statusRef.current === 'locked') toast.success(`${type[0].toUpperCase() + type.slice(1)} is free now — you can edit and save`, { duration: 4000 })
          setStatus('mine'); setLockedBy(null)
        } else if (data?.lockedBy) {
          setStatus('locked'); setLockedBy({ username: data.lockedBy.username, since: data.lockedBy.since })
        }
      } catch {
        // lock service unreachable (old server) → never block editing
        if (alive && statusRef.current === 'checking') setStatus('off')
      }
    }
    ask('acquire')
    const timer = setInterval(() => ask(statusRef.current === 'mine' ? 'heartbeat' : 'acquire'),
      statusRef.current === 'locked' ? RECHECK_MS : HEARTBEAT_MS)
    return () => {
      alive = false
      clearInterval(timer)
      if (statusRef.current === 'mine') api.post('/api/edit-locks/release', body()).catch(() => {})
    }
  }, [app, key, type, tick])  // eslint-disable-line react-hooks/exhaustive-deps

  const readOnly = status === 'locked'
  return {
    status, readOnly, lockedBy,
    message: readOnly && lockedBy ? `This screen is already open by ${lockedBy.username}` : '',
    retry: () => setTick(t => t + 1),
  }
}

/** Yellow bar under an editor's toolbar while someone else has the item open. */
export function EditLockBanner({ lock, style }: { lock: EditLockState; style?: React.CSSProperties }) {
  if (!lock.readOnly || !lock.lockedBy) return null
  const since = (() => { try { return new Date(lock.lockedBy.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch { return '' } })()
  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 14px', background: '#fef3c7',
      borderBottom: '1px solid #fcd34d', color: '#92400e', fontSize: 13, fontFamily: 'inherit', ...style }}>
      <span style={{ fontSize: 16 }}>🔒</span>
      <span style={{ flex: 1 }}>
        <b>{lock.message}</b>{since ? ` (since ${since})` : ''}. You can look, but <b>Save is disabled</b> until they close it —
        this screen unlocks by itself.
      </span>
      <button onClick={lock.retry} style={{ border: '1px solid #f59e0b', background: '#fff', color: '#92400e', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer' }}>
        ↻ Check again
      </button>
    </div>
  )
}
