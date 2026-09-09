import { useState, useCallback } from 'react'
import api from '../api/client'
import { Btn, Field, PageHeader } from '../components/ui'
import toast from 'react-hot-toast'

// ── Types ─────────────────────────────────────────────────────────────────────
interface OldAppForm {
  dbtype: string; connectString: string; user: string; password: string
}
interface ScreenOption { caption: string; name: string }
interface ViewOption   { rname: string; rcaption: string }
interface AppOption    { lable: string; user: string; dbtype?: string }
type Tab = 'forms' | 'views'

// ── Helpers ───────────────────────────────────────────────────────────────────
const empty: OldAppForm = { dbtype: 'oracle', connectString: '', user: '', password: '' }

function parseCS(cs: string, dbtype: string) {
  const m = cs.trim().match(/^([^:\\/]+):?(\d+)?[\\/:](.+)$/)
  return { server: m ? m[1] : cs, port: m?.[2] || (dbtype === 'oracle' ? '1521' : '5432'), service: m ? m[3] : cs }
}

const badge = (color: string, text: string) => (
  <span style={{ fontSize: 10, padding: '1px 7px', borderRadius: 99, fontWeight: 700, background: `${color}18`, color, border: `1px solid ${color}33` }}>{text}</span>
)


// ── PreviewDoc — shows all field props, expandable ───────────────────────────
function FieldProp({ label, value }: { label: string; value: any }) {
  if (value === undefined || value === null || value === '' || value === 'none' || (Array.isArray(value) && !value.length)) return null
  const display = typeof value === 'boolean' ? (value ? '✓ true' : '✗ false')
    : typeof value === 'object' ? JSON.stringify(value).slice(0, 120)
    : String(value)
  return (
    <div style={{ display: 'flex', gap: 6, padding: '1px 0', fontSize: 10 }}>
      <span style={{ color: 'var(--text3)', fontFamily: 'var(--font-mono)', minWidth: 80, flexShrink: 0 }}>{label}</span>
      <span style={{ color: 'var(--text)', wordBreak: 'break-all' as const }}>{display}</span>
    </div>
  )
}

