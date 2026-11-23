import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { createApplication, linkDatabase, deleteApplication, renameApplication } from '../../api'
import { Btn, Field, Modal, PageHeader, Card, Badge } from '../../components/ui'
import api from '../../api/client'

interface App { lable: string; server: string; service: string; user: string; status: string; dbtype?: string; schema?: string }
interface AppForm {
  lable: string; server: string; service: string; port: string
  user: string; password: string; newUser: string; NewPassword: string
  dbtype: string
}
const empty: AppForm = { lable: '', server: 'localhost', service: 'postgres', port: '5432', user: 'postgres', password: '', newUser: '', NewPassword: '', dbtype: 'postgres' }
interface LinkForm { lable: string; server: string; port: string; service: string; user: string; password: string; schema: string; schemaPassword: string; dbtype: string }
const emptyLink: LinkForm = { lable: '', server: 'localhost', port: '5432', service: 'postgres', user: 'postgres', password: '', schema: '', schemaPassword: '', dbtype: 'postgres' }

const DB_META: Record<string, { icon: string; label: string; color: string; border: string }> = {
  postgres: { icon: '🐘', label: 'PostgreSQL',         color: '#1d4ed8', border: '#bfdbfe' },
  oracle:   { icon: '🔶', label: 'Oracle',             color: '#b45309', border: '#fde68a' },
  mssql:    { icon: '🪟', label: 'SQL Server',         color: '#0f766e', border: '#99f6e4' },
  mysql:    { icon: '🐬', label: 'MySQL / MariaDB',    color: '#be123c', border: '#fecdd3' },
}

