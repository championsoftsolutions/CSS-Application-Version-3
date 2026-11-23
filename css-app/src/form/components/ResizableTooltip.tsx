import React, { FC, useState, useRef, useEffect, useCallback } from 'react'
import ReactDOM from 'react-dom'

// ── Lightweight inline markdown renderer ─────────────────────────────────────
// Handles: ## heading, **bold**, *italic*, `code`, [link](url), --- (hr),
//          GFM tables (|col|col|), \n line breaks
function SimpleMarkdown({ text, themeColor }: { text: string; themeColor: string }) {
  if (!text) return null
  const lines = text.split(/\n/)

  // Detect GFM table block: consecutive lines matching |...|...|
  type Block = { type: 'lines'; items: string[] } | { type: 'table'; rows: string[][]; hasHeader: boolean }
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // GFM Table: current line has pipes (even ||| empty header) AND next is separator (|--|:--:|)
    const isTableLine = /^\|.*\|$/.test(line.trim())
    const nextIsSep   = i + 1 < lines.length && /^\|[-: |]*\|$/.test(lines[i + 1].trim())
    if (isTableLine && nextIsSep) {
      const headerCells = line.split('|').slice(1, -1).map(s => s.trim())
      const tableRows: string[][] = []
      // Only add header row if it has actual content (skip ||| empty header → headerless table)
      const hasHeader = headerCells.some(c => c.length > 0)
      if (hasHeader) tableRows.push(headerCells)
      i += 2 // skip header + separator — ALWAYS advance past these
      while (i < lines.length) {
        const dl = lines[i].trim()
        if (!/^\|.*\|$/.test(dl) || /^\|[-: |]*\|$/.test(dl)) break
        tableRows.push(dl.split('|').slice(1, -1).map(s => s.trim()))
        i++
      }
      if (tableRows.length) blocks.push({ type: 'table', rows: tableRows, hasHeader })
    } else {
      const last = blocks[blocks.length - 1]
      if (last?.type === 'lines') last.items.push(line)
      else blocks.push({ type: 'lines', items: [line] })
      i++
    }
  }

  // Inline markup within a line
  function inlineMarkup(line: string, key: number): React.ReactNode {
    const parts: React.ReactNode[] = []
    let rest = line, idx = 0
    const push = (t: React.ReactNode) => parts.push(<React.Fragment key={idx++}>{t}</React.Fragment>)
    while (rest.length) {
      const h3   = rest.match(/^#{3}\s+(.+)/)
      const h2   = rest.match(/^#{2}\s+(.+)/)
      const h1   = rest.match(/^#{1}\s+(.+)/)
      const bold = rest.match(/^(.*?)\*\*(.+?)\*\*/)
      const ital = rest.match(/^(.*?)\*(.+?)\*/)
      const code = rest.match(/^(.*?)`(.+?)`/)
      const link = rest.match(/^(.*?)\[(.+?)\]\((.+?)\)/)
      if (h1 || h2 || h3) {
        const m = (h3 ?? h2 ?? h1)!
        const Tag = h3 ? 'h5' : h2 ? 'h4' : 'h3'
        parts.push(<Tag key={idx++} style={{ margin: '4px 0 2px', fontWeight: 700, fontSize: h3 ? 12 : h2 ? 13 : 15 }}>{m[1]}</Tag>)
        rest = ''
        break
      }
      const first = [bold, ital, code, link].filter(Boolean).sort((a, b) => a![1].length - b![1].length)[0]
      if (!first) { push(rest); break }
      if (first[1]) push(first[1])
      if (first === bold) push(<strong key={idx}>{first[2]}</strong>)
      else if (first === ital) push(<em key={idx}>{first[2]}</em>)
      else if (first === code) push(<code key={idx} style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3, fontSize: 11, fontFamily: 'monospace' }}>{first[2]}</code>)
      else if (first === link) push(<a key={idx} href={first[3]} target="_blank" rel="noopener noreferrer" style={{ color: themeColor }}>{first[2]}</a>)
      rest = rest.slice(first[0].length)
    }
    return <React.Fragment key={key}>{parts}</React.Fragment>
  }

  return (
    <div style={{ lineHeight: 1.7, fontSize: 13, color: '#212529' }}>
      {blocks.map((block, bi) => {
        if (block.type === 'table') {
          // ||| empty header → headerless table: every row is a data row (label | value pairs)
          const header = block.hasHeader ? block.rows[0] : null
          const body   = block.hasHeader ? block.rows.slice(1) : block.rows
          if (!block.rows.length) return null
          return (
            <table key={bi} style={{ borderCollapse: 'collapse', width: '100%', marginBottom: 8, fontSize: 12, borderTop: header ? 'none' : '1px solid #e9ecef' }}>
              {header && (
              <thead>
                <tr>
                  {header.map((cell, ci) => (
                    <th key={ci} style={{ background: themeColor, color: '#fff', padding: '5px 10px', textAlign: 'left', fontWeight: 600, borderRight: ci < header.length - 1 ? '1px solid rgba(255,255,255,.15)' : 'none' }}>
                      {inlineMarkup(cell, ci)}
                    </th>
                  ))}
                </tr>
              </thead>
              )}
              <tbody>
                {body.map((row, ri) => (
                  <tr key={ri} style={{ background: ri % 2 === 0 ? '#fff' : '#f5f7fa' }}
                    onMouseEnter={e => (e.currentTarget.style.background = themeColor + '22')}
                    onMouseLeave={e => (e.currentTarget.style.background = ri % 2 === 0 ? '#fff' : '#f5f7fa')}>
                    {row.map((cell, ci) => (
                      <td key={ci} style={{ padding: '5px 10px', borderBottom: '1px solid #e9ecef', borderRight: ci < row.length - 1 ? '1px solid #e9ecef' : 'none', textAlign: !isNaN(Number(cell)) && cell !== '' ? 'right' : 'left', color: !isNaN(Number(cell)) && cell !== '' ? themeColor : '#212529' }}>
                        {inlineMarkup(cell, ci)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
        // Regular lines
        return block.items.map((line, li) => {
          if (!line.trim()) return <div key={`${bi}-${li}`} style={{ height: 5 }} />
          if (/^-{3,}$/.test(line.trim())) return <hr key={`${bi}-${li}`} style={{ border: 'none', borderTop: '1px solid #e0e0e0', margin: '6px 0' }} />
          return <div key={`${bi}-${li}`}>{inlineMarkup(line, li)}</div>
        })
      })}
    </div>
  )
}

// ── DataTable ─────────────────────────────────────────────────────────────────
const DataTable: FC<{ data: any[]; themeColor: string }> = ({ data, themeColor }) => {
  if (!data?.length) return <em style={{ color: '#999' }}>No data found.</em>
  const keys      = Object.keys(data[0])
  const isNumeric = (v: any) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v))
  return (
    <div style={{ overflowX: 'auto', width: '100%' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, tableLayout: 'auto', minWidth: '100%' }}>
        <thead>
          <tr>
            <th style={{ width: 32, background: themeColor + 'cc', padding: '8px 10px', color: 'rgba(255,255,255,.55)', fontSize: 11, textAlign: 'center', borderRight: '1px solid rgba(255,255,255,.12)' }}>#</th>
            {keys.map(k => (
              <th key={k} style={{ background: themeColor, color: '#fff', padding: '8px 12px', textAlign: 'left', fontWeight: 600, fontSize: 12, whiteSpace: 'nowrap', borderRight: '1px solid rgba(255,255,255,.12)' }}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((r, ri) => {
            const even = ri % 2 === 0
            return (
              <tr key={ri} style={{ background: even ? '#fff' : '#f5f7fa' }}
                onMouseEnter={e => (e.currentTarget.style.background = themeColor + '22')}
                onMouseLeave={e => (e.currentTarget.style.background = even ? '#fff' : '#f5f7fa')}>
                <td style={{ padding: '6px 10px', textAlign: 'center', color: '#aab0bb', fontSize: 11, borderBottom: '1px solid #e9ecef', borderRight: '1px solid #e9ecef' }}>{ri + 1}</td>
                {keys.map((k, ki) => {
                  const v = r[k]; const num = isNumeric(v); const last = ki === keys.length - 1
                  return (
                    <td key={ki} style={{ padding: '7px 12px', borderBottom: '1px solid #e9ecef', borderRight: last ? 'none' : '1px solid #e9ecef', color: num ? themeColor : '#212529', textAlign: num ? 'right' : 'left', whiteSpace: 'nowrap', fontWeight: num ? 500 : 400 }}>
                      {v == null ? <span style={{ color: '#ccc' }}>—</span> : num ? Number(v).toLocaleString('en-IN') : String(v)}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
        {(() => {
          const numKeys = keys.filter(k => data.every(r => isNumeric(r[k])))
          if (!numKeys.length) return null
          return (
            <tfoot>
              <tr style={{ background: themeColor + '18', fontWeight: 700 }}>
                <td style={{ padding: '7px 10px', borderTop: `2px solid ${themeColor}`, textAlign: 'center', color: themeColor, fontSize: 11 }}>Σ</td>
                {keys.map((k, ki) => {
                  const num = numKeys.includes(k); const last = ki === keys.length - 1
                  return (
                    <td key={ki} style={{ padding: '7px 12px', borderTop: `2px solid ${themeColor}`, borderRight: last ? 'none' : `1px solid ${themeColor}44`, textAlign: num ? 'right' : 'left', color: themeColor }}>
                      {num ? data.reduce((s, r) => s + Number(r[k]), 0).toLocaleString('en-IN') : <span style={{ color: '#aaa', fontWeight: 400, fontSize: 11 }}>Total</span>}
                    </td>
                  )
                })}
              </tr>
            </tfoot>
          )
        })()}
      </table>
    </div>
  )
}

// ── ResizableTooltip ──────────────────────────────────────────────────────────
interface ResizableTooltipProps {
  content         : string
  children        : React.ReactNode
  tableData?      : any[] | null
  tableTitle?     : string
  onOpen?         : () => void
  initWidth?      : number
  initHeight?     : number
  minWidth?       : number
  minHeight?      : number
  themeColor?       : string          // app theme colour (default #106ebe)
  // Global mode props (managed externally)
  externalVisible?: boolean
  externalPos?    : { x: number; y: number }
  onClose?        : () => void
  isLoading?      : boolean
}

export const ResizableTooltip: FC<ResizableTooltipProps> = ({
  content, children, tableData, tableTitle = '', onOpen,
  initWidth = 460, initHeight = 300, minWidth = 200, minHeight = 120,
  themeColor = '#106ebe',
  externalVisible, externalPos, onClose, isLoading: externalLoading,
}) => {
  const [visible, setVisible] = useState(false)
  const [pos,     setPos    ] = useState({ x: 0, y: 0 })
  const [size,    setSize   ] = useState({ w: initWidth, h: initHeight })
  // Dragged-to position — null until the user moves the window by its title bar
  const [moved,   setMoved  ] = useState<{ x: number; y: number } | null>(null)
  // Global mode: use external controlled state
  const isGlobal  = externalVisible !== undefined
  const realVisible = isGlobal ? externalVisible! : visible
  const basePos     = isGlobal ? externalPos! : pos
  const realPos     = moved ?? basePos
  const realClose   = isGlobal ? (onClose ?? (() => {})) : () => setVisible(false)

  const triggerRef  = useRef<HTMLSpanElement>(null)
  const popupRef    = useRef<HTMLDivElement>(null)
  const isResizing  = useRef(false)
  const resizeStart = useRef({ mx: 0, my: 0, w: 0, h: 0 })
  const isDragging  = useRef(false)
  const dragStart   = useRef({ mx: 0, my: 0, x: 0, y: 0 })

  // A new anchor (another cell clicked, or reopened) → forget the dragged position
  useEffect(() => { setMoved(null) }, [basePos.x, basePos.y, realVisible])

  const isLoading = externalLoading ?? (realVisible && !content?.trim() && !tableData?.length)

  const calcPosition = useCallback((w: number, h: number) => {
    if (!triggerRef.current) return { x: 0, y: 0 }
    const rect = triggerRef.current.getBoundingClientRect()
    const vpW = window.innerWidth, vpH = window.innerHeight
    let x = rect.right + 6; if (x + w > vpW - 8) x = rect.left - w - 6; if (x < 8) x = 8
    let y = rect.top;       if (y + h > vpH - 8) y = vpH - h - 8;       if (y < 8) y = 8
    return { x, y }
  }, [])

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (isGlobal) return  // global mode: click handled externally
    if (visible) { setVisible(false); return }
    onOpen?.()
    setPos(calcPosition(size.w, size.h))
    setVisible(true)
  }

  useEffect(() => {
    if (!realVisible) return
    const onKey  = (e: KeyboardEvent) => { if (e.key === 'Escape') setVisible(false) }
    const onDown = (e: MouseEvent) => {
      if (isResizing.current || isDragging.current) return
      const t = e.target as Node
      if (!popupRef.current?.contains(t) && !triggerRef.current?.contains(t)) realClose()
    }
    document.addEventListener('keydown',   onKey,  true)
    document.addEventListener('mousedown', onDown, true)
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDown, true) }
  }, [visible])

  // Drag the window by its title bar (mouse + touch). Double-click the bar snaps it back.
  const onDragDown = (e: React.MouseEvent | React.TouchEvent) => {
    if ((e.target as HTMLElement).closest('button')) return   // the ✕ button is not a drag handle
    const pt = 'touches' in e ? e.touches[0] : e
    e.stopPropagation()
    isDragging.current = true
    dragStart.current  = { mx: pt.clientX, my: pt.clientY, x: realPos.x, y: realPos.y }
    const move = (cx: number, cy: number) => {
      const nx = dragStart.current.x + cx - dragStart.current.mx
      const ny = dragStart.current.y + cy - dragStart.current.my
      // always keep ~80px of the title bar on screen so it can be grabbed again
      setMoved({
        x: Math.max(80 - size.w, Math.min(nx, window.innerWidth  - 80)),
        y: Math.max(0,           Math.min(ny, window.innerHeight - 36)),
      })
    }
    const onMove  = (ev: MouseEvent) => { if (isDragging.current) move(ev.clientX, ev.clientY) }
    const onTMove = (ev: TouchEvent) => { if (isDragging.current && ev.touches[0]) { ev.preventDefault(); move(ev.touches[0].clientX, ev.touches[0].clientY) } }
    const onUp = () => {
      isDragging.current = false
      document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup',  onUp)
      document.removeEventListener('touchmove', onTMove); document.removeEventListener('touchend', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup',   onUp)
    document.addEventListener('touchmove', onTMove, { passive: false })
    document.addEventListener('touchend',  onUp)
  }

  const onResizeDown = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    isResizing.current  = true
    resizeStart.current = { mx: e.clientX, my: e.clientY, w: size.w, h: size.h }
    const onMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      setSize({ w: Math.max(minWidth, resizeStart.current.w + ev.clientX - resizeStart.current.mx), h: Math.max(minHeight, resizeStart.current.h + ev.clientY - resizeStart.current.my) })
    }
    const onUp = () => { isResizing.current = false; document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup',   onUp)
  }

  const popup = realVisible ? ReactDOM.createPortal(
    <div ref={popupRef} onMouseDown={e => e.stopPropagation()} style={{ position:'fixed', left:realPos.x, top:realPos.y, width:size.w, height:size.h, zIndex:99999, background:'#fff', border:'1px solid #c8c6c4', borderRadius:8, boxShadow:'0 10px 32px rgba(0,0,0,.18)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
      {/* Title bar */}
      <div
        onMouseDown ={onDragDown}
        onTouchStart={onDragDown}
        onDoubleClick={() => setMoved(null)}
        title="Drag to move · double-click to snap back"
        style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, padding:'5px 10px', background:`linear-gradient(90deg,${themeColor},${themeColor}dd)`, borderBottom:`1px solid ${themeColor}cc`, flexShrink:0, userSelect:'none', cursor:'move', touchAction:'none' }}>
        <span style={{ display:'flex', alignItems:'center', gap:7, minWidth:0 }}>
          <span style={{ color:'rgba(255,255,255,.55)', fontSize:12, letterSpacing:-1, lineHeight:1 }}>⠿</span>
          {tableData?.length
            ? <span style={{ fontSize:11, color:'rgba(255,255,255,.8)', fontWeight:500, background:'rgba(255,255,255,.15)', borderRadius:10, padding:'1px 8px' }}>{tableData.length} record{tableData.length !== 1 ? 's' : ''}</span>
            : null}
        </span>
        <button onClick={() => realClose()} style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', fontSize:13, cursor:'pointer', padding:'3px 7px', borderRadius:4 }}
          onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,.3)'} onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,.15)'}>✕</button>
      </div>
      {/* Body */}
      <div style={{ flex:1, overflowY:'auto', overflowX:'auto', display:'flex', flexDirection:'column' }}>
        {isLoading
          ? <div style={{ display:'flex', alignItems:'center', justifyContent:'center', flex:1, color:'#999', fontStyle:'italic', gap:8, fontSize:13 }}>
              <span style={{ display:'inline-block', width:16, height:16, border:'2px solid #e0e0e0', borderTop:`2px solid ${themeColor}`, borderRadius:'50%', animation:'spin .8s linear infinite' }} />
              Loading...
              <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
            </div>
          : tableData?.length
            ? <>
                {tableTitle && <div style={{ padding:'10px 14px 8px', borderBottom:'1px solid #e9ecef', flexShrink:0 }}><SimpleMarkdown text={tableTitle} themeColor={themeColor} /></div>}
                <DataTable data={tableData} themeColor={themeColor} />
              </>
            : <div style={{ padding:'10px 14px' }}><SimpleMarkdown text={content} themeColor={themeColor} /></div>
        }
      </div>
      {/* Resize handle */}
      <div onMouseDown={onResizeDown} title="Drag to resize" style={{ position:'absolute', bottom:0, right:0, width:22, height:22, cursor:'nwse-resize', display:'flex', alignItems:'flex-end', justifyContent:'flex-end', padding:4, color:'#bbb', userSelect:'none', fontSize:13 }}>⤢</div>
    </div>,
    document.body
  ) : null

  return (
    <>
      <span ref={triggerRef} onClick={handleClick} onMouseDown={e => e.stopPropagation()} data-tooltip-trigger="1" style={{ width:'100%', display:'inline-block', cursor:'pointer' }}>{children}</span>
      {popup}
    </>
  )
}