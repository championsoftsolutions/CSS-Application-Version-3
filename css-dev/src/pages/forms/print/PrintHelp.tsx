/**
 * PrintHelp — shows this folder's README.md (Visual Print Designer guide) inside css-dev.
 * The README is bundled at build time (Vite ?raw), so it is always the version shipped.
 */
import { useEffect, useMemo, useRef } from 'react'
import { marked } from 'marked'
import readmeMd from './README.md?raw'

// GitHub-style heading ids so the README's own "Contents" links (#3-elements …) work
const slug = (s: string) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '')
  .replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-')

function renderReadme(md: string): string {
  const html = marked.parse(md, { async: false, gfm: true }) as string
  return html.replace(/<h([1-4])>([\s\S]*?)<\/h\1>/g, (_m, n, inner) => `<h${n} id="${slug(inner)}">${inner}</h${n}>`)
}

const CSS = `
.pr-help{font:14px/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1f2937}
.pr-help p{margin:8px 0}
.pr-help li{margin:2px 0}
.pr-help h1{font-size:24px;margin:0 0 12px}
.pr-help h2{font-size:19px;margin:28px 0 10px;padding-top:10px;border-top:1px solid #e5e7eb}
.pr-help h3{font-size:16px;margin:20px 0 8px}
.pr-help table{border-collapse:collapse;margin:10px 0 14px;font-size:13px;width:100%}
.pr-help th,.pr-help td{border:1px solid #d1d5db;padding:5px 8px;text-align:left;vertical-align:top}
.pr-help th{background:#f3f4f6}
.pr-help code{background:#f3f4f6;border-radius:3px;padding:1px 4px;font-size:12.5px}
.pr-help pre{background:#111827;color:#e5e7eb;border-radius:6px;padding:10px 12px;overflow:auto}
.pr-help pre code{background:none;color:inherit;padding:0}
.pr-help a{color:#2563eb;text-decoration:none}.pr-help a:hover{text-decoration:underline}
.pr-help ul,.pr-help ol{padding-left:22px}
.pr-help hr{border:none;border-top:1px solid #e5e7eb;margin:20px 0}
`

export default function PrintHelp({ onClose }: { onClose: () => void }) {
  const html = useMemo(() => renderReadme(readmeMd), [])
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  // in-page links (#…) scroll inside the panel; other links open in a new tab
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null
    if (!a) return
    const href = a.getAttribute('href') || ''
    e.preventDefault()
    if (href.startsWith('#')) box.current?.querySelector(`[id="${CSS_escape(href.slice(1))}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    else if (href) window.open(href, '_blank', 'noopener')
  }

  const openTab = () => {
    const page = `<!doctype html><html><head><meta charset="utf-8"><title>Visual Print Designer — Guide</title>` +
      `<style>body{margin:0;background:#f9fafb}.pr-help{max-width:960px;margin:0 auto;padding:24px 32px;background:#fff}${CSS}</style></head>` +
      `<body><div class="pr-help">${html}</div></body></html>`
    window.open(URL.createObjectURL(new Blob([page], { type: 'text/html' })), '_blank')
  }

  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 3000, display: 'flex', justifyContent: 'center', alignItems: 'stretch', padding: '3vh 3vw' }}>
      <style>{CSS}</style>
      <div style={{ background: '#fff', borderRadius: 8, width: 'min(1000px, 100%)', display: 'flex', flexDirection: 'column', boxShadow: '0 10px 40px rgba(0,0,0,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderBottom: '1px solid #e5e7eb' }}>
          <b style={{ flex: 1, fontSize: 15, color: '#111827' }}>📘 Visual Print Designer — Guide</b>
          <button onClick={openTab} style={btn} title="Open the guide in a browser tab (to print or keep open)">↗ Open in new tab</button>
          <button onClick={onClose} style={btn} title="Close (Esc)">✕ Close</button>
        </div>
        <div ref={box} onClick={onClick} className="pr-help" style={{ overflow: 'auto', padding: '16px 28px 40px' }}
          dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  )
}

const btn: React.CSSProperties = { border: '1px solid #d1d5db', background: '#fff', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }
function CSS_escape(s: string) { return s.replace(/["\\]/g, '\\$&') }
