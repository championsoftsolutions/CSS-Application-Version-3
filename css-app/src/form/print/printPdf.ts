// ─────────────────────────────────────────────────────────────────────────────
// form.printPdf(name, type?) — a print as a PDF file, for mail attachments etc.
//   FastReport (.frx) → the PDF the report server produces
//   Visual design     → rendered in a hidden frame and converted to PDF here:
//                       page size from the design's @page, page breaks between rows
//                       (never through a row) and at the design's explicit breaks.
// Returns { filename, name, base64, size, type } — `name` lets attachment(pdf) store it too.
// ─────────────────────────────────────────────────────────────────────────────
import { findPrintDesign, buildDesignPrintHtml } from './designPrint'
import { apiInstance } from '../../api'
import { useAuthStore } from '../../store/auth'

export interface PdfFile { filename: string; name: string; base64: string; size: number; type: 'application/pdf' }

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf); let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
const safeName = (s: string) => (String(s || 'print').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').trim() || 'print')

/** Page stamp (@top/@bottom-left/center/right margin boxes) → texts drawn on every PDF page. */
type Stamp = { pos: 'top' | 'bottom'; where: 'left' | 'center' | 'right'; parts: ({ text: string } | { counter: string })[]; size: number; color: string }
function parseStamps(html: string): Stamp[] {
  const out: Stamp[] = []
  const re = /@(top|bottom)-(left|center|right)\s*\{\s*content:\s*(.*?);\s*font:\s*([\d.]+)pt[^;]*;\s*color:\s*([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const parts: Stamp['parts'] = []
    const tk = /"((?:[^"\\]|\\.)*)"|counter\((pages?)\)/g
    let t: RegExpExecArray | null
    while ((t = tk.exec(m[3]))) parts.push(t[2] ? { counter: t[2] } : { text: t[1].replace(/\\(.)/g, '$1') })
    out.push({ pos: m[1] as Stamp['pos'], where: m[2] as Stamp['where'], parts, size: parseFloat(m[4]) || 8, color: m[5].trim() })
  }
  return out
}
const hexRgb = (c: string): [number, number, number] => {
  const h = c.replace('#', ''); const f = h.length === 3 ? h.split('').map(x => x + x).join('') : h
  const n = parseInt(f.slice(0, 6), 16); return isNaN(n) ? [55, 65, 81] : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

// ── Real PDF from the server (headless Chrome / Edge): selectable text, sharp at any zoom ─────
// Same layout as the browser's Print → Save as PDF. When the server has no Chrome / Edge (503
// NO_BROWSER) or fails, the image-based PDF below is used — once off, it stays off for the session.
let serverPdfOff = false

/** <img> sources that are not inline yet → data: URLs (fetched here, with this browser's session) */
async function inlineImages(html: string): Promise<string> {
  const srcs = Array.from(new Set(Array.from(html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)).map(m => m[1])))
    .filter(u => !/^(data:|blob:)/i.test(u) && !/^\s*$/.test(u)).slice(0, 200)
  if (!srcs.length) return html
  const map = new Map<string, string>()
  await Promise.all(srcs.map(async u => {
    try {
      const abs = new URL(u.replace(/&amp;/g, '&'), location.href).href
      const r = await fetch(abs, { credentials: 'include' }); if (!r.ok) return
      const b = await r.blob(); if (b.size > 8 * 1024 * 1024) return
      map.set(u, await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(b) }))
    } catch { /* leave the URL — the server resolves it against its own address */ }
  }))
  return html.replace(/(<img\b[^>]*?\ssrc\s*=\s*["'])([^"']+)(["'])/gi, (m, a, u, z) => map.has(u) ? a + map.get(u) + z : m)
}

async function serverHtmlToPdf(html: string, app: string, filename?: string): Promise<Blob | null> {
  if (serverPdfOff || !app) return null
  try {
    const res = await apiInstance.post(`/api/app-users/${encodeURIComponent(app)}/html-pdf`, { html: await inlineImages(html), filename },
      { responseType: 'blob', timeout: 90000 })
    const blob: Blob = res.data
    if (blob && blob.size > 0 && (blob.type || '').includes('pdf')) return blob
    return null
  } catch (e: any) {
    const st = e?.response?.status
    if (st === 503 || st === 404) serverPdfOff = true      // no Chrome / Edge on the server, or an older server
    console.warn('[printPdf] server PDF not available — using the image PDF', st ?? e?.message ?? e)
    return null
  }
}

/**
 * Print HTML → PDF blob. Real (text) PDF from the server when it can, else the image PDF.
 */
export async function htmlToPdf(htmlIn: string, opts: { app?: string; filename?: string; imageOnly?: boolean } = {}): Promise<Blob> {
  if (!opts.imageOnly) {
    const app = opts.app || (useAuthStore as any).getState?.()?.app || ''
    const real = await serverHtmlToPdf(htmlIn, app, opts.filename)
    if (real) return real
  }
  return htmlToPdfImage(htmlIn)
}

