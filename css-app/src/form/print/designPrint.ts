/**
 * Runtime for visual print designs (css-dev → Form Designer → Print tab).
 * Builds the data object from the live FormService and prints via the browser.
 */
import type { IPrintDesign } from './printTypes'
import { normalizeDesign, sqlParamNames } from './printTypes'
import { queryData, apiInstance } from '../../api'
import { renderPrintHtml, nowStamp, type PrintData } from './printRender'
import { mergeBundleHtml } from './bundlePrint'

export const DESIGN_PREFIX = 'design:'

export function getPrintDesigns(svc: any): IPrintDesign[] {
  const list = svc?.schema?.printDesigns
  return Array.isArray(list) ? list.filter((d: any) => d && d.id) : []
}

/** Find by id, name or caption (scheme: print('invoice') works with the design name). */
export function findPrintDesign(svc: any, key: string): IPrintDesign | null {
  const k = String(key ?? '').replace(DESIGN_PREFIX, '').trim().toLowerCase()
  if (!k) return null
  return getPrintDesigns(svc).find(d =>
    d.id.toLowerCase() === k || String(d.name).toLowerCase() === k || String(d.caption).toLowerCase() === k) ?? null
}

/** Resolve a raw FK id to its option label (Select fields stored as ids). */
function labelFor(svc: any, fieldName: string, raw: any): any {
  if (raw === null || raw === undefined || raw === '') return raw
  if (typeof raw === 'object') return raw
  const opts: any[] = svc?.fieldOptions?.[fieldName] ?? []
  if (!opts.length) return raw
  const hit = opts.find(o => String(o?.value ?? '') === String(raw))
  return hit ? (hit.label ?? raw) : raw
}

/**
 * Full option row for a Select value: stored option object and/or the matching entry
 * of svc.fieldOptions (which keeps every SQL column). Plain values stay as they are.
 */
function optionFor(svc: any, fieldName: string, raw: any): any {
  if (raw === null || raw === undefined || raw === '') return raw
  const opts: any[] = svc?.fieldOptions?.[fieldName] ?? []
  const id = typeof raw === 'object' && !Array.isArray(raw) ? raw.value : raw
  const hit = opts.length && id !== undefined && id !== null ? opts.find(o => String(o?.value ?? '') === String(id)) : null
  if (typeof raw === 'object' && !Array.isArray(raw)) return hit ? { ...hit, ...raw } : raw
  return hit ? { ...hit } : raw
}

export function buildPrintData(svc: any, design: IPrintDesign): PrintData {
  const values: Record<string, any> = svc?.values ?? {}
  const docs: any[] = svc?.schema?.documents ?? []

  // Header: every field of every non-grid DC. Select fields carry the WHOLE chosen
  // option (all columns of their SQL), so the print can show ename.add1, ename.pincode…
  const header: Record<string, any> = {}
  for (const d of docs) {
    if (d.asGrid || d.asPopGrid) continue
    for (const f of d.fields ?? []) {
      if (!f?.name) continue
      header[f.name] = optionFor(svc, f.name, values[f.name])
    }
  }
  header.recid = values.recid ?? svc?.recid

  // Rows for EVERY table of the design (several tables may use different DCs)
  const tables: Record<string, Record<string, any>[]> = {}
  const nd = normalizeDesign(design)
  // DCs to load: every table's DC, plus the label source in labels mode
  const dcs = nd.tables.map(t => ({ dc: t.dc, cols: t.columns.map(c => c.field) }))
  if (nd.mode === 'labels' && nd.labelSheet?.source && !nd.labelSheet.source.startsWith('sql:')) dcs.push({ dc: nd.labelSheet.source, cols: [] })
  for (const t of dcs) {
    if (tables[t.dc]) continue
    const doc = docs.find(d => d.name === t.dc)
    const raw: any[] = doc ? (values[doc.tableName] ?? []) : []
    const fields = new Set<string>([...(doc?.fields ?? []).map((f: any) => f.name), ...t.cols])
    tables[t.dc] = (Array.isArray(raw) ? raw : []).map(r => {
      const out: Record<string, any> = { ...r }
      for (const f of fields) if (f) out[f] = labelFor(svc, f, r?.[f])
      return out
    })
  }
  const firstDc = normalizeDesign(design).tables[0]?.dc
  const rows = (firstDc && tables[firstDc]) || []
  return { header, rows, tables, title: `${design.caption || design.name}${header.recid ? ` - ${header.recid}` : ''}` }
}

