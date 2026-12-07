// 📄 Fill from invoice: the user picks a supplier's bill / invoice (PDF or photo, any format) on a new entry;
// Claude reads it (server: POST /:app/ai/extract) and the screen's header fields are filled like user input,
// so OnFieldValueChange, Fill fields and expressions run. Nothing is saved: the user checks and saves.
// • the screen's editable header fields go to the server with their captions; short dropdowns send their choices
// • the party dropdown (a long list) is picked by the bill's GSTIN in any option column, else by the party name
// • a total field on the screen is compared with the bill's grand total after the expressions ran
// • the file is staged as an attachment of the entry (uploaded on Save) when the screen has attachments
// Screens show the button when Form Properties → "Fill from invoice (AI)" is on (buttons.showAiFill).
// • action scripts read the result with form.getVariable('aiFill') → { party: {name, gstin, pan, address1-3, city, state,
//   pincode, mobile, phone, email, contact}, document, values, notes, fileName, partyFound } — e.g. a "Create party"
//   button: openScreen('partym', { partyid: form.getVariable('aiFill').party.name, … }, true)
// • when the party is not in the dropdown, a save of any screen (the party master in a popup or a tab) reloads the
//   dropdown and picks the party by its GSTIN / name, while this entry is still new and the party still empty
import type { FormService, IField } from './FormService'
import { apiInstance } from '../../api'
import { editable, loadOptions, setLikeUser, norm, matchOption, PARTY } from './voicePrefill'
import { on } from '../../services/eventBus'
import toast from 'react-hot-toast'

export interface InvoiceFillResult { filled: string[]; missed: string[]; warnings: string[]; notes: string }

const toB64 = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file)
})
const num = (v: any) => { const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^0-9.-]/g, '')); return isNaN(n) ? undefined : n }
const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })

