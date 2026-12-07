// Chatbot "new advance payment kaveri 25000 for diesel" / "make expense journal Purchase Voucher type for Kaveri party
// Bank Charges 1000": the new entry opens with the spoken values filled. The chatbot does not know the screen's fields,
// so they are found here on the open form:
// • every word group is matched against the options of the screen's dropdowns — the visible, editable header Selects
//   and row 1 of the first grid with an amount column ("Purchase" → Voucher Type, "Kaveri" → Party Ledger, "Bank
//   Charges" → row 1 Ledger Name). A word next to a group that is part of a field's caption ("… Voucher type",
//   "… party") points it to that field. Dropdown options not loaded yet are loaded here with the field's own SQL.
// • the amount goes into a header amount / value field, else row 1's amount column of that grid
// • narration: said with narration / remarks / towards / being, or the words nothing matched ("for diesel")
// Values are set like user input, so OnFieldValueChange runs.
import type { FormService, IField, IDocument } from './FormService'
import { queryData } from '../../api'

export interface VoicePrefill { text?: string; party?: string; amount?: number | string; narration?: string }

export const PARTY = [/party|supplier|customer|vendor|buyer|payee|payer|creditor|debtor/i, /ledger|account|a\/c/i, /name/i]
const AMOUNT = [/amount|amt/i, /value|total/i]
const NARRATION = [/narration|remark|description|particular|purpose|note|memo/i]
// words that never start or end a value ("for Kaveri party" → Kaveri)
const STOP = new Set(['for', 'to', 'from', 'the', 'a', 'an', 'of', 'with', 'in', 'on', 'at', 'by', 'and', 'as', 'is', 'party', 'type', 'voucher',
  'ledger', 'account', 'entry', 'amount', 'rs', 'rupees', 'name', 'please', 'paid', 'received', 'select'])
export const norm = (s: any) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function pick(fields: IField[], res: RegExp[], ok: (f: IField) => boolean): IField | undefined {
  for (const re of res) {
    const f = fields.find(x => ok(x) && (re.test(x.name) || re.test(x.caption || '')))
    if (f) return f
  }
  return undefined
}

export const editable = (f: IField) => !!f.name && f.name !== 'recid' && !f.hidden && !f.readonly && f.modeOfEntry !== 'AutoGenerate' && f.modeOfEntry !== 'Fill'
  && f.exprMode !== 'sql' && !(f.exprMode === 'expr' && f.expression && f.isCalculated !== false)

// how well the said words name an option: 4 exact, 3 the label starts with them, 2 every word starts a label word
function score(label: string, s: string): number {
  const l = norm(label); if (!l || !s) return 0
  if (l === s) return 4
  if (l.startsWith(s + ' ')) return 3
  const lw = l.split(' '), sw = s.split(' ')
  return sw.every(w => lw.some(x => x.startsWith(w))) ? 2 : 0
}
export function matchOption(opts: any[], said: string): any | undefined {
  const s = norm(said); let best: any, bs = 0
  for (const o of opts) { const v = score(o?.label ?? o?.value, s); if (v > bs) { bs = v; best = o } }
  return best
}

