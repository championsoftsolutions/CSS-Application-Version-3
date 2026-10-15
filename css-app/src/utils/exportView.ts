// Export a grid page (cView etc.) as PDF / HTML / Image — same approach as the Dashboard export.
// `el` should be the element that contains the react-grid-layout (`.layout`).
export type ExportKind = 'pdf' | 'html' | 'image'

export interface ExportOpts {
  title: string          // heading + file name
  subtitle?: string      // e.g. active filters
  background?: string
}

const fileBase = (title: string) => {
  const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0')
  return `${String(title || 'view').replace(/[^\w\-]+/g, '_')}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`
}
const download = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob); const a = document.createElement('a')
  a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
const esc = (s: string) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')

// html2canvas drops parts of recharts SVGs (bars, pie sectors) → hand it each chart SVG as an image instead
function svgToDataUrl(svg: SVGSVGElement): string {
  const c = svg.cloneNode(true) as SVGSVGElement
  const r = svg.getBoundingClientRect()
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  c.setAttribute('width', String(Math.round(r.width))); c.setAttribute('height', String(Math.round(r.height)))
  // copy computed text font so labels look the same
  const cs = getComputedStyle(svg)
  c.setAttribute('style', `font-family:${cs.fontFamily};font-size:${cs.fontSize}`)
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(c))
}

// Charts (recharts) re-animate when the page re-renders (e.g. the Export button state) —
// wait until the SVGs stop changing before capturing, otherwise bars/pies are caught at size 0
async function waitChartsSettled(el: HTMLElement, maxMs = 3000) {
  const snap = () => Array.from(el.querySelectorAll('svg')).map(s => s.innerHTML.length + ':' + s.innerHTML.slice(-200)).join('|')
  let prev = '', same = 0
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    await new Promise(r => setTimeout(r, 120))
    const cur = snap()
    if (cur === prev) { if (++same >= 3) return } else { same = 0; prev = cur }
  }
}

async function capture(el: HTMLElement, bg: string) {
  const { default: html2canvas } = await import('html2canvas')
  await waitChartsSettled(el)
  const liveSvgs = Array.from(el.querySelectorAll<SVGSVGElement>('svg'))
  const svgUrls = liveSvgs.map(sv => { try { return sv.getBoundingClientRect().width > 0 ? svgToDataUrl(sv) : null } catch { return null } })
  let W = el.scrollWidth, H = el.scrollHeight
  const box = el.getBoundingClientRect()
  el.querySelectorAll<HTMLElement>('.react-grid-item').forEach(it => {
    const r = it.getBoundingClientRect()
    W = Math.max(W, Math.ceil(r.right - box.left)); H = Math.max(H, Math.ceil(r.bottom - box.top))
  })
  W += 8; H += 12
  return html2canvas(el, { backgroundColor: bg, scale: 2, useCORS: true, logging: false,
    width: W, height: H, windowWidth: W, windowHeight: H,
    // grid items use transform: translate(x,y) which html2canvas mis-places → use left/top in the clone
    onclone: (doc: Document, clonedEl: HTMLElement) => {
      doc.querySelectorAll<HTMLElement>('.react-grid-item').forEach(it => {
        const m = (it.style.transform || '').match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/)
        if (m) { it.style.transform = 'none'; it.style.left = m[1] + 'px'; it.style.top = m[2] + 'px' }
      })
      doc.querySelectorAll<HTMLElement>('[data-export-hide]').forEach(n => n.remove())
      // swap chart SVGs for images (same order as the live element's SVGs)
      const cloned = Array.from((clonedEl || doc.body).querySelectorAll<SVGSVGElement>('svg'))
      if (cloned.length === liveSvgs.length) cloned.forEach((sv, k) => {
        const url = svgUrls[k]; if (!url) return
        const r = liveSvgs[k].getBoundingClientRect()
        const img = doc.createElement('img'); img.src = url
        img.style.width = r.width + 'px'; img.style.height = r.height + 'px'; img.style.display = 'block'
        const pos = sv.getAttribute('style'); if (pos && /position\s*:\s*absolute/.test(pos)) img.style.cssText += ';' + pos
        sv.replaceWith(img)
      })
    } })
}

