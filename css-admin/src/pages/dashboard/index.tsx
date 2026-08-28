import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getDashboardStats } from '../../api'
import { Card, Badge } from '../../components/ui'

interface Stats { users: number; roles: number; applications: number }
interface App   { lable: string; server: string; service: string; schema: string; status: string; dbtype?: string }
interface User  { username: string; userrole: string; email: string; app: string; dbtype?: string; lastlogindate?: string | null }

const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }

const roleColor: Record<string,string> = { admin:'red', user:'blue', viewer:'gray', default:'gray' }

function timeAgo(dateStr: string | null | undefined): string {
  if (!dateStr) return 'Never'
  const d = new Date(dateStr)
  if (isNaN(d.getTime())) return 'Never'
  const diff = Date.now() - d.getTime()
  const mins  = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days  = Math.floor(diff / 86400000)
  if (mins  < 1)   return 'Just now'
  if (mins  < 60)  return `${mins}m ago`
  if (hours < 24)  return `${hours}h ago`
  if (days  < 30)  return `${days}d ago`
  return d.toLocaleDateString()
}

export default function Dashboard() {
  const [stats, setStats]   = useState<Stats>({ users: 0, roles: 0, applications: 0 })
  const [apps, setApps]     = useState<App[]>([])
  const [recent, setRecent] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [activeAppDb, setActiveAppDb]   = useState<string>("")
  const [activeUserDb, setActiveUserDb] = useState<string>("")
  const navigate = useNavigate()

  useEffect(() => {
    getDashboardStats()
      .then(({ data }) => {
        setStats(data.stats)
        setApps(data.apps || [])
        setRecent(data.recentUsers || [])
      })
      .catch(err => console.error('Dashboard error:', err))
      .finally(() => setLoading(false))
  }, [])

  // Group apps by dbtype
  const appsByDb = apps.reduce((g: Record<string,App[]>, a) => {
    const dt = a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g
  }, {})
  const dbtypes = Object.keys(appsByDb)

  return (
    <div className="animate-in">
      {/* Header */}
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontFamily:'var(--font-head)', fontWeight:800, fontSize:28, letterSpacing:'-0.5px' }}>Dashboard</h1>
        <p style={{ color:'var(--text2)', marginTop:4, fontSize:13 }}>Champion Soft Solutions — System Overview</p>
      </div>

      {/* ── Top stat cards ── */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:16, marginBottom:24 }}>
        {[
          { label:'Applications', value:stats.applications, icon:'⬡', color:'#6366f1', to:'/applications', sub:`${dbtypes.length} DB type${dbtypes.length!==1?'s':''}` },
          { label:'Total Users',  value:stats.users,        icon:'◈', color:'#0ea5e9', to:'/users',        sub:'across all apps' },
          { label:'User Roles',   value:stats.roles,        icon:'◇', color:'#10b981', to:'/roles',        sub:'groups defined' },
        ].map(s => (
          <div key={s.label} onClick={() => navigate(s.to)}
            onMouseEnter={(e:any) => e.currentTarget.style.boxShadow='0 4px 20px rgba(0,0,0,0.10)'}
            onMouseLeave={(e:any) => e.currentTarget.style.boxShadow='none'}
            style={{ cursor:'pointer', transition:'box-shadow .15s', borderRadius:12 }}>
          <Card style={{ padding:'22px 24px', borderLeft:`4px solid ${s.color}` }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14 }}>
              <span style={{ fontSize:11, color:'var(--text3)', fontFamily:'var(--font-mono)', textTransform:'uppercase', letterSpacing:'.07em' }}>{s.label}</span>
              <div style={{ width:36, height:36, borderRadius:9, background:s.color+'18', display:'flex', alignItems:'center', justifyContent:'center', fontSize:20 }}>{s.icon}</div>
            </div>
            <div style={{ fontFamily:'var(--font-head)', fontWeight:800, fontSize:40, color:s.color, lineHeight:1 }}>
              {loading ? '—' : s.value}
            </div>
            <div style={{ fontSize:11, color:'var(--text3)', marginTop:6 }}>{s.sub}</div>
          </Card>
          </div>
        ))}
      </div>

      {/* ── DB type breakdown ── */}
      {!loading && dbtypes.length > 0 && (
        <div style={{ display:'grid', gridTemplateColumns:`repeat(${Math.min(dbtypes.length,4)},1fr)`, gap:12, marginBottom:24 }}>
          {dbtypes.map(dt => (
            <div key={dt} onClick={() => navigate('/applications')} style={{ cursor:'pointer', borderRadius:12 }}>
            <Card style={{ padding:'16px 18px', borderTop:`3px solid ${DB_COLORS[dt]||'#6b7280'}` }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                <span style={{ fontSize:20 }}>{DB_ICONS[dt]||'🗄'}</span>
                <span style={{ fontWeight:700, fontSize:13, color:DB_COLORS[dt]||'#374151' }}>{DB_LABELS[dt]||dt}</span>
              </div>
              <div style={{ fontFamily:'var(--font-head)', fontWeight:800, fontSize:28, color:DB_COLORS[dt]||'#374151' }}>
                {appsByDb[dt].length}
              </div>
              <div style={{ fontSize:11, color:'var(--text3)', marginTop:4 }}>
                app{appsByDb[dt].length!==1?'s':''} · {appsByDb[dt].map(a=>a.lable).join(', ').slice(0,40)}
              </div>
            </Card>
            </div>
          ))}
        </div>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>

        {/* ── Applications list ── */}
        <Card>
          <div style={{ padding:'14px 20px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <span style={{ fontFamily:'var(--font-head)', fontWeight:700, fontSize:14 }}>Applications</span>
            <span style={{ fontSize:11, color:'var(--text3)', fontFamily:'var(--font-mono)' }}>{apps.length} registered</span>
          </div>
          {/* DB type tabs */}
          {!loading && dbtypes.length > 0 && (
            <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)' }}>
              {dbtypes.map(dt => (
                <button key={dt} onClick={() => setActiveAppDb(dt)}
                  style={{ padding:'6px 14px', cursor:'pointer', border:'none', borderBottom:(activeAppDb||dbtypes[0])===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', marginBottom:-2, fontWeight:700, fontSize:11, color:(activeAppDb||dbtypes[0])===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:4 }}>
                  <span>{DB_ICONS[dt]||'🗄'}</span>{DB_LABELS[dt]||dt}
                  <span style={{ fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'0 5px' }}>{appsByDb[dt].length}</span>
                </button>
              ))}
            </div>
          )}
          <div style={{ maxHeight:320, overflowY:'auto' }}>
            {loading ? (
              <div style={{ padding:32, textAlign:'center', color:'var(--text3)' }}>Loading…</div>
            ) : apps.length === 0 ? (
              <div style={{ padding:32, textAlign:'center', color:'var(--text3)', fontSize:13 }}>No applications yet</div>
            ) : (appsByDb[activeAppDb||dbtypes[0]]||[]).map((app, i) => (
              <div key={app.lable} style={{ display:'flex', alignItems:'center', gap:12, padding:'10px 20px', borderBottom:'1px solid var(--border)' }}>
                <div style={{ width:34, height:34, borderRadius:8, flexShrink:0, background:DB_COLORS[app.dbtype||'postgres']||`hsl(${(i*47+210)%360},60%,35%)`, display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'var(--font-head)', fontWeight:800, fontSize:14, color:'#fff' }}>
                  {DB_ICONS[app.dbtype||'postgres']||app.lable[0]}
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontWeight:600, fontSize:13 }}>{app.lable}</div>
                  <div style={{ fontSize:10, color:'var(--text3)', fontFamily:'var(--font-mono)', marginTop:1 }}>{app.schema} · {app.service}</div>
                </div>
                <Badge color="green">{app.status}</Badge>
              </div>
            ))}
          </div>
        </Card>

        {/* ── Recent Users ── */}
        <Card>
          <div style={{ padding:'14px 20px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <span style={{ fontFamily:'var(--font-head)', fontWeight:700, fontSize:14 }}>Recent Users</span>
            <span style={{ fontSize:11, color:'var(--text3)', fontFamily:'var(--font-mono)' }}>{recent.length} users</span>
          </div>
          {/* DB type tabs */}
          {!loading && recent.length > 0 && (() => {
            const rGrouped = recent.reduce((g: Record<string,User[]>, u) => { const dt=u.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(u); return g }, {})
            const rDbtypes = Object.keys(rGrouped)
            const rActive  = (activeUserDb && rGrouped[activeUserDb]) ? activeUserDb : rDbtypes[0]||'postgres'
            return (
              <div>
                <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)' }}>
                  {rDbtypes.map(dt => (
                    <button key={dt} onClick={() => setActiveUserDb(dt)}
                      style={{ padding:'6px 14px', cursor:'pointer', border:'none', borderBottom:rActive===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent', background:'transparent', marginBottom:-2, fontWeight:700, fontSize:11, color:rActive===dt?DB_COLORS[dt]||'#1d4ed8':'var(--text3)', transition:'all .15s', display:'flex', alignItems:'center', gap:4 }}>
                      <span>{DB_ICONS[dt]||'🗄'}</span>{DB_LABELS[dt]||dt}
                      <span style={{ fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'0 5px' }}>{rGrouped[dt].length}</span>
                    </button>
                  ))}
                </div>
                <div style={{ maxHeight:320, overflowY:'auto' }}>
                  {(rGrouped[rActive]||[]).map((u, i) => (
                    <div key={i} style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 20px', borderBottom:'1px solid var(--border)' }}>
                      <div style={{ width:34, height:34, borderRadius:'50%', flexShrink:0, background:`linear-gradient(135deg,${DB_COLORS[rActive]||'#6366f1'},${DB_COLORS[rActive]||'#6366f1'}99)`, display:'flex', alignItems:'center', justifyContent:'center', fontWeight:700, fontSize:13, color:'#fff' }}>
                        {u.username?.[0]?.toUpperCase()}
                      </div>
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontWeight:600, fontSize:13, fontFamily:'var(--font-mono)' }}>{u.username}</div>
                        <div style={{ fontSize:10, color:'var(--text3)', marginTop:1 }}>{u.app}{u.email?` · ${u.email}`:''}</div>
                      </div>
                      <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:4, flexShrink:0 }}>
                        <Badge color={roleColor[u.userrole]||'gray'}>{u.userrole}</Badge>
                        <span style={{ fontSize:10, color:u.lastlogindate?'#6b7280':'#cbd5e1', fontFamily:'var(--font-mono)' }}>{timeAgo(u.lastlogindate)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}
          {!loading && recent.length === 0 && (
            <div style={{ padding:32, textAlign:'center', color:'var(--text3)', fontSize:13 }}>No users yet</div>
          )}
          {loading && <div style={{ padding:32, textAlign:'center', color:'var(--text3)' }}>Loading…</div>}
        </Card>

      </div>
    </div>
  )
}