// a Select field's options: already loaded on the form, its static list, or its SQL run here (params from the
// row, the header values and the app variables — option objects give their label, or value for numeric fields)
export async function loadOptions(svc: FormService, f: IField, row?: Record<string, any>, waitMs = 1500): Promise<any[]> {
  const t0 = Date.now()
  while (Date.now() - t0 < waitMs) {
    const o = svc.fieldOptions?.[f.name]
    if (Array.isArray(o) && o.length) return o
    await new Promise(r => setTimeout(r, 150))
  }
  if (f.selectMode === 'list' || (!f.sql?.sql && f.listValue)) return String(f.listValue || '').split(',').map(x => x.trim()).filter(Boolean).map(x => ({ value: x, label: x }))
  const raw: string = f.sql?.sql || ''
  if (!raw.trim()) return []
  const sql = raw.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1')
  const names = [...new Set((raw.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*?/g) || []).map(m => m.replace(/^:|\*$/g, '')))]
  const all = svc.schema.documents.flatMap(d => d.fields)
  const appVars = (svc as any)._appVarsRef?.current ?? svc.appVars ?? {}
  const pools = [row || {}, svc.values as Record<string, any>, appVars]
  const get = (k: string) => {
    for (const p of pools) { const key = Object.keys(p).find(x => x.toLowerCase() === k.toLowerCase()); if (key !== undefined && p[key] !== undefined) return p[key] }
    return undefined
  }
  const params: Record<string, any> = {}, types: Record<string, string> = {}
  for (const k of names) {
    const src = all.find(x => x.name.toLowerCase() === k.toLowerCase())
    let v = get(k)
    if (v && typeof v === 'object' && 'value' in v) v = (src?.fieldType ?? 'character') === 'numeric' ? v.value : (v.label ?? v.value)
    const numeric = src ? src.fieldType === 'numeric' : (/id$/i.test(k) && k.toLowerCase() !== 'tsid')
    if ((v === undefined || v === null) && numeric) v = 0
    params[k] = v ?? null
    if (src) types[k] = src.fieldType; else if (numeric) types[k] = 'numeric'
  }
  try {
    const res = await queryData(svc.appName, sql, params, types, { fieldname: f.name })
    const rows: any[] = res.data?.rows ?? res.data?.data ?? []
    if (!rows.length) return []
    const cols: string[] = (f.sql?.fields ?? []).map((c: string) => c.toLowerCase())
    const first = Object.keys(rows[0]).map(k => k.toLowerCase())
    const valueCol = f.sql?.sourceField ? String(f.sql.sourceField).toLowerCase() : (cols[0] ?? first[0])
    const displayCol = f.sql?.sourceField ? (cols[1] ?? first[1] ?? valueCol) : (cols[0] ?? first[0])
    return rows.map(r0 => {
      const r: Record<string, any> = {}
      for (const k of Object.keys(r0)) { r[k.toLowerCase()] = r0[k]; r[k.toUpperCase()] = r0[k] }
      return { value: r[valueCol], label: String(r[displayCol] ?? r[valueCol] ?? ''), ...r }
    })
  } catch { return [] }
}

export function setLikeUser(svc: FormService, name: string, value: any) {
  const old = svc.values[name]
  svc.setFieldValue(name, value)
  svc.fireFieldEvent(name, 'userValueChange', undefined, old)
  svc.fireFieldEvent(name, 'valueChange', undefined, old)
}
const rowsOf = (svc: FormService, tbl: string): any[] => [...(((svc.values as any)[tbl]) || [])]
function setGridCell(svc: FormService, tbl: string, name: string, value: any) {
  const r = rowsOf(svc, tbl); r[0] = { ...r[0], [name]: value }; svc.setGridRows(tbl, r, name, 0)
}

