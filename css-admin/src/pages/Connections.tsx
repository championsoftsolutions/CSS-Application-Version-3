import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import api from '../api/client'
import { PageHeader, Card } from '../components/ui'
import { getAppList } from '../api'

interface Connection {
  username: string
  usergroup: string
  logintime?: string
  logincount?: number
  currentpage?: string
}

function timeSince(dateStr?: string): string {
  if (!dateStr) return '—'
  const diff = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000)
  if (diff < 60)   return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ${diff % 60}s ago`
  const h = Math.floor(diff / 3600)
  const m = Math.floor((diff % 3600) / 60)
  return `${h}h ${m}m ago`
}

interface App { lable: string; schema: string; dbtype?: string }

const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function Connections() {
  const [apps, setApps]               = useState<App[]>([])
  const [selectedApp, setSelectedApp] = useState('')
  const [connections, setConnections] = useState<Connection[]>([])
  const [loading, setLoading]         = useState(false)
  const [killing, setKilling]         = useState<string | null>(null)
  const [, setTick] = useState(0)  // force re-render for live duration
  const [autoRefresh, setAutoRefresh]   = useState<number>(0)  // 0 = off

  // Load app list
  useEffect(() => {
    api.get('/api/v3/app/apps').then(({ data }: any) => {
      const list: App[] = data?.apps || []
      setApps(list)
      if (list.length === 1) setSelectedApp(list[0].lable)
    }).catch(() => {})
  }, [])

  // Load connections for selected app
  const load = useCallback(async () => {
    if (!selectedApp) return
    setConnections([])  // clear previous app data immediately
    setLoading(true)
    try {
      const { data } = await api.get(`/api/app-users/${selectedApp}/connections`)
      setConnections(data?.connections || data?.data || [])
    } catch {
      toast.error('Failed to load connections')
    } finally { setLoading(false) }
  }, [selectedApp])

  useEffect(() => { load() }, [load])

  // Auto-refresh: reload data + tick duration on selected interval
  useEffect(() => {
    if (!autoRefresh) return
    const t = setInterval(() => { load(); setTick(n => n + 1) }, autoRefresh * 1000)
    return () => clearInterval(t)
  }, [autoRefresh, load])

  // Always tick every 5s to keep Duration column live (no data reload)
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 5_000)
    return () => clearInterval(t)
  }, [])

  const kickUser = async (username: string) => {
    if (!window.confirm(`Kill session for "${username}" from ${selectedApp}?`)) return
    setKilling(username)
    try {
      await api.delete(`/api/app-users/${selectedApp}/connections/${username}`)
      toast.success(`${username} session killed`)
      load()
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Failed to disconnect user')
    } finally { setKilling(null) }
  }

  const killAll = async () => {
    if (!connections.length) return
    if (!window.confirm(`Kill ALL ${connections.length} sessions from ${selectedApp}?`)) return
    try {
      await api.delete(`/api/app-users/${selectedApp}/connections`)
      toast.success('All users disconnected')
      load()
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Failed')
    }
  }

  const inp: React.CSSProperties = {
    padding: '8px 12px', borderRadius: 7, border: '1px solid var(--border)',
    background: 'var(--bg2)', color: 'var(--text)', fontSize: 13, cursor: 'pointer',
  }

  return (
    <div className="animate-in">
      <PageHeader
        title="Connections"
        subtitle=""
        action={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'nowrap' }}>
            <button onClick={load} style={{ ...inp, fontWeight: 600, whiteSpace: 'nowrap' }}>↺ Refresh</button>
            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            {autoRefresh > 0 && (
              <span style={{
                position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)',
                width: 7, height: 7, borderRadius: '50%', background: '#22c55e',
                boxShadow: '0 0 4px #22c55e', zIndex: 1, pointerEvents: 'none',
              }} />
            )}
            <select value={autoRefresh} onChange={e => setAutoRefresh(Number(e.target.value))}
              style={{ ...inp, minWidth: 140, paddingLeft: autoRefresh > 0 ? 20 : undefined }}>
              <option value={0}>Auto Refresh: Off</option>
              <option value={5}>Every 5s</option>
              <option value={10}>Every 10s</option>
              <option value={15}>Every 15s</option>
              <option value={30}>Every 30s</option>
              <option value={60}>Every 60s</option>
            
            </select>
            </div>

            {connections.length > 0 && (
              <button onClick={killAll}
                style={{ ...inp, background: 'rgba(239,68,68,.1)', color: 'var(--danger)', border: '1px solid var(--danger)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                ✕ Kill All
              </button>
            )}
          </div>
        }
      />

      {/* App selector + Auto Refresh */}
      <Card style={{ marginBottom: 20, padding: '20px 24px' }}>
        <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
          textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
          Select Application
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
{(() => {
            const grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
            const dbtypes = Object.keys(grouped)
            const activeDb = dbtypes.find(dt => grouped[dt].some(a => a.lable === selectedApp)) || dbtypes[0] || 'postgres'
            return (
              <div>
                <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:12 }}>
                  {dbtypes.map(dt => (
                    <button key={dt}
                      onClick={() => { const first = grouped[dt][0]; if (first) setSelectedApp(first.lable) }}
                      style={{ padding:'7px 18px', cursor:'pointer', border:'none', borderBottom:activeDb===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', fontWeight:700, fontSize:12, marginBottom:-2, color:activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s' }}>
                      {DB_ICONS[dt]||'🗄'} {DB_LABELS[dt]||dt}
                      <span style={{ marginLeft:5, fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'1px 6px', color:'var(--text3)' }}>{grouped[dt].length}</span>
                    </button>
                  ))}
                </div>
                <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                  {(grouped[activeDb]||[]).map(app => (
                    <button key={app.lable} onClick={() => setSelectedApp(app.lable)}
                      style={{ padding:'7px 16px', borderRadius:8, cursor:'pointer', fontFamily:'var(--font-head)', fontWeight:700, fontSize:13, border:`2px solid ${selectedApp===app.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--border)'}`, background:selectedApp===app.lable ? (DB_COLORS[activeDb]||'#1d4ed8')+'15' : 'var(--bg3)', color:selectedApp===app.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--text2)', transition:'all .15s' }}>
                      {app.lable}
                    </button>
                  ))}
                </div>
              </div>
            )
          })()}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
              textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Auto Refresh {autoRefresh > 0 && <span style={{ color: '#22c55e' }}>● Live</span>}
            </span>
            <select value={autoRefresh} onChange={e => setAutoRefresh(Number(e.target.value))}
              style={{ ...inp, minWidth: 120 }}>
              <option value={0}>Off</option>
              <option value={5}>Every 5s</option>
              <option value={10}>Every 10s</option>
              <option value={15}>Every 15s</option>
              <option value={30}>Every 30s</option>
              <option value={60}>Every 60s</option>
            </select>
          </div>
        </div>
      </Card>

      {!selectedApp ? (
        <Card style={{ textAlign: 'center', padding: 60, color: 'var(--text3)', fontSize: 13 }}>
          Select an application to view active connections
        </Card>
      ) : loading ? (
        <Card style={{ textAlign: 'center', padding: 60, color: 'var(--text3)' }}>Loading…</Card>
      ) : connections.length === 0 ? (
        <Card style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ fontSize: 36, marginBottom: 12 }}>⇌</div>
          <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', marginBottom: 6 }}>No active connections</div>
          <div style={{ fontSize: 13, color: 'var(--text3)' }}>No users are currently logged in to <strong>{selectedApp}</strong></div>
        </Card>
      ) : (
        <Card style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '10px 16px', background: 'var(--bg3)', borderBottom: '1px solid var(--border)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.06em' }}>
              {connections.length} Active Session{connections.length !== 1 ? 's' : ''}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text3)' }}>{selectedApp}</span>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--bg3)' }}>
                {['#', 'Username', 'User Group', 'Active Page', 'Login Count', 'Login Time', 'Duration', 'Action'].map(h => (
                  <th key={h} style={{ padding: '9px 16px', textAlign: 'left', fontSize: 11,
                    fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase',
                    letterSpacing: '.04em', borderBottom: '1px solid var(--border)' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {connections.map((c, i) => (
                <tr key={c.username} style={{ borderBottom: i < connections.length - 1 ? '1px solid var(--border)' : 'none' }}>
                  <td style={{ padding: '10px 16px', color: 'var(--text3)', fontSize: 12 }}>{i + 1}</td>
                  <td style={{ padding: '10px 16px', fontWeight: 600, color: 'var(--text)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div style={{ width: 28, height: 28, borderRadius: '50%',
                        background: 'linear-gradient(135deg, var(--accent), var(--accent2))',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 11, fontWeight: 700, color: '#fff', flexShrink: 0 }}>
                        {c.username?.[0]?.toUpperCase() || '?'}
                      </div>
                      {c.username}
                    </div>
                  </td>
                  <td style={{ padding: '10px 16px', color: 'var(--text3)' }}>{c.usergroup || '—'}</td>
                  <td style={{ padding: '10px 16px' }}>
                    {c.currentpage ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4,
                        background: 'rgba(7,71,189,.08)', color: 'var(--accent)',
                        borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>
                        📄 {c.currentpage}
                      </span>
                    ) : <span style={{ color: 'var(--text3)', fontSize: 12 }}>—</span>}
                  </td>
                  <td style={{ padding: '10px 16px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      background: c.logincount && c.logincount > 1 ? 'rgba(239,68,68,.1)' : 'rgba(22,163,74,.1)',
                      color: c.logincount && c.logincount > 1 ? 'var(--danger)' : '#16a34a',
                      borderRadius: 10, padding: '2px 10px', fontSize: 12, fontWeight: 700, minWidth: 28 }}>
                      {c.logincount || 1}
                    </span>
                  </td>
                  <td style={{ padding: '10px 16px', color: 'var(--text3)', fontSize: 12 }}>
                    {c.logintime ? new Date(c.logintime).toLocaleString() : '—'}
                  </td>
                  <td style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600,
                    color: c.logintime && (Date.now() - new Date(c.logintime).getTime()) > 3600000 ? '#d97706' : '#16a34a' }}>
                    {timeSince(c.logintime)}
                  </td>
                  <td style={{ padding: '10px 16px' }}>
                    <button
                      onClick={() => kickUser(c.username)}
                      disabled={killing === c.username}
                      style={{ padding: '4px 12px', borderRadius: 6, border: '1px solid var(--danger)',
                        background: 'rgba(239,68,68,.08)', color: 'var(--danger)',
                        fontSize: 11, fontWeight: 600, cursor: killing === c.username ? 'not-allowed' : 'pointer',
                        opacity: killing === c.username ? 0.6 : 1 }}>
                      {killing === c.username ? '…' : '✕ Kill'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  )
}