/**
 * Print BUNDLE — several visual designs printed one after another as ONE document
 * (e.g. a Personal File: check list + appointment order + induction …).
 *
 * Each member design is rendered by renderPrintHtml() as usual; here the finished pages are
 * merged: every design's CSS is scoped to its own wrapper (.bd0, .bd1 …) so the designs do not
 * disturb each other, and each design starts on a new page. The page size / margins (@page) and the
 * page stamp ("Page {{page}} of {{pages}}") of the FIRST design apply to the whole document.
 */

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Prefix every selector of `css` with `scope`; @page is kept only when `keepPage` (first design). */
export function scopeCss(css: string, scope: string, keepPage: boolean): string {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let out = '', i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const prelude = css.slice(i, open).trim()
    let depth = 1, j = open + 1
    while (j < css.length && depth) { const c = css[j]; if (c === '{') depth++; else if (c === '}') depth--; j++ }
    const inner = css.slice(open + 1, j - 1)
    i = j
    if (/^@page\b/i.test(prelude)) { if (keepPage) out += `${prelude}{${inner}}\n`; continue }
    if (/^@(media|supports)\b/i.test(prelude)) { out += `${prelude}{${scopeCss(inner, scope, false)}}\n`; continue }
    if (prelude.startsWith('@')) { out += `${prelude}{${inner}}\n`; continue }
    const sels = prelude.split(',').map(s => s.trim()).filter(Boolean).map(s => {
      if (s === '*') return `${scope} *`
      if (/^(html|body)$/i.test(s)) return scope
      if (/^(html|body)\s/i.test(s)) return s.replace(/^(html|body)/i, scope)
      return `${scope} ${s}`
    })
    if (sels.length) out += `${sels.join(',')}{${inner}}\n`
  }
  return out
}

/** `<style>` text and body of a page made by renderPrintHtml (toolbar and auto-print turned off). */
function splitPage(html: string): { css: string; body: string } {
  const css = (/<style>([\s\S]*?)<\/style>/.exec(html)?.[1]) ?? ''
  const a = html.indexOf('<body>'), z = html.lastIndexOf('</body>')
  return { css, body: a >= 0 ? html.slice(a + 6, z >= 0 ? z : undefined) : html }
}

export interface BundleOpts { title: string; autoPrint?: boolean; showToolbar?: boolean; showClose?: boolean }

/** Merge the finished pages of the member designs into one printable page. */
export function mergeBundleHtml(pages: string[], o: BundleOpts): string {
  const parts = pages.map(splitPage)
  const css = parts.map((p, i) => scopeCss(p.css, `.bd${i}`, i === 0)).join('\n')
  const sections = parts.map((p, i) => `<div class="bd bd${i}">${p.body}</div>`).join('')
  const toolbar = o.showToolbar !== false
    ? `<div class="toolbar"><button id="css-print-btn" type="button" style="background:#2563eb;color:#fff">Print / Save as PDF</button>${o.showClose === false ? '' : '<button id="css-close-btn" type="button">Close</button>'}</div>` +
      `<script>(function(){var p=document.getElementById('css-print-btn');if(p)p.addEventListener('click',function(){window.print()});` +
      `var c=document.getElementById('css-close-btn');if(c)c.addEventListener('click',function(){window.close()})})()</script>`
    : ''
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(o.title)}</title><style>
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.toolbar{position:sticky;top:0;z-index:10;display:flex;gap:8px;justify-content:center;padding:8px;background:#1f2937}
.toolbar button{padding:6px 16px;border-radius:6px;border:none;cursor:pointer;font:600 13px Arial,sans-serif}
@media screen{body{background:#e5e7eb}}
@media print{.toolbar{display:none}}
.bd{position:relative}
.bd + .bd{break-before:page;page-break-before:always}
@media print{.bd .wm{position:absolute !important}}
${css}
</style></head><body>${toolbar}${sections}${o.autoPrint ? `<script>window.addEventListener('load',function(){setTimeout(function(){window.print()},300)})</script>` : ''}</body></html>`
}