/** Fills the new entry; returns what was filled and what could not be (for a message to the user). */
export async function applyVoicePrefill(svc: FormService, pf: VoicePrefill): Promise<{ filled: string[]; missed: string[] }> {
  const filled: string[] = [], missed: string[] = []
  const header = svc.schema.documents.filter(d => !d.asGrid && !d.hidden).flatMap(d => d.fields).filter(editable)
  const isAmt = (x: IField) => x.fieldType === 'numeric' && x.modeOfEntry !== 'Select'
  const headAmt = pick(header, AMOUNT, isAmt)
  // the grid that takes the amount (and the row-1 dropdowns) when the header has no amount field
  let grid: { doc: IDocument; amt: IField; cols: IField[] } | undefined
  if (!headAmt) {
    for (const doc of svc.schema.documents.filter(d => d.asGrid && !d.asPopGrid && !d.hidden)) {
      const cols = doc.fields.filter(editable), amt = pick(cols, AMOUNT, isAmt)
      if (amt && rowsOf(svc, doc.tableName).length) { grid = { doc, amt, cols }; break }
    }
  }
  const dcName = (d: IDocument) => d.caption || d.name
  let narration = pf.narration || ''

  if (pf.text) {
    // ── every word group against every dropdown ──
    type Cand = { f: IField; grid: boolean; opts: any[]; cap: Set<string> }
    const selects: Array<{ f: IField; grid: boolean }> = [
      ...header.filter(f => f.modeOfEntry === 'Select').map(f => ({ f, grid: false })),
      ...(grid ? grid.cols.filter(f => f.modeOfEntry === 'Select').map(f => ({ f, grid: true })) : []),
    ]
    const row0 = grid ? rowsOf(svc, grid.doc.tableName)[0] : undefined
    const cands: Cand[] = await Promise.all(selects.map(async s => ({ ...s, opts: await loadOptions(svc, s.f, s.grid ? row0 : undefined),
      cap: new Set(norm(`${s.f.caption || ''} ${s.f.name}`).split(' ').filter(w => w.length > 2)) })))
    const words = String(pf.text).split(/\s+/).filter(Boolean)
    const used = new Array(words.length).fill(false)
    const done = new Set<Cand>()
    const picks: Array<{ c: Cand; opt: any }> = []
    for (;;) {
      let best: { c: Cand; opt: any; i: number; j: number; v: number } | undefined
      for (let i = 0; i < words.length; i++) {
        for (let j = i; j < Math.min(words.length, i + 4); j++) {
          if (used.slice(i, j + 1).some(Boolean)) break
          const span = words.slice(i, j + 1)
          if (STOP.has(norm(span[0])) || STOP.has(norm(span[span.length - 1]))) continue
          const s = norm(span.join(' ')); if (s.replace(/ /g, '').length < 3) continue
          for (const c of cands) {
            if (done.has(c) || !c.opts.length) continue
            let opt: any, v = 0
            for (const o of c.opts) { const x = score(o?.label ?? o?.value, s); if (x > v) { v = x; opt = o } }
            if (!v) continue
            // longer groups first, then better matches; a caption word just before / after ("Kaveri party") wins ties
            const near = [words[i - 1], words[j + 1]].some(w => w && c.cap.has(norm(w)))
            const total = span.length * 10 + v * 2 + (near ? 3 : 0)
            if (!best || total > best.v) best = { c, opt, i, j, v: total }
          }
        }
      }
      if (!best) break
      for (let k = best.i; k <= best.j; k++) used[k] = true
      done.add(best.c); picks.push({ c: best.c, opt: best.opt })
    }
    // header fields in screen order (Voucher Type before Party Ledger), then row 1 of the grid
    const order = (c: Cand) => (c.grid ? 1e6 : 0) + selects.findIndex(s => s.f === c.f)
    for (const { c, opt } of picks.sort((a, b) => order(a.c) - order(b.c))) {
      if (c.grid && grid) { setGridCell(svc, grid.doc.tableName, c.f.name, opt); filled.push(`${dcName(grid.doc)} row 1 ${c.f.caption || c.f.name}: ${opt.label ?? opt.value}`) }
      else { setLikeUser(svc, c.f.name, opt); filled.push(`${c.f.caption || c.f.name}: ${opt.label ?? opt.value}`) }
      await new Promise(r => setTimeout(r, 120))   // let a change event (party → tax type …) start before the next value
    }
    // words nothing matched become the narration ("for diesel" → diesel), unless one was said
    const left = words.filter((w, k) => !used[k] && !STOP.has(norm(w))).join(' ').trim()
    if (left && !narration) narration = left
  } else if (pf.party) {
    // older chatbot: party only
    const f = pick(header, PARTY, x => x.modeOfEntry === 'Select')
    const opt = f ? matchOption(await loadOptions(svc, f, undefined, 6000), pf.party) : undefined
    if (f && opt) { setLikeUser(svc, f.name, opt); filled.push(`${f.caption || f.name}: ${opt.label ?? opt.value}`) }
    else missed.push(`party "${pf.party}"`)
  }

  const amt = typeof pf.amount === 'number' ? pf.amount : Number(String(pf.amount ?? '').replace(/,/g, ''))
  if (pf.amount !== undefined && pf.amount !== '' && !isNaN(amt)) {
    const txt = amt.toLocaleString('en-IN')
    if (headAmt) { setLikeUser(svc, headAmt.name, amt); filled.push(`${headAmt.caption || headAmt.name}: ${txt}`) }
    else if (grid) { setGridCell(svc, grid.doc.tableName, grid.amt.name, amt); filled.push(`${dcName(grid.doc)} row 1 ${grid.amt.caption || grid.amt.name}: ${txt}`) }
    else missed.push(`amount ${txt}`)
  }
  if (narration) {
    const f = pick(header, NARRATION, x => x.fieldType === 'character' && x.modeOfEntry !== 'Select')
    if (f) { setLikeUser(svc, f.name, narration); filled.push(`${f.caption || f.name}: ${narration}`) }
    else missed.push(`"${narration}"`)
  }
  return { filled, missed }
}