export async function fillFromInvoice(svc: FormService, file: File): Promise<InvoiceFillResult> {
  const filled: string[] = [], missed: string[] = [], warnings: string[] = []
  const docs = svc.schema.documents.filter(d => !d.asGrid && !d.hidden)
  const header = docs.flatMap(d => d.fields).filter(editable)
  if (!header.length) throw new Error('This screen has no fields to fill.')
  const partyField = header.find(f => f.modeOfEntry === 'Select' && PARTY.slice(0, 1).some(re => re.test(f.name) || re.test(f.caption || '')))
  // dropdown choices: short lists go to the AI, long ones (party, items) are matched here
  const opts = new Map<IField, any[]>()
  await Promise.all(header.filter(f => f.modeOfEntry === 'Select').map(async f => opts.set(f, await loadOptions(svc, f, undefined, 300))))
  const label = (o: any) => String(o?.label ?? o?.value ?? '')
  const fields = header.map(f => {
    const o = opts.get(f)
    return {
      name: f.name, caption: String(f.caption || f.name).trim(),
      type: f.modeOfEntry === 'Select' ? 'text' : f.fieldType === 'numeric' ? 'number' : (f.fieldType === 'date' || f.fieldType === 'datetime') ? 'date' : 'text',
      options: o && o.length && o.length <= 60 ? o.map(label) : undefined,
      party: f === partyField,
    }
  })
  // the screen's calculations tell the AI what a field means (Total Amount = accvalue + cgst + … → Acc Values is the taxable value)
  const names = header.map(f => f.name)
  const calc = docs.flatMap(d => d.fields)
    .filter(f => !f.hidden && !header.includes(f) && f.expression && names.some(n => new RegExp(`\\b${n}\\b`, 'i').test(String(f.expression))))
    .slice(0, 30).map(f => ({ name: f.name, caption: String(f.caption || f.name).trim(), expression: String(f.expression).slice(0, 300) }))
  const appVars = (svc as any)._appVarsRef?.current ?? (svc as any).appVars ?? {}
  const company = appVars.login_company ?? appVars.LOGIN_COMPANY
  const { data } = await apiInstance.post(`/api/app-users/${svc.appName}/ai/extract`, {
    files: [{ name: file.name, media_type: file.type, data: await toB64(file) }],
    fields, calc, caption: svc.schema.caption, company: company && typeof company === 'object' ? (company.label ?? company.value) : company,
    hint: svc.schema.aiFillHint || undefined,
  })
  const values: Record<string, any> = data?.values || {}
  const party = data?.party || {}, doc = data?.document || {}
  const gstin = norm(party.gstin).replace(/ /g, '')
  const findParty = (o: any[]) => gstin.length >= 10 ? o.find(x => Object.values(x || {}).some(c => typeof c === 'string' && norm(c).replace(/ /g, '') === gstin)) : undefined
  let partyFound = true

  // header fields in screen order; a short pause lets a change event (party → GST no …) start before the next value
  for (const f of header) {
    const cap = String(f.caption || f.name).trim()
    let v = values[f.name]
    if (f.modeOfEntry === 'Select') {
      const o = opts.get(f)?.length ? opts.get(f)! : await loadOptions(svc, f, undefined, 3000)
      let opt: any
      if (f === partyField) opt = findParty(o)
      if (!opt && v) opt = o.find(x => label(x) === String(v)) || matchOption(o, String(v))
      if (!opt && f === partyField && party.name) { v = party.name; opt = matchOption(o, party.name) }
      if (opt) { setLikeUser(svc, f.name, opt); filled.push(`${cap}: ${label(opt)}`) }
      else if (f === partyField && (party.name || party.gstin)) {
        partyFound = false
        warnings.push(`Party not found: ${party.name || ''}${party.gstin ? ` (GSTIN ${party.gstin})` : ''}. Create it in the party master: it is picked here once saved.`)
        watchNewParty(svc, f, findParty, party.name)
      }
      else if (v) missed.push(`${cap}: "${v}" is not in the list`)
    } else {
      if (v === undefined || v === null || v === '') continue
      if (f.fieldType === 'numeric') { const n = num(v); if (n === undefined) { missed.push(`${cap}: "${v}"`); continue } v = n }
      else if (f.fieldType === 'date' || f.fieldType === 'datetime') { if (!/^\d{4}-\d{2}-\d{2}/.test(String(v))) { missed.push(`${cap}: "${v}"`); continue } v = String(v).slice(0, 10) }
      else v = String(v).slice(0, Math.max(1, Number(f.fieldWidth) || 4000))
      setLikeUser(svc, f.name, v)
      filled.push(`${cap}: ${typeof v === 'number' ? money(v) : v}`)
    }
    await new Promise(r => setTimeout(r, 120))
  }

  // the bill's grand total against a total field on the screen (after the expressions ran)
  const total = num(doc.total)
  if (total !== undefined) {
    await new Promise(r => setTimeout(r, 600))
    const tf = docs.flatMap(d => d.fields).find(f => f.fieldType === 'numeric' && /total/i.test(`${f.name} ${f.caption || ''}`) && !f.hidden)
    const shown = tf ? num((svc.values as any)[tf.name]) : undefined
    if (tf && shown !== undefined && Math.abs(shown - total) > 1) warnings.push(`${String(tf.caption || tf.name).trim()} on screen is ${money(shown)}, the bill's total is ${money(total)}. Check the amounts.`)
  }
  // keep the bill with the entry (uploaded on Save)
  if (svc.schema.buttons?.showAttachment && (svc as any).enableAttachment !== false && typeof (svc as any)._stageAttachment === 'function') {
    try { (svc as any)._stageAttachment(file); filled.push(`Attachment: ${file.name}`) } catch { /* not attachable here */ }
  }
  // for action scripts: form.getVariable('aiFill')
  ;(svc.appVars as any).aiFill = { party, document: doc, values, notes: String(data?.notes || ''), fileName: file.name, partyFound }
  return { filled, missed, warnings, notes: String(data?.notes || '') }
}

// The bill's party is not in the dropdown yet: after any screen is saved (the party master, opened by an action as a
// popup or in a tab), reload the dropdown's options (not the cached list) and pick the party when it is there now.
// Stops once picked, when this entry is no longer new, when the user picked a party, or after an hour.
const watching = new WeakMap<FormService, () => void>()
function watchNewParty(svc: FormService, f: IField, findParty: (o: any[]) => any, name?: string) {
  watching.get(svc)?.()
  const t0 = Date.now()
  const off = on('onFormSaved', async () => {
    const cur = (svc.values as any)[f.name]
    if (!svc.isNew || (cur !== undefined && cur !== null && cur !== '') || Date.now() - t0 > 3600_000) { stop(); return }
    await new Promise(r => setTimeout(r, 300))
    const o = await loadOptions(svc, f, undefined, 0)
    if (!o.length) return
    svc.storeFieldOptions(f.name, o)
    const opt = findParty(o) || (name ? matchOption(o, name) : undefined)
    if (!opt) return
    stop()
    setLikeUser(svc, f.name, opt)
    toast.success(`${String(f.caption || f.name).trim()}: ${String(opt.label ?? opt.value)} picked from the bill`)
  })
  const stop = () => { off(); if (watching.get(svc) === stop) watching.delete(svc) }
  watching.set(svc, stop)
}
