/**
 * Time fields (Date Mode = Time): Field → Time Format picks 'HH:MM' (default) or 'HH:MM:SS'.
 * One helper for every place a time value is shown — the input, read-only text, grid cells,
 * sub-grid cells and the list view — so they all agree.
 */
export const timeHasSeconds = (f: any): boolean => String(f?.timeFormat ?? '').toUpperCase() === 'HH:MM:SS'

/** "14:30", "14:30:05", "14:30:05.000", a Date or an ISO timestamp → "HH:MM" / "HH:MM:SS" (local time) */
export function timeText(raw: any, withSeconds: boolean): string {
  if (raw === null || raw === undefined || raw === '') return ''
  const p2 = (n: number) => String(n).padStart(2, '0')
  if (!(raw instanceof Date)) {
    const m = String(raw).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/)
    if (m) return `${p2(+m[1])}:${m[2]}${withSeconds ? ':' + (m[3] ?? '00') : ''}`
  }
  const d = raw instanceof Date ? raw : new Date(raw)
  if (isNaN(d.getTime())) return String(raw)
  return `${p2(d.getHours())}:${p2(d.getMinutes())}${withSeconds ? ':' + p2(d.getSeconds()) : ''}`
}
