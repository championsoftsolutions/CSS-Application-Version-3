import React, { useEffect, useState, useCallback, useContext } from 'react'
import MonacoEditor from '@monaco-editor/react'
import { ThemeContext } from '../App'
import api from '../api/client'
import { Card } from '../components/ui'

// ── Default script template ──────────────────────────────────────────────────
const DEFAULT_SCRIPT = `// Scheduler JS Script — async/await supported

// ── runQuery with named params (:name style)
const rows = await runQuery(
  'SELECT username, email FROM cssusers WHERE active = true'
)
log('Users:', rows.length)

// ── API call
const res = await api('https://api.example.com/data', 'POST', { key: 'value' })
if (!res.ok) log('API error:', res.status, res.data)

// ── Send mail
await sendMail({ to: 'admin@example.com', subject: 'Daily Report', html: '<p>Done</p>' })

// ── Notify users
await notify({ title: 'Alert', message: 'Daily task done', to_users: '*', ntype: 'info' })

// ── Refresh open app pages
refresh('Data')

return rows.length + ' rows processed'
`

// ── Types ─────────────────────────────────────────────────────────────────────
type JobType = 'query' | 'ddl' | 'api' | 'notification' | 'chat' | 'email' | 'report' | 'refresh' | 'script'

interface Schedule {
  schedule_id: number
  name: string
  app: string
  job_type: JobType
  cron_expr: string
  config: Record<string, any>
  enabled: boolean
  last_run: string | null
  last_status: string | null
  last_message: string | null
  next_run: string | null
}

interface Log {
  log_id: number
  ran_at: string
  status: string
  message: string
  duration_ms: number
}

// ── Constants ─────────────────────────────────────────────────────────────────
const JOB_TYPES: { value: JobType; label: string; icon: string; desc: string }[] = [
  { value: 'query',        label: 'SQL Query',      icon: '🔍', desc: 'Run a SELECT or DML query' },
  { value: 'ddl',          label: 'SQL DDL/Action', icon: '⚙',  desc: 'Run DDL or stored procedure' },
  { value: 'api',          label: 'API Call',       icon: '🌐', desc: 'HTTP GET/POST to any URL' },
  { value: 'notification', label: 'Notification',   icon: '🔔', desc: 'Push in-app notification' },
  { value: 'chat',         label: 'Chat Message',   icon: '💬', desc: 'Send chat via CSS Chat' },
  { value: 'email',        label: 'Email',          icon: '✉',  desc: 'Send email via Mail plugin' },
  { value: 'report',       label: 'Report',         icon: '📄', desc: 'Generate HTML/PDF/XML report' },
  { value: 'refresh',      label: 'App Refresh',    icon: '🔄', desc: 'Refresh open app pages/data' },
  { value: 'script',       label: 'JS Script',      icon: '📝', desc: 'Custom JavaScript with DB + plugin access' },
]

const CRON_PRESETS = [
  { label: 'Every 5 minutes',  value: 'every_5_minutes' },
  { label: 'Every 15 minutes', value: 'every_15_minutes' },
  { label: 'Every 30 minutes', value: 'every_30_minutes' },
  { label: 'Every 1 hour',     value: 'every_1_hours' },
  { label: 'Every 2 hours',    value: 'every_2_hours' },
  { label: 'Every 6 hours',    value: 'every_6_hours' },
  { label: 'Daily at 08:00',   value: 'daily 08:00' },
  { label: 'Daily at 18:00',   value: 'daily 18:00' },
  { label: 'Weekly Mon 09:00', value: 'weekly 1 09:00' },
  { label: 'Custom…',          value: '__custom__' },
]

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmtDate(d: string | null) {
  if (!d) return '—'
  return new Date(d).toLocaleString()
}

function statusColor(s: string | null) {
  if (s === 'success') return '#16a34a'
  if (s === 'error')   return '#dc2626'
  return '#6b7280'
}

