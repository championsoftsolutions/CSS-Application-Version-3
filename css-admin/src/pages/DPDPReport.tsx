/**
 * DPDP Audit Report — css-admin
 * Comprehensive Digital Personal Data Protection compliance dashboard.
 *
 * Sections:
 *  📊 Summary Cards — total events, users, requests, consents
 *  📋 Access Log    — filterable audit trail
 *  🔒 Consent Log   — all consent records
 *  📨 Data Requests — all subject requests with status management
 *  📈 Compliance    — compliance score breakdown
 */

import { useState, useEffect, useCallback } from 'react'
import api from '../api/client'
import toast from 'react-hot-toast'

const primary = '#0747bd'

const th: React.CSSProperties = {
  padding: '9px 12px', textAlign: 'left', fontWeight: 700,
  fontSize: 11, color: '#6b7280', textTransform: 'uppercase',
  letterSpacing: '.05em', borderBottom: '2px solid #e5e7eb',
  background: '#f9fafb', whiteSpace: 'nowrap',
}
const td: React.CSSProperties = { padding: '8px 12px', fontSize: 12, borderBottom: '1px solid #f3f4f6', verticalAlign: 'middle' }

const EVENT_COLOR: Record<string, string> = {
  VIEW: '#2563eb', EDIT: '#d97706', DELETE: '#dc2626', EXPORT: '#7c3aed', CONSENT: '#16a34a', REQUEST: '#0891b2',
}
const STATUS_COLOR: Record<string, string> = {
  PENDING: '#d97706', IN_PROGRESS: '#2563eb', COMPLETED: '#16a34a', REJECTED: '#dc2626',
}

function fmt(dt: string) {
  try { return new Date(dt).toLocaleString('en-GB', { day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) }
  catch { return dt }
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <span style={{ display:'inline-block', padding:'2px 8px', borderRadius:4,
      background: color + '18', color, fontWeight:700, fontSize:11 }}>{label}</span>
  )
}

function SummaryCard({ icon, label, value, sub, color }: any) {
  return (
    <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10,
      padding:'16px 20px', display:'flex', alignItems:'center', gap:14,
      boxShadow:'0 1px 4px rgba(0,0,0,.06)' }}>
      <div style={{ width:44, height:44, borderRadius:10, background: color+'18',
        display:'flex', alignItems:'center', justifyContent:'center', fontSize:20, flexShrink:0 }}>{icon}</div>
      <div>
        <div style={{ fontSize:24, fontWeight:800, color:'#1e293b', lineHeight:1 }}>{value}</div>
        <div style={{ fontSize:12, fontWeight:600, color:'#374151', marginTop:2 }}>{label}</div>
        {sub && <div style={{ fontSize:11, color:'#9ca3af', marginTop:1 }}>{sub}</div>}
      </div>
    </div>
  )
}

type Tab = 'summary' | 'logs' | 'consents' | 'requests' | 'compliance'

