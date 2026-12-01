/**
 * gridExcel.ts — Export a grid DC to Excel, and read an Excel / CSV file back into grid rows.
 *
 * Enabled per DC in css-dev → DC properties: "Allow Export" / "Allow Import" (+ Import mode).
 *  • Export: visible columns, captions as headers; list fields as their text; dates dd-mm-yyyy.
 *  • Import: the first row is the header; a column matches a field by caption OR field name
 *    (case / spaces ignored). List (Select) fields are matched against their options by text
 *    or id; values that match nothing are left empty and reported. Calculated fields are
 *    skipped — the grid recalculates them.
 */
import * as XLSX from 'xlsx'
import { queryData } from '../../api'

type AnyField = Record<string, any>

const norm = (s: any) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const isCalculated = (f: AnyField) => f.exprMode === 'expr' && f.isCalculated !== false
const isSqlCalculated = (f: AnyField) => f.exprMode === 'sql' && !!String(f.sql?.sql ?? '').trim() && f.isCalculated !== false
/** Why a field is never taken from the file ('' = importable). */
function notImportable(f: AnyField): string {
  if (isCalculated(f)) return 'calculated'
  if (isSqlCalculated(f)) return 'calculated by SQL'
  if (f.modeOfEntry === 'AutoGenerate') return 'auto-generated'
  if (f.modeOfEntry === 'Image' || f.modeOfEntry === 'Attachment') return String(f.modeOfEntry).toLowerCase()
  return ''
}
/** Value of `col` in an option object (exact key, then case-insensitive). */
const optCol = (o: any, col: string) => o == null || typeof o !== 'object' ? undefined
  : col in o ? o[col] : Object.entries(o).find(([k]) => k.toLowerCase() === String(col).toLowerCase())?.[1]
const isLinkField = (f: AnyField) => /^(subno|subkey)dc\d+$/i.test(String(f.name))

/** Columns shown in the grid (and therefore exported). */
export function exportColumns(fields: AnyField[]): AnyField[] {
  return fields.filter(f => !f.hidden && !isLinkField(f))
}

const p2 = (n: number) => String(n).padStart(2, '0')
function toDisplayDate(v: any): string {
  if (!v) return ''
  const d = v instanceof Date ? v : new Date(String(v).length === 10 ? `${v}T00:00:00` : v)
  return isNaN(d.getTime()) ? String(v) : `${p2(d.getDate())}-${p2(d.getMonth() + 1)}-${d.getFullYear()}`
}

function cellValue(f: AnyField, v: any): any {
  if (v === null || v === undefined) return ''
  if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) return String(v.label ?? v.value ?? '')
  if (f.fieldType === 'numeric') { const n = Number(v); return Number.isFinite(n) ? n : '' }
  if (f.fieldType === 'date' || f.fieldType === 'datetime') return toDisplayDate(v)
  if (f.fieldType === 'binary') {
    if (v === true || v === 'T' || v === 'true') return f.trueCaption || 'Yes'
    if (v === false || v === 'F' || v === 'false') return f.falseCaption || 'No'
  }
  return String(v)
}

/**
 * Download the grid rows as an .xlsx file. `columns` = the grid's own column list (same order
 * and hidden state as on screen); without it, the DC's visible fields in schema order.
 */
export function exportGridToExcel(doc: AnyField, rows: any[], fileBase: string, columns?: AnyField[]): number {
  const cols = (columns && columns.length ? columns : exportColumns(doc.fields ?? [])).filter(f => !isLinkField(f))
  const aoa: any[][] = [cols.map(f => f.caption || f.name)]
  for (const r of rows) aoa.push(cols.map(f => cellValue(f, r?.[f.name])))
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = cols.map((_f, i) => ({ wch: Math.min(40, Math.max(8, ...aoa.map(row => String(row[i] ?? '').length + 2))) }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, String(doc.caption || doc.name || 'Sheet1').slice(0, 31).replace(/[\\/?*[\]:]/g, ' '))
  const stamp = (() => { const d = new Date(); return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}` })()
  XLSX.writeFile(wb, `${fileBase.replace(/[^\w.-]+/g, '_')}_${stamp}.xlsx`)
  return rows.length
}

// ── Import ───────────────────────────────────────────────────────────────────

export interface ImportIssue { row: number; column: string; message: string }
export interface ImportResult { rows: Record<string, any>[]; issues: ImportIssue[]; matched: string[]; ignored: string[] }

function toIsoDate(v: any): string | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`
  const s = String(v).trim()
  let m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/)             // dd-mm-yyyy
  if (m) return `${m[3]}-${p2(+m[2])}-${p2(+m[1])}`
  m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)                  // yyyy-mm-dd
  if (m) return `${m[1]}-${p2(+m[2])}-${p2(+m[3])}`
  return null
}