// ── Config panel per job type ─────────────────────────────────────────────────
function ConfigPanel({ jobType, config, onChange }: {
  jobType: JobType
  config: Record<string, any>
  onChange: (c: Record<string, any>) => void
}) {
  const { theme: _theme } = useContext(ThemeContext)
  const monacoTheme = _theme === 'dark' ? 'vs-dark' : 'vs'
  const set = (k: string, v: any) => onChange({ ...config, [k]: v })
  const monacoSql = (label: string, key: string, placeholder = '') => (
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>{label}</label>
      <div style={{ height: 160, border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
        <MonacoEditor
          height="100%"
          language="sql"
          value={config[key] ?? placeholder}
          onChange={v => onChange({ ...config, [key]: v || '' })}
          options={{ minimap:{enabled:false}, fontSize:12, lineNumbers:'off', wordWrap:'on',
            scrollBeyondLastLine:false, fontFamily:"'JetBrains Mono', monospace",
            tabSize:2, automaticLayout:true }}
          theme={monacoTheme}
        />
      </div>
    </div>
  )

  const inp = (label: string, key: string, placeholder = '', type = 'text') => (
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>{label}</label>
      <input type={type} value={config[key] ?? ''} placeholder={placeholder}
        onChange={e => set(key, e.target.value)} style={inputSty} />
    </div>
  )
  const ta = (label: string, key: string, rows = 4, placeholder = '') => (
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>{label}</label>
      <textarea rows={rows} value={config[key] ?? ''} placeholder={placeholder}
        onChange={e => set(key, e.target.value)} style={{ ...inputSty, resize: 'vertical', fontFamily: 'monospace', fontSize: 12 }} />
    </div>
  )

  // ── Email address field with live validation warning ──────────────────────
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  // Common typo domains — flag these as suspicious
  const TYPO_DOMAINS = new Set([
    'gmail25.com','gmail1.com','gmai.com','gmial.com','gmaill.com','gmal.com',
    'gamil.com','gnail.com','yaho.com','yahooo.com','yahoocom','hotmai.com',
    'hotmial.com','outlok.com','outloo.com','outlookcom',
  ])
  const parseEmails = (val: string) =>
    val.split(/[,;]+/).map(s => s.trim()).filter(Boolean)

  const emailWarnings = (val: string): string[] => {
    if (!val) return []
    const warns: string[] = []
    for (const addr of parseEmails(val)) {
      if (!EMAIL_RE.test(addr)) {
        warns.push(`"${addr}" — invalid email format`)
      } else {
        const domain = addr.split('@')[1]?.toLowerCase() ?? ''
        if (TYPO_DOMAINS.has(domain)) {
          warns.push(`"${addr}" — suspicious domain (${domain}), possible typo`)
        }
      }
    }
    return warns
  }

  const emailInp = (label: string, key: string, placeholder = '') => {
    const warns = emailWarnings(config[key] ?? '')
    return (
      <div style={{ marginBottom: 10 }}>
        <label style={labelSty}>{label}</label>
        <input
          type="text"
          value={config[key] ?? ''}
          placeholder={placeholder}
          onChange={e => set(key, e.target.value)}
          style={{
            ...inputSty,
            borderColor: warns.length ? '#f59e0b' : undefined,
            boxShadow: warns.length ? '0 0 0 2px rgba(245,158,11,.15)' : undefined,
          }}
        />
        {warns.map((w, i) => (
          <div key={i} style={{
            marginTop: 4, fontSize: 11, color: '#b45309',
            display: 'flex', alignItems: 'center', gap: 4,
          }}>
            ⚠ {w}
          </div>
        ))}
      </div>
    )
  }

  if (jobType === 'query' || jobType === 'ddl')
    return <>{monacoSql('SQL', 'sql', 'SELECT * FROM ...')} </>

  if (jobType === 'api') return <>
    <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
      <div style={{ width: 90 }}>
        <label style={labelSty}>Method</label>
        <select value={config.method || 'GET'} onChange={e => set('method', e.target.value)} style={inputSty}>
          {['GET','POST','PUT','PATCH','DELETE'].map(m => <option key={m}>{m}</option>)}
        </select>
      </div>
      <div style={{ flex: 1 }}>{inp('URL', 'url', 'https://...')}</div>
    </div>
    {ta('Body (JSON)', 'body', 3, '{"key":"value"}')}
  </>

  if (jobType === 'notification') return <>
    {inp('Title', 'title', 'Scheduled Reminder')}
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>Type</label>
      <select value={config.ntype || 'info'} onChange={e => set('ntype', e.target.value)} style={inputSty}>
        {['info','warning','error','success'].map(t => <option key={t}>{t}</option>)}
      </select>
    </div>
    {inp('To Users (comma-separated, * = all)', 'to_users', '* or user1,user2')}

    {/* ── Message / Run Query ── */}
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 4, marginBottom: 10 }}>
      <label style={{ ...labelSty, marginBottom: 8 }}>Message Source</label>
      <div style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
        {(['static','query'] as const).map(v => (
          <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13,
            cursor: 'pointer', color: 'var(--text)' }}>
            <input type="radio" name="msgSource" value={v}
              checked={(config.msgSource || 'static') === v}
              onChange={() => set('msgSource', v)} />
            {v === 'static' ? 'Static message' : 'SQL Query result'}
          </label>
        ))}
      </div>
      {(config.msgSource || 'static') === 'static'
        ? ta('Message', 'message', 2, 'Your scheduled message...')
        : <>
            {ta('SQL Query', 'querySQL', 3, "SELECT 'Hello ' || username AS msg FROM cssusers LIMIT 1")}
            {ta('Message Template', 'message', 2, 'Daily total: {total_amount} — {summary}')}
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: -6, marginBottom: 10 }}>
              Use <code style={{ background: 'var(--bg2)', padding: '1px 4px', borderRadius: 3 }}>{'{colname}'}</code> placeholders to insert query result columns. Leave blank to use first column value.
            </div>
          </>
      }
    </div>

    {/* ── Link ── */}
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <label style={{ ...labelSty, marginBottom: 8 }}>Link (optional)</label>
      <div style={{ marginBottom: 10 }}>
        <label style={labelSty}>Link Type</label>
        <select value={config.linktype || ''} onChange={e => set('linktype', e.target.value)} style={inputSty}>
          <option value="">— None —</option>
          <option value="Form">Form</option>
          <option value="Report">Report</option>
          <option value="URL">URL</option>
          <option value="Image">Image</option>
        </select>
      </div>

      {(config.linktype === 'Form' || config.linktype === 'Report') && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
          <div>
            <label style={labelSty}>{config.linktype} Name <span style={{ color: 'var(--text3)', fontWeight: 400 }}>(link column)</span></label>
            <input value={config.link || ''} onChange={e => set('link', e.target.value)}
              placeholder={config.linktype === 'Form' ? 'stmas' : 'salesReport'} style={inputSty} />
          </div>
          <div>
            <label style={labelSty}>Params JSON <span style={{ color: 'var(--text3)', fontWeight: 400 }}>(linkvalue column)</span></label>
            <input value={config.linkvalue || ''} onChange={e => set('linkvalue', e.target.value)}
              placeholder={'{"recid": 10000000025647}'} style={inputSty} />
          </div>
        </div>
      )}

      {config.linktype === 'URL' && (
        inp('URL (url column)', 'url', 'https://example.com or /forms/ordm/123')
      )}

      {config.linktype === 'Image' && (
        inp('Image Path (imgpath column)', 'imgpath', 'data/Garment/images/banner.png')
      )}
    </div>
  </>

  if (jobType === 'chat') return <>
    {inp('Sender username', 'sender', 'scheduler')}
    {ta('Message', 'message', 2)}
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>Send To</label>
      <select value={config.chatTarget || 'general'}
        onChange={e => onChange({ ...config, chatTarget: e.target.value, toUser: '', roomId: 0 })}
        style={inputSty}>
        <option value="general">General room (all users)</option>
        <option value="direct">Direct message (specific user)</option>
        <option value="room">Specific room ID</option>
      </select>
    </div>
    {config.chatTarget === 'direct' && inp('To Username', 'toUser', 'username')}
    {config.chatTarget === 'room'   && inp('To Username (Room)', 'toUser', 'username')}
  </>

  if (jobType === 'email') return <>
    {/* Message source toggle */}
    <div style={{ marginBottom: 12 }}>
      <label style={{ ...labelSty, marginBottom: 8 }}>Email Source</label>
      <div style={{ display: 'flex', gap: 12 }}>
        {(['static','query'] as const).map(v => (
          <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 6,
            fontSize: 13, cursor: 'pointer', color: 'var(--text)' }}>
            <input type="radio" name="emailSource" value={v}
              checked={(config.msgSource || 'static') === v}
              onChange={() => set('msgSource', v)} />
            {v === 'static' ? 'Static fields' : 'SQL Query'}
          </label>
        ))}
      </div>
    </div>

    {(config.msgSource || 'static') === 'query' && <>
      {monacoSql('SQL Query', 'querySQL', "SELECT to_email AS to, subject, html_body AS html FROM email_queue WHERE sent=false")}
      {/* Each Record toggle — default false = use first row only */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div onClick={() => set('eachRecord', !config.eachRecord)} style={{
          width: 36, height: 20, borderRadius: 10, cursor: 'pointer', flexShrink: 0,
          background: config.eachRecord ? 'var(--accent)' : 'var(--border)', position: 'relative', transition: 'background .2s',
        }}>
          <div style={{ position: 'absolute', top: 2, left: config.eachRecord ? 18 : 2,
            width: 16, height: 16, borderRadius: '50%', background: '#fff',
            transition: 'left .2s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
        </div>
        <div>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Send per record</span>
          <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 8 }}>
            {config.eachRecord ? 'One email per row' : 'Single email — first row only (default)'}
          </span>
        </div>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12, lineHeight: 1.6 }}>
        Columns: <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>to</code>{' '}
        <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>cc</code>{' '}
        <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>subject</code>{' '}
        <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>html</code>{' '}
        <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>text</code>{' '}
        · Use <code style={{ background:'var(--bg2)', padding:'1px 4px', borderRadius:3 }}>{'{colname}'}</code> placeholders below.
      </div>
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginBottom: 8,
        fontSize: 11, fontWeight: 600, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
        Template Overrides (optional — use {'{'} colname {'}'} placeholders)
      </div>
    </>}

    {emailInp('To', 'to', (config.msgSource === 'query') ? '{to} or fixed: a@example.com' : 'a@example.com, b@example.com')}
    {emailInp('CC', 'cc', (config.msgSource === 'query') ? '{cc} or fixed address' : 'optional')}
    {inp('Subject', 'subject', (config.msgSource === 'query') ? '{subject} or fixed subject' : 'Email subject')}
    {ta('HTML Body', 'html', 4, (config.msgSource === 'query')
      ? '<p>Dear {name}, your order {order_no} is ready.</p>'
      : '<p>Your email body...</p>')}
    {ta('Plain Text Body', 'text', 2, (config.msgSource === 'query') ? '{text}' : '')}
  </>

  if (jobType === 'report') return <>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
      <div>
        {inp('Report Name (rname)', 'reportName', 'ordrep')}
      </div>
      <div>
        <label style={labelSty}>Format</label>
        <select value={config.format || 'HTML'} onChange={e => set('format', e.target.value)} style={inputSty}>
          {[
            { value: 'HTML', label: 'HTML — styled table in email body' },
            { value: 'PDF',  label: 'PDF — via Report Server (attached)' },
            { value: 'XML',  label: 'XML — data export (attached)' },
            { value: 'CSV',  label: 'CSV — spreadsheet (attached)' },
          ].map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </div>
    </div>

    {/* Report SQL params */}
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>SQL Params (JSON object)</label>
      <textarea rows={3} value={config.params ? JSON.stringify(config.params, null, 2) : ''}
        onChange={e => { try { set('params', JSON.parse(e.target.value || '{}')) } catch {} }}
        placeholder={'{ "sdate": "2026-01-01", "edate": "2026-12-31" }'}
        style={{ ...inputSty, fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }} />
    </div>

    {/* Email section */}
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <label style={{ ...labelSty, marginBottom: 8 }}>Send Email (optional)</label>
      {emailInp('To', 'emailTo', 'report@example.com, b@example.com')}
      {emailInp('CC', 'emailCc', 'optional')}
      {inp('Subject', 'emailSubject', 'Report: Order Entry - ' + new Date().toLocaleDateString())}

      {/* HTML report — inline or attach */}
      {(config.format === 'HTML' || !config.format) && (
        <div style={{ marginBottom: 10 }}>
          <label style={labelSty}>HTML Report</label>
          <div style={{ display: 'flex', gap: 12 }}>
            {(['inline','attach'] as const).map(v => (
              <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 6,
                fontSize: 13, cursor: 'pointer', color: 'var(--text)' }}>
                <input type="radio" name="htmlMode" value={v}
                  checked={(config.htmlMode || 'inline') === v}
                  onChange={() => set('htmlMode', v)} />
                {v === 'inline' ? 'Inline in mail body' : 'Attach as .html file'}
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Custom HTML body */}
      <div style={{ marginBottom: 10 }}>
        <label style={labelSty}>Custom HTML Body <span style={{ color: 'var(--text3)', fontWeight: 400 }}>(optional — shown above report table)</span></label>
        <textarea rows={3} value={config.emailHtml || ''}
          onChange={e => set('emailHtml', e.target.value)}
          placeholder="<p>Dear Team,</p><p>Please find the report below.</p>"
          style={{ ...inputSty, fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }} />
      </div>

      {/* Plain text body */}
      <div style={{ marginBottom: 6 }}>
        <label style={labelSty}>Plain Text Body <span style={{ color: 'var(--text3)', fontWeight: 400 }}>(fallback for non-HTML clients)</span></label>
        <textarea rows={2} value={config.emailText || ''}
          onChange={e => set('emailText', e.target.value)}
          placeholder="Please find the report attached."
          style={{ ...inputSty, fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }} />
      </div>
    </div>
  </>

  if (jobType === 'script') return <>
    {/* ── Monaco Editor header ── */}
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '5px 10px', background: 'var(--bg3)', border: '1px solid var(--border)',
      borderBottom: 'none', borderRadius: '6px 6px 0 0' }}>
      <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text3)',
        textTransform: 'uppercase', letterSpacing: '0.05em' }}>JavaScript Script</span>
      <span style={{ fontSize: 10, color: '#9ca3af' }}>async/await supported · use log() to capture output</span>
    </div>

    {/* ── Monaco Editor ── */}
    <div style={{ height: 360, border: '1px solid var(--border)', borderRadius: '0 0 6px 6px',
      overflow: 'hidden', marginBottom: 10 }}>
      <MonacoEditor
        height="100%"
        language="javascript"
        value={config.script ?? DEFAULT_SCRIPT}
        onChange={v => set('script', v || '')}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: 'on',
          wordWrap: 'on',
          scrollBeyondLastLine: false,
          fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
          tabSize: 2,
          automaticLayout: true,
          theme: 'vs',
        }}
        theme="vs"
      />
    </div>

    {/* ── Builtin reference ── */}
    <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 6,
      padding: '10px 12px', fontSize: 11, color: 'var(--text3)', lineHeight: 2 }}>
      <div style={{ fontWeight: 700, marginBottom: 4, color: 'var(--text)', fontSize: 12 }}>Available builtins</div>
      {[
        ['runQuery(sql, params?)',  '→ rows[]',      '#2563eb'],
        ['runDDL(sql, params?)',    '→ { rowCount }','#2563eb'],
        ['api(url, method?, body?, headers?)', '→ { status, ok, data }', '#0891b2'],
        ['plugin(id, action, param?)', '→ result',  '#7c3aed'],
        ['sendMail({ to, subject, html, cc })', '→ result', '#059669'],
        ['notify({ title, message, to_users, ntype, linktype, link, linkvalue })', '→ { sent }', '#d97706'],
        ['refresh("Page" | "Data", formName?)', '',  '#dc2626'],
        ['log(...args)', '→ captured in logs',       '#6b7280'],
        ['resolveTpl(template, row, allRows)', '→ string', '#6b7280'],
        ['attachmentUrl(formName, recid, filename, expiresIn?)', '→ share URL', '#0891b2'],
      ].map(([sig, ret, col]) => (
        <div key={sig} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <code style={{ color: col, fontFamily: 'monospace', fontSize: 11 }}>{sig}</code>
          {ret && <span style={{ color: 'var(--text3)', fontSize: 10 }}>{ret}</span>}
        </div>
      ))}
    </div>
  </>

  if (jobType === 'refresh') return <>
    <div style={{ marginBottom: 10 }}>
      <label style={labelSty}>Refresh Target</label>
      <select value={config.target || 'Page'} onChange={e => set('target', e.target.value)} style={inputSty}>
        <option value="Page">Page (full reload)</option>
        <option value="Data">Data (reload current form data)</option>
      </select>
    </div>
    {inp('Form name (optional — leave blank for all)', 'form', 'ordm')}
  </>

  return null
}