export default function DPDPReport() {
  const [app,      setApp]      = useState('')
  const [apps,     setApps]     = useState<string[]>([])
  const [tab,      setTab]      = useState<Tab>('summary')
  const [loading,  setLoading]  = useState(false)

  // Data
  const [summary,  setSummary]  = useState<any>(null)
  const [logs,     setLogs]     = useState<any[]>([])
  const [consents, setConsents] = useState<any[]>([])
  const [requests, setRequests] = useState<any[]>([])

  // Filters
  const [logFilter,  setLogFilter]  = useState({ screen:'', username:'', event_type:'', from_date:'', to_date:'' })
  const [reqFilter,  setReqFilter]  = useState({ status:'', requester:'' })

  const [allAppsData, setAllAppsData] = useState<Record<string, any>>({})
  const [viewMode,    setViewMode]    = useState<'single'|'all'>('single')

  const loadAll = useCallback(async (appList: string[]) => {
    if (!appList.length) return
    setLoading(true)
    const results: Record<string, any> = {}
    await Promise.all(appList.map(async (a) => {
      try {
        const [s, l, c, r] = await Promise.all([
          api.get(`/api/dpdp/${a}/summary`),
          api.get(`/api/dpdp/${a}/logs`, { params: { limit: 500 } }),
          api.get(`/api/dpdp/${a}/consents`),
          api.get(`/api/dpdp/${a}/requests`),
        ])
        results[a] = {
          summary:  s.data,
          logs:     l.data?.logs ?? [],
          consents: c.data?.consents ?? [],
          requests: r.data?.requests ?? [],
        }
      } catch { results[a] = { summary: null, logs: [], consents: [], requests: [] } }
    }))
    setAllAppsData(results)
    setLoading(false)
  }, [])

  const loadForApp = useCallback(async (targetApp: string, lf = logFilter, rf = reqFilter) => {
    if (!targetApp) return
    setLoading(true)
    try {
      const [s, l, c, r] = await Promise.all([
        api.get(`/api/dpdp/${targetApp}/summary`),
        api.get(`/api/dpdp/${targetApp}/logs`, { params: { ...lf, limit: 500 } }),
        api.get(`/api/dpdp/${targetApp}/consents`),
        api.get(`/api/dpdp/${targetApp}/requests`, { params: rf }),
      ])
      setSummary(s.data)
      setLogs(l.data?.logs ?? [])
      setConsents(c.data?.consents ?? [])
      setRequests(r.data?.requests ?? [])
    } catch (e: any) { toast.error(e.message) }
    finally { setLoading(false) }
  }, [])

  const load = useCallback(() => loadForApp(app, logFilter, reqFilter), [app, logFilter, reqFilter, loadForApp])

  // Load app list — try multiple API shapes
  useEffect(() => {
    const fetchApps = async () => {
      try {
        // Try admin endpoint first
        // css-admin: /api/v3/app/apps returns { apps: [{lable,server,...}], licData }
        const r = await api.get('/api/v3/app/apps')
        const raw: any[] = r.data?.apps ?? r.data ?? []
        const list: string[] = (Array.isArray(raw) ? raw : [])
          .map((a: any) => typeof a === 'string' ? a : (a.lable ?? a.appname ?? a.name ?? ''))
          .filter(Boolean)
        if (list.length) {
          setApps(list)
          setApp(list[0])
          loadForApp(list[0])
          // Pre-load all apps data for All Apps view
          loadAll(list)
        }
      } catch {
        // Fallback: use app from auth store
        try {
          const stored = localStorage.getItem('css-auth')
          if (stored) {
            const { state } = JSON.parse(stored)
            if (state?.app) {
              setApps([state.app])
              setApp(state.app)
              loadForApp(state.app)
            }
          }
        } catch {}
      }
    }
    fetchApps()
  }, [loadForApp])

  const updateRequest = async (id: number, status: string) => {
    try {
      await api.put(`/api/dpdp/${app}/requests/${id}`, { status })
      toast.success(`Request ${status.toLowerCase().replace('_', ' ')}`)
      load()
    } catch { toast.error('Failed to update') }
  }

  // Dynamic compliance based on actual data + server config from API
  const cfg            = summary?.serverConfig ?? {}
  const hasAuditLogs   = logs.length > 0
  const hasConsents    = consents.length > 0
  const hasRequests    = requests.length > 0
  const pendingRequests = requests.filter((r:any) => r.status === 'PENDING').length
  const revokedConsents = consents.filter((c:any) => !c.granted).length
  const exportEvents   = logs.filter((l:any) => l.event_type === 'EXPORT').length
  const encEnabled     = cfg.encryptionEnabled === true
  const csrfEnforced   = cfg.csrfEnforced === true
  const jwtStrong      = cfg.jwtSecretStrong !== false  // default true if not reported
  const autoPurge      = cfg.autoPurgeEnabled === true
  const isProd         = cfg.nodeEnv === 'production'

  const complianceItems = [
    { label: 'Authentication & Authorization', score: 85, color: '#16a34a',
      status: 'JWT + role-based access implemented' },
    { label: 'Password Security (bcrypt)', score: 90, color: '#16a34a',
      status: 'bcrypt hashing with salt rounds=10' },
    { label: 'Security Headers (Helmet)', score: isProd ? 90 : 75, color: '#16a34a',
      status: isProd ? 'Helmet enabled (production mode)' : 'Helmet enabled (dev mode — HSTS inactive until production)' },
    { label: 'CSRF Protection', score: csrfEnforced ? 90 : 70, color: csrfEnforced ? '#16a34a' : '#d97706',
      status: csrfEnforced ? 'CSRF enforcement active (CSRF_ENFORCE=true)' : 'CSRF cookie set — enforcement disabled (set CSRF_ENFORCE=true for production)' },
    { label: 'JWT Secret Strength', score: jwtStrong ? 90 : 30, color: jwtStrong ? '#16a34a' : '#dc2626',
      status: jwtStrong ? 'JWT_SECRET is strong' : '⚠️ JWT_SECRET appears weak or default — rotate immediately' },
    { label: 'DPDP Audit Trail', score: hasAuditLogs ? 85 : 40, color: hasAuditLogs ? '#16a34a' : '#d97706',
      status: hasAuditLogs ? `${logs.length} events logged` : 'No audit events yet — enable dpdpAudit on forms in css-dev' },
    { label: 'Consent Management', score: hasConsents ? (revokedConsents > 0 ? 85 : 75) : 30, color: hasConsents ? '#16a34a' : '#d97706',
      status: hasConsents ? `${consents.filter((c:any)=>c.granted).length} granted, ${revokedConsents} revoked` : 'No consent records — use 🔒 Consent tab in DPDP panel' },
    { label: 'Privacy Notice', score: 75, color: '#16a34a',
      status: 'Available at /api/dpdp-policy/privacy-notice + 🔏 link in css-app sidebar' },
    { label: 'Data Retention Policy', score: autoPurge ? 85 : 65, color: autoPurge ? '#16a34a' : '#d97706',
      status: autoPurge ? 'Auto purge enabled (AUTO_PURGE_ENABLED=true)' : 'Policy defined — set AUTO_PURGE_ENABLED=true and schedule purge job' },
    { label: 'PII Field Encryption', score: encEnabled ? 85 : 40, color: encEnabled ? '#16a34a' : '#dc2626',
      status: encEnabled ? '✓ DB_ENCRYPT_KEY set — AES-256-GCM encryption active' : 'piiEncryption.js ready — DB_ENCRYPT_KEY not set in .env (min 64 hex chars)' },
    { label: 'Data Subject Requests', score: hasRequests ? (pendingRequests === 0 ? 85 : 65) : 30,
      color: hasRequests ? (pendingRequests === 0 ? '#16a34a' : '#d97706') : '#dc2626',
      status: hasRequests ? `${requests.length} total · ${pendingRequests} pending · ${requests.filter((r:any)=>r.status==='COMPLETED').length} completed` : 'No requests raised yet' },
    { label: 'Export Logging', score: exportEvents > 0 ? 80 : 40, color: exportEvents > 0 ? '#16a34a' : '#d97706',
      status: exportEvents > 0 ? `${exportEvents} export events logged` : 'No export events yet' },
  ]
  const overallScore = Math.round(complianceItems.reduce((s, i) => s + i.score, 0) / complianceItems.length)

  // Dynamic recommendations — only show what's actually needed
  const recommendations = [
    !jwtStrong && { priority: 'HIGH', icon: '🔴', text: "JWT_SECRET is weak/default — run: node -e \"require('crypto').randomBytes(64).toString('hex')\" and update .env" },
    !hasAuditLogs && { priority: 'HIGH', icon: '🔴', text: `No DPDP audit events for "${app}" — enable dpdpAudit=true on forms with PII fields in css-dev and mark fields with 🔒 PII toggle` },
    !hasConsents && { priority: 'HIGH', icon: '🔴', text: 'No consent records — open a party record → 🛡️ DPDP → 🔒 Consent → Grant Consent' },
    pendingRequests > 0 && { priority: 'HIGH', icon: '🔴', text: `${pendingRequests} data request${pendingRequests>1?'s':''} pending — must respond within 30 days per DPDP Act 2023` },
    !encEnabled && { priority: 'MEDIUM', icon: '🟡', text: 'PII encryption inactive — generate 64-char hex key and set DB_ENCRYPT_KEY in .env, then use piiEncryption.js for sensitive fields' },
    !csrfEnforced && isProd && { priority: 'MEDIUM', icon: '🟡', text: 'CSRF not enforced in production — set CSRF_ENFORCE=true in .env after verifying all clients send X-CSRF-Token header' },
    !autoPurge && { priority: 'MEDIUM', icon: '🟡', text: 'Automated data purge not enabled — set AUTO_PURGE_ENABLED=true and schedule DELETE /api/dpdp/:app/purge monthly' },
    !isProd && { priority: 'LOW', icon: '🟢', text: 'Server running in development mode — set NODE_ENV=production before go-live to enable HSTS and stricter security' },
    true && { priority: 'LOW', icon: '🟢', text: 'Conduct annual Privacy Impact Assessment — POST /api/dpdp-governance/reviews with findings and score' },
    true && { priority: 'LOW', icon: '🟢', text: 'Register third-party processors (bank, CA, courier) at POST /api/dpdp-governance/vendors' },
  ].filter(Boolean) as { priority: string; icon: string; text: string }[]

  const inpStyle: React.CSSProperties = {
    padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6,
    fontSize: 12, fontFamily: 'Outfit, sans-serif', outline: 'none', background: '#fff',
  }

  const TABS: { id: Tab; label: string }[] = [
    { id: 'summary',    label: '📊 Summary' },
    { id: 'logs',       label: '📋 Access Log' },
    { id: 'consents',   label: '🔒 Consents' },
    { id: 'requests',   label: '📨 Data Requests' },
    { id: 'compliance', label: '✅ Compliance Score' },
  ]

  return (
    <div style={{ padding: 24, fontFamily: 'Outfit, sans-serif', maxWidth: 1300 }}>

      {/* Header */}
      <div style={{ display:'flex', alignItems:'center', gap:16, marginBottom:24, flexWrap:'wrap' }}>
        <div>
          <h1 style={{ margin:0, fontSize:20, fontWeight:800, color:'#1e293b' }}>🛡️ DPDP Audit Report</h1>
          <p style={{ margin:'4px 0 0', fontSize:12, color:'#6b7280' }}>
            Digital Personal Data Protection Act, 2023 — Compliance Dashboard
          </p>
        </div>
        <div style={{ marginLeft:'auto', display:'flex', gap:8, alignItems:'center' }}>
          {/* View mode toggle */}
          <div style={{ display:'flex', border:`1px solid ${primary}`, borderRadius:6, overflow:'hidden' }}>
            <button onClick={() => setViewMode('single')}
              style={{ padding:'6px 14px', border:'none', fontSize:12, fontWeight:700, cursor:'pointer',
                background: viewMode==='single' ? primary : '#fff',
                color: viewMode==='single' ? '#fff' : primary }}>
              Single App
            </button>
            <button onClick={() => { setViewMode('all'); if (Object.keys(allAppsData).length === 0) loadAll(apps) }}
              style={{ padding:'6px 14px', border:'none', fontSize:12, fontWeight:700, cursor:'pointer',
                background: viewMode==='all' ? primary : '#fff',
                color: viewMode==='all' ? '#fff' : primary }}>
              All Apps
            </button>
          </div>
          {viewMode === 'single' && (
            <select value={app} onChange={e => { setApp(e.target.value); loadForApp(e.target.value) }}
              style={{ ...inpStyle, fontWeight:600 }}>
              {apps.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          )}
          <button onClick={() => viewMode==='all' ? loadAll(apps) : load()} disabled={loading}
            style={{ padding:'6px 16px', borderRadius:6, border:'none', background:primary,
              color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer', opacity: loading ? .7 : 1 }}>
            {loading ? '...' : '↻ Refresh'}
          </button>
        </div>
      </div>

      {/* ── ALL APPS VIEW ── */}
      {viewMode === 'all' && (
        <div style={{ marginBottom:24 }}>
          <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:12 }}>
            Application-wise DPDP Summary — {apps.length} Applications
          </div>
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, overflow:'hidden' }}>
            <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
              <thead>
                <tr>
                  <th style={th}>Application</th>
                  <th style={{ ...th, textAlign:'center' }}>📋 Events</th>
                  <th style={{ ...th, textAlign:'center' }}>👁 Views</th>
                  <th style={{ ...th, textAlign:'center' }}>✏️ Edits</th>
                  <th style={{ ...th, textAlign:'center' }}>🗑 Deletes</th>
                  <th style={{ ...th, textAlign:'center' }}>📤 Exports</th>
                  <th style={{ ...th, textAlign:'center' }}>🔒 Consents</th>
                  <th style={{ ...th, textAlign:'center' }}>📨 Requests</th>
                  <th style={{ ...th, textAlign:'center' }}>⏳ Pending</th>
                  <th style={{ ...th, textAlign:'center' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {apps.map((a, i) => {
                  const d = allAppsData[a]
                  if (!d) return (
                    <tr key={a} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                      <td style={{ ...td, fontWeight:700, color:primary }}>{a}</td>
                      <td colSpan={9} style={{ ...td, color:'#9ca3af', textAlign:'center' }}>Loading…</td>
                    </tr>
                  )
                  const evtCount = d.logs.length
                  const views    = d.logs.filter((l: any) => l.event_type==='VIEW').length
                  const edits    = d.logs.filter((l: any) => l.event_type==='EDIT').length
                  const deletes  = d.logs.filter((l: any) => l.event_type==='DELETE').length
                  const exports  = d.logs.filter((l: any) => l.event_type==='EXPORT').length
                  const pending  = d.requests.filter((r: any) => r.status==='PENDING').length
                  const hasIssue = pending > 0 || d.consents.length === 0
                  return (
                    <tr key={a} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                      <td style={{ ...td, fontWeight:700, color:primary }}>
                        <button onClick={() => { setViewMode('single'); setApp(a); loadForApp(a) }}
                          style={{ background:'none', border:'none', cursor:'pointer', color:primary,
                            fontWeight:700, fontSize:12, padding:0, textDecoration:'underline' }}>
                          {a}
                        </button>
                      </td>
                      <td style={{ ...td, textAlign:'center', fontWeight:700 }}>{evtCount}</td>
                      <td style={{ ...td, textAlign:'center', color:'#2563eb' }}>{views}</td>
                      <td style={{ ...td, textAlign:'center', color:'#d97706' }}>{edits}</td>
                      <td style={{ ...td, textAlign:'center', color:'#dc2626' }}>{deletes}</td>
                      <td style={{ ...td, textAlign:'center', color:'#7c3aed' }}>{exports}</td>
                      <td style={{ ...td, textAlign:'center', color:'#16a34a' }}>{d.consents.length}</td>
                      <td style={{ ...td, textAlign:'center' }}>{d.requests.length}</td>
                      <td style={{ ...td, textAlign:'center', color: pending>0?'#d97706':'#9ca3af', fontWeight: pending>0?700:400 }}>
                        {pending > 0 ? `⚠️ ${pending}` : '—'}
                      </td>
                      <td style={{ ...td, textAlign:'center' }}>
                        <span style={{ display:'inline-block', padding:'2px 8px', borderRadius:4, fontSize:11, fontWeight:700,
                          background: hasIssue?'#fef2f2':'#f0fdf4',
                          color: hasIssue?'#dc2626':'#16a34a' }}>
                          {hasIssue ? '⚠ Review' : '✓ OK'}
                        </span>
                      </td>
                    </tr>
                  )
                })}
                {/* Totals row */}
                {apps.length > 0 && (() => {
                  const allLogs     = Object.values(allAppsData).flatMap((d: any) => d?.logs ?? [])
                  const allConsents = Object.values(allAppsData).flatMap((d: any) => d?.consents ?? [])
                  const allReqs     = Object.values(allAppsData).flatMap((d: any) => d?.requests ?? [])
                  const allPending  = allReqs.filter((r: any) => r.status==='PENDING').length
                  return (
                    <tr style={{ background:'#f0f4ff', borderTop:'2px solid #c7d2fe' }}>
                      <td style={{ ...td, fontWeight:800, color:'#1e293b' }}>TOTAL ({apps.length} apps)</td>
                      <td style={{ ...td, textAlign:'center', fontWeight:800 }}>{allLogs.length}</td>
                      <td style={{ ...td, textAlign:'center', color:'#2563eb', fontWeight:700 }}>{allLogs.filter((l:any)=>l.event_type==='VIEW').length}</td>
                      <td style={{ ...td, textAlign:'center', color:'#d97706', fontWeight:700 }}>{allLogs.filter((l:any)=>l.event_type==='EDIT').length}</td>
                      <td style={{ ...td, textAlign:'center', color:'#dc2626', fontWeight:700 }}>{allLogs.filter((l:any)=>l.event_type==='DELETE').length}</td>
                      <td style={{ ...td, textAlign:'center', color:'#7c3aed', fontWeight:700 }}>{allLogs.filter((l:any)=>l.event_type==='EXPORT').length}</td>
                      <td style={{ ...td, textAlign:'center', color:'#16a34a', fontWeight:700 }}>{allConsents.length}</td>
                      <td style={{ ...td, textAlign:'center', fontWeight:700 }}>{allReqs.length}</td>
                      <td style={{ ...td, textAlign:'center', color: allPending>0?'#d97706':'#9ca3af', fontWeight:700 }}>
                        {allPending > 0 ? `⚠️ ${allPending}` : '—'}
                      </td>
                      <td style={td} />
                    </tr>
                  )
                })()}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {viewMode === 'single' && (<>

      {/* Summary Cards */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(200px,1fr))', gap:12, marginBottom:24 }}>
        <SummaryCard icon="📋" label="Total Access Events" value={logs.length} sub="VIEW + EDIT + DELETE + EXPORT" color="#2563eb" />
        <SummaryCard icon="👥" label="Unique Users" value={summary?.topUsers?.length ?? 0} sub="Accessing personal data" color="#7c3aed" />
        <SummaryCard icon="🔒" label="Consent Records" value={consents.length}
          sub={`${consents.filter(c=>c.granted).length} granted, ${consents.filter(c=>!c.granted).length} revoked`} color="#16a34a" />
        <SummaryCard icon="📨" label="Data Requests" value={requests.length}
          sub={`${requests.filter(r=>r.status==='PENDING').length} pending`} color="#d97706" />
        <SummaryCard icon="✅" label="Compliance Score" value={`${overallScore}/100`}
          sub={overallScore >= 80 ? 'Good Compliance' : overallScore >= 60 ? 'Moderate' : 'Needs Work'} color={overallScore >= 80 ? '#16a34a' : '#d97706'} />
      </div>

      {/* Tab bar */}
      <div style={{ display:'flex', borderBottom:'2px solid #e5e7eb', marginBottom:20, gap:2 }}>
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            style={{ padding:'9px 16px', border:'none', cursor:'pointer', fontSize:12,
              fontFamily:'Outfit,sans-serif', fontWeight: tab===t.id ? 700 : 400,
              color: tab===t.id ? primary : '#6b7280', background:'transparent',
              borderBottom: tab===t.id ? `2px solid ${primary}` : '2px solid transparent',
              marginBottom:-2, whiteSpace:'nowrap' }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* ── SUMMARY TAB ── */}
      {tab === 'summary' && (
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:20 }}>

          {/* Events by type */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:20 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:16 }}>Events by Type</div>
            {(summary?.byEventType ?? []).map((e: any) => (
              <div key={e.event_type} style={{ display:'flex', alignItems:'center', gap:10, marginBottom:10 }}>
                <Badge label={e.event_type} color={EVENT_COLOR[e.event_type] ?? '#6b7280'} />
                <div style={{ flex:1, height:8, background:'#f3f4f6', borderRadius:4, overflow:'hidden' }}>
                  <div style={{ height:'100%', background: EVENT_COLOR[e.event_type] ?? primary,
                    width: `${Math.min(100, (e.cnt / Math.max(1, logs.length)) * 100)}%`, borderRadius:4, transition:'width .3s' }} />
                </div>
                <span style={{ fontSize:12, fontWeight:700, color:'#374151', minWidth:30, textAlign:'right' }}>{e.cnt}</span>
              </div>
            ))}
            {!summary?.byEventType?.length && <div style={{ color:'#9ca3af', fontSize:12 }}>No events yet</div>}
          </div>

          {/* Top users */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:20 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:16 }}>Top Users (PII Access)</div>
            <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
              <thead>
                <tr>
                  <th style={{ ...th, padding:'6px 8px' }}>User</th>
                  <th style={{ ...th, padding:'6px 8px' }}>Total</th>
                  <th style={{ ...th, padding:'6px 8px' }}>Views</th>
                  <th style={{ ...th, padding:'6px 8px' }}>Edits</th>
                  <th style={{ ...th, padding:'6px 8px' }}>Exports</th>
                </tr>
              </thead>
              <tbody>
                {(summary?.topUsers ?? []).map((u: any, i: number) => (
                  <tr key={u.username} style={{ background: i%2===0 ? '#fff' : '#fafafa' }}>
                    <td style={{ ...td, padding:'6px 8px', fontWeight:600, color:primary }}>{u.username}</td>
                    <td style={{ ...td, padding:'6px 8px' }}><b>{u.total_events}</b></td>
                    <td style={{ ...td, padding:'6px 8px' }}>{u.views}</td>
                    <td style={{ ...td, padding:'6px 8px' }}>{u.edits}</td>
                    <td style={{ ...td, padding:'6px 8px' }}>{u.exports}</td>
                  </tr>
                ))}
                {!summary?.topUsers?.length && <tr><td colSpan={5} style={{ ...td, color:'#9ca3af', textAlign:'center' }}>No data</td></tr>}
              </tbody>
            </table>
          </div>

          {/* Request status */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:20 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:16 }}>Data Requests by Status</div>
            {Object.entries(STATUS_COLOR).map(([status, color]) => {
              const count = requests.filter(r => r.status === status).length
              return (
                <div key={status} style={{ display:'flex', alignItems:'center', gap:10, marginBottom:8 }}>
                  <Badge label={status} color={color} />
                  <div style={{ flex:1, height:8, background:'#f3f4f6', borderRadius:4, overflow:'hidden' }}>
                    <div style={{ height:'100%', background:color,
                      width:`${Math.min(100, (count / Math.max(1, requests.length)) * 100)}%`, borderRadius:4 }} />
                  </div>
                  <span style={{ fontSize:12, fontWeight:700, color:'#374151', minWidth:24, textAlign:'right' }}>{count}</span>
                </div>
              )
            })}
          </div>

          {/* Consent summary */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:20 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:16 }}>Consent Summary</div>
            {[
              { label:'Total Records', value: consents.length, color:'#374151' },
              { label:'Granted', value: consents.filter(c=>c.granted).length, color:'#16a34a' },
              { label:'Revoked', value: consents.filter(c=>!c.granted).length, color:'#dc2626' },
            ].map(item => (
              <div key={item.label} style={{ display:'flex', justifyContent:'space-between',
                alignItems:'center', padding:'8px 0', borderBottom:'1px solid #f3f4f6' }}>
                <span style={{ fontSize:12, color:'#6b7280' }}>{item.label}</span>
                <span style={{ fontSize:16, fontWeight:800, color:item.color }}>{item.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── ACCESS LOG TAB ── */}
      {tab === 'logs' && (
        <div>
          {/* Filters */}
          <div style={{ display:'flex', gap:8, marginBottom:16, flexWrap:'wrap', alignItems:'center' }}>
            <input placeholder="Screen name" value={logFilter.screen}
              onChange={e => setLogFilter(p => ({...p, screen:e.target.value}))}
              style={{ ...inpStyle, width:130 }} />
            <input placeholder="Username" value={logFilter.username}
              onChange={e => setLogFilter(p => ({...p, username:e.target.value}))}
              style={{ ...inpStyle, width:120 }} />
            <select value={logFilter.event_type} onChange={e => setLogFilter(p => ({...p, event_type:e.target.value}))}
              style={inpStyle}>
              <option value="">All Events</option>
              {['VIEW','EDIT','DELETE','EXPORT','CONSENT','REQUEST'].map(e => <option key={e} value={e}>{e}</option>)}
            </select>
            <input type="date" value={logFilter.from_date}
              onChange={e => setLogFilter(p => ({...p, from_date:e.target.value}))} style={inpStyle} />
            <span style={{ fontSize:11, color:'#9ca3af' }}>to</span>
            <input type="date" value={logFilter.to_date}
              onChange={e => setLogFilter(p => ({...p, to_date:e.target.value}))} style={inpStyle} />
            <button onClick={load} style={{ padding:'6px 14px', borderRadius:6, border:'none',
              background:primary, color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer' }}>
              Apply
            </button>
            <button onClick={() => { setLogFilter({ screen:'',username:'',event_type:'',from_date:'',to_date:'' }); setTimeout(load,100) }}
              style={{ padding:'6px 10px', borderRadius:6, border:'1px solid #d1d5db',
                background:'#fff', color:'#374151', fontSize:12, cursor:'pointer' }}>
              Clear
            </button>
            <span style={{ fontSize:11, color:'#9ca3af', marginLeft:'auto' }}>{logs.length} records</span>
          </div>

          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, overflow:'hidden' }}>
            <div style={{ overflow:'auto', maxHeight:520 }}>
              <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
                <thead>
                  <tr>
                    <th style={th}>Date / Time</th>
                    <th style={th}>Event</th>
                    <th style={th}>Screen</th>
                    <th style={th}>Record ID</th>
                    <th style={th}>User</th>
                    <th style={th}>Purpose</th>
                    <th style={th}>PII Fields</th>
                    <th style={th}>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.length === 0 && (
                    <tr><td colSpan={8} style={{ ...td, textAlign:'center', color:'#9ca3af', padding:32 }}>No audit events found</td></tr>
                  )}
                  {logs.map((log, i) => (
                    <tr key={log.id} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                      <td style={{ ...td, whiteSpace:'nowrap' }}>{fmt(log.logged_on)}</td>
                      <td style={td}><Badge label={log.event_type} color={EVENT_COLOR[log.event_type]??'#6b7280'} /></td>
                      <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{log.screen}</td>
                      <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{log.record_id}</td>
                      <td style={{ ...td, fontWeight:600, color:primary }}>{log.username}</td>
                      <td style={{ ...td, color:'#6b7280', maxWidth:180 }}>{log.purpose}</td>
                      <td style={{ ...td, color:'#7c3aed', fontSize:11 }}>
                        {log.pii_fields ? JSON.parse(log.pii_fields).join(', ') : '—'}
                      </td>
                      <td style={{ ...td, fontWeight:700, color: log.outcome==='SUCCESS'?'#16a34a':'#dc2626' }}>{log.outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── CONSENTS TAB ── */}
      {tab === 'consents' && (
        <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, overflow:'hidden' }}>
          <div style={{ overflow:'auto' }}>
            <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
              <thead>
                <tr>
                  <th style={th}>Date</th>
                  <th style={th}>Screen</th>
                  <th style={th}>Record ID</th>
                  <th style={th}>User</th>
                  <th style={th}>Purpose</th>
                  <th style={th}>Status</th>
                  <th style={th}>Notes</th>
                </tr>
              </thead>
              <tbody>
                {consents.length === 0 && (
                  <tr><td colSpan={7} style={{ ...td, textAlign:'center', color:'#9ca3af', padding:32 }}>No consent records</td></tr>
                )}
                {consents.map((c, i) => (
                  <tr key={c.id} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{fmt(c.granted_on)}</td>
                    <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{c.screen}</td>
                    <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{c.record_id}</td>
                    <td style={{ ...td, fontWeight:600, color:primary }}>{c.username}</td>
                    <td style={td}>{c.consent_for}</td>
                    <td style={td}>
                      <span style={{ fontWeight:700, color: c.granted?'#16a34a':'#dc2626' }}>
                        {c.granted ? '✓ Granted' : '✕ Revoked'}
                      </span>
                    </td>
                    <td style={{ ...td, color:'#6b7280' }}>{c.notes||'—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── DATA REQUESTS TAB ── */}
      {tab === 'requests' && (
        <div>
          <div style={{ display:'flex', gap:8, marginBottom:16, alignItems:'center' }}>
            <select value={reqFilter.status} onChange={e => setReqFilter(p=>({...p,status:e.target.value}))} style={inpStyle}>
              <option value="">All Status</option>
              {['PENDING','IN_PROGRESS','COMPLETED','REJECTED'].map(s=><option key={s} value={s}>{s}</option>)}
            </select>
            <input placeholder="Requester" value={reqFilter.requester}
              onChange={e=>setReqFilter(p=>({...p,requester:e.target.value}))} style={{ ...inpStyle, width:140 }} />
            <button onClick={load} style={{ padding:'6px 14px', borderRadius:6, border:'none',
              background:primary, color:'#fff', fontSize:12, fontWeight:700, cursor:'pointer' }}>Apply</button>
            <span style={{ fontSize:11, color:'#9ca3af', marginLeft:'auto' }}>{requests.length} requests</span>
          </div>

          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, overflow:'hidden' }}>
            <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12 }}>
              <thead>
                <tr>
                  <th style={th}>Date</th>
                  <th style={th}>Type</th>
                  <th style={th}>Screen</th>
                  <th style={th}>Record ID</th>
                  <th style={th}>Requester</th>
                  <th style={th}>Status</th>
                  <th style={th}>Handled By</th>
                  <th style={th}>Notes</th>
                  <th style={th}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.length === 0 && (
                  <tr><td colSpan={9} style={{ ...td, textAlign:'center', color:'#9ca3af', padding:32 }}>No data requests</td></tr>
                )}
                {requests.map((r, i) => (
                  <tr key={r.id} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                    <td style={{ ...td, whiteSpace:'nowrap' }}>{fmt(r.requested_on)}</td>
                    <td style={td}><Badge label={r.request_type} color="#0891b2" /></td>
                    <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{r.screen}</td>
                    <td style={{ ...td, fontFamily:'monospace', fontSize:11 }}>{r.record_id}</td>
                    <td style={{ ...td, fontWeight:600, color:primary }}>{r.requester}</td>
                    <td style={td}><Badge label={r.status} color={STATUS_COLOR[r.status]??'#6b7280'} /></td>
                    <td style={td}>{r.handled_by||'—'}</td>
                    <td style={{ ...td, color:'#6b7280', maxWidth:160 }}>{r.notes||'—'}</td>
                    <td style={td}>
                      <div style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                        {r.status==='PENDING' && (
                          <button onClick={()=>updateRequest(r.id,'IN_PROGRESS')}
                            style={{ fontSize:10, padding:'2px 7px', borderRadius:4, border:`1px solid #2563eb`,
                              background:'#eff6ff', color:'#2563eb', cursor:'pointer', fontWeight:600, whiteSpace:'nowrap' }}>
                            Start
                          </button>
                        )}
                        {r.status==='IN_PROGRESS' && (<>
                          <button onClick={()=>updateRequest(r.id,'COMPLETED')}
                            style={{ fontSize:10, padding:'2px 7px', borderRadius:4, border:`1px solid #16a34a`,
                              background:'#f0fdf4', color:'#16a34a', cursor:'pointer', fontWeight:600 }}>✓</button>
                          <button onClick={()=>updateRequest(r.id,'REJECTED')}
                            style={{ fontSize:10, padding:'2px 7px', borderRadius:4, border:`1px solid #dc2626`,
                              background:'#fef2f2', color:'#dc2626', cursor:'pointer', fontWeight:600 }}>✕</button>
                        </>)}
                        {(r.status==='COMPLETED'||r.status==='REJECTED') && (
                          <button onClick={()=>updateRequest(r.id,'PENDING')}
                            style={{ fontSize:10, padding:'2px 7px', borderRadius:4, border:`1px solid #d1d5db`,
                              background:'#f9fafb', color:'#6b7280', cursor:'pointer', fontWeight:600 }}>Reopen</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── COMPLIANCE SCORE TAB ── */}
      {tab === 'compliance' && (
        <div>
          {/* Overall Score */}
          <div style={{ background: overallScore>=80?'#f0fdf4':overallScore>=60?'#fffbeb':'#fef2f2',
            border:`1px solid ${overallScore>=80?'#bbf7d0':overallScore>=60?'#fde68a':'#fecaca'}`,
            borderRadius:12, padding:'20px 24px', marginBottom:20, display:'flex', alignItems:'center', gap:20 }}>
            <div style={{ textAlign:'center' }}>
              <div style={{ fontSize:48, fontWeight:900, color: overallScore>=80?'#16a34a':overallScore>=60?'#d97706':'#dc2626', lineHeight:1 }}>
                {overallScore}
              </div>
              <div style={{ fontSize:13, fontWeight:700, color:'#374151' }}>/ 100</div>
            </div>
            <div>
              <div style={{ fontSize:18, fontWeight:800, color:'#1e293b' }}>
                {overallScore>=80?'Good Compliance':overallScore>=60?'Moderate Compliance':'Needs Improvement'}
              </div>
              <div style={{ fontSize:12, color:'#6b7280', marginTop:4 }}>
                DPDP Act 2023 Compliance Assessment — {new Date().toLocaleDateString('en-GB', { day:'2-digit', month:'long', year:'numeric' })}
              </div>
              <div style={{ fontSize:11, color:'#9ca3af', marginTop:2 }}>
                Target: 90+ for Full Compliance · Next review due annually
              </div>
            </div>
          </div>

          {/* Category breakdown */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:20 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#374151', marginBottom:16 }}>Category Breakdown</div>
            {complianceItems.map(item => (
              <div key={item.label} style={{ marginBottom:16 }}>
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:4, alignItems:'flex-start' }}>
                  <div>
                    <span style={{ fontSize:12, color:'#374151', fontWeight:600 }}>{item.label}</span>
                    <div style={{ fontSize:10, color:'#9ca3af', marginTop:2 }}>{item.status}</div>
                  </div>
                  <span style={{ fontSize:14, fontWeight:800, color:item.color, flexShrink:0, marginLeft:12 }}>{item.score}%</span>
                </div>
                <div style={{ height:6, background:'#f3f4f6', borderRadius:4, overflow:'hidden' }}>
                  <div style={{ height:'100%', background:item.color, width:`${item.score}%`,
                    borderRadius:4, transition:'width .4s' }} />
                </div>
              </div>
            ))}
          </div>

          {/* Recommendations */}
          <div style={{ background:'#fffbeb', border:'1px solid #fde68a', borderRadius:10, padding:20, marginTop:16 }}>
            <div style={{ fontWeight:700, fontSize:13, color:'#92400e', marginBottom:12 }}>⚠️ Recommended Actions</div>
            {recommendations.map((r, i) => (
              <div key={i} style={{ display:'flex', gap:10, marginBottom:10, alignItems:'flex-start',
                padding:'8px 12px', borderRadius:6,
                background: r.priority==='HIGH' ? '#fef2f2' : r.priority==='MEDIUM' ? '#fffbeb' : '#f0fdf4',
                border: `1px solid ${r.priority==='HIGH' ? '#fecaca' : r.priority==='MEDIUM' ? '#fde68a' : '#bbf7d0'}` }}>
                <span style={{ fontSize:14, flexShrink:0 }}>{r.icon}</span>
                <div>
                  <span style={{ fontSize:10, fontWeight:700, letterSpacing:'.05em',
                    color: r.priority==='HIGH' ? '#dc2626' : r.priority==='MEDIUM' ? '#d97706' : '#16a34a' }}>
                    {r.priority}
                  </span>
                  <div style={{ fontSize:12, color:'#374151', marginTop:2 }}>{r.text}</div>
                </div>
              </div>
            ))}
            {recommendations.length === 0 && (
              <div style={{ fontSize:12, color:'#16a34a', fontWeight:600 }}>
                ✓ All recommended actions completed — excellent DPDP compliance!
              </div>
            )}
          </div>
        </div>
      )}
    </>)}
    </div>
  )
}