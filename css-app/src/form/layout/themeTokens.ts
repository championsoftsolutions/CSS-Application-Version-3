// ── Theme tokens in designer styles ──────────────────────────────────────────
// A DC / group / form style written in the designer can refer to the app's live
// theme instead of a fixed colour:
//
//   { "borderLeft": "2px solid {theme.primary}",
//     "background":  "{theme.tint(12)}",
//     "color":       "{theme.contrast(#0747bd)}" }
//
// Supported tokens
//   {theme.primary}            the app's main colour (live — follows the theme picker)
//   {theme.secondary}          the app's second colour
//   {theme.danger|success|warning|info|muted}
//   {theme.tint(12)}           12% see-through shade of the primary
//   {theme.tint(12, #dc2626)}  12% shade of any colour, or of {theme.danger}
//   {theme.contrast()}         black / white — whichever is readable on the primary
//   {theme.contrast(#0747bd)}  … on the given colour
//
// The same names are available to action scripts as the `theme` object, so a
// style and a script can be written the same way.

const FIXED: Record<string, string> = {
  danger:  '#dc2626',
  success: '#16a34a',
  warning: '#d97706',
  info:    '#2563eb',
  muted:   '#6b7280',
}

const cssVar = (name: string): string => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() } catch { return '' }
}

export const themePrimary = (): string =>
  cssVar('--css-primary') || (window as any).__cssAppPrimary || '#0d5eaa'

export const themeSecondary = (): string =>
  cssVar('--css-secondary') || (window as any).__cssAppSecondary || '#ca0c45'

const rgb = (c: string): [number, number, number] | null => {
  const t = String(c ?? '').trim()
  let m = /^#([0-9a-f]{3})$/i.exec(t)
  if (m) return [0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)) as [number, number, number]
  m = /^#([0-9a-f]{6})$/i.exec(t)
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as [number, number, number]
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(t)
  if (m) return [+m[1], +m[2], +m[3]]
  return null
}

/** A colour name used inside tint()/contrast(): a token name, or a literal colour. */
const colorArg = (raw: string | undefined): string => {
  const a = String(raw ?? '').trim().replace(/^\{?theme\./, '').replace(/\}$/, '')
  if (!a) return themePrimary()
  if (a === 'primary') return themePrimary()
  if (a === 'secondary') return themeSecondary()
  if (FIXED[a]) return FIXED[a]
  return String(raw).trim()
}

export const themeTint = (pct: number, color?: string): string => {
  const c = colorArg(color)
  const r = rgb(c)
  const p = Math.min(100, Math.max(0, isFinite(pct) ? pct : 12)) / 100
  return r ? `rgba(${r[0]}, ${r[1]}, ${r[2]}, ${p})` : `color-mix(in srgb, ${c} ${pct}%, transparent)`
}

export const themeContrast = (color?: string): string => {
  const r = rgb(colorArg(color))
  if (!r) return '#111827'
  return (r[0] * 299 + r[1] * 587 + r[2] * 114) / 1000 > 150 ? '#111827' : '#ffffff'
}

/** Replace every {theme.…} token in one string (anything else is returned unchanged). */
export function resolveThemeTokens<T>(value: T): T {
  if (typeof value !== 'string' || !value.includes('{theme.')) return value
  return value.replace(/\{theme\.([a-zA-Z]+)(?:\(([^)]*)\))?\}/g, (whole, name: string, args?: string) => {
    const argList = String(args ?? '').split(',').map(s => s.trim()).filter(s => s !== '')
    switch (name) {
      case 'primary':   return themePrimary()
      case 'secondary': return themeSecondary()
      case 'tint':      return themeTint(parseFloat(argList[0] ?? '12'), argList[1])
      case 'contrast':  return themeContrast(argList[0])
      default:          return FIXED[name] ?? whole      // unknown token: leave it visible
    }
  }) as unknown as T
}

/** Same, for every value of a style object. */
export function resolveThemeStyles(styles: Record<string, any> | undefined | null): Record<string, any> {
  if (!styles) return {}
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(styles)) out[k] = resolveThemeTokens(v)
  return out
}
/**
 * Grid header colours for the current theme. The header is the theme colour at 70% on
 * white; whether its text should be dark or white depends on how light that shade is, so
 * it is worked out here (WCAG relative luminance) and published as CSS variables:
 *   --pf-grid-head-text   #0f172a or #ffffff — whichever reads better on the 70% shade
 *   --pf-grid-head-line   column divider, visible on that shade (also the resize handle)
 *   --pf-grid-head-line-strong  divider while hovering / dragging a column edge
 * Call it whenever --css-primary changes.
 */