export async function exportElement(kind: ExportKind, el: HTMLElement | null, opts: ExportOpts) {
  if (!el) throw new Error('Nothing to export')
  const bg = opts.background || '#f0f2f8'
  const sub = opts.subtitle || ''
  const base = fileBase(opts.title)
  if (kind === 'image') {
    const c = await capture(el, bg)
    await new Promise<void>(res => c.toBlob(b => { if (b) download(b, base + '.png'); res() }, 'image/png'))
  } else if (kind === 'pdf') {
    const c = await capture(el, bg)
    const { jsPDF } = await import('jspdf')
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight(), m = 8, head = 14
    pdf.setFontSize(13); pdf.text(String(opts.title || 'View'), m, m + 4)
    pdf.setFontSize(8); pdf.setTextColor(110); pdf.text(`${sub}${sub ? '   ·   ' : ''}Exported ${new Date().toLocaleString()}`, m, m + 9); pdf.setTextColor(0)
    const imgW = pw - 2 * m, pxPerMm = c.width / imgW
    let y = 0, first = true
    while (y < c.height) {
      const avail = (first ? ph - m - head : ph - 2 * m) * pxPerMm
      const sliceH = Math.min(avail, c.height - y)
      const part = document.createElement('canvas'); part.width = c.width; part.height = Math.ceil(sliceH)
      part.getContext('2d')!.drawImage(c, 0, y, c.width, sliceH, 0, 0, c.width, sliceH)
      if (!first) pdf.addPage()
      pdf.addImage(part.toDataURL('image/jpeg', 0.92), 'JPEG', m, first ? m + head : m, imgW, sliceH / pxPerMm)
      y += sliceH; first = false
    }
    download(pdf.output('blob'), base + '.pdf')
  } else {
    await waitChartsSettled(el)
    const clone = el.cloneNode(true) as HTMLElement
    const src = Array.from(el.querySelectorAll('canvas')), dst = Array.from(clone.querySelectorAll('canvas'))
    dst.forEach((cv, k) => { try { const img = document.createElement('img'); img.src = (src[k] as HTMLCanvasElement).toDataURL('image/png'); img.style.cssText = cv.getAttribute('style') || ''; img.style.width = (src[k] as HTMLElement).clientWidth + 'px'; img.style.height = (src[k] as HTMLElement).clientHeight + 'px'; cv.replaceWith(img) } catch { /* tainted */ } })
    clone.querySelectorAll('button, [data-export-hide]').forEach(b => b.remove())
    let css = ''
    for (const sh of Array.from(document.styleSheets)) { try { css += Array.from(sh.cssRules).map(r => r.cssText).join('\n') + '\n' } catch { /* cross-origin */ } }
    const title = esc(opts.title || 'View')
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}
body{margin:0;background:${bg};font-family:system-ui,-apple-system,'Segoe UI',sans-serif}.css-exp-head{padding:14px 18px;background:#fff;border-bottom:1px solid #e5e7eb}
.css-exp-head h1{margin:0;font-size:18px;color:#0d1a3a}.css-exp-head div{font-size:12px;color:#6b7280;margin-top:4px}.css-exp-body{padding:16px;overflow:auto}</style></head>
<body><div class="css-exp-head"><h1>${title}</h1><div>${esc(sub)}${sub ? ' · ' : ''}Exported ${new Date().toLocaleString()}</div></div>
<div class="css-exp-body"><div style="position:relative;width:${el.scrollWidth}px;height:${el.scrollHeight}px">${clone.outerHTML}</div></div></body></html>`
    download(new Blob([html], { type: 'text/html' }), base + '.html')
  }
}