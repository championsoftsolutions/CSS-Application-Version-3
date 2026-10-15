/**
 * printCodes.ts — QR codes and Code 128 barcodes as SVG strings.
 * Pure functions, no canvas: usable in the designer, the renderer and printed pages.
 * (duplicated in css-dev/src/pages/forms/print/printCodes.ts — keep both identical)
 *
 * QR:   matrix from the `qrcode` library (QRCode.create), drawn here as one SVG path.
 * Code 128: encoder below (Code B for text, Code C for all-digit even-length values).
 */
import QRCode from 'qrcode'

const escXml = (s: string) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export type QrLevel = 'L' | 'M' | 'Q' | 'H'

/** QR code SVG that scales to its box (width/height 100%). '' for an empty value. */
export function qrSvg(text: string, level: QrLevel = 'M', color = '#000000'): string {
  const value = String(text ?? '')
  if (!value) return ''
  let size = 0, data: ArrayLike<number> = []
  try {
    const qr: any = (QRCode as any).create(value, { errorCorrectionLevel: level })
    size = qr.modules.size; data = qr.modules.data
  } catch { return '' }                              // too long for a QR code
  const m = 2                                        // quiet zone (modules)
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) d += `M${x + m},${y + m}h1v1h-1z`
    }
  }
  const vb = size + m * 2
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="100%" height="100%" ` +
    `preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#fff"/>` +
    `<path d="${d}" fill="${escXml(color)}"/></svg>`
}

// ── Code 128 ────────────────────────────────────────────────────────────────
// Bar/space widths for symbol values 0…106 (106 = STOP, 7 elements)
const C128 = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
]
const START_B = 104, START_C = 105, STOP = 106

/** Symbol values for a text (without start/checksum/stop), or null if not encodable. */
export function code128Values(text: string): { start: number; values: number[] } | null {
  const s = String(text ?? '')
  if (!s) return null
  if (/^\d+$/.test(s) && s.length % 2 === 0 && s.length >= 4) {
    const values: number[] = []
    for (let i = 0; i < s.length; i += 2) values.push(Number(s.slice(i, i + 2)))
    return { start: START_C, values }
  }
  const values: number[] = []
  for (const ch of s) {
    const c = ch.charCodeAt(0)
    if (c < 32 || c > 126) return null               // Code B: printable ASCII only
    values.push(c - 32)
  }
  return { start: START_B, values }
}

/** Module pattern "1" = bar, "0" = space, including start, checksum and stop. */
export function code128Modules(text: string): string | null {
  const enc = code128Values(text)
  if (!enc) return null
  let sum = enc.start
  enc.values.forEach((v, i) => { sum += v * (i + 1) })
  const all = [enc.start, ...enc.values, sum % 103, STOP]
  let bits = ''
  for (const v of all) {
    const w = C128[v]
    for (let i = 0; i < w.length; i++) bits += (i % 2 === 0 ? '1' : '0').repeat(Number(w[i]))
  }
  return bits
}

/** Code 128 bars as an SVG that stretches to its box (text, if wanted, is drawn by the caller). */
export function barcodeSvg(text: string, color = '#000000'): string {
  const bits = code128Modules(String(text ?? ''))
  if (!bits) return ''
  const q = 10                                       // quiet zone (modules)
  const W = bits.length + q * 2, H = 50
  let d = ''
  for (let i = 0; i < bits.length;) {
    if (bits[i] === '1') {
      let j = i; while (j < bits.length && bits[j] === '1') j++
      d += `M${i + q},0h${j - i}v${H}h-${j - i}z`
      i = j
    } else i++
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" height="100%" ` +
    `preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="${W}" height="${H}" fill="#fff"/>` +
    `<path d="${d}" fill="${escXml(color)}"/></svg>`
}