// ── Styles ────────────────────────────────────────────────────────────────────
const labelSty: React.CSSProperties = { display: 'block', fontSize: 11, fontWeight: 600,
  color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4 }
const inputSty: React.CSSProperties = { width: '100%', boxSizing: 'border-box',
  padding: '7px 10px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--bg)', color: 'var(--text)', fontSize: 13, outline: 'none' }
const btnBase: React.CSSProperties = { padding: '7px 16px', borderRadius: 6, border: 'none',
  cursor: 'pointer', fontSize: 12, fontWeight: 600, letterSpacing: '.02em' }

// ── Main component ────────────────────────────────────────────────────────────
export default function SchedulerPage() {
  const { theme } = useContext(ThemeContext)
  const monacoTheme = theme === 'dark' ? 'vs-dark' : 'vs'
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [loading, setLoading]     = useState(true)
  const [apps, setApps]           = useState<string[]>([])
  const [showForm, setShowForm]   = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const toggleCollapse = (appName: string) =>
    setCollapsed(prev => ({ ...prev, [appName]: !prev[appName] }))
  const [editing, setEditing]     = useState<Schedule | null>(null)
  const [logs, setLogs]           = useState<Log[]>([])
  const [logsFor, setLogsFor]     = useState<number | null>(null)
  const [logsOpen, setLogsOpen]   = useState(false)
  const [runResult, setRunResult] = useState<{ id: number; msg: string; ok: boolean } | null>(null)
  const [running, setRunning]     = useState<number | null>(null)  // schedule_id currently running

  // Form state
  const [fName,     setFName]     = useState('')
  const [fApp,      setFApp]      = useState('')
  const [fJobType,  setFJobType]  = useState<JobType>('query')
  const [fCron,     setFCron]     = useState('every_5_minutes')
  const [fCronCustom, setFCronCustom] = useState('')
  const [fConfig,   setFConfig]   = useState<Record<string, any>>({})
  const [fEnabled,  setFEnabled]  = useState(true)

  // ── Load ─────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const aRes = await api.get('/api/v3/app/apps').catch(() => ({ data: { apps: [] } }))
      const appList2 = (aRes.data?.apps || []).map((a: any) => a.lable || a.name || String(a))
      // Fetch schedules per-app so server creates tables in correct schema
      const allSchedules: Schedule[] = []
      await Promise.all(appList2.map(async (a: string) => {
        try {
          const r = await api.get(`/api/scheduler?app=${encodeURIComponent(a)}`)
          allSchedules.push(...(r.data.data || []))
        } catch (_) {}
      }))
      setSchedules(allSchedules)
      const appList = (aRes.data?.apps || []).map((a: any) => a.lable || a.name || String(a))
      setApps(appList)
      if (appList.length) setFApp(prev => prev || appList[0])
    } catch (e) { console.error(e) }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // ── Form helpers ──────────────────────────────────────────────────────────
  const resetForm = () => {
    setEditing(null); setFName(''); setFJobType('query')
    setFCron('every_5_minutes'); setFCronCustom(''); setFConfig({}); setFEnabled(true)
  }

  const openEdit = (s: Schedule) => {
    setEditing(s); setFName(s.name); setFApp(s.app)
    setFJobType(s.job_type as JobType)
    const isPreset = CRON_PRESETS.some(p => p.value === s.cron_expr && p.value !== '__custom__')
    setFCron(isPreset ? s.cron_expr : '__custom__')
    setFCronCustom(isPreset ? '' : s.cron_expr)
    setFConfig(s.config || {}); setFEnabled(s.enabled)
    setShowForm(true); window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const openNew = () => { resetForm(); setShowForm(true) }

  const effectiveCron = fCron === '__custom__' ? fCronCustom : fCron

  const save = async () => {
    if (!fName || !fApp || !effectiveCron) return alert('Name, App and Schedule are required')
    const body = { name: fName, app: fApp, job_type: fJobType,
      cron_expr: effectiveCron, config: fConfig, enabled: fEnabled }
    try {
      if (editing) await api.put(`/api/scheduler/${editing.schedule_id}`, body)
      else          await api.post('/api/scheduler', body)
      setShowForm(false); resetForm(); load()
    } catch (e: any) { alert(e.response?.data?.message || 'Save failed') }
  }

  const del = async (id: number, name: string, app: string) => {
    if (!window.confirm(`Delete schedule "${name}"?`)) return
    await api.delete(`/api/scheduler/${id}`, { data: { app } })
    load()
  }

  const toggle = async (id: number, app: string) => {
    await api.post(`/api/scheduler/${id}/toggle`, { app })
    load()
  }

  const runNow = async (s: Schedule) => {
    setRunResult(null)
    setRunning(s.schedule_id)
    try {
      const r = await api.post(`/api/scheduler/${s.schedule_id}/run`, { app: s.app })
      setRunResult({ id: s.schedule_id, msg: r.data.message || 'Done', ok: r.data.status })
      load()  // refresh last_run / last_status
    } catch (e: any) {
      setRunResult({ id: s.schedule_id, msg: e.response?.data?.message || 'Failed', ok: false })
    } finally {
      setRunning(null)
      setTimeout(() => setRunResult(null), 6000)
    }
  }

  const showLogs = async (s: Schedule) => {
    const r = await api.get(`/api/scheduler/${s.schedule_id}/logs?app=${encodeURIComponent(s.app)}`)
    setLogs(r.data.data || []); setLogsFor(s.schedule_id); setLogsOpen(true)
  }

  // Group schedules by app
  const byApp: Record<string, Schedule[]> = {}
  for (const s of schedules) {
    if (!byApp[s.app]) byApp[s.app] = []
    byApp[s.app].push(s)
  }

  return (
    <div style={{ padding: '24px 28px', maxWidth: 1100, margin: '0 auto' }}>

      <style>{`@keyframes cssSpinSched { to { transform: rotate(360deg) } }`}</style>
      {/* ── Header ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--text)' }}>⏱ Scheduler</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text3)' }}>
            Schedule SQL queries, notifications, emails, reports and app refreshes
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={{ ...btnBase, background: 'var(--bg3)', color: 'var(--text)',
            border: '1px solid var(--border)', fontSize: 13 }}
            onClick={() => load()} title="Refresh list">↺ Refresh</button>
          <button style={{ ...btnBase, background: 'var(--accent)', color: '#fff', fontSize: 13 }}
            onClick={openNew}>+ New Schedule</button>
        </div>
      </div>

      {/* ── Create/Edit Form ── */}
      {showForm && (
        <Card style={{ marginBottom: 24, padding: 24 }}>
          <h3 style={{ margin: '0 0 20px', fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>
            {editing ? 'Edit Schedule' : 'New Schedule'}
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
            <div>
              <label style={labelSty}>Name</label>
              <input value={fName} onChange={e => setFName(e.target.value)}
                placeholder="e.g. Daily Inventory Email" style={inputSty} />
            </div>
            <div>
              <label style={labelSty}>Application</label>
              <select value={fApp} onChange={e => setFApp(e.target.value)} style={inputSty}>
                {apps.map(a => <option key={a}>{a}</option>)}
              </select>
            </div>
          </div>

          {/* Job type selector */}
          <label style={{ ...labelSty, marginBottom: 8 }}>Job Type</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 16 }}>
            {JOB_TYPES.map(jt => (
              <div key={jt.value}
                onClick={() => { setFJobType(jt.value); setFConfig({}) }}
                style={{
                  padding: '10px 12px', borderRadius: 8, cursor: 'pointer',
                  border: `2px solid ${fJobType === jt.value ? 'var(--accent)' : 'var(--border)'}`,
                  background: fJobType === jt.value ? 'rgba(7,71,189,.08)' : 'var(--bg2)',
                  transition: 'all .15s',
                }}>
                <div style={{ fontSize: 18, marginBottom: 4 }}>{jt.icon}</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{jt.label}</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>{jt.desc}</div>
              </div>
            ))}
          </div>

          {/* Schedule frequency */}
          <div style={{ display: 'grid', gridTemplateColumns: fCron === '__custom__' ? '200px 1fr' : '1fr', gap: 12, marginBottom: 16 }}>
            <div>
              <label style={labelSty}>Schedule</label>
              <select value={fCron} onChange={e => setFCron(e.target.value)} style={inputSty}>
                {CRON_PRESETS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
            {fCron === '__custom__' && (
              <div>
                <label style={labelSty}>Custom Expression</label>
                <input value={fCronCustom} onChange={e => setFCronCustom(e.target.value)}
                  placeholder="every_N_minutes | daily HH:MM | weekly D HH:MM" style={inputSty} />
              </div>
            )}
          </div>

          {/* Job-specific config */}
          <div style={{ background: 'var(--bg2)', borderRadius: 8, padding: 16, marginBottom: 16 }}>
            <label style={{ ...labelSty, marginBottom: 12 }}>
              {JOB_TYPES.find(j => j.value === fJobType)?.icon} {JOB_TYPES.find(j => j.value === fJobType)?.label} Configuration
            </label>
            <ConfigPanel jobType={fJobType} config={fConfig} onChange={setFConfig} />
          </div>

          {/* Enabled toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
            <div onClick={() => setFEnabled(v => !v)} style={{
              width: 40, height: 22, borderRadius: 11, cursor: 'pointer', transition: 'background .2s',
              background: fEnabled ? 'var(--accent)' : 'var(--border)', position: 'relative',
            }}>
              <div style={{ position: 'absolute', top: 2, left: fEnabled ? 20 : 2, width: 18, height: 18,
                borderRadius: '50%', background: '#fff', transition: 'left .2s', boxShadow: '0 1px 4px rgba(0,0,0,.2)' }} />
            </div>
            <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: 600 }}>
              {fEnabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={save} style={{ ...btnBase, background: 'var(--accent)', color: '#fff' }}>
              {editing ? 'Save Changes' : 'Create Schedule'}
            </button>
            <button onClick={() => { setShowForm(false); resetForm() }}
              style={{ ...btnBase, background: 'var(--bg2)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              Cancel
            </button>
          </div>
        </Card>
      )}

      {/* ── Schedule list ── */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: 60, color: 'var(--text3)' }}>Loading schedules…</div>
      ) : schedules.length === 0 ? (
        <Card style={{ textAlign: 'center', padding: 60 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>⏱</div>
          <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>No schedules yet</div>
          <div style={{ fontSize: 13, color: 'var(--text3)', marginBottom: 20 }}>
            Create your first schedule to automate queries, notifications, emails and more.
          </div>
          <button onClick={openNew} style={{ ...btnBase, background: 'var(--accent)', color: '#fff' }}>
            + Create First Schedule
          </button>
        </Card>
      ) : (
        Object.entries(byApp).map(([appName, appSchedules]) => (
          <div key={appName} style={{ marginBottom: 28 }}>
            <div
              onClick={() => toggleCollapse(appName)}
              style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase',
                letterSpacing: '.08em', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8,
                cursor: 'pointer', userSelect: 'none' }}>
              <span style={{ background: 'var(--accent)', color: '#fff', padding: '2px 8px', borderRadius: 10,
                fontSize: 11 }}>{appName}</span>
              <span>{appSchedules.length} schedule{appSchedules.length !== 1 ? 's' : ''}</span>
              <span style={{ marginLeft: 'auto', fontSize: 14, color: 'var(--text3)',
                transition: 'transform .2s', display: 'inline-block',
                transform: collapsed[appName] ? 'rotate(-90deg)' : 'rotate(0deg)' }}>▾</span>
            </div>

            {!collapsed[appName] && <Card style={{ padding: 0, overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: 'var(--bg3)' }}>
                    {['Name', 'Type', 'Schedule', 'Last Run', 'Next Run', 'Status', 'Actions'].map(h => (
                      <th key={h} style={{ padding: '9px 14px', fontSize: 11, fontWeight: 700,
                        color: 'var(--text3)', textAlign: 'left', textTransform: 'uppercase',
                        letterSpacing: '.04em', borderBottom: '1px solid var(--border)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {appSchedules.map((s, ri) => {
                    const jt = JOB_TYPES.find(j => j.value === s.job_type)
                    const isRunResult = runResult?.id === s.schedule_id
                    return (
                      <tr key={s.schedule_id} style={{ borderBottom: ri < appSchedules.length - 1 ? '1px solid var(--border)' : 'none',
                        opacity: s.enabled ? 1 : 0.55 }}>
                        <td style={{ padding: '10px 14px', fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                          {s.name}
                        </td>
                        <td style={{ padding: '10px 14px', fontSize: 12 }}>
                          <span style={{ background: 'var(--bg2)', border: '1px solid var(--border)',
                            padding: '2px 8px', borderRadius: 10, fontSize: 11, color: 'var(--text)' }}>
                            {jt?.icon} {jt?.label}
                          </span>
                        </td>
                        <td style={{ padding: '10px 14px', fontSize: 12, color: 'var(--text3)', fontFamily: 'monospace' }}>
                          {s.cron_expr}
                        </td>
                        <td style={{ padding: '10px 14px', fontSize: 12, color: 'var(--text3)' }}>
                          {fmtDate(s.last_run)}
                        </td>
                        <td style={{ padding: '10px 14px', fontSize: 12, color: 'var(--text3)' }}>
                          {fmtDate(s.next_run)}
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          {isRunResult ? (
                            <span style={{ fontSize: 11, fontWeight: 600, color: runResult.ok ? '#16a34a' : '#dc2626' }}>
                              {runResult.ok ? '✓' : '✗'} {runResult.msg}
                            </span>
                          ) : s.last_status ? (
                            <span style={{ fontSize: 11, fontWeight: 700, color: statusColor(s.last_status) }}>
                              {s.last_status === 'success' ? '✓' : '✗'} {s.last_status}
                            </span>
                          ) : <span style={{ fontSize: 11, color: 'var(--text3)' }}>—</span>}
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <button onClick={() => toggle(s.schedule_id, s.app)}
                              title={s.enabled ? 'Disable' : 'Enable'}
                              style={{ ...btnBase, padding: '4px 10px', fontSize: 11,
                                background: s.enabled ? '#dcfce7' : '#f3f4f6',
                                color: s.enabled ? '#16a34a' : '#6b7280', border: 'none' }}>
                              {s.enabled ? '● On' : '○ Off'}
                            </button>
                            <button
                              onClick={() => running !== s.schedule_id && runNow(s)}
                              disabled={running === s.schedule_id}
                              title={running === s.schedule_id ? 'Running…' : 'Run now'}
                              style={{ ...btnBase, padding: '4px 10px', fontSize: 11,
                                background: running === s.schedule_id ? '#fef3c7' : 'var(--bg3)',
                                color: running === s.schedule_id ? '#b45309' : 'var(--accent)',
                                cursor: running === s.schedule_id ? 'not-allowed' : 'pointer',
                                opacity: running === s.schedule_id ? 0.85 : 1,
                              }}>
                              {running === s.schedule_id ? '⏳ Running…' : '▶ Run'}
                            </button>
                            <button onClick={() => showLogs(s)} title="View logs"
                              style={{ ...btnBase, padding: '4px 10px', fontSize: 11,
                                background: 'var(--bg3)', color: 'var(--text3)' }}>📋 Logs</button>
                            <button onClick={() => openEdit(s)} title="Edit"
                              style={{ ...btnBase, padding: '4px 10px', fontSize: 11,
                                background: 'var(--bg3)', color: 'var(--text)' }}>✎ Edit</button>
                            <button onClick={() => del(s.schedule_id, s.name, s.app)} title="Delete"
                              style={{ ...btnBase, padding: '4px 10px', fontSize: 11,
                                background: 'rgba(239,68,68,.1)', color: 'var(--danger)' }}>✕</button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </Card>}
          </div>
        ))
      )}

      {/* ── Logs Modal ── */}
      {logsOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1000,
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: 'var(--bg)', borderRadius: 10, width: 640, maxHeight: '80vh',
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            boxShadow: '0 20px 60px rgba(0,0,0,.3)' }}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>📋 Run History</span>
              <button onClick={() => setLogsOpen(false)}
                style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer',
                  color: 'var(--text3)', lineHeight: 1 }}>×</button>
            </div>
            <div style={{ overflow: 'auto', flex: 1 }}>
              {logs.length === 0 ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                  No run history yet
                </div>
              ) : logs.map(l => (
                <div key={l.log_id} style={{ padding: '10px 20px', borderBottom: '1px solid var(--border)',
                  display: 'flex', gap: 14, alignItems: 'flex-start' }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: statusColor(l.status), flexShrink: 0, width: 60 }}>
                    {l.status === 'success' ? '✓ ok' : '✗ err'}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text3)', flexShrink: 0, width: 140 }}>
                    {fmtDate(l.ran_at)}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>{l.message}</span>
                  <span style={{ fontSize: 11, color: 'var(--text3)', flexShrink: 0 }}>{l.duration_ms}ms</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}