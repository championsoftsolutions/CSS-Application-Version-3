import { useState, useEffect, useRef } from 'react'
import type { AxiosInstance } from 'axios'

interface ChatSlot {
  id: string; label: string; keywords: string[]; sql: string; hint: string; msgTemplate?: string
}
interface ChatbotConfig {
  enabled: boolean; botName: string; welcome: string; noMatchMsg: string; slots: ChatSlot[]
}
interface Message {
  id: string; role: 'user' | 'bot'
  text?: string; rows?: any[]; headers?: string[]; slotLabel?: string; slotKeyword?: string
  error?: boolean; loading?: boolean
}

const uid = () => Math.random().toString(36).slice(2, 9)

interface Props {
  open: boolean; onClose: () => void; onOpen: () => void
  app: string; apiInstance: AxiosInstance; currentUser?: string; primary?: string
  appVars?: Record<string, any>
  /** which edge to sit on — follows the menu, so the two never overlap */
  side?: 'left' | 'right'
}

export default function ChatbotPanel({ open, onClose, onOpen, app, apiInstance, currentUser, primary = '#0747bd', appVars = {}, side = 'right' }: Props) {
  const onLeft = side === 'left'
  const [config,   setConfig]   = useState<ChatbotConfig | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [input,    setInput]    = useState('')
  const [busy,         setBusy]         = useState(false)
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null)
  const [suggest,      setSuggest]      = useState<string[]>([])
  const [suggestIdx,   setSuggestIdx]   = useState(0)
  const [popup, setPopup] = useState<{ rows: any[]; headers: string[]; slotLabel: string; keyword?: string } | null>(null)
  const inputRef  = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || !app) return
    apiInstance.get(`/api/chatbot/${app}/config`).then(r => {
      const cfg: ChatbotConfig | null = r.data?.config
      if (!cfg) return
      setConfig(cfg)
      if (messages.length === 0)
        setMessages([{ id: uid(), role: 'bot', text: cfg.welcome }])
    }).catch(() => {})
  }, [open, app])

  useEffect(() => {
    if (!open) return
    setTimeout(() => {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
      inputRef.current?.focus()
    }, 120)
  }, [messages, open])

  const send = async (text?: string, forceSlotId?: string) => {
    const q = (text ?? input).trim()
    if (!q || busy) return
    setInput('')
    const thinkId = uid()
    setMessages(prev => [...prev, { id: uid(), role: 'user', text: q }, { id: thinkId, role: 'bot', loading: true }])
    setBusy(true)
    try {
      // Merge app variables (login_branch, etc.) into params so :login_branch works in SQL
      const r = await apiInstance.post(`/api/chatbot/${app}/query`, {
        keyword: q,
        slotId: forceSlotId ?? selectedSlot ?? undefined,
        params: { ...appVars, username: currentUser ?? '' }  // search/search1 computed server-side from keyword
      })
      const d = r.data
      let bot: Message
      if (!d.status) {
        bot = { id: thinkId, role: 'bot', text: d.message, error: true }
      } else if (!d.matched) {
        bot = { id: thinkId, role: 'bot', text: d.message }
      } else {
        // Check if slot has a message template and result is single row
        const slot = config?.slots.find(s => s.label === d.slot)
        const tmpl = slot?.msgTemplate?.trim()
        if (tmpl && d.rows?.length === 1) {
          // Replace {column_name} and {username} placeholders
          const row = d.rows[0]
          const msg = tmpl
            .replace(/\{username\}/gi, currentUser ?? '')
            .replace(/\{([^}]+)\}/g, (_: string, rawCol: string) => {
              const col = rawCol.trim()  // trim spaces inside { col }
              if (col.toLowerCase() === 'username') return currentUser ?? ''
              if (col.toLowerCase() === 'search') return q  // {search} = user's typed keyword
              // Case-insensitive column lookup
              const key = Object.keys(row).find(k => k.toLowerCase() === col.toLowerCase())
              return key ? String(row[key] ?? '') : ''
            })
          bot = { id: thinkId, role: 'bot', text: msg }
        } else {
          const hdr = d.rows?.length ? Object.keys(d.rows[0]) : []
          bot = { id: thinkId, role: 'bot', slotLabel: d.slot, slotKeyword: d.keyword, rows: d.rows ?? [], headers: hdr }
        }
      }
      setMessages(prev => prev.map(m => m.id === thinkId ? bot : m))
    } catch {
      setMessages(prev => prev.map(m => m.id === thinkId
        ? { id: thinkId, role: 'bot', text: 'Request failed.', error: true } : m))
    } finally { setBusy(false) }
  }

  const panelW = 380

  // Detect image path — render <img> instead of text
  const renderCell = (val: any) => {
    const s = String(val ?? '')
    if (!s) return <span style={{ color:'#9ca3af' }}>—</span>
    const isImg = /\.(jpg|jpeg|png|gif|webp|svg|bmp)(\?.*)?$/i.test(s) || /^data:image\//i.test(s)
    if (isImg) {
      const baseURL = (apiInstance.defaults?.baseURL || '').replace(/\/$/, '')
      const src = s.startsWith('http') || s.startsWith('data:') ? s : baseURL + (s.startsWith('/') ? s : '/' + s)
      return <img src={src} alt="" style={{ maxHeight:72, maxWidth:100, objectFit:'contain', borderRadius:4, border:'1px solid #e5e7eb', background:'#fafafa', padding:2, display:'block' }}
        onError={e => { (e.currentTarget as HTMLImageElement).style.display='none' }} />
    }
    return <>{s}</>
  }

  return (
    <>
      <style>{`
        @keyframes cbIn { from { opacity:0; transform:translateX(12px) } to { opacity:1; transform:none } }
        @keyframes cbInL { from { opacity:0; transform:translateX(-12px) } to { opacity:1; transform:none } }
        .cb-tab:hover { background: ${primary}22 !important; }
        .cb-chip:hover { background:${primary}18 !important; border-color:${primary} !important; color:${primary} !important; }
        .cb-send-btn:hover:not(:disabled) { opacity:.85; }
        .cb-tbl th { padding:5px 9px; background:#f3f4f6; font-weight:700; color:#374151; border-bottom:1px solid #e5e7eb; position:sticky; top:0; font-size:11px; text-align:left; white-space:nowrap; }
        .cb-tbl td { padding:5px 9px; font-size:11px; color:#374151; white-space:nowrap; border-bottom:1px solid #f3f4f6; }
        .cb-tbl tr:nth-child(even) td { background:#fafafa; }
        .cb-dots span { display:inline-block;width:5px;height:5px;border-radius:50%;background:#9ca3af;margin:0 2px;animation:cbDot 1.2s infinite; }
        .cb-dots span:nth-child(2){animation-delay:.2s} .cb-dots span:nth-child(3){animation-delay:.4s}
        @keyframes cbDot{0%,80%,100%{transform:scale(1);opacity:.45}40%{transform:scale(1.4);opacity:1}}
      `}</style>

      {/* ── Row detail popup ── */}
      {popup && (
        <div style={{ position:'fixed', inset:0, zIndex:1400, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(0,0,0,.35)' }}
          onClick={e => { if (e.target === e.currentTarget) setPopup(null) }}>
          <div style={{ background:'#fff', borderRadius:14, boxShadow:'0 12px 48px rgba(0,0,0,.25)', overflow:'hidden',
            resize:'both', minWidth:320, minHeight:200, maxWidth:'90vw', maxHeight:'85vh',
            display:'flex', flexDirection:'column', width:480 }}>
            <div style={{ display:'flex', alignItems:'center', gap:10, padding:'12px 16px', background:primary, flexShrink:0 }}>
              <span style={{ fontWeight:700, fontSize:13, color:'#fff', flex:1 }}>📊 {popup.slotLabel}{popup.keyword ? ' — ' + popup.keyword : ''} <span style={{ fontWeight:400, opacity:.75 }}>({popup.rows.length} rows)</span></span>
              <button onClick={() => setPopup(null)} style={{ border:'none', background:'rgba(255,255,255,.2)', color:'#fff', cursor:'pointer', borderRadius:6, padding:'3px 8px', fontSize:13 }}>✕</button>
            </div>
            <div style={{ flex:1, overflow:'auto', padding:0 }}>
              {(() => {
                const pRows = popup.rows; const pHdrs = popup.headers
                const pNumCols = new Set(pHdrs.filter(h =>
                  pRows.some(r => r[h] !== null && r[h] !== undefined && r[h] !== '') &&
                  pRows.every(r => { const v = r[h]; return v === null || v === undefined || v === '' || !isNaN(Number(v)) })
                ))
                return (
                  <table style={{ width:'100%', borderCollapse:'collapse', fontSize:13 }}>
                    <thead>
                      <tr>{pHdrs.map(h => (
                        <th key={h} style={{ padding:'9px 14px', background:'#f3f4f6', fontWeight:700, color:'#374151', borderBottom:'2px solid #e5e7eb', textAlign: pNumCols.has(h) ? 'right' : 'left', whiteSpace:'nowrap', position:'sticky', top:0 }}>{h}</th>
                      ))}</tr>
                    </thead>
                    <tbody>{pRows.map((row, i) => (
                      <tr key={i} style={{ background: i%2===0 ? '#fff' : '#fafafa' }}>
                        {pHdrs.map(h => (
                          <td key={h} style={{ padding:'8px 14px', borderBottom:'1px solid #f3f4f6', color:'#0d1a3a', textAlign: pNumCols.has(h) ? 'right' : 'left', verticalAlign:'middle' }}>
                            {renderCell(row[h])}
                          </td>
                        ))}
                      </tr>
                    ))}</tbody>
                  </table>
                )
              })()}
            </div>
            <div style={{ padding:'8px 16px', borderTop:'1px solid #e5e7eb', fontSize:11, color:'#9ca3af', flexShrink:0, textAlign:'right' }}>
              Drag bottom-right corner to resize
            </div>
          </div>
        </div>
      )}

      {/* ── Collapsed tab — round icon at bottom right ── */}
      {!open && (
        <div onClick={onOpen} title="Open Chatbot"
          style={{
            position: 'fixed', bottom: 24, ...(onLeft ? { left: 24 } : { right: 24 }),
            zIndex: 500, cursor: 'pointer',
            width: 52, height: 52, borderRadius: '50%',
            background: primary,
            boxShadow: '0 4px 16px rgba(0,0,0,.2)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 22, userSelect: 'none' as const,
            transition: 'transform .15s, box-shadow .15s',
          }}
          onMouseEnter={e => { e.currentTarget.style.transform = 'scale(1.08)'; e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.25)' }}
          onMouseLeave={e => { e.currentTarget.style.transform = 'scale(1)'; e.currentTarget.style.boxShadow = '0 4px 16px rgba(0,0,0,.2)' }}>
          🤖
        </div>
      )}

      {/* ── Expanded panel sliding from right ── */}
      {open && (
        <div style={{
          position: 'fixed', ...(onLeft ? { left: 0 } : { right: 0 }), top: 0, bottom: 0,
          width: panelW, zIndex: 1100,
          display: 'flex', flexDirection: 'column',
          background: '#fff',
          // the border and the shadow face the page, so both flip with the panel
          ...(onLeft
            ? { borderRight: '1px solid #e5e7eb', boxShadow: '4px 0 24px rgba(0,0,0,.12)' }
            : { borderLeft:  '1px solid #e5e7eb', boxShadow: '-4px 0 24px rgba(0,0,0,.12)' }),
          animation: onLeft ? 'cbInL .18s ease' : 'cbIn .18s ease',
        }}>
          {/* Header */}
          <div style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 14px', background:primary, flexShrink:0 }}>
            <div style={{ width:30, height:30, borderRadius:'50%', background:'rgba(255,255,255,.18)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:16 }}>🤖</div>
            <div style={{ flex:1 }}>
              <div style={{ fontWeight:700, fontSize:13, color:'#fff', lineHeight:1 }}>{config?.botName || 'CSS Assistant'}</div>
              <div style={{ fontSize:10, color:'rgba(255,255,255,.65)', marginTop:1 }}>Data query assistant</div>
            </div>
            {/* Collapse button — same style as API Helpers */}
            <button onClick={() => { setMessages(config ? [{ id: uid(), role: 'bot', text: config.welcome }] : []); setSelectedSlot(null); setInput('') }}
              title="Clear chat"
              style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', cursor:'pointer', borderRadius:6, padding:'4px 8px', fontSize:12, lineHeight:1, fontFamily:'inherit', marginRight:4 }}>
              🗑
            </button>
            <button onClick={onClose} title="Close chatbot"
              style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', cursor:'pointer', borderRadius:6, padding:'4px 8px', fontSize:13, lineHeight:1, fontFamily:'inherit' }}>
              ✕
            </button>
          </div>

          {/* Messages */}
          <div style={{ flex:1, overflowY:'auto', padding:'12px 12px 6px', display:'flex', flexDirection:'column', gap:8 }}>
            {messages.map(msg => (
              <div key={msg.id} style={{ display:'flex', flexDirection:'column', alignItems: msg.role==='user' ? 'flex-end' : 'flex-start' }}>
                {msg.role === 'bot' && !msg.loading && (
                  <div style={{ display:'flex', alignItems:'flex-end', gap:6, maxWidth:'95%' }}>
                    <div style={{ width:24, height:24, borderRadius:'50%', background:primary, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, flexShrink:0 }}>🤖</div>
                    <div>
                      {msg.text && (
                        <div style={{
                          padding:'8px 12px', borderRadius:'4px 14px 14px 14px', fontSize:12, lineHeight:1.55,
                          background: msg.error ? '#fff5f5' : '#f3f4f6',
                          color: msg.error ? '#ca0c45' : '#0d1a3a',
                          border: msg.error ? '1px solid #fca5a5' : 'none',
                        }}>{msg.text}</div>
                      )}
                      {msg.rows !== undefined && (
                        <div style={{ borderRadius:'4px 14px 14px 14px', border:'1px solid #e5e7eb', overflow:'hidden', maxWidth: panelW - 60 }}>
                          {msg.slotLabel && (
                            <div onClick={() => setPopup({ rows: msg.rows||[], headers: msg.headers||[], slotLabel: msg.slotLabel||'', keyword: msg.slotKeyword })}
                              style={{ padding:'5px 10px', background:primary, color:'#fff', fontSize:11, fontWeight:700, display:'flex', justifyContent:'space-between', alignItems:'center', cursor:'pointer' }}
                              title="Click to view full result">
                              <span>
                                📊 {msg.slotLabel}
                                {msg.slotKeyword && <span style={{ fontWeight:400, opacity:.85, marginLeft:5 }}>{msg.slotKeyword}</span>}
                              </span>
                              <span style={{ opacity:.7, flexShrink:0, marginLeft:8 }}>{(msg.rows||[]).length} row{(msg.rows||[]).length!==1?'s':''} ↗</span>
                            </div>
                          )}
                          {msg.rows.length === 0
                            ? <div style={{ padding:'8px 10px', fontSize:11, color:'#9ca3af', background:'#fafafa' }}>No results found.</div>
                            : <div style={{ overflowX:'auto', maxHeight:180 }}>
                                <table className="cb-tbl" style={{ borderCollapse:'collapse', width:'100%' }}>
                                  {(()=>{
                                    const rows2 = msg.rows || []
                                    const hdrs = msg.headers || []
                                    // Column is numeric only if every non-empty value is a number
                                    const numCols = new Set(hdrs.filter(h =>
                                      rows2.some(r => r[h] !== null && r[h] !== undefined && r[h] !== '') &&
                                      rows2.every(r => { const v = r[h]; return v === null || v === undefined || v === '' || (!isNaN(Number(v)) && String(v).trim() !== '') })
                                    ))
                                    return <>
                                      <thead><tr>{hdrs.map(h=>(
                                        <th key={h} style={{ textAlign: numCols.has(h) ? 'right' : 'center' }}>{h}</th>
                                      ))}</tr></thead>
                                      <tbody>{rows2.map((row,i)=>(
                                        <tr key={i}>
                                          {hdrs.map(h=>(
                                            <td key={h} style={{ textAlign: numCols.has(h) ? 'right' : 'left', verticalAlign:'middle' }}>{renderCell(row[h])}</td>
                                          ))}
                                        </tr>
                                      ))}</tbody>
                                    </>
                                  })()}
                                </table>
                              </div>
                          }
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {msg.role === 'bot' && msg.loading && (
                  <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                    <div style={{ width:24, height:24, borderRadius:'50%', background:primary, display:'flex', alignItems:'center', justifyContent:'center', fontSize:12 }}>🤖</div>
                    <div style={{ padding:'9px 12px', borderRadius:'4px 14px 14px 14px', background:'#f3f4f6' }}>
                      <div className="cb-dots"><span/><span/><span/></div>
                    </div>
                  </div>
                )}

                {msg.role === 'user' && (
                  <div style={{
                    padding:'8px 12px', fontSize:12, lineHeight:1.55,
                    background:primary, color:'#fff',
                    borderRadius:'14px 4px 14px 14px', maxWidth:'75%',
                  }}>{msg.text}</div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          {/* Slot suggestion chips — always visible so user knows what to ask */}
          {config?.slots && config.slots.length > 0 && !busy && (
            <div style={{ padding:'6px 12px 6px', display:'flex', gap:5, flexWrap:'wrap', borderTop:'1px solid #f3f4f6', flexShrink:0, background:'#fafafa' }}>
              <span style={{ fontSize:10, color:'#9ca3af', alignSelf:'center', marginRight:2, flexShrink:0 }}>Try:</span>
              {config.slots.map(s => (
                <button key={s.id}
                  onClick={() => {
                    setSelectedSlot(selectedSlot === s.id ? null : s.id)
                    inputRef.current?.focus()
                  }}
                  onDoubleClick={e => { e.preventDefault(); setSelectedSlot(s.id); send(s.keywords[0] || s.label, s.id) }}
                  title={selectedSlot === s.id ? 'Active — type anything and send · Double-click to run now · Click to deselect' : 'Click to select · Double-click to run now'}
                  style={{
                    fontSize:11, padding:'4px 11px', borderRadius:20,
                    border: `1px solid ${selectedSlot === s.id ? primary : '#e5e7eb'}`,
                    background: selectedSlot === s.id ? primary : '#fff',
                    color: selectedSlot === s.id ? '#fff' : '#374151',
                    cursor:'pointer', fontWeight:600,
                    transition:'all .12s', fontFamily:'inherit',
                  }}>{s.hint || s.label}</button>
              ))}
            </div>
          )}

          {/* Input with keyword suggestions for selected slot */}
          <div style={{ padding:'10px 12px', borderTop:'1px solid #e5e7eb', display:'flex', gap:7, alignItems:'center', flexShrink:0, background:'#fafafa', position:'relative' }}>
            {/* Keyword suggestion list — shows when slot selected and user is typing */}
            {selectedSlot && suggest.length > 0 && (
              <div style={{ position:'absolute', bottom:'100%', left:12, right:50, background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, overflow:'hidden', zIndex:10, marginBottom:4, boxShadow:'0 -4px 16px rgba(0,0,0,.1)' }}>
                {suggest.map((kw, i) => (
                  <div key={kw}
                    onMouseDown={e => { e.preventDefault(); setInput(kw); setSuggest([]); setSuggestIdx(0); inputRef.current?.focus() }}
                    onMouseEnter={() => setSuggestIdx(i)}
                    style={{ padding:'8px 14px', cursor:'pointer', fontSize:12, color: i===suggestIdx ? primary : '#374151', background: i===suggestIdx ? primary+'12' : 'transparent', borderLeft: i===suggestIdx ? `3px solid ${primary}` : '3px solid transparent', fontFamily:'inherit', fontWeight: i===suggestIdx ? 700 : 400, borderBottom:'1px solid #f3f4f6' }}>
                    {kw}
                  </div>
                ))}
              </div>
            )}
            <input ref={inputRef} value={input}
              onChange={e => {
                const v = e.target.value; setInput(v)
                // Show keyword suggestions from selected slot matching typed text
                if (selectedSlot && v.trim()) {
                  const slot = config?.slots.find(s => s.id === selectedSlot)
                  const vl = v.toLowerCase()
                  // All keywords that start with typed text (include exact match)
                  // Match: keyword starts with OR contains typed text
                  const kws = (slot?.keywords || []).filter(k => k.toLowerCase().includes(vl))
                  // Also include hint/label if it matches
                  const extra: string[] = []
                  if (slot?.hint && slot.hint.toLowerCase().includes(vl) && !kws.includes(slot.hint)) extra.push(slot.hint)
                  setSuggest([...kws, ...extra]); setSuggestIdx(0)
                } else if (selectedSlot && !v.trim()) {
                  const slot2 = config?.slots.find(s => s.id === selectedSlot)
                  const allKws = [...(slot2?.keywords || [])]
                  if (slot2?.hint && !allKws.includes(slot2.hint)) allKws.unshift(slot2.hint)
                  setSuggest(allKws); setSuggestIdx(0)
                } else { setSuggest([]) }
              }}
              onKeyDown={e => {
                if (suggest.length > 0) {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSuggestIdx(i => Math.min(i + 1, suggest.length - 1)); return }
                  if (e.key === 'ArrowUp')   { e.preventDefault(); setSuggestIdx(i => Math.max(i - 1, 0)); return }
                  if (e.key === 'Tab' || e.key === 'ArrowRight') { e.preventDefault(); setInput(suggest[suggestIdx]); setSuggest([]); setSuggestIdx(0); return }
                  if (e.key === 'Escape') { setSuggest([]); setSuggestIdx(0); return }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (suggest.length > 0) { setInput(suggest[suggestIdx]); setSuggest([]); setSuggestIdx(0) }
                  else { send() }
                }
              }}
              onFocus={e => e.currentTarget.style.borderColor = primary}
              onBlur={e => { e.currentTarget.style.borderColor = selectedSlot ? primary : '#e5e7eb'; setTimeout(() => setSuggest([]), 150) }}
              placeholder={selectedSlot ? `${config?.slots.find(s=>s.id===selectedSlot)?.hint || 'Selected'} — type search keyword…` : 'Type a keyword or question…'}
              disabled={busy}
              style={{ flex:1, padding:'8px 12px', border:`1px solid ${selectedSlot ? primary : '#e5e7eb'}`, borderRadius:20, fontSize:12, outline:'none', fontFamily:'inherit', background: selectedSlot ? '#f0f4ff' : '#fff', transition:'all .15s' }}
            />
            <button onClick={() => send()} disabled={!input.trim() || busy} className="cb-send-btn" style={{
              width:34, height:34, borderRadius:'50%', border:'none',
              background: input.trim() && !busy ? primary : '#e5e7eb',
              color:'#fff', cursor: input.trim() && !busy ? 'pointer' : 'default',
              display:'flex', alignItems:'center', justifyContent:'center',
              flexShrink:0, transition:'background .15s',
            }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            </button>
          </div>
        </div>
      )}
    </>
  )
}