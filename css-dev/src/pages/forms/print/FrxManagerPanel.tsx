import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../../store/auth'
import { frxList, frxDownload, frxUpload, frxDelete, frxTicket, frxSetOutput, frxImportFr3 } from '../../../api'
import { makeZip } from './makeZip'
import { FRX_HELPER_FILES } from './frxHelperFiles'

/**
 * FastReport (.frx) reports of this form.
 * Design happens in the free desktop FastReport Designer (Community Designer for
 * FastReport OpenSource); this panel downloads / uploads / deletes the files in
 * the ReportServer reports folder:  <REPORT_FRX_DIR>/<app>/<form>/<name>.frx
 * Uploaded reports appear in css-app's Print menu for this form.
 */
type FrxOutput = 'default' | 'pdf' | 'html'
interface FrxFile { name: string; file: string; size: number; modified: string; output?: FrxOutput }

const NAME_RE = /^[A-Za-z0-9_\- ]{1,100}$/

/** Minimal valid FastReport report: title, page header, data band, page footer. */
function blankFrx(title: string) {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `<?xml version="1.0" encoding="utf-8"?>
<Report ScriptLanguage="CSharp" ReportInfo.Name="${esc(title)}" ReportInfo.Created="${now}" ReportInfo.Modified="${now}">
  <Dictionary/>
  <ReportPage Name="Page1" PaperWidth="210" PaperHeight="297" LeftMargin="10" TopMargin="10" RightMargin="10" BottomMargin="10">
    <ReportTitleBand Name="ReportTitle1" Width="718.2" Height="37.8">
      <TextObject Name="Title" Width="718.2" Height="28.35" Text="${esc(title)}" HorzAlign="Center" VertAlign="Center" Font="Arial, 14pt, style=Bold"/>
    </ReportTitleBand>
    <PageHeaderBand Name="PageHeader1" Top="41.8" Width="718.2" Height="28.35"/>
    <DataBand Name="Data1" Top="74.15" Width="718.2" Height="18.9"/>
    <PageFooterBand Name="PageFooter1" Top="97.05" Width="718.2" Height="18.9">
      <TextObject Name="PageNo" Width="718.2" Height="18.9" Text="Page [Page#] of [TotalPages#]" HorzAlign="Right" Font="Arial, 8pt"/>
    </PageFooterBand>
  </ReportPage>
</Report>
`
}

