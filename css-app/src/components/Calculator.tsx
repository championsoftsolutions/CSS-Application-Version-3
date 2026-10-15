import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * Small built-in calculator (Alt+Shift+C anywhere; Alt+C on systems without a Windows Calculator).
 * Keyboard: digits . + - * / % ( ), Enter / = result, Backspace, Delete clears, Escape closes.
 * Percent like a pocket calculator: 100-20% = 80, 100+18% = 118, 500*18% = 90.
 */

/** Evaluate + - * / % ( ) safely (no eval of anything else): a small recursive-descent parser. */
export function calcEval(src: string): number {
  const s = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/\s+/g, '')
  let i = 0
  let pctOnly = false        // the last term was a lone percentage (e.g. the "20%" in 100-20%)
  const peek = () => s[i]
  const num = (): number => {
    if (peek() === '(') { i++; const v = expr(); if (peek() !== ')') throw new Error('missing )'); i++; return v }
    if (peek() === '-') { i++; return -num() }
    if (peek() === '+') { i++; return num() }
    const m = s.slice(i).match(/^(\d+\.?\d*|\.\d+)/)
    if (!m) throw new Error('number expected')
    i += m[0].length
    let v = Number(m[0])
    if (peek() === '%') { i++; v = v / 100 }
    return v
  }
  const term = (): number => {
    const start = i
    let v = num()
    pctOnly = s[i - 1] === '%' && /^[+-]?(\d+\.?\d*|\.\d+)%$/.test(s.slice(start, i))
    while (peek() === '*' || peek() === '/') {
      pctOnly = false
      const op = s[i++]; const r = num()
      v = op === '*' ? v * r : v / r
    }
    return v
  }
  const expr = (): number => {
    let v = term()
    while (peek() === '+' || peek() === '-') {
      const op = s[i++]; let r = term()
      if (pctOnly) r = v * r        // a ± b% → a ± (b % of a), as calculators do: 100-20% = 80, 100+18% = 118
      v = op === '+' ? v + r : v - r
    }
    return v
  }
  const v = expr()
  if (i !== s.length) throw new Error('unexpected ' + s[i])
  if (!Number.isFinite(v)) throw new Error('not a number')
  return Math.round(v * 1e10) / 1e10        // 0.1 + 0.2 → 0.3
}

const KEYS = ['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '-', '1', '2', '3', '+', '0', '.', '( )', '=']

export default function Calculator({ onClose, primary = '#0d5eaa' }: { onClose: () => void; primary?: string }) {
  const [expr, setExpr] = useState('')
  const [result, setResult] = useState<string>('')
  const [err, setErr] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  const live = (() => { try { return expr ? String(calcEval(expr)) : '' } catch { return '' } })()
  const press = (k: string) => {
    setErr(false)
    if (k === 'C') { setExpr(''); setResult(''); return }
    if (k === '⌫') { setExpr(e => e.slice(0, -1)); return }
    if (k === '=') {
      try { const v = String(calcEval(expr)); setResult(v); setExpr(v) } catch { setErr(true) }
      return
    }
    if (k === '( )') {
      const open = (expr.match(/\(/g) ?? []).length, close = (expr.match(/\)/g) ?? []).length
      setExpr(e => e + (open > close && /[\d)%]$/.test(e) ? ')' : '('))
      return
    }
    setExpr(e => e + k)
  }
  const copy = async () => {
    const v = result || live
    if (!v) return
    try { await navigator.clipboard.writeText(v); toast.success(`Copied ${v}`) } catch { toast.error('Copy not allowed') }
  }

  useEffect(() => { boxRef.current?.focus() }, [])
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key
    if (k === 'Escape') { e.preventDefault(); onClose(); return }
    if (k === 'Enter' || k === '=') { e.preventDefault(); press('='); return }
    if (k === 'Backspace') { e.preventDefault(); press('⌫'); return }
    if (k === 'Delete') { e.preventDefault(); press('C'); return }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'c') { e.preventDefault(); copy(); return }
    if (/^[0-9.+\-%()]$/.test(k)) { e.preventDefault(); setErr(false); setExpr(x => x + k); return }
    if (k === '*' || k === 'x') { e.preventDefault(); setExpr(x => x + '×'); return }
    if (k === '/') { e.preventDefault(); setExpr(x => x + '÷'); return }
  }

  return (
    <div ref={boxRef} tabIndex={-1} onKeyDown={onKey} role="dialog" aria-label="Calculator"
      style={{ position: 'fixed', right: 20, bottom: 20, zIndex: 6000, width: 260, background: '#fff', borderRadius: 14,
        boxShadow: '0 18px 50px rgba(0,0,0,.28)', border: '1px solid #e5e7eb', outline: 'none', overflow: 'hidden', fontFamily: 'inherit' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', background: primary, color: '#fff' }}>
        <span style={{ fontWeight: 700, fontSize: 13, flex: 1 }}>Calculator</span>
        <button onClick={copy} title="Copy result (Ctrl+C)" style={{ background: 'rgba(255,255,255,.18)', color: '#fff', border: 'none', borderRadius: 6, padding: '2px 8px', fontSize: 12, cursor: 'pointer', marginRight: 6 }}>Copy</button>
        <button onClick={onClose} title="Close (Esc)" aria-label="Close" style={{ background: 'none', color: '#fff', border: 'none', fontSize: 15, cursor: 'pointer' }}>✕</button>
      </div>
      <div style={{ padding: '10px 12px 6px', textAlign: 'right', minHeight: 58 }}>
        <div style={{ fontSize: 13, color: err ? '#dc2626' : '#6b7280', minHeight: 18, wordBreak: 'break-all' }}>{err ? 'Check the expression' : expr || ' '}</div>
        <div data-calc-result style={{ fontSize: 26, fontWeight: 700, color: '#111827', fontFamily: "'JetBrains Mono', Consolas, monospace", wordBreak: 'break-all' }}>
          {(result && result === expr ? result : live) || '0'}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, padding: '6px 10px 12px' }}>
        {KEYS.map(k => {
          const op = ['÷', '×', '-', '+'].includes(k), eq = k === '=', fn = ['C', '⌫', '%', '( )'].includes(k)
          return (
            <button key={k} onClick={() => { press(k); boxRef.current?.focus() }}
              style={{ height: 40, border: 'none', borderRadius: 9, cursor: 'pointer', fontSize: 16, fontWeight: 600,
                background: eq ? primary : op ? `${primary}1f` : fn ? '#f1f5f9' : '#f8fafc', color: eq ? '#fff' : op ? primary : '#111827' }}>
              {k}
            </button>
          )
        })}
      </div>
    </div>
  )
}