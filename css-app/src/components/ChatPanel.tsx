import { useState, useEffect, useRef, useCallback } from 'react'
import { apiInstance as api } from '../api'
import { useAuthStore } from '../store/auth'
import { appService } from '../services/AppService'

// ── Types ──────────────────────────────────────────────────────────────────────
interface Room  { room_id:number; room_name:string; room_type:string; last_message?:string; last_date?:string; last_sender?:string; unread:number; peers?:string }
interface Msg   { message_id:number; room_id:number; sender:string; message:string; msg_type:string; created_date:string; status?:string }
interface User  { username:string }

// ── Helpers ────────────────────────────────────────────────────────────────────
const fmtTime = (d?:string) => {
  if (!d) return ''
  const dt = new Date(d), now = new Date()
  if (dt.toDateString() === now.toDateString()) return dt.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })
  return dt.toLocaleDateString([], { day:'2-digit', month:'short' })
}

const plug = (app: string, action: string, param: any) =>
  api.post(`/api/plugins/${app}/com.css.chat/execute`, { action, param: { ...param, app } })

export default function ChatPanel({ open, onClose, primary, onNewMessage, onRead, onlineUsers = [], side = 'right' }: {
  open: boolean; onClose: () => void; primary: string
  onNewMessage?: (msg: any) => void
  onRead?: () => void
  onlineUsers?: string[]
  /** which edge to sit on — follows the menu, so the two never overlap */
  side?: 'left' | 'right'
}) {
  const { app, token, user } = useAuthStore()
  const svc = appService
  const username = user?.username || svc?.currentUser || ''

  const [rooms,    setRooms]    = useState<Room[]>([])
  const [activeRoom, setActiveRoom] = useState<Room|null>(null)
  const [messages, setMessages] = useState<Msg[]>([])
  const [input,    setInput]    = useState('')
  const [users,    setUsers]    = useState<User[]>([])
  const [showUsers, setShowUsers] = useState(false)
  const [online,   setOnline]   = useState<string[]>([])
  const [typing,   setTyping]   = useState<string|null>(null)
  const [loading,  setLoading]  = useState(false)

  const wsRef      = useRef<WebSocket|null>(null)
  const msgsEndRef = useRef<HTMLDivElement>(null)
  const typingTimer = useRef<ReturnType<typeof setTimeout>|null>(null)

  // ── Connect WebSocket ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!app || !token || !username) return
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const host  = window.location.host
    const ws    = new WebSocket(`${proto}://${host}/ws/chat?app=${app}&token=${token}`)
    wsRef.current = ws

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data)
      if (msg.type === 'connected') {
        // Add self to online list and refresh full online list
        setOnline(prev => [...new Set([...prev, msg.username])])
        loadOnline()
      } else if (msg.type === 'message') {
        setMessages(prev => [...prev, msg])
        setRooms(prev => prev.map(r =>
          r.room_id === msg.room_id
            ? { ...r, last_message: msg.message, last_date: msg.created_date,
                unread: activeRoomRef.current?.room_id === msg.room_id ? 0 : r.unread + 1 }
            : r
        ))
        // Notify parent if message is for a room not currently open
        if (activeRoomRef.current?.room_id !== msg.room_id) {
          onNewMessage?.(msg)
        }
      } else if (msg.type === 'presence') {
        if (msg.status === 'online') {
          setOnline(prev => [...new Set([...prev, msg.username])])
        } else {
          setOnline(prev => prev.filter(u => u !== msg.username))
        }
      } else if (msg.type === 'typing') {
        if (msg.username !== username) {
          setTyping(msg.typing ? msg.username : null)
        }
      } else if (msg.type === 'read') {
        // Update all sent messages in that room to 'read'
        const rId = Number(msg.roomId)
        setMessages(prev => prev.map(m =>
          Number(m.room_id) === rId && m.sender === username
            ? { ...m, status: 'read' } : m))
      }
    }
    ws.onopen = () => {
      // Refresh online list after connecting
      loadOnline()
    }
    ws.onclose = () => { wsRef.current = null }

    loadRooms()
    loadOnline()

    // Poll online every 30s to keep status fresh
    const onlineTimer = setInterval(loadOnline, 30000)

    return () => { ws.close(); wsRef.current = null; clearInterval(onlineTimer) }
  }, [app, token, username])

  const activeRoomRef = useRef<Room|null>(null)
  useEffect(() => { activeRoomRef.current = activeRoom }, [activeRoom])

  // Refresh rooms list when panel opens
  useEffect(() => { if (open && username) loadRooms() }, [open, username])
  useEffect(() => { activeRoomRef.current = activeRoom }, [activeRoom])

  // ── Scroll to bottom ──────────────────────────────────────────────────────
  useEffect(() => {
    msgsEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // ── Load rooms ────────────────────────────────────────────────────────────
  const loadRooms = async () => {
    if (!app || !username) return
    try {
      const { data } = await plug(app!, 'CHAT.ROOMS', { username })
      if (data?.data) setRooms(data.data)
    } catch (err: any) {
      console.error('[chat] CHAT.ROOMS failed:', err?.response?.data || err?.message)
    }
  }

  // ── Load online ───────────────────────────────────────────────────────────
  const loadOnline = async () => {
    try {
      const { data } = await plug(app!, 'CHAT.ONLINE', {})
      setOnline(data.data || [])
    } catch { /* silent */ }
  }

  // ── Open room ─────────────────────────────────────────────────────────────
  const openRoom = async (room: Room) => {
    setActiveRoom(room)
    setLoading(true)
    onRead?.()
    const { data } = await plug(app!, 'CHAT.MESSAGES', { roomId: room.room_id, limit: 40 })
    const msgs: Msg[] = data.data || []
    // Mark received messages as read visually
    setMessages(msgs)
    setLoading(false)
    // Mark read
    plug(app!, 'CHAT.READ', { roomId: room.room_id, username })
    setRooms(prev => prev.map(r => r.room_id === room.room_id ? { ...r, unread: 0 } : r))
  }

  // ── Start direct chat ─────────────────────────────────────────────────────
  const startDirect = async (peer: string) => {
    setShowUsers(false)
    const { data } = await plug(app!, 'CHAT.DIRECT', { username, peer })
    const roomId = data.data?.room_id
    await loadRooms()
    const rooms2 = (await plug(app!, 'CHAT.ROOMS', { username })).data.data || []
    setRooms(rooms2)
    const room = rooms2.find((r:Room) => r.room_id === roomId)
    if (room) openRoom(room)
  }

  // ── Load users ────────────────────────────────────────────────────────────
  const openNewChat = async () => {
    try {
      const { data } = await plug(app!, 'CHAT.USERS', { app, exclude: username })
      setUsers(data.data || [])
      setShowUsers(true)
    } catch (err: any) {
      console.error('[chat] CHAT.USERS failed:', err?.response?.data || err?.message)
      setUsers([])
      setShowUsers(true)
    }
  }

  // ── Send message ──────────────────────────────────────────────────────────
  const sendMsg = async () => {
    if (!input.trim() || !activeRoom) return
    const text = input.trim()
    setInput('')
    // Optimistic UI
    const temp: Msg = { message_id: Date.now(), room_id: activeRoom.room_id,
      sender: username, message: text, msg_type: 'text', created_date: new Date().toISOString(), status: 'sent' }
    setMessages(prev => [...prev, temp])
    setRooms(prev => prev.map(r => r.room_id === activeRoom.room_id
      ? { ...r, last_message: text, last_date: temp.created_date, last_sender: username } : r))
    await plug(app!, 'CHAT.SEND', { roomId: activeRoom.room_id, sender: username, message: text })
  }

  // ── Typing indicator ───────────────────────────────────────────────────────
  const sendTyping = useCallback((isTyping: boolean) => {
    wsRef.current?.send(JSON.stringify({ type: 'typing', roomId: activeRoom?.room_id, typing: isTyping }))
  }, [activeRoom])

  const handleInputChange = (v: string) => {
    setInput(v)
    sendTyping(true)
    if (typingTimer.current) clearTimeout(typingTimer.current)
    typingTimer.current = setTimeout(() => sendTyping(false), 1500)
  }

  // ── Styles ────────────────────────────────────────────────────────────────
  const totalUnread  = rooms.reduce((s, r) => s + (r.unread || 0), 0)
  // Merge external online users (from Home.tsx persistent WS) with internal state
  const mergedOnline = [...new Set([...online, ...onlineUsers])]

  if (!open) return null

  const isMob = window.innerWidth <= 768
  const panelW = isMob ? window.innerWidth : (activeRoom ? 720 : 320)
  const panelH = isMob ? (window.innerHeight - 56) : 520
  const roomW  = isMob ? panelW : 320

  return (
    <div style={{ position:'fixed', bottom:0,
      // full width on a phone; otherwise pinned to whichever edge the menu is NOT on
      ...(isMob
        ? { left: 0, right: 0 }
        : side === 'left' ? { left: 0, right: 'auto' } : { right: 0, left: 'auto' }),
      zIndex:500, width: panelW, height: panelH,
      display:'flex', borderRadius: isMob ? 0 : '12px 12px 0 0',
      boxShadow:'0 -4px 32px rgba(0,0,0,.2)', overflow:'hidden',
      fontFamily:'var(--font-body, sans-serif)', fontSize:13 }}>

      {/* ── Left panel: room list ─────────────────────────────────────────── */}
      {(!isMob || !activeRoom) && (
      <div style={{ width: roomW, minWidth: roomW, display:'flex', flexDirection:'column',
        background:'#fff', borderRight:'1px solid #e5e7eb' }}>

        {/* Header */}
        <div style={{ background:primary, color:'#fff', padding:'12px 14px',
          display:'flex', alignItems:'center', justifyContent:'space-between' }}>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <span style={{ fontSize:18 }}>💬</span>
            <span style={{ fontWeight:700 }}>Chat {totalUnread > 0 && `(${totalUnread})`}</span>
          </div>
          <div style={{ display:'flex', gap:6 }}>
            <button onClick={openNewChat}
              style={{ background:'rgba(255,255,255,.2)', border:'none', color:'#fff',
                borderRadius:6, padding:'4px 8px', cursor:'pointer', fontSize:12 }}>
              + New
            </button>
            <button onClick={onClose}
              style={{ background:'none', border:'none', color:'#fff',
                fontSize:18, cursor:'pointer', lineHeight:1 }}>×</button>
          </div>
        </div>

        {/* User list for new chat */}
        {showUsers && (
          <div style={{ flex:1, overflowY:'auto', padding:8 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between',
              padding:'6px 8px', marginBottom:4 }}>
              <span style={{ fontWeight:600, fontSize:12, color:'#6b7280' }}>SELECT USER</span>
              <button onClick={() => setShowUsers(false)}
                style={{ background:'none', border:'none', color:'#9ca3af', cursor:'pointer', fontSize:16 }}>×</button>
            </div>
            {users.map(u => (
              <div key={u.username} onClick={() => startDirect(u.username)}
                style={{ padding:'10px 12px', borderRadius:8, cursor:'pointer',
                  display:'flex', alignItems:'center', gap:10,
                  background: 'transparent' }}
                onMouseEnter={e => (e.currentTarget.style.background='#f3f4f6')}
                onMouseLeave={e => (e.currentTarget.style.background='transparent')}>
                <div style={{ width:34, height:34, borderRadius:'50%', background:primary,
                  color:'#fff', display:'flex', alignItems:'center', justifyContent:'center',
                  fontWeight:700, fontSize:13, flexShrink:0 }}>
                  {u.username[0].toUpperCase()}
                </div>
                <div>
                  <div style={{ fontWeight:600 }}>{u.username}</div>
                  {mergedOnline.includes(u.username) && (
                    <div style={{ fontSize:11, color:'#22c55e' }}>● Online</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Rooms list */}
        {!showUsers && (
          <div style={{ flex:1, overflowY:'auto' }}>
            {rooms.length === 0 && (
              <div style={{ padding:24, textAlign:'center', color:'#9ca3af' }}>
                No conversations yet.<br/>
                <span style={{ fontSize:12 }}>Click + New to start chatting</span>
              </div>
            )}
            {rooms.map(room => {
              const peer = room.peers?.split(',')[0] || room.room_name
              const isActive = activeRoom?.room_id === room.room_id
              const isOnline = mergedOnline.includes(peer)
              return (
                <div key={room.room_id} onClick={() => openRoom(room)}
                  style={{ padding:'10px 14px', cursor:'pointer', display:'flex',
                    alignItems:'center', gap:10,
                    background: isActive ? `${primary}15` : 'transparent',
                    borderLeft: isActive ? `3px solid ${primary}` : '3px solid transparent' }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background='#f9fafb' }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background='transparent' }}>
                  {/* Avatar */}
                  <div style={{ position:'relative', flexShrink:0 }}>
                    <div style={{ width:40, height:40, borderRadius:'50%', background:primary,
                      color:'#fff', display:'flex', alignItems:'center', justifyContent:'center',
                      fontWeight:700, fontSize:15 }}>
                      {peer[0]?.toUpperCase()}
                    </div>
                    {isOnline && (
                      <div style={{ position:'absolute', bottom:1, right:1, width:10, height:10,
                        borderRadius:'50%', background:'#22c55e', border:'2px solid #fff' }} />
                    )}
                  </div>
                  {/* Info */}
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                      <span style={{ fontWeight:600, color:'#111' }}>{peer}</span>
                      <span style={{ fontSize:11, color:'#9ca3af' }}>{fmtTime(room.last_date)}</span>
                    </div>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                      <span style={{ color:'#6b7280', overflow:'hidden', textOverflow:'ellipsis',
                        whiteSpace:'nowrap', maxWidth:160, fontSize:12 }}>
                        {room.last_sender === username ? `You: ${room.last_message}` : room.last_message}
                      </span>
                      {room.unread > 0 && (
                        <span style={{ background:primary, color:'#fff', borderRadius:10,
                          padding:'1px 6px', fontSize:11, fontWeight:700, flexShrink:0 }}>
                          {room.unread}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
      )}

      {/* ── Right panel: message window ───────────────────────────────────── */}
      {activeRoom && (
        <div style={{ flex:1, display:'flex', flexDirection:'column', background:'#f0f2f5',
          width: isMob ? '100%' : 'auto',
          ...(isMob ? { position: 'absolute' as const, inset: 0 } : {}) }}>
          {/* Chat header */}
          <div style={{ background:primary, color:'#fff', padding:'12px 16px',
            display:'flex', alignItems:'center', gap:10 }}>
            <button onClick={() => setActiveRoom(null)}
              style={{ background:'none', border:'none', color:'#fff',
                fontSize:18, cursor:'pointer', padding:0 }}>‹</button>
            <div style={{ width:36, height:36, borderRadius:'50%', background:'rgba(255,255,255,.3)',
              display:'flex', alignItems:'center', justifyContent:'center', fontWeight:700 }}>
              {(activeRoom.peers?.split(',')[0] || activeRoom.room_name)[0]?.toUpperCase()}
            </div>
            <div style={{ flex:1 }}>
              <div style={{ fontWeight:700 }}>{activeRoom.peers?.split(',')[0] || activeRoom.room_name}</div>
              <div style={{ fontSize:11, opacity:.8 }}>
                {mergedOnline.includes(activeRoom.peers?.split(',')[0] || '') ? '● Online' : 'Offline'}
              </div>
            </div>
            {/* Clear Chat */}
            <button
              title="Clear Chat"
              onClick={async () => {
                if (!window.confirm('Clear all messages in this chat?')) return
                await plug(app!, 'CHAT.CLEAR', { roomId: activeRoom.room_id, username })
                setMessages([])
                setRooms(prev => prev.map(r =>
                  r.room_id === activeRoom.room_id
                    ? { ...r, last_message: '', unread: 0 } : r))
              }}
              style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff',
                borderRadius:6, padding:'4px 10px', cursor:'pointer', fontSize:12,
                marginLeft:'auto' }}>
              🗑 Clear
            </button>
          </div>

          {/* Messages */}
          <div style={{ flex:1, overflowY:'auto', padding:'12px 16px',
            display:'flex', flexDirection:'column', gap:4 }}>
            {loading && <div style={{ textAlign:'center', color:'#9ca3af', padding:16 }}>Loading…</div>}
            {messages.map((m, i) => {
              const isMe = m.sender === username
              const showDate = i === 0 || new Date(messages[i-1].created_date).toDateString() !== new Date(m.created_date).toDateString()
              return (
                <div key={m.message_id}>
                  {showDate && (
                    <div style={{ textAlign:'center', margin:'8px 0' }}>
                      <span style={{ background:'#e5e7eb', borderRadius:10, padding:'2px 10px', fontSize:11, color:'#6b7280' }}>
                        {new Date(m.created_date).toLocaleDateString([], { weekday:'short', day:'numeric', month:'short' })}
                      </span>
                    </div>
                  )}
                  <div style={{ display:'flex', justifyContent: isMe ? 'flex-end' : 'flex-start', marginBottom:2 }}>
                    <div style={{
                      maxWidth:'72%', padding:'8px 12px', borderRadius: isMe ? '12px 4px 12px 12px' : '4px 12px 12px 12px',
                      background: isMe ? primary : '#fff',
                      color: isMe ? '#fff' : '#111',
                      boxShadow:'0 1px 2px rgba(0,0,0,.1)',
                    }}>
                      <div style={{ lineHeight:1.5 }}>{m.message}</div>
                      <div style={{ display:'flex', justifyContent:'flex-end', alignItems:'center',
                        gap:4, marginTop:2 }}>
                        <span style={{ fontSize:10, opacity:.7 }}>{fmtTime(m.created_date)}</span>
                        {isMe && (
                          <span style={{
                            fontSize:13, lineHeight:1, letterSpacing:'-2px',
                            color: m.status === 'read' ? '#53bdeb' : 'rgba(255,255,255,.7)',
                          }}>
                            {m.status === 'read' ? '✓✓' : '✓'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
            {typing && (
              <div style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 0' }}>
                <div style={{ background:'#fff', borderRadius:12, padding:'8px 14px',
                  display:'flex', gap:4, alignItems:'center' }}>
                  {[0,1,2].map(i => (
                    <div key={i} style={{ width:7, height:7, borderRadius:'50%',
                      background:'#9ca3af', animation:`bounce .8s ${i*0.15}s infinite` }} />
                  ))}
                </div>
                <style>{`@keyframes bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}`}</style>
              </div>
            )}
            <div ref={msgsEndRef} />
          </div>

          {/* Input */}
          <div style={{ padding:'10px 12px', background:'#fff',
            borderTop:'1px solid #e5e7eb', display:'flex', gap:8, alignItems:'center' }}>
            <input
              value={input}
              onChange={e => handleInputChange(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), sendMsg())}
              placeholder="Type a message…"
              style={{ flex:1, padding:'10px 14px', borderRadius:20,
                border:'1px solid #e5e7eb', outline:'none', fontSize:13,
                background:'#f9fafb' }}
            />
            <button onClick={sendMsg}
              disabled={!input.trim()}
              style={{ width:40, height:40, borderRadius:'50%', border:'none',
                background: input.trim() ? primary : '#e5e7eb',
                color: input.trim() ? '#fff' : '#9ca3af',
                cursor: input.trim() ? 'pointer' : 'default',
                display:'flex', alignItems:'center', justifyContent:'center',
                fontSize:18, transition:'all .15s' }}>
              ➤
            </button>
          </div>
        </div>
      )}
    </div>
  )
}