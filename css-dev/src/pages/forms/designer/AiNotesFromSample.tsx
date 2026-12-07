// Form Properties → "Fill from invoice — notes for the AI": 📎 write the notes from sample bills.
// The designer attaches one or more sample bills (PDF / photo) of this screen's suppliers; the server
// (POST /:app/ai/extract-notes, Build Access) has Claude read them with the form's header fields and
// calculations and returns general notes ("Caption = where it is on such bills / what it means") plus the
// values it read from the first sample, shown here as a preview of the mapping. The designer replaces or
// appends the notes, edits them, and saves the form as usual (form.aiFillHint) — nothing is saved here.
import { useRef, useState, type CSSProperties } from 'react'
import toast from 'react-hot-toast'
import api from '../../../api'
import { useAuthStore } from '../../../store/auth'
import type { IDocumentData, IField } from '../../../types/form'

const TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_FILES = 4, MAX_BYTES = 8 * 1024 * 1024

const toB64 = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file)
})

// the fields css-app Fill from invoice fills (same rule as css-app voicePrefill editable)
const editable = (f: IField) => {
  const x = f as any
  return !!f.name && f.name !== 'recid' && !f.hidden && !f.readonly && f.modeOfEntry !== 'AutoGenerate' && f.modeOfEntry !== 'Fill'
    && x.exprMode !== 'sql' && !(x.exprMode === 'expr' && f.expression && x.isCalculated !== false)
}

interface Result { notes: string; values: Record<string, string>; unclear: string; files: string[] }

export default function AiNotesFromSample({ caption, docs, notes, onApply }: {
  caption: string; docs: IDocumentData[]; notes: string; onApply: (notes: string) => void
}) {
  const app = useAuthStore(s => s.app)
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)

  const header = docs.filter(d => !d.asGrid && !d.hidden)
  const fields = header.flatMap(d => d.fields).filter(editable)

  const run = async (list: FileList | null) => {
    const picked = Array.from(list || [])
    if (!picked.length || busy) return
    if (picked.length > MAX_FILES) { toast.error(`Pick up to ${MAX_FILES} sample bills`); return }
    const bad = picked.find(f => !TYPES.includes(f.type))
    if (bad) { toast.error(`${bad.name}: pick a PDF or a photo (PNG, JPG, WEBP)`); return }
    const big = picked.find(f => f.size > MAX_BYTES)
    if (big) { toast.error(`${big.name} is larger than 8 MB`); return }
    if (!fields.length) { toast.error('This form has no header fields to fill'); return }
    const names = fields.map(f => f.name)
    const calc = header.flatMap(d => d.fields)
      .filter(f => !f.hidden && !fields.includes(f) && f.expression && names.some(n => new RegExp(`\\b${n}\\b`, 'i').test(String(f.expression))))
      .slice(0, 30).map(f => ({ name: f.name, caption: String(f.caption || f.name).trim(), expression: String(f.expression).slice(0, 300) }))
    setBusy(true)
    const tid = toast.loading(`Reading ${picked.length} sample bill${picked.length > 1 ? 's' : ''}…`)
    try {
      const { data } = await api.post(`/api/app-users/${app}/ai/extract-notes`, {
        files: await Promise.all(picked.map(async f => ({ name: f.name, media_type: f.type, data: await toB64(f) }))),
        fields: fields.map(f => {
          const x = f as any
          const select = f.modeOfEntry === 'Select'
          const lv = x.listValue
          const options = select && (x.selectMode === 'list' || !x.sql?.sql)
            ? (Array.isArray(lv) ? lv : String(lv || '').split(',')).map((s: any) => String(s).trim()).filter(Boolean)
            : []
          return {
            name: f.name, caption: String(f.caption || f.name).trim(),
            type: select ? 'select' : f.fieldType === 'numeric' ? 'number' : (f.fieldType === 'date' || f.fieldType === 'datetime') ? 'date' : 'text',
            options: options.length && options.length <= 60 ? options : undefined,
            source: select && !options.length ? 'dropdown from a master table' : undefined,
          }
        }),
        calc, caption, hint: notes || undefined,
      })
      if (!data?.status) throw new Error(data?.message || 'No notes returned')
      setResult({ notes: String(data.notes || ''), values: data.values || {}, unclear: String(data.unclear || ''), files: picked.map(f => f.name) })
      toast.success('Notes ready — check them and Replace or Append', { id: tid })
    } catch (e: any) {
      toast.error('Could not read the sample bills: ' + (e?.response?.data?.message || e?.message || 'unknown error'), { id: tid })
    } finally { setBusy(false) }
  }

  const btn = (primary?: boolean): CSSProperties => ({
    padding: '5px 12px', fontSize: 12, borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${primary ? '#2563eb' : '#d1d5db'}`, background: primary ? '#2563eb' : '#fff', color: primary ? '#fff' : '#374151',
  })
  const capOf = (n: string) => String(fields.find(f => f.name === n)?.caption || n).trim()

  return (
    <div style={{ marginTop: 8 }}>
      <input ref={fileRef} type="file" multiple hidden accept={TYPES.join(',')}
        onChange={e => { const l = e.target.files; void run(l).finally(() => { if (fileRef.current) fileRef.current.value = '' }) }} />
      <button type="button" style={btn()} disabled={busy} onClick={() => fileRef.current?.click()}
        title="Attach 1–4 sample bills of this screen's suppliers (PDF or photo); the AI writes the notes from them">
        {busy ? 'Reading…' : '📎 Write notes from sample bills'}
      </button>

      {result && (
        <div style={{ marginTop: 10, border: '1px solid #bfdbfe', background: '#f8fbff', borderRadius: 8, padding: 12 }}>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>Suggested notes from {result.files.join(', ')} — edit after applying if needed</div>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12.5, lineHeight: 1.5, color: '#111827', fontFamily: 'inherit', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, padding: '8px 10px' }}>{result.notes || '(no notes)'}</pre>

          {Object.keys(result.values).length > 0 && (
            <>
              <div style={{ fontSize: 12, color: '#6b7280', margin: '10px 0 4px' }}>Read from the first sample with these notes</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <tbody>
                  {fields.filter(f => result.values[f.name] !== undefined).map(f => (
                    <tr key={f.name} style={{ borderTop: '1px solid #e5e7eb' }}>
                      <td style={{ padding: '4px 8px 4px 0', color: '#374151', width: '40%' }}>{capOf(f.name)}</td>
                      <td style={{ padding: '4px 0', color: '#111827' }}>{result.values[f.name]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {result.unclear && <div style={{ fontSize: 12, color: '#b45309', marginTop: 8 }}>⚠ {result.unclear}</div>}

          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" style={btn(true)} onClick={() => { onApply(result.notes); setResult(null); toast.success('Notes replaced — save the form to keep them') }}>Replace notes</button>
            <button type="button" style={btn()} disabled={!notes.trim()} onClick={() => { onApply(`${notes.trim()}\n${result.notes}`); setResult(null); toast.success('Notes appended — save the form to keep them') }}>Append</button>
            <button type="button" style={btn()} onClick={() => setResult(null)}>Discard</button>
          </div>
        </div>
      )}
    </div>
  )
}