/**
 * Image PDF (fallback): print-design HTML → PDF blob, laid out like the browser's PRINT (not the on-screen preview):
 * print CSS on / screen CSS off, page size + margins from @page and the spacer rows, page breaks
 * between rows (and at explicit breaks), the watermark on every page, the page stamp
 * (Printed by / Page x of y / date) in the margin of every page.
 */
export async function htmlToPdfImage(htmlIn: string): Promise<Blob> {
  const sz = htmlIn.match(/@page\s*\{[^}]*size:\s*([\d.]+)mm\s+([\d.]+)mm/i)
  const pw = sz ? parseFloat(sz[1]) : 210, ph = sz ? parseFloat(sz[2]) : 297
  const mg = htmlIn.match(/@page\s*\{[^}]*margin:\s*([\d.]+)mm\s+([\d.]+)mm\s+([\d.]+)mm\s+([\d.]+)mm/i)
  const [mT, mR, mB, mL] = mg ? [1, 2, 3, 4].map(i => parseFloat(mg[i])) : [0, 0, 0, 0]
  const stamps = parseStamps(htmlIn)
  let pxPerMm = 96 / 25.4
  const cw = pw - mL - mR, areaH = ph - mT - mB              // the printable box of every page (mm)
  let wPx = Math.round(cw * pxPerMm)
  // the print look: print rules always, screen rules never; spacer rows + watermark handled per page
  const html = htmlIn.replace(/@media\s+screen/g, '@media not all').replace(/@media\s+print/g, '@media all')
    .replace('</head>', '<style>tr.pm{display:none!important}.wm{display:none!important}.toolbar{display:none!important}html,body{background:#fff!important}</style></head>')

  const iframe = document.createElement('iframe')
  Object.assign(iframe.style, { position: 'fixed', left: '-10000px', top: '0', width: wPx + 'px', height: '200px', border: '0', visibility: 'hidden' })
  document.body.appendChild(iframe)
  try {
    const doc = iframe.contentWindow!.document
    doc.open(); doc.write(html); doc.close()
    await new Promise<void>(res => { if (doc.readyState === 'complete') res(); else iframe.onload = () => res() })
    await Promise.all(Array.from(doc.images).map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r })))
    try { await (doc as any).fonts?.ready } catch { /* ignore */ }
    await new Promise(r => setTimeout(r, 150))

    const body = doc.body
    // <body data-fit-width>: content wider than the page is drawn at its full width and shrunk onto the page
    // (the HTML uses CSS zoom for that, which html2canvas cannot draw)
    if (body.hasAttribute('data-fit-width')) {
      doc.head.insertAdjacentHTML('beforeend', '<style>[data-fit-width] *{zoom:1!important}</style>')
      await new Promise(r => setTimeout(r, 30))
      const sw = Math.max(body.scrollWidth, doc.documentElement.scrollWidth)
      if (sw > wPx + 1) {
        wPx = sw; pxPerMm = sw / cw
        iframe.style.width = sw + 'px'
        await new Promise(r => setTimeout(r, 60))
      }
    }
    const fullH = Math.ceil(Math.max(body.scrollHeight, doc.documentElement.scrollHeight))
    iframe.style.height = fullH + 'px'
    const top0 = body.getBoundingClientRect().top
    const soft = Array.from(doc.querySelectorAll('tr, .lpage, img, p, h1, h2, h3, li'))
      .map(e => Math.round(e.getBoundingClientRect().bottom - top0)).filter(y => y > 0).sort((a, b) => a - b)
    const hard = Array.from(doc.querySelectorAll<HTMLElement>('*')).filter(e => /break-before:\s*page|page-break-before:\s*always/i.test(e.getAttribute('style') || ''))
      .map(e => Math.round(e.getBoundingClientRect().top - top0))
    Array.from(doc.querySelectorAll('.lpage')).forEach((e, i) => { if (i > 0) hard.push(Math.round(e.getBoundingClientRect().top - top0)) })
    hard.sort((a, b) => a - b)
    // top / bottom margins that the design keeps in print-only spacer rows (tr.pm)
    const pm = Array.from(doc.querySelectorAll<HTMLElement>('table.layout tr.pm td'))
    const mmOf = (el?: HTMLElement) => parseFloat(((el?.getAttribute('style') || '').match(/height:\s*([\d.]+)mm/) || [])[1] || '0') || 0
    const padT = pm.length ? mmOf(pm[0]) : 0, padB = pm.length > 1 ? mmOf(pm[pm.length - 1]) : 0

    const { default: html2canvas } = await import('html2canvas')
    const canvas = await html2canvas(body, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false, width: wPx, height: fullH, windowWidth: wPx, windowHeight: fullH })
    const k = canvas.height / fullH

    // watermark: render it alone over one printable box, then put it on every page
    let wmCanvas: HTMLCanvasElement | null = null
    const wm = doc.querySelector<HTMLElement>('.wm')
    if (wm) {
      const wmHtml = wm.outerHTML, areaPx = Math.round(areaH * pxPerMm)
      doc.head.insertAdjacentHTML('beforeend', '<style>.wm{display:flex!important;position:absolute!important;inset:0!important}html,body{background:transparent!important;height:100%}</style>')
      body.innerHTML = `<div style="position:relative;width:${wPx}px;height:${areaPx}px">${wmHtml}</div>`
      iframe.style.height = areaPx + 'px'
      await new Promise(r => setTimeout(r, 60))
      wmCanvas = await html2canvas(body.firstElementChild as HTMLElement, { scale: 1, backgroundColor: null, logging: false, width: wPx, height: areaPx, windowWidth: wPx, windowHeight: areaPx })
    }

    const { jsPDF } = await import('jspdf')
    const orient = pw > ph ? 'landscape' : 'portrait'
    const pdf = new jsPDF({ unit: 'mm', format: [pw, ph], orientation: orient })
    const avail = (areaH - padT - padB) * pxPerMm           // content height per page (px)
    // the watermark image is embedded ONCE and reused on every page (alias)
    const wmUrl = wmCanvas ? wmCanvas.toDataURL('image/png') : ''
    let y = 0, page = 0
    while (y < fullH - 1) {
      const limit = Math.min(y + avail, fullH)
      const forced = hard.find(h => h > y + 2 && h <= limit)
      let cut = forced ?? (limit >= fullH ? fullH : (soft.filter(b => b > y + avail * 0.4 && b <= limit).pop() ?? limit))
      if (cut <= y) cut = limit
      const sliceH = Math.max(1, Math.ceil((cut - y) * k))
      const part = document.createElement('canvas'); part.width = canvas.width; part.height = sliceH
      const g = part.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, part.width, part.height)
      g.drawImage(canvas, 0, Math.round(y * k), canvas.width, sliceH, 0, 0, canvas.width, sliceH)
      if (page > 0) pdf.addPage([pw, ph], orient)
      pdf.addImage(part.toDataURL('image/jpeg', 0.8), 'JPEG', mL, mT + padT, cw, (cut - y) / pxPerMm)
      if (wmUrl) pdf.addImage(wmUrl, 'PNG', mL, mT, cw, areaH, 'css-watermark', 'FAST')
      y = cut; page++
    }
    // page stamp in the page margins: same texts, size and colour; real page numbers
    if (stamps.length) {
      for (let p = 1; p <= page; p++) {
        pdf.setPage(p)
        for (const st of stamps) {
          const txt = st.parts.map(x => 'text' in x ? x.text : x.counter === 'pages' ? String(page) : String(p)).join('')
          if (!txt) continue
          pdf.setFontSize(st.size); pdf.setTextColor(...hexRgb(st.color))
          const yy = st.pos === 'bottom' ? ph - mB / 2 : mT / 2
          const xx = st.where === 'left' ? mL : st.where === 'right' ? pw - mR : pw / 2
          pdf.text(txt, xx, yy, { align: st.where, baseline: 'middle' })
        }
      }
    }
    return pdf.output('blob')
  } finally { iframe.remove() }
}