export function applyGridHeadVars(primary: string): void {
  try {
    const c = rgb(primary)
    if (!c) return
    const mixed = c.map(v => v * 0.7 + 255 * 0.3)
    const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
    const lum = 0.2126 * lin(mixed[0]) + 0.7152 * lin(mixed[1]) + 0.0722 * lin(mixed[2])
    const onWhite = 1.05 / (lum + 0.05)          // contrast of white text
    const onDark  = (lum + 0.05) / (0.0094 + 0.05) // contrast of #0f172a text
    const dark = onDark >= onWhite
    const root = document.documentElement.style
    root.setProperty('--pf-grid-head-text', dark ? '#0f172a' : '#ffffff')
    root.setProperty('--pf-grid-head-line', dark ? 'rgba(15,23,42,.22)' : 'rgba(255,255,255,.5)')
    root.setProperty('--pf-grid-head-line-strong', dark ? 'rgba(15,23,42,.6)' : 'rgba(255,255,255,.95)')
    root.setProperty('--pf-grid-head-star', dark ? '#7f1d1d' : '#fde68a')   // required-field star (deep red stays readable on light shades)
  } catch { /* keep the CSS defaults */ }
}

/**
 * Keep a field's text readable whatever the theme. A designer's control style can set a
 * background from the theme ({theme.primary}, {theme.tint(…)}) and/or a fixed text colour
 * (white); with some theme colours that pair becomes unreadable. When the text colour is
 * below 4.5:1 against the background it is replaced by dark (#0f172a) or white, whichever
 * reads better. Backgrounds that cannot be parsed (gradients, images, var()) are left alone.
 *   assumedBg — the control's own background when the style sets none (light by default)
 */
const parseColor = (c: any): [number, number, number, number] | null => {
  const t = String(c ?? '').trim().toLowerCase()
  if (!t || t === 'transparent' || t === 'inherit' || t === 'initial' || t === 'unset') return null
  let m = /^#([0-9a-f]{3})$/.exec(t)
  if (m) return [...[0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)), 1] as any
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(t)
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), m[2] ? parseInt(m[2], 16) / 255 : 1]
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(t)
  if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
  if (t === 'white') return [255, 255, 255, 1]
  if (t === 'black') return [0, 0, 0, 1]
  return null
}
const relLum = (c: number[]) => {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
}
const contrastOf = (a: number[], b: number[]) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }

export function ensureReadable<T extends Record<string, any> | undefined>(style: T, assumedBg = '#f8fafc'): T {
  if (!style) return style
  const rawBg = style.background ?? style.backgroundColor
  if (rawBg !== undefined && rawBg !== null && rawBg !== '' && !parseColor(rawBg) && !/^transparent$/i.test(String(rawBg))) return style // gradient / image / var()
  const base = parseColor(assumedBg) ?? [248, 250, 252, 1]
  const bgP = parseColor(rawBg)
  const bg = bgP ? bgP.slice(0, 3).map((v, i) => v * bgP[3] + base[i] * (1 - bgP[3])) : base.slice(0, 3)
  const fgP = parseColor(style.color)
  if (!fgP && !bgP) return style                                   // nothing custom to check
  const fg = fgP ? fgP.slice(0, 3) : [15, 23, 42]                  // default control text
  if (contrastOf(fg, bg) >= 4.5) return style
  const dark = [15, 23, 42], light = [255, 255, 255]
  const better = contrastOf(dark, bg) >= contrastOf(light, bg) ? '#0f172a' : '#ffffff'
  return { ...style, color: better, WebkitTextFillColor: better } as T
}

/** The theme colour as TEXT on a white/light surface: the colour itself when it already
 *  reads (≥ 4.5:1 on white), otherwise darkened step by step until it does — so a yellow
 *  or light-green theme still gives readable toolbar labels, counts and links. */
export function readableThemeText(color?: string): string {
  const c = parseColor(color ?? themePrimary())
  if (!c) return '#0f172a'
  let rgbv = c.slice(0, 3)
  // target 5:1 on white, so it still passes 4.5:1 on the lightly tinted panels and bars
  for (let i = 0; i < 20 && contrastOf(rgbv, [255, 255, 255]) < 5; i++) rgbv = rgbv.map(v => v * 0.88)
  return `rgb(${rgbv.map(v => Math.round(v)).join(',')})`
}

/** Text to put ON a theme-coloured background: dark or white, whichever reads better. */
export function textOnTheme(color?: string): string {
  const c = parseColor(color ?? themePrimary())
  if (!c) return '#ffffff'
  return contrastOf([15, 23, 42], c) >= contrastOf([255, 255, 255], c) ? '#0f172a' : '#ffffff'
}
