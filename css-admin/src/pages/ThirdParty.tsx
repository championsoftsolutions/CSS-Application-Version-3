import { useState, useEffect, useCallback } from 'react'
import api from '../api/client'
import toast from 'react-hot-toast'

// ── Client-wise PDF download (browser-side, no extra lib needed) ─────────────
function downloadClientPdf(client: OAuthClient, endpoints: ApiEndpoint[], serverBase: string) {
  const clientEndpoints = endpoints.filter(e => e.client_id === client.id)
  const now = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })

  const methodColor: Record<string, string> = {
    GET: '#16a34a', POST: '#2563eb', PUT: '#d97706', DELETE: '#dc2626', PATCH: '#7c3aed',
  }
  const opColor: Record<string, string> = {
    select: '#0369a1', insert: '#15803d', update: '#b45309', delete: '#dc2626',
  }

  const endpointRows = clientEndpoints.length === 0
    ? `<tr><td colspan="3" style="text-align:center;color:#9ca3af;padding:20px">No endpoints registered for this client</td></tr>`
    : clientEndpoints.map(ep => `
      <tr>
        <td><span style="background:${methodColor[ep.method] ?? '#6b7280'}22;color:${methodColor[ep.method] ?? '#6b7280'};
            font-weight:700;font-size:11px;padding:2px 8px;border-radius:4px;font-family:monospace">${ep.method}</span></td>
        <td style="font-family:monospace;font-size:12px">/api/ngtp/ext${ep.path}</td>
        <td>${ep.name}${ep.description ? `<br/><span style="color:#6b7280;font-size:11px">${ep.description}</span>` : ''}</td>
      </tr>
    `).join('')

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<title>CSS Third Party API — ${client.name}</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:Arial,sans-serif;font-size:13px;color:#111827;background:#fff;padding:30px}
  .header{background:#0747BD;color:#fff;padding:24px 28px;border-radius:8px;margin-bottom:24px}
  .header h1{font-size:22px;font-weight:800;margin-bottom:4px}
  .header p{font-size:12px;opacity:.8}
  .section{margin-bottom:24px}
  .section-title{font-size:14px;font-weight:700;color:#0747BD;border-bottom:2px solid #e8f0fe;
    padding-bottom:6px;margin-bottom:14px}
  .cred-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}
  .cred-box{background:#f4f6fa;border:1px solid #e5e7eb;border-radius:6px;padding:12px}
  .cred-label{font-size:10px;font-weight:700;color:#6b7280;text-transform:uppercase;
    letter-spacing:.5px;margin-bottom:4px}
  .cred-val{font-family:monospace;font-size:12px;word-break:break-all;color:#111827}
  .info-box{background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:12px;
    font-size:12px;color:#1e40af;margin-bottom:12px}
  .code-block{background:#1e293b;color:#e2e8f0;font-family:monospace;font-size:11px;
    padding:14px;border-radius:6px;white-space:pre;overflow:auto;line-height:1.6;margin-top:6px}
  .comment{color:#94a3b8}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th{background:#0747BD;color:#fff;text-align:left;padding:8px 10px;font-size:11px}
  td{padding:8px 10px;border-bottom:1px solid #e5e7eb;vertical-align:top}
  tr:nth-child(even) td{background:#f9fafb}
  .apps-list{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
  .app-badge{background:#e8f0fe;color:#0747BD;font-size:11px;font-weight:700;
    padding:2px 10px;border-radius:4px}
  .footer{margin-top:30px;padding-top:12px;border-top:1px solid #e5e7eb;
    font-size:11px;color:#9ca3af;text-align:center}
  @media print{body{padding:0}.header{border-radius:0}}
</style>
</head>
<body>
  <div class="header">
    <h1>CSS Platform V3 — Third Party API</h1>
    <p>Client: <strong>${client.name}</strong> &nbsp;·&nbsp; Generated: ${now}</p>
  </div>

  <div class="section">
    <div class="section-title">1. Client Credentials</div>
    <div class="cred-box" style="margin-bottom:12px">
      <div class="cred-label">Client ID</div>
      <div class="cred-val">${client.client_id}</div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">2. Get Access Token</div>
    <div class="info-box">
      <strong>POST</strong> ${serverBase}/api/ngtp/token &nbsp;·&nbsp; No authentication required
    </div>
    <div class="code-block"><span class="comment">// Request</span>
fetch("${serverBase}/api/ngtp/token", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_id:     "${client.client_id}",
    client_secret: "YOUR_CLIENT_SECRET",
    expires_in:    3600  <span class="comment">// optional, default 1h, max 24h</span>
  })
})

<span class="comment">// Response</span>
{
  "access_token": "eyJhbGci...",
  "token_type":   "Bearer",
  "expires_in":   3600
}</div>
  </div>

  <div class="section">
    <div class="section-title">3. Call API Endpoints</div>
    <div class="info-box">
      All endpoints require: &nbsp;<strong>Authorization: Bearer &lt;access_token&gt;</strong>
    </div>
    ${clientEndpoints.map(ep => {
      // extract :param names from path
      const pathParams = (ep.path.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) || []).map((p: string) => p.slice(1))
      // extract :param names from sql (excluding path params)
      const sqlParams  = (ep.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) || [])
        .map((p: string) => p.slice(1))
        .filter((p: string) => !pathParams.includes(p))
      const uniqueSqlParams = [...new Set(sqlParams)] as string[]
      const resolvedPath = pathParams.reduce((p: string, name: string) =>
        p.replace(`:${name}`, `{${name}}`), ep.path)

      const isPost = ['POST','PUT','PATCH'].includes(ep.method)
      const bodyJson = uniqueSqlParams.length > 0
        ? JSON.stringify(Object.fromEntries(uniqueSqlParams.map((p: string) => [p, `<${p}_value>`])), null, 2)
        : null

      return `
      <div style="margin-bottom:16px">
        <div style="font-size:12px;font-weight:700;color:#374151;margin-bottom:4px">
          <span style="background:${methodColor[ep.method] ?? '#6b7280'}22;color:${methodColor[ep.method] ?? '#6b7280'};
            font-weight:700;font-size:11px;padding:2px 8px;border-radius:4px;font-family:monospace;margin-right:8px">${ep.method}</span>
          ${ep.name}${ep.description ? ` — <span style="color:#6b7280;font-weight:400">${ep.description}</span>` : ''}
        </div>
        <div class="code-block"><span class="comment">// ${ep.name}</span>
fetch("${serverBase}/api/ngtp/ext${resolvedPath}", {${isPost ? `
  method: "${ep.method}",
  headers: {
    Authorization: \`Bearer \${access_token}\`,
    "Content-Type": "application/json"
  }${bodyJson ? `,
  body: JSON.stringify(${bodyJson})` : ''}` : `
  headers: { Authorization: \`Bearer \${access_token}\` }`}
})</div>
      </div>`
    }).join('')}
  </div>

  <div class="section">
    <div class="section-title">4. Registered Endpoints (${clientEndpoints.length})</div>
    <table>
      <thead>
        <tr>
          <th>Method</th><th>Endpoint URL</th><th>Name / Description</th>
        </tr>
      </thead>
      <tbody>${endpointRows}</tbody>
    </table>
  </div>

  <div class="section">
    <div class="section-title">5. Response Format</div>
    <div class="code-block"><span class="comment">// SELECT response</span>
{ "status": true, "rows": [ {...}, ... ], "rowCount": 5 }

<span class="comment">// INSERT / UPDATE / DELETE response</span>
{ "status": true, "rowCount": 1, "command": "UPDATE" }

<span class="comment">// Error response</span>
{ "error": "No endpoint for GET /unknown" }</div>
  </div>

  <div class="footer">
    Champion Soft Solutions · CSS Platform V3 · ${client.name} · ${now}
  </div>

  <script>window.onload = () => window.print()</script>
</body>
</html>`

  const blob = new Blob([html], { type: 'text/html' })
  const url  = URL.createObjectURL(blob)
  const win  = window.open(url, '_blank')
  if (!win) {
    // fallback: direct download
    const a = document.createElement('a')
    a.href = url
    a.download = `CSS_API_${client.name.replace(/\s+/g, '_')}.html`
    a.click()
  }
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// ── Types ────────────────────────────────────────────────────────────────────
interface OAuthClient {
  id: number
  name: string
  client_id: string
  client_secret: string
  allowed_apps: string[]
  active: boolean
  created_at: string
}

interface ApiEndpoint {
  id: number
  client_id: number
  name: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  app_name: string
  sql: string
  operation: 'select' | 'insert' | 'update' | 'delete'
  description: string
  active: boolean
  res_config?: any
}

type Tab = 'clients' | 'endpoints'

// ── Shared styles ────────────────────────────────────────────────────────────
const card: React.CSSProperties = {
  background: 'var(--bg2)', border: '1px solid var(--border)',
  borderRadius: 'var(--radius)', padding: '20px 24px', marginBottom: 16,
}
const btn = (variant: 'primary' | 'danger' | 'ghost' = 'ghost'): React.CSSProperties => ({
  padding: '6px 14px', borderRadius: 'var(--radius)', border: '1px solid',
  fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'var(--font-body)',
  borderColor: variant === 'primary' ? 'var(--accent)' : variant === 'danger' ? 'var(--danger)' : 'var(--border)',
  background:  variant === 'primary' ? 'var(--accent)' : 'transparent',
  color:       variant === 'primary' ? '#fff' : variant === 'danger' ? 'var(--danger)' : 'var(--text2)',
})
const input: React.CSSProperties = {
  width: '100%', padding: '7px 10px', borderRadius: 'var(--radius)',
  border: '1px solid var(--border)', background: 'var(--bg)',
  color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-body)',
  boxSizing: 'border-box',
}
const label: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: 'var(--text3)',
  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 4, display: 'block',
}
const methodColor: Record<string, string> = {
  GET: '#22c55e', POST: '#3b82f6', PUT: '#f59e0b', DELETE: '#ef4444',
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function copyText(text: string, label: string) {
  navigator.clipboard.writeText(text).then(() => toast.success(`${label} copied`))
}

function Badge({ method }: { method: string }) {
  return (
    <span style={{
      fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
      background: methodColor[method] + '22', color: methodColor[method],
      fontFamily: 'var(--font-mono)', letterSpacing: 1,
    }}>{method}</span>
  )
}

// ── Client Form Modal ─────────────────────────────────────────────────────────
function ClientModal({ onClose, onSave, apps }: {
  onClose: () => void
  onSave: (data: Partial<OAuthClient>) => void
  apps: string[]
}) {
  const [name, setName] = useState('')
  const [selectedApps, setSelectedApps] = useState<string[]>([])

  const toggleApp = (app: string) =>
    setSelectedApps(prev => prev.includes(app) ? prev.filter(a => a !== app) : [...prev, app])

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
    }} onClick={onClose}>
      <div style={{ ...card, minWidth: 420, maxWidth: 520, margin: 0 }} onClick={e => e.stopPropagation()}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 20 }}>New OAuth2 Client</div>

        <div style={{ marginBottom: 14 }}>
          <label style={label}>Client Name</label>
          <input style={input} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Mobile App, ERP Integration" />
        </div>

        <div style={{ marginBottom: 20 }}>
          <label style={label}>Allowed Apps</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {apps.map(app => (
              <button key={app} onClick={() => toggleApp(app)} style={{
                padding: '4px 12px', borderRadius: 'var(--radius)', fontSize: 12, cursor: 'pointer',
                border: `1px solid ${selectedApps.includes(app) ? 'var(--accent)' : 'var(--border)'}`,
                background: selectedApps.includes(app) ? 'rgba(7,71,189,.1)' : 'transparent',
                color: selectedApps.includes(app) ? 'var(--accent)' : 'var(--text2)',
                fontWeight: selectedApps.includes(app) ? 700 : 500,
              }}>{app}</button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button style={btn('ghost')} onClick={onClose}>Cancel</button>
          <button style={btn('primary')} onClick={() => {
            if (!name.trim()) { toast.error('Client name required'); return }
            onSave({ name, allowed_apps: selectedApps })
          }}>Create Client</button>
        </div>
      </div>
    </div>
  )
}

// ── Endpoint Form Modal ───────────────────────────────────────────────────────
function EndpointModal({ onClose, onSave, apps, clients, initial }: {
  onClose: () => void
  onSave: (data: Partial<ApiEndpoint>) => void
  apps: string[]
  clients: OAuthClient[]
  initial?: Partial<ApiEndpoint>
}) {
  // Default app_name from selected client's allowed_apps[0]
  const defaultAppForClient = (clientId: number) => {
    const c = clients.find(c => c.id === clientId)
    return (c?.allowed_apps?.length ? c.allowed_apps[0] : apps[0]) || ''
  }
  const initClientId = initial?.client_id ?? clients[0]?.id
  const [form, setForm] = useState<Partial<ApiEndpoint>>({
    name: '', method: 'GET', path: '',
    app_name: initial?.app_name || defaultAppForClient(initClientId!),
    sql: '', operation: 'select', description: '', active: true,
    client_id: initClientId,
    ...initial,
  })
  const set = (k: keyof ApiEndpoint, v: any) => setForm(f => ({ ...f, [k]: v }))

  // When client changes → auto-set app_name to that client's first allowed app
  const handleClientChange = (clientId: number) => {
    const appName = defaultAppForClient(clientId)
    setForm(f => ({ ...f, client_id: clientId, app_name: appName }))
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
    }} onClick={onClose}>
      <div style={{ ...card, minWidth: 560, maxWidth: 680, margin: 0, maxHeight: '90vh', overflowY: 'auto' }}
        onClick={e => e.stopPropagation()}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 20 }}>
          {initial?.id ? 'Edit Endpoint' : 'New API Endpoint'}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
          <div>
            <label style={label}>Endpoint Name</label>
            <input style={input} value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Get Orders" />
          </div>
          <div>
            <label style={label}>OAuth2 Client</label>
            <select style={input} value={form.client_id} onChange={e => handleClientChange(Number(e.target.value))}>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label style={label}>HTTP Method</label>
            <select style={input} value={form.method} onChange={e => set('method', e.target.value as any)}>
              {['GET','POST','PUT','DELETE'].map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label style={label}>Operation</label>
            <select style={input} value={form.operation} onChange={e => set('operation', e.target.value as any)}>
              <option value="select">SELECT (Read)</option>
              <option value="insert">INSERT</option>
              <option value="update">UPDATE</option>
              <option value="delete">DELETE</option>
            </select>
          </div>
          <div>
            <label style={label}>App / Database</label>
            <select style={input} value={form.app_name} onChange={e => set('app_name', e.target.value)}>
              {apps.map(a => <option key={a}>{a}</option>)}
            </select>
          </div>
          <div>
            <label style={label}>API Path</label>
            <input style={input} value={form.path} onChange={e => set('path', e.target.value)} placeholder="e.g. /orders or /orders/:id" />
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={label}>SQL Statement</label>
          <textarea style={{ ...input, fontFamily: 'var(--font-mono)', fontSize: 12, minHeight: 100, resize: 'vertical' }}
            value={form.sql} onChange={e => set('sql', e.target.value)}
            placeholder="SELECT * FROM orders WHERE status = :status&#10;Use :paramname for bind variables" />
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
            Use <code style={{ fontFamily: 'var(--font-mono)', background: 'var(--bg3)', padding: '1px 4px', borderRadius: 3 }}>:paramname</code> for bind variables from request body/query
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={label}>Response Config <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional JSON)</span></label>
          <textarea style={{ ...input, fontFamily: 'var(--font-mono)', fontSize: 11, minHeight: 80, resize: 'vertical' }}
            value={typeof form.res_config === 'object' ? JSON.stringify(form.res_config, null, 2) : (form.res_config || '')}
            onChange={e => {
              const v = e.target.value.trim()
              try { set('res_config', v ? JSON.parse(v) : null) } catch { set('res_config', v) }
            }}
            placeholder={`{\n  "wrap": "data",\n  "single": false,\n  "dateFields": ["docdate","bdate"],\n  "dateFormat": "DD-MM-YYYY",\n  "rename": { "ordmasid": "id" },\n  "omit": ["internalCol"],\n  "nest": { "field": "Items", "groupBy": "ordmasid", "childFields": ["qty","rate"] }\n}`} />
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.6 }}>
            <b>wrap</b>: rename "rows" key &nbsp;|&nbsp; <b>single</b>: return first row only &nbsp;|&nbsp;
            <b>rename</b>: {`{ old: new }`} &nbsp;|&nbsp; <b>omit</b>: remove fields &nbsp;|&nbsp;
            <b>dateFields</b> + <b>dateFormat</b>: DD-MM-YYYY / YYYY-MM-DD / DD/MM/YYYY &nbsp;|&nbsp;
            <b>nest</b>: group rows by field
          </div>
        </div>

        <div style={{ marginBottom: 20 }}>
          <label style={label}>Description (optional)</label>
          <input style={input} value={form.description} onChange={e => set('description', e.target.value)} placeholder="What this endpoint does" />
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button style={btn('ghost')} onClick={onClose}>Cancel</button>
          <button style={btn('primary')} onClick={() => {
            if (!form.name?.trim()) { toast.error('Endpoint name required'); return }
            if (!form.path?.trim()) { toast.error('Path required'); return }
            if (!form.sql?.trim())  { toast.error('SQL required'); return }
            onSave(form)
          }}>Save Endpoint</button>
        </div>
      </div>
    </div>
  )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function ThirdPartyPage() {
  const [tab, setTab] = useState<Tab>('clients')
  const [clients, setClients] = useState<OAuthClient[]>([])
  const [endpoints, setEndpoints] = useState<ApiEndpoint[]>([])
  const [apps, setApps] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [showClientModal, setShowClientModal] = useState(false)
  const [showEndpointModal, setShowEndpointModal] = useState(false)
  const [editEndpoint, setEditEndpoint] = useState<ApiEndpoint | undefined>()
  const [revealSecret, setRevealSecret] = useState<Record<number, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [cRes, eRes, aRes] = await Promise.all([
        api.get('/api/ngtp/clients'),
        api.get('/api/ngtp/endpoints'),
        api.get('/api/app-users/apps'),
      ])
      setClients(cRes.data.clients || [])
      setEndpoints(eRes.data.endpoints || [])
      setApps((aRes.data.apps || []).map((a: any) => a.lable || a.label || a.name || a))
    } catch {
      toast.error('Failed to load data')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // ── Client actions ──
  const createClient = async (data: Partial<OAuthClient>) => {
    try {
      await api.post('/api/ngtp/clients', data)
      toast.success('Client created')
      setShowClientModal(false)
      load()
    } catch { toast.error('Failed to create client') }
  }

  const toggleClient = async (c: OAuthClient) => {
    try {
      await api.patch(`/api/ngtp/clients/${c.id}`, { active: !c.active })
      load()
    } catch { toast.error('Failed to update') }
  }

  const deleteClient = async (id: number) => {
    if (!confirm('Delete this client? All its endpoints will also be removed.')) return
    try {
      await api.delete(`/api/ngtp/clients/${id}`)
      toast.success('Client deleted')
      load()
    } catch { toast.error('Failed to delete') }
  }

  const regenerateSecret = async (id: number) => {
    if (!confirm('Regenerate secret? The old secret will stop working immediately.')) return
    try {
      await api.post(`/api/ngtp/clients/${id}/regenerate-secret`)
      toast.success('Secret regenerated')
      load()
    } catch { toast.error('Failed to regenerate') }
  }

  // ── Endpoint actions ──
  const saveEndpoint = async (data: Partial<ApiEndpoint>) => {
    try {
      if (data.id) {
        await api.patch(`/api/ngtp/endpoints/${data.id}`, data)
        toast.success('Endpoint updated')
      } else {
        await api.post('/api/ngtp/endpoints', data)
        toast.success('Endpoint created')
      }
      setShowEndpointModal(false)
      setEditEndpoint(undefined)
      load()
    } catch { toast.error('Failed to save endpoint') }
  }

  const deleteEndpoint = async (id: number) => {
    if (!confirm('Delete this endpoint?')) return
    try {
      await api.delete(`/api/ngtp/endpoints/${id}`)
      toast.success('Deleted')
      load()
    } catch { toast.error('Failed to delete') }
  }

  const toggleEndpoint = async (e: ApiEndpoint) => {
    try {
      await api.patch(`/api/ngtp/endpoints/${e.id}`, { active: !e.active })
      load()
    } catch { toast.error('Failed to update') }
  }

  // ── Render ──
  return (
    <div style={{ maxWidth: 900 }}>
      {/* Header */}
      <div style={{ marginBottom: 28 }}>
        <div style={{ fontSize: 22, fontWeight: 800, fontFamily: 'var(--font-head)', marginBottom: 4 }}>
          Third Party API
        </div>
        <div style={{ fontSize: 13, color: 'var(--text3)' }}>
          OAuth2 clients and API endpoints for external integrations
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 24, borderBottom: '1px solid var(--border)', paddingBottom: 0 }}>
        {(['clients', 'endpoints'] as Tab[]).map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '8px 20px', border: 'none', background: 'transparent', cursor: 'pointer',
            fontSize: 13, fontWeight: tab === t ? 700 : 500,
            color: tab === t ? 'var(--accent)' : 'var(--text2)',
            borderBottom: tab === t ? '2px solid var(--accent)' : '2px solid transparent',
            fontFamily: 'var(--font-body)', textTransform: 'capitalize',
          }}>{t === 'clients' ? '🔐 OAuth2 Clients' : '⚡ API Endpoints'}</button>
        ))}
      </div>

      {loading ? (
        <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading...</div>
      ) : tab === 'clients' ? (
        // ── Clients Tab ──
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
            <button style={btn('primary')} onClick={() => setShowClientModal(true)}>+ New Client</button>
          </div>

          {clients.length === 0 ? (
            <div style={{ ...card, textAlign: 'center', color: 'var(--text3)', padding: 40 }}>
              No OAuth2 clients yet. Create one to get started.
            </div>
          ) : clients.map(c => (
            <div key={c.id} style={{ ...card, opacity: c.active ? 1 : 0.6 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
                <div>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{c.name}</span>
                  {!c.active && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--danger)', background: 'var(--danger)1a', padding: '2px 7px', borderRadius: 4 }}>Inactive</span>}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button style={{ ...btn(), color: 'var(--accent)', borderColor: 'var(--accent)' }}
                    onClick={() => downloadClientPdf(c, endpoints, window.location.origin)}>
                    📄 API Docs
                  </button>
                  <button style={btn()} onClick={() => toggleClient(c)}>{c.active ? 'Disable' : 'Enable'}</button>
                  <button style={btn()} onClick={() => regenerateSecret(c.id)}>↻ Secret</button>
                  <button style={btn('danger')} onClick={() => deleteClient(c.id)}>Delete</button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                {/* Client ID */}
                <div style={{ background: 'var(--bg3)', borderRadius: 6, padding: '8px 12px' }}>
                  <div style={{ ...label, marginBottom: 2 }}>Client ID</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.client_id}</code>
                    <button style={{ ...btn(), padding: '2px 8px', fontSize: 11 }} onClick={() => copyText(c.client_id, 'Client ID')}>Copy</button>
                  </div>
                </div>
                {/* Client Secret */}
                <div style={{ background: 'var(--bg3)', borderRadius: 6, padding: '8px 12px' }}>
                  <div style={{ ...label, marginBottom: 2 }}>Client Secret</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {revealSecret[c.id] ? c.client_secret : '••••••••••••••••'}
                    </code>
                    <button style={{ ...btn(), padding: '2px 8px', fontSize: 11 }}
                      onClick={() => setRevealSecret(r => ({ ...r, [c.id]: !r[c.id] }))}>
                      {revealSecret[c.id] ? 'Hide' : 'Show'}
                    </button>
                    <button style={{ ...btn(), padding: '2px 8px', fontSize: 11 }} onClick={() => copyText(c.client_secret, 'Secret')}>Copy</button>
                  </div>
                </div>
              </div>

              {c.allowed_apps?.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>Apps:</span>
                  {c.allowed_apps.map(a => (
                    <span key={a} style={{ fontSize: 11, background: 'rgba(7,71,189,.1)', color: 'var(--accent)', padding: '2px 8px', borderRadius: 4, fontWeight: 600 }}>{a}</span>
                  ))}
                </div>
              )}

              {/* Token endpoint hint */}
              <div style={{ marginTop: 12, padding: '8px 12px', background: 'var(--bg3)', borderRadius: 6, fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>
                POST /api/ngtp/token {'{'} client_id, client_secret {'}'}
              </div>
            </div>
          ))}
        </>
      ) : (
        // ── Endpoints Tab ──
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
            <button style={btn('primary')} onClick={() => { setEditEndpoint(undefined); setShowEndpointModal(true) }}>+ New Endpoint</button>
          </div>

          {endpoints.length === 0 ? (
            <div style={{ ...card, textAlign: 'center', color: 'var(--text3)', padding: 40 }}>
              No endpoints defined yet.
            </div>
          ) : endpoints.map(e => (
            <div key={e.id} style={{ ...card, opacity: e.active ? 1 : 0.6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Badge method={e.method} />
                  <code style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600 }}>/api/ext{e.path}</code>
                  <span style={{ fontSize: 13, color: 'var(--text2)' }}>{e.name}</span>
                  {!e.active && <span style={{ fontSize: 11, color: 'var(--danger)' }}>Inactive</span>}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button style={btn()} onClick={() => { setEditEndpoint(e); setShowEndpointModal(true) }}>Edit</button>
                  <button style={btn()} onClick={() => toggleEndpoint(e)}>{e.active ? 'Disable' : 'Enable'}</button>
                  <button style={btn('danger')} onClick={() => deleteEndpoint(e.id)}>Delete</button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--text3)', marginBottom: 6 }}>
                <span>App: <strong style={{ color: 'var(--text2)' }}>{e.app_name}</strong></span>
                <span>Op: <strong style={{ color: 'var(--text2)' }}>{e.operation.toUpperCase()}</strong></span>
                <span>Client: <strong style={{ color: 'var(--text2)' }}>{clients.find(c => c.id === e.client_id)?.name || e.client_id}</strong></span>
              </div>

              {e.description && <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 8 }}>{e.description}</div>}

              <code style={{
                display: 'block', fontFamily: 'var(--font-mono)', fontSize: 11,
                background: 'var(--bg3)', padding: '8px 12px', borderRadius: 6,
                whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: 'var(--text2)',
              }}>{e.sql}</code>
            </div>
          ))}
        </>
      )}

      {/* Modals */}
      {showClientModal && (
        <ClientModal apps={apps} onClose={() => setShowClientModal(false)} onSave={createClient} />
      )}
      {showEndpointModal && (
        <EndpointModal
          apps={apps} clients={clients}
          initial={editEndpoint}
          onClose={() => { setShowEndpointModal(false); setEditEndpoint(undefined) }}
          onSave={saveEndpoint}
        />
      )}
    </div>
  )
}