import { useState, useEffect, useRef, useCallback } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { getCssJs, saveCssJs } from '../../api'

// ── Single-pass tokenizer ─────────────────────────────────────────────────────
// Processes one character at a time so already-emitted HTML tags are never
// re-scanned. This fixes the bug where sequential regex replacements would
// match `class` (a JS keyword) inside `<span class="cf">` and corrupt output.

const KW = new Set([
  'function','return','if','else','for','while','let','const','var','new',
  'this','typeof','instanceof','async','await','try','catch','throw','class',
  'extends','import','export','default','in','of','true','false','null',
  'undefined','switch','case','break','continue','do','delete','void','yield',
])

function e(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function highlight(code: string): string {
  const out: string[] = []
  let i = 0
  const n = code.length

  while (i < n) {
    const c = code[i]

    // Single-line comment
    if (c === '/' && code[i + 1] === '/') {
      let j = i
      while (j < n && code[j] !== '\n') j++
      out.push(`<span class="cm">${e(code.slice(i, j))}</span>`)
      i = j
      continue
    }
    // Multi-line comment
    if (c === '/' && code[i + 1] === '*') {
      let j = i + 2
      while (j < n - 1 && !(code[j] === '*' && code[j + 1] === '/')) j++
      j = Math.min(j + 2, n)
      out.push(`<span class="cm">${e(code.slice(i, j))}</span>`)
      i = j
      continue
    }
    // String / template literal
    if (c === '"' || c === "'" || c === '`') {
      const q = c; let j = i + 1
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue }
        if (code[j] === q)    { j++;    break    }
        j++
      }
      out.push(`<span class="cs">${e(code.slice(i, j))}</span>`)
      i = j
      continue
    }
    // Number
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] ?? ''))) {
      let j = i
      while (j < n && /[0-9.eExXa-fA-F_]/.test(code[j])) j++
      out.push(`<span class="cn">${e(code.slice(i, j))}</span>`)
      i = j
      continue
    }
    // Identifier → keyword OR function call OR plain name
    if (/[a-zA-Z_$]/.test(c)) {
      let j = i
      while (j < n && /[a-zA-Z0-9_$]/.test(code[j])) j++
      const word = code.slice(i, j)
      // Peek past whitespace to detect function call
      let k = j
      while (k < n && (code[k] === ' ' || code[k] === '\t')) k++
      if (KW.has(word)) {
        out.push(`<span class="ck">${e(word)}</span>`)
      } else if (code[k] === '(') {
        out.push(`<span class="cf">${e(word)}</span>`)
      } else {
        out.push(e(word))
      }
      i = j
      continue
    }
    // Everything else
    out.push(e(c))
    i++
  }

  return out.join('')
}

// ─────────────────────────────────────────────────────────────────────────────