/** Resolve the name exactly like printForm(): a Visual design (by name / caption), else the .frx path. */
export async function printToPdf(svc: any, nameIn: any, type: 'auto' | 'design' | 'report' = 'auto'): Promise<PdfFile> {
  let name: any = nameIn
  if (name && typeof name === 'object' && !Array.isArray(name) && 'value' in name) name = name.label ?? name.value
  const raw = svc._resolvePrintName ? svc._resolvePrintName(name) : String(name ?? '').trim()
  if (!raw) throw new Error('printPdf: no print name')
  let blob: Blob, base = raw
  const design = type !== 'report' ? findPrintDesign(svc, raw) : null
  if (design) {
    base = design.caption || design.name
    blob = await htmlToPdf(await buildDesignPrintHtml(svc, design), { app: svc.appName, filename: safeName(base) + '.pdf' })
  } else {
    if (type === 'design') throw new Error(`Print design "${raw}" not found in this form`)
    let path = raw
    if (!path.includes('/') && !path.includes('\\') && !path.toLowerCase().endsWith('.frx')) path = `${svc.appName}/${(svc.schema?.name ?? '').trim()}/${raw}.frx`
    else if (!path.toLowerCase().endsWith('.frx')) path = `${path}.frx`
    if (!(Number(svc.recid) > 0)) throw new Error('printPdf: FastReport prints the saved record — save it first')
    const url: string = await svc.print(path, true)
    try { blob = await (await fetch(url)).blob() } finally { URL.revokeObjectURL(url) }
    if (blob.type.startsWith('text/html')) blob = await htmlToPdf(await blob.text(), { app: svc.appName })   // server set to HTML output
    base = raw.replace(/\.frx$/i, '').split(/[\\/]/).pop() || raw
  }
  const filename = safeName(base) + '.pdf'
  return { filename, name: filename, base64: toBase64(await blob.arrayBuffer()), size: blob.size, type: 'application/pdf' }
}