function FieldRow({ f, fi, full }: { f: any; fi: number; full?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const mc = f.modeOfEntry==='Select'?{bg:'#dbeafe',c:'#1d4ed8'}:f.modeOfEntry==='Fill'?{bg:'#fef9c3',c:'#854d0e'}:f.modeOfEntry==='Switch'?{bg:'#fce7f3',c:'#9d174d'}:{bg:'#f3f4f6',c:'#374151'}
  const hasExtra = !!(f.expression || f.exprMode !== 'none' || f.validation?.length || f.fillSource || f.sql?.sql || f.listValue || f.isReference || f.autoSelect || f.validateExpr)
  return (
    <>
      <tr style={{ borderBottom: expanded ? 'none' : '1px solid var(--border)', background: fi%2===0?'var(--bg)':'var(--bg2)', cursor: hasExtra ? 'pointer' : 'default' }}
        onClick={() => hasExtra && setExpanded(e => !e)}>
        <td style={{ padding: '4px 6px', color: 'var(--text3)', width: 24, textAlign: 'right', fontSize: 10 }}>{fi+1}</td>
        <td style={{ padding: '4px 6px', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#2563eb', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {hasExtra && <span style={{ marginRight: 4, fontSize: 9, color: 'var(--text3)' }}>{expanded ? '▼' : '▶'}</span>}
          {f.name}
        </td>
        <td style={{ padding: '4px 6px', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11 }}>{f.caption}</td>
        <td style={{ padding: '4px 6px', color: 'var(--text3)', fontFamily: 'var(--font-mono)', fontSize: 10, whiteSpace: 'nowrap' }}>{f.fieldType}{f.fieldDecimal > 0 ? `.${f.fieldDecimal}` : ''}</td>
        <td style={{ padding: '4px 6px', textAlign: 'right', color: 'var(--text3)', fontSize: 10 }}>{f.fieldWidth}</td>
        <td style={{ padding: '4px 6px' }}><span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 3, background: mc.bg, color: mc.c, fontWeight: 700 }}>{f.modeOfEntry}</span></td>
        <td style={{ padding: '4px 6px' }}>
          {f.hidden && <span style={{ fontSize: 9, color: '#6b7280' }}>hidden</span>}
          {f.readonly && <span style={{ fontSize: 9, color: '#d97706', marginLeft: 2 }}>ro</span>}
          {!f.allowEmpty && <span style={{ fontSize: 9, color: '#dc2626', marginLeft: 2 }}>req</span>}
        </td>
        <td style={{ padding: '4px 6px' }}>
          {f.exprMode && f.exprMode !== 'none' && <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 3, background: '#f0f9ff', color: '#0369a1', fontWeight: 600 }}>{f.exprMode}</span>}
          {f.isCalculated && <span style={{ fontSize: 9, color: '#7c3aed', marginLeft: 2 }}>calc</span>}
          {f.isReference && <span style={{ fontSize: 9, color: '#0891b2', marginLeft: 2 }}>ref</span>}
          {f.selectMode === 'sql' && <span style={{ fontSize: 9, color: '#2563eb', marginLeft: 2 }}>sql</span>}
          {f.selectMode === 'list' && f.listValue && <span style={{ fontSize: 9, color: '#059669', marginLeft: 2 }}>list</span>}
          {f.fillSource && <span style={{ fontSize: 9, color: '#854d0e', marginLeft: 2 }}>fill</span>}
        </td>
      </tr>
      {expanded && (
        <tr style={{ borderBottom: '1px solid var(--border)', background: fi%2===0?'var(--bg)':'var(--bg2)' }}>
          <td colSpan={8} style={{ padding: '6px 12px 8px 30px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 20px' }}>
              <div>
                <FieldProp label="expression" value={f.expression} />
                <FieldProp label="exprMode" value={f.exprMode !== 'none' ? f.exprMode : undefined} />
                <FieldProp label="isCalculated" value={f.isCalculated || undefined} />
                <FieldProp label="autoSelect" value={f.autoSelect || undefined} />
                <FieldProp label="fillSource" value={f.fillSource} />
                <FieldProp label="fillTarget" value={f.fillTarget} />
                <FieldProp label="listValue" value={f.listValue} />
                <FieldProp label="isReference" value={f.isReference || undefined} />
              </div>
              <div>
                {f.validation?.length > 0 && (
                  <div style={{ marginBottom: 4 }}>
                    <div style={{ fontSize: 9, color: 'var(--text3)', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>validation</div>
                    {f.validation.map((v: any, vi: number) => (
                      <div key={vi} style={{ fontSize: 10, color: 'var(--text)', background: '#fef9c3', padding: '2px 6px', borderRadius: 3, marginBottom: 2, wordBreak: 'break-all' as const }}>{v.expression}</div>
                    ))}
                  </div>
                )}
                {f.sql?.sql && (
                  <div>
                    <div style={{ fontSize: 9, color: 'var(--text3)', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>sql</div>
                    <div style={{ fontSize: 10, background: '#1e1e2e', color: '#cdd6f4', padding: '4px 7px', borderRadius: 3, wordBreak: 'break-all' as const, maxHeight: 80, overflow: 'auto' }}>{f.sql.sql}</div>
                    <FieldProp label="sourceTable" value={f.sql.sourceTable} />
                    <FieldProp label="sourceField" value={f.sql.sourceField} />
                    {f.sql.params?.length > 0 && <FieldProp label="params" value={f.sql.params.join(', ')} />}
                  </div>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function PreviewDoc({ doc, full }: { doc: any; full?: boolean }) {
  const fields: any[] = doc.fields || []
  return (
    <div style={{ marginBottom: full ? 24 : 12, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
      <div style={{ background: 'var(--bg3)', padding: '7px 10px', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border)' }}>
        <span style={{ fontWeight: 800, fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{(doc.name||'').toUpperCase()}</span>
        <span style={{ fontSize: 12, fontWeight: 600 }}>{doc.caption}</span>
        <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text3)', background: 'var(--bg)', padding: '1px 6px', borderRadius: 3 }}>{doc.tableName}</span>
        <span style={{ fontSize: 9, padding: '1px 7px', borderRadius: 99, fontWeight: 700, background: doc.asGrid?'#dbeafe18':'#dcfce718', color: doc.asGrid?'#1d4ed8':'#15803d', border: `1px solid ${doc.asGrid?'#dbeafe':'#dcfce7'}` }}>{doc.asGrid?'▦ Grid':'≡ Header'}</span>
        <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>{fields.length} fields</span>
      </div>
      <div style={{ overflowX: 'auto' as const }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
          <thead><tr style={{ background: 'var(--bg2)' }}>
            {['#','Field','Caption','Type','W','Mode','Flags','Props'].map(h => (
              <th key={h} style={{ padding: '4px 6px', textAlign: 'left', fontWeight: 600, color: 'var(--text3)', borderBottom: '1px solid var(--border)', fontSize: 9, textTransform: 'uppercase' as const, whiteSpace: 'nowrap' }}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {fields.map((f: any, fi: number) => <FieldRow key={fi} f={f} fi={fi} full={full} />)}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── Component ─────────────────────────────────────────────────────────────────
export default function OldApp() {
  const [tab, setTab]               = useState<Tab>('forms')
  const [form, setForm]             = useState<OldAppForm>(empty)
  const [testing, setTesting]       = useState(false)
  const [testPassed, setTestPassed] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null)

  // Forms tab
  const [screens, setScreens]           = useState<ScreenOption[]>([])
  const [screenSearch, setScreenSearch] = useState('')
  const [loadingScreens, setLoadingScreens] = useState(false)
  const [selected, setSelected]         = useState<Set<string>>(new Set())  // multi-select
  const [previewScreen, setPreviewScreen] = useState<string>('')            // single preview
  const [preview, setPreview]           = useState<any>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [showFullPreview, setShowFullPreview] = useState(false)
  const [apps, setApps]                 = useState<AppOption[]>([])
  const [targetApp, setTargetApp]       = useState('')
  const [saving, setSaving]             = useState(false)
  const [saveResults, setSaveResults]   = useState<{name:string;caption:string;ok:boolean;msg:string}[]>([])

  // Views tab
  const [views, setViews]               = useState<ViewOption[]>([])
  const [viewSearch, setViewSearch]     = useState('')
  const [loadingViews, setLoadingViews] = useState(false)
  const [selectedView, setSelectedView] = useState<ViewOption | null>(null)
  const [viewPreview, setViewPreview]   = useState<any>(null)
  const [loadingViewPreview, setLoadingViewPreview] = useState(false)
  const [targetViewApp, setTargetViewApp] = useState('')
  const [importingView, setImportingView] = useState(false)

  const set = (k: keyof OldAppForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }))
    if (k !== 'dbtype') { setTestPassed(false); setTestResult(null); setScreens([]); setViews([]) }
  }

  const handleTest = async () => {
    setTesting(true); setTestResult(null); setScreens([]); setViews([]); setSelected(new Set())
    try {
      const { server, port, service } = parseCS(form.connectString, form.dbtype)
      const { data } = await api.post('/api/v3/app/testconnection', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password })
      setTestResult({ ok: data.success, msg: data.message })
      if (data.success) { setTestPassed(true); if (tab === 'forms') loadScreens(); else loadViews() }
    } catch (err: any) { setTestResult({ ok: false, msg: err.response?.data?.message || 'Test failed' }) }
    finally { setTesting(false) }
  }

  const loadApps = async () => {
    try { const { data } = await api.get('/api/v3/app/list'); setApps(data.apps ?? data ?? []) } catch {}
  }

  // ── Forms tab ─────────────────────────────────────────────────────────────
  const loadScreens = async () => {
    setLoadingScreens(true)
    try {
      const { server, port, service } = parseCS(form.connectString, form.dbtype)
      const { data } = await api.post('/api/v3/app/previewtstructs', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password })
      if (data.success) setScreens((data.rows ?? []).map((r: any) => { const n = r.name ?? r.NAME ?? ''; const c = r.caption ?? r.CAPTION ?? ''; return { name: n, caption: c || n } }))
      else toast.error(data.message || 'Failed to load screens')
    } catch { toast.error('Failed to load screens') }
    finally { setLoadingScreens(false) }
  }

  const loadPreview = async (name: string) => {
    if (!name) { setPreview(null); return }
    setPreviewScreen(name); setLoadingPreview(true)
    try {
      const { server, port, service } = parseCS(form.connectString, form.dbtype)
      const { data } = await api.post('/api/v3/app/previewtstructs', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password, screenName: name })
      if (data.success && data.propsJson) { setPreview(data.propsJson) }
      else if (data.success && data.propsError) { toast.error(`⚠ ${data.propsError}`); setPreview(null) }
      else if (data.success && !data.propsJson) { toast.error(`No propsJson for ${name}`); setPreview(null) }
      else { toast.error(data.message || 'Preview failed'); setPreview(null) }
    } catch { setPreview(null) }
    finally { setLoadingPreview(false) }
  }

  const downloadScheme = (scheme: any, filename?: string) => {
    const json = JSON.stringify(scheme, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href     = url
    a.download = `${filename || scheme.name || 'scheme'}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const toggleScreen = (name: string) => {
    setSelected(prev => { const n = new Set(prev); n.has(name) ? n.delete(name) : n.add(name); return n })
  }

  const saveSelectedScreens = async () => {
    if (!targetApp || selected.size === 0) { toast.error('Select screens and a target app'); return }
    setSaving(true); setSaveResults([])
    const { server, port, service } = parseCS(form.connectString, form.dbtype)
    const results: typeof saveResults = []
    for (const screenName of selected) {
      const scr = screens.find(s => s.name === screenName)
      try {
        // 1. Fetch propsJson
        const { data: pd } = await api.post('/api/v3/app/previewtstructs', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password, screenName })
        let scheme = pd.propsJson
        // 2. Fallback to linkoldapp if no propsJson
        if (!scheme) {
          const { data: ld } = await api.post('/api/v3/app/linkoldapp', { lable: targetApp, screenName, dbtype: form.dbtype, server, port, service, user: form.user, password: form.password, convertOnly: true })
          scheme = ld.scheme
        }
        if (!scheme) throw new Error(pd.propsError || 'No scheme')
        // 3. Save to app
        const { data: sd } = await api.post('/api/v3/app/saveschemefromprops', { lable: targetApp, scheme })
        results.push({ name: screenName, caption: scr?.caption || screenName, ok: sd.success, msg: sd.message || 'Saved' })
      } catch(e: any) {
        results.push({ name: screenName, caption: scr?.caption || screenName, ok: false, msg: e.response?.data?.message || e.message || 'Failed' })
      }
    }
    setSaveResults(results)
    const ok = results.filter(r => r.ok).length
    toast.success(`✓ ${ok}/${results.length} screens saved to "${targetApp}"`)
    setSaving(false)
  }

  // ── Views tab ─────────────────────────────────────────────────────────────
  const loadViews = async () => {
    setLoadingViews(true)
    try {
      const { server, port, service } = parseCS(form.connectString, form.dbtype)
      const { data } = await api.post('/api/v3/app/queryoldiviews', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password })
      if (data.success) setViews((data.rows ?? []).map((r: any) => ({ rname: r.rname ?? r.RNAME ?? '', rcaption: r.rcaption ?? r.RCAPTION ?? '' })))
      else toast.error(data.message || 'Failed to load views')
    } catch { toast.error('Failed to load views') }
    finally { setLoadingViews(false) }
  }

  const filteredScreens = screens.filter(s =>
    s.caption.toLowerCase().includes(screenSearch.toLowerCase()) ||
    s.name.toLowerCase().includes(screenSearch.toLowerCase())
  )
  const filteredViews = views.filter(v =>
    v.rcaption.toLowerCase().includes(viewSearch.toLowerCase()) ||
    v.rname.toLowerCase().includes(viewSearch.toLowerCase())
  )

  // ── Styles ────────────────────────────────────────────────────────────────
  const S = {
    card: { background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 12, padding: 20, marginBottom: 16 } as React.CSSProperties,
    label: { fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 12 } as React.CSSProperties,
    list: { flex: 1, overflowY: 'auto' as const, border: '1px solid var(--border)', borderRadius: 8, marginTop: 8, minHeight: 0 } as React.CSSProperties,
    row: (active: boolean, checked: boolean): React.CSSProperties => ({
      padding: '8px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10,
      borderBottom: '1px solid var(--border)', fontSize: 13,
      background: active ? '#eff6ff' : checked ? '#f0fdf4' : 'transparent',
      transition: 'background .1s',
    }),
  }

  return (
    <div style={{ padding: '20px 28px', height: '100vh', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' as const }}>
      <PageHeader title="🔗 Link Old Application" subtitle="Connect to Oracle, select screens or views, and migrate to CSS V3" />

      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 0, margin: '16px 0', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        {([['forms', '📋 Forms (TSTRUCTS)'], ['views', '📊 Views (IVIEWS)']] as [Tab,string][]).map(([t, label]) => (
          <button key={t} onClick={() => { setTab(t); if (testPassed) { if (t === 'forms') loadScreens(); else loadViews() } }}
            style={{ flex: 1, padding: '11px 0', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700,
              background: tab === t ? 'var(--accent)' : 'var(--bg2)', color: tab === t ? '#fff' : 'var(--text2)',
              borderRight: t === 'forms' ? '1px solid var(--border)' : 'none', transition: 'all .15s' }}>
            {label}
          </button>
        ))}
      </div>

      {/* Connection panel / Connected banner */}
      {!testPassed ? (
        <div style={S.card}>
          <div style={S.label}>Database Connection</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' }}>
            <div style={{ gridColumn: '1/-1' }}>
              <Field label="DB Type">
                <select value={form.dbtype} onChange={set('dbtype')} style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: 'var(--bg)', color: 'var(--text)' }}>
                  <option value="oracle">🔶 Oracle</option>
                </select>
              </Field>
            </div>
            <div style={{ gridColumn: '1/-1' }}>
              <Field label="Connect String *"><input value={form.connectString} onChange={set('connectString')} placeholder="192.168.1.10:1521/ORCL" /></Field>
            </div>
            <Field label="Username *"><input value={form.user} onChange={set('user')} placeholder="SCOTT" /></Field>
            <Field label="Password *"><input type="password" value={form.password} onChange={set('password')} placeholder="••••••••" /></Field>
          </div>
          {testResult && (
            <div style={{ marginTop: 12, padding: '9px 14px', borderRadius: 8, fontSize: 13, background: testResult.ok ? '#f0fdf4' : '#fef2f2', border: `1px solid ${testResult.ok ? '#86efac' : '#fca5a5'}`, color: testResult.ok ? '#15803d' : '#b91c1c' }}>
              {testResult.ok ? '✅' : '❌'} {testResult.msg}
            </div>
          )}
          <div style={{ marginTop: 14 }}>
            <Btn type="button" loading={testing} onClick={handleTest}>🔌 Test Connection</Btn>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 10, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}>✅</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#15803d' }}>Connected</div>
              <div style={{ fontSize: 11, color: '#4b7c61', fontFamily: 'var(--font-mono)' }}>{form.connectString} · {form.user}</div>
            </div>
          </div>
          <button onClick={() => { setTestPassed(false); setTestResult(null); setScreens([]); setViews([]); setSelected(new Set()); setPreview(null) }}
            style={{ fontSize: 12, padding: '4px 12px', borderRadius: 6, border: '1px solid #86efac', background: '#fff', color: '#15803d', cursor: 'pointer', fontWeight: 600 }}>
            🔌 Disconnect
          </button>
        </div>
      )}

      {/* ── FORMS TAB ── */}
      {tab === 'forms' && testPassed && (
        <div style={{ display: 'grid', gridTemplateColumns: '420px 1fr', gap: 16, flex: 1, minHeight: 0, overflow: 'hidden' }}>

          {/* Left: Screen list */}
          <div style={{ ...S.card, display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', boxSizing: 'border-box' as const }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div style={S.label}>Select Screens — TSTRUCTS</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {selected.size > 0 && badge('#15803d', `${selected.size} selected`)}
                <button onClick={() => setSelected(new Set(filteredScreens.map(s => s.name)))}
                  style={{ fontSize: 10, padding: '2px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', cursor: 'pointer', color: 'var(--text3)' }}>All</button>
                <button onClick={() => setSelected(new Set())}
                  style={{ fontSize: 10, padding: '2px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', cursor: 'pointer', color: 'var(--text3)' }}>None</button>
              </div>
            </div>
            <input value={screenSearch} onChange={e => setScreenSearch(e.target.value)}
              placeholder={`Search ${screens.length} screens...`}
              style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)', boxSizing: 'border-box' as const }} />
            <div style={S.list}>
              {loadingScreens ? (
                <div style={{ padding: 16, color: 'var(--text3)', fontSize: 13, textAlign: 'center' }}>⏳ Loading...</div>
              ) : filteredScreens.length === 0 ? (
                <div style={{ padding: 16, color: 'var(--text3)', fontSize: 13, textAlign: 'center' }}>No screens found</div>
              ) : filteredScreens.map(s => (
                <div key={s.name}
                  style={{ padding: '8px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid var(--border)', background: previewScreen === s.name ? '#eff6ff' : selected.has(s.name) ? '#f0fdf4' : 'transparent' }}
                  onClick={() => loadPreview(s.name)}>
                  <input type="checkbox" checked={selected.has(s.name)}
                    style={{ accentColor: '#0747bd', width: 15, height: 15, flexShrink: 0, cursor: 'pointer' }}
                    onChange={() => toggleScreen(s.name)} onClick={e => e.stopPropagation()} />
                  <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.caption || s.name}</div>
                    <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</div>
                  </div>
                  {previewScreen === s.name && <span style={{ fontSize: 10, color: 'var(--accent)', flexShrink: 0 }}>▶</span>}
                </div>
              ))}
            </div>

            {/* Save section */}
            <div style={{ marginTop: 14, padding: '12px 0 0', borderTop: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 8 }}>Save {selected.size > 0 ? `${selected.size} screen${selected.size > 1 ? 's' : ''}` : 'selected screens'} to:</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <select value={targetApp} onChange={e => setTargetApp(e.target.value)}
                  onClick={() => { if (apps.length === 0) loadApps() }}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)' }}>
                  <option value="">— Select App —</option>
                  {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype === 'oracle' ? '🔶' : '🐘'} {a.lable}</option>)}
                </select>
                <Btn loading={saving} disabled={!targetApp || selected.size === 0} onClick={saveSelectedScreens}>
                  💾 Save {selected.size > 1 ? `(${selected.size})` : ''}
                </Btn>
              </div>

              {/* Save results */}
              {saveResults.length > 0 && (
                <div style={{ marginTop: 10, maxHeight: 120, overflowY: 'auto', fontSize: 11 }}>
                  {saveResults.map((r, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0', borderBottom: '1px solid var(--border)' }}>
                      <span>{r.ok ? '✅' : '❌'}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{r.name}</span>
                      <span style={{ color: 'var(--text)' }}>{r.caption}</span>
                      <span style={{ marginLeft: 'auto', color: r.ok ? '#15803d' : '#dc2626' }}>{r.msg}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Preview */}
          <div style={{ ...S.card, display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', boxSizing: 'border-box' as const, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, flexShrink: 0 }}>
              <div style={S.label}>
                Preview {previewScreen ? `— ${screens.find(s=>s.name===previewScreen)?.caption || previewScreen}` : ''}
              </div>
              {preview && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => downloadScheme(preview, previewScreen)}
                    style={{ fontSize: 11, padding: '3px 10px', borderRadius: 5, border: '1px solid #059669', background: 'transparent', color: '#059669', cursor: 'pointer' }}>
                    ⬇ JSON
                  </button>
                  <button onClick={() => { setShowFullPreview(true); if (apps.length === 0) loadApps() }}
                    style={{ fontSize: 11, padding: '3px 10px', borderRadius: 5, border: '1px solid var(--accent)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer' }}>
                    ⛶ Full View
                  </button>
                </div>
              )}
            </div>

            {loadingPreview ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text3)' }}>⏳ Loading preview...</div>
            ) : !previewScreen ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text3)' }}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>👆</div>
                <div style={{ fontSize: 13 }}>Click a screen to preview</div>
              </div>
            ) : !preview ? (
              <div style={{ padding: 32, textAlign: 'center', fontSize: 13 }}>
                <div style={{ fontSize: 28, marginBottom: 8 }}>⚠</div>
                <div style={{ color: '#dc2626' }}>Preview unavailable</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>BLOB may be corrupt — try saving directly</div>
              </div>
            ) : (() => {
              const docs: any[] = preview?.documents ?? []
              return (
                <div style={{ flex: 1, overflowY: 'auto' as const, minHeight: 0, overflow: 'auto' }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    {badge('#0747bd', `${docs.length} DCs`)}
                    {badge('#059669', `${docs.reduce((a:number,d:any)=>a+(d.fields||[]).length,0)} fields`)}
                    {badge('#7c3aed', preview.name)}
                  </div>
                  {docs.map((doc: any, di: number) => (
                    <PreviewDoc key={di} doc={doc} />
                  ))}
                </div>
              )
            })()}
          </div>
        </div>
      )}

      {/* ── VIEWS TAB ── */}
      {tab === 'views' && testPassed && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div style={S.card}>
            <div style={S.label}>Select View — IVIEWS</div>
            <input value={viewSearch} onChange={e => setViewSearch(e.target.value)}
              placeholder={`Search ${views.length} views...`}
              style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)', boxSizing: 'border-box' as const }} />
            <div style={S.list}>
              {loadingViews ? (
                <div style={{ padding: 16, color: 'var(--text3)', textAlign: 'center' }}>⏳ Loading...</div>
              ) : filteredViews.map(v => (
                <div key={v.rname} style={S.row(selectedView?.rname === v.rname, false)}
                  onClick={async () => {
                    setSelectedView(v); setViewPreview(null); setLoadingViewPreview(true)
                    try {
                      const { server, port, service } = parseCS(form.connectString, form.dbtype)
                      const { data } = await api.post('/api/v3/app/previewoldiview', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password, rname: v.rname })
                      if (data.success) setViewPreview(data)
                    } catch {} finally { setLoadingViewPreview(false) }
                  }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.rcaption}</div>
                    <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{v.rname}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div style={S.card}>
            <div style={S.label}>View Preview {selectedView ? `— ${selectedView.rcaption}` : ''}</div>
            {loadingViewPreview ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text3)' }}>⏳ Loading...</div>
            ) : !selectedView ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text3)' }}><div style={{ fontSize: 28, marginBottom: 8 }}>👆</div>Click a view</div>
            ) : viewPreview ? (
              <div>
                {viewPreview.row?.sqldata && (
                  <pre style={{ background: '#1e1e2e', color: '#cdd6f4', padding: 10, borderRadius: 7, fontSize: 10, overflowX: 'auto', maxHeight: 120, margin: '0 0 12px' }}>{viewPreview.row.sqldata}</pre>
                )}
                {viewPreview.success && selectedView && (
                  <div style={{ marginTop: 10 }}>
                    <Field label="Save to Application">
                      <select value={targetViewApp} onChange={e => setTargetViewApp(e.target.value)}
                        onClick={() => { if (apps.length === 0) loadApps() }}
                        style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)' }}>
                        <option value="">— Select App —</option>
                        {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype==='oracle'?'🔶':'🐘'} {a.lable}</option>)}
                      </select>
                    </Field>
                    <div style={{ marginTop: 8 }}>
                      <Btn loading={importingView} disabled={!targetViewApp} onClick={async () => {
                        setImportingView(true)
                        try {
                          const { server, port, service } = parseCS(form.connectString, form.dbtype)
                          const { data } = await api.post('/api/v3/app/importoldiview', { dbtype: form.dbtype, server, port, service, user: form.user, password: form.password, rname: selectedView.rname, targetApp: targetViewApp })
                          if (data.success) toast.success(`✓ ${data.message}`)
                          else toast.error(data.message || 'Import failed')
                        } catch (e: any) { toast.error(e.response?.data?.message || 'Failed') }
                        finally { setImportingView(false) }
                      }}>📥 Import View</Btn>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* ── FULL VIEW MODAL ── */}
      {showFullPreview && preview && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(0,0,0,.6)', display: 'flex', flexDirection: 'column' }}>
          <div style={{ background: 'var(--bg)', flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: '12px 20px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 16 }}>{screens.find(s=>s.name===previewScreen)?.caption}</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{previewScreen} · {(preview.documents||[]).reduce((a:number,d:any)=>a+(d.fields||[]).length,0)} fields · {(preview.documents||[]).length} DCs</div>
              </div>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center' }}>
                <select value={targetApp} onChange={e => setTargetApp(e.target.value)}
                  onClick={() => { if (apps.length===0) loadApps() }}
                  style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border)', fontSize: 12, background: 'var(--bg)', color: 'var(--text)', minWidth: 180 }}>
                  <option value="">— Select Application —</option>
                  {apps.map(a => <option key={a.lable} value={a.lable}>{a.dbtype==='oracle'?'🔶':'🐘'} {a.lable}</option>)}
                </select>
                <button onClick={() => downloadScheme(preview, previewScreen)}
                  style={{ padding: '6px 14px', borderRadius: 7, border: '1px solid #059669', background: 'transparent', color: '#059669', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                  ⬇ Download JSON
                </button>
                <Btn loading={saving} disabled={!targetApp} onClick={async () => {
                  setSaving(true)
                  try {
                    const { data } = await api.post('/api/v3/app/saveschemefromprops', { lable: targetApp, scheme: preview })
                    if (data.success) { toast.success(`✓ ${data.message}`); setShowFullPreview(false) }
                    else toast.error(data.message || 'Save failed')
                  } catch (e: any) { toast.error(e.response?.data?.message || 'Failed') }
                  finally { setSaving(false) }
                }}>💾 Save to App</Btn>
                <Btn variant="ghost" onClick={() => setShowFullPreview(false)}>✕ Close</Btn>
              </div>
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: 20 }}>
              {(preview.documents||[]).map((doc: any, di: number) => (
                <PreviewDoc key={di} doc={doc} full />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}