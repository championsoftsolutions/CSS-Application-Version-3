import { useState, useEffect, useCallback, useRef } from 'react'
import FormDesigner from './designer'
import { useAuthStore } from '../../store/auth'
import { getForms, createForm, saveFormFull, getFormData, deleteForm, getTableNames } from '../../api'
import api from '../../api'
import toast from 'react-hot-toast'
import { convertOldSchemas } from './convertOldSchema'
 
interface Form {
  tscId: number; name: string; caption: string; layout: string
  createdby: string; createdon: string; updateby: string; updateon: string
}
interface App { lable: string }

// One entry per form in the import batch
interface ImportOldResult {
  schema:   any
  warnings: string[]
  error:    string   // duplicate-name or other blocking error
  skip:     boolean  // user toggled this form off
}

const PAGE_SIZE = 10

// New Form: suggest a 6-char form name from the caption — 3 letters of the first word + the first letter of
// the next words ("Supplier Bill Receipt" → supbr); a digit at the end when the name is taken
function suggestFormName(caption: string, taken: string[]): string {
  const words = caption.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  if (!words.length) return ''
  let base = words.length === 1 ? words[0].slice(0, 6) : (words[0].slice(0, 3) + words.slice(1).map(w => w[0]).join('')).slice(0, 6)
  if (/^[0-9]/.test(base)) base = ('f' + base).slice(0, 6)
  const used = new Set(taken.map(n => String(n).trim().toLowerCase()))
  if (!used.has(base)) return base
  for (let i = 1; i <= 9; i++) {
    const n = base.slice(0, 5) + i
    if (!used.has(n)) return n
  }
  return base
}
const nfLabel: React.CSSProperties = { display: 'block', fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 6, letterSpacing: '0.05em', textTransform: 'uppercase' }
const nfInput = (err: boolean): React.CSSProperties => ({
  width: '100%', padding: '10px 12px', borderRadius: 8, fontSize: 14, outline: 'none', boxSizing: 'border-box',
  fontFamily: "'Outfit', sans-serif", border: `1.5px solid ${err ? '#ca0c45' : '#d9dee8'}`, color: '#111', background: '#fff', transition: 'border-color .15s',
})
const nfError: React.CSSProperties = { color: '#ca0c45', fontSize: 11.5, marginTop: 5 }
const nfHint: React.CSSProperties = { fontSize: 11.5, color: '#6b7280', marginTop: 5 }
const LAYOUTS   = ['single', 'grid', 'tab', 'wizard', 'master-detail']

