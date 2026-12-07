/**
 * Renders an IPrintDesign + data into a complete, print-ready HTML document.
 * Pure function — no React, no DOM access — so css-dev (preview) and css-app
 * (real print) produce exactly the same output.
 *
 * Layout: an outer table whose <thead>/<tfoot> hold the header/footer bands.
 * Chrome/Edge repeat <thead>/<tfoot> on every printed page, so "repeat" bands
 * appear on each page; non-repeat bands are placed once in the body.
 * The detail table's own <thead> (column captions) also repeats per page.
 *
 * NOTE: duplicated in css-dev/src/pages/forms/print/printRender.ts — keep identical.
 */
import type { IPrintDesign, IPrintElement, IPrintBand, IPrintStyle, IPrintTable, IPrintColumn, IGridElement, ValueFormat, ICrossTab, CrossAgg } from './printTypes'
import { pageDims, normalizeDesign, tableRows, labelGrid, isVerticalLine, fitGrid, imageRadius } from './printTypes'
import { qrSvg, barcodeSvg } from './printCodes'

export interface PrintData {
  header: Record<string, any>               // flat header values (Select → label already or {value,label})
  rows:   Record<string, any>[]             // rows of the FIRST table (kept for older callers)
  tables?: Record<string, Record<string, any>[]>   // rows per DC name — one entry per table DC
  sqlInfo?: Record<string, { params: Record<string, any>; rows: number }>   // what each design SQL ran with
  meta?: { printedBy?: string; printedAt?: string }   // for {{printedBy}} / {{printedAt}}
  title?: string
}
export interface RenderOptions {
  autoPrint?: boolean                       // call window.print() on load
  showToolbar?: boolean                     // on-screen Print / Close bar
  showClose?: boolean                       // Close button in that bar (false inside an iframe)
  imageBase?: string                        // prefix for image paths starting with "/" (default: page origin)
}

// Base for relative image paths ("/api/app-users/…/image/…jpg") — set per render
let _imageBase = ''
// Header / footer to print at each "Rows per page" page break when Chrome would not repeat
// them itself (it repeats a table header/footer only up to ~¼ of the page height)
let _chunkHeader = '', _chunkFooter = ''
/** Picture value (path, URL, data:, {value,label}) → usable <img src>. '' when empty. */
export function imageUrl(v: any): string {
  let s = v
  if (s && typeof s === 'object') s = s.value ?? s.label ?? ''
  s = String(s ?? '').trim()
  if (!s) return ''
  if (s.startsWith('_pending_:')) s = s.slice(10)          // not yet uploaded (base64 preview)
  if (/^(data:|blob:|https?:)/i.test(s)) return s
  if (s.startsWith('/')) {
    const base = _imageBase || (typeof window !== 'undefined' ? window.location.origin : '')
    return base.replace(/\/+$/, '') + s
  }
  return s
}

// ── Value helpers ────────────────────────────────────────────────────────────
export function plainValue(v: any): any {
  if (v === null || v === undefined) return ''
  if (typeof v === 'object' && !Array.isArray(v)) {
    if ('label' in v && v.label !== null && v.label !== undefined) return v.label
    if ('value' in v) return v.value ?? ''
    return ''
  }
  if (v === true)  return 'Yes'
  if (v === false) return 'No'
  return v
}
const toNum = (v: any) => {
  const n = parseFloat(String(plainValue(v)).replace(/,/g, ''))
  return isNaN(n) ? 0 : n
}
/**
 * Small, safe calculator for print expressions (no eval):
 *   numbers, field names (qty, rate, dc1.netamt, ename.rate), + - * / % ( ),
 *   comparisons > < >= <= = != (1 / 0), and functions
 *   round(x[, decimals]) abs min max floor ceil iif(condition, then, else),
 *   and with sumOf (header / footer): sum(qty * rate) and count() over the detail rows.
 * Unknown / empty fields count as 0; x / 0 = 0. Returns null when the expression is invalid.
 */
export function evalExpr(src: string, get: (name: string) => any, sumOf?: (rowExpr: string, kind: 'sum' | 'count') => number): number | null {
  const s = String(src ?? '')
  let i = 0
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++ }
  const peek = (t: string) => { ws(); return s.startsWith(t, i) }
  const take = (t: string) => { if (peek(t)) { i += t.length; return true } return false }
  const fail = (): never => { throw new Error('bad expression') }
  const FN: Record<string, (a: number[]) => number> = {
    round: a => { const p = Math.pow(10, Math.round(a[1] ?? 0)); return Math.round((a[0] ?? 0) * p + (a[0] >= 0 ? 1e-9 : -1e-9)) / p },
    abs: a => Math.abs(a[0] ?? 0), floor: a => Math.floor(a[0] ?? 0), ceil: a => Math.ceil(a[0] ?? 0),
    min: a => a.length ? Math.min(...a) : 0, max: a => a.length ? Math.max(...a) : 0,
    iif: a => (a[0] ? a[1] : a[2]) ?? 0,
  }
  const atom = (): number => {
    ws()
    if (take('(')) { const v = cmp(); if (!take(')')) fail(); return v }
    if (take('-')) return -atom()
    if (take('+')) return atom()
    const num = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i))
    if (num) { i += num[0].length; return Number(num[0]) }
    const id = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*/.exec(s.slice(i))
    if (!id) return fail()
    i += id[0].length
    const lid = id[0].toLowerCase()
    if (sumOf && (lid === 'sum' || lid === 'count') && peek('(')) {
      // the inside is a per-row expression: take its text up to the matching ")"
      take('(')
      let depth = 1, j = i
      while (j < s.length && depth) { if (s[j] === '(') depth++; else if (s[j] === ')') depth--; j++ }
      if (depth) fail()
      const inner = s.slice(i, j - 1); i = j
      return sumOf(inner, lid)
    }
    const fn = FN[lid]
    if (fn && peek('(')) {
      take('(')
      const args: number[] = []
      if (!take(')')) { do { args.push(cmp()) } while (take(',')); if (!take(')')) fail() }
      return fn(args)
    }
    return toNum(get(id[0]))
  }
  const mul = (): number => {
    let v = atom()
    for (;;) {
      if (take('*')) v *= atom()
      else if (take('/')) { const d = atom(); v = d === 0 ? 0 : v / d }
      else if (take('%')) { const d = atom(); v = d === 0 ? 0 : v % d }
      else return v
    }
  }
  const add = (): number => {
    let v = mul()
    for (;;) { if (take('+')) v += mul(); else if (take('-')) v -= mul(); else return v }
  }
  const cmp = (): number => {
    const a = add()
    for (const op of ['>=', '<=', '!=', '<>', '==', '>', '<', '=']) {
      if (take(op)) {
        const b = add()
        return (op === '>=' ? a >= b : op === '<=' ? a <= b : op === '!=' || op === '<>' ? a !== b : op === '>' ? a > b : op === '<' ? a < b : a === b) ? 1 : 0
      }
    }
    return a
  }
  try {
    if (!s.trim()) return null
    const v = cmp(); ws()
    if (i !== s.length || !Number.isFinite(v)) return null
    return Math.round(v * 1e9) / 1e9
  } catch { return null }
}
function fmtDate(v: any): string {
  const s = String(plainValue(v) ?? '').trim()
  if (!s) return ''
  // A timestamp with a zone ("2026-01-14T18:30:00.000Z" — how a DB date of 15 Jan reaches the browser
  // from a server in IST) is shown in LOCAL time; taking its YYYY-MM-DD printed the day before
  const zoned = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(s)
  const m = zoned ? null : /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  const d = new Date(s)
  if (isNaN(d.getTime())) return s
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven',
  'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
function below1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100
  const parts: string[] = []
  if (h) parts.push(`${ONES[h]} Hundred`)
  if (r) parts.push(r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ' ' + ONES[r % 10] : ''}`)
  return parts.join(' ')
}
/** Indian system: 1,23,45,678.50 → "Rupees One Crore Twenty Three Lakh … and Fifty Paise Only" */
export function amountInWordsIN(v: any): string {
  // rounded to paise FIRST: 1234.996 used to give "… Thirty Four and One Hundred Paise"
  const num = Math.round(Math.abs(toNum(v)) * 100) / 100
  let rupees = Math.floor(num)
  const paise = Math.round((num - rupees) * 100)
  if (!rupees && !paise) return 'Rupees Zero Only'
  const parts: string[] = []
  const crore = Math.floor(rupees / 1e7); rupees %= 1e7
  const lakh  = Math.floor(rupees / 1e5); rupees %= 1e5
  const thou  = Math.floor(rupees / 1e3); rupees %= 1e3
  if (crore) parts.push(`${crore >= 1000 ? amountInWordsIN(crore).replace(/^Rupees |\s*Only$/g, '') : below1000(crore)} Crore`)
  if (lakh)  parts.push(`${below1000(lakh)} Lakh`)
  if (thou)  parts.push(`${below1000(thou)} Thousand`)
  if (rupees) parts.push(below1000(rupees))
  let s = parts.length ? `Rupees ${parts.join(' ')}` : 'Rupees Zero'
  if (paise) s += ` and ${below1000(paise)} Paise`
  return `${s} Only`
}

export function formatValue(v: any, f: ValueFormat = 'text'): string {
  const pv = plainValue(v)
  switch (f) {
    case 'number0': return pv === '' ? '' : toNum(pv).toLocaleString('en-IN', { maximumFractionDigits: 0 })
    case 'number2': return pv === '' ? '' : toNum(pv).toFixed(2)
    case 'number3': return pv === '' ? '' : toNum(pv).toFixed(3)
    case 'amount':  return pv === '' ? '' : toNum(pv).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    case 'date':    return fmtDate(pv)
    case 'words':   return amountInWordsIN(pv)
    case 'image':   return String(pv)      // images are drawn by the caller (<img>)
    default:        return String(pv ?? '')
  }
}

/** Case-insensitive property read (Oracle returns ADD1, Postgres add1). */
function getCI(obj: any, prop: string): any {
  if (obj === null || obj === undefined || typeof obj !== 'object') return undefined
  const direct = obj[prop]
  if (direct !== undefined) return direct
  const k = Object.keys(obj).find(x => x.toLowerCase() === prop.toLowerCase())
  return k === undefined ? undefined : obj[k]
}
/**
 * Header value by path:
 *   docid            → the field
 *   dc1.docid        → same (DC prefix ignored)
 *   ename.add1       → column "add1" of the option chosen in the Select field ename
 *                      (all columns of the field's SQL are available: add1, add2, pincode…)
 */
export function resolveHeader(header: Record<string, any> | undefined, path: string): any {
  const parts = String(path ?? '').split('.').map(p => p.trim()).filter(Boolean)
  if (!parts.length || !header) return undefined
  if (parts.length > 1 && /^dc\d+$/i.test(parts[0]) && !(parts[0] in header)) parts.shift()
  let v: any = header[parts[0]]
  for (const p of parts.slice(1)) v = getCI(v, p)
  return v
}

const esc = (s: any) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * Text placeholders:
 *   {{field}}            header field
 *   {{field|amount}}     with format (text number0 number2 number3 amount date words)
 *   {{sum:col}}          sum of a column of the first table that has it   {{sum:col|amount}}
 *   {{sum:dc3.col}}      sum of a column of a specific table DC
 *   {{count}}            rows of the first table     {{count:dc3}}  rows of table dc3
 *   {{today}}            current date (dd-mm-yyyy)
 *   {{datetime}}         current date and time (dd-mm-yyyy hh:mm)
 *   {{time}}             current time (hh:mm, 24-hour)
 */
/** dd-mm-yyyy hh:mm (local time) */
export function nowStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * Page stamp → CSS for the page-margin boxes (@bottom-left / -center / -right).
 * {{page}} / {{pages}} become the browser's page counters; everything else is filled now.
 */
function pageStampCss(design: IPrintDesign, data: PrintData): string {
  const ps = design.pageStamp
  if (!ps?.enabled) return ''
  // < > as CSS escapes too: this text sits inside <style>, so a value with "</style>…" closed it and
  // whatever followed was parsed as page markup
  const cssStr = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ').replace(/</g, '\\3C ').replace(/>/g, '\\3E ')}"`
  const content = (tpl: string) => {
    if (!tpl?.trim()) return ''
    // keep {{page}} / {{pages}} for the counters, fill every other placeholder
    const parts = String(tpl).split(/(\{\{\s*pages?\s*\}\})/i)
    return parts.map(part => {
      const m = /^\{\{\s*(pages?)\s*\}\}$/i.exec(part)
      if (m) return m[1].toLowerCase() === 'pages' ? 'counter(pages)' : 'counter(page)'
      const txt = fillTemplate(part, data)
      return txt ? cssStr(txt) : ''
    }).filter(Boolean).join(' ')
  }
  const pos = ps.position === 'top' ? 'top' : 'bottom'
  const font = `font: ${ps.fontSize ?? 8}pt ${design.fontFamily || 'Arial, sans-serif'}; color: ${ps.color || '#374151'};`
  const box = (where: string, tpl: string, align: string) => {
    const c = content(tpl)
    return c ? `@${pos}-${where} { content: ${c}; ${font} text-align: ${align}; vertical-align: middle; }` : ''
  }
  return box('left', ps.left, 'left') + box('center', ps.center, 'center') + box('right', ps.right, 'right')
}

