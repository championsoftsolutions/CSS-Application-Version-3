import { useState, useEffect, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import { getPlugins, installPlugin, uninstallPlugin, execPlugin, getAppList } from '../../api'
import { PageHeader, Card, Table, Btn, Badge, Modal, Field } from '../../components/ui'

interface Plugin {
  id: string
  name: string
  title?: string
  description?: string
  type?: string
  installed?: boolean
  status?: 'Running' | 'Installed' | 'Not Installed'
}
interface App { lable: string; schema: string; dbtype?: string }

// Convenience suggestions for the webtel plugin (free text — works for any plugin).
const ACTION_HINTS = [
  'EINVOICE.GENIRN', 'EINVOICE.DOWNLOAD', 'EINVOICE.CANCEL',
  'EINVOICE.GENEWAYBYIRN', 'EWAY.GENERATE', 'EWAY.DOWNLOAD',
]
const SAMPLE_PARAM = JSON.stringify(
  { id: 123, gstin: '33AAACW3775F036', header: 'einv_hdr_view', details: 'einv_dtl_view' },
  null, 2,
)

export default function Plugins() {
  const [plugins, setPlugins] = useState<Plugin[]>([])
  const [apps, setApps]       = useState<App[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy]       = useState<string | null>(null)
  const [search, setSearch]   = useState('')

  // ── Run / Test modal state ──────────────────────────────────────────────────
  const [runFor, setRunFor]     = useState<Plugin | null>(null)
  const [runApp, setRunApp]     = useState('')
  const [runAction, setRunAction] = useState('')
  const [runParam, setRunParam] = useState(SAMPLE_PARAM)
  const [running, setRunning]   = useState(false)
  const [result, setResult]     = useState<string>('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getPlugins()
      const data = res?.data?.data ?? res?.data ?? []
      setPlugins(Array.isArray(data) ? data : [])
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e?.message || 'Failed to load plugins')
      setPlugins([])
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => { getAppList().then(({ data }) => setApps(data.apps || [])).catch(() => {}) }, [])

  const toggleInstall = useCallback(async (p: Plugin) => {
    setBusy(p.id)
    try {
      const res = p.installed ? await uninstallPlugin(p.id) : await installPlugin(p.id)
      const out = res?.data
      if (out && out.status === false) toast.error(out.message || 'Action failed')
      else toast.success(p.installed ? `Uninstalled ${p.name || p.id}` : `Installed ${p.name || p.id}`)
      await load()
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e?.message || 'Action failed')
    } finally { setBusy(null) }
  }, [load])

  const openRun = (p: Plugin) => {
    setRunFor(p)
    setRunApp(apps[0]?.lable || '')
    setRunAction('')
    setRunParam(SAMPLE_PARAM)
    setResult('')
  }
  const closeRun = () => { if (!running) setRunFor(null) }

  const doRun = useCallback(async () => {
    if (!runFor) return
    if (!runApp)    { toast.error('Select an application'); return }
    if (!runAction.trim()) { toast.error('Enter an action'); return }
    let param: any = {}
    if (runParam.trim()) {
      try { param = JSON.parse(runParam) }
      catch { toast.error('Param is not valid JSON'); return }
    }
    setRunning(true); setResult('')
    try {
      const res = await execPlugin(runApp, runFor.id, runAction.trim(), param)
      setResult(JSON.stringify(res.data, null, 2))
      if (res.data?.status === false) toast.error(res.data.message || 'Action returned an error')
      else toast.success('Action executed')
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Request failed'
      setResult(JSON.stringify(e?.response?.data ?? { status: false, message: msg }, null, 2))
      toast.error(msg)
    } finally { setRunning(false) }
  }, [runFor, runApp, runAction, runParam])

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return plugins
    return plugins.filter(p =>
      [p.name, p.title, p.type, p.description, p.id].some(v => String(v || '').toLowerCase().includes(q)))
  }, [plugins, search])

  const statusColor = (p: Plugin) => p.status === 'Running' ? 'green' : (p.installed ? 'amber' : 'red')

  const cols = [
    { key: 'name',  label: 'Name',  render: (_: any, r: Plugin) => <b>{r.name || r.id}</b> },
    { key: 'title', label: 'Title', render: (_: any, r: Plugin) => r.title || '—' },
    { key: 'type',  label: 'Type',  render: (_: any, r: Plugin) =>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{r.type || '—'}</span> },
    { key: 'description', label: 'Description', render: (_: any, r: Plugin) => r.description || '—' },
    { key: 'status', label: 'Status', render: (_: any, r: Plugin) =>
        <Badge color={statusColor(r)}>{r.status || (r.installed ? 'Installed' : 'Not Installed')}</Badge> },
    { key: 'action', label: 'Action', render: (_: any, r: Plugin) => (
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn variant={r.installed ? 'danger' : 'primary'} size="sm"
               loading={busy === r.id} onClick={() => toggleInstall(r)}>
            {r.installed ? 'Uninstall' : 'Install'}
          </Btn>
          <Btn variant="ghost" size="sm" disabled={!r.installed} onClick={() => openRun(r)}
               title={r.installed ? 'Run a plugin action' : 'Install the plugin first'}>
            Run
          </Btn>
        </div>
      ) },
  ]

  const inp: React.CSSProperties = {
    width: '100%', padding: '9px 12px', borderRadius: 'var(--radius)',
    border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)',
    fontSize: 13, outline: 'none', boxSizing: 'border-box',
  }

  return (
    <div>
      <PageHeader
        title="Plugins"
        subtitle="Server plugins are discovered from Server/plugins/. Only installed plugins are loaded and can run."
        action={<Btn variant="ghost" size="sm" onClick={load} loading={loading}>↻ Refresh</Btn>}
      />

      <div style={{ marginBottom: 16, maxWidth: 360 }}>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search plugins…" style={inp} />
      </div>

      <Card>
        <Table cols={cols} rows={loading ? [] : rows}
               empty={loading ? 'Loading…' : 'No plugins found in Server/plugins/.'} />
      </Card>

      <Modal open={!!runFor} onClose={closeRun} title={`Run — ${runFor?.title || runFor?.name || ''}`} width={620}>
        <Field label="Application">
          <select value={runApp} onChange={e => setRunApp(e.target.value)} style={inp}>
            <option value="">— select app —</option>
            {apps.map(a => <option key={a.lable} value={a.lable}>{a.lable}</option>)}
          </select>
        </Field>

        <Field label="Action">
          <input list="plugin-actions" value={runAction} onChange={e => setRunAction(e.target.value)}
                 placeholder="EINVOICE.GENIRN" style={{ ...inp, fontFamily: 'var(--font-mono)' }} />
          <datalist id="plugin-actions">{ACTION_HINTS.map(a => <option key={a} value={a} />)}</datalist>
        </Field>

        <Field label="Param (JSON)">
          <textarea value={runParam} onChange={e => setRunParam(e.target.value)} rows={8}
                    spellCheck={false}
                    style={{ ...inp, fontFamily: 'var(--font-mono)', fontSize: 12.5, lineHeight: 1.5, resize: 'vertical' }} />
        </Field>

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
          <Btn variant="ghost" size="sm" onClick={closeRun} disabled={running}>Close</Btn>
          <Btn variant="success" size="sm" onClick={doRun} loading={running}>Run action</Btn>
        </div>

        {result && (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 6 }}>RESPONSE</div>
            <pre style={{
              margin: 0, padding: 12, borderRadius: 'var(--radius)',
              background: 'var(--bg3)', border: '1px solid var(--border)',
              color: 'var(--text)', fontSize: 12, lineHeight: 1.5,
              maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            }}>{result}</pre>
          </div>
        )}
      </Modal>
    </div>
  )
}