export default function FrxManagerPanel({ formName, formCaption }: { formName: string; formCaption?: string }) {
  const app = useAuthStore(s => s.app) || ''
  const [files, setFiles]     = useState<FrxFile[]>([])
  const [dir, setDir]         = useState('')
  const [defaultOutput, setDefaultOutput] = useState<'pdf' | 'html'>('pdf')
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState<string | null>(null)
  const [busy, setBusy]       = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const fr3Input  = useRef<HTMLInputElement>(null)
  type ImportResult = { file: string; ok: boolean; name?: string; schema?: string; replaced?: boolean; warnings: string[]; error?: string }
  const [importing, setImporting] = useState<{ done: number; total: number; current: string } | null>(null)
  const [importResults, setImportResults] = useState<ImportResult[] | null>(null)
  const replaceTarget = useRef<string | null>(null)

  const load = useCallback(async () => {
    if (!app || !formName) return
    setLoading(true); setError(null)
    try {
      const { data } = await frxList(app, formName)
      setFiles(data.files || []); setDir(data.dir || ''); setDefaultOutput(data.defaultOutput === 'html' ? 'html' : 'pdf')
    } catch (e: any) {
      setError(e?.response?.data?.message || 'Could not load reports')
    } finally { setLoading(false) }
  }, [app, formName])
  useEffect(() => { load() }, [load])
  // Coming back from the Designer → refresh (sizes / modified times change on every Save)
  useEffect(() => {
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  // Built in the browser from embedded files. (A static .zip was unreliable: when it
  // was missing from the deployed /develop folder, the SPA fallback returned
  // index.html under the .zip name → Windows "the compressed folder is empty".)
  const downloadHelper = () => saveBlob(makeZip(FRX_HELPER_FILES), 'CSSFrxHelper.zip')
  const openInDesigner = async (f: FrxFile) => {
    setBusy(f.name)
    try {
      const { data } = await frxTicket(app, formName, f.name, window.location.origin)
      // Custom protocol → Windows hands the link to the CSS FastReport Helper
      window.location.href = data.url
      toast(`Opening "${f.name}" in FastReport Designer… Every Save uploads automatically.`, { icon: '🖊', duration: 7000 })
    } catch (e: any) { toast.error(e?.response?.data?.message || 'Could not open in Designer') }
    finally { setBusy(null) }
  }

  const saveBlob = (blob: Blob, name: string) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const changeOutput = async (f: FrxFile, output: FrxOutput) => {
    const prev = f.output ?? 'default'
    setFiles(fs => fs.map(x => x.file === f.file ? { ...x, output } : x))   // optimistic
    try {
      await frxSetOutput(app, formName, f.name, output)
      const eff = output === 'default' ? defaultOutput : output
      toast.success(`"${f.name}" will print as ${eff.toUpperCase()}`)
    } catch (e: any) {
      setFiles(fs => fs.map(x => x.file === f.file ? { ...x, output: prev } : x))
      toast.error(e?.response?.data?.message || 'Could not save the setting')
    }
  }

  const download = async (f: FrxFile) => {
    setBusy(f.name)
    try { const { data } = await frxDownload(app, formName, f.name); saveBlob(data, f.file) }
    catch (e: any) {
      // responseType 'blob': the server's error JSON arrives as a Blob — read it for the real reason
      let msg = e?.response?.data?.message
      const body = e?.response?.data
      if (!msg && body instanceof Blob) { try { msg = JSON.parse(await body.text())?.message } catch { /* not JSON */ } }
      toast.error(msg || 'Download failed')
    }
    finally { setBusy(null) }
  }

  const upload = async (file: File, name: string) => {
    if (!/\.frx$/i.test(file.name)) { toast.error('Choose a .frx file'); return }
    if (!NAME_RE.test(name)) { toast.error('Report name: letters, numbers, space, _ or - only'); return }
    const exists = files.some(f => f.name.toLowerCase() === name.toLowerCase())
    if (exists && replaceTarget.current === null && !window.confirm(`"${name}" already exists. Replace it? (the old file is kept in _backup)`)) return
    setBusy(name)
    try {
      const { data } = await frxUpload(app, formName, file, name)
      toast.success(data.replaced ? `"${name}" replaced` : `"${name}" uploaded`)
      load()
    } catch (e: any) { toast.error(e?.response?.data?.message || 'Upload failed') }
    finally { setBusy(null); replaceTarget.current = null }
  }

  // ── Axpert / FastReport VCL (.fr3) → .frx, several files at once ──────────
  const onPickFr3 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []).filter(f => /\.fr3$/i.test(f.name)); e.target.value = ''
    if (!list.length) { toast.error('Choose .fr3 files'); return }
    const clash = list.filter(f => files.some(x => x.name.toLowerCase() === f.name.replace(/\.fr3$/i, '').toLowerCase()))
    if (clash.length && !window.confirm(`${clash.map(f => f.name).join(', ')} already exist as .frx. Replace them? (old files kept in _backup)`)) return
    const results: ImportResult[] = []
    for (let i = 0; i < list.length; i++) {
      setImporting({ done: i, total: list.length, current: list[i].name })
      try {
        const { data } = await frxImportFr3(app, formName, list[i])
        results.push({ file: list[i].name, ok: true, name: data.name, schema: data.schema, replaced: data.replaced, warnings: data.warnings || [] })
      } catch (err: any) {
        results.push({ file: list[i].name, ok: false, warnings: [], error: err?.response?.data?.message || err?.message || 'Import failed' })
      }
    }
    setImporting(null); setImportResults(results); load()
  }

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    const name = replaceTarget.current ?? file.name.replace(/\.frx$/i, '').replace(/[^A-Za-z0-9_\- ]/g, '_').slice(0, 100)
    upload(file, name)
  }

  const createBlank = async () => {
    const name = window.prompt('New report name (letters, numbers, space, _ or -):', formCaption || formName)
    if (!name) return
    if (!NAME_RE.test(name.trim())) { toast.error('Invalid name'); return }
    if (files.some(f => f.name.toLowerCase() === name.trim().toLowerCase())) { toast.error('A report with this name already exists'); return }
    const blob = new Blob([blankFrx(formCaption || name)], { type: 'application/xml' })
    await upload(new File([blob], `${name.trim()}.frx`), name.trim())
  }

  const remove = async (f: FrxFile) => {
    if (!window.confirm(`Delete "${f.name}"? A copy is kept in _backup on the server.`)) return
    setBusy(f.name)
    try { await frxDelete(app, formName, f.name); toast.success('Deleted'); load() }
    catch (e: any) { toast.error(e?.response?.data?.message || 'Delete failed') }
    finally { setBusy(null) }
  }

  const S = st
  return (
    <div style={{ flex: 1, overflow: 'auto', padding: 24, background: '#f3f4f6' }}>
      <div style={{ maxWidth: 900, margin: '0 auto' }}>
        <div style={S.card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#111827' }}>FastReport reports (.frx)</div>
              <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>
                Server folder: <code style={S.code}>{dir || `${app}/${formName}`}</code> · shown in css-app's Print menu for this form
              </div>
            </div>
            <button style={S.btn} onClick={load} disabled={loading}>↻ Refresh</button>
            <button style={S.btn} onClick={createBlank}>+ Blank report</button>
            <button style={S.btn} disabled={!!importing} onClick={() => fr3Input.current?.click()}
              title="Convert old Axpert desktop reports (FastReport VCL .fr3) to .frx">
              {importing ? `Converting ${importing.done + 1}/${importing.total}…` : '⇪ Import .fr3 (Axpert)'}
            </button>
            <input ref={fr3Input} type="file" accept=".fr3" multiple style={{ display: 'none' }} onChange={onPickFr3} />
            <button style={S.primary} onClick={() => { replaceTarget.current = null; fileInput.current?.click() }}>⬆ Upload .frx</button>
            <input ref={fileInput} type="file" accept=".frx" style={{ display: 'none' }} onChange={onPick} />
          </div>

          {error ? (
            <div style={{ padding: 14, borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>{error}</div>
          ) : loading ? (
            <div style={{ padding: 20, color: '#6b7280', fontSize: 13 }}>Loading…</div>
          ) : files.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>
              No FastReport reports for this form yet. Upload a .frx, or start from “+ Blank report”.
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ textAlign: 'left', color: '#6b7280', fontSize: 11, textTransform: 'uppercase' }}>
                <th style={S.th}>Report</th><th style={S.th} title="How css-app shows this report">Output</th><th style={S.th}>Size</th><th style={S.th}>Modified</th><th style={{ ...S.th, textAlign: 'right' }}>Actions</th>
              </tr></thead>
              <tbody>
                {files.map(f => (
                  <tr key={f.file} style={{ borderTop: '1px solid #e5e7eb' }}>
                    <td style={S.td}><span style={{ fontWeight: 600, color: '#111827' }}>{f.name}</span></td>
                    <td style={S.td}>
                      <select value={f.output ?? 'default'} onChange={e => changeOutput(f, e.target.value as FrxOutput)}
                        title={'PDF: pages as images (exact look).\nHTML: real, selectable text; print / Save as PDF from the browser.'}
                        style={{ padding: '4px 6px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 12,
                                 background: '#fff', color: '#111827', width: 'auto', outline: 'none', cursor: 'pointer',
                                 appearance: 'auto', WebkitAppearance: 'menulist' }}>   {/* index.css sets appearance:none on every select */}
                        <option value="default">Default ({defaultOutput.toUpperCase()})</option>
                        <option value="pdf">PDF</option>
                        <option value="html">HTML</option>
                      </select>
                    </td>
                    <td style={S.td}>{(f.size / 1024).toFixed(1)} KB</td>
                    <td style={S.td}>{new Date(f.modified).toLocaleString()}</td>
                    <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button style={{ ...S.btn, borderColor: '#2563eb', color: '#2563eb', fontWeight: 600 }} disabled={busy === f.name}
                        onClick={() => openInDesigner(f)} title="Needs the CSS FastReport Helper (Windows) — see below">🖊 Open in Designer</button>{' '}
                      <button style={S.btn} disabled={busy === f.name} onClick={() => download(f)}>⬇ Download</button>{' '}
                      <button style={S.btn} disabled={busy === f.name} onClick={() => { replaceTarget.current = f.name; fileInput.current?.click() }}>⬆ Replace</button>{' '}
                      <button style={{ ...S.btn, color: '#b91c1c' }} disabled={busy === f.name} onClick={() => remove(f)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {importResults && (
          <div onMouseDown={e => { if (e.target === e.currentTarget) setImportResults(null) }} style={{
            position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(17,24,39,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ ...S.card, width: 760, maxWidth: 'calc(100vw - 40px)', maxHeight: '80vh', overflow: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#111827', flex: 1 }}>
                  .fr3 import — {importResults.filter(r => r.ok).length} of {importResults.length} converted
                </div>
                <button style={S.btn} onClick={() => setImportResults(null)}>Close</button>
              </div>
              {importResults.map(r => (
                <div key={r.file} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 12, marginBottom: 10 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: r.warnings.length || r.error ? 8 : 0 }}>
                    <span style={{ fontSize: 16 }}>{!r.ok ? '❌' : r.schema === 'ok' ? '✅' : '⚠️'}</span>
                    <b style={{ color: '#111827' }}>{r.file}</b>
                    {r.ok && <span style={{ fontSize: 12, color: '#6b7280' }}>→ {r.name}.frx{r.replaced ? ' (replaced)' : ''} · columns {r.schema === 'ok' ? 'read from database' : 'NOT read'}</span>}
                  </div>
                  {r.error && <div style={{ color: '#b91c1c', fontSize: 13 }}>{r.error}</div>}
                  {r.warnings.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#374151', lineHeight: 1.6 }}>
                      {r.warnings.map((w, k) => <li key={k} style={{ color: /could not be read|Oracle syntax/.test(w) ? '#b45309' : undefined }}>{w}</li>)}
                    </ul>
                  )}
                </div>
              ))}
              <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4, lineHeight: 1.6 }}>
                Next: <b>🖊 Open in Designer</b> on each converted report, check the items above, press <b>Preview</b>, then <b>Save</b>.
                Queries keep their SQL; <code style={S.code}>:DOCID</code> gets its value from the form's <code style={S.code}>docid</code>.
              </div>
            </div>
          </div>
        )}

        <div style={{ ...S.card, marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#111827', flex: 1 }}>Open in Designer — one-time setup (Windows)</div>
            <button onClick={downloadHelper} style={S.primary}>⬇ CSS FastReport Helper (.zip)</button>
          </div>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: '#374151', lineHeight: 1.8 }}>
            <li>Install the free <b>FastReport Community Designer</b> (FastReport OpenSource).</li>
            <li>Download the <b>CSS FastReport Helper</b>, unzip it, and double-click <code style={S.code}>install.bat</code> (no admin needed).</li>
            <li>Click <b>🖊 Open in Designer</b> on a report. Allow the browser prompt (tick “Always allow”).</li>
            <li>Design and press <b>Save</b> in the Designer — each Save is uploaded to the server automatically
              (previous version kept in <code style={S.code}>_backup</code>). Close the Designer when done.</li>
            <li>In css-app, open a saved record of this form → <b>Print</b> → choose the report.</li>
          </ol>
          <div style={{ fontSize: 12, color: '#6b7280', marginTop: 10 }}>
            Without the helper: <b>Download</b> → edit in the Designer → <b>Replace</b>. The first time, the helper asks for the
            Designer .exe if it cannot find it. Links are valid for one report and expire after a few hours.
          </div>
        </div>
      </div>
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  card: { background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, padding: 18 },
  btn: { padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer' },
  primary: { padding: '7px 14px', border: 'none', borderRadius: 6, background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' },
  th: { padding: '6px 8px', fontWeight: 600 },
  td: { padding: '8px', color: '#374151' },
  code: { fontFamily: 'monospace', background: '#f3f4f6', padding: '1px 5px', borderRadius: 4, color: '#111827' },
}