/** Value for a SQL parameter: :recordid, or a header field (Select → its id). */
/**
 * Value for a SQL parameter: :recordid, a header field of the form, or an app variable.
 * For a list (Select) field both forms are returned: its id and its text — the SQL may
 * compare either (e.g. `ordmasid = :iono` needs the id, `docid = :iono` the text).
 */
/** A date that arrived as a timestamp at LOCAL midnight ("2026-10-03T18:30:00.000Z" — a DB date of 4 Oct
 *  read in IST, e.g. a report row passed to the print) → "2026-10-04". As a timestamp it was bound as
 *  text and Postgres refused `date = varchar`; a real time of day is left as it is. */
function sqlDateParam(v: any): any {
  const s = v instanceof Date ? v.toISOString() : v
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s.trim())) return v
  const d = new Date(s)
  if (isNaN(d.getTime()) || d.getHours() || d.getMinutes() || d.getSeconds() || d.getMilliseconds()) return v
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function sqlParamValue(svc: any, name: string): { id: any; text: any } {
  const r = sqlParamValueRaw(svc, name)
  return { id: sqlDateParam(r.id), text: sqlDateParam(r.text) }
}
function sqlParamValueRaw(svc: any, name: string): { id: any; text: any } {
  const values: Record<string, any> = svc?.values ?? {}
  const n = name.toLowerCase()
  if (n === 'recordid' || n === 'recid') { const v = svc?.recid ?? values.recid ?? null; return { id: v, text: v } }
  const pick = (o: Record<string, any>) => { const k = Object.keys(o ?? {}).find(x => x.toLowerCase() === n); return k === undefined ? undefined : o[k] }
  let v = pick(values)
  if (v === undefined) v = pick(svc?.appVars ?? {})
  if (v === undefined || v === '') return { id: null, text: null }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const id = 'value' in v ? v.value : null
    const text = v.label ?? id
    return { id: id ?? null, text: text ?? null }
  }
  return { id: v, text: v }
}

/** buildPrintData + the design's SQL queries (first row → {{name.col}}, rows → table "sql:name"). */
export async function buildPrintDataAsync(svc: any, design: IPrintDesign): Promise<PrintData> {
  const d = normalizeDesign(design)
  const data = buildPrintData(svc, d)
  // {{printedBy}} / {{printedAt}} — the logged-in user and the time the print was made
  const vars: Record<string, any> = svc?._appVarsRef?.current ?? svc?.appVars ?? {}
  data.meta = { printedBy: String(vars.username ?? vars.user ?? ''), printedAt: nowStamp() }
  data.tables = { ...(data.tables ?? {}) }
  for (const q of d.queries ?? []) {
    if (!q?.name || !String(q.sql ?? '').trim()) continue
    const byId: Record<string, any> = {}, byText: Record<string, any> = {}
    for (const p of sqlParamNames(q.sql)) { const v = sqlParamValue(svc, p); byId[p] = v.id; byText[p] = v.text }
    const hasTextVariant = Object.keys(byId).some(k => byId[k] !== byText[k])
    try {
      let params = byId
      let res: any = await queryData(svc.appName, q.sql, params)
      // the server answers an SQL error with status:false (HTTP 200) — it read as "no rows"; say so
      if (res?.data?.status === false) console.warn(`[print SQL] ${q.name} failed: ${res.data.message}`, params)
      let rows: any[] = res?.data?.rows ?? []
      // No rows with the ids of list fields? try their text (what you usually type in Test)
      if (!rows.length && hasTextVariant) {
        params = byText
        res = await queryData(svc.appName, q.sql, params)
        rows = res?.data?.rows ?? []
      }
      data.header[q.name] = rows[0] ?? {}
      data.tables['sql:' + q.name] = rows
      data.sqlInfo = { ...(data.sqlInfo ?? {}), [q.name]: { params, rows: rows.length } }
      if ((window as any).__CSS_DEBUG_PRINT__) console.info(`[print SQL] ${q.name}`, params, `${rows.length} rows`)
    } catch (e: any) {
      throw new Error(`SQL "${q.name}" failed: ${e?.response?.data?.message || e?.message || 'error'}`)
    }
  }
  // tables fed by SQL were empty in buildPrintData (no DC) — first-table rows follow
  const first = d.tables[0]?.dc
  if (first && data.tables[first]) data.rows = data.tables[first]
  return data
}

