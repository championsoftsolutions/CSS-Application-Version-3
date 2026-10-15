/**
 * Encoded export files (.csspage / .cssdash / .cssview …):
 *   line 1  MAGIC          e.g. CSSPAGE1
 *   line 2  check value    SHA-256 of the body (+ key) → an edited file is refused on import
 *   line 3  body           JSON → deflate → scrambled → base64 (not readable / editable in a text editor)
 * Note: this keeps casual users from reading or changing the file; it is not encryption.
 */
const KEY = 'NexGen-CSS-Page'

const scramble = (b: Uint8Array) => { const k = new TextEncoder().encode(KEY); return b.map((x, i) => x ^ k[i % k.length] ^ (i & 0xff)) }
const toB64 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }
const fromB64 = (t: string) => Uint8Array.from(atob(t), c => c.charCodeAt(0))
const pipe = async (b: Uint8Array, t: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(t as any)).arrayBuffer())
const sha = async (b: Uint8Array) => toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource)))

export async function packText(magic: string, data: any): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(data))
  const body = toB64(scramble(await pipe(raw, new CompressionStream('deflate'))))
  return `${magic}\n${await sha(new TextEncoder().encode(body + KEY))}\n${body}`
}

export async function unpackText(text: string, magic: string, what = 'export'): Promise<any> {
  const [m, check, body] = String(text ?? '').trim().split(/\r?\n/)
  if (m !== magic || !check || !body) throw new Error(`Not a ${what} file`)
  if (await sha(new TextEncoder().encode(body + KEY)) !== check) throw new Error('This file was modified — import refused')
  return JSON.parse(new TextDecoder().decode(await pipe(scramble(fromB64(body)), new DecompressionStream('deflate'))))
}

export async function downloadPacked(magic: string, data: any, fileName: string) {
  const url = URL.createObjectURL(new Blob([await packText(magic, data)], { type: 'application/octet-stream' }))
  const a = document.createElement('a'); a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Ask for a file (accept = '.cssdash' …) and resolve with its text, or null when cancelled. */
export function pickFileText(accept: string): Promise<string | null> {
  return new Promise(resolve => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept
    inp.onchange = async () => { const f = inp.files?.[0]; resolve(f ? await f.text() : null) }
    inp.click()
  })
}