/** Calculate an expression with header fields; sum(…) / count(…) run over the detail rows. */
export function evalHeaderExpr(expr: string, data: PrintData): number | null {
  const tables = Object.values(data.tables ?? {})
  const rowsFor = (inner: string): any[] => {
    // the table whose rows have the names used inside sum( … ); else the first table
    const names = (inner.match(/[A-Za-z_]\w*/g) || []).filter(n => !/^(round|abs|min|max|floor|ceil|iif)$/i.test(n))
    const hit = tables.find(rs => rs.some(r => r && names.some(n => Object.keys(r).some(k => k.toLowerCase() === n.toLowerCase()))))
    return hit ?? data.rows ?? []
  }
  const rowGet = (r: any) => (n: string) => {
    if (r && n in r) return r[n]
    const k = r ? Object.keys(r).find(x => x.toLowerCase() === n.toLowerCase()) : undefined
    return k !== undefined ? r[k] : resolveHeader(data.header, n)
  }
  return evalExpr(expr, n => resolveHeader(data.header, n), (inner, kind) => {
    const rows = rowsFor(inner)
    if (kind === 'count') return !inner.trim() ? rows.length : rows.filter(r => evalExpr(inner, rowGet(r))).length
    return Math.round(rows.reduce((t, r) => t + (evalExpr(inner, rowGet(r)) ?? 0), 0) * 1e9) / 1e9
  })
}