export default function Applications() {
  const [apps, setApps]         = useState<App[]>([])
  const [activeDb, setActiveDb] = useState<string>('')
  const [open, setOpen]         = useState(false)
  const [form, setForm]         = useState<AppForm>(empty)
  const [loading, setLoading]   = useState(true)
  const [saving, setSaving]     = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkForm, setLinkForm] = useState<LinkForm>(emptyLink)
  const [linking, setLinking]   = useState(false)
  const [linkTesting, setLinkTesting] = useState(false)
  const [linkSteps, setLinkSteps]     = useState<{ name: string; ok: boolean; message: string }[]>([])
  const [linkTestedKey, setLinkTestedKey] = useState('')
  const [maxApps, setMaxApps]   = useState<number>(0)
  const [testing, setTesting]   = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null)
  const [testPassed, setTestPassed] = useState(false)

  const [deleteOpen, setDeleteOpen]   = useState(false)
  const [deleteApp, setDeleteApp]     = useState<App | null>(null)
  const [deleteCreds, setDeleteCreds] = useState({ user: 'postgres', password: '' })
  const [deleting, setDeleting]       = useState(false)
  const [deleteSteps, setDeleteSteps] = useState<string[]>([])

  const [renameOpen, setRenameOpen]   = useState(false)
  const [renameApp, setRenameApp]     = useState<App | null>(null)
  const [newLable, setNewLable]       = useState('')
  const [renaming, setRenaming]       = useState(false)

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/api/v3/app/apps')
      const list: App[] = data.apps || []
      setApps(list)
      const max = parseInt(data.licData?.noOfApplications || '0', 10)
      setMaxApps(max)
      // Auto-select first db type
      if (list.length > 0 && !activeDb) setActiveDb(list[0].dbtype || 'postgres')
    } catch { toast.error('Failed to load applications') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { load() }, [load])

  // Compute groups
  const dbGroups: Record<string, App[]> = {}
  apps.forEach(a => { const k = a.dbtype||'postgres'; (dbGroups[k]=dbGroups[k]||[]).push(a) })
  const dbtypes = Object.keys(dbGroups)
  const currentDb = activeDb && dbGroups[activeDb] ? activeDb : dbtypes[0] || 'postgres'
  const visibleApps = dbGroups[currentDb] || []

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renameApp || !newLable.trim()) return
    setRenaming(true)
    try {
      const { data } = await renameApplication(renameApp.lable, newLable.trim())
      toast.success(data.message)
      setRenameOpen(false); setRenameApp(null); setNewLable(''); load()
    } catch (err: any) { toast.error(err.response?.data?.message || 'Rename failed') }
    finally { setRenaming(false) }
  }
  const set     = (k: keyof AppForm)  => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }))
    setTestPassed(false)
    setTestResult(null)
  }
  const setLink = (k: keyof LinkForm) => (e: React.ChangeEvent<HTMLInputElement>) => setLinkForm(f => ({ ...f, [k]: e.target.value }))

  const handleTestConnection = async () => {
    setTesting(true); setTestResult(null)
    try {
      const { data } = await api.post('/api/v3/app/testconnection', {
        server: form.server, service: form.service, port: form.port,
        user: form.user, password: form.password, dbtype: form.dbtype
      })
      setTestResult({ ok: data.success, msg: data.message })
      setTestPassed(data.success)
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Test failed'
      setTestResult({ ok: false, msg })
      setTestPassed(false)
    } finally { setTesting(false) }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true)
    try {
      await createApplication(form)
      toast.success(`Application "${form.lable}" created!`)
      setForm(empty); setOpen(false); setTestResult(null); setTestPassed(false); load()
    } catch (err: any) { toast.error(err.response?.data?.message || 'Failed to create application') }
    finally { setSaving(false) }
  }

  // Link is allowed only after a successful test of the CURRENT connection details (any edit invalidates it)
  const linkKey = JSON.stringify([linkForm.dbtype, linkForm.server, linkForm.port, linkForm.service, linkForm.user, linkForm.password, linkForm.schema, linkForm.schemaPassword])
  const linkTested = linkTestedKey === linkKey

  const handleLinkTest = async () => {
    setLinkTesting(true); setLinkSteps([]); setLinkTestedKey('')
    try {
      const r = await api.post('/api/v3/app/linkdb/test', linkForm)
      setLinkSteps(r.data.steps || [])
      if (r.data.success) setLinkTestedKey(linkKey)
    } catch (err: any) {
      setLinkSteps([{ name: 'Test', ok: false, message: err.response?.data?.message || err.message }])
    } finally { setLinkTesting(false) }
  }

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!linkTested) return toast.error('Run Test Connection first')
    setLinking(true)
    try {
      await linkDatabase(linkForm)
      toast.success(`Linked schema "${linkForm.schema}" as "${linkForm.lable}"`)
      setLinkForm(emptyLink); setLinkSteps([]); setLinkTestedKey(''); setLinkOpen(false); load()
    } catch (err: any) { toast.error(err.response?.data?.message || 'Failed to link database') }
    finally { setLinking(false) }
  }

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!deleteApp) return
    setDeleting(true); setDeleteSteps([])
    try {
      const { data } = await deleteApplication(deleteApp.lable, deleteCreds.user, deleteCreds.password)
      setDeleteSteps(data.steps || [])
      toast.success(data.message)
      setTimeout(() => { setDeleteOpen(false); setDeleteApp(null); setDeleteCreds({ user: 'postgres', password: '' }); setDeleteSteps([]); load() }, 1500)
    } catch (err: any) {
      const d = err.response?.data
      setDeleteSteps(d?.steps || [])
      toast.error(d?.message || err.message || 'Delete failed')
    } finally { setDeleting(false) }
  }

  const colors = ['#1d4ed8','#ca0c45','#0f766e','#b45309','#be123c','#1e40af']

  return (
    <div className="animate-in">
      <PageHeader
        title="Applications"
        subtitle="All registered database schemas from databases.json"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn variant="ghost" onClick={() => { setLinkForm(f => ({ ...f, dbtype: currentDb })); setLinkOpen(true) }} disabled={maxApps > 0 && apps.length >= maxApps}>⛓ Link Existing DB</Btn>
            <Btn onClick={() => { setForm(f => ({ ...f, dbtype: currentDb })); setOpen(true) }} disabled={maxApps > 0 && apps.length >= maxApps}>+ New Application</Btn>
          </div>
        }
      />

      <Card style={{ marginBottom: 24, padding: '20px 24px' }}>
        <div style={{ display: 'flex', gap: 32 }}>
          {[
            { label: 'Applications', val: loading ? '—' : maxApps > 0 ? `${apps.length} / ${maxApps}` : String(apps.length), color: maxApps > 0 && apps.length >= maxApps ? '#dc2626' : 'var(--accent)' },
            // one tile per database engine: how many applications use it
            ...Object.entries(apps.reduce((m: Record<string, number>, a: any) => {
              const t = (a.dbtype || 'postgres').toUpperCase(); m[t] = (m[t] || 0) + 1; return m
            }, {})).map(([t, n]) => ({ label: t, val: loading ? '—' : String(n), color: 'var(--success)' })),
          ].map(s => (
            <div key={s.label}>
              <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{s.label}</div>
              <div style={{ fontSize: 20, fontFamily: 'var(--font-head)', fontWeight: 700, color: s.color, marginTop: 2 }}>{s.val}</div>
            </div>
          ))}
        </div>
      </Card>

      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px', color: 'var(--text3)' }}>Loading...</div>
      ) : apps.length === 0 ? (
        <Card><div style={{ padding: '60px', textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>⬡</div>
          <div style={{ color: 'var(--text2)', fontSize: 16 }}>No applications yet</div>
          <Btn style={{ marginTop: 20 }} onClick={() => setOpen(true)}>+ New Application</Btn>
        </div></Card>
      ) : (
        <div>
          {/* ── Horizontal DB type tabs ── */}
          <div style={{ display: 'flex', gap: 0, borderBottom: '2px solid var(--border)', marginBottom: 20 }}>
            {dbtypes.map(dt => {
              const meta = DB_META[dt] || { icon: '🗄', label: dt.toUpperCase(), color: '#374151', border: '#e5e7eb' }
              const active = dt === currentDb
              return (
                <button key={dt} onClick={() => setActiveDb(dt)}
                  style={{
                    padding: '10px 20px', cursor: 'pointer', border: 'none',
                    borderBottom: active ? `3px solid ${meta.color}` : '3px solid transparent',
                    background: 'transparent', marginBottom: -2,
                    fontWeight: 700, fontSize: 13,
                    color: active ? meta.color : 'var(--text3)',
                    transition: 'all .15s',
                    display: 'flex', alignItems: 'center', gap: 6,
                  }}>
                  <span style={{ fontSize: 16 }}>{meta.icon}</span>
                  {meta.label}
                  <span style={{
                    fontSize: 11, background: active ? meta.color + '18' : 'var(--bg3)',
                    color: active ? meta.color : 'var(--text3)',
                    borderRadius: 20, padding: '1px 8px', marginLeft: 2,
                  }}>
                    {dbGroups[dt].length}
                  </span>
                </button>
              )
            })}
          </div>

          {/* ── App cards for active tab ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px,1fr))', gap: 16 }}>
            {visibleApps.map((app, i) => {
              const meta = DB_META[currentDb] || { icon: '🗄', label: currentDb, color: '#374151', border: '#e5e7eb' }
              return (
                <Card key={app.lable} style={{ padding: '20px 24px', borderTop: `3px solid ${meta.color}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                    <div style={{ width: 42, height: 42, borderRadius: 9, flexShrink: 0, background: colors[i % colors.length], display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-head)', fontWeight: 800, fontSize: 17, color: '#fff' }}>
                      {app.lable[0].toUpperCase()}
                    </div>
                    <div>
                      <div style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 15 }}>{app.lable}</div>
                      <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', marginTop: 2 }}>schema: {app.user}</div>
                    </div>
                    <div style={{ marginLeft: 'auto' }}><Badge color="green">{app.status}</Badge></div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                    {[app.server, app.service].map(t => (
                      <span key={t} style={{ padding: '3px 8px', borderRadius: 4, background: 'var(--bg3)', border: '1px solid var(--border)', fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{t}</span>
                    ))}
                    <span style={{ padding: '3px 8px', borderRadius: 4, background: meta.border, fontSize: 11, fontFamily: 'var(--font-mono)', color: meta.color, fontWeight: 600 }}>
                      {meta.icon} {meta.label}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Btn variant="ghost" size="sm"
                      onClick={() => { setRenameApp(app); setNewLable(app.lable); setRenameOpen(true) }}
                      style={{ flex: 1, justifyContent: 'center' }}>✏ Rename</Btn>
                    <Btn variant="danger" size="sm"
                      onClick={() => { setDeleteApp(app); setDeleteCreds({ user: currentDb==='oracle'?'system':currentDb==='mssql'?'sa':'postgres', password: '' }); setDeleteSteps([]); setDeleteOpen(true) }}
                      style={{ flex: 1, justifyContent: 'center' }}>🗑 Delete</Btn>
                  </div>
                </Card>
              )
            })}
          </div>
        </div>
      )}

      {/* Create Modal */}
      <Modal open={open} onClose={() => setOpen(false)} title="Create Application" width={520}>
        <form onSubmit={handleCreate}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Application Label"><input value={form.lable} onChange={set('lable')} placeholder="e.g. Account" required /></Field>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="DB Type">
                <select value={form.dbtype} onChange={e => setForm(f => ({ ...f, dbtype: e.target.value }))}
                  style={{ width:'100%', padding:'8px 12px', borderRadius:8, border:'1px solid var(--border)', fontSize:13, background:'var(--bg)', color:'var(--text)' }}>
                  <option value="postgres">🐘 PostgreSQL</option>
                  <option value="oracle">🔶 Oracle</option>
                  <option value="mssql">🪟 SQL Server (MSSQL)</option>
                  <option value="mysql">🐬 MySQL / MariaDB</option>
                </select>
              </Field>
            </div>
            <Field label="Server Host"><input value={form.server} onChange={set('server')} placeholder="localhost" required /></Field>
            <Field label="Port"><input value={form.port} onChange={set('port')} placeholder={form.dbtype==='oracle'?'1521':form.dbtype==='mssql'?'1433':form.dbtype==='mysql'?'3306':'5432'} required /></Field>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label={form.dbtype==='oracle' ? 'Service Name / SID' : 'Database Name'}>
                <input value={form.service} onChange={set('service')} placeholder={form.dbtype==='oracle'?'xe':form.dbtype==='mssql'?'master':form.dbtype==='mysql'?'mysql':'postgres'} required />
              </Field>
            </div>
          </div>
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0 16px', paddingTop: 16 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Superuser Credentials</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
              <Field label="Username"><input value={form.user} onChange={set('user')} placeholder={form.dbtype==='oracle'?'system':form.dbtype==='mssql'?'sa':'postgres'} required /></Field>
              <Field label="Password"><input type="password" value={form.password} onChange={set('password')} placeholder="••••••••" required /></Field>
            </div>
          </div>
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0 16px', paddingTop: 16 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>New App Role</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
              <Field label="Role / Schema Name"><input value={form.newUser} onChange={set('newUser')} placeholder="accountweb" required /></Field>
              <Field label="Role Password"><input type="password" value={form.NewPassword} onChange={set('NewPassword')} placeholder="••••••••" required /></Field>
            </div>
          </div>
          {/* Test Connection Result */}
          {testResult && (
            <div style={{
              padding: '10px 14px', borderRadius: 8, marginBottom: 12,
              background: testResult.ok ? '#f0fdf4' : '#fef2f2',
              border: `1px solid ${testResult.ok ? '#86efac' : '#fca5a5'}`,
              color: testResult.ok ? '#15803d' : '#b91c1c',
              fontSize: 13, display: 'flex', alignItems: 'center', gap: 8,
            }}>
              <span style={{ fontSize: 16 }}>{testResult.ok ? '✅' : '❌'}</span>
              {testResult.msg}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <Btn variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Btn>
            <Btn
              variant="ghost"
              type="button"
              loading={testing}
              onClick={handleTestConnection}
              style={{ borderColor: testing ? undefined : testPassed ? '#86efac' : 'var(--border)', color: testPassed ? '#15803d' : undefined }}
            >
              {testPassed ? '✅ Connected' : '🔌 Test Connection'}
            </Btn>
            <Btn type="submit" loading={saving} disabled={!testPassed}>Create Application</Btn>
          </div>
        </form>
      </Modal>

      {/* Link Modal */}
      <Modal open={linkOpen} onClose={() => setLinkOpen(false)} title="Link Existing Database / Schema" width={520}>
        <form onSubmit={handleLink}>
          <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 14, lineHeight: 1.5 }}>
            Point a new application at a schema that already exists. Your existing tables are left untouched; CSS system tables are created only if missing.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            <div style={{ gridColumn: '1 / -1' }}><Field label="Application Label"><input value={linkForm.lable} onChange={setLink('lable')} placeholder="e.g. Garment" required /></Field></div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="DB Type">
                <select value={linkForm.dbtype} onChange={e => setLinkForm(f => ({ ...f, dbtype: e.target.value }))}
                  style={{ width:'100%', padding:'8px 12px', borderRadius:8, border:'1px solid var(--border)', fontSize:13, background:'var(--bg)', color:'var(--text)' }}>
                  <option value="postgres">🐘 PostgreSQL</option>
                  <option value="oracle">🔶 Oracle</option>
                  <option value="mssql">🪟 SQL Server (MSSQL)</option>
                  <option value="mysql">🐬 MySQL / MariaDB</option>
                </select>
              </Field>
            </div>
            <Field label="Server Host"><input value={linkForm.server} onChange={setLink('server')} placeholder="localhost" required /></Field>
            <Field label="Port"><input value={linkForm.port} onChange={setLink('port')} placeholder={linkForm.dbtype==='oracle'?'1521':linkForm.dbtype==='mssql'?'1433':linkForm.dbtype==='mysql'?'3306':'5432'} required /></Field>
            <div style={{ gridColumn: '1 / -1' }}><Field label="Database Name"><input value={linkForm.service} onChange={setLink('service')} placeholder="postgres" required /></Field></div>
            <div style={{ gridColumn: '1 / -1' }}><Field label="Existing Schema"><input value={linkForm.schema} onChange={setLink('schema')} placeholder="pggarment" required /></Field></div>
          </div>
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0 16px', paddingTop: 16 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Superuser Credentials</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
              <Field label="Username"><input value={linkForm.user} onChange={setLink('user')} placeholder="postgres" required /></Field>
              <Field label="Password"><input type="password" value={linkForm.password} onChange={setLink('password')} placeholder="••••••••" required /></Field>
            </div>
          </div>
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0 16px', paddingTop: 16 }}>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Schema Role Password</div>
            <Field label={`Password for role "${linkForm.schema || 'schema'}"`}>
              <input type="password" value={linkForm.schemaPassword} onChange={setLink('schemaPassword')} placeholder="••••••••" required />
            </Field>
          </div>
          {linkSteps.length > 0 && (
            <div style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 12, lineHeight: 1.7 }}>
              {linkSteps.map(x => (
                <div key={x.name} style={{ color: x.ok ? 'var(--success)' : 'var(--danger, #dc2626)' }}>
                  {x.ok ? '✔' : '✖'} <strong>{x.name}</strong> — {x.message}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <Btn variant="ghost" type="button" onClick={() => setLinkOpen(false)}>Cancel</Btn>
            <Btn variant="ghost" type="button" loading={linkTesting} onClick={handleLinkTest}
              disabled={!linkForm.server || !linkForm.service || !linkForm.user || !linkForm.password || !linkForm.schema}>
              {linkTested ? '✔ Tested' : 'Test Connection'}
            </Btn>
            <Btn type="submit" loading={linking} disabled={!linkTested}>Link Database</Btn>
          </div>
        </form>
      </Modal>

      {/* Rename Modal */}
      <Modal open={renameOpen} onClose={() => { if (!renaming) setRenameOpen(false) }} title={`Rename — ${renameApp?.lable}`} width={400}>
        <form onSubmit={handleRename}>
          <Field label="New Application Name">
            <input value={newLable} onChange={e => setNewLable(e.target.value)} placeholder={renameApp?.lable} required autoFocus />
          </Field>
          <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4, marginBottom: 16 }}>
            Letters, numbers, hyphens and underscores only. Webservicefiles will be renamed automatically.
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" type="button" onClick={() => setRenameOpen(false)} disabled={renaming}>Cancel</Btn>
            <Btn type="submit" loading={renaming}>✏ Rename</Btn>
          </div>
        </form>
      </Modal>

      {/* Delete Modal */}
      <Modal open={deleteOpen} onClose={() => { if (!deleting) { setDeleteOpen(false); setDeleteSteps([]) } }} title={`Delete Application — ${deleteApp?.lable}`} width={480}>
        <form onSubmit={handleDelete}>
          <div style={{ background: 'rgba(239,68,68,.08)', border: '1px solid rgba(239,68,68,.3)', borderRadius: 8, padding: '12px 16px', marginBottom: 18 }}>
            <div style={{ fontWeight: 700, color: '#dc2626', marginBottom: 6 }}>⚠ This action is irreversible</div>
            <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.7 }}>
              {deleteApp?.dbtype === 'oracle' ? (<>
                <div>🗄 Drop Oracle user <b>{deleteApp?.user?.toUpperCase()}</b> CASCADE</div>
                <div>📁 Delete <b>{deleteApp?.lable}.cssjs</b> &amp; <b>{deleteApp?.lable}_appprops.json</b></div>
              </>) : deleteApp?.dbtype === 'mssql' ? (<>
                <div>🗄 Drop MSSQL schema &amp; user <b>{deleteApp?.user}</b></div>
                <div>📁 Delete <b>{deleteApp?.lable}.cssjs</b> &amp; <b>{deleteApp?.lable}_appprops.json</b></div>
              </>) : (<>
                <div>🗄 Drop schema <b>{deleteApp?.user}</b> CASCADE (all tables + data)</div>
                <div>👤 Drop role <b>{deleteApp?.user}</b></div>
                <div>📁 Delete <b>{deleteApp?.lable}.cssjs</b> &amp; <b>{deleteApp?.lable}_appprops.json</b></div>
              </>)}
              <div>📋 Remove from <b>databases.json</b></div>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            <Field label="Superuser">
              <input value={deleteCreds.user} onChange={e => setDeleteCreds(d => ({ ...d, user: e.target.value }))} placeholder="postgres" required />
            </Field>
            <Field label="Superuser Password">
              <input type="password" value={deleteCreds.password} onChange={e => setDeleteCreds(d => ({ ...d, password: e.target.value }))} placeholder="••••••••" required />
            </Field>
          </div>
          {deleteSteps.length > 0 && (
            <div style={{ marginTop: 12, background: 'var(--bg3)', borderRadius: 6, padding: '10px 14px', fontSize: 12, fontFamily: 'var(--font-mono)', lineHeight: 1.8, color: 'var(--text2)' }}>
              {deleteSteps.map((s, i) => <div key={i}>✓ {s}</div>)}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
            <Btn variant="ghost" type="button" onClick={() => { setDeleteOpen(false); setDeleteSteps([]) }} disabled={deleting}>Cancel</Btn>
            <Btn variant="danger" type="submit" loading={deleting}>🗑 Delete Permanently</Btn>
          </div>
        </form>
      </Modal>
    </div>
  )
}