export default function FunctionsPage() {
  const { app } = useAuthStore()
  const [code, setCode]       = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving]   = useState(false)
  const [dirty, setDirty]     = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const preRef      = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (!app) return
    getCssJs(app)
      .then(({ data }) => { setCode(data.content ?? ''); setDirty(false) })
      .catch(() => toast.error('Failed to load JS file'))
      .finally(() => setLoading(false))
  }, [app])

  const syncScroll = () => {
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop  = textareaRef.current.scrollTop
      preRef.current.scrollLeft = textareaRef.current.scrollLeft
    }
  }

  const handleChange = (ev: React.ChangeEvent<HTMLTextAreaElement>) => {
    setCode(ev.target.value); setDirty(true); syncScroll()
  }

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.key === 'Tab') {
      ev.preventDefault()
      const ta = ev.currentTarget
      const s = ta.selectionStart, end = ta.selectionEnd
      const next = code.substring(0, s) + '  ' + code.substring(end)
      setCode(next); setDirty(true)
      requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2 })
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') {
      ev.preventDefault(); handleSave()
    }
  }

  const handleSave = useCallback(async () => {
    if (!app) return
    setSaving(true)
    try {
      await saveCssJs(app, code)
      toast.success(`${app}.cssjs saved`)
      setDirty(false)
    } catch {
      toast.error('Failed to save')
    } finally {
      setSaving(false)
    }
  }, [app, code])

  const lineCount   = Math.max(code.split('\n').length, 1)
  const highlighted = highlight(code)

  return (
    <div style={{
      margin: '-28px -28px', display: 'flex', flexDirection: 'column',
      height: 'calc(100vh - 52px)', fontFamily: "'JetBrains Mono', monospace",
      background: '#fff',
    }}>

      {/* Topbar */}
      <div style={{
        display: 'flex', alignItems: 'center', padding: '6px 16px',
        borderBottom: '1px solid #e5e7eb', background: '#fff', flexShrink: 0, gap: 10,
      }}>
        <div style={{
          marginRight: 'auto', display: 'flex', alignItems: 'center', gap: 8,
          fontSize: 11, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace",
        }}>
          <span style={{
            padding: '2px 7px', borderRadius: 4, fontSize: 11,
            fontWeight: 700, background: '#3178c6', color: '#fff',
          }}>JS</span>
          <span style={{ color: '#374151' }}>{app ? `${app}.cssjs` : 'No app selected'}</span>
          {dirty && <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#f59e0b', display: 'inline-block' }} title="Unsaved changes" />}
        </div>
        <button onClick={handleSave} disabled={saving || loading || !app} style={{
          padding: '7px 22px', borderRadius: 8, border: 'none',
          background: saving ? '#555' : '#111', color: '#fff',
          fontSize: 13, fontWeight: 600,
          cursor: (saving || !app) ? 'not-allowed' : 'pointer',
          fontFamily: "'Outfit', sans-serif", transition: 'background .15s',
          opacity: !app ? 0.5 : 1,
        }}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>

      {/* Editor */}
      {loading ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 13 }}>
          Loading {app}.cssjs...
        </div>
      ) : !app ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 13 }}>
          No application selected
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

          {/* Line numbers */}
          <div style={{
            width: 52, flexShrink: 0, background: '#fafafa',
            borderRight: '1px solid #f3f4f6',
            overflowY: 'hidden', userSelect: 'none', paddingTop: 14,
          }}>
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx} style={{
                height: 22, lineHeight: '22px', paddingRight: 12,
                textAlign: 'right', fontSize: 13, color: '#c4c9d4',
                fontFamily: "'JetBrains Mono', monospace",
              }}>
                {idx + 1}
              </div>
            ))}
          </div>

          {/* Code pane */}
          <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
            {/* Highlighted layer — behind textarea */}
            <pre ref={preRef} style={{
              position: 'absolute', inset: 0, margin: 0, padding: '14px 16px',
              fontSize: 13, lineHeight: '22px',
              fontFamily: "'JetBrains Mono', monospace", color: '#1e293b',
              whiteSpace: 'pre', overflowX: 'auto', overflowY: 'auto',
              pointerEvents: 'none', zIndex: 1, background: 'transparent',
            }} dangerouslySetInnerHTML={{ __html: highlighted + '\n' }} />

            {/* Textarea — transparent text so highlight shows through */}
            <textarea
              ref={textareaRef} value={code}
              onChange={handleChange} onKeyDown={handleKeyDown} onScroll={syncScroll}
              spellCheck={false} autoCapitalize="off" autoCorrect="off"
              style={{
                position: 'absolute', inset: 0, margin: 0, padding: '14px 16px',
                fontSize: 13, lineHeight: '22px',
                fontFamily: "'JetBrains Mono', monospace",
                color: 'transparent', caretColor: '#0747bd',
                background: 'transparent', border: 'none', outline: 'none',
                resize: 'none', whiteSpace: 'pre',
                overflowX: 'auto', overflowY: 'auto',
                zIndex: 2, width: '100%', height: '100%',
              }}
            />
          </div>
        </div>
      )}

      {/* Status bar */}
      <div style={{
        height: 24, background: '#0747bd', flexShrink: 0,
        display: 'flex', alignItems: 'center', padding: '0 14px', gap: 16,
      }}>
        <span style={{ fontSize: 11, color: 'rgba(255,255,255,.7)', fontFamily: "'JetBrains Mono', monospace" }}>
          {lineCount} line{lineCount !== 1 ? 's' : ''}
        </span>
        <span style={{ fontSize: 11, color: 'rgba(255,255,255,.7)', fontFamily: "'JetBrains Mono', monospace" }}>JavaScript</span>
        <span style={{ fontSize: 11, color: 'rgba(255,255,255,.7)', fontFamily: "'JetBrains Mono', monospace" }}>UTF-8</span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'rgba(255,255,255,.6)', fontFamily: "'JetBrains Mono', monospace" }}>
          {dirty ? '● Unsaved' : '✓ Saved'}
        </span>
      </div>

      <style>{`
        .ck { color: #0747bd; font-weight: 600; }
        .cs { color: #16a34a; }
        .cm { color: #9ca3af; font-style: italic; }
        .cn { color: #ca0c45; }
        .cf { color: #7c3aed; }
      `}</style>
    </div>
  )
}