export default function FormsPage() {
  const { app: currentApp, user } = useAuthStore()
  const [forms, setForms]             = useState<Form[]>([])
  const [loading, setLoading]         = useState(false)
  const [search, setSearch]           = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage]               = useState(1)
  const [checked, setChecked]         = useState<Set<number>>(new Set())

  // New Form modal
  const [modalOpen, setModalOpen]   = useState(false)
  const [formName, setFormName]     = useState('')
  const [formCaption, setFormCaption] = useState('')
  const [formLayout, setFormLayout] = useState('single')
  const [formTemplate, setFormTemplate] = useState<'header' | 'grid'>('header')
  const [nameTouched, setNameTouched] = useState(false)   // the developer typed the name → stop suggesting
  const [saving, setSaving]         = useState(false)
  const [nameError, setNameError]   = useState('')
  const [captionError, setCaptionError] = useState('')

  // Designer
  const [designerOpen, setDesignerOpen]   = useState(false)
  const [designerForm, setDesignerForm]   = useState<{name:string;caption:string;template?:'grid'} | null>(null)
  const [designerData, setDesignerData]   = useState<any | null>(null)
  const [loadingDesigner, setLoadingDesigner] = useState(false)

  // Old Version Import — multi-form
  const [importOldOpen,    setImportOldOpen]    = useState(false)
  const [importOldFile,    setImportOldFile]     = useState<File | null>(null)
  const [importOldResults, setImportOldResults]  = useState<ImportOldResult[]>([])
  const [importOldSaving,  setImportOldSaving]   = useState(false)
  const importOldInputRef = useRef<HTMLInputElement>(null)

  // ── BSS Oracle Import ─────────────────────────────────────────────────────
  const [bssOpen,          setBssOpen]          = useState(false)
  const [bssCS,            setBssCS]            = useState('')
  const [bssUser,          setBssUser]          = useState('')
  const [bssPass,          setBssPass]          = useState('')
  const [bssTesting,       setBssTesting]       = useState(false)
  const [bssTestResult,    setBssTestResult]    = useState<{ok:boolean;msg:string}|null>(null)
  const [bssConnected,     setBssConnected]     = useState(false)
  const [bssScreens,       setBssScreens]       = useState<{caption:string;name:string}[]>([])
  const [bssSearch,        setBssSearch]        = useState('')
  const [bssSelected,      setBssSelected]      = useState('')
  const [bssPreview,       setBssPreview]       = useState<any[]>([])
  const [bssMinimized,    setBssMinimized]    = useState(false)
  const [bssMaximized,    setBssMaximized]    = useState(false)
  const [bssLoadingScreens,setBssLoadingScreens]= useState(false)
  const [bssLoadingPreview,setBssLoadingPreview]= useState(false)
  const [bssSaving,        setBssSaving]        = useState(false)
  const [bssScheme,        setBssScheme]        = useState<any>(null)
  const [bssViewMode,      setBssViewMode]      = useState<'fields'|'json'>('fields')

  // Import (new version) file ref
  const importInputRef = useRef<HTMLInputElement>(null)

  // Sort
  const [sortKey, setSortKey] = useState<keyof Form>('updateon')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const selectedApp = currentApp || ''

  const loadForms = useCallback(async (app: string) => {
    if (!app) return
    setLoading(true); setPage(1); setChecked(new Set())
    try {
      const { data } = await getForms(app)
      setForms((data.forms || []).map((f: any) => ({
        ...f,
        tscId:     f.tscId     ?? f.tscid,
        createdby: f.createdby ?? f.createdBy,
        createdon: f.createdon ?? f.createdOn,
        updateby:  f.updateby  ?? f.updateBy,
        updateon:  f.updateon  ?? f.updateOn,
      })))
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to load forms')
      setForms([])
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { if (selectedApp) loadForms(selectedApp) }, [selectedApp, loadForms])

  // Paginate + sort
  const filtered  = forms.filter(f =>
    !search ||
    f.name?.toLowerCase().includes(search.toLowerCase()) ||
    f.caption?.toLowerCase().includes(search.toLowerCase())
  )

  const sorted = [...filtered].sort((a, b) => {
    const av = (a[sortKey] ?? '') as string
    const bv = (b[sortKey] ?? '') as string
    return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
  })

  const toggleSort = (key: keyof Form) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir('asc') }
  }

  const sortIcon = (key: keyof Form) => {
    if (sortKey !== key) return <span style={{ color: '#d1d5db', marginLeft: 4 }}>↕</span>
    return <span style={{ color: '#0747bd', marginLeft: 4 }}>{sortDir === 'asc' ? '↑' : '↓'}</span>
  }

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  const pageData   = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const allChecked  = pageData.length > 0 && pageData.every(f => checked.has(f.tscId))
  const someChecked = !allChecked && pageData.some(f => checked.has(f.tscId))

  const fmt = (dt: string) => {
    if (!dt) return '—'
    const d = new Date(dt)
    return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`
  }

  const toggleRow = (id: number) => setChecked(prev => {
    const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s
  })
  const toggleAll = () => {
    if (allChecked) {
      setChecked(prev => { const s = new Set(prev); pageData.forEach(f => s.delete(f.tscId)); return s })
    } else {
      setChecked(prev => { const s = new Set(prev); pageData.forEach(f => s.add(f.tscId)); return s })
    }
  }

  // ── BSS handlers ─────────────────────────────────────────────────────────
  const parseCS = (cs: string) => {
    const m = cs.trim().match(/^([^:/]+):?(\d+)?[/:](.+)$/)
    return { server: m?.[1]||cs, port: m?.[2]||'1521', service: m?.[3]||cs }
  }

  const bssReset = () => {
    setBssCS(''); setBssUser(''); setBssPass(''); setBssTestResult(null)
    setBssConnected(false); setBssScreens([]); setBssSearch('')
    setBssSelected(''); setBssPreview([])
  }

  const handleBssTest = async () => {
    setBssTesting(true); setBssTestResult(null); setBssScreens([]); setBssConnected(false)
    try {
      const { server, port, service } = parseCS(bssCS)
      const { data } = await api.post('/api/v3/app/testconnection', { dbtype:'oracle', server, port, service, user:bssUser, password:bssPass })
      setBssTestResult({ ok: data.success, msg: data.message })
      if (data.success) { setBssConnected(true); loadBssScreens() }
    } catch { setBssTestResult({ ok:false, msg:'Connection failed' }) }
    finally { setBssTesting(false) }
  }

  const loadBssScreens = async () => {
    setBssLoadingScreens(true)
    try {
      const { server, port, service } = parseCS(bssCS)
      const { data } = await api.post('/api/v3/app/queryolddb', { dbtype:'oracle', server, port, service, user:bssUser, password:bssPass, sql:'select distinct caption, name from tstructs order by 1' })
      setBssScreens((data.rows??[]).map((r:any) => ({ caption: r.caption??r.CAPTION??'', name: r.name??r.NAME??'' })))
    } catch { toast.error('Failed to load screens') }
    finally { setBssLoadingScreens(false) }
  }

  const loadBssPreview = async (name: string) => {
    setBssSelected(name); setBssPreview([])
    if (!name) return
    setBssLoadingPreview(true)
    try {
      const { server, port, service } = parseCS(bssCS)
      const { data } = await api.post('/api/v3/app/previewoldscreen', { dbtype:'oracle', server, port, service, user:bssUser, password:bssPass, screenName:name })
      setBssPreview(data.rows??[])
    } catch { toast.error('Failed to load preview') }
    finally { setBssLoadingPreview(false) }
  }

  const handleBssImport = async () => {
    if (!bssSelected) { toast.error('Select a screen first'); return }
    setBssSaving(true)
    try {
      const { server, port, service } = parseCS(bssCS)
      const { data } = await api.post('/api/v3/app/linkoldapp', {
        dbtype:'oracle', server, port, service,
        user:bssUser, password:bssPass,
        screenName:bssSelected,
        convertOnly: true,
      })
      if (!data.success) { toast.error(data.message || 'Conversion failed'); return }
      const scheme = data.scheme
      setBssScheme(scheme)
      // Open directly in Form Designer — no DB save needed
      setDesignerData(scheme)
      setDesignerForm({ name: scheme.name, caption: scheme.caption })
      setDesignerOpen(true)
      setBssOpen(false); bssReset()
      toast.success(`✓ "${scheme.caption}" opened in designer`)
    } catch (err:any) { toast.error(err.message || 'Import failed') }
    finally { setBssSaving(false) }
  }

  const openModal = () => {
    if (!selectedApp) { toast.error('Select an application first'); return }
    setFormName(''); setFormCaption('')
    setNameError(''); setCaptionError('')
    setNameTouched(false); setFormTemplate('header')
    setModalOpen(true)
  }

  const handleCreateForm = async (e: React.FormEvent) => {
    e.preventDefault()
    const name    = formName.trim().toLowerCase()
    const caption = formCaption.trim()
    let valid = true

    if (!name) {
      setNameError('Name is required'); valid = false
    } else if (name.length > 6) {
      setNameError('Max 6 characters allowed'); valid = false
    } else if (!/^[a-z0-9_]+$/.test(name)) {
      setNameError('Lowercase letters, digits and _ only'); valid = false
    }
    if (!caption) { setCaptionError('Caption is required'); valid = false }
    if (!valid) return

    const existing = forms.find(f => f.name.toLowerCase() === name)
    if (existing) {
      setNameError(`"${name}" already exists in ${selectedApp}.cssforms`)
      return
    }

    // The form name becomes the main header table name — block if that table
    // is already owned by another form.
    try {
      const { data } = await getTableNames(selectedApp)
      const owner = (data?.tables ?? []).find((t: any) =>
        String(t.tablename ?? '').toLowerCase() === name
      )
      if (owner) {
        setNameError(`Table "${name}" already belongs to form "${owner.tscreen}" — choose a different name`)
        return
      }
    } catch { /* table check unavailable — let the designer catch it on save */ }

    setModalOpen(false)
    setDesignerForm({ name, caption, template: formTemplate === 'grid' ? 'grid' : undefined })
    setDesignerOpen(true)
  }

  // ── Old Version Import handlers ──────────────────────────────────────────────
  const openImportOld = () => {
    if (!selectedApp) { toast.error('Select an application first'); return }
    setImportOldFile(null)
    setImportOldResults([])
    setImportOldOpen(true)
  }

  const handleImportOldFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setImportOldFile(file)
    setImportOldResults([])

    const reader = new FileReader()
    reader.onload = ev => {
      try {
        const raw = JSON.parse(ev.target?.result as string)
        if (!raw || typeof raw !== 'object') throw new Error('Not a valid form JSON')

        // convertOldSchemas handles both single object and array
        const results = convertOldSchemas(raw)

        const mapped: ImportOldResult[] = results.map(({ schema, warnings }) => {
          const duplicate = forms.find(
            f => f.name.toLowerCase() === schema.name?.toLowerCase()
          )
          return {
            schema,
            warnings,
            error: duplicate
              ? `Form name "${schema.name}" already exists — rename before importing`
              : warnings.some(w => w.startsWith('Fatal')) ? warnings[0] : '',
            skip: false,
          }
        })

        setImportOldResults(mapped)
      } catch (err: any) {
        toast.error(err.message || 'Failed to parse JSON')
        setImportOldResults([])
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  // Toggle a form's skip flag
  const toggleImportSkip = (idx: number) => {
    setImportOldResults(prev => prev.map((r, i) =>
      i === idx ? { ...r, skip: !r.skip } : r
    ))
  }

  // Save all non-skipped, non-errored forms
  const handleImportOldSave = async () => {
    const toSave = importOldResults.filter(r => !r.skip && !r.error)
    if (toSave.length === 0) return
    setImportOldSaving(true)
    let saved = 0
    try {
      for (const item of toSave) {
        const schema = { ...item.schema, tscId: undefined, isSaveAs: false }
        const { data: result } = await saveFormFull(selectedApp, schema)
        if (result?.status === false) {
          toast.error(result?.error?.message || `Failed to save "${schema.caption}"`)
        } else {
          saved++
        }
      }
      if (saved > 0) {
        toast.success(`Imported ${saved} form${saved > 1 ? 's' : ''}`)
        setImportOldOpen(false)
        loadForms(selectedApp)
      }
    } catch (err: any) {
      toast.error(err.response?.data?.error?.message || err.message || 'Import failed')
    } finally {
      setImportOldSaving(false)
    }
  }

  // Open first non-skipped, non-errored form in designer
  const handleImportOldEdit = (idx: number) => {
    const item = importOldResults[idx]
    if (!item?.schema) return
    setImportOldOpen(false)
    setDesignerData(item.schema)
    setDesignerForm({ name: item.schema.name, caption: item.schema.caption })
    setDesignerOpen(true)
  }

  // Derived counts for footer
  const importReadyCount   = importOldResults.filter(r => !r.skip && !r.error).length
  const importSkippedCount = importOldResults.filter(r => r.skip).length
  const importErrorCount   = importOldResults.filter(r => !!r.error).length

  // ── Export ───────────────────────────────────────────────────────────────────
  const handleExport = async () => {
    if (!selectedApp) { toast.error('Select an application first'); return }
    const selectedIds = [...checked]
    if (selectedIds.length === 0) { toast.error('Select at least one form to export'); return }

    const toExport = forms.filter(f => selectedIds.includes(f.tscId))
    const results: any[] = []

    for (const form of toExport) {
      try {
        const { data: res } = await getFormData(selectedApp, form.name)
        results.push(res?.data || { name: form.name, caption: form.caption })
      } catch {
        results.push({ name: form.name, caption: form.caption })
      }
    }

    // Trim all string fields in exported schema — Oracle CHAR columns pad values
    // with trailing spaces (e.g. caption CHAR(255) → 247 trailing spaces).
    // The server GET already trims, but guard here too for any cached/stale data.
    const trimSchema = (s: any): any => {
      if (!s || typeof s !== 'object') return s
      if (Array.isArray(s)) return s.map(trimSchema)
      const out: any = {}
      for (const [k, v] of Object.entries(s)) {
        out[k] = typeof v === 'string' ? v.trim() : trimSchema(v)
      }
      return out
    }
    const cleanResults = results.map(trimSchema)
    const blob = new Blob([JSON.stringify(cleanResults.length === 1 ? cleanResults[0] : cleanResults, null, 2)], { type: 'application/json' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href     = url
    a.download = cleanResults.length === 1
      ? `${cleanResults[0].name}_form.json`
      : `${selectedApp}_forms_export.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${cleanResults.length} form${cleanResults.length > 1 ? 's' : ''}`)
  }

  // ── Import (new version) ─────────────────────────────────────────────────────
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !selectedApp) return
    e.target.value = ''

    try {
      const text = await file.text()
      const raw  = JSON.parse(text)
      const schemas: any[] = Array.isArray(raw) ? raw : [raw]

      let saved = 0
      for (const schema of schemas) {
        if (!schema?.name || !schema?.caption) continue
        const existing = forms.find(f => f.name.trim().toLowerCase() === schema.name.trim().toLowerCase())
        if (existing) { toast.error(`Form "${schema.name}" already exists — skipped`); continue }
        const payload = { ...schema, tscId: undefined, isSaveAs: false }
        const { data: result } = await saveFormFull(selectedApp, payload)
        if (result?.status === false) {
          toast.error(result?.error?.message || `Failed to import "${schema.name}"`)
        } else {
          saved++
        }
      }

      if (saved > 0) {
        toast.success(`Imported ${saved} form${saved > 1 ? 's' : ''}`)
        loadForms(selectedApp)
      }
    } catch (err: any) {
      toast.error(err.message || 'Import failed — invalid JSON')
    }
  }

  const th: React.CSSProperties = {
    padding: '10px 12px', textAlign: 'left', fontSize: 13, fontWeight: 600,
    color: '#374151', borderBottom: '2px solid #e5e7eb', background: '#fff',
    whiteSpace: 'nowrap',
  }
  const td: React.CSSProperties = {
    padding: '10px 12px', fontSize: 13, color: '#374151',
    borderBottom: '1px solid #f3f4f6', verticalAlign: 'middle',
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontFamily: "'Outfit', sans-serif" }}>

      {/* ── Toolbar ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <h2 style={{ fontWeight: 700, fontSize: 20, color: '#111827', margin: 0, whiteSpace: 'nowrap' }}>Screen List</h2>
        <div className="forms-tb" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="forms-tb-search" style={{ position: 'relative' }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#9ca3af', fontSize: 13 }}>🔍</span>
            <input value={searchInput} onChange={e => setSearchInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { setSearch(searchInput); setPage(1) } }}
              placeholder="Search"
              style={{ padding: '7px 12px 7px 32px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: 13, fontFamily: "'Outfit', sans-serif", outline: 'none', width: 160, color: '#111' }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => { e.currentTarget.style.borderColor = '#d1d5db'; setSearch(searchInput) }}
            />
          </div>
          <ToolBtn label="New Form" primary onClick={openModal} />
          <ToolBtn label="⬇ Export" onClick={handleExport} />
          <ToolBtn label="⬆ Import" onClick={() => {
            if (!selectedApp) { toast.error('Select an application first'); return }
            importInputRef.current?.click()
          }} />
          <ToolBtn label="⬆ Import Old Version" onClick={openImportOld} />
          <ToolBtn label="🔶 BSS" onClick={() => { if (!selectedApp) { toast.error('Select an application first'); return }; bssReset(); setBssOpen(true) }} />
          <input ref={importInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportFile} />
          <input ref={importOldInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportOldFile} />
        </div>
      </div>

      {/* ── Table ── */}
      <div style={{ flex: 1, background: '#fff', borderRadius: 8, border: '1px solid #e5e7eb', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 1px 3px rgba(0,0,0,.06)' }}>
        <div style={{ overflowX: 'auto', flex: 1 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 800 }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 48, padding: '10px 8px 10px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <CssCheckbox checked={allChecked} indeterminate={someChecked} onChange={toggleAll} />
                    <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                  </div>
                </th>
                {([
                  ['name',      'Name',       120 ],
                  ['caption',   'Caption',    undefined],
                  ['createdon', 'Created On', 160 ],
                  ['createdby', 'Created by', 110 ],
                  ['updateon',  'Updated On', 160 ],
                  ['updateby',  'Updated by', 110 ],
                ] as [keyof Form, string, number | undefined][]).map(([key, label, width]) => (
                  <th key={key}
                    style={{ ...th, width, minWidth: width ? undefined : 200, cursor: 'pointer', userSelect: 'none' }}
                    onClick={() => toggleSort(key)}
                  >
                    {label}{sortIcon(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>Loading...</td></tr>
              ) : !selectedApp ? (
                <tr><td colSpan={7} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>No application selected</td></tr>
              ) : pageData.length === 0 ? (
                <tr><td colSpan={7} style={{ ...td, textAlign: 'center', padding: '48px', color: '#9ca3af' }}>No forms found</td></tr>
              ) : pageData.map(form => (
                <tr key={form.tscId} style={{ cursor: 'default', transition: 'background .1s' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                  <td style={{ ...td, padding: '10px 8px 10px 16px', width: 48 }}>
                    <CssCheckbox checked={checked.has(form.tscId)} onChange={() => toggleRow(form.tscId)} />
                  </td>
                  <td style={{ ...td, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{form.name}</td>
                  <td style={{ ...td }}>
                    <span style={{ color: '#0747bd', cursor: loadingDesigner ? 'wait' : 'pointer' }}
                      onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                      onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}
                      onClick={async () => {
                        if (loadingDesigner) return
                        setLoadingDesigner(true)
                        try {
                          const { data: res } = await getFormData(selectedApp, form.name)
                          setDesignerData(res?.data || null)
                          setDesignerForm({ name: form.name, caption: form.caption })
                          setDesignerOpen(true)
                        } catch {
                          toast.error('Failed to load form data')
                          setDesignerData(null)
                          setDesignerForm({ name: form.name, caption: form.caption })
                          setDesignerOpen(true)
                        } finally {
                          setLoadingDesigner(false)
                        }
                      }}
                    >
                      {form.caption}
                      {loadingDesigner && designerForm?.name === form.name && (
                        <span style={{ marginLeft: 6, fontSize: 11, color: '#9ca3af' }}>loading...</span>
                      )}
                    </span>
                  </td>
                  <td style={{ ...td, fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{fmt(form.createdon)}</td>
                  <td style={{ ...td, color: '#6b7280' }}>{form.createdby || '—'}</td>
                  <td style={{ ...td, fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{fmt(form.updateon)}</td>
                  <td style={{ ...td, color: '#6b7280' }}>{form.updateby || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 4, padding: '10px 16px', borderTop: '1px solid #f3f4f6' }}>
            <PageBtn label="‹" disabled={page === 1} onClick={() => setPage(p => p - 1)} />
            {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
              <PageBtn key={p} label={String(p)} active={p === page} onClick={() => setPage(p)} />
            ))}
            <PageBtn label="›" disabled={page === totalPages} onClick={() => setPage(p => p + 1)} />
          </div>
        )}
      </div>

      {/* ── New Form Modal: caption → suggested name → starting layout ── */}
      {modalOpen && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(15,23,42,.45)', backdropFilter: 'blur(3px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        }} onMouseDown={e => e.target === e.currentTarget && setModalOpen(false)}
           onKeyDown={e => { if (e.key === 'Escape') setModalOpen(false) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="nf-title" style={{
            background: '#fff', borderRadius: 14, width: 480, maxWidth: '100%',
            boxShadow: '0 24px 64px rgba(15,23,42,.22)', overflow: 'hidden', animation: 'popIn .18s ease',
          }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', padding: '18px 22px 14px', borderBottom: '1px solid #eef0f4' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 9, background: '#eff4ff', border: '1px solid #dbe6ff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#0747bd',
                }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 21V9" /><path d="M15 13v6M12 16h6" />
                  </svg>
                </div>
                <div>
                  <div id="nf-title" style={{ fontWeight: 700, fontSize: 15, color: '#111827' }}>Create a new form</div>
                  <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>in <b style={{ color: '#374151' }}>{selectedApp}</b> · you design the fields next</div>
                </div>
              </div>
              <button type="button" aria-label="Close" onClick={() => setModalOpen(false)} style={{
                background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: 4, borderRadius: 6, display: 'flex',
              }}
                onMouseEnter={e => e.currentTarget.style.color = '#374151'}
                onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            </div>

            <form onSubmit={handleCreateForm} style={{ padding: '18px 22px 20px' }}>
              {/* Caption first — the name is suggested from it */}
              <div style={{ marginBottom: 16 }}>
                <label htmlFor="nf-caption" style={nfLabel}>Caption <span style={{ color: '#ca0c45' }}>*</span></label>
                <input
                  id="nf-caption"
                  value={formCaption}
                  autoFocus
                  onChange={e => {
                    const v = e.target.value
                    setFormCaption(v); setCaptionError('')
                    if (!nameTouched) { setFormName(suggestFormName(v, forms.map(f => f.name))); setNameError('') }
                  }}
                  placeholder="e.g. Supplier Bill Receipt"
                  style={nfInput(!!captionError)}
                  onFocus={e => { if (!captionError) e.currentTarget.style.borderColor = '#0747bd' }}
                  onBlur={e => { if (!captionError) e.currentTarget.style.borderColor = '#d9dee8' }}
                />
                {captionError
                  ? <div style={nfError}>{captionError}</div>
                  : <div style={nfHint}>The title users see on the screen and in the menu</div>}
              </div>

              <div style={{ marginBottom: 18 }}>
                <label htmlFor="nf-name" style={{ ...nfLabel, display: 'flex', justifyContent: 'space-between' }}>
                  <span>Form name <span style={{ color: '#ca0c45' }}>*</span></span>
                  <span style={{
                    fontSize: 10.5, fontWeight: 500, textTransform: 'none', letterSpacing: 0,
                    color: formName.length > 6 ? '#ca0c45' : '#9ca3af', fontFamily: "'JetBrains Mono', monospace",
                  }}>{formName.length}/6</span>
                </label>
                <input
                  id="nf-name"
                  value={formName}
                  maxLength={6}
                  onChange={e => {
                    const v = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 6)
                    setFormName(v); setNameError(''); setNameTouched(v !== '')
                  }}
                  placeholder="e.g. supbr"
                  style={{ ...nfInput(!!nameError), fontFamily: "'JetBrains Mono', monospace" }}
                  onFocus={e => { if (!nameError) e.currentTarget.style.borderColor = '#0747bd' }}
                  onBlur={e => { if (!nameError) e.currentTarget.style.borderColor = '#d9dee8' }}
                />
                {nameError
                  ? <div style={nfError}>{nameError}</div>
                  : formName && forms.some(f => f.name.toLowerCase() === formName)
                    ? <div style={nfError}>"{formName}" is already used by another form — change it</div>
                    : <div style={nfHint}>{nameTouched ? '' : 'Suggested from the caption · '}Lowercase letters, digits, _ · up to 6 · also the header table name</div>}
              </div>

              {/* Starting layout */}
              <div style={{ marginBottom: 22 }}>
                <div style={nfLabel}>Start with</div>
                <div role="radiogroup" aria-label="Start with" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  {([
                    { id: 'header', title: 'Header only', desc: 'Masters and simple entry screens' },
                    { id: 'grid',   title: 'Header + grid', desc: 'Bills, orders — a header and item rows' },
                  ] as const).map(o => {
                    const on = formTemplate === o.id
                    return (
                      <button key={o.id} type="button" role="radio" aria-checked={on} onClick={() => setFormTemplate(o.id)} style={{
                        textAlign: 'left', padding: 12, borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit',
                        border: `1.5px solid ${on ? '#0747bd' : '#e5e7eb'}`, background: on ? '#f5f8ff' : '#fff',
                        boxShadow: on ? '0 0 0 3px rgba(7,71,189,.10)' : 'none', transition: 'border-color .15s, background .15s',
                      }}>
                        {/* mini preview */}
                        <div aria-hidden="true" style={{ height: 46, borderRadius: 6, background: '#fff', border: '1px solid #e5e7eb', padding: 6, marginBottom: 9, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <span style={{ flex: 1, height: 6, borderRadius: 2, background: on ? '#c7d7fb' : '#e5e7eb' }} />
                            <span style={{ flex: 1, height: 6, borderRadius: 2, background: on ? '#c7d7fb' : '#e5e7eb' }} />
                          </div>
                          {o.id === 'header' ? (
                            <div style={{ display: 'flex', gap: 4 }}>
                              <span style={{ flex: 1, height: 6, borderRadius: 2, background: on ? '#c7d7fb' : '#e5e7eb' }} />
                              <span style={{ flex: 1, height: 6, borderRadius: 2, background: on ? '#c7d7fb' : '#e5e7eb' }} />
                            </div>
                          ) : (
                            <div style={{ flex: 1, borderRadius: 3, border: `1px solid ${on ? '#c7d7fb' : '#e5e7eb'}`, backgroundImage: `repeating-linear-gradient(180deg, transparent 0 6px, ${on ? '#dbe6ff' : '#eef0f4'} 6px 7px)` }} />
                          )}
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: on ? '#0747bd' : '#111827' }}>{o.title}</div>
                        <div style={{ fontSize: 11.5, color: '#6b7280', marginTop: 2, lineHeight: 1.35 }}>{o.desc}</div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setModalOpen(false)} style={{
                  padding: '9px 20px', borderRadius: 8, border: '1px solid #d9dee8',
                  background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600,
                  cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
                }}
                  onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                  onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                >Cancel</button>
                <button type="submit" disabled={saving} style={{
                  padding: '9px 22px', borderRadius: 8, border: 'none',
                  background: saving ? '#6b9fef' : '#0747bd', color: '#fff', fontSize: 13, fontWeight: 700,
                  cursor: saving ? 'wait' : 'pointer', fontFamily: "'Outfit', sans-serif",
                  boxShadow: saving ? 'none' : '0 2px 8px rgba(7,71,189,.3)',
                  display: 'flex', alignItems: 'center', gap: 7,
                }}>
                  {saving ? (
                    <>
                      <span style={{ display: 'inline-block', width: 12, height: 12, border: '2px solid rgba(255,255,255,.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin .6s linear infinite' }} />
                      Checking…
                    </>
                  ) : 'Create form'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── BSS Oracle Import Modal ── */}
      {bssOpen && (
        <div style={{ position:'fixed', inset:0, zIndex:4000, background: bssMaximized ? 'rgba(0,0,0,.45)' : 'rgba(0,0,0,.45)', display:'flex', alignItems: bssMinimized ? 'flex-end' : 'center', justifyContent: bssMinimized ? 'flex-start' : 'center', pointerEvents: bssMinimized ? 'none' : 'auto' }}>
          <div style={{ background:'#fff', borderRadius: bssMaximized ? 0 : bssMinimized ? '8px 8px 0 0' : 14,
            width: bssMaximized ? '100vw' : bssMinimized ? 320 : '92vw',
            maxWidth: bssMaximized ? '100vw' : 1200,
            height: bssMaximized ? '100vh' : bssMinimized ? 'auto' : '92vh',
            maxHeight: bssMaximized ? '100vh' : '92vh',
            display:'flex', flexDirection:'column', overflow:'hidden',
            boxShadow:'0 20px 60px rgba(0,0,0,.3)', fontFamily:"'Outfit',sans-serif",
            pointerEvents: 'auto', transition: 'width .2s, height .2s' }}>

            {/* Header */}
            <div style={{ padding:'16px 20px', borderBottom:'1px solid #e5e7eb', display:'flex', alignItems:'center', gap:12 }}>
              <span style={{ fontSize:20 }}>🔶</span>
              <div>
                <div style={{ fontWeight:800, fontSize:16, color:'#111827' }}>BSS Oracle Import</div>
                <div style={{ fontSize:11, color:'#9ca3af' }}>Connect to an Oracle BSS database and convert screens to CSS-Dev format</div>
              </div>
              <div style={{ marginLeft:'auto', display:'flex', gap:4, alignItems:'center' }}>
                <button onClick={() => { setBssMinimized(m => !m); setBssMaximized(false) }}
                  style={{ background:'#f3f4f6', border:'none', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:14, display:'flex', alignItems:'center', justifyContent:'center' }}
                  title={bssMinimized ? 'Restore' : 'Minimize'}>{ bssMinimized ? '⬆' : '⬇'}</button>
                <button onClick={() => { setBssMaximized(m => !m); setBssMinimized(false) }}
                  style={{ background:'#f3f4f6', border:'none', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:14, display:'flex', alignItems:'center', justifyContent:'center' }}
                  title={bssMaximized ? 'Restore' : 'Maximize'}>{bssMaximized ? '⊡' : '⊞'}</button>
                <button onClick={() => { setBssOpen(false); bssReset(); setBssMinimized(false); setBssMaximized(false) }}
                  style={{ background:'#fee2e2', border:'none', borderRadius:6, width:28, height:28, cursor:'pointer', fontSize:14, display:'flex', alignItems:'center', justifyContent:'center', color:'#dc2626' }}>✕</button>
              </div>
            </div>

            {/* Body — left panel + right panel */}
            {!bssMinimized && (
            <div style={{ flex:1, display:'flex', overflow:'hidden' }}>

              {/* Left: Connection + screen list */}
              <div style={{ width:300, borderRight:'1px solid #e5e7eb', display:'flex', flexDirection:'column', padding:16, gap:12, overflowY:'auto' }}>
                {/* Connect String */}
                <div>
                  <label style={{ fontSize:11, color:'#6b7280', fontWeight:600, display:'block', marginBottom:4 }}>CONNECT STRING</label>
                  <input value={bssCS} onChange={e => { setBssCS(e.target.value); setBssConnected(false); setBssTestResult(null); setBssScreens([]) }}
                    placeholder="192.168.1.10:1521/ORCL"
                    style={{ width:'100%', padding:'7px 10px', borderRadius:7, border:'1px solid #d1d5db', fontSize:13, boxSizing:'border-box' }} />
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
                  <div>
                    <label style={{ fontSize:11, color:'#6b7280', fontWeight:600, display:'block', marginBottom:4 }}>USERNAME</label>
                    <input value={bssUser} onChange={e => { setBssUser(e.target.value); setBssConnected(false) }} placeholder="SCOTT"
                      style={{ width:'100%', padding:'7px 10px', borderRadius:7, border:'1px solid #d1d5db', fontSize:13, boxSizing:'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize:11, color:'#6b7280', fontWeight:600, display:'block', marginBottom:4 }}>PASSWORD</label>
                    <input type="password" value={bssPass} onChange={e => { setBssPass(e.target.value); setBssConnected(false) }} placeholder="••••••••"
                      style={{ width:'100%', padding:'7px 10px', borderRadius:7, border:'1px solid #d1d5db', fontSize:13, boxSizing:'border-box' }} />
                  </div>
                </div>

                {/* Test button + result */}
                <button onClick={handleBssTest} disabled={bssTesting || !bssCS || !bssUser}
                  style={{ padding:'8px', borderRadius:7, border:'none', background: bssConnected ? '#15803d' : '#0747bd', color:'#fff', fontWeight:700, fontSize:13, cursor:'pointer' }}>
                  {bssTesting ? '⏳ Testing...' : bssConnected ? '✅ Connected' : '🔌 Test Connection'}
                </button>
                {bssTestResult && (
                  <div style={{ fontSize:12, padding:'7px 10px', borderRadius:6, background: bssTestResult.ok ? '#f0fdf4' : '#fef2f2', color: bssTestResult.ok ? '#15803d' : '#b91c1c', border:`1px solid ${bssTestResult.ok?'#86efac':'#fca5a5'}` }}>
                    {bssTestResult.ok ? '✅' : '❌'} {bssTestResult.msg}
                  </div>
                )}

                {/* Screen list */}
                {bssConnected && (
                  <div style={{ flex:1, display:'flex', flexDirection:'column', gap:8, minHeight:0 }}>
                    <div style={{ fontSize:11, color:'#6b7280', fontWeight:600 }}>
                      {bssLoadingScreens ? '⏳ Loading screens...' : `SCREENS (${bssScreens.length})`}
                    </div>
                    {!bssLoadingScreens && (
                      <>
                        <input value={bssSearch} onChange={e => setBssSearch(e.target.value)}
                          placeholder={`Search ${bssScreens.length} screens...`}
                          style={{ padding:'6px 10px', borderRadius:7, border:'1px solid #d1d5db', fontSize:12 }} />
                        <div style={{ flex:1, overflowY:'auto', border:'1px solid #e5e7eb', borderRadius:8 }}>
                          {bssScreens
                            .filter(s => s.caption.toLowerCase().includes(bssSearch.toLowerCase()) || s.name.toLowerCase().includes(bssSearch.toLowerCase()))
                            .map(s => (
                              <div key={s.name} onClick={() => loadBssPreview(s.name)}
                                style={{ padding:'8px 12px', cursor:'pointer', fontSize:12, borderBottom:'1px solid #f3f4f6',
                                  background: bssSelected===s.name ? '#0747bd' : 'transparent',
                                  color: bssSelected===s.name ? '#fff' : '#111827', display:'flex', justifyContent:'space-between' }}>
                                <span style={{ fontWeight: bssSelected===s.name ? 700 : 400 }}>{s.caption}</span>
                                <span style={{ fontSize:10, opacity:.6, fontFamily:'monospace' }}>{s.name}</span>
                              </div>
                            ))
                          }
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Preview */}
              <div style={{ flex:1, overflow:'auto', padding:16 }}>
                {!bssSelected && (
                  <div style={{ height:'100%', display:'flex', alignItems:'center', justifyContent:'center', color:'#9ca3af', flexDirection:'column', gap:8 }}>
                    <span style={{ fontSize:32 }}>🔶</span>
                    <span style={{ fontSize:13 }}>Select a screen from the left to preview its structure</span>
                  </div>
                )}
                {bssLoadingPreview && <div style={{ color:'#6b7280', fontSize:13 }}>⏳ Loading structure...</div>}
                {/* View mode toggle */}
                {bssSelected && !bssLoadingPreview && bssPreview.length > 0 && (
                  <div style={{ display:'flex', gap:6, marginBottom:10 }}>
                    <button onClick={() => setBssViewMode('fields')}
                      style={{ padding:'4px 12px', borderRadius:6, border:'none', cursor:'pointer', fontSize:11, fontWeight:700, background: bssViewMode==='fields'?'#0747bd':'#f3f4f6', color: bssViewMode==='fields'?'#fff':'#374151' }}>
                      📋 Fields
                    </button>
                    <button onClick={() => { setBssViewMode('json'); if (!bssScheme) handleBssImport() }}
                      style={{ padding:'4px 12px', borderRadius:6, border:'none', cursor:'pointer', fontSize:11, fontWeight:700, background: bssViewMode==='json'?'#059669':'#f3f4f6', color: bssViewMode==='json'?'#fff':'#374151' }}>
                      { } CSS-Dev JSON
                    </button>
                    {bssScheme && bssViewMode==='json' && (
                      <button onClick={() => {
                        const blob = new Blob([JSON.stringify(bssScheme, null, 2)], { type:'application/json' })
                        const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
                        a.download = `${bssSelected}.json`; a.click()
                      }} style={{ padding:'4px 10px', borderRadius:6, border:'1px solid #059669', background:'transparent', color:'#059669', cursor:'pointer', fontSize:11, fontWeight:600 }}>⬇ Download</button>
                    )}
                  </div>
                )}

                {/* JSON View */}
                {bssSelected && !bssLoadingPreview && bssViewMode==='json' && bssScheme && (
                  <div style={{ flex:1, overflow:'auto', background:'#1e1e2e', borderRadius:8, padding:12 }}>
                    <pre style={{ margin:0, fontSize:10, color:'#cdd6f4', fontFamily:'monospace', whiteSpace:'pre-wrap', wordBreak:'break-all' }}>
                      {JSON.stringify(bssScheme, null, 2)}
                    </pre>
                  </div>
                )}

                {bssSelected && !bssLoadingPreview && bssPreview.length > 0 && bssViewMode==='fields' && (() => {
                  const dcGroups: Record<string, any[]> = {}
                  bssPreview.forEach(r => {
                    const dc = r.dname || 'dc1'
                    if (!dcGroups[dc]) dcGroups[dc] = []
                    dcGroups[dc].push(r)
                  })
                  return (
                    <div style={{ display:'flex', flexDirection:'column', gap:16 }}>
                      {/* Summary */}
                      <div style={{ background:'#f0fdf4', border:'1px solid #86efac', borderRadius:8, padding:'10px 14px', fontSize:12, color:'#15803d', display:'flex', gap:16 }}>
                        <span>📋 <b>{bssPreview.length}</b> fields</span>
                        <span>📁 <b>{Object.keys(dcGroups).length}</b> documents</span>
                        <span>🗂 <b>{bssSelected}</b></span>
                      </div>
                      {Object.entries(dcGroups).map(([dc, fields]) => {
                        const first = fields[0]
                        const isGrid = (first.asgrid??'F') === 'T'
                        return (
                          <div key={dc} style={{ border:'1px solid #e5e7eb', borderRadius:8, overflow:'hidden' }}>
                            <div style={{ background:'#f9fafb', padding:'7px 12px', borderBottom:'1px solid #e5e7eb', display:'flex', alignItems:'center', gap:8 }}>
                              <span style={{ fontWeight:800, fontSize:12, fontFamily:'monospace', color:'#0747bd' }}>{dc.toUpperCase()}</span>
                              <span style={{ fontSize:12 }}>{first.dccaption}</span>
                              <span style={{ fontSize:10, padding:'1px 6px', borderRadius:4, background: isGrid?'#dbeafe':'#dcfce7', color: isGrid?'#1d4ed8':'#15803d', fontWeight:600 }}>{isGrid?'Grid':'Header'}</span>
                              <span style={{ fontSize:10, color:'#9ca3af', fontFamily:'monospace', background:'#f3f4f6', padding:'1px 6px', borderRadius:4 }}>{first.tablename}</span>
                              <span style={{ marginLeft:'auto', fontSize:11, color:'#9ca3af' }}>{fields.length} fields</span>
                            </div>
                            <table style={{ width:'100%', borderCollapse:'collapse', fontSize:11 }}>
                              <thead>
                                <tr style={{ background:'#f3f4f6' }}>
                                  {['#','Field','Caption','Type','W','Dec','Mode','Hidden','RO','Req','Expr','Fill','Ref','SQL/List/Source'].map(h => (
                                    <th key={h} style={{ padding:'5px 8px', textAlign:'left', fontWeight:600, color:'#6b7280', borderBottom:'1px solid #e5e7eb', whiteSpace:'nowrap' }}>{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {fields.map((f,fi) => {
                                  const mode = f.modeofentry||'input'
                                  const mc = mode==='select'?{bg:'#dbeafe',c:'#1d4ed8'}:mode==='input'?{bg:'#f3f4f6',c:'#374151'}:{bg:'#fef9c3',c:'#854d0e'}
                                  return (
                                    <tr key={fi} style={{ borderBottom:'1px solid #f3f4f6', background:fi%2===0?'#fff':'#f9fafb' }}>
                                      <td style={{ padding:'3px 6px', color:'#9ca3af', textAlign:'right', fontSize:10 }}>{fi+1}</td>
                                      <td style={{ padding:'3px 6px', fontFamily:'monospace', color:'#2563eb', fontWeight:600, whiteSpace:'nowrap', fontSize:11 }}>{f.fname}</td>
                                      <td style={{ padding:'3px 6px', fontSize:11 }}>{f.fldcaption}</td>
                                      <td style={{ padding:'3px 6px', color:'#6b7280', fontSize:10 }}>{f.datatype}</td>
                                      <td style={{ padding:'3px 6px', color:'#6b7280', textAlign:'right', fontSize:10 }}>{f.datawidth}</td>
                                      <td style={{ padding:'3px 6px', color:'#6b7280', textAlign:'right', fontSize:10 }}>{f.flddecimal||'—'}</td>
                                      <td style={{ padding:'3px 6px' }}><span style={{ fontSize:9, padding:'1px 5px', borderRadius:4, background:mc.bg, color:mc.c, fontWeight:600 }}>{mode}</span></td>
                                      <td style={{ padding:'3px 6px', textAlign:'center', fontSize:10 }}>{f.hidden==='T'?<span style={{color:'#dc2626'}}>●</span>:<span style={{color:'#d1d5db'}}>○</span>}</td>
                                      <td style={{ padding:'3px 6px', textAlign:'center', fontSize:10 }}>{f.readonly==='T'?<span style={{color:'#d97706'}}>●</span>:<span style={{color:'#d1d5db'}}>○</span>}</td>
                                      <td style={{ padding:'3px 6px', textAlign:'center', fontSize:10 }}>{f.allowempty==='F'?<span style={{color:'#dc2626'}}>●</span>:<span style={{color:'#d1d5db'}}>○</span>}</td>
                                      <td style={{ padding:'3px 6px', fontSize:10, color:'#7c3aed', maxWidth:100, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{f.expression||'—'}</td>
                                      <td style={{ padding:'3px 6px', fontSize:10, color:'#854d0e', whiteSpace:'nowrap' }}>{f.fillsource?`${f.fillsource}→${f.filltarget||''}`:f.filltarget||'—'}</td>
                                      <td style={{ padding:'3px 6px', textAlign:'center', fontSize:10 }}>{f.isreference==='T'?<span style={{color:'#0891b2'}}>●</span>:<span style={{color:'#d1d5db'}}>○</span>}</td>
                                      <td style={{ padding:'3px 6px', fontFamily:'monospace', fontSize:9, color:'#6b7280', maxWidth:200, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{f.fldsql||f.listvalues||f.sourcefield||'—'}</td>
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}
              </div>
            </div>
            )}
            {/* Footer */}
            <div style={{ padding:'12px 20px', borderTop:'1px solid #e5e7eb', display:'flex', alignItems:'center', gap:10 }}>
              <div style={{ fontSize:12, color:'#6b7280' }}>
                {bssSelected ? <>Selected: <b style={{ color:'#111827' }}>{bssScreens.find(s=>s.name===bssSelected)?.caption} ({bssSelected})</b></> : 'No screen selected'}
              </div>
              <div style={{ marginLeft:'auto', display:'flex', gap:8 }}>
                <button onClick={() => { setBssOpen(false); bssReset() }}
                  style={{ padding:'7px 16px', borderRadius:7, border:'1px solid #d1d5db', background:'#fff', color:'#374151', fontSize:13, cursor:'pointer', fontWeight:600 }}>
                  Cancel
                </button>
                <button onClick={handleBssImport} disabled={!bssSelected||bssSaving}
                  style={{ padding:'7px 18px', borderRadius:7, border:'none', background:!bssSelected?'#d1d5db':'#0747bd', color:'#fff', fontSize:13, cursor:!bssSelected?'default':'pointer', fontWeight:700 }}>
                  {bssSaving ? '⏳ Converting...' : '🔶 Import to CSS-Dev'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Import Old Version Modal ── */}
      {importOldOpen && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,.5)', backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }} onClick={e => { if (e.target === e.currentTarget) setImportOldOpen(false) }}>
          <div style={{
            background: '#fff', borderRadius: 12,
            width: importOldResults.length > 1 ? 680 : 560,
            maxHeight: '88vh',
            display: 'flex', flexDirection: 'column',
            boxShadow: '0 24px 64px rgba(0,0,0,.22)',
            overflow: 'hidden', animation: 'popIn .18s ease',
            transition: 'width .2s ease',
          }}>

            {/* Header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '14px 20px', borderBottom: '1px solid #e5e7eb', background: '#f9fafb', flexShrink: 0,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{
                  width: 30, height: 30, borderRadius: 7,
                  background: 'rgba(234,88,12,.1)', border: '1px solid rgba(234,88,12,.2)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: '#ea580c', fontSize: 14,
                }}>⬆</div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: '#111827' }}>Import Old Version Schema</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 1 }}>
                    Converts any CSS schema (pre-v1.7, v1.7, v3.0) to v3.1 meta format
                    {importOldResults.length > 1 && (
                      <span style={{ marginLeft: 6, background: '#0747bd', color: '#fff', borderRadius: 10, padding: '1px 7px', fontSize: 10, fontWeight: 700 }}>
                        {importOldResults.length} forms
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button onClick={() => setImportOldOpen(false)} style={{
                background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 17, padding: 4, borderRadius: 4,
              }}
                onMouseEnter={e => e.currentTarget.style.color = '#374151'}
                onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
              >✕</button>
            </div>

            {/* Body */}
            <div style={{ padding: '20px', overflowY: 'auto', flex: 1 }}>

              {/* File picker */}
              <div
                onClick={() => importOldInputRef.current?.click()}
                style={{
                  border: `2px dashed ${importOldFile ? '#0747bd' : '#d1d5db'}`,
                  borderRadius: 8, padding: '20px 16px',
                  textAlign: 'center', cursor: 'pointer', marginBottom: 16,
                  background: importOldFile ? 'rgba(7,71,189,.04)' : '#fafafa',
                  transition: 'all .15s',
                }}
                onMouseEnter={e => (e.currentTarget as HTMLElement).style.borderColor = '#0747bd'}
                onMouseLeave={e => (e.currentTarget as HTMLElement).style.borderColor = importOldFile ? '#0747bd' : '#d1d5db'}
              >
                {importOldFile ? (
                  <div>
                    <div style={{ fontSize: 22, marginBottom: 6 }}>📄</div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#111' }}>{importOldFile.name}</div>
                    <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Click to change file</div>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: 28, marginBottom: 8 }}>📂</div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>Click to select old schema JSON</div>
                    <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>Supports single form or multi-form JSON · BSS v1.x / CSS v1.7 / v3.0 → v3.1</div>
                  </div>
                )}
              </div>

              {/* Per-form cards */}
              {importOldResults.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {importOldResults.map((item, idx) => (
                    <ImportFormCard
                      key={idx}
                      item={item}
                      index={idx}
                      total={importOldResults.length}
                      onToggleSkip={() => toggleImportSkip(idx)}
                      onReview={() => handleImportOldEdit(idx)}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{
              display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center',
              padding: '14px 20px', borderTop: '1px solid #e5e7eb',
              background: '#f9fafb', flexShrink: 0,
            }}>
              {/* Left — summary counts */}
              <div style={{ fontSize: 12, color: '#6b7280', display: 'flex', gap: 12 }}>
                {importOldResults.length > 0 && (
                  <>
                    <span style={{ color: '#166534', fontWeight: 600 }}>✓ {importReadyCount} ready</span>
                    {importSkippedCount > 0 && <span style={{ color: '#92400e' }}>⊘ {importSkippedCount} skipped</span>}
                    {importErrorCount  > 0 && <span style={{ color: '#dc2626' }}>✕ {importErrorCount} error{importErrorCount > 1 ? 's' : ''}</span>}
                  </>
                )}
              </div>

              {/* Right — actions */}
              <div style={{ display: 'flex', gap: 10 }}>
                <button onClick={() => setImportOldOpen(false)} style={{
                  padding: '8px 20px', borderRadius: 7, border: '1px solid #e5e7eb',
                  background: '#fff', color: '#374151', fontSize: 13, fontWeight: 500,
                  cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
                }}
                  onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                  onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                >Cancel</button>

                {importReadyCount > 0 && (
                  <button onClick={handleImportOldSave} disabled={importOldSaving} style={{
                    padding: '8px 24px', borderRadius: 7, border: 'none',
                    background: importOldSaving ? '#6b9fef' : '#0747bd',
                    color: '#fff', fontSize: 13, fontWeight: 700,
                    cursor: importOldSaving ? 'wait' : 'pointer',
                    fontFamily: "'Outfit', sans-serif",
                    display: 'flex', alignItems: 'center', gap: 7,
                  }}>
                    {importOldSaving ? (
                      <>
                        <span style={{ display: 'inline-block', width: 11, height: 11, border: '2px solid rgba(255,255,255,.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin .6s linear infinite' }} />
                        Saving...
                      </>
                    ) : (
                      `Import & Save${importReadyCount > 1 ? ` (${importReadyCount})` : ''}`
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Designer overlay */}
      {designerOpen && designerForm && (
        <FormDesigner
          formName={designerForm.name}
          formCaption={designerForm.caption}
          template={designerForm.template}
          initialData={designerData}
          onClose={() => { setDesignerOpen(false); setDesignerData(null) }}
          onSave={async (data) => {
            try {
              const { data: result } = await saveFormFull(selectedApp, data)
              if (result?.status === false) {
                toast.error(result?.error?.message || 'Failed to save form')
                return false
              }
              toast.success(`Form "${data.caption}" saved!`)
              loadForms(selectedApp)
              return true
            } catch (err: any) {
              const msg = err.response?.data?.error?.message
                       || err.response?.data?.message
                       || 'Failed to save form'
              toast.error(msg)
              return false
            }
          }}
          onOpenForm={(name: string, caption: string, data?: any) => {
            // Close current designer (source form) — do NOT save it
            // Open new designer with copied schema so user can edit then Save to create
            setDesignerOpen(false)
            setDesignerData(null)
            setTimeout(() => {
              setDesignerData(data ?? null)
              setDesignerForm({ name, caption })
              setDesignerOpen(true)
            }, 80)
          }}
          onDelete={async () => {
            try {
              const { data: dr } = await deleteForm(selectedApp, designerForm.name)
              const dropped: string[] = dr?.droppedTables ?? []
              toast.success(`Form "${designerForm.caption || designerForm.name}" deleted${dropped.length ? ` — tables dropped: ${dropped.join(', ')}` : ''}`)
              setDesignerOpen(false)
              setDesignerData(null)
              loadForms(selectedApp)
            } catch (err: any) {
              // e.g. "Form not deleted — table could not be dropped: … constraint …" — the form stays open
              const msg = err.response?.data?.message || err.response?.data?.error?.message || 'Failed to delete form'
              toast.error(msg, { duration: 10000 })
            }
          }}
        />
      )}

      <style>{`
        @keyframes popIn { from { opacity:0; transform:scale(.95) translateY(-8px) } to { opacity:1; transform:scale(1) translateY(0) } }
        @keyframes spin   { to { transform: rotate(360deg) } }
        select option { background:#fff; color:#111; }
        /* phones: toolbar wraps — full-width search, then the buttons */
        @media (max-width: 767px) {
          .forms-tb { width: 100%; }
          .forms-tb-search { flex: 1 1 100%; }
          .forms-tb-search input { width: 100% !important; box-sizing: border-box; }
        }
      `}</style>
    </div>
  )
}

// ── Per-form card shown inside the import dialog ─────────────────────────────
function ImportFormCard({ item, index, total, onToggleSkip, onReview }: {
  item:          ImportOldResult
  index:         number
  total:         number
  onToggleSkip:  () => void
  onReview:      () => void
}) {
  const [warningsOpen, setWarningsOpen] = useState(false)
  const { schema, warnings, error, skip } = item
  const hasError    = !!error
  const hasWarnings = warnings.length > 0 && !hasError

  const borderColor = hasError ? '#fca5a5' : skip ? '#e5e7eb' : '#86efac'
  const bgColor     = hasError ? '#fef2f2' : skip ? '#f9fafb' : '#f0fdf4'

  return (
    <div style={{
      border: `1px solid ${borderColor}`,
      borderRadius: 8,
      background: bgColor,
      opacity: skip ? 0.6 : 1,
      transition: 'all .15s',
    }}>
      {/* Card header row */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {/* Index badge */}
          {total > 1 && (
            <span style={{
              width: 20, height: 20, borderRadius: '50%', background: '#0747bd',
              color: '#fff', fontSize: 10, fontWeight: 700,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}>{index + 1}</span>
          )}
          <div>
            <span style={{ fontWeight: 700, fontSize: 13, color: hasError ? '#dc2626' : skip ? '#9ca3af' : '#111827', fontFamily: "'JetBrains Mono', monospace" }}>
              {schema.name}
            </span>
            <span style={{ fontSize: 12, color: '#6b7280', marginLeft: 8 }}>{schema.caption}</span>
          </div>
          {/* Status badge */}
          {hasError ? (
            <span style={{ fontSize: 10, background: '#fee2e2', color: '#dc2626', borderRadius: 4, padding: '2px 6px', fontWeight: 600 }}>ERROR</span>
          ) : skip ? (
            <span style={{ fontSize: 10, background: '#f3f4f6', color: '#9ca3af', borderRadius: 4, padding: '2px 6px', fontWeight: 600 }}>SKIP</span>
          ) : (
            <span style={{ fontSize: 10, background: '#dcfce7', color: '#166534', borderRadius: 4, padding: '2px 6px', fontWeight: 600 }}>READY</span>
          )}
        </div>

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {hasWarnings && (
            <button onClick={() => setWarningsOpen(o => !o)} style={{
              padding: '3px 8px', borderRadius: 5, border: '1px solid #fcd34d',
              background: '#fffbeb', color: '#92400e', fontSize: 11, fontWeight: 600,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
            }}>
              ⚠ {warnings.length} {warningsOpen ? '▲' : '▼'}
            </button>
          )}
          {!hasError && (
            <button onClick={onReview} style={{
              padding: '3px 10px', borderRadius: 5, border: '1px solid #0747bd',
              background: '#fff', color: '#0747bd', fontSize: 11, fontWeight: 600,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
            }}>Review</button>
          )}
          {!hasError && (
            <button onClick={onToggleSkip} style={{
              padding: '3px 10px', borderRadius: 5,
              border: `1px solid ${skip ? '#d1d5db' : '#e5e7eb'}`,
              background: skip ? '#f3f4f6' : '#fff',
              color: skip ? '#374151' : '#9ca3af',
              fontSize: 11, fontWeight: 600,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
            }}>{skip ? 'Include' : 'Skip'}</button>
          )}
        </div>
      </div>

      {/* Error message */}
      {hasError && (
        <div style={{ padding: '0 14px 10px', fontSize: 11, color: '#dc2626', display: 'flex', gap: 6 }}>
          <span>⚠</span><span>{error}</span>
        </div>
      )}

      {/* Inline stats row (only when not errored) */}
      {!hasError && (
        <div style={{
          display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)',
          padding: '0 14px 10px', gap: '4px 0',
        }}>
          {[
            ['Docs',    schema.documents?.length ?? 0],
            ['Fields',  schema.documents?.reduce((s: number, d: any) => s + (d.fields?.length ?? 0), 0) ?? 0],
            ['Tables',  schema.tables?.length ?? 0],
            ['Actions', schema.action?.length ?? 0],
            ['FillData',schema.fillData?.length ?? 0],
            ['Version', schema.version || '—'],
          ].map(([label, val]) => (
            <div key={label as string} style={{ fontSize: 11 }}>
              <div style={{ color: '#9ca3af', marginBottom: 1 }}>{label}</div>
              <div style={{ fontWeight: 700, color: '#374151', fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}>{val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Expandable warnings */}
      {warningsOpen && hasWarnings && (
        <div style={{
          margin: '0 14px 10px', padding: '8px 10px', borderRadius: 6,
          background: '#fffbeb', border: '1px solid #fcd34d',
          maxHeight: 140, overflowY: 'auto',
        }}>
          {warnings.map((w, i) => (
            <div key={i} style={{
              fontSize: 11, color: '#78350f', padding: '2px 0',
              borderBottom: i < warnings.length - 1 ? '1px solid rgba(0,0,0,.05)' : 'none',
            }}>• {w}</div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Custom checkbox ──────────────────────────────────────────────────────────
function CssCheckbox({ checked, indeterminate, onChange }: {
  checked: boolean; indeterminate?: boolean; onChange: () => void
}) {
  const active = checked || indeterminate
  return (
    <div onClick={onChange} style={{
      width: 16, height: 16, borderRadius: 4, cursor: 'pointer', flexShrink: 0,
      border: `1.5px solid ${active ? '#0747bd' : '#d1d5db'}`,
      background: active ? '#0747bd' : '#fff',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      transition: 'all .12s',
    }}>
      {checked && !indeterminate && (
        <svg width="9" height="7" viewBox="0 0 9 7" fill="none">
          <path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )}
      {indeterminate && (
        <svg width="8" height="2" viewBox="0 0 8 2" fill="none">
          <path d="M1 1H7" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
        </svg>
      )}
    </div>
  )
}

function ToolBtn({ label, primary, onClick }: { label: string; primary?: boolean; onClick: () => void }) {
  const [hover, setHover] = useState(false)
  return (
    <button onClick={onClick} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      style={{
        padding: '7px 14px', borderRadius: 7, cursor: 'pointer', fontSize: 13,
        fontWeight: primary ? 600 : 500, fontFamily: "'Outfit', sans-serif",
        border: primary ? 'none' : '1px solid #d1d5db',
        background: primary ? (hover ? '#0636a0' : '#0747bd') : (hover ? '#f9fafb' : '#fff'),
        color: primary ? '#fff' : '#374151', transition: 'all .15s', whiteSpace: 'nowrap',
      }}>
      {label}
    </button>
  )
}

function PageBtn({ label, active, disabled, onClick }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} disabled={disabled}
      style={{
        width: 30, height: 30, borderRadius: 6, border: 'none',
        background: active ? '#0747bd' : 'transparent',
        color: active ? '#fff' : disabled ? '#d1d5db' : '#6b7280',
        fontWeight: active ? 700 : 400, fontSize: 13,
        cursor: disabled ? 'default' : 'pointer',
        fontFamily: "'Outfit', sans-serif",
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
      {label}
    </button>
  )
}