/** Options of a list field (list type or SQL), cached per parameter set. */
async function optionsFor(f: AnyField, rowCtx: Record<string, any>, svc: any, allFields: AnyField[],
                          cache: Map<string, any[]>): Promise<any[]> {
  if (f.listType === 'list' || (!f.sql?.sql && f.paramList)) {
    return String(f.paramList ?? '').split(',').map(s => s.trim()).filter(Boolean).map(item => {
      const [val, lbl] = item.includes(':') ? item.split(':') : [item, item]
      return { value: val.trim(), label: (lbl ?? val).trim() }
    })
  }
  const sql = String(f.sql?.sql ?? '')
  if (!sql.trim()) return (svc.fieldOptions?.[f.name] ?? []) as any[]
  const names = [...new Set((sql.match(/(?<!:):([A-Za-z_]\w*)/g) ?? []).map(x => x.slice(1)))]
  const params: Record<string, any> = {}, types: Record<string, string> = {}
  for (const n of names) {
    const fld = allFields.find(x => String(x.name).toLowerCase() === n.toLowerCase())
    const t = fld?.fieldType === 'numeric' ? 'numeric' : fld?.fieldType === 'date' ? 'date' : 'character'
    let v = rowCtx[n] ?? svc.values?.[n] ?? svc.appVars?.[n] ?? null
    if (v && typeof v === 'object' && 'value' in v) v = t === 'character' ? (v.label ?? v.value) : v.value
    params[n] = v === '' ? null : v; types[n] = t
  }
  const key = `${f.name}|${JSON.stringify(params)}`
  if (cache.has(key)) return cache.get(key)!
  let opts: any[] = []
  try {
    const res: any = await queryData(svc.appName, sql, params, types)
    const rows: any[] = res?.data?.rows ?? res?.data?.data ?? []
    opts = rows.map(r => { const ks = Object.keys(r); return { ...r, value: r[ks[0]], label: r[ks[1]] ?? r[ks[0]] } })
  } catch { opts = [] }
  cache.set(key, opts)
  return opts
}

/**
 * Read an .xlsx / .xls / .csv file into rows of `doc` (plain values; the caller adds defaults,
 * keys and expressions). Rows that are completely empty are skipped.
 */
export async function readGridFile(file: File, doc: AnyField, svc: any): Promise<ImportResult> {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array', cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const table: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: false }) as any[][]
  if (!table.length) return { rows: [], issues: [{ row: 0, column: '', message: 'The file is empty' }], matched: [], ignored: [] }

  const fields: AnyField[] = doc.fields ?? []
  const allFields: AnyField[] = (svc.schema?.documents ?? []).flatMap((d: any) => d.fields ?? [])
  const header = table[0].map((h: any) => String(h ?? '').trim())
  // header column → field (caption or name); calculated / generated / link fields are not imported
  const headerField = header.map(h => {
    const k = norm(h)
    if (!k) return null
    return fields.find(x => norm(x.caption) === k) ?? fields.find(x => norm(x.name) === k) ?? null
  })
  const colField: (AnyField | null)[] = headerField.map(f => f && !isLinkField(f) && !notImportable(f) ? f : null)
  const matched = header.filter((_, i) => colField[i])
  // reported with the reason; row-link key columns (SUBNO / subkey…) are skipped silently
  const ignored = header.map((h, i) => {
    if (!h || colField[i]) return ''
    const f = headerField[i]
    if (f && isLinkField(f)) return ''
    return f ? `${h} (${notImportable(f)})` : `${h} (no such field)`
  }).filter(Boolean)
  const fillFields = fields.filter(f => f.modeOfEntry === 'Fill' && f.fillSource && f.fillTarget)

  const issues: ImportIssue[] = []
  const cache = new Map<string, any[]>()
  const out: Record<string, any>[] = []
  // process columns in the grid's field order, so a list field's SQL can use values set before it
  const order = colField.map((f, i) => ({ f, i })).filter(x => x.f)
    .sort((a, b) => fields.indexOf(a.f!) - fields.indexOf(b.f!))

  for (let r = 1; r < table.length; r++) {
    const line = table[r] ?? []
    if (line.every(v => v === '' || v === null || v === undefined)) continue
    const row: Record<string, any> = {}
    for (const { f, i } of order) {
      const fld = f!, raw = line[i], col = header[i]
      if (raw === '' || raw === null || raw === undefined) continue
      if (fld.modeOfEntry === 'Select') {
        const text = raw instanceof Date ? toDisplayDate(raw) : String(raw).trim()
        const opts = await optionsFor(fld, row, svc, allFields, cache)
        const t = text.toLowerCase()
        const hit = opts.find(o => String(o.label ?? '').trim().toLowerCase() === t)
                 ?? opts.find(o => String(o.value ?? '').trim().toLowerCase() === t)
        if (hit) row[fld.name] = hit
        else issues.push({ row: r + 1, column: col, message: `"${text}" is not in the list` })
      } else if (fld.fieldType === 'numeric') {
        const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim())
        if (Number.isFinite(n)) row[fld.name] = n
        else issues.push({ row: r + 1, column: col, message: `"${raw}" is not a number` })
      } else if (fld.fieldType === 'date' || fld.fieldType === 'datetime') {
        const d = toIsoDate(raw)
        if (d) row[fld.name] = d
        else issues.push({ row: r + 1, column: col, message: `"${raw}" is not a date (use dd-mm-yyyy)` })
      } else if (fld.fieldType === 'binary') {
        const s = String(raw).trim().toLowerCase()
        row[fld.name] = [String(fld.trueCaption || 'yes').toLowerCase(), 'yes', 'true', 't', '1'].includes(s) ? (fld.trueCaption || 'Yes')
          : (fld.falseCaption || 'No')
      } else {
        row[fld.name] = raw instanceof Date ? toDisplayDate(raw) : String(raw)
      }
    }
    // Fill fields: copy the fill column of their source's option — exactly like choosing the
    // source on screen. The source may be in this row or in the header. File value only as fallback.
    for (const ff of fillFields) {
      const src = row[ff.fillSource] ?? svc.values?.[ff.fillSource]
      const v = optCol(src, ff.fillTarget)
      if (v !== undefined && v !== null && v !== '') row[ff.name] = v
    }
    ;(row as any).__line = r + 1
    out.push(row)
  }
  return { rows: out, issues, matched, ignored }
}