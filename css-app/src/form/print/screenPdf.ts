// ─────────────────────────────────────────────────────────────────────────────
// screenPrintPdf — a screen record's PRINT as a PDF, without showing the screen.
// Used by the Pages "iFrame" container: relation click → screen name (static or from a
// column) + record id → the PDF is shown in the iframe (browser PDF viewer: print / download).
//
//   1. load the screen schema, open the record in a headless FormService
//   2. pick the print: the given name (Visual design name/caption or .frx), else the
//      screen's first Visual print design, else its first FastReport print
//   3. form.printPdf() pipeline → PDF blob
// ─────────────────────────────────────────────────────────────────────────────
import { FormService } from '../service/FormService'
import { normalise } from '../FormPreview'
import { getPrintDesigns } from './designPrint'
import { printToPdf } from './printPdf'
import { apiInstance, queryData } from '../../api'
import { sqlParamNames } from './printTypes'

export interface ScreenPdf { url: string; filename: string; printName: string }

const b64ToBlob = (b64: string) => {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'application/pdf' })
}

/** First print of a screen: Visual design first, else the first FastReport (.frx) print. */
async function defaultPrintName(svc: FormService): Promise<string> {
  const designs = getPrintDesigns(svc)
  if (designs.length) return designs[0].name
  try {
    const res = await apiInstance.get(`/api/app-users/${svc.appName}/forms/${(svc.schema?.name ?? '').trim()}/prints`)
    const items: { path: string; label: string }[] = res.data?.reports ?? []
    if (items.length) return items[0].path
  } catch { /* no FastReport prints */ }
  return ''
}

/**
 * recidOrParams:
 *   number / numeric string           → that saved record (openForm), any print type
 *   { _recid | recid: 123, ... }      → same
 *   { iono: 'CSS/..', styleno: 'X' }  → NO record: a print whose data all comes from its SQL —
 *                                       the values feed the SQL :params ({{field}} too). Visual designs only.
 */
export async function screenPrintPdf(appSvc: any, screen: string, recidOrParams: any, printName?: string): Promise<ScreenPdf> {
  if (!screen) throw new Error('No screen')
  const params: Record<string, any> = recidOrParams && typeof recidOrParams === 'object' ? { ...recidOrParams } : {}
  let id = Number(typeof recidOrParams === 'object' && recidOrParams ? (params._recid ?? params.recid) : recidOrParams)
  // one mapped value that is a number → treat it as the record id (old relations)
  if (!(id > 0) && typeof recidOrParams === 'object') {
    const vals = Object.entries(params).filter(([k]) => !k.startsWith('__'))
    if (vals.length === 1 && /^\d+$/.test(String(vals[0][1] ?? '').trim())) id = Number(vals[0][1])
  }
  const byParams = !(id > 0)
  if (byParams && !Object.keys(params).some(k => !k.startsWith('_') && params[k] !== '' && params[k] != null))
    throw new Error('No record id / parameters')
  const page = await appSvc.loadPageData(screen, 'screen')
  if (!page) throw new Error(`Screen "${screen}" not found`)
  const schema = normalise(page)
  const vars = { ...(appSvc.variables ?? {}), ...(appSvc.appFunctions ?? {}), tsid: schema.name.trim() }
  const svc = new FormService(schema, appSvc.appName, vars, { current: vars })
  svc.screenPerms = appSvc.getScreenPerms?.(schema.name) ?? null
  if (byParams) {
    // no record: the mapped values become the form values the print's SQL / {{fields}} read
    const clean: Record<string, any> = {}
    for (const [k, v] of Object.entries(params)) if (!k.startsWith('_')) clean[k] = v
    const values = { ...((svc as any).values ?? {}), ...clean }
    // header list (Select) fields still holding a raw id (e.g. ename = login_company) → their option row,
    // so the print shows the name / any column (ename.add1) like a saved record would
    const getCI = (o: any, k: string) => { const kk = Object.keys(o ?? {}).find(x => x.toLowerCase() === k.toLowerCase()); return kk === undefined ? undefined : o[kk] }
    for (const d of schema.documents ?? []) {
      if ((d as any).asGrid || (d as any).asPopGrid) continue
      for (const f of (d.fields ?? []) as any[]) {
        const raw = values[f.name]
        if (f.modeOfEntry !== 'Select' || raw === null || raw === undefined || raw === '' || typeof raw === 'object') continue
        const sql = String(f.sql?.sql ?? '').trim(); if (!sql) continue
        const pn = sqlParamNames(sql), p: Record<string, any> = {}
        if (pn.some(n => { const v = getCI(values, n); if (v === undefined || v === '') return true; p[n] = v && typeof v === 'object' ? v.value : v; return false })) continue
        try {
          const res: any = await queryData(appSvc.appName, sql, p)
          const rows: any[] = res?.data?.rows ?? res?.data?.data ?? []
          const vk = String(f.sql?.sourceField ?? '')
          const row = rows.find(r => String(getCI(r, vk) ?? Object.values(r)[0]) === String(raw).trim())
          if (row) {
            const keys = Object.keys(row)
            const disp = (f.sql?.displayField ?? [])[0]
            const labelKey = disp && getCI(row, disp) !== undefined ? disp : keys.find(k => k.toLowerCase() !== vk.toLowerCase()) ?? keys[0]
            values[f.name] = { ...row, value: getCI(row, vk) ?? Object.values(row)[0], label: getCI(row, labelKey) }
          }
        } catch { /* leave the raw value */ }
      }
    }
    ;(svc as any).values = values
  } else {
    await svc.openForm(id)
    await new Promise(r => setTimeout(r, 300))   // let reference fields resolve (option labels are used by the print)
  }
  const name = (printName || '').trim() || await defaultPrintName(svc)
  if (!name) throw new Error(`Screen "${screen}" has no print`)
  const pdf = await printToPdf(svc, name, byParams ? 'design' : 'auto')   // no record → Visual designs only (FastReport prints a saved record)
  return { url: URL.createObjectURL(b64ToBlob(pdf.base64)), filename: pdf.filename, printName: name }
}