/** Absolute base for image paths ("/api/app-users/…/image/…") — same rule as image fields. */
function imageBase(): string {
  const b = String(apiInstance?.defaults?.baseURL ?? '').replace(/\/+$/, '')
  if (/^https?:\/\//i.test(b)) return b
  return (typeof window !== 'undefined' ? window.location.origin : '') + b
}

/** A bundle entry prints other designs of the same form one after another (css-dev → Print → New bundle). */
export const isBundle = (d: any): boolean => Array.isArray(d?.bundle)

/** Member designs of a bundle in their order (missing ids and nested bundles are skipped). */
function bundleMembers(svc: any, design: IPrintDesign): IPrintDesign[] {
  const all = getPrintDesigns(svc)
  return (design.bundle ?? []).map(id => all.find(d => d.id === id)).filter((d): d is IPrintDesign => !!d && !isBundle(d))
}

/** Finished HTML page of a design — or of a whole bundle — for the current record (runs the SQL). */
async function renderDesignHtml(svc: any, design: IPrintDesign, o: { autoPrint: boolean; showToolbar: boolean; showClose?: boolean }): Promise<string> {
  if (isBundle(design)) {
    const members = bundleMembers(svc, design)
    if (!members.length) throw new Error('This print bundle has no designs — add designs to it in css-dev → Print')
    const pages: string[] = []
    for (const m of members) {
      const data = await buildPrintDataAsync(svc, m)
      pages.push(renderPrintHtml(m, data, { autoPrint: false, showToolbar: false, imageBase: imageBase() }))
    }
    const rid = svc?.recid ?? svc?.values?.recid
    return mergeBundleHtml(pages, { title: `${design.caption || design.name}${rid ? ` - ${rid}` : ''}`, ...o })
  }
  const data = await buildPrintDataAsync(svc, design)
  return renderPrintHtml(design, data, { ...o, imageBase: imageBase() })
}

/** The design's print HTML without toolbar / auto-print — for PDF generation (form.printPdf). */
export async function buildDesignPrintHtml(svc: any, design: IPrintDesign): Promise<string> {
  return renderDesignHtml(svc, design, { autoPrint: false, showToolbar: false })
}

export async function buildDesignHtml(svc: any, design: IPrintDesign, opts: { showClose?: boolean } = {}): Promise<string> {
  return renderDesignHtml(svc, design, { autoPrint: false, showToolbar: true, showClose: opts.showClose })
}

/**
 * Print a design for the current record.
 *  silent=false → new window (opened immediately, inside the click) that shows the page
 *                 with a Print button once the data (incl. SQL) is ready.
 *  silent=true  → hidden iframe, browser print dialog only.
 * Resolves false when the browser blocked the pop-up; throws on SQL errors.
 */
export async function printDesign(svc: any, design: IPrintDesign, silent = false): Promise<boolean> {
  let win: Window | null = null
  if (!silent) {
    win = window.open('', '_blank')                 // must happen before any await
    if (!win) return false
    win.document.title = 'Preparing print…'
    win.document.body.innerHTML = '<div style="font:14px Arial,sans-serif;color:#374151;display:flex;height:90vh;align-items:center;justify-content:center">🖨️ Preparing print…</div>'
  }
  let html: string
  try { html = await renderDesignHtml(svc, design, { autoPrint: !!win, showToolbar: !!win }) }
  catch (e) { if (win) win.close(); throw e }

  if (win) {
    win.document.open(); win.document.write(html); win.document.close()
    return true
  }

  const iframe = document.createElement('iframe')
  Object.assign(iframe.style, { position: 'fixed', right: '-9999px', bottom: '-9999px', width: '0', height: '0', border: '0' })
  document.body.appendChild(iframe)
  const doc = iframe.contentWindow?.document
  if (!doc) { iframe.remove(); return false }
  doc.open(); doc.write(html); doc.close()
  setTimeout(() => {
    try { iframe.contentWindow?.focus(); iframe.contentWindow?.print() } finally {
      setTimeout(() => iframe.remove(), 60_000)   // keep alive while the dialog is open
    }
  }, 300)
  return true
}