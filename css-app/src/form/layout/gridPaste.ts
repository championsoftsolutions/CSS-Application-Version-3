// ─────────────────────────────────────────────────────────────────────────────
// Alt+P in a form grid / sub-grid cell → paste that cell's value into the same column of
// the other rows. With a Group Key (DC prop groupKeyField) only the rows of the same group.
// Read-only rows are skipped. Shared by GridDocumentView (grid) and SubGridDialog (sub-grid).
// ─────────────────────────────────────────────────────────────────────────────

/** Alt+P (not Ctrl / Cmd) */
export const isPasteDownKey = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; key?: string; code?: string }) =>
  e.altKey && !e.ctrlKey && !e.metaKey && ((e.key || '').toLowerCase() === 'p' || e.code === 'KeyP')

/** The grid cell (row index + field name) an element sits in — td[data-field] inside tr[data-rowindex] */
export function gridCellOf(el: Element | null): { ri: number; field: string } | null {
  const td = el?.closest?.('td[data-field]') as HTMLElement | null
  const tr = td?.closest('tr[data-rowindex]') as HTMLElement | null
  if (!td || !tr) return null
  const ri = Number(tr.getAttribute('data-rowindex')), field = td.getAttribute('data-field') || ''
  return Number.isFinite(ri) && field ? { ri, field } : null
}

const keyText = (v: any) => (v && typeof v === 'object' && 'value' in v ? String(v.value ?? '') : String(v ?? ''))

/**
 * Indexes (into `rows`) that receive the value of rows[srcIdx]: every other row, or only the rows of
 * its group (the run of consecutive rows with the same Group Key value); read-only rows left out.
 */
export function pasteTargets(rows: any[], srcIdx: number, groupKey: string, readonlyAt: (i: number) => boolean): number[] {
  const src = rows[srcIdx]
  if (!src) return []
  const k = groupKey.trim()
  // a group = consecutive rows with the same key value (same blocks the grid shows with their Total row)
  let from = 0, to = rows.length - 1
  if (k) {
    const kv = keyText(src?.[k])
    from = srcIdx; while (from > 0 && keyText(rows[from - 1]?.[k]) === kv) from--
    to = srcIdx;   while (to < rows.length - 1 && keyText(rows[to + 1]?.[k]) === kv) to++
  }
  const out: number[] = []
  for (let i = from; i <= to; i++) if (i !== srcIdx && !readonlyAt(i)) out.push(i)
  return out
}

/** A copy of the value per row (an option object must not be shared between rows) */
export const copyCellValue = (v: any) => (v && typeof v === 'object' ? (Array.isArray(v) ? [...v] : { ...v }) : v)

/** Fill fields fed by the pasted field (Select option object → its mapped columns) */
export function applyFillFields(row: any, fields: any[], fieldName: string, val: any): any {
  let out = row
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    fields.filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName && f.fillTarget).forEach(ff => {
      const t = String(ff.fillTarget)
      const colVal = t in val ? val[t] : Object.entries(val).find(([kk]) => kk.toLowerCase() === t.toLowerCase())?.[1]
      if (colVal !== undefined) out = { ...out, [ff.name]: colVal }
    })
  } else if (val === null || val === undefined) {
    fields.filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName).forEach(ff => { out = { ...out, [ff.name]: null } })
  }
  return out
}