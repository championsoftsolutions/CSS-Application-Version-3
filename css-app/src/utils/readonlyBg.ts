// Background of read-only / disabled form fields, chosen in the user menu (Appearance → Read-only Field).
// Kept in this browser; applied as CSS variables so every read-only control picks it up:
//   --pf-ro-bg  background      --pf-ro-fg  text (dark or light, whichever reads on that background)
//   --pf-ro-bg-grid  the same colour, set only for a non-default choice: main-grid read-only cells are
//                    tinted with it (by default they stay untinted)
const KEY = 'css-app-readonly-bg'
export const READONLY_BG_DEFAULT = '#f1f5f9'
/** Light → strong; the first is the default look. */
export const READONLY_BG_SHADES = ['#f1f5f9', '#e2e8f0', '#cbd5e1', '#b6c2d2', '#fef9c3', '#e0f2fe']

const isHex = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)
/** Text colour that reads on this background (WCAG relative luminance). */
export const readonlyFg = (bg: string): string => {
  const ch = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const lum = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
  return lum > 0.28 ? '#334155' : '#f8fafc'
}

export const getReadonlyBg = (): string => {
  try { const v = localStorage.getItem(KEY); return isHex(v) ? v : READONLY_BG_DEFAULT } catch { return READONLY_BG_DEFAULT }
}
export const applyReadonlyBg = (bg = getReadonlyBg()) => {
  const s = document.documentElement.style
  if (!isHex(bg) || bg.toLowerCase() === READONLY_BG_DEFAULT) { s.removeProperty('--pf-ro-bg'); s.removeProperty('--pf-ro-fg'); s.removeProperty('--pf-ro-bg-grid'); return }
  s.setProperty('--pf-ro-bg', bg)
  s.setProperty('--pf-ro-bg-grid', bg)
  s.setProperty('--pf-ro-fg', readonlyFg(bg))
}
export const setReadonlyBg = (bg: string) => {
  if (!isHex(bg)) return
  try { bg.toLowerCase() === READONLY_BG_DEFAULT ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, bg) } catch { /* private mode */ }
  applyReadonlyBg(bg)
}