export function fillTemplate(text: string, data: PrintData): string {
  return String(text ?? '').replace(/\{\{\s*([^}|]+?)\s*(?:\|\s*([a-z0-9]+)\s*)?\}\}/gi, (_m, key: string, fmt?: string) => {
    const f = (fmt || 'text') as ValueFormat
    const k = key.trim()
    if (k === 'today') {
      // local date (toISOString is UTC: in IST a print before 05:30 showed yesterday)
      const d = new Date(), p = (n: number) => String(n).padStart(2, '0')
      return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`
    }
    if (k === 'datetime') return nowStamp()                     // dd-mm-yyyy hh:mm, local
    if (k === 'time') return nowStamp().slice(11)               // hh:mm, local
    // {{= qty * rate | number2}} → calculated from header fields
    if (k.startsWith('=')) { const v = evalHeaderExpr(k.slice(1), data); return v === null ? '' : formatValue(v, fmt ? f : 'number2') }
    if (k === 'printedAt' || k === 'now') return data.meta?.printedAt || nowStamp()
    if (k === 'printedBy') return data.meta?.printedBy ?? ''
    // a named DC that was not loaded counts / sums nothing (it fell back to the FIRST table's rows:
    // {{count:dc3}} printed another table's row count)
    const rowsOf = (dc?: string) => (dc && data.tables ? (data.tables[dc] ?? []) : data.rows || [])
    if (k === 'count') return String(rowsOf().length)
    if (k.startsWith('count:')) return String(rowsOf(k.slice(6).trim()).length)
    if (k.startsWith('sum:')) {
      let col = k.slice(4).trim(), rows = rowsOf()
      if (col.includes('.')) { const [dc, c] = col.split('.'); rows = rowsOf(dc); col = c }
      else if (data.tables && !rows.some(r => r && col in r)) {
        rows = Object.values(data.tables).find(rs => rs.some(r => r && col in r)) || rows
      }
      const total = rows.reduce((s, r) => s + toNum(r?.[col]), 0)
      return formatValue(Math.round(total * 1e6) / 1e6, fmt ? f : 'number2')
    }
    return formatValue(resolveHeader(data.header, k), f)       // docid, dc1.docid, ename.add1
  })
}

// ── CSS helpers ──────────────────────────────────────────────────────────────
function styleCss(s: IPrintStyle | undefined, defaults: { fontSize: number }): string {
  const st = s || {}
  const css: string[] = [`font-size:${st.fontSize ?? defaults.fontSize}pt`]
  if (st.bold)       css.push('font-weight:700')
  if (st.italic)     css.push('font-style:italic')
  if (st.underline)  css.push('text-decoration:underline')
  if (st.color)      css.push(`color:${st.color}`)
  if (st.background) css.push(`background:${st.background}`)
  if (st.border)     css.push(`border:${st.borderWidth ?? 1}px solid ${st.borderColor || '#000'}`)
  if (st.padding)    css.push(`padding:${st.padding}mm`)
  css.push(`justify-content:${st.vAlign === 'middle' ? 'center' : st.vAlign === 'bottom' ? 'flex-end' : 'flex-start'}`)
  css.push(`text-align:${st.align || 'left'}`)
  return css.join(';')
}

/** Layout table (fixed rows × columns of text / {{field}} cells) as a <table>.
 *  rowH (mm) = minimum row height when it flows in the body; unset = fill the element's box. */
function gridTableHtml(gIn: IGridElement, data: PrintData, rowH?: number): string {
  const g = fitGrid(gIn)
  const st = g.style || {}
  const bc = esc(g.borderColor || '#000')
  const b = g.borders || 'all'
  const sumW = g.colWidths.reduce((a, x) => a + x, 0) || 1
  const cellB = b === 'all' ? `border:1px solid ${bc}` : b === 'rows' ? `border-bottom:1px solid ${bc}` : ''
  const tblB = b === 'none' ? '' : `border:1px solid ${bc}`
  const hgt = rowH ? `;height:${rowH}mm` : ''
  const fill = (t: string) => esc(fillTemplate(t ?? '', data)).replace(/\n/g, '<br>')
  const head = g.showHeader
    ? `<tr>${g.headers.map(h => `<th style="${cellB};background:${esc(g.headerBg || '#eeeeee')};color:${esc(g.headerColor || st.color || '#000')};font-weight:${g.headerBold === false ? 400 : 700};text-align:${g.headerAlign || 'center'}${hgt}">${fill(h)}</th>`).join('')}</tr>` : ''
  const body = g.cells.map(row => {
    let skip = 0
    return `<tr>${row.map(c => {
      if (skip > 0) { skip--; return '' }
      const span = Math.max(1, c.colSpan || 1); skip = span - 1
      const css = [cellB, `text-align:${c.align || st.align || 'left'}`, `vertical-align:${c.vAlign || st.vAlign || 'middle'}`,
        c.bold !== undefined ? `font-weight:${c.bold ? 700 : 400}` : '', c.italic ? 'font-style:italic' : '',
        c.fontSize ? `font-size:${c.fontSize}pt` : '', c.color ? `color:${esc(c.color)}` : '', c.bg ? `background:${esc(c.bg)}` : ''].filter(Boolean).join(';')
      return `<td${span > 1 ? ` colspan="${span}"` : ''} style="${css}${hgt}">${fill(c.text)}</td>`
    }).join('')}</tr>`
  }).join('')
  return `<table class="lg" style="${tblB}${rowH ? ';height:auto' : ''}"><colgroup>${g.colWidths.map(w => `<col style="width:${(w / sumW * 100).toFixed(4)}%">`).join('')}</colgroup>${head}${body}</table>`
}

/** Picture of an image element / image-format field: shape (rounded / circle), fit and border. */
function shapedImg(pos: string, src: string, el: { shape?: string; radius?: number; fit?: string; style?: IPrintStyle }): string {
  if (!src) return ''
  const rad = imageRadius(el), st = el.style || {}
  const shape = rad ? `;border-radius:${rad === '50%' ? rad : `${rad}mm`};overflow:hidden` : ''
  const bord = st.border ? `;border:${st.borderWidth ?? 1}px solid ${esc(st.borderColor || st.color || '#000')};box-sizing:border-box` : ''
  return `<div class="el" style="${pos}${shape}${bord}"><img src="${esc(src)}" style="width:100%;height:100%;object-fit:${el.fit === 'cover' ? 'cover' : 'contain'};display:block" alt=""></div>`
}

function renderElement(el: IPrintElement, data: PrintData, baseFont: number, bandW = 0): string {
  // In a page band, x / width are % of the band width, so the band can shrink to the
  // printable width (print dialog margins) without cutting elements off. Heights stay mm.
  const pos = bandW > 0
    ? `left:${(el.x / bandW * 100).toFixed(4)}%;top:${el.y}mm;width:${(el.w / bandW * 100).toFixed(4)}%;height:${el.h}mm`
    : `left:${el.x}mm;top:${el.y}mm;width:${el.w}mm;height:${el.h}mm`
  switch (el.type) {
    case 'line': {
      const color = el.style?.color || '#000'
      const t = el.style?.borderWidth ?? 1
      const ls = el.lineStyle || 'solid'
      return !isVerticalLine(el)
        ? `<div class="el" style="${pos};border-top:${t}px ${ls} ${esc(color)};height:0"></div>`
        : `<div class="el" style="${pos};border-left:${t}px ${ls} ${esc(color)};width:0"></div>`
    }
    case 'box': {
      const s = el.style || {}
      return `<div class="el" style="${pos};border:${s.borderWidth ?? 1}px solid ${esc(s.borderColor || s.color || '#000')};${s.background ? `background:${esc(s.background)};` : ''}"></div>`
    }
    case 'qrcode': {
      const v = fillTemplate(el.value ?? '', data)
      return `<div class="el" style="${pos}">${qrSvg(v, el.level || 'M', el.style?.color || '#000000')}</div>`
    }
    case 'barcode': {
      const v = fillTemplate(el.value ?? '', data)
      const bars = barcodeSvg(v, el.style?.color || '#000000')
      if (!bars) return ''
      const fs = el.style?.fontSize ?? 8
      const txt = el.showText === false ? '' :
        `<div style="text-align:center;font:${fs}pt Arial,sans-serif;line-height:1.1;white-space:nowrap;overflow:hidden">${esc(v)}</div>`
      return `<div class="el" style="${pos};display:flex;flex-direction:column"><div style="flex:1;min-height:0">${bars}</div>${txt}</div>`
    }
    case 'image': {
      const src = el.srcField ? imageUrl(resolveHeader(data.header, el.srcField)) : el.src
      return shapedImg(pos, src, el)
    }
    case 'grid': {
      const st = el.style || {}
      const font = [`font-size:${st.fontSize ?? baseFont}pt`, st.bold ? 'font-weight:700' : '', st.italic ? 'font-style:italic' : '', st.color ? `color:${esc(st.color)}` : ''].filter(Boolean).join(';')
      return `<div class="el" style="${pos};${font};overflow:visible">${gridTableHtml(el, data, el.rowHeight && el.rowHeight > 0 ? el.rowHeight : undefined)}</div>`
    }
    case 'text': {
      // {{q1.garimage|image}} → the picture (path / URL / data:) instead of text
      const imgs: string[] = []
      const IMG_RE = /\{\{\s*([^}|]+?)\s*\|\s*image\s*\}\}/gi
      const onlyImg = /^\s*\{\{\s*[^}|]+?\s*\|\s*image\s*\}\}\s*$/i.test(el.text || '')
      const txt = String(el.text ?? '').replace(IMG_RE, (_m, key: string) => { imgs.push(imageUrl(resolveHeader(data.header, key.trim()))); return `\u0000${imgs.length - 1}\u0000` })
      if (onlyImg) return imgs[0] ? `<div class="el" style="${pos}"><img src="${esc(imgs[0])}" style="width:100%;height:100%;object-fit:contain" alt=""></div>` : ''
      const html = esc(fillTemplate(txt, data)).replace(/\n/g, '<br>')
        .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => imgs[+i] ? `<img src="${esc(imgs[+i])}" style="max-width:100%;max-height:100%;object-fit:contain;vertical-align:middle" alt="">` : '')
      return `<div class="el" style="${pos};${styleCss(el.style, { fontSize: baseFont })}"><div>${html}</div></div>`
    }
    case 'field': {
      if (el.format === 'image' && el.expr === undefined) {
        return shapedImg(pos, imageUrl(resolveHeader(data.header, el.field)), el)
      }
      const val = el.expr !== undefined
        ? (() => { const v = evalHeaderExpr(el.expr, data); return v === null ? '' : esc(formatValue(v, el.format === 'text' ? 'number2' : el.format)) })()
        : esc(formatValue(resolveHeader(data.header, el.field), el.format))
      // Label and value can look different: labelStyle overrides the element style for the label
      const ls = el.labelStyle || {}
      const lcss = [
        ls.fontSize ? `font-size:${ls.fontSize}pt` : '',
        ls.bold !== undefined ? `font-weight:${ls.bold ? 700 : 400}` : '',
        ls.italic !== undefined ? `font-style:${ls.italic ? 'italic' : 'normal'}` : '',
        ls.underline !== undefined ? `text-decoration:${ls.underline ? 'underline' : 'none'}` : '',
        ls.color ? `color:${esc(ls.color)}` : '',
      ].filter(Boolean).join(';')
      const inner = el.showLabel
        ? `<div style="display:flex;width:100%;align-items:baseline"><span style="flex:0 0 ${el.labelWidth}mm;text-align:${ls.align || 'left'};${lcss}">${esc(el.label)}</span>` +
          (el.hideColon ? '' : `<span style="flex:0 0 auto;${lcss}">:&nbsp;</span>`) +
          `<span style="flex:1;text-align:${el.style?.align || 'left'}">${val}</span></div>`
        : `<div>${val}</div>`
      return `<div class="el" style="${pos};${styleCss(el.style, { fontSize: baseFont })}">${inner}</div>`
    }
  }
  return ''
}

function renderBand(band: IPrintBand, data: PrintData, baseFont: number, contentW: number, extraHtml = ''): string {
  if (!band || band.height <= 0) return ''
  // extraHtml: tables placed at an X/Y inside the band (they may grow below it → overflow visible)
  return `<div class="band" style="width:100%;max-width:${contentW}mm;height:${band.height}mm${extraHtml ? ';overflow:visible' : ''}">${
    (band.elements || []).map(e => renderElement(e, data, baseFont, contentW)).join('')}${extraHtml}</div>`
}

// ── Cross-tab ────────────────────────────────────────────────────────────────
function aggregate(vals: any[], agg: CrossAgg): number | null {
  const present = (v: any) => { const p = plainValue(v); return p !== null && p !== undefined && String(p).trim() !== '' }
  if (agg === 'count') return vals.filter(present).length
  const nums = vals.filter(present).map(v => toNum(v))
  if (!nums.length) return null
  if (agg === 'sum') return Math.round(nums.reduce((a, b) => a + b, 0) * 1e6) / 1e6
  if (agg === 'avg') return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length * 1e6) / 1e6
  if (agg === 'min') return Math.min(...nums)
  return Math.max(...nums)
}
const label = (v: any) => { const p = plainValue(v); return p === null || p === undefined ? '' : String(p) }

function renderCrossTab(design: IPrintDesign, t: IPrintTable, x: ICrossTab, rows: any[], tableW: number, widthCss: string): string {
  const vals = x.values.length ? x.values : [{ field: '', caption: 'Count', agg: 'count' as CrossAgg, format: 'number0' as ValueFormat }]
  const nv = vals.length
  // distinct column values (+ sort)
  const colSeen = new Map<string, number>()        // label → sort key
  rows.forEach((r, i) => {
    const c = label(r?.[x.colField])
    if (colSeen.has(c)) return
    const key = x.colOrder === 'field' && x.colOrderField ? toNum(plainValue(r?.[x.colOrderField])) : i
    colSeen.set(c, key)
  })
  let cols = [...colSeen.keys()]
  if (x.colOrder === 'asc' || x.colOrder === 'desc') {
    const numeric = cols.every(c => c !== '' && !isNaN(Number(c)))
    cols.sort((a, b) => numeric ? Number(a) - Number(b) : a.localeCompare(b, undefined, { numeric: true }))
    if (x.colOrder === 'desc') cols.reverse()
  } else if (x.colOrder === 'field') cols.sort((a, b) => (colSeen.get(a)! - colSeen.get(b)!))
  // row groups in first-seen order
  const groups = new Map<string, { labels: string[]; rows: any[] }>()
  rows.forEach(r => {
    const labels = x.rowFields.map(f => label(r?.[f.field]))
    const k = JSON.stringify(labels)
    if (!groups.has(k)) groups.set(k, { labels, rows: [] })
    groups.get(k)!.rows.push(r)
  })
  if (x.rowOrder === 'asc') {
    const sorted = [...groups.entries()].sort((a, b) => a[1].labels.join('\u0001').localeCompare(b[1].labels.join('\u0001'), undefined, { numeric: true }))
    groups.clear(); sorted.forEach(([k, g]) => groups.set(k, g))
  }
  const cellOf = (subset: any[], v: typeof vals[0], col?: string) =>
    aggregate((col === undefined ? subset : subset.filter(r => label(r?.[x.colField]) === col)).map(r => v.field ? r?.[v.field] : 1), v.agg)
  const fmt = (n: number | null, v: typeof vals[0]) => n === null ? '' : esc(formatValue(n, v.format === 'text' ? 'number2' : v.format))

  // widths (mm) → % of the table so it scales like list tables
  const capW = nv > 1 ? (x.captionWidth || 22) : 0
  const widths = [...x.rowFields.map(f => f.width || 25), ...(capW ? [capW] : []), ...cols.map(() => x.cellWidth || 12), ...(x.rowTotals ? [x.totalWidth || 16] : [])]
  const sumW = widths.reduce((a, b) => a + b, 0) || 1
  const natural = Math.min(tableW, sumW)         // not wider than asked, not stretched beyond the columns
  const colgroup = `<colgroup>${widths.map(w => `<col style="width:${(w / sumW * 100).toFixed(4)}%">`).join('')}</colgroup>`
  // Squeezed (columns wider than the table): shrink the font instead of wrapping digits
  const squeeze = sumW > tableW ? Math.max(0.55, tableW / sumW) : 1
  const fs = +((t.fontSize || design.fontSize) * squeeze).toFixed(2)
  const pad = squeeze < 1 ? '0.4mm 0.5mm' : '0.6mm 1mm'
  const bd = t.borders === 'none' ? 'border:none' : '1px solid #000'
  const cellB = t.borders === 'all' ? `border:${bd}` : t.borders === 'rows' ? `border-bottom:${bd}` : 'border:none'
  const th = `${cellB};background:${t.headerBg || '#eee'};color:${t.headerColor || '#000'};font-weight:${t.headerBold === false ? 400 : 700};padding:${pad};text-align:center;vertical-align:middle`
  const td = `${cellB};padding:${pad};height:${t.rowHeight || 6}mm;vertical-align:middle`
  const two = !!x.colCaption
  const hRow1 = x.rowFields.map(f => `<th ${two ? 'rowspan="2"' : ''} style="${th}">${esc(f.caption || f.field)}</th>`).join('') +
    (capW ? `<th ${two ? 'rowspan="2"' : ''} style="${th}"></th>` : '') +
    (two ? `<th colspan="${cols.length || 1}" style="${th}">${esc(x.colCaption!)}</th>` : cols.map(c => `<th style="${th}">${esc(c)}</th>`).join('')) +
    (x.rowTotals ? `<th ${two ? 'rowspan="2"' : ''} style="${th}">${esc(x.totalCaption || 'Total')}</th>` : '')
  const head = `<thead><tr>${hRow1}</tr>${two ? `<tr>${cols.map(c => `<th style="${th}">${esc(c)}</th>`).join('')}</tr>` : ''}</thead>`
  const bodyRows: string[] = []
  groups.forEach(g => vals.forEach((v, vi) => {
    const lead = vi === 0 ? g.labels.map(l => `<td ${nv > 1 ? `rowspan="${nv}"` : ''} style="${td};text-align:center">${esc(l)}</td>`).join('') : ''
    const cap = capW ? `<td style="${td};text-align:center">${esc(v.caption)}</td>` : ''
    const cells = cols.map(c => `<td style="${td};text-align:right;white-space:nowrap">${fmt(cellOf(g.rows, v, c), v)}</td>`).join('')
    const tot = x.rowTotals ? `<td style="${td};text-align:right;font-weight:700;white-space:nowrap">${fmt(cellOf(g.rows, v), v)}</td>` : ''
    bodyRows.push(`<tr>${lead}${cap}${cells}${tot}</tr>`)
  }))
  const grand = x.colTotals ? vals.map((v, vi) => {
    // no row fields → no lead column in the header / body: a lead cell here moved every total one column right
    const gCap = x.grandCaption || 'Grand Total'
    const lead = vi === 0 && x.rowFields.length ? `<td colspan="${x.rowFields.length}" ${nv > 1 ? `rowspan="${nv}"` : ''} style="${th}">${esc(gCap)}</td>` : ''
    const cap = capW ? `<td style="${th}">${esc(x.rowFields.length ? v.caption : `${gCap} – ${v.caption}`)}</td>` : ''
    const cells = cols.map(c => `<td style="${th};text-align:right;white-space:nowrap">${fmt(cellOf(rows, v, c), v)}</td>`).join('')
    const tot = x.rowTotals ? `<td style="${th};text-align:right;white-space:nowrap">${fmt(cellOf(rows, v), v)}</td>` : ''
    return `<tr>${lead}${cap}${cells}${tot}</tr>`
  }).join('') : ''
  const width = widthCss === '100%' ? '100%' : `${(natural / tableW * parseFloat(widthCss)).toFixed(4)}%`
  return `<table class="dt" style="width:${width};font-size:${fs}pt">${colgroup}${head}<tbody>${bodyRows.join('')}</tbody>` +
    (grand ? `<tbody class="totals">${grand}</tbody>` : '') + `</table>`
}

/** Title above a table: size, bold / italic / underline, align, colours and a border. */
function tableTitleHtml(t: IPrintTable, data: PrintData, defaultSize: number, widthCss: string): string {
  if (!t.title) return ''
  const bc = esc(t.titleBorderColor || '#000')
  const b = t.titleBorder || 'none'
  const boxed = b !== 'none' || !!t.titleBg
  const css = [
    `font-size:${t.titleFontSize || defaultSize + 1}pt`,
    `font-weight:${t.titleBold === false ? 400 : 700}`,
    t.titleItalic ? 'font-style:italic' : '',
    t.titleUnderline ? 'text-decoration:underline' : '',
    `text-align:${t.titleAlign || 'left'}`,
    t.titleColor ? `color:${esc(t.titleColor)}` : '',
    t.titleBg ? `background:${esc(t.titleBg)}` : '',
    b === 'all' ? `border:1px solid ${bc};border-bottom:none` : b === 'bottom' ? `border-bottom:1px solid ${bc}` : b === 'topBottom' ? `border-top:1px solid ${bc};border-bottom:1px solid ${bc}` : '',
    // a boxed title sits on the table (no gap) with a little padding
    boxed ? 'margin:0;padding:0.6mm 1.2mm' : '',
    `width:${widthCss};box-sizing:border-box`,
  ].filter(Boolean).join(';')
  return `<div class="tt" style="${css}">${esc(fillTemplate(t.title, data))}</div>`
}

function renderTable(design: IPrintDesign, t: IPrintTable, data: PrintData, contentW: number, index: number, inRow = false, widthCss = '100%'): string {
  if (t?.kind === 'layout') {
    if (!t.layout) return ''
    const ls = t.layout.style || {}
    const font = [`font-size:${ls.fontSize ?? t.fontSize ?? design.fontSize}pt`, ls.bold ? 'font-weight:700' : '', ls.italic ? 'font-style:italic' : '', ls.color ? `color:${esc(ls.color)}` : ''].filter(Boolean).join(';')
    const titleL = tableTitleHtml(t, data, ls.fontSize ?? t.fontSize ?? design.fontSize, widthCss)
    return `<div class="tblock" style="margin-top:${inRow ? 0 : (t.gapBefore ?? (index === 0 ? 1 : 4))}mm">${titleL}` +
      `<div style="width:${widthCss};${font}">${gridTableHtml(t.layout, data, t.rowHeight || 6)}</div></div>`
  }
  if (!t || (t.kind !== 'crosstab' && !t.columns?.length)) return ''
  const srcRows = data.tables?.[t.dc] ?? (index === 0 ? data.rows : []) ?? []
  const cols = t.columns
  // Expression columns (qty * rate): calculated per row, in column order — a later one may use an earlier one;
  // names not in the row fall back to header fields. Totals / groups / stacking then use the result.
  const exprCols = cols.filter(c => c.expr?.trim())
  const allRows = !exprCols.length ? srcRows : srcRows.map(r => {
    const o: Record<string, any> = { ...r }
    const get = (n: string) => {
      if (n in o) return o[n]
      const k = Object.keys(o).find(x => x.toLowerCase() === n.toLowerCase())     // QTY / qty
      return k !== undefined ? o[k] : resolveHeader(data.header, n)
    }
    for (const c of exprCols) { const v = evalExpr(c.expr!, get); o[c.field] = v === null ? '' : v }
    return o
  })
  // A row counts as empty when every printed column is blank or zero
  const hasValue = (v: any) => { const s = String(plainValue(v) ?? '').trim(); return s !== '' && s !== '0' && toNum(s) !== 0 || (s !== '' && isNaN(Number(s.replace(/,/g, '')))) }
  const rows = t.skipEmptyRows ? allRows.filter(r => cols.some(c => hasValue(r?.[c.field]))) : allRows
  // No records → no table at all (title, column header, blank rows) unless the design wants it
  if (!rows.length && t.hideWhenEmpty !== false) return ''
  if (t.kind === 'crosstab' && t.crosstab) {
    const titleX = tableTitleHtml(t, data, t.fontSize || design.fontSize, widthCss)
    return `<div class="tblock" style="margin-top:${inRow ? 0 : (t.gapBefore ?? (index === 0 ? 1 : 4))}mm">${titleX}` +
      renderCrossTab(design, t, t.crosstab, rows, contentW, widthCss) + `</div>`
  }
  const serialW = t.showSerial ? 10 : 0
  // autoFit: widths from the printed text — long text gets room, short columns (colour, gsm) stay narrow;
  // a column is never narrower than its longest word, so words don't break (BLAC/K)
  const fitW: Record<string, number> = {}
  if (t.autoFit) {
    // capitals (and bold captions) are wider than an average character
    const len = (s: string) => { let n = 0; for (const ch of s) n += ch >= 'A' && ch <= 'Z' || ch === 'W' || ch === 'M' ? 1.25 : 1; return n }
    const words = (s: string, k = 1) => s.split(/\s+/).reduce((m, x) => Math.max(m, len(x) * k), 0)
    for (const c of cols) {
      let maxLen = 0, longWord = words(String(c.caption ?? ''), t.headerBold === false ? 1 : 1.12)
      for (const r of rows) {
        const s = String(plainValue(r?.[c.field]) ?? '')
        const shown = /^-?\d+(\.\d+)?$/.test(s) ? s.length + Math.floor(s.length / 3) + 2 : len(s)   // commas / decimals
        if (shown > maxLen) maxLen = shown
        const lw = words(s); if (lw > longWord) longWord = lw
      }
      if ((c as any).expr) maxLen = Math.max(maxLen, 12)          // calculated column: values aren't in the rows
      fitW[c.field] = Math.max(longWord, Math.min(Math.max(maxLen, 3), 45)) + 2   // + cell padding
    }
  }
  const colW = (c: IPrintColumn) => t.autoFit ? (fitW[c.field] ?? 10) : (c.width || 20)
  const sumW = cols.reduce((s, c) => s + colW(c), 0) + (t.autoFit ? serialW / 2.2 : serialW)
  const scale = sumW > 0 ? contentW / sumW : 1                      // fit to page width
  // column widths as % of the table → the table can shrink to the printable width
  const w = (mm: number) => `${(mm * scale / contentW * 100).toFixed(4)}%`
  const bd = t.borders === 'all' ? 'border:1px solid #000' : t.borders === 'rows' ? 'border-bottom:1px solid #999' : ''
  const th = `background:${esc(t.headerBg || '#eee')};color:${esc(t.headerColor || '#000')};font-weight:${t.headerBold ? 700 : 400};${bd}`
  const td = `${bd};height:${t.rowHeight || 6}mm`

  const colgroup = `<colgroup>${t.showSerial ? `<col style="width:${w(t.autoFit ? serialW / 2.2 : serialW)}">` : ''}${cols.map(c => `<col style="width:${w(colW(c))}">`).join('')}</colgroup>`
  const head = `<thead><tr>${t.showSerial ? `<th style="${th};text-align:center">${esc(t.serialCaption || 'S.No')}</th>` : ''}${
    cols.map(c => `<th style="${th};text-align:${(c.headerAlign as any) === 'value' ? c.align : (c.headerAlign || 'center')}">${esc(c.caption)}</th>`).join('')}</tr></thead>`
  // Stacked values: main value (optionally split on stackSep) + extra fields, one per line
  // a stacked field uses its own column's format; not in the table → ISO dates print as dates
  const fmtOf = (f: string, v: any): ValueFormat => cols.find(x => x.field === f)?.format
    ?? (/^\d{4}-\d{2}-\d{2}(T|$)/.test(String(v ?? '')) ? 'date' : 'text')
  const cellHtml = (r: any, c: IPrintColumn) => {
    const sep = c.stackSep || ''
    const extra = (c.stackFields || []).filter(f => f && f !== c.field)
    if (!sep && !extra.length) return esc(formatValue(r?.[c.field], c.format))
    const main = formatValue(r?.[c.field], c.format)
    const parts = sep ? main.split(sep).map(x => x.trim()).filter(Boolean) : [main]
    const subs = extra.map(f => formatValue(r?.[f], fmtOf(f, r?.[f]))).filter(v => v !== '')
    const lines = [...parts.map(esc), ...subs.map(v => `<span class="stk">${esc(v)}</span>`)]
    return lines.join('<br>')
  }
  // Same values (Merge / No Repeat): span[c][i] = rows the cell covers (0 = covered by the cell above),
  // blankRep[c][i] = repeated value left empty. Filled below, once group / page breaks are known.
  const span: Record<number, number[]> = {}, blankRep: Record<number, boolean[]> = {}
  const cellTd = (r: any, c: IPrintColumn, ci: number, i: number) => {
    const sp = span[ci]?.[i]
    if (sp === 0) return ''
    const rs = sp && sp > 1 ? ` rowspan="${sp}"` : ''
    const st = `${td};text-align:${c.align}${rs ? ';vertical-align:middle' : ''}`
    if (blankRep[ci]?.[i]) return `<td style="${st}"></td>`
    return c.format === 'image'
      ? `<td${rs} style="${st}">${imageUrl(r?.[c.field]) ? `<img src="${esc(imageUrl(r?.[c.field]))}" style="max-width:100%;max-height:${Math.max(4, (t.rowHeight || 6) - 1)}mm;object-fit:contain" alt="">` : ''}</td>`
      : `<td${rs} style="${st}">${cellHtml(r, c)}</td>`
  }
  const rowHtml = (r: any, i: number) => `<tr>${t.showSerial ? `<td style="${td};text-align:center">${i + 1}</td>` : ''}${
    cols.map((c, ci) => cellTd(r, c, ci, i)).join('')}</tr>`
  // Blank filler rows: column lines only (default), all lines, or no lines. The last one
  // closes the table with a bottom line (except 'none').
  const blankLines = t.blankRowLines ?? 'columns'
  const blankTd = (isLast: boolean) => {
    const h = `height:${t.rowHeight || 6}mm`
    if (t.borders !== 'all' || blankLines === 'none') return `${h};border:none`
    if (blankLines === 'all') return `${bd};${h}`
    return `border-left:1px solid #000;border-right:1px solid #000;border-top:none;border-bottom:${isLast ? '1px solid #000' : 'none'};${h}`
  }
  const blankRows = (n: number) => Array.from({ length: n }, (_, k) => {
    const st = blankTd(k === n - 1)
    return `<tr class="blank">${t.showSerial ? `<td style="${st}"></td>` : ''}${cols.map(() => `<td style="${st}"></td>`).join('')}</tr>`
  }).join('')

  const hasTotals = !!t.showTotals && cols.some(c => c.total)
  const totalRow = (label: string, subset: any[]) => {
    const firstTotal = cols.findIndex(c => c.total)
    const labelSpan = (t.showSerial ? 1 : 0) + Math.max(firstTotal, 0)
    const cells: string[] = []
    if (labelSpan > 0) cells.push(`<td colspan="${labelSpan}" style="${th};text-align:right">${esc(label)}</td>`)
    cols.forEach((c, idx) => {
      if (idx < firstTotal) return
      if (!c.total) { cells.push(`<td style="${th}"></td>`); return }
      const sum = Math.round(subset.reduce((s, r) => s + toNum(r?.[c.field]), 0) * 1e6) / 1e6
      cells.push(`<td style="${th};text-align:${c.align}">${esc(formatValue(sum, c.format === 'text' ? 'number2' : c.format))}</td>`)
    })
    // the first column is a total column and there is no S No: no room for the label on the totals
    // line, so it gets a line of its own (it used to vanish: "Total", "Page Total", group totals)
    if (labelSpan === 0) {
      const n = cols.length + (t.showSerial ? 1 : 0)
      return `<tr><td colspan="${n}" style="${th};text-align:left">${esc(label)}</td></tr><tr>${cells.join('')}</tr>`
    }
    return `<tr>${cells.join('')}</tr>`
  }
  // table-row-group (not footer-group) → totals printed once, after the last row
  const foot = hasTotals ? `<tbody class="totals">${totalRow(t.totalLabel || 'Total', rows)}</tbody>` : ''

  // ── Group by a column: header row with the value before each group, "<label> : <value>" total after it ──
  const gk = (t.groupKey || '').trim()
  const nColsAll = cols.length + (t.showSerial ? 1 : 0)
  const gKeyCol = cols.find(c => c.field === gk)
  const keyOf = (r: any) => String(plainValue(r?.[gk]) ?? '').trim()
  const keyText = (r: any) => gKeyCol && gKeyCol.format !== 'image' ? formatValue(r?.[gk], gKeyCol.format) : keyOf(r)
  const gStart: boolean[] = [], gEnd: boolean[] = [], gRows: any[][] = []
  if (gk) {
    let cur: any[] = []
    rows.forEach((r, i) => {
      gStart[i] = i === 0 || keyOf(r) !== keyOf(rows[i - 1])
      if (gStart[i]) { cur = []; }
      cur.push(r); gRows[i] = cur
      gEnd[i] = i === rows.length - 1 || keyOf(r) !== keyOf(rows[i + 1])
    })
  }
  const gBorder = t.groupHeaderBorder === 'all' ? 'border:1px solid #000'
    : t.groupHeaderBorder === 'bottom' ? 'border:none;border-bottom:1px solid #000'
    : t.groupHeaderBorder === 'none' ? 'border:none' : bd
  const gSt = t.groupHeaderStyle ?? 'bold'
  const gFont = `font-weight:${gSt.includes('bold') ? 700 : 400};font-style:${gSt.includes('italic') ? 'italic' : 'normal'}` +
    (t.groupHeaderFontSize ? `;font-size:${t.groupHeaderFontSize}pt` : '')
  const gHeadRow = (r: any) => `<tr class="grp"><td colspan="${nColsAll}" style="${gBorder};${gFont};background:${esc(t.groupHeaderBg || '#f3f4f6')};color:${esc(t.groupHeaderColor || '#000')};text-align:${t.groupHeaderAlign || 'left'};padding:0 2mm">${esc(keyText(r) || '—')}</td></tr>`
  const gFootRow = (r: any, subset: any[]) => {
    const label = `${t.groupTotalLabel || 'Total'} : ${keyText(r) || '—'}`
    return cols.some(c => c.total)
      ? totalRow(label, subset)
      : `<tr><td colspan="${nColsAll}" style="${th};text-align:right">${esc(label)}</td></tr>`
  }
  const rowOut = (r: any, i: number) => !gk ? rowHtml(r, i)
    : (t.groupHeader !== false && gStart[i] ? gHeadRow(r) : '') + rowHtml(r, i) + (t.groupFooter !== false && gEnd[i] ? gFootRow(r, gRows[i]) : '')

  // Fixed rows per page: one table per page, page break before each following one
  const perPage = Math.max(0, Math.floor(t.rowsPerPage || 0))
  // Same values: a run starts at row 0, a new group, a new page chunk, a changed value, or where a
  // Merge / No Repeat column on the left starts a run (nested: employee → name → designation)
  if (cols.some(c => c.sameValue)) {
    const brk = rows.map((_, i) => i === 0 || (gk ? !!gStart[i] : false) || (perPage > 0 && i % perPage === 0))
    const val = (r: any, c: IPrintColumn) => String(plainValue(r?.[c.field]) ?? '').trim()
    cols.forEach((c, ci) => {
      if (!c.sameValue) return
      const starts = rows.map((r, i) => brk[i] || val(r, c) !== val(rows[i - 1], c))
      if (c.sameValue === 'merge') {
        const sp = new Array(rows.length).fill(0)
        let s = 0
        for (let i = 1; i <= rows.length; i++) if (i === rows.length || starts[i]) { sp[s] = i - s; s = i }
        span[ci] = sp
      } else blankRep[ci] = starts.map(x => !x)
      starts.forEach((x, i) => { if (x) brk[i] = true })
    })
  }
  const chunks: any[][] = []
  if (perPage > 0) { for (let i = 0; i < rows.length; i += perPage) chunks.push(rows.slice(i, i + perPage)); if (!chunks.length) chunks.push([]) }
  // Closing line at the bottom of EVERY page the table spans: a <tfoot> repeats at the
  // bottom of each printed fragment, so a table cut by a page break is still closed
  // (with column-lines-only blank rows the last row on a page has no bottom border).
  const nCols = cols.length + (t.showSerial ? 1 : 0)
  const closer = t.borders === 'all'
    ? `<tfoot class="closer"><tr><td colspan="${nCols}" style="border:none;border-top:1px solid #000;height:0;padding:0;line-height:0;font-size:0"></td></tr></tfoot>`
    : ''
  const tableTag = (brk: boolean) =>
    `<table class="dt" style="width:${widthCss};font-size:${t.fontSize || design.fontSize}pt${brk ? ';break-before:page;page-break-before:always' : ''}">`
  const titleHtml = tableTitleHtml(t, data, t.fontSize || design.fontSize, widthCss)
  // side-by-side tables: the row wrapper carries the top margin
  const top = `<div class="tblock" style="margin-top:${inRow ? 0 : (t.gapBefore ?? (index === 0 ? 1 : 4))}mm">`
  if (!chunks.length) {
    return top + titleHtml + tableTag(false) + `${colgroup}${head}<tbody>${rows.map(rowOut).join('')}</tbody>${foot}${closer}</table></div>`
  }
  let n = 0
  const parts = chunks.map((chunk, pi) => {
    const last = pi === chunks.length - 1
    const body = chunk.map(r => rowOut(r, n++)).join('') +
      (t.fillBlankRows && last ? blankRows(Math.max(0, perPage - chunk.length)) : '')
    const pageTotal = hasTotals && t.pageTotals && chunks.length > 1 ? `<tbody class="totals">${totalRow(t.pageTotalLabel || 'Page Total', chunk)}</tbody>` : ''
    return (pi > 0 ? `<div style="break-before:page;page-break-before:always"></div>${_chunkHeader}` : '') +
      (pi === 0 || t.title ? titleHtml : '') +
      tableTag(false) + `${colgroup}${head}<tbody>${body}</tbody>${pageTotal}${last ? foot : ''}${closer}</table>` +
      (!last && _chunkFooter ? `<div style="margin-top:1mm">${_chunkFooter}</div>` : '')
  })
  return top + parts.join('') + `</div>`
}

// ── Public ───────────────────────────────────────────────────────────────────
/** Labels mode: one label per data row, `cols` across, explicit pages. */
function renderLabels(design: IPrintDesign, data: PrintData, baseFont: number): string {
  const ls = design.labelSheet!, band = design.label!
  const src: Record<string, any>[] = (ls.source && data.tables?.[ls.source]) || []
  // copies: fixed number, or from a row field
  const rows: Record<string, any>[] = []
  let copiesFieldMissing = 0
  src.forEach(r => {
    let n = ls.copies && ls.copies > 1 ? ls.copies : 1
    if (ls.copiesField) {
      // Only a real number in the row changes the count. A column the row doesn't have
      // (or an empty / non-numeric value) keeps "Copies" — it used to become 0 labels.
      const raw = plainValue(resolveHeader(r, ls.copiesField))
      const v = raw === null || raw === undefined || String(raw).trim() === '' ? NaN : Number(raw)
      if (Number.isFinite(v)) n = Math.max(0, Math.min(500, Math.round(v)))
      else copiesFieldMissing++
    }
    for (let k = 0; k < n; k++) rows.push(r)
  })
  if (!rows.length && src.length) {
    // rows came back, but "Copies from a row field" gave 0 for every one of them
    return `<div class="lpage"><div style="padding:10mm;color:#6b7280;font:11pt Arial;line-height:1.6">` +
      `<b>${src.length}</b> rows in <b>${esc(ls.source)}</b>, but <b>Copies from a row field</b> (` +
      `<b>${esc(ls.copiesField || '')}</b>) is 0 for all of them, so no labels were printed.` +
      `<div style="margin-top:3mm;font-size:10pt">css-dev → Print designer → Layout → set "Copies from a row field" to "— use Copies above —", or to a column with the number of labels.</div>` +
      `</div></div>`
  }
  if (!rows.length) {
    const isSql = ls.source.startsWith('sql:')
    const info = isSql ? data.sqlInfo?.[ls.source.slice(4)] : undefined
    if (isSql && !info) {
      const names = (design.queries ?? []).map(q => q.name)
      return `<div class="lpage"><div style="padding:10mm;color:#b91c1c;font:11pt Arial;line-height:1.6">` +
        `The label source <b>${esc(ls.source)}</b> is not a SQL of this design` +
        (names.length ? ` (SQLs here: <b>${names.map(esc).join(', ')}</b>)` : ' (it has no SQL)') +
        `.<br>css-dev → Print → this design → Page → <b>One label per row of</b> → choose the SQL again, then Save.</div></div>`
    }
    const params = info ? Object.entries(info.params).map(([k, v]) => `:${esc(k)} = ${v === null || v === undefined ? '<i>NULL</i>' : esc(v)}`).join('<br>') : ''
    return `<div class="lpage"><div style="padding:10mm;color:#6b7280;font:11pt Arial;line-height:1.6">` +
      `No rows in <b>${esc(ls.source || '(no data source)')}</b>` +
      (params ? `<div style="margin-top:4mm;font:10pt monospace;color:#374151">The SQL ran with:<br>${params}</div>` +
        `<div style="margin-top:3mm;font-size:10pt">A parameter that is NULL, or has a different value than your Test values, is the usual cause.</div>` : '') +
      `</div></div>`
  }
  const { cols, perPage } = labelGrid(design)
  const bd = ls.border === 'none' ? '' : `outline:0.2mm ${ls.border} #9ca3af;outline-offset:-0.1mm;`
  const labelHtml = (r: Record<string, any>, idx: number) => {
    // row values first, then header values — {{bundleno}}, {{iono}}, {{$label}} …
    const d: PrintData = { ...data, header: { ...data.header, ...r, $label: idx + 1 } }
    return `<div class="label" style="width:${ls.width}mm;height:${band.height}mm;${bd}">` +
      band.elements.map(el => renderElement(el, d, baseFont)).join('') + `</div>`
  }
  const pages: string[] = []
  for (let p = 0; p < rows.length; p += perPage) {
    const chunk = rows.slice(p, p + perPage)
    pages.push(`<div class="lpage"><div class="lgrid" style="grid-template-columns:repeat(${cols}, ${ls.width}mm);` +
      `column-gap:${ls.gapX}mm;row-gap:${ls.gapY}mm">${chunk.map((r, k) => labelHtml(r, p + k)).join('')}</div></div>`)
  }
  return pages.join('')
}

/** Watermark layer: absolute over the sheet on screen, fixed (= every page) in print. */
function watermarkHtml(design: IPrintDesign, data: PrintData): string {
  const w = design.watermark
  if (!w || !w.enabled) return ''
  const op = Math.min(1, Math.max(0.02, w.opacity ?? 0.12))
  const rot = `transform:rotate(${w.angle ?? -35}deg)`
  if (w.kind === 'image') {
    return w.image ? `<div class="wm"><img src="${esc(w.image)}" alt="" style="width:${w.size ?? 60}%;opacity:${op};${rot}"></div>` : ''
  }
  const text = fillTemplate(w.text ?? '', data)
  if (!text.trim()) return ''
  return `<div class="wm"><div style="${rot};font:700 ${w.fontSize ?? 72}pt Arial,sans-serif;color:${esc(w.color || '#9ca3af')};opacity:${op};white-space:nowrap;letter-spacing:4px">${esc(text)}</div></div>`
}

export function renderPrintHtml(designIn: IPrintDesign, data: PrintData, opts: RenderOptions = {}): string {
  const design = normalizeDesign(designIn)
  _imageBase = opts.imageBase ?? ''
  const { pageW, pageH, contentW } = pageDims(design)
  const m = design.page.margin
  const base = design.fontSize || 10
  const hdr = renderBand(design.header, data, base, contentW)
  // Tables placed at an X/Y inside the footer band (placement 'footerAt')
  const atTables = design.tables.map((t, i) => ({ t, i })).filter(x => x.t.placement === 'footerAt').map(({ t, i }) => {
    const x = Math.max(0, Math.min(contentW - 10, t.footerX ?? 0))
    const w = Math.min(contentW - x, Math.max(10, t.width || (contentW - x)))
    const html = renderTable(design, t, data, w, i, true, '100%')
    return html ? `<div style="position:absolute;left:${(x / contentW * 100).toFixed(4)}%;top:${Math.max(0, t.footerY ?? 0)}mm;width:${(w / contentW * 100).toFixed(4)}%">${html}</div>` : ''
  }).join('')
  const ftrBand = renderBand(design.footer, data, base, contentW, atTables)
  // Tables: one per line, or several side by side (sameRow). Each has its own width.
  // Tables grouped in rows; each row prints where its first table is placed
  const place = (t: IPrintTable) => t.placement ?? 'body'
  const tablesAt = (where: string) => tableRows(design.tables).filter(row => place(row[0].t) === where).map((row, ri) => {
    const out = (() => {
    const widthOf = (t: IPrintTable) => Math.min(contentW, Math.max(10, t.width || contentW))
    const pct = (mm: number) => `${(mm / contentW * 100).toFixed(4)}%`
    // X: the row's first table can start right of the left margin (never pushed off the page)
    const xOf = (t: IPrintTable) => Math.max(0, Math.min(t.x ?? 0, contentW - widthOf(t)))
    if (row.length === 1) {
      const t = row[0].t, w = widthOf(t), x = xOf(t)
      if (!x) return renderTable(design, t, data, w, row[0].i, false, pct(w))
      // the wrapper is (content − x) wide, so the table's % width is taken of that
      const html = renderTable(design, t, data, w, row[0].i, false, `${(w / (contentW - x) * 100).toFixed(4)}%`)
      return html ? `<div style="margin-left:${pct(x)}">${html}</div>` : ''
    }
    const first = row[0]
    // side by side: a hidden (empty) table leaves no gap; the others keep their place
    const cellHtml = row.map(({ t, i }) => ({ t, html: renderTable(design, t, data, widthOf(t), i, true, '100%') }))
    if (cellHtml.every(c => !c.html)) return ''
    const lead = xOf(first.t)
    const cells = cellHtml.filter(c => c.html).map(({ t, html }, k) =>
      `<div style="flex:0 1 ${pct(widthOf(t))};${k ? `margin-left:${pct(t.gapLeft ?? 4)};` : lead ? `margin-left:${pct(lead)};` : ''}min-width:0">${html}</div>`).join('')
    return `<div class="trow" style="display:flex;align-items:flex-start;margin-top:${first.t.gapBefore ?? (first.i === 0 ? 1 : 4)}mm">${cells}</div>`
    })()
    // "Page break before" — a body table that starts a new page (never before the very first table)
    return out && where === 'body' && ri > 0 && row[0].t.pageBreakBefore
      ? `<div style="break-before:page;page-break-before:always;height:0;overflow:hidden"></div>${out}` : out
  }).join('')
  // Footer = tables placed above its fields + [fields | tables beside them] + tables placed below
  const fAbove = tablesAt('footerAbove'), fBelow = tablesAt('footerBelow')
  const sideTables = design.tables.map((t, i) => ({ t, i })).filter(x => place(x.t) === 'footerSide')
  let fMiddle = ftrBand
  if (sideTables.length) {
    const pctW = (mm: number) => `${(mm / contentW * 100).toFixed(4)}%`
    const fb = design.footer
    const els = fb.height > 0 ? fb.elements : []
    const minX = els.length ? Math.max(0, Math.min(...els.map(e => e.x))) : contentW
    const maxX = els.length ? Math.min(contentW, Math.max(...els.map(e => e.x + e.w))) : 0
    const gapOf = (t: IPrintTable, k: number) => (k ? (t.gapLeft ?? 4) : 0)
    const wanted = sideTables.reduce((sum, { t }, k) => sum + Math.min(contentW, Math.max(10, t.width || 60)) + gapOf(t, k), 0)
    // Put the tables in the free side: LEFT of the fields when they fit there (fields drawn on
    // the right, like x = 100…190), otherwise RIGHT of the fields. Fields keep their positions.
    const tablesLeft = els.length > 0 && minX >= Math.min(wanted, contentW * 0.25) && minX >= (contentW - maxX)
    const area = els.length ? (tablesLeft ? minX : contentW - maxX) : contentW
    const tablesHtml = sideTables.map(({ t, i }, k) => {
      const w = Math.min(area, Math.max(10, t.width || (area - 4 * (sideTables.length - 1)) / sideTables.length))
      const html = renderTable(design, t, data, w, i, true, '100%')
      return html ? `<div style="flex:0 1 ${(w / Math.max(area, 1) * 100).toFixed(4)}%;${k ? `margin-left:${((t.gapLeft ?? 4) / Math.max(area, 1) * 100).toFixed(4)}%;` : ''}min-width:0">${html}</div>` : ''
    }).filter(Boolean)
    const tablesBox = tablesHtml.length
      ? `<div style="flex:0 0 ${pctW(area)};display:flex;align-items:flex-start;min-width:0">${tablesHtml.join('')}</div>` : ''
    let fieldsBox = ''
    if (els.length) {
      // the band part that holds the fields, re-based so the fields stay where they were drawn
      const from = tablesLeft ? minX : 0, width = tablesLeft ? contentW - minX : maxX
      const band: IPrintBand = { ...fb, elements: fb.elements.map(e => ({ ...e, x: e.x - from })) }
      fieldsBox = `<div style="flex:0 0 ${pctW(width)};min-width:0">${renderBand(band, data, base, width)}</div>`
    }
    const items = tablesLeft ? [tablesBox, fieldsBox] : [fieldsBox, tablesBox]
    fMiddle = (tablesBox || fieldsBox)
      ? `<div class="frow" style="display:flex;align-items:flex-start;justify-content:space-between;margin-top:1mm">${items.filter(Boolean).join('')}</div>` : ''
  }
  const ftr = (fAbove || fMiddle || fBelow) ? `${fAbove}${fMiddle}${fBelow}` : ''

  const isLabels = design.mode === 'labels'
  // Page stamp needs a real page margin on its side (the margin boxes live there)
  const stampOn = !!design.pageStamp?.enabled
  const stampTop = stampOn && design.pageStamp!.position === 'top'
  const stampBottom = stampOn && !stampTop
  const stampCss = pageStampCss(design, data)

  // Chrome repeats a table header (thead) / footer (tfoot) on every page only while it is at
  // most about a quarter of the page. A taller "repeat" band would silently print on page 1
  // only. When a body table pages itself (Rows per page), print such a band at every page
  // break ourselves instead (and keep it out of thead/tfoot so it never appears twice).
  const pageArea = pageH - (stampTop ? m.top : 0) - (stampBottom ? m.bottom : 0)
  const repeatLimit = pageArea * 0.25 - 1
  const paged = design.tables.some(t => (t.placement ?? 'body') === 'body' && t.kind !== 'crosstab' && (t.rowsPerPage || 0) > 0)
  const hdrExplicit = !!hdr && design.header.repeat && paged && (design.header.height + (stampTop ? 0 : m.top)) > repeatLimit
  const ftrExplicit = !!ftr && design.footer.repeat && paged && (design.footer.height + (stampBottom ? 0 : m.bottom)) > repeatLimit
  _chunkHeader = hdrExplicit ? hdr : ''
  _chunkFooter = ftrExplicit ? ftr : ''
  const tbl = tablesAt('body')
  _chunkHeader = ''; _chunkFooter = ''
  const hdrInThead = !!hdr && design.header.repeat && !hdrExplicit
  const ftrInTfoot = !!ftr && design.footer.repeat && !ftrExplicit

  const bodyParts: string[] = []
  if (hdr && !hdrInThead) bodyParts.push(hdr)
  if (tbl) bodyParts.push(tbl)
  if (ftr && !ftrInTfoot) bodyParts.push(ftr)
  const layout = isLabels ? renderLabels(design, data, base) :
    // Print margins come from spacer rows that repeat on every page (with @page margin 0),
    // so the result does not depend on the browser's "Margins" setting and the
    // browser's own header/footer (URL, date) has no room to print.
    `<table class="layout"><thead><tr class="pm"><td style="height:${stampTop ? 0 : m.top}mm"></td></tr>${hdrInThead ? `<tr><td>${hdr}</td></tr>` : ''}</thead>` +
    `<tbody><tr><td>${bodyParts.join('')}</td></tr></tbody>` +
    `<tfoot>${ftrInTfoot ? `<tr><td>${ftr}</td></tr>` : ''}<tr class="pm"><td style="height:${stampBottom ? 0 : m.bottom}mm"></td></tr></tfoot></table>`

  const title = esc(data.title || design.caption || design.name)
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
@page { size: ${pageW}mm ${pageH}mm; margin: ${stampTop ? m.top : 0}mm ${stampOn ? m.right : 0}mm ${stampBottom ? m.bottom : 0}mm ${stampOn ? m.left : 0}mm; ${stampCss} }
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:${design.fontFamily || 'Arial, sans-serif'};font-size:${base}pt;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}
table.layout{border-collapse:collapse;width:100%;max-width:${contentW}mm;table-layout:fixed}
table.layout>thead{display:table-header-group}
table.layout>tfoot{display:table-footer-group}
table.layout>*>tr>td{padding:0;vertical-align:top}
.band{position:relative;overflow:hidden}
.el{position:absolute;overflow:hidden;display:flex;flex-direction:column;line-height:1.25;white-space:normal;word-break:break-word}
.el>div{width:100%}
table.dt{border-collapse:collapse;table-layout:fixed;margin:0}
table.lg{border-collapse:collapse;table-layout:fixed;width:100%;height:100%;margin:0}
table.lg th,table.lg td{padding:0.4mm 1.2mm;overflow:hidden;word-break:break-word;line-height:1.2}
.wm{pointer-events:none;z-index:50;display:flex;align-items:center;justify-content:center;overflow:hidden}
@media screen{.sheet{position:relative}.wm{position:absolute;inset:0}}
@media print{.wm{position:fixed;inset:0}}
.tt{margin:0 0 1mm 0}
.tblock{break-inside:auto}
table.dt thead{display:table-header-group}
table.dt th,table.dt td{padding:0.6mm 1.2mm;overflow:hidden;word-break:break-word;vertical-align:middle}
table.dt tr{page-break-inside:avoid;break-inside:avoid}
table.dt .stk{font-size:88%;color:#374151}
.toolbar{position:sticky;top:0;z-index:10;display:flex;gap:8px;justify-content:center;padding:8px;background:#1f2937}
.toolbar button{padding:6px 16px;border-radius:6px;border:none;cursor:pointer;font:600 13px Arial,sans-serif}
@media screen{
  body{background:#e5e7eb}
  .sheet{background:#fff;width:${pageW}mm;min-height:${design.page.orientation === 'landscape' ? 150 : 200}mm;margin:10mm auto;padding:${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm;box-shadow:0 2px 12px rgba(0,0,0,.2)}
}
@media screen{tr.pm{display:none}}
@media print{.toolbar{display:none}.sheet{margin:0;box-shadow:none;box-sizing:border-box;width:100%;${stampOn
  // stamp on: left/right margins are real page margins (so the stamp lines up with the content)
  ? `max-width:${pageW - m.left - m.right}mm;padding:0`
  : `max-width:${pageW}mm;padding:0 ${m.right}mm 0 ${m.left}mm`}}
  /* If the print dialog adds its own margins (Margins: Minimum / Custom / printer), the
     printable width is smaller than the design: shrink to it instead of cutting off the right side. */
}
${isLabels ? `
/* labels mode: every page is an explicit block of pageW × pageH */
.sheet{padding:0 !important;width:auto !important;min-height:0 !important;background:none !important;box-shadow:none !important;margin:0 auto !important}
.lpage{width:${stampOn ? pageW - m.left - m.right : pageW}mm;height:${pageH - (stampTop ? m.top : 0) - (stampBottom ? m.bottom : 0)}mm;padding:${stampTop ? 0 : m.top}mm ${stampOn ? 0 : m.right}mm ${stampBottom ? 0 : m.bottom}mm ${stampOn ? 0 : m.left}mm;overflow:hidden;background:#fff;position:relative}
@media screen{.lpage{width:${pageW}mm;height:${pageH}mm;padding:${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm}}
.lgrid{display:grid;align-content:start}
.label{position:relative;overflow:hidden}
@media screen{.lpage{margin:10mm auto;box-shadow:0 2px 12px rgba(0,0,0,.2)}}
@media print{.lpage{break-after:page;page-break-after:always}.lpage:last-child{break-after:auto;page-break-after:auto}}` : ''}
</style></head><body>${opts.showToolbar !== false ? `<div class="toolbar"><button id="css-print-btn" type="button" style="background:#2563eb;color:#fff">Print / Save as PDF</button>${opts.showClose === false ? '' : '<button id="css-close-btn" type="button">Close</button>'}</div>` +
      // No inline onclick: the server's CSP (helmet: script-src-attr 'none') blocks
      // inline event handlers; an inline <script> block is allowed by script-src.
      `<script>(function(){var p=document.getElementById('css-print-btn');if(p)p.addEventListener('click',function(){window.print()});` +
      `var c=document.getElementById('css-close-btn');if(c)c.addEventListener('click',function(){window.close()})})()</script>` : ''}<div class="sheet">${watermarkHtml(design, data)}${layout}</div>${
    opts.autoPrint ? `<script>window.addEventListener('load',function(){setTimeout(function(){window.print()},300)})</script>` : ''}</body></html>`
}

/** Opens the rendered HTML in a new window (must be called from a click handler). */
export function openPrintWindow(html: string): boolean {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.open()
  w.document.write(html)
  w.document.close()
  return true
}