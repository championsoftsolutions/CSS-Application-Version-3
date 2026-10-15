import React, { useState, useEffect, useCallback, useLayoutEffect, useRef, createContext, useContext, startTransition } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import MfaStep, { type MfaChallenge } from './login/MfaStep'
import { useAuthStore } from '../store/auth'
import { useAppService, useMenu } from '../services/AppServiceContext'
import { logoutApp, checkSession, apiInstance, csrfHeader } from '../api'
import { on } from '../services/eventBus'
import CSSLogo from '../components/CSSLogo'
import FormPreview from '../form/FormPreview'
import AppParameterModal from '../components/AppParameterModal'
import ChatPanel from '../components/ChatPanel'
import ChatbotPanel from '../components/ChatbotPanel'
import UserMenu from '../components/UserMenu'
import ConfirmDialog from '../components/ConfirmDialog'
import ChangePasswordDialog from '../components/ChangePasswordDialog'
import ReportViewer, { type LinkClickInfo } from './ReportViewer'
import CompositePage from './CompositePage'
import AIAgent from './AIAgent'
import DashboardViewer from './DashboardViewer'
import CViewViewer from './cview'
import PrivacyNoticePanel from '../components/PrivacyNoticePanel'
import { NexGenWord, PRODUCT_TAGLINE } from './login/brand'
import Calculator from '../components/Calculator'

// ── Types ─────────────────────────────────────────────────────────────────────
export interface MenuItem {
  name: string
  caption: string
  visible: string
  type: 'h' | 'p'
  orientation?: string
  pagetype: string
  pagecat: string
  parent: string | null
  pageord: number
  levelno: number
  url: string
  pagedata?: string | null
  children?: MenuItem[]
}

interface PageTab {
  id: string; pageName: string; caption: string; pagetype: string
  page: any | null; loading: boolean
  lcate?: string                    // 'open' | 'load' — from colLink
  linkParams?: Record<string, any>  // map field values passed when opening via link
  loadKey?: string                  // changes when report link reloads record into existing tab
  draft?: Record<string, any>       // in-memory draft values saved when switching tabs
}

// ── Icons ─────────────────────────────────────────────────────────────────────
function PageIcon({ pagetype }: { pagetype: string }) {
  if (pagetype === 'Dashboard') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
      <rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
    </svg>
  )
  if (pagetype === 'cView') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10"/><path d="M8 12h8M12 8l4 4-4 4"/>
    </svg>
  )
  if (pagetype === 'Composite') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="3" y1="9" x2="21" y2="9" /><line x1="12" y1="9" x2="12" y2="21" />
    </svg>
  )
  if (pagetype === 'View' || pagetype === 'Report') return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  )
}

function FolderIcon({ open = false }: { open?: boolean }) {
  return open ? (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none">
      <path d="M20 6h-8l-2-2H4C2.9 4 2 4.9 2 6v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z" opacity=".9"/>
      <path d="M4 8h16v10H4z" opacity=".2"/>
    </svg>
  ) : (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none">
      <path d="M20 6h-8l-2-2H4C2.9 4 2 4.9 2 6v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2z"/>
    </svg>
  )
}

// ── Favourites: shared via context so menu leaves can show a star toggle ──────
const favKey = (item: MenuItem) => item.pagecat || item.name
const FavContext = createContext<{ favs: string[]; toggleFav: (key: string) => void } | null>(null)

function StarIcon({ filled, color }: { filled: boolean; color: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24"
      fill={filled ? color : 'none'} stroke={filled ? color : '#c7ccd4'}
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  )
}

// ── FlyoutMenuItem ────────────────────────────────────────────────────────────
// Renders a list of sibling menu items where only ONE flyout is open at a time.
// Lifting "which sibling is open" to this level means clicking a sibling closes
// the previously-open one (fixes e.g. Common staying open when Product is clicked).
function FlyoutSiblings({ items, activePageName, onSelect, primary, depth = 0, closeAll }: {
  items: MenuItem[]; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
}) {
  const [openName, setOpenName] = useState<string | null>(null)
  const closeLevel = useCallback(() => setOpenName(null), [])
  const closeAllLevels = useCallback(() => { setOpenName(null); closeAll?.() }, [closeAll])

  // Close this level's flyout when another flyout at any level opens
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      // Only close if the opening item is not one of our own children
      if (!items.find(item => item.name === detail?.name)) {
        setOpenName(null)
      }
    }
    window.addEventListener('css:closeFlyouts', handler)
    return () => window.removeEventListener('css:closeFlyouts', handler)
  }, [items])
  return (
    <>
      {items.map(child => (
        <FlyoutMenuItem key={child.name} item={child}
          isOpen={openName === child.name}
          onToggle={name => setOpenName(prev => (prev === name ? null : name))}
          closeLevel={closeLevel}
          activePageName={activePageName} onSelect={onSelect}
          primary={primary} depth={depth} closeAll={closeAllLevels} />
      ))}
    </>
  )
}

// Renders sidebar items with click-flyout cascade (like the old Oracle-style menu).
// Open state is CONTROLLED by the parent FlyoutSiblings so siblings are exclusive.
function FlyoutMenuItem({ item, activePageName, onSelect, primary, depth = 0, closeAll, isOpen, onToggle, closeLevel }: {
  item: MenuItem; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
  isOpen?: boolean
  onToggle?: (name: string) => void
  closeLevel?: () => void
}) {
  const hasChildren = (item.children?.length ?? 0) > 0
  const open = !!isOpen
  const [accordionOpen, setAccordionOpen] = useState(false)
  const [popupPos, setPopupPos] = useState({ top: 0, left: 0 })
  const itemRef = useRef<HTMLDivElement>(null)
  const isActive = item.pagecat === activePageName || item.name === activePageName
  const fav = useContext(FavContext)
  const isFav = !!fav?.favs.includes(favKey(item))

  // Position the flyout when it opens — layout effect runs before paint (no flash)
  useLayoutEffect(() => {
    if (open && itemRef.current) {
      const rect = itemRef.current.getBoundingClientRect()
      setPopupPos({ top: rect.top, left: rect.right })
    }
  }, [open])

  // Close this level on any click outside the menu (inside clicks stopPropagation)
  useEffect(() => {
    if (!open) return
    const close = () => closeLevel?.()
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open, closeLevel])

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (hasChildren) {
      // Compute position synchronously before opening so the flyout never paints at (0,0)
      if (itemRef.current) {
        const rect = itemRef.current.getBoundingClientRect()
        setPopupPos({ top: rect.top, left: rect.right })
      }
      onToggle?.(item.name)         // open this + close any open sibling
    } else {
      window.dispatchEvent(new CustomEvent('css:closeFlyouts', { detail: { name: '__leaf__' } }))
      closeAll?.()
      onSelect(item)
    }
  }

  // Vertical = accordion inline expand in sidebar
  if (item.orientation === 'vertical' && hasChildren) {
    return (
      <div>
        <div onClick={() => setAccordionOpen(o => !o)} style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '9px 16px', cursor: 'pointer',
          background: accordionOpen ? '#f3f4f6' : 'transparent',
          color: '#374151', fontSize: 13, fontWeight: 400,
          borderLeft: '3px solid transparent',
          transition: 'background .1s',
        }}>
          <span style={{ color: accordionOpen ? primary : primary + 'aa', flexShrink: 0 }}><FolderIcon open={accordionOpen} /></span>
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
            {item.caption || item.name}
          </span>
        </div>
        {accordionOpen && (
          <div style={{ paddingLeft: 12 }}>
            <FlyoutSiblings items={item.children!} activePageName={activePageName}
              onSelect={onSelect} primary={primary} depth={depth + 1} closeAll={closeAll} />
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      ref={itemRef}
      style={{ position: 'relative' }}
    >
      <div
        onClick={handleClick}
        onMouseDown={e => e.stopPropagation()}
        style={{
        display: 'flex', alignItems: 'center', gap: 10,
        padding: '9px 16px', cursor: 'pointer',
        background: open ? '#f3f4f6' : isActive ? `${primary}15` : 'transparent',
        color: isActive ? primary : '#374151',
        fontWeight: isActive ? 600 : 400,
        fontSize: 13,
        borderLeft: isActive ? `3px solid ${primary}` : '3px solid transparent',
        transition: 'background .1s',
      }}>
        <span style={{ color: isActive ? primary : primary + 'aa', flexShrink: 0 }}>
          {hasChildren ? <FolderIcon open={open} /> : <PageIcon pagetype={item.pagetype} />}
        </span>
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
          {item.caption || item.name}
        </span>
        {hasChildren ? (
          <span style={{ color: primary + 'aa', fontSize: 11, flexShrink: 0 }}>›</span>
        ) : fav ? (
          <span
            role="button"
            title={isFav ? 'Remove from favourites' : 'Add to favourites'}
            onClick={e => { e.stopPropagation(); fav.toggleFav(favKey(item)) }}
            onMouseDown={e => e.stopPropagation()}
            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
            <StarIcon filled={isFav} color={primary} />
          </span>
        ) : null}
      </div>

      {/* Flyout popup — rendered into body via portal; children are mutually exclusive */}
      {hasChildren && open && createPortal(
        <div
          style={{
            position: 'fixed',
            top: popupPos.top,
            left: popupPos.left,
            zIndex: 9999,
            background: '#fff',
            borderRadius: 8,
            boxShadow: '0 8px 32px rgba(0,0,0,.16)',
            border: '1px solid #e5e7eb',
            minWidth: 220,
            maxHeight: '80vh',
            overflowY: 'auto',
            padding: '4px 0',
          }}
          onMouseDown={e => e.stopPropagation()}
        >
          <FlyoutSiblings items={item.children!} activePageName={activePageName}
            onSelect={onSelect} primary={primary} depth={depth + 1}
            closeAll={() => { closeLevel?.(); closeAll?.() }} />
        </div>,
        document.body
      )}
    </div>
  )
}

// ── MobileTreeItem — accordion style for mobile ───────────────────────────────
function MobileTreeItem({ item, activePageName, onSelect, primary, depth = 0, closeAll }: {
  item: MenuItem; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string; depth?: number
  closeAll?: () => void
}) {
  const hasChildren = (item.children?.length ?? 0) > 0
  const [open, setOpen] = useState(false)
  const isActive = item.pagecat === activePageName || item.name === activePageName
  const indent = 12 + depth * 14
  const fav = useContext(FavContext)
  const isFav = !!fav?.favs.includes(favKey(item))

  if (hasChildren) {
    return (
      <div>
        <div onClick={() => setOpen(o => !o)} style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: `8px ${indent}px`, cursor: 'pointer', userSelect: 'none',
          color: '#4b5563', fontSize: 13, fontWeight: 600,
          background: open ? '#f3f4f6' : 'transparent',
        }}>
          <span style={{
            color: primary, fontSize: 10, transition: 'transform .15s',
            transform: open ? 'rotate(90deg)' : 'rotate(0)', display: 'inline-block'
          }}>▶</span>
          <FolderIcon open={open} />
          <span style={{ flex: 1 }}>{item.caption || item.name}</span>
        </div>
        {open && item.children!.map(child => (
          <MobileTreeItem key={child.name} item={child} depth={depth + 1}
            activePageName={activePageName} onSelect={onSelect}
            primary={primary} closeAll={closeAll} />
        ))}
      </div>
    )
  }

  return (
    <div onClick={() => { closeAll?.(); onSelect(item) }} style={{
      padding: `8px ${indent + 8}px`, cursor: 'pointer', fontSize: 13,
      background: isActive ? `${primary}15` : 'transparent',
      color: isActive ? primary : '#374151',
      fontWeight: isActive ? 600 : 400,
      borderLeft: isActive ? `3px solid ${primary}` : '3px solid transparent',
      display: 'flex', alignItems: 'center', gap: 8,
    }}>
      <span style={{ color: isActive ? primary : primary + 'aa', flexShrink: 0 }}>
        <PageIcon pagetype={item.pagetype} />
      </span>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onMouseEnter={(e:any)=>{ const el=e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? (item.caption||item.name) : '' }}>
        {item.caption || item.name}
      </span>
      {fav && (
        <span
          role="button"
          title={isFav ? 'Remove from favourites' : 'Add to favourites'}
          onClick={e => { e.stopPropagation(); fav.toggleFav(favKey(item)) }}
          style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
          <StarIcon filled={isFav} color={primary} />
        </span>
      )}
    </div>
  )
}

// ── MenuRoot — top-level menu: mobile accordion or desktop one-open flyout ─────
function MenuRoot({ menu, activePageName, onSelect, primary }: {
  menu: MenuItem[]; activePageName: string | null
  onSelect: (item: MenuItem) => void; primary: string
}) {
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 900)
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth <= 900)
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [])
  if (isMobile) {
    return <>{menu.map(item => (
      <MobileTreeItem key={item.name} item={item} depth={0}
        activePageName={activePageName} onSelect={onSelect} primary={primary} />
    ))}</>
  }
  // Desktop: top-level siblings (Master/Transaction/Stock…) are mutually exclusive too.
  return <FlyoutSiblings items={menu} activePageName={activePageName}
    onSelect={onSelect} primary={primary} depth={0} />
}

// ── TabBar ────────────────────────────────────────────────────────────────────
function TabBar({ tabs, activeId, onSelect, onClose, primary }: {
  tabs: PageTab[]; activeId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  primary: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollLeft,  setCanScrollLeft]  = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)

  // Update arrow visibility whenever scroll position or tab count changes
  const updateArrows = () => {
    const el = scrollRef.current
    if (!el) return
    setCanScrollLeft(el.scrollLeft > 0)
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateArrows()
    el.addEventListener('scroll', updateArrows)
    const ro = new ResizeObserver(updateArrows)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', updateArrows); ro.disconnect() }
  }, [tabs])

  // Auto-scroll active tab into view
  useEffect(() => {
    const el = scrollRef.current?.querySelector(`[data-tabid="${activeId}"]`) as HTMLElement
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    setTimeout(updateArrows, 200)
  }, [activeId])

  // Mouse-wheel → horizontal scroll
  const onWheel = (e: React.WheelEvent) => {
    const el = scrollRef.current
    if (!el) return
    // Only intercept when there is overflow to scroll
    if (el.scrollWidth <= el.clientWidth) return
    e.preventDefault()
    el.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX
  }

  // Arrow button scroll — one tab-width step (~160 px)
  const scrollBy = (dir: -1 | 1) => {
    scrollRef.current?.scrollBy({ left: dir * 160, behavior: 'smooth' })
    setTimeout(updateArrows, 250)
  }

  // Arrow button style
  const arrowBtn = (visible: boolean): React.CSSProperties => ({
    flexShrink: 0, width: 28, alignSelf: 'stretch',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: '#f9fafb', border: 'none',
    borderRight: '1px solid #e5e7eb',
    cursor: visible ? 'pointer' : 'default',
    color: visible ? '#6b7280' : '#d1d5db',
    fontSize: 13, transition: 'background .1s, color .1s',
    opacity: visible ? 1 : 0.4,
  })

  if (tabs.length === 0) return null

  return (
    <div style={{
      display: 'flex', alignItems: 'stretch',
      borderBottom: '1px solid #e5e7eb',
      background: '#f9fafb', flexShrink: 0,
      overflow: 'hidden',
    }}>
      {/* ← Left arrow */}
      <button
        style={arrowBtn(canScrollLeft)}
        onClick={() => canScrollLeft && scrollBy(-1)}
        onMouseEnter={e => { if (canScrollLeft) (e.currentTarget as HTMLElement).style.background = '#f0f0f0' }}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
        tabIndex={-1}
      >‹</button>

      {/* Scrollable tab strip */}
      <div
        ref={scrollRef}
        onWheel={onWheel}
        style={{
          display: 'flex', alignItems: 'stretch',
          overflowX: 'auto', flex: 1,
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}
      >
        {tabs.map(tab => {
          const isActive = tab.id === activeId
          return (
            <div key={tab.id} data-tabid={tab.id}
              onClick={() => onSelect(tab.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '0 14px', height: 38, flexShrink: 0,
                cursor: 'pointer', fontSize: 12, fontWeight: isActive ? 600 : 400,
                color: isActive ? primary : '#6b7280',
                background: isActive ? '#fff' : 'transparent',
                borderRight: '1px solid #e5e7eb',
                borderBottom: isActive ? `2px solid ${primary}` : '2px solid transparent',
                transition: 'color .12s, background .12s',
                userSelect: 'none', position: 'relative',
              }}
              onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f3f4f6' }}
              onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
            >
              <span style={{ color: isActive ? primary : primary + 'aa', flexShrink: 0 }}>
                <PageIcon pagetype={tab.pagetype} />
              </span>
              <span style={{ maxWidth: tab.caption.includes(' › ') ? 220 : 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {tab.loading ? '…' : tab.caption}
              </span>
              {/* Close button */}
              <span
                onClick={e => { e.stopPropagation(); onClose(tab.id) }}
                style={{
                  marginLeft: 2, width: 16, height: 16, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, color: '#9ca3af', flexShrink: 0, lineHeight: 1,
                }}
                onMouseEnter={e => {
                  ;(e.currentTarget as HTMLElement).style.background = '#e5e7eb'
                  ;(e.currentTarget as HTMLElement).style.color = '#374151'
                }}
                onMouseLeave={e => {
                  ;(e.currentTarget as HTMLElement).style.background = 'transparent'
                  ;(e.currentTarget as HTMLElement).style.color = '#9ca3af'
                }}
              >✕</span>
            </div>
          )
        })}
      </div>

      {/* → Right arrow */}
      <button
        style={{ ...arrowBtn(canScrollRight), borderRight: 'none', borderLeft: '1px solid #e5e7eb' }}
        onClick={() => canScrollRight && scrollBy(1)}
        onMouseEnter={e => { if (canScrollRight) (e.currentTarget as HTMLElement).style.background = '#f0f0f0' }}
        onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
        tabIndex={-1}
      >›</button>
    </div>
  )
}

// ── PopupDialog — draggable + resizable floating window ───────────────────────
interface PopupDialogProps {
  title: string
  onClose: () => void
  isReport: boolean
  children: React.ReactNode
  saveDisabled?: boolean
  initialWidth?: number
  initialHeight?: number
}

function PopupDialog({ title, onClose, isReport, children, saveDisabled = false, initialWidth, initialHeight }: PopupDialogProps) {
  const MIN_W = 400; const MIN_H = 300
  const initW = initialWidth  ? Math.min(initialWidth,  window.innerWidth  - 20) : Math.round(window.innerWidth  * 0.92)
  const initH = initialHeight ? Math.min(initialHeight, window.innerHeight - 20) : Math.round(window.innerHeight * 0.90)
  const initX = Math.round((window.innerWidth  - initW) / 2)
  const initY = Math.round((window.innerHeight - initH) / 2)

  const svc = useAppService()
  // Re-read primary on every render (storage event triggers re-render via themeKey)
  const [, forceUpdate] = useState(0)
  useEffect(() => {
    const handler = () => forceUpdate(n => n + 1)
    window.addEventListener('storage', handler)
    return () => window.removeEventListener('storage', handler)
  }, [])
  const primary = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
    || (window as any).__cssAppPrimary
    || svc.profile?.theme?.light?.primary || '#0747bd'

  const [box, setBox] = useState({ x: initX, y: initY, w: initW, h: initH })
  const [isMaximized, setIsMaximized] = useState(false)
  const [isMinimized, setIsMinimized] = useState(false)
  const prevBox = useRef({ x: initX, y: initY, w: initW, h: initH })
  const dragRef   = useRef<{ ox: number; oy: number; bx: number; by: number } | null>(null)
  const resizeRef = useRef<{ ox: number; oy: number; bx: number; by: number; bw: number; bh: number; dir: string } | null>(null)

  // ── Drag (move) ──
  const onDragDown = (e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { ox: e.clientX, oy: e.clientY, bx: box.x, by: box.y }
    const move = (ev: MouseEvent) => {
      if (!dragRef.current) return
      const nx = Math.max(0, Math.min(window.innerWidth  - box.w, dragRef.current.bx + ev.clientX - dragRef.current.ox))
      const ny = Math.max(0, Math.min(window.innerHeight - 60,    dragRef.current.by + ev.clientY - dragRef.current.oy))
      setBox(b => ({ ...b, x: nx, y: ny }))
    }
    const up = () => { dragRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ── Resize ──
  const onResizeDown = (e: React.MouseEvent, dir: string) => {
    e.preventDefault(); e.stopPropagation()
    resizeRef.current = { ox: e.clientX, oy: e.clientY, bx: box.x, by: box.y, bw: box.w, bh: box.h, dir }
    const move = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      const { ox, oy, bx, by, bw, bh, dir: d } = resizeRef.current
      const dx = ev.clientX - ox; const dy = ev.clientY - oy
      let nx = bx, ny = by, nw = bw, nh = bh
      if (d.includes('e'))  nw = Math.max(MIN_W, bw + dx)
      if (d.includes('s'))  nh = Math.max(MIN_H, bh + dy)
      if (d.includes('w'))  { nw = Math.max(MIN_W, bw - dx); nx = bx + bw - nw }
      if (d.includes('n'))  { nh = Math.max(MIN_H, bh - dy); ny = by + bh - nh }
      setBox({ x: nx, y: ny, w: nw, h: nh })
      // Restores from minimized state on resize
      if (isMinimized) setIsMinimized(false)
    }
    const up = () => { resizeRef.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const handle = (dir: string, style: React.CSSProperties) => (
    <div key={dir} onMouseDown={e => onResizeDown(e, dir)}
      style={{ position: 'absolute', zIndex: 10, ...style,
        background: 'transparent',
        cursor: `${dir === 'n' || dir === 's' ? 'ns' : dir === 'e' || dir === 'w' ? 'ew' : dir.replace('n','').replace('s','')}-resize`,
      }} />
  )

  const btnB: React.CSSProperties = { padding: '8px 22px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: 'none', fontFamily:"'Outfit',sans-serif" }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2000, pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h,
        background: '#fff', borderRadius: 8, boxShadow: '0 8px 40px rgba(0,0,0,.35)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', pointerEvents: 'all' }}>

        {/* Resize handles */}
        {handle('n',  { top: -4, left: 8, right: 8, height: 8 })}
        {handle('s',  { bottom: -4, left: 8, right: 8, height: 8 })}
        {handle('e',  { right: -4, top: 8, bottom: 8, width: 8 })}
        {handle('w',  { left: -4, top: 8, bottom: 8, width: 8 })}
        {handle('nw', { top: -4, left: -4, width: 14, height: 14 })}
        {handle('ne', { top: -4, right: -4, width: 14, height: 14 })}
        {handle('se', { bottom: -4, right: -4, width: 14, height: 14 })}
        {handle('sw', { bottom: -4, left: -4, width: 14, height: 14 })}

        {/* Drag bar — uses app theme primary color */}
        <div onMouseDown={onDragDown}
          style={{ padding: '9px 14px', background: primary, color: '#fff', cursor: 'move', userSelect: 'none',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0,
            boxShadow: '0 2px 6px rgba(0,0,0,.18)' }}>
          <span style={{ fontWeight: 700, fontSize: 14, letterSpacing: '0.01em' }}>{title}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {/* Minimize — shrink to title bar only; click again to restore */}
            <button onMouseDown={e => e.stopPropagation()}
              onClick={() => {
                if (isMinimized) {
                  // Restore — return to saved position and size
                  setBox(prevBox.current)
                  setIsMinimized(false)
                } else {
                  // Save current position/size, then move to bottom-left corner
                  // collapsed to title bar only — like a taskbar entry
                  if (!isMaximized) prevBox.current = { ...box }
                  setBox({
                    x: 16,
                    y: window.innerHeight - 44 - 16,  // 16px from bottom
                    w: Math.min(320, box.w),           // compact width
                    h: 44,                             // title bar height only
                  })
                  setIsMinimized(true)
                  setIsMaximized(false)
                }
              }}
              title={isMinimized ? 'Restore' : 'Minimize'}
              style={{ background: isMinimized ? 'rgba(251,191,36,.7)' : 'rgba(255,255,255,.18)',
                border: '1px solid rgba(255,255,255,.25)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 13,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = isMinimized ? 'rgba(251,191,36,.95)' : 'rgba(255,255,255,.32)')}
              onMouseLeave={e => (e.currentTarget.style.background = isMinimized ? 'rgba(251,191,36,.7)' : 'rgba(255,255,255,.18)')}>
              {isMinimized ? '▲' : '▬'}
            </button>
            {/* Maximize / Restore toggle */}
            <button onMouseDown={e => e.stopPropagation()}
              onClick={() => {
                if (isMaximized) {
                  setBox(prevBox.current)
                  setIsMaximized(false)
                  setIsMinimized(false)
                } else {
                  if (!isMinimized) prevBox.current = { ...box }
                  setBox({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight })
                  setIsMaximized(true)
                  setIsMinimized(false)
                }
              }}
              title={isMaximized ? 'Restore' : 'Maximize'}
              style={{ background: 'rgba(255,255,255,.18)', border: '1px solid rgba(255,255,255,.25)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 11,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,.32)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,.18)')}>
              {isMaximized ? '❐' : '▢'}
            </button>
            {/* Close */}
            <button onMouseDown={e => e.stopPropagation()} onClick={onClose} title="Close"
              style={{ background: 'rgba(220,38,38,.55)', border: '1px solid rgba(255,255,255,.2)', color: '#fff',
                width: 26, height: 26, borderRadius: 5, cursor: 'pointer', fontSize: 13,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background .12s' }}
              onMouseEnter={e => (e.currentTarget.style.background = 'rgba(220,38,38,.9)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'rgba(220,38,38,.55)')}>
              ✕
            </button>
          </div>
        </div>

        {/* Content — overflow:auto so report/form can scroll inside the popup */}
        <div style={{ flex: 1, overflow: 'hidden', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {children}
        </div>

        {/* Bottom bar — hidden for reports */}
        {!isReport && (
          <div style={{ padding: '8px 16px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', justifyContent: 'flex-end', gap: 8, flexShrink: 0 }}>
            <button
              disabled={saveDisabled}
              style={{ ...btnB, background: saveDisabled ? '#94a3b8' : primary, color: '#fff', cursor: saveDisabled ? 'not-allowed' : 'pointer', opacity: saveDisabled ? 0.6 : 1 }}
              onClick={() => { if (!saveDisabled) (document.querySelector('[data-popup-form-save]') as HTMLButtonElement)?.click() }}
              onMouseEnter={e => { if (!saveDisabled) e.currentTarget.style.background='#0636a0' }}
              onMouseLeave={e => { e.currentTarget.style.background = saveDisabled ? '#94a3b8' : primary }}>💾 Save &amp; Close</button>
            <button
              disabled={saveDisabled}
              style={{ ...btnB, background: saveDisabled ? '#94a3b8' : '#059669', color: '#fff', cursor: saveDisabled ? 'not-allowed' : 'pointer', opacity: saveDisabled ? 0.6 : 1 }}
              onClick={() => { if (!saveDisabled) (document.querySelector('[data-form-save-btn]') as HTMLButtonElement)?.click() }}
              onMouseEnter={e => { if (!saveDisabled) e.currentTarget.style.background='#047857' }}
              onMouseLeave={e => { e.currentTarget.style.background = saveDisabled ? '#94a3b8' : '#059669' }}>💾 Save</button>
            <button style={{ ...btnB, background: '#fff', color: '#374151', border: '1px solid #e5e7eb' }}
              onClick={onClose}
              onMouseEnter={e => e.currentTarget.style.background='#f3f4f6'}
              onMouseLeave={e => e.currentTarget.style.background='#fff'}>Close</button>
          </div>
        )}
      </div>
    </div>
  )
}

// ── TabContent — renders the page for one tab ─────────────────────────────────
// ── Tab content renderer ───────────────────────────────────────────────────────
const TabContent = React.memo(function TabContent({ tab, onOpenTab, onCaptionChange }: {
  tab: PageTab
  onOpenTab: (type: string, name: string, params: Record<string,any>, popUp: boolean, refOnClose: boolean, lcate?: string) => void
  onCaptionChange: (caption: string) => void
}) {
  const svc = useAppService()
  const { app: tabApp } = useAuthStore()
  const [popup, setPopup] = useState<{ page: any; params: Record<string,any>; lcate: string; refOnClose: boolean; _key: number; popupWidth?: number; popupHeight?: number } | null>(null)
  const [refreshSignal, setRefreshSignal] = useState(0)
  const popupOpenCount = useRef(0)
  const [popupModified, setPopupModified] = useState(false)

  // Close popup; if refOnClose=true, increment refreshSignal to re-run the report
  const closePopup = useCallback((refOnClose?: boolean) => {
    setPopup(null)
    if (refOnClose) setRefreshSignal(s => s + 1)
  }, [])

  // ── css:closePopup — closes the tab-level popup (link/report popup) ──────
  // Also triggers refOnClose refresh so parent report/form reloads data.
  useEffect(() => {
    const handler = () => {
      setPopup(p => {
        if (p?.refOnClose) setRefreshSignal(s => s + 1)
        return null
      })
    }
    window.addEventListener('css:closePopup', handler)
    return () => window.removeEventListener('css:closePopup', handler)
  }, [])

  // ── css:refreshParent — explicit refresh from child popup expression ──────
  // refreshParent('data') → increment refreshSignal → parent reruns SQL
  // refreshParent('page') → full page reload of parent tab (rare)
  useEffect(() => {
    const handler = (e: Event) => {
      const mode = (e as CustomEvent).detail?.mode ?? 'data'
      if (mode === 'page') {
        window.location.reload()
      } else {
        setRefreshSignal(s => s + 1)
      }
    }
    window.addEventListener('css:refreshParent', handler)
    return () => window.removeEventListener('css:refreshParent', handler)
  }, [])

  const handleLinkClick = useCallback(async (info: LinkClickInfo) => {
    // DrillDown is handled entirely inside ReportViewer — no action needed here
    if (info.openType === 'DrillDown') return
    try {
      const page = await svc.loadPage(info.name.trim(), info.ltype === 'report' ? 'report' : 'screen')
      if (!page) return
      if (info.openType === 'Popup') {
        // startTransition: marks popup mount as non-urgent so the browser
        // stays responsive; existing 250+ rows don't block popup opening
        startTransition(() => {
          // Increment open counter so each popup open gets a unique _key.
          // This ensures FormPreview fully remounts even when the same form
          // is reopened (same page object, same schema.name) with different params.
          popupOpenCount.current += 1
          setPopup({ page, params: info.params, lcate: info.lcate, refOnClose: info.refOnClose, _key: popupOpenCount.current, popupWidth: info.popupWidth, popupHeight: info.popupHeight })
          setPopupModified(false)
        })
      } else {
        // Tab (default)
        onOpenTab(info.ltype, info.name.trim(), info.params, false, info.refOnClose, info.lcate)
      }
    } catch { /* ignore */ }
  }, [svc, onOpenTab])

  if (tab.loading) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
        <div style={{ width: 28, height: 28, border: '3px solid #e5e7eb', borderTopColor: (window as any).__cssAppPrimary || '#0747bd', borderRadius: '50%', animation: 'csspin .7s linear infinite' }} />
        <span style={{ fontSize: 13, color: '#9ca3af' }}>Loading {tab.caption}...</span>
      </div>
    )
  }
  if (!tab.page) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#9ca3af' }}>
        <div style={{ fontSize: 13 }}>Failed to load page</div>
      </div>
    )
  }
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
      {tab.page?._aiAgent
        ? (() => { try { return <AIAgent primary='#0747bd' app={tabApp || ''} /> } catch(e) { return <div style={{padding:20,color:'red'}}>AIAgent Error: {String(e)}</div> } })()
        : tab.page?._composite
        ? <CompositePage config={tab.page._composite} onExternalLink={handleLinkClick} />
        : tab.page?._dashboard
        ? <DashboardViewer dashboardId={tab.page._dashboardId} />
        : tab.page?._cview
        ? <CViewViewer viewIds={tab.page._viewId || ''} />
        : tab.page?._pageType === 'Report' && tab.page
        ? (() => {
            // Parse linkvalue — can be JSON object with named params or plain string
            let notifFeedParams: Record<string,any> | undefined
            let notifAutoRun = false
            if (tab.linkParams?._notifParam) {
              try {
                const parsed = JSON.parse(tab.linkParams._notifParam)
                if (parsed && typeof parsed === 'object') {
                  notifFeedParams = parsed
                  notifAutoRun    = true
                }
              } catch {
                notifFeedParams = { value: tab.linkParams._notifParam }
                notifAutoRun    = true
              }
            } else if (tab.linkParams && Object.keys(tab.linkParams).length) {
              notifFeedParams = tab.linkParams
              notifAutoRun    = true
            }
            // Use loadKey as feedSignal so clicking notification again re-runs the report
            const feedSig = notifAutoRun ? (tab.loadKey ? tab.loadKey.replace(/\D/g,'').slice(-6) : 1) : undefined
            return (
              <ReportViewer report={tab.page} onLinkClick={handleLinkClick}
                refreshSignal={refreshSignal} onCaptionChange={onCaptionChange}
                feedParams={notifFeedParams}
                feedSignal={feedSig ? Number(feedSig) : undefined}
                autoRun={notifAutoRun} />
            )
          })()
        : <FormPreview
            key={tab.loadKey ?? tab.id}
            page={tab.page}
            openRecId={tab.lcate === 'load' && tab.linkParams
              ? (tab.linkParams._recid ?? tab.linkParams[Object.keys(tab.linkParams)[0]] ?? undefined)
              : undefined}
            initialValues={tab.draft ?? (tab.lcate === 'open' && tab.linkParams ? tab.linkParams : undefined)}
          />
      }

      {/* Draggable + Resizable Popup Dialog */}
      {popup && (
        <PopupDialog
          title={popup.page?.rcaption || popup.page?.caption || popup.page?.name || ''}
          onClose={() => closePopup(false)}
          initialWidth={popup.popupWidth}
          initialHeight={popup.popupHeight}
          isReport={popup.page?._pageType === 'Report'}
          saveDisabled={popup.page?._pageType !== 'Report' && !popupModified}>
          {popup.page?._pageType === 'Report'
            // Link / report action → Popup: the passed params win (autoRun + feedParams, like a Tab) — not the
            // values remembered from the report's last run, nor its Parameter Expression
            ? <ReportViewer key={popup._key} report={{ ...popup.page, paramData: (popup.page?.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: popup.params?.[p.paramName] ?? p.paramDefaultValue })) }}
                onLinkClick={handleLinkClick}
                {...(popup.params && Object.keys(popup.params).length ? { autoRun: true, feedParams: popup.params } : {})} />
            : <FormPreview
                key={popup._key}
                page={popup.page}
                hideToolbarSave
                openRecId={popup.lcate === 'load' && popup.params
                  ? (popup.params._recid ?? popup.params[Object.keys(popup.params)[0]] ?? undefined)
                  : undefined}
                initialValues={popup.lcate === 'open' && popup.params ? popup.params : undefined}
                onSaveClose={() => closePopup(popup.refOnClose)}
                onModifiedChange={setPopupModified}
              />
          }
        </PopupDialog>
      )}
    </div>
  )
})

// Stable memo wrapper — onCaptionChange is inline so use tab.id for key instead
const TabContentMemo = TabContent
// ── Empty state ───────────────────────────────────────────────────────────────
function EmptyState() {
  const svc = useAppService()
  const bgPath = (svc.profile as any)?.backgroundPath
    || (svc.appProperties as any)?.backgroundPath
    || (svc.appProperties as any)?.others?.backgroundPath
    console.log('xx',bgPath,svc.profile,svc)

  if (bgPath) {
    return (
      <div style={{
        width: '100%', height: '100%',
        backgroundImage: `url(${bgPath})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      }} />
    )
  }

  return (
    <div style={{
      width: '100%', height: '100%', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
      flexDirection: 'column', gap: 12, color: '#9ca3af'
    }}>
      <CSSLogo size={56} />
      {/* NexGen brand (follows the theme colour) + tagline */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, marginTop: 2 }}>
        <NexGenWord color="var(--css-primary, #0d5eaa)" size={34} />
        <div style={{ fontSize: 12.5, fontStyle: 'italic', fontWeight: 500, color: 'var(--css-primary, #0d5eaa)', opacity: .85, letterSpacing: '.2px', marginTop: 6 }}>
          {PRODUCT_TAGLINE}
        </div>
      </div>
      <div style={{ fontSize: 14, fontWeight: 500, color: '#6b7280', marginTop: 10, textAlign: 'center' }}>
        Select a screen from the menu
      </div>
    </div>
  )
}

// ── SessionClosedScreen — shown when the POS session is locked (session_logout='1') ─
function SessionClosedScreen() {
  return (
    <div style={{
      width: '100%', height: '100%', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
      flexDirection: 'column', gap: 14, padding: 24, textAlign: 'center',
      background: '#fff',
    }}>
      <div style={{ fontSize: 48, lineHeight: 1 }}>⚠️</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#b91c1c' }}>
        Session Closed
      </div>
      <div style={{ fontSize: 15, color: '#374151', maxWidth: 460 }}>
        Today's session has been closed.
      </div>
      <div style={{ fontSize: 14, color: '#6b7280', maxWidth: 460 }}>
        Please contact your Administrator for assistance.
      </div>
    </div>
  )
}

// ── Home ──────────────────────────────────────────────────────────────────────
export default function Home() {
  const { user, app, logout, token } = useAuthStore()
  const isQRLogin = !!(user as any)?._isQRLogin
  const navigate = useNavigate()
  const svc = useAppService()
  const menu = useMenu()

  const [tabs, setTabs] = useState<PageTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  // Draft store — keyed by pageName, survives tab close
  const [draftStore, setDraftStore] = useState<Record<string, Record<string, any>>>(() => {
    try { return JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch { return {} }
  })
  // Draft confirm dialog
  const [draftConfirm, setDraftConfirm] = useState<{
    pageName: string
    onYes: () => void
    onNo: () => void
  } | null>(null)
  // Global popup opened from action scripts via openReport/openScreen(..., {popUp:true})
  const [scriptPopup, setScriptPopup] = useState<{ page: any; params: Record<string, any>; ltype: string; popupWidth?: number; popupHeight?: number } | null>(null)
  const [menuLoading, setMenuLoading] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth > 900)

  const [isMobile, setIsMobile]       = useState(window.innerWidth <= 900 || /Mobi|Android/i.test(navigator.userAgent))

  // ── Session validity polling — detects kick/deactivation every 10s ──────────
  useEffect(() => {
    if (!app) return
    const poll = async () => {
      try { await checkSession(app) } catch { /* interceptor handles USER_INACTIVE → logout */ }
    }
    poll()
    const id = setInterval(poll, 10_000)
    return () => clearInterval(id)
  }, [app])

  const [notifPopup, setNotifPopup] = useState<any | null>(null)

  // ── Unsaved changes guard ─────────────────────────────────────────────────
  // When switching tabs/menu with a modified form, show a confirmation dialog.
  const [unsavedGuard, setUnsavedGuard] = useState<{
    message: string
    showDraft?: boolean
    onClear: () => void
    onDraft: () => void
    onCancel: () => void
  } | null>(null)

  // Check if active tab's form has unsaved changes
  const getActiveModified = () => {
    const btn = document.querySelector<HTMLButtonElement>('[data-form-save-btn]')
    return btn?.getAttribute('data-form-modified') === '1'
  }

  // Get active form values for draft
  const getActiveFormValues = (): Record<string, any> => {
    const btn = document.querySelector<HTMLButtonElement>('[data-form-save-btn]')
    if (!btn) return {}
    try {
      const valAttr = btn.getAttribute('data-form-values')
      return valAttr ? JSON.parse(valAttr) : {}
    } catch { return {} }
  }


  const [chatOpen,    setChatOpen]    = useState(false)
  const [chatUnread,  setChatUnread]  = useState(0)
  const [chatOnline,  setChatOnline]  = useState<string[]>([])
  const [chatPluginAvail, setChatPluginAvail] = useState(false)
  // chatEnabled = plugin installed AND Security→Chat=true AND user chat='T'
  const _appChatOn = (svc.appProperties as any)?.others?.chat === true
  const _userChatOn = String((user as any)?.chat ?? 'F').trim().toUpperCase() === 'T'
  const chatEnabled = !isQRLogin && chatPluginAvail && _appChatOn && _userChatOn
  // Chatbot: separate from chat plugin — reads chatbot_config.enabled from server
  const [chatbotEnabled, setChatbotEnabled] = useState(false)
  const [chatbotOpen, setChatbotOpen] = useState(false)
  const primaryRef  = useRef('#0d5eaa')
  const usernameRef = useRef<string>('')
  const chatOpenRef = useRef(false)
  useEffect(() => { chatOpenRef.current = chatOpen }, [chatOpen])

  // ── Scheduler refresh listener ───────────────────────────────────────────
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      const target = detail?.target || 'Page'
      if (target === 'Page') {
        window.location.reload()
      } else {
        // Data refresh — reload current form data without page reload
        window.dispatchEvent(new CustomEvent('css:reloadData'))
      }
    }
    window.addEventListener('css:scheduler_refresh', handler)
    return () => window.removeEventListener('css:scheduler_refresh', handler)
  }, [])

  // ── css:closePopup — fired by closePopup() in action scripts ──────────────
  // Closes scriptPopup (openScreen popup). TabContent handles its own popup.
  useEffect(() => {
    const handler = () => setScriptPopup(null)
    window.addEventListener('css:closePopup', handler)
    return () => window.removeEventListener('css:closePopup', handler)
  }, [])

  // ── Load chatbot config — enabled if app config ON AND user.chatbot='T' ──
  useEffect(() => {
    if (!app) return
    // Read directly from auth store user — most reliable source
    const userChatbot = String((user as any)?.chatbot ?? 'F').trim().toUpperCase()
    if (userChatbot !== 'T') { setChatbotEnabled(false); return }
    apiInstance.get(`/api/chatbot/${app}/config`)
      .then(r => { setChatbotEnabled(r.data?.config?.enabled === true) })
      .catch(() => { setChatbotEnabled(false) })
  }, [app, user])

  // ── Check if com.css.chat plugin is installed ───────────────────────────
  useEffect(() => {
    apiInstance.get('/api/plugins')
      .then((r: any) => {
        const list: any[] = r.data?.data ?? []
        // Chat available only when installed AND running (status !== 'Not Installed')
        setChatPluginAvail(list.some((p: any) => p.id === 'com.css.chat' && p.installed === true))
      })
      .catch(() => setChatPluginAvail(false))
  }, [])

  // ── Persistent chat WebSocket — stays connected regardless of panel open state ─
  const chatWsRef = useRef<WebSocket | null>(null)
  useEffect(() => {
    if (!app || !token || !chatEnabled) return
    // Request browser notification permission
    if ('Notification' in window && Notification.permission !== 'denied') {
      Notification.requestPermission()
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/chat?app=${app}&token=${token}`)
    chatWsRef.current = ws
    ws.onopen  = () => console.log('[chat-ws] connected, user:', usernameRef.current)
    ws.onerror = (e) => console.error('[chat-ws] error', e)
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data)
        if (msg.type === 'connected') {
          // Load initial online list via API
          apiInstance.post(`/api/plugins/${app}/com.css.chat/execute`,
            { action: 'CHAT.ONLINE', param: { app } })
            .then((r: any) => setChatOnline(r.data?.data || []))
            .catch(() => {})
        } else if (msg.type === 'presence') {
          setChatOnline(prev => msg.status === 'online'
            ? [...new Set([...prev, msg.username])]
            : prev.filter((u: string) => u !== msg.username))
        } else if (msg.type === 'notification_refresh') {
          // Scheduler pushed a notification — trigger a bell re-poll
          window.dispatchEvent(new CustomEvent('css:notification_refresh'))
        } else if (msg.type === 'scheduler_refresh') {
          // Scheduler pushed a page/data refresh command
          window.dispatchEvent(new CustomEvent('css:scheduler_refresh', {
            detail: { target: msg.target || 'Page', form: msg.form || null }
          }))
        } else if (msg.type === 'message' && msg.sender !== usernameRef.current) {
          console.log('[chat-ws] new msg from', msg.sender, 'chatOpen:', chatOpenRef.current)
          setChatUnread(n => n + 1)
          // In-app toast
          toast(
            (t) => (
              <div style={{ display:'flex', alignItems:'center', gap:10, cursor:'pointer' }}
                onClick={() => { setChatOpen(true); setChatUnread(0); toast.dismiss(t.id) }}>
                <div style={{ width:36, height:36, borderRadius:'50%', background:primaryRef.current,
                  color:'#fff', display:'flex', alignItems:'center', justifyContent:'center',
                  fontWeight:700, fontSize:14, flexShrink:0 }}>
                  {msg.sender?.[0]?.toUpperCase()}
                </div>
                <div>
                  <div style={{ fontWeight:700, fontSize:13 }}>{msg.sender}</div>
                  <div style={{ fontSize:12, color:'#6b7280', maxWidth:200,
                    overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                    {msg.message}
                  </div>
                </div>
              </div>
            ),
            { duration: 4000, position: 'bottom-left',
              style: { background:'#fff', color:'#111',
                border:'1px solid #e5e7eb', padding:'10px 14px',
                boxShadow:'0 4px 16px rgba(0,0,0,.14)',
                borderLeft:`4px solid ${primaryRef.current}` } }
          )
          // Browser notification — only when app tab is not focused
          if ('Notification' in window && Notification.permission === 'granted'
              && (document.hidden || !document.hasFocus())) {
            try {
              const n = new Notification(`💬 ${msg.sender}`, {
                body: msg.message,
                icon: svc.profile?.logoPath || '/app/clogo.png',
                badge: svc.profile?.logoPath || '/app/clogo.png',
                tag: `css-chat-${msg.room_id}`,
                requireInteraction: false,
              })
              n.onclick = () => { window.focus(); setChatOpen(true); setChatUnread(0); n.close() }
            } catch (e) {
              console.warn('[chat] browser notification failed:', e)
            }
          } else {
          }
        }
      } catch {}
    }
    ws.onclose = () => { chatWsRef.current = null }
    return () => { ws.close(); chatWsRef.current = null }
  }, [app, token, chatEnabled])

  // ── Notification subscription ─────────────────────────────────────────────
  const notifShownRef = useRef(false)

  const showNotifToast = (rows: any[]) => {
    const count = rows.length
    toast(
      (t) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
          onClick={() => { setNotifOpen(true); toast.dismiss(t.id) }}>
          <span style={{ fontSize: 22 }}>🔔</span>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              {count} pending notification{count > 1 ? 's' : ''}
            </div>
            <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Tap to view</div>
          </div>
        </div>
      ),
      { duration: 6000, position: 'top-right',
        style: { background: '#fff', color: '#111',
          border: '1px solid #e5e7eb', padding: '10px 14px',
          boxShadow: '0 4px 16px rgba(0,0,0,.14)',
          borderLeft: `4px solid ${primary}` } }
    )
  }

  const showMobilePopup = (rows: any[]) => {
    // On mobile show the most recent notification as a slide-up popup
    if (rows.length > 0) setNotifPopup(rows[0])
  }

  useEffect(() => {
    // Skip notification setup entirely when notifications disabled in app settings
    if ((svc.appProperties as any)?.others?.notifications === false) return
    // Request browser notification permission immediately on mount
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
    // Seed from already-loaded notifications (first poll may have fired before mount)
    if (svc.latestNotifications?.length > 0) {
      setNotifications(svc.latestNotifications)
      if (!notifShownRef.current) {
        notifShownRef.current = true
        if (isMobile) showMobilePopup(svc.latestNotifications)
        else showNotifToast(svc.latestNotifications)
      }
    }

    const unsub = svc.notificationSubject.subscribe((rows: any[]) => {
      setNotifications(rows)
      if (!notifShownRef.current && rows.length > 0) {
        notifShownRef.current = true
        if (isMobile) showMobilePopup(rows)
        else showNotifToast(rows)
      }
    })
    return () => { if (typeof unsub === 'function') unsub() }
  }, [])

  // ── Favourites (per user + per app, persisted locally) ──────────────────────
  const favStoreKey = `css_favs_${app || ''}_${user?.username || ''}`
  const [favs, setFavs] = useState<string[]>(() => {
    try { const r = localStorage.getItem(favStoreKey); return r ? JSON.parse(r) : [] } catch { return [] }
  })
  useEffect(() => {
    try { const r = localStorage.getItem(favStoreKey); setFavs(r ? JSON.parse(r) : []) } catch { setFavs([]) }
  }, [favStoreKey])
  const toggleFav = useCallback((key: string) => {
    setFavs(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
      try { localStorage.setItem(favStoreKey, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }, [favStoreKey])
  // Favourites section expand/collapse (persisted)
  const favCollapseKey = `css_favs_collapsed_${app || ''}_${user?.username || ''}`
  const [favsOpen, setFavsOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(favCollapseKey) !== '1' } catch { return true }
  })
  const toggleFavsOpen = useCallback(() => {
    setFavsOpen(prev => {
      const next = !prev
      try { localStorage.setItem(favCollapseKey, next ? '0' : '1') } catch { /* ignore */ }
      return next
    })
  }, [favCollapseKey])
  // Flatten the menu tree to its leaves so favourites can be resolved to clickable items.
  const flattenLeaves = useCallback((items: MenuItem[]): MenuItem[] => {
    const out: MenuItem[] = []
    const walk = (list: MenuItem[]) => list.forEach(it => {
      if ((it.children?.length ?? 0) > 0) walk(it.children!)
      else out.push(it)
    })
    walk(items)
    return out
  }, [])
  const favItems = (() => {
    const leaves = flattenLeaves(menu)
    return favs
      .map(k => leaves.find(l => favKey(l) === k))
      .filter((x): x is MenuItem => !!x)
  })()


  useEffect(() => {
    const h = () => setIsMobile(window.innerWidth <= 900)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const [appTitle, setAppTitle] = useState(app || '')
  const [paramOpen, setParamOpen] = useState(false)
  const [paramAuto, setParamAuto] = useState(false)
  const [parameters, setParameters] = useState<any[]>([])
  const [searchText, setSearchText] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchHi, setSearchHi] = useState(0)            // keyboard-highlighted result (↑ ↓ Enter)
  const searchListRef = useRef<HTMLDivElement>(null)
  const [varTick, setVarTick] = useState(0)

  // ── User-menu / confirm-dialog state ──────────────────────────────────────
  // The topbar avatar opens UserMenu (popover with Change Password / Logout /
  // Version). Logout and "change app parameters" both go through ConfirmDialog
  // so destructive actions need explicit confirmation. ChangePassword opens
  // its own dialog with old/new/confirm fields.
  const [userMenuOpen,    setUserMenuOpen]    = useState(false)
  // Calculator: Alt+C → Windows Calculator (built-in elsewhere); Alt+Shift+C → built-in on any system
  const [calcOpen, setCalcOpen] = useState(false)
  useEffect(() => {
    const isWindows = /Windows NT/i.test(navigator.userAgent)
    const openSystemCalc = () => {
      // via a hidden frame — opening ms-calculator: from the page itself can fire 'beforeunload'
      // (like mailto: links), and that would sign the user out
      const f = document.createElement('iframe')
      f.style.display = 'none'; f.src = 'ms-calculator:'
      document.body.appendChild(f)
      setTimeout(() => f.remove(), 2000)
      toast('Opening Calculator…  (Alt+Shift+C: built-in calculator)', { icon: '🧮', duration: 2500 })
    }
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || (e.key || '').toLowerCase() !== 'c' && e.code !== 'KeyC') return
      e.preventDefault()
      if (e.shiftKey || !isWindows) setCalcOpen(o => !o)
      else openSystemCalc()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // Developer Mode (css-app → css-dev handoff): css-dev's 2FA step, when it applies
  const [devMfa, setDevMfa] = useState<MfaChallenge | null>(null)
  // Switch Application: pick another application → sign out here → its login page (username filled in)
  const [switchOpen, setSwitchOpen]   = useState(false)
  const [switchApps, setSwitchApps]   = useState<{ lable: string }[] | null>(null)
  const [switchQ, setSwitchQ]         = useState('')
  const openSwitchApp = () => {
    setSwitchOpen(true); setSwitchQ(''); setSwitchApps(null); setSwitchTarget(null); setSwitchPwd(''); setSwitchErr(null); setSwitchMfa(null)
    ;(svc as any).getAppList().then(({ apps }: any) => setSwitchApps(apps ?? [])).catch(() => setSwitchApps([]))
  }
  // step 2: password (and 2FA) for the chosen application, checked BEFORE leaving this one
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const [switchPwd, setSwitchPwd]       = useState('')
  const [switchErr, setSwitchErr]       = useState<string | null>(null)
  const [switchBusy, setSwitchBusy]     = useState(false)
  const [switchMfa, setSwitchMfa]       = useState<MfaChallenge | null>(null)
  const switchUser = String(svc.variables?.username ?? (user as any)?.username ?? '')
  /** signed in to the target: close this session, then the target opens (its login rules finish invisibly) */
  const finishSwitch = async (target: string, data: any) => {
    try { if (app) await logoutApp(app) } catch { /* never block */ }
    svc.logout(); logout()
    try {
      sessionStorage.setItem('css-app-appname', target)
      sessionStorage.setItem('css-app-switch', JSON.stringify({ app: target, data }))   // single use, read by the login page
    } catch { /* ignore */ }
    window.location.href = `/app/${encodeURIComponent(target)}?switch=1`
  }
  const switchSignIn = async () => {
    if (!switchTarget || !switchPwd) return
    setSwitchBusy(true); setSwitchErr(null)
    try {
      // plain request: no session token of THIS app, no auto-logout interceptors
      const r = await fetch(`/api/app-users/${encodeURIComponent(switchTarget)}/login`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...csrfHeader() }, body: JSON.stringify({ username: switchUser, password: switchPwd }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || (!data?.token && !data?.mfaRequired)) { setSwitchErr(data?.message || data?.error || `Sign-in failed (${r.status})`); return }
      if (data.mfaRequired) { setSwitchMfa({ app: switchTarget, username: data.user?.username ?? switchUser, stage: data.mfaStage, mfaToken: data.mfaToken } as MfaChallenge); return }
      await finishSwitch(switchTarget, data)
    } catch (e: any) { setSwitchErr(e?.message || 'Sign-in failed') }
    finally { setSwitchBusy(false) }
  }
  /** Open css-dev in a new tab, signed in as this user (one-time code; css-dev's 2FA applies). */
  const openDevTab = (data: { handoffCode: string; devUrl?: string | null }) => {
    const base = (data.devUrl || `${window.location.origin}/develop/`).replace(/\/?$/, '/')
    const url = `${base}login?handoff=${encodeURIComponent(data.handoffCode)}&app=${encodeURIComponent(String(svc.appName || ''))}`
    const win = window.open(url, '_blank')
    if (!win) {   // popup blocked — let the user open it with a click
      toast((t) => (
        <span>css-dev is ready —{' '}
          <a href={url} target="_blank" rel="noopener noreferrer" onClick={() => toast.dismiss(t.id)} style={{ fontWeight: 700 }}>Open css-dev</a>
        </span>
      ), { duration: 55_000 })
    }
  }
  const startDeveloperMode = async () => {
    try {
      const { data } = await apiInstance.post(`/api/app-users/${svc.appName}/dev-handoff`, {})
      if (data?.mfaRequired) {
        setDevMfa({ app: svc.appName, username: data.user?.username ?? '', stage: data.mfaStage, mfaToken: data.mfaToken } as MfaChallenge)
        return
      }
      if (data?.handoffCode) openDevTab(data)
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e?.message || 'Developer Mode is not available')
    }
  }
  const [, setThemeKey]        = useState(0)  // forces re-render on theme change
  const [logoutConfirm,   setLogoutConfirm]   = useState(false)
  const [paramConfirm,    setParamConfirm]    = useState(false)
  const [privacyOpen,     setPrivacyOpen]     = useState(false)
  const [changePwdOpen,   setChangePwdOpen]   = useState(false)
  const [pwdForced,       setPwdForced]       = useState(false)
  const [notifications,   setNotifications]   = useState<any[]>([])
  const [notifOpen,       setNotifOpen]       = useState(false)
  const avatarRef = useRef<HTMLDivElement>(null)

  // App-wise theme: key = css_theme_{appName}, fallback = css_theme_primary
  const themeKey2 = app ? `css_theme_${app}` : 'css_theme_primary'
  const storedTheme = localStorage.getItem(themeKey2) || localStorage.getItem('css_theme_primary')
  if (storedTheme) { (window as any).__cssAppPrimary = storedTheme }
  const primary = storedTheme || svc.profile?.theme?.light?.primary || '#0d5eaa'
  document.documentElement.style.setProperty('--css-primary', primary)
  primaryRef.current  = primary
  usernameRef.current = user?.username || ''
  const secondary = svc.profile?.theme?.light?.secondary || '#006F8E'

  // Active page name = active tab's pageName (for menu highlight)
  const activePageName = tabs.find(t => t.id === activeTabId)?.pageName ?? null
  // Session locked: session_logout === '1' → show the "Session Closed" screen
  // (the menu is also emptied by loadMenu's 'Lock' branch).
  const locked = String((svc.variables as any)?.session_logout ?? '') === '1'

  // ── On mount ─────────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const params = svc.appProperties?.parameters ?? []
    if (params.length > 0) {
      setParameters(params)
      // Only an explicit application === 'F' auto-resolves to the first option.
      // 'T', blank, or a not-yet-hydrated user all show the Parameter window
      // (the safe default — never silently skip the window for a 'T' user).
      const appFlag = String((user as any)?.application ?? '').trim().toUpperCase()
      setParamAuto(appFlag === 'F')
      setParamOpen(true)
    } else {
      setMenuLoading(true)
      svc.loadMenu().finally(() => setMenuLoading(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc.appProperties])

  // ── Login Session (slogin) saved → open session + load full menu ───────────
  // When the POS session is gated (usersessionlogin on, session_status='None'),
  // loadMenu shows ONLY the slogin screen. Saving that screen must flip the
  // session to 'Open' and reload so the full menu appears.
  useEffect(() => {
    const off = on('onFormSaved', (pageName: string) => {
      const name = String(pageName ?? '').trim().toLowerCase()
      // The Login Session screen is loaded by its pagecat, so the form's
      // schema.name is 'slogin'. (Match that directly; also accept a menu node
      // whose pagecat is 'slogin' as a fallback.)
      const isSlogin =
        name === 'slogin' ||
        (svc.rawMenu ?? []).some((m: any) =>
          String(m.pagecat ?? '').trim().toLowerCase() === 'slogin' &&
          String(m.name ?? '').trim().toLowerCase() === name)
      if (isSlogin && svc.sessionStatus?.() !== 'Open') {
        setMenuLoading(true)
        svc.sessionLogin().finally(() => setMenuLoading(false))
        // Close the Login Session form/tab now that the session is open.
        setTabs(prev => {
          const isLoginTab = (t: any) => {
            const pn = String(t.pageName ?? '').trim().toLowerCase()
            return pn === 'slogin' || pn === name
          }
          const next = prev.filter(t => !isLoginTab(t))
          setActiveTabId(curr => {
            const wasActiveLogin = prev.some(t => t.id === curr && isLoginTab(t))
            if (!wasActiveLogin) return curr
            return next.length ? next[0].id : null
          })
          return next
        })
      }

      // ── Logout Session (slogou) saved → end session + log out ───────────────
      const isSlogou =
        name === 'slogou' ||
        (svc.rawMenu ?? []).some((m: any) =>
          String(m.pagecat ?? '').trim().toLowerCase() === 'slogou' &&
          String(m.name ?? '').trim().toLowerCase() === name)
      if (isSlogou) {
        (async () => {
          try { if (app) await logoutApp(app) } catch { /* ignore */ }
          const lastApp = sessionStorage.getItem('css-app-appname') || app
          svc.logout(); logout(); window.location.href = lastApp ? `/app/${lastApp}` : '/app/login'
        })()
      }
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svc])

  // ── App title ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const raw = svc.appProperties?.general?.applicationTitle || app || ''
    const vars = svc.variables as Record<string, any>
    const title = raw.replace(/\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/g, (_: string, k: string) => {
      const v = vars[k]; return v != null ? String(v) : ''
    })
    setAppTitle(title || app || '')
  }, [svc.appProperties, app, varTick])

  // ── After params resolved ─────────────────────────────────────────────────
  const handleParamOk = useCallback(() => {
    setParamOpen(false)
    setVarTick(t => t + 1)
    // ── Reset all open tabs to fresh state ────────────────────────────────────
    // Parameters drive variables that are referenced in form schemas (titles,
    // SQL params, validation expressions, etc). Existing FormService instances
    // captured the old values, so we regenerate each tab's id which forces
    // React to unmount the previous FormPreview/FormService tree and mount a
    // fresh one. The page schema is preserved so the user keeps their tab
    // list — only the form's runtime state (values, errors, edits) resets.
    setTabs(prev => {
      if (prev.length === 0) return prev
      const newTabs = prev.map(t => ({
        ...t,
        id: `tab_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      }))
      // Preserve the active tab by index (the id changed, so we can't match by id)
      setActiveTabId(currId => {
        if (!currId) return currId
        const idx = prev.findIndex(t => t.id === currId)
        return idx >= 0 ? newTabs[idx].id : null
      })
      return newTabs
    })
    setMenuLoading(true)
    svc.loadMenu().finally(() => setMenuLoading(false))
  }, [svc])

  // ── Menu click → open or focus tab ───────────────────────────────────────
  // ── Open a page as a new tab (used by colLink click in ReportViewer) ──────────
  const openPageTab = useCallback(async (ltype: string, name: string, params: Record<string,any>, _popUp: boolean, _refOnClose: boolean, lcate?: string) => {
    const existing = tabs.find(t => t.pageName === name)
    console.debug('[openPageTab]', { name, tabCount: tabs.length, existing: !!existing, tabPageNames: tabs.map(t=>t.pageName) })
    if (existing) {
      // If the link carries specific params (e.g. from a report row link with lcate='load'),
      // update the existing tab so it loads the linked record — don't just focus a stale form.
      if (lcate && Object.keys(params).length > 0) {
        setTabs(prev => prev.map(t =>
          t.id === existing.id
            ? { ...t, lcate, linkParams: params, loadKey: `${Date.now()}` }
            : t
        ))
      }
      setActiveTabId(existing.id)
      return
    }
    // Check if draft exists for this page
    // Read from sessionStorage directly to avoid stale closure
    let sessionDraft: Record<string, any> = {}
    try { sessionDraft = JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch {}
    const draftValues = draftStore[name] ?? sessionDraft[name]
    const hasDraft = (ltype === 'screen' || ltype === 'form') && !!draftValues
    console.debug('[draft:open]', { name, ltype, hasDraft, draftStoreKeys: Object.keys(draftStore), sessionKeys: Object.keys(sessionDraft) })
    const openTab = (draftValues?: Record<string, any>) => {
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName: name, caption: name,
        pagetype: ltype === 'report' ? 'Report' : 'Screen',
        page: null, loading: true, lcate, linkParams: params,
        draft: draftValues,
      }])
      setActiveTabId(tabId)
      // Clear draft from store after loading
      if (draftValues) setDraftStore(prev => {
        const n = { ...prev }; delete n[name]
        try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}
        return n
      })
      svc.loadPage(name, ltype === 'report' ? 'report' : 'screen')
        .then(page => setTabs(prev => prev.map(t => t.id === tabId ? { ...t, page, loading: false, caption: page?.caption || page?.rcaption || name } : t)))
        .catch(() => {
          toast.error(`Failed to load "${name}"`)
          setTabs(prev => prev.filter(t => t.id !== tabId))
          setActiveTabId((prev: string | null) => prev === tabId ? null : prev)
        })
    }

    if (hasDraft) {
      // Sync sessionStorage draft into draftStore if needed
      if (!draftStore[name] && sessionDraft[name]) {
        setDraftStore(prev => ({ ...prev, [name]: sessionDraft[name] }))
      }
      setDraftConfirm({
        pageName: name,
        onYes: () => { setDraftConfirm(null); openTab(draftValues) },
        onNo:  () => {
          // Clear draft from both stores
          setDraftStore(prev => { const n = { ...prev }; delete n[name]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          setDraftConfirm(null); openTab()
        },
      })
    } else {
      openTab()
    }
  }, [svc, tabs, draftStore])

  // Let action/expression scripts open a screen/report as a tab via
  // ── Default page from login state (defaultpage user setting) ────────────────
  const location = useLocation()
  const defaultPageHandled = useRef(false)
  useEffect(() => {
    if (defaultPageHandled.current) return
    const dp = (location.state as any)?.defaultPage
    if (!dp?.type || !dp?.name) return
    defaultPageHandled.current = true
    // Same permissions as the menu: open the default page only if the user may open that screen
    // (unrestricted users, or view / new access for it)
    const perms = (svc as any).getScreenPerms?.(String(dp.name))
    if (perms && !perms.canView && !perms.canNew) {
      toast.error(`Default page "${dp.name}" is not in your permissions — ask the administrator.`)
      return
    }
    // Wait a tick for openPageTab to be ready
    setTimeout(() => {
      const ltypeMap: Record<string, string> = {
        form: 'screen', report: 'report', cview: 'report', dashboard: 'dashboard'
      }
      const ltype = ltypeMap[dp.type] ?? 'screen'
      openPageTab(ltype, dp.name, {}, false, false)
    }, 300)
  }, [location.state, openPageTab])

  // form.openReport(name, params) / form.openScreen(...) / form.navigate(...).
  useEffect(() => {
    svc.onOpenPage = async (ltype: 'screen' | 'report', name: string, params: Record<string, any> = {}, popUp?: boolean, popupSize?: { width?: number; height?: number }) => {
      const hasParams = params && Object.keys(params).length > 0
      if (popUp) {
        try {
          const page = await svc.loadPage(name, ltype === 'report' ? 'report' : 'screen')
          if (ltype === 'report' && page?.paramData) {
            page.paramData = page.paramData.map((p: any) => {
              const k = Object.keys(params).find(pk =>
                pk.toLowerCase() === (p.paramName ?? '').toLowerCase()
              )
              return { ...p, paramDefaultValue: k ? params[k] : p.paramDefaultValue }
            })
          }
          setScriptPopup({ page, params, ltype, popupWidth: popupSize?.width, popupHeight: popupSize?.height })
        } catch {
          toast.error(`Failed to open "${name}"`)
        }
        return
      }
      // For reports with params: pass as linkParams so ReportViewer uses feedParams+autoRun (no filter popup)
      // For screens with params: use lcate='load' to open a specific record
      const lcate = hasParams ? (ltype === 'report' ? 'notif' : 'load') : undefined
      void openPageTab(ltype, name, params, false, false, lcate)
    }
    return () => { svc.onOpenPage = undefined }
  }, [svc, openPageTab])

  const handleSelectMenu = useCallback(async (item: MenuItem) => {
    if ((item.children?.length ?? 0) > 0) return
    if (item.pagetype === 'external') {
      window.open(item.url, '_blank', 'noopener,noreferrer'); return
    }


    // Composite page — config lives in the menu item's pagedata; no loadPage.
    if (item.pagetype === 'Dashboard') {
      const pageName = item.pagecat || item.name
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) { setActiveTabId(existing.id); return }
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: item.caption || pageName, pagetype: 'Dashboard',
        page: { _dashboard: true, _dashboardId: item.pagedata || undefined, caption: item.caption || pageName },
        loading: false,
      }])
      setActiveTabId(tabId)
      return
    }

    if (item.pagetype === 'cView') {
      // Use item.name (unique per menu item) so each cView gets its own tab
      // item.pagedata holds the specific viewId to open
      const pageName = item.name
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) { setActiveTabId(existing.id); return }
      const tabId = `tab_${Date.now()}`
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: item.caption || item.name, pagetype: 'cView',
        page: { _cview: true, _viewId: item.pagedata || undefined, caption: item.caption || item.name },
        loading: false,
      }])
      setActiveTabId(tabId)
      return
    }

    if (item.pagetype === 'Composite') {
      const pageName = item.pagecat || item.name
      const existing = tabs.find(t => t.pageName === pageName)
      if (existing) { setActiveTabId(existing.id); return }
      let cfg: any = {}
      try { cfg = item.pagedata ? JSON.parse(item.pagedata) : {} } catch { cfg = {} }
      const tabId = `tab_${Date.now()}`
      const compositeCaption = item.caption || pageName
      setTabs(prev => [...prev, {
        id: tabId, pageName, caption: compositeCaption, pagetype: 'Composite',
        page: { _composite: cfg, caption: compositeCaption }, loading: false,
      }])
      setActiveTabId(tabId)
      // Track active page for CompositePage
      if (svc.appName) {
        apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: compositeCaption }).catch(() => {})
      }
      return
    }

    if (!item.pagecat) return
    const pageName = item.pagecat || item.name

    // If already open — just focus
    const existing = tabs.find(t => t.pageName === pageName)
    if (existing) { setActiveTabId(existing.id); return }

    // Check draft
    let sessionDraft2: Record<string, any> = {}
    try { sessionDraft2 = JSON.parse(sessionStorage.getItem('css_draft_store') ?? '{}') } catch {}
    const isFormPage = item.pagetype === 'Screen' || item.pagetype === 'Form' || (!item.pagetype)
    const hasDraftMenu = isFormPage && !!(draftStore[pageName] ?? sessionDraft2[pageName])
    const draftValsMenu = draftStore[pageName] ?? sessionDraft2[pageName]
    console.debug('[draft:menuopen]', { pageName, hasDraftMenu, draftKeys: Object.keys(draftStore), sessionKeys: Object.keys(sessionDraft2) })

    if (hasDraftMenu) {
      // Sync sessionStorage draft into draftStore if needed
      if (!draftStore[pageName] && sessionDraft2[pageName]) {
        setDraftStore(prev => ({ ...prev, [pageName]: sessionDraft2[pageName] }))
      }
      setDraftConfirm({
        pageName,
        onYes: () => {
          setDraftConfirm(null)
          // Clear draft
          setDraftStore(prev => { const n = { ...prev }; delete n[pageName]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          // Open tab with draft values
          const tabId2 = `tab_${Date.now()}`
          setTabs(prev => [...prev, { id: tabId2, pageName, caption: item.caption || pageName, pagetype: item.pagetype, page: null, loading: true, draft: draftValsMenu }])
          setActiveTabId(tabId2)
          svc.loadPage(pageName, 'screen').then(page => setTabs(prev => prev.map(t => t.id === tabId2 ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName } : t))).catch(() => {})
        },
        onNo: () => {
          setDraftStore(prev => { const n = { ...prev }; delete n[pageName]; try { sessionStorage.setItem('css_draft_store', JSON.stringify(n)) } catch {}; return n })
          setDraftConfirm(null)
          const tabId2 = `tab_${Date.now()}`
          setTabs(prev => [...prev, { id: tabId2, pageName, caption: item.caption || pageName, pagetype: item.pagetype, page: null, loading: true }])
          setActiveTabId(tabId2)
          svc.loadPage(pageName, 'screen').then(page => setTabs(prev => prev.map(t => t.id === tabId2 ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName } : t))).catch(() => {})
        },
      })
      return
    }

    // Create new tab in loading state
    const tabId = `tab_${Date.now()}`
    const newTab: PageTab = {
      id: tabId, pageName, caption: item.caption || pageName,
      pagetype: item.pagetype, page: null, loading: true,
    }
    setTabs(prev => [...prev, newTab])
    setActiveTabId(tabId)
 

    // Load page
    try {
      const page = await svc.loadPage(pageName, (item.pagetype === 'View' || item.pagetype === 'Report') ? 'report' : 'screen')

      setTabs(prev => prev.map(t =>
        t.id === tabId
          ? { ...t, page, loading: false, caption: page?.caption || item.caption || pageName }
          : t
      ))
    } catch {
      toast.error(`Failed to load "${item.caption || pageName}"`)
      setTabs(prev => prev.filter(t => t.id !== tabId))
      setActiveTabId(prev => prev === tabId ? null : prev)
    }
  }, [svc, tabs])

  // ── Close tab ─────────────────────────────────────────────────────────────
  const doCloseTab = useCallback((id: string) => {
    setTabs(prev => {
      const idx = prev.findIndex(t => t.id === id)
      const next = prev.filter(t => t.id !== id)
      setActiveTabId(curr => {
        if (curr !== id) return curr
        if (next.length === 0) return null
        return next[Math.max(0, idx - 1)].id
      })
      const closedTab = prev[idx]
      if (closedTab && svc.appName) {
        const nextActive = next.length > 0 ? next[Math.max(0, idx - 1)] : null
        const nextCaption = nextActive?.caption || nextActive?.pageName || null
        apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: nextCaption }).catch(() => {})
      }
      return next
    })
  }, [svc])

  const handleCloseTab = useCallback((id: string) => {
    // Only show guard when closing the active tab with unsaved changes
    const isActive = id === activeTabId
    const tab2 = tabs.find(t => t.id === id)
    const isFormTab = tab2?.pagetype === 'Screen' || tab2?.pagetype === 'Form' || !tab2?.pagetype
    if (isActive && isFormTab && getActiveModified()) {
      setUnsavedGuard({
        message: 'This form has unsaved changes.',
        showDraft: isFormTab,
        onClear: () => { setUnsavedGuard(null); doCloseTab(id) },
        onDraft: () => {
          // Save draft to draftStore keyed by pageName + sessionStorage
          const tab = tabs.find(t => t.id === id)
          if (tab) {
            const vals = getActiveFormValues()
            console.debug('[draft:save]', { pageName: tab.pageName, valKeys: Object.keys(vals), modified: document.querySelector('[data-form-save-btn]')?.getAttribute('data-form-modified') })
            setDraftStore(prev => {
              const next = { ...prev, [tab.pageName]: vals }
              try { sessionStorage.setItem('css_draft_store', JSON.stringify(next)) } catch {}
              return next
            })
          }
          setUnsavedGuard(null)
          doCloseTab(id)
        },
        onCancel: () => setUnsavedGuard(null),
      })
      return
    }
    doCloseTab(id)
  }, [svc, activeTabId, doCloseTab])

  const handleSelectTab = useCallback((id: string) => {
    setActiveTabId(id)
    // Update active page on server when switching tabs
    if (svc.appName) {
      setTabs(prev => {
        const tab = prev.find(t => t.id === id)
        if (tab) {
          const caption = tab.caption || tab.pageName || null
          apiInstance.post(`/api/app-users/${svc.appName}/activepage`, { page: caption }).catch(() => {})
        }
        return prev
      })
    }
  }, [svc, tabs])

  const handleLogout = useCallback(async () => {
    try { if (app) await logoutApp(app) } catch { /* ignore — never block logout */ }
    const lastApp = sessionStorage.getItem('css-app-appname') || app
    svc.logout(); logout(); window.location.href = lastApp ? `/app/${lastApp}` : '/app/login'
  }, [svc, logout, navigate, app])

  // ── Browser close / refresh → logout via sendBeacon ──────────────────────────
  useEffect(() => {
    if (!app || !token) return
    const handleUnload = () => {
      const url = `/api/app-users/${app}/logout?_t=${encodeURIComponent(token)}`
      navigator.sendBeacon(url, new Blob([JSON.stringify({})], { type: 'application/json' }))
    }
    window.addEventListener('beforeunload', handleUnload)
    return () => window.removeEventListener('beforeunload', handleUnload)
  }, [app, token])

  // ── Idle Session — auto-logout after inactivity (Settings → Others) ─────────
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    if (!others?.idleSession) return
    const timeoutMin = Number(others.idleTimeout) || 0
    if (timeoutMin <= 0) return
    const notifyMin = Math.max(0, Number(others.idleTimeoutNotify) || 0)

    let warnTimer: ReturnType<typeof setTimeout>
    let logoutTimer: ReturnType<typeof setTimeout>
    let countdownInt: ReturnType<typeof setInterval> | undefined
    const WARN_TOAST_ID = 'idle-warn'
    const warnStyle = { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' }

    const showWarn = (secondsLeft: number) => {
      const m = Math.floor(secondsLeft / 60)
      const s = secondsLeft % 60
      const clock = `${m}:${String(s).padStart(2, '0')}`
      toast(`Logging out in ${clock} due to inactivity`, {
        id: WARN_TOAST_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle,
      })
    }

    const reset = () => {
      clearTimeout(warnTimer)
      clearTimeout(logoutTimer)
      if (countdownInt) { clearInterval(countdownInt); countdownInt = undefined }
      // Any activity dismisses a showing inactivity warning — the clock restarts.
      toast.dismiss(WARN_TOAST_ID)
      const ms     = timeoutMin * 60_000
      const warnAt = ms - notifyMin * 60_000
      if (notifyMin > 0 && warnAt > 0 && warnAt < ms) {
        warnTimer = setTimeout(() => {
          let secs = notifyMin * 60
          showWarn(secs)                      // initial render
          countdownInt = setInterval(() => {  // live tick-down
            secs -= 1
            if (secs <= 0) { clearInterval(countdownInt!); countdownInt = undefined; return }
            showWarn(secs)
          }, 1000)
        }, warnAt)
      }
      logoutTimer = setTimeout(() => {
        if (countdownInt) { clearInterval(countdownInt); countdownInt = undefined }
        toast.dismiss(WARN_TOAST_ID)
        toast.error('Session timed out due to inactivity', { position: 'top-center' })
        handleLogout()
      }, ms)
    }

    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click']
    events.forEach(e => window.addEventListener(e, reset, { passive: true }))
    reset()  // start the clock
    return () => {
      clearTimeout(warnTimer)
      clearTimeout(logoutTimer)
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_TOAST_ID)
      events.forEach(e => window.removeEventListener(e, reset))
    }
  }, [svc, handleLogout])

  // ── Login Control — auto-logout at Login End Time ──────────────────────────
  // Shows a "3 minutes" message first, then a live countdown timer in the last minute.
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    if (!others?.loginControl || !others.loginEndTime) return
    const [eh, em] = String(others.loginEndTime).split(':').map(Number)
    if (isNaN(eh)) return

    const WARN_MS  = 3 * 60_000   // 3-minute message
    const TIMER_MS = 1 * 60_000   // last 1 minute → live countdown
    const WARN_ID = 'login-end-warn'
    const warnStyle = { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' }
    let msgTimer: ReturnType<typeof setTimeout>
    let timerStart: ReturnType<typeof setTimeout>
    let logoutTimer: ReturnType<typeof setTimeout>
    let countdownInt: ReturnType<typeof setInterval> | undefined

    const now = new Date()
    const end = new Date(now)
    end.setHours(eh, em || 0, 0, 0)
    const msToEnd = end.getTime() - now.getTime()

    if (msToEnd <= 0) {
      // Already at/after Login End Time → log out immediately
      toast.error('Login session time is over', { position: 'top-center' })
      handleLogout()
      return
    }

    const showMsg = () =>
      toast('Your login session will end in 3 minutes', { id: WARN_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle })

    // Live countdown (mm:ss) for the final minute
    const startCountdown = (secondsLeft: number) => {
      const render = (secs: number) => {
        const m = Math.floor(secs / 60), s = secs % 60
        toast(`Login session ends in ${m}:${String(s).padStart(2, '0')}`, {
          id: WARN_ID, duration: Infinity, icon: '⏰', position: 'top-center', style: warnStyle,
        })
      }
      let secs = secondsLeft
      render(secs)
      countdownInt = setInterval(() => {
        secs -= 1
        if (secs <= 0) { clearInterval(countdownInt!); countdownInt = undefined; return }
        render(secs)
      }, 1000)
    }

    // Stage 1 — 3-minute message
    const msToMsg = msToEnd - WARN_MS
    if (msToMsg > 0) {
      msgTimer = setTimeout(showMsg, msToMsg)
    } else if (msToEnd > TIMER_MS) {
      showMsg()   // already inside the 3-min window (but >1 min left) → show now
    }

    // Stage 2 — live countdown for the final minute
    const msToTimer = msToEnd - TIMER_MS
    if (msToTimer > 0) {
      timerStart = setTimeout(() => startCountdown(60), msToTimer)
    } else {
      startCountdown(Math.max(1, Math.ceil(msToEnd / 1000)))  // already in the last minute
    }

    logoutTimer = setTimeout(() => {
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_ID)
      toast.error('Login session time is over', { position: 'top-center' })
      handleLogout()
    }, msToEnd)

    return () => {
      clearTimeout(msgTimer)
      clearTimeout(timerStart)
      clearTimeout(logoutTimer)
      if (countdownInt) clearInterval(countdownInt)
      toast.dismiss(WARN_ID)
    }
  }, [svc, handleLogout])

  // ── Password Reset Days — force a password change when expired ──────────────
  useEffect(() => {
    const others: any = (svc.appProperties as any)?.others
    const days = Number(others?.passwordResetDays) || 0
    if (days <= 0) return
    const changed = (svc.variables as any)?.pwdchgdt
    if (!changed) return
    const changedDate = new Date(changed)
    if (isNaN(changedDate.getTime())) return
    const elapsed = Math.floor((Date.now() - changedDate.getTime()) / 86_400_000)
    if (elapsed >= days) {
      toast.error('Your password has expired. Please set a new password.', { position: 'top-center' })
      setPwdForced(true)
      setChangePwdOpen(true)
    }
  }, [svc])

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem('css_sidebar_width')
    return saved ? Number(saved) : 260
  })
  const isResizing = useRef(false)

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    const startX = e.clientX
    const startW = sidebarWidth
    const onMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      const newW = Math.min(400, Math.max(160, startW + ev.clientX - startX))
      setSidebarWidth(newW)
    }
    const onUp = () => {
      isResizing.current = false
      setSidebarWidth(w => { localStorage.setItem('css_sidebar_width', String(w)); return w })
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }
  // const activeTab = tabs.find(t => t.id === activeTabId) ?? null

  return (
    <div style={{
      height: '100dvh', display: 'flex', flexDirection: 'column',
      fontFamily: 'Outfit, sans-serif', overflow: 'hidden', background: '#f3f4f6'
    }}>

      {/* ══ Topbar ══════════════════════════════════════════════════════════ */}
      <div style={{
        height: 50, flexShrink: 0, display: 'flex', alignItems: 'center',
        background: primary, position: 'sticky', top: 0, zIndex: 100,
        boxShadow: '0 2px 8px rgba(0,0,0,.18)'
      }}>

        {/* Logo + App name */}
        <div className="css-app-logo" style={{ display: 'flex', alignItems: 'center', height: '100%', flexShrink: 0 }}>
          <div style={{
            width: 54, height: '100%', display: 'flex', alignItems: 'center',
            justifyContent: 'center', padding: '0 10px',
            borderRight: '1px solid rgba(255,255,255,.2)'
          }}>
            <div style={{
              background: '#fff', borderRadius: 8, width: 36, height: 36,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
            }}>
              <CSSLogo size={28} />
            </div>
          </div>
          {/* NexGen brand (white on the theme-coloured bar); the application name is shown on the right */}
          <span className="css-app-name" title={app ? `NexGen · ${app}` : 'NexGen'} style={{
            color: '#fff', padding: '0 14px', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', height: '100%'
          }}>
            {/* optical centring: the g's tail hangs below the line, so lift the mark a little */}
            <span style={{ display: 'inline-flex', transform: 'translateY(-3.5px)' }}><NexGenWord color="#fff" size={21} /></span>
          </span>
        </div>

        {/* Divider + Hamburger */}
        <div className="css-topbar-divider" style={{ width: 1, height: 28, background: 'rgba(255,255,255,.3)', flexShrink: 0 }} />
        <button onClick={() => setSidebarOpen(o => !o)}
          style={{
            background: 'none', border: 'none', cursor: 'pointer', color: '#fff',
            padding: '0 14px', height: '100%', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontSize: 20, flexShrink: 0
          }}>
          ☰
        </button>

        {/* Centre title */}
        <span className="css-centre-title" style={{
          color: '#fff', fontSize: 13, fontWeight: 700,
          letterSpacing: '0.08em', textTransform: 'uppercase',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          flex: 1, padding: '0 8px'
        }}>
          {appTitle}
        </span>

        {/* Search — hidden on mobile */}
        <div style={{ position: 'relative', flexShrink: 0, marginRight: 10 }}
          className="css-search-wrap">
          <input
            value={searchText}
            placeholder="search..."
            onChange={e => {
              const q = e.target.value
              setSearchText(q)
              if (q.trim()) {
                const results = (svc.rawMenu || []).filter((r: any) =>
                  r.visible === 'T' && r.pagetype !== 'head' &&
                  String(r.caption ?? '').toUpperCase().includes(q.toUpperCase())
                )
                setSearchResults(results)
                setSearchHi(0)
                setSearchOpen(true)
              } else {
                setSearchResults([]); setSearchOpen(false)
              }
            }}
            onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
            onKeyDown={e => {
              const n = searchResults.length
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!n) return
                e.preventDefault()
                if (!searchOpen) { setSearchOpen(true); return }
                const next = (searchHi + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
                setSearchHi(next)
                searchListRef.current?.querySelector<HTMLElement>(`[data-si="${next}"]`)?.scrollIntoView({ block: 'nearest' })
              } else if (e.key === 'Enter') {
                const item = searchOpen ? searchResults[searchHi] : undefined
                if (!item) return
                e.preventDefault()
                setSearchText(''); setSearchOpen(false)
                handleSelectMenu(item as MenuItem)
              } else if (e.key === 'Escape') {
                setSearchOpen(false)
              }
            }}
            style={{
              width: 200, padding: '5px 32px 5px 10px',
              border: '1px solid rgba(255,255,255,.3)', borderRadius: 4,
              background: 'rgba(255,255,255,.15)', color: '#fff',
              fontSize: 12, outline: 'none', fontFamily: 'Outfit, sans-serif'
            }}
          />
          <span style={{
            position: 'absolute', right: 8, top: '50%',
            transform: 'translateY(-50%)', color: 'rgba(255,255,255,.6)',
            fontSize: 13, pointerEvents: 'none'
          }}>🔍</span>

          {searchOpen && searchResults.length > 0 && (
            <div ref={searchListRef} role="listbox" style={{
              position: 'absolute', top: '110%', right: 0, width: 300,
              background: '#fff', borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,.18)',
              border: '1px solid #e5e7eb', zIndex: 200, maxHeight: 300, overflowY: 'auto'
            }}>
              {searchResults.map((item: any, si: number) => (
                <div key={item.name} data-si={si} role="option" aria-selected={si === searchHi}
                  onMouseDown={() => {
                    setSearchText(''); setSearchOpen(false)
                    handleSelectMenu(item as MenuItem)
                  }}
                  style={{
                    padding: '9px 14px', cursor: 'pointer', fontSize: 13,
                    color: '#374151', borderBottom: '1px solid #f3f4f6',
                    display: 'flex', alignItems: 'center', gap: 8,
                    background: si === searchHi ? (primary + '14') : '#fff',
                    boxShadow: si === searchHi ? `inset 3px 0 0 ${primary}` : 'none',
                  }}
                  onMouseEnter={() => setSearchHi(si)}
                >
                  <span style={{ color: primary + 'bb', flexShrink: 0 }}>
                    <PageIcon pagetype={item.pagetype ?? 'Screen'} />
                  </span>
                  <span style={{ flex: 1 }}>{item.caption}</span>
                  <span style={{ fontSize: 10, color: '#d1d5db', textTransform: 'uppercase' }}>
                    {item.pagetype}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Chat Button — only when plugin installed AND chat enabled */}

        {chatEnabled && <button onClick={() => { setChatOpen(o => !o); setChatUnread(0) }} title="Chat"
          style={{ background: chatOpen ? 'rgba(255,255,255,.15)' : 'none',
            border:'none', cursor:'pointer', color:'#fff',
            padding:'0 14px', height:'100%',
            display:'flex', alignItems:'center', justifyContent:'center', position:'relative',
            borderLeft:'1px solid rgba(255,255,255,.15)' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
          {chatUnread > 0 && (
            <span style={{ position:'absolute', top:8, right:6, minWidth:16, height:16,
              borderRadius:8, background:'#ef4444', color:'#fff', padding:'0 4px',
              fontSize:10, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center' }}>
              {chatUnread > 9 ? '9+' : chatUnread}
            </span>
          )}
        </button>}

        {/* Notification Bell — only when notifications enabled in app settings */}
        {!isQRLogin && (svc.appProperties as any)?.others?.notifications !== false && <div style={{ position: 'relative', height: '100%', display: 'flex', alignItems: 'center' }}>
            <button onClick={() => setNotifOpen(o => !o)} title="Notifications"
              style={{ background: 'none', border: 'none', cursor: 'pointer',
                color: '#fff', padding: '0 14px', height: '100%',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                borderLeft: '1px solid rgba(255,255,255,.15)', position: 'relative' }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
              </svg>
              {notifications.length > 0 && (
                <span style={{ position: 'absolute', top: 8, right: 6, minWidth: 16, height: 16,
                  borderRadius: 8, background: '#ef4444', color: '#fff', padding: '0 4px',
                  fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {notifications.length > 9 ? '9+' : notifications.length}
                </span>
              )}
            </button>

            {/* Notification dropdown */}
            {notifOpen && (
              <>
                {/* Backdrop — tap outside to close */}
                <div onClick={() => setNotifOpen(false)}
                  style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'rgba(0,0,0,.2)' }} />
                <div style={{ position: 'fixed', top: 56, right: 0, left: 0,
                  width: '100%', maxWidth: 400, marginLeft: 'auto',
                  background: '#fff', borderRadius: '0 0 12px 12px',
                  boxShadow: '0 12px 40px rgba(0,0,0,.18)', zIndex: 300, overflow: 'hidden',
                  border: '1px solid #e5e7eb' }}>

                {/* Header */}
                <div style={{ padding: '14px 18px 12px', borderBottom: '1px solid #f0f0f0',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  background: '#fff' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={primary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                    </svg>
                    <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>Notifications</span>
                    {notifications.length > 0 && (
                      <span style={{ background: primary, color: '#fff', borderRadius: 10,
                        padding: '1px 7px', fontSize: 11, fontWeight: 700 }}>
                        {notifications.length}
                      </span>
                    )}
                  </div>
                  <button onClick={() => setNotifOpen(false)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer',
                      color: '#9ca3af', fontSize: 20, lineHeight: 1, padding: '0 2px' }}>×</button>
                </div>
                {notifications.length > 0 && (
                  <div style={{ padding: '6px 12px 2px', display: 'flex', justifyContent: 'flex-end' }}>
                    <button onClick={async () => {
                      await Promise.all(notifications.map(n => svc.markNotificationRead(n.id || n.notification_id)))
                      setNotifications([])
                    }} style={{ fontSize: 11, fontWeight: 600, color: primary,
                      background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
                      ✓ Mark all as read
                    </button>
                  </div>
                )}

                {/* Body */}
                {notifications.length === 0 ? (
                  <div style={{ padding: '32px 20px', textAlign: 'center' }}>
                    <div style={{ fontSize: 32, marginBottom: 8 }}>🔔</div>
                    <div style={{ color: '#9ca3af', fontSize: 13 }}>No new notifications</div>
                  </div>
                ) : (
                  <div style={{ maxHeight: 420, overflowY: 'auto', padding: '10px 12px',
                    display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {notifications.map((n: any, i: number) => {
                      const typeColor = n.type === 'error' ? '#ef4444'
                        : n.type === 'warning' ? '#f59e0b'
                        : n.type === 'success' ? '#22c55e'
                        : primary
                      const typeBg = n.type === 'error' ? '#fef2f2'
                        : n.type === 'warning' ? '#fffbeb'
                        : n.type === 'success' ? '#f0fdf4'
                        : `${primary}0d`
                      return (
                        <div key={n.id || i} style={{
                          background: '#fff', borderRadius: 10, padding: '12px 14px',
                          border: `1px solid #e5e7eb`,
                          borderLeft: `4px solid ${typeColor}`,
                          boxShadow: '0 1px 4px rgba(0,0,0,.06)',
                        }}>
                          {/* Type badge + title */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                            <span style={{ background: typeBg, color: typeColor,
                              fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                              textTransform: 'uppercase', letterSpacing: '.04em' }}>
                              {n.type || 'info'}
                            </span>
                            {n.priority && n.priority !== 'medium' && (
                              <span style={{ fontSize: 10, color: '#9ca3af' }}>
                                {n.priority === 'high' ? '🔴' : '⚪'} {n.priority}
                              </span>
                            )}
                          </div>
                          <div style={{ fontWeight: 600, fontSize: 13, color: '#111', marginBottom: 4, lineHeight: 1.4 }}>
                            {n.title}
                          </div>
                          <div style={{ fontSize: 12, color: '#6b7280', lineHeight: 1.6 }}>
                            {n.message}
                          </div>
                          {/* Image */}
                          {n.imgpath && (
                            <img src={n.imgpath} alt="" style={{ width: '100%', borderRadius: 6, marginTop: 8, maxHeight: 120, objectFit: 'cover' }} />
                          )}
                          {/* Link / Report / URL */}
                          {(n.linktype || n.url || n.link) && (
                            <button
                              onClick={async () => {
                                setNotifOpen(false)
                                const lt = (n.linktype || '').toLowerCase()
                                if (lt === 'chat') {
                                  setChatOpen(true); setChatUnread(0)
                                  // Mark read
                                  await svc.markNotificationRead(n.id || n.notification_id)
                                  setNotifications(prev => prev.filter((_, idx) => idx !== i))
                                } else if (lt === 'report') {
                                  const params = n.linkvalue ? { _notifParam: n.linkvalue } : {}
                                  // Force reload even if tab already open
                                  const existing = tabs.find(t => t.pageName === n.link)
                                  if (existing) {
                                    setTabs(prev => prev.map(t =>
                                      t.id === existing.id
                                        ? { ...t, linkParams: params, loadKey: `notif_${Date.now()}` }
                                        : t
                                    ))
                                    setActiveTabId(existing.id)
                                  } else {
                                    openPageTab('report', n.link, params, false, false)
                                  }
                                } else if (lt === 'screen' || lt === 'form' || lt === 'page') {
                                  let params: Record<string,any> = {}
                                  let lcate: string | undefined
                                  if (n.linkvalue) {
                                    try {
                                      const parsed = JSON.parse(n.linkvalue)
                                      if (parsed?.recid) {
                                        params = { _recid: parsed.recid }
                                        lcate  = 'load'
                                      } else {
                                        params = parsed
                                        lcate  = 'open'
                                      }
                                    } catch {
                                      params = {}
                                    }
                                  }
                                  openPageTab('screen', n.link || n.linkvalue, params, false, false, lcate)
                                } else if (n.url || n.link) {
                                  window.open(n.url || n.link, '_blank', 'noopener,noreferrer')
                                }
                              }}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4,
                                marginTop: 8, fontSize: 11, fontWeight: 600,
                                color: typeColor, background: typeBg,
                                border: `1px solid ${typeColor}40`, borderRadius: 5,
                                padding: '3px 10px', cursor: 'pointer' }}>
                              {(n.linktype || '').toLowerCase() === 'report' ? '📊' :
                               (n.linktype || '').toLowerCase() === 'screen' ? '📋' :
                               (n.linktype || '').toLowerCase() === 'chat'   ? '💬' : '🔗'}
                              &nbsp;{n.linktype || 'View'}
                            </button>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                            {n.created_date ? (
                              <div style={{ fontSize: 11, color: '#d1d5db' }}>
                                {new Date(n.created_date).toLocaleString()}
                              </div>
                            ) : <div />}
                            <button
                              onClick={async () => {
                                await svc.markNotificationRead(n.id || n.notification_id)
                                setNotifications(prev => prev.filter((_, idx) => idx !== i))
                              }}
                              style={{ fontSize: 11, fontWeight: 600, color: typeColor,
                                background: typeBg, border: `1px solid ${typeColor}40`,
                                borderRadius: 5, padding: '3px 10px', cursor: 'pointer' }}>
                              ✓ Mark Read
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              </>
            )}
          </div>}

        {/* AI Agent button — shown only when aiAgent:true in app security settings AND user has Build Access */}
        {(svc.appProperties as any)?.others?.aiAgent === true && (user as any)?.build === 'T' && (
        <button
          onClick={() => {
            const existing = tabs.find(t => t.pageName === '__ai_agent__')
            if (existing) { setActiveTabId(existing.id); return }
            const tabId = `tab_${Date.now()}`
            setTabs(prev => [...prev, {
              id: tabId, pageName: '__ai_agent__', caption: '🤖 AI Agent',
              pagetype: 'Screen', page: { _aiAgent: true }, loading: false,
            }])
            setActiveTabId(tabId)
          }}
          title="AI Agent — Generate Forms & Reports"
          style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: '#fff', padding: '0 14px', height: '100%',
            display: 'flex', alignItems: 'center', gap: 6,
            fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
            borderLeft: '1px solid rgba(255,255,255,.15)',
            transition: 'background .15s', flexShrink: 0,
          }}
          onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,.1)'}
          onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
        >
          🤖 <span style={{ fontSize: 12 }}>AI Agent</span>
        </button>
        )}

        {/* Avatar + username */}
        <div ref={avatarRef} style={{
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '0 14px', height: '100%', flexShrink: 0,
          borderLeft: '1px solid rgba(255,255,255,.15)', cursor: 'pointer',
          background: userMenuOpen ? 'rgba(255,255,255,.1)' : 'transparent',
          transition: 'background .15s',
        }}
          onClick={() => setUserMenuOpen(o => !o)} title="Account"
          onMouseEnter={e => { if (!userMenuOpen) e.currentTarget.style.background = 'rgba(255,255,255,.1)' }}
          onMouseLeave={e => { if (!userMenuOpen) e.currentTarget.style.background = 'transparent' }}
        >
          <div style={{
            width: 28, height: 28, borderRadius: '50%',
            background: 'rgba(255,255,255,.3)', border: '2px solid rgba(255,255,255,.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 12, fontWeight: 700, color: '#fff', flexShrink: 0
          }}>
            {(user?.username?.[0] || '?').toUpperCase()}
          </div>
          {!isMobile && (
            <span style={{ fontSize: 12, color: '#fff', fontWeight: 500 }}>
              {user?.username}
            </span>
          )}
        </div>
      </div>

      {/* ══ Body ════════════════════════════════════════════════════════════ */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}>

        {/* Mobile backdrop — closes sidebar when tapping outside */}
        {sidebarOpen && (
          <div
            className="css-mobile-backdrop"
            onClick={() => setSidebarOpen(false)}
            style={{
              display: 'none', // shown via CSS on mobile
              position: 'fixed', inset: 0, background: 'rgba(0,0,0,.4)',
              zIndex: 49,
            }}
          />
        )}

        {/* ── Sidebar ── */}
        <div className={`css-sidebar${sidebarOpen ? '' : ' css-sidebar-closed'}`} style={{
          width: sidebarOpen ? sidebarWidth : 0, flexShrink: 0,
          overflow: 'hidden', background: '#fff', borderRight: 'none',
          display: 'flex', flexDirection: 'column', transition: isResizing.current ? 'none' : 'width .2s ease',
          boxShadow: sidebarOpen ? '2px 0 8px rgba(0,0,0,.06)' : 'none',
          position: 'relative'
        }}>
          <div style={{
            width: sidebarWidth, flex: 1, display: 'flex',
            flexDirection: 'column', overflow: 'hidden'
          }}>

            {/* Menu */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '6px 0' }}>
              <FavContext.Provider value={{ favs, toggleFav }}>
              {menuLoading ? (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  gap: 8, padding: '24px 16px', color: '#9ca3af', fontSize: 13
                }}>
                  <div style={{
                    width: 16, height: 16, border: '2px solid #e5e7eb',
                    borderTopColor: primary, borderRadius: '50%',
                    animation: 'csspin .7s linear infinite'
                  }} />
                  Loading menu...
                </div>
              ) : menu.length === 0 ? (
                <div style={{ padding: '16px 18px', fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>
                  No pages available
                </div>
              ) : (
                <>
                  {favItems.length > 0 && (
                    <div style={{ marginBottom: 4, paddingBottom: 6, borderBottom: '1px solid #f0f0f0' }}>
                      <div onClick={toggleFavsOpen}
                        style={{ padding: '6px 16px 4px', fontSize: 10, fontWeight: 700, letterSpacing: '.06em', color: '#9ca3af', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' }}
                        title={favsOpen ? 'Collapse' : 'Expand'}>
                        <span style={{ fontSize: 9, transition: 'transform .15s', transform: favsOpen ? 'rotate(90deg)' : 'rotate(0)', display: 'inline-block' }}>▶</span>
                        <StarIcon filled color={primary} /> Favourites
                        <span style={{ marginLeft: 'auto', fontWeight: 600 }}>{favItems.length}</span>
                      </div>
                      {favsOpen && favItems.map(it => (
                        <div key={`fav-${favKey(it)}`}
                          onClick={() => { handleSelectMenu(it); if (window.innerWidth <= 900) setSidebarOpen(false) }}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px', cursor: 'pointer', fontSize: 13, color: '#374151' }}
                          onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f3f4f6'}
                          onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                          <span style={{ color: primary + 'bb', flexShrink: 0 }}><PageIcon pagetype={it.pagetype} /></span>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.caption || it.name}</span>
                          <span role="button" title="Remove from favourites"
                            onClick={e => { e.stopPropagation(); toggleFav(favKey(it)) }}
                            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', padding: '0 2px' }}>
                            <StarIcon filled color={primary} />
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <MenuRoot menu={menu} activePageName={activePageName}
                    onSelect={it => {
                      handleSelectMenu(it)
                      if (window.innerWidth <= 900) setSidebarOpen(false)
                    }}
                    primary={primary} />
                </>
              )}
              </FavContext.Provider>
            </div>

            {/* Privacy Notice Panel */}
            <PrivacyNoticePanel
              open={privacyOpen}
              onClose={() => setPrivacyOpen(false)}
              primary={primary}
            />

            {/* Sidebar footer */}
            <div style={{
              padding: '8px 14px', borderTop: '1px solid #f0f0f0',
              fontSize: 10, color: '#9ca3af',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            }}>
              <button onClick={() => setPrivacyOpen(true)}
                style={{ background: 'none', border: 'none', cursor: 'pointer',
                  fontSize: 10, color: '#9ca3af', padding: 0, textDecoration: 'underline' }}
                title="Privacy Notice — DPDP Act 2023">
                🔏 Privacy
              </button>
              <span style={{ color: secondary, flex: 1, textAlign: 'right' }}>
                Champion Soft Solutions
              </span>
              {/* Change app parameters — only visible when the app actually has any */}
              {(svc.appProperties?.parameters ?? []).length > 0 && (
                <button
                  type="button"
                  onClick={() => setParamConfirm(true)}
                  title="Change application parameters"
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: 24, height: 24, padding: 0, marginLeft: 4,
                    border: '1px solid transparent', borderRadius: 5,
                    background: 'transparent', color: '#6b7280',
                    cursor: 'pointer', flexShrink: 0,
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.background = '#f3f4f6'
                    e.currentTarget.style.color = primary
                    e.currentTarget.style.borderColor = '#e5e7eb'
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.background = 'transparent'
                    e.currentTarget.style.color = '#6b7280'
                    e.currentTarget.style.borderColor = 'transparent'
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          {/* Resize handle */}
          {sidebarOpen && (
            <div onMouseDown={startResize} style={{
              position:'absolute', top:0, right:0, width:4, height:'100%',
              cursor:'col-resize', zIndex:10,
              background:'transparent',
            }}
            onMouseEnter={(e:any)=>e.currentTarget.style.background='#e5e7eb'}
            onMouseLeave={(e:any)=>e.currentTarget.style.background='transparent'}
            />
          )}
        </div>

        {/* ── Content: tab bar + active tab ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'auto', WebkitOverflowScrolling: 'touch' } as React.CSSProperties}>

          {locked ? (
            <SessionClosedScreen />
          ) : (
          <>
          {/* Tab bar */}
          <TabBar
            tabs={tabs}
            activeId={activeTabId}
            onSelect={handleSelectTab}
            onClose={handleCloseTab}
            primary={primary}
          />

          {/* Tab content — render ALL tabs, show only active (preserves state) */}
          <div style={{ flex: 1, overflow: 'hidden', position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, height: 0 }}>
            {tabs.length === 0 ? (
              <EmptyState />
            ) : tabs.map(tab => (
              <div key={tab.id} style={{
                position: tab.id === activeTabId ? 'relative' : 'absolute',
                inset: tab.id === activeTabId ? undefined : 0,
                flex: tab.id === activeTabId ? 1 : undefined,
                height: tab.id === activeTabId ? '100%' : undefined,
                display: tab.id === activeTabId ? 'flex' : 'none',
                flexDirection: 'column',
                overflow: 'auto',
                background: '#fff',
                minHeight: 0,
                WebkitOverflowScrolling: 'touch',
              } as React.CSSProperties}>
                <TabContentMemo
                  key={tab.id}
                  tab={tab}
                  onOpenTab={openPageTab}
                  onCaptionChange={caption => setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, caption } : t))}
                />
              </div>
            ))}
          </div>
          </>
          )}

        </div>
      </div>

      {/* ── Parameter Modal ── */}
      <AppParameterModal
        open={paramOpen}
        parameters={parameters}
        autoConfirm={paramAuto}
        onOk={handleParamOk}
        onLogout={handleLogout}
      />

      {/* ── Built-in calculator (Alt+Shift+C; Alt+C where there is no Windows Calculator) ── */}
      {calcOpen && <Calculator primary={primaryRef.current || '#0d5eaa'} onClose={() => setCalcOpen(false)} />}

      {/* ── Switch Application: pick another application ── */}
      {switchOpen && (
        <div role="dialog" aria-modal="true" aria-label="Switch Application" onClick={() => setSwitchOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ width: 'min(420px, 100%)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: 12, boxShadow: '0 24px 60px rgba(0,0,0,.3)', overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px 8px', display: 'flex', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: '#111827', flex: 1 }}>Switch Application</div>
              <button onClick={() => setSwitchOpen(false)} aria-label="Close" style={{ border: 'none', background: 'none', fontSize: 18, cursor: 'pointer', color: '#6b7280' }}>✕</button>
            </div>
            {switchTarget && switchMfa ? (
              <div className="css-mfa-card" style={{ padding: '4px 16px 16px', ['--bg3' as any]: '#f3f4f6', ['--blue' as any]: primaryRef.current || '#0d5eaa', ['--border' as any]: '#e5e7eb',
                ['--font' as any]: 'inherit', ['--mono' as any]: "'JetBrains Mono', Consolas, monospace", ['--text' as any]: '#111827', ['--text2' as any]: '#4b5563', ['--text3' as any]: '#9ca3af' }}>
                <style>{'.css-mfa-card, .css-mfa-card *{box-sizing:border-box}'}</style>
                <MfaStep challenge={switchMfa} cancelLabel="← Back"
                  onCancel={() => setSwitchMfa(null)}
                  onSuccess={(data: any) => { if (data?.token) void finishSwitch(switchTarget, data); else setSwitchErr('Sign-in failed') }} />
              </div>
            ) : switchTarget ? (
              <form onSubmit={e => { e.preventDefault(); void switchSignIn() }} style={{ padding: '4px 16px 16px', display: 'grid', gap: 10 }}>
                <div style={{ fontSize: 13, color: '#374151' }}>Sign in to <b>{switchTarget}</b> as <b>{switchUser}</b></div>
                <input type="password" autoFocus value={switchPwd} onChange={e => { setSwitchPwd(e.target.value); setSwitchErr(null) }} placeholder="Password" autoComplete="current-password"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', border: `1px solid ${switchErr ? '#ef4444' : '#d1d5db'}`, borderRadius: 8, fontSize: 14 }} />
                {switchErr && <div role="alert" style={{ fontSize: 12.5, color: '#b91c1c' }}>{switchErr}</div>}
                <div style={{ fontSize: 11.5, color: '#6b7280' }}>You stay signed in to <b>{app}</b> until this sign-in succeeds.</div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button type="button" onClick={() => { setSwitchTarget(null); setSwitchPwd(''); setSwitchErr(null) }} style={{ padding: '7px 14px', border: '1px solid #d1d5db', borderRadius: 8, background: '#fff', cursor: 'pointer' }}>← Back</button>
                  <button type="submit" disabled={!switchPwd || switchBusy} style={{ padding: '7px 16px', border: 'none', borderRadius: 8, background: primaryRef.current || '#0d5eaa', color: '#fff', fontWeight: 600, cursor: switchBusy ? 'wait' : 'pointer', opacity: !switchPwd ? .6 : 1 }}>{switchBusy ? 'Signing in…' : 'Sign in'}</button>
                </div>
              </form>
            ) : (<>
            <div style={{ padding: '0 16px 8px', fontSize: 12, color: '#6b7280' }}>
              Choose an application — you sign in to it here, without leaving <b>{app}</b> until it succeeds.</div>
            {(switchApps?.length ?? 0) > 8 && (
              <div style={{ padding: '0 16px 8px' }}>
                <input autoFocus value={switchQ} onChange={e => setSwitchQ(e.target.value)} placeholder="Search application…"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 7, fontSize: 13 }} />
              </div>
            )}
            <div style={{ overflowY: 'auto', padding: '0 8px 10px' }}>
              {switchApps === null ? <div style={{ padding: 12, fontSize: 13, color: '#6b7280' }}>Loading…</div>
                : switchApps.filter(a => !switchQ.trim() || a.lable.toLowerCase().includes(switchQ.trim().toLowerCase())).map(a => {
                  const current = String(a.lable).toLowerCase() === String(app ?? '').toLowerCase()
                  return (
                    <button key={a.lable} disabled={current} onClick={() => { setSwitchTarget(a.lable); setSwitchPwd(''); setSwitchErr(null) }}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '9px 10px', border: 'none', borderRadius: 8,
                        background: current ? '#f3f4f6' : 'transparent', cursor: current ? 'default' : 'pointer', fontSize: 13.5, color: '#111827' }}
                      onMouseEnter={e => { if (!current) e.currentTarget.style.background = '#eef2ff' }}
                      onMouseLeave={e => { if (!current) e.currentTarget.style.background = 'transparent' }}>
                      <span style={{ width: 28, height: 28, borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 12,
                        background: current ? '#e5e7eb' : (primaryRef.current || '#0d5eaa'), color: current ? '#6b7280' : '#fff' }}>{a.lable.slice(0, 2).toUpperCase()}</span>
                      <span style={{ flex: 1 }}>{a.lable}</span>
                      {current && <span style={{ fontSize: 11, color: '#6b7280' }}>current</span>}
                    </button>
                  )
                })}
              {switchApps !== null && switchApps.length === 0 && <div style={{ padding: 12, fontSize: 13, color: '#6b7280' }}>No applications found.</div>}
            </div>
            </>)}
          </div>
        </div>
      )}

      {/* ── Developer Mode: css-dev two-factor step ── */}
      {devMfa && (
        <div role="dialog" aria-modal="true" aria-label="Developer Mode — two-factor authentication"
          style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <style>{'.css-mfa-card, .css-mfa-card *{box-sizing:border-box}'}</style>
          <div className="css-mfa-card" style={{
            width: 'min(420px, 100%)', maxHeight: '92vh', overflowY: 'auto', background: '#fff', borderRadius: 14, padding: '22px 22px 18px',
            boxShadow: '0 24px 60px rgba(0,0,0,.35)', color: '#111827',
            ['--bg3' as any]: '#f3f4f6', ['--blue' as any]: primaryRef.current || '#0d5eaa', ['--border' as any]: '#e5e7eb',
            ['--font' as any]: 'inherit', ['--mono' as any]: "'JetBrains Mono', Consolas, monospace",
            ['--text' as any]: '#111827', ['--text2' as any]: '#4b5563', ['--text3' as any]: '#9ca3af',
          }}>
            <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 10 }}>Developer Mode (css-dev) — verify to continue</div>
            <MfaStep
              challenge={devMfa}
              allowBackup
              cancelLabel="Cancel"
              onCancel={() => setDevMfa(null)}
              onSuccess={(data: any) => {
                setDevMfa(null)
                if (data?.handoffCode) openDevTab(data)
                else toast.error('Developer Mode could not be started')
              }}
            />
          </div>
        </div>
      )}

      {/* ── User menu (avatar dropdown) ── */}
      <UserMenu
        open={userMenuOpen}
        anchor={avatarRef.current}
        username={user?.username}
        userrole={(user as any)?.userrole}
        version={(svc.appProperties as any)?.version || '3.1'}
        primary={primary}
        showLogoutSession={(() => {
          const u = String((svc.variables as any)?.usersessionlogin ?? '').trim().toLowerCase()
          return u !== '' && u !== 'no' && svc.sessionStatus?.() === 'Open'
        })()}
        onLogoutSession={() => openPageTab('screen', 'slogou', {}, false, false)}
        onChangePassword={() => setChangePwdOpen(true)}
        onDeveloperMode={String(svc.variables?.build ?? '').toUpperCase() === 'T' ? startDeveloperMode : undefined}
        onSwitchApp={openSwitchApp}
        onLogout={() => setLogoutConfirm(true)}
        onClose={() => setUserMenuOpen(false)}
          onThemeChange={(color: string) => {
            const tKey = app ? `css_theme_${app}` : 'css_theme_primary'
            localStorage.setItem(tKey, color)
            ;(window as any).__cssAppPrimary = color
            primaryRef.current = color
            document.documentElement.style.setProperty('--css-primary', color)
            window.dispatchEvent(new StorageEvent('storage', { key: tKey, newValue: color }))
            setUserMenuOpen(false)
            setThemeKey(k => k + 1)
          }}
          app={app ?? ''}
          currentTheme={primary}
      />

      {/* ── Logout confirmation ── */}
      <ConfirmDialog
        open={logoutConfirm}
        title="Logout"
        message="Are you sure you want to logout?"
        confirmLabel="Logout"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => { setLogoutConfirm(false); handleLogout() }}
        onCancel={() => setLogoutConfirm(false)}
      />

      {/* ── Change application parameters confirmation ── */}
      <ConfirmDialog
        open={paramConfirm}
        title="Change Application Parameters"
        message="Changing parameters will reset all open forms to a fresh state. Any unsaved changes in open tabs will be lost. Continue?"
        confirmLabel="Continue"
        cancelLabel="Cancel"
        variant="primary"
        onConfirm={() => {
          setParamConfirm(false)
          // Surface the same modal the app shows on first load — but always as a
          // real window (the user explicitly chose to change parameters).
          setParameters(svc.appProperties?.parameters ?? [])
          setParamAuto(false)
          setParamOpen(true)
        }}
        onCancel={() => setParamConfirm(false)}
      />

      {/* ── Change password ── */}
      {/* On successful change we log the user out so they re-authenticate
          with the new password. Standard security pattern — prevents stale
          sessions from continuing under the old credential. */}
      <ChangePasswordDialog
        open={changePwdOpen}
        onClose={() => { if (pwdForced) { handleLogout() } else { setChangePwdOpen(false) } }}
        onSuccess={handleLogout}
        primary={primary}
      />

      {/* ── Popup opened from action scripts: openReport/openScreen(..., {popUp:true}) ── */}
      {scriptPopup && (
        <PopupDialog
          title={scriptPopup.page?.rcaption || scriptPopup.page?.caption || scriptPopup.page?.name || ''}
          onClose={() => setScriptPopup(null)}
          isReport={scriptPopup.ltype === 'report'}
          initialWidth={scriptPopup.popupWidth}
          initialHeight={scriptPopup.popupHeight}>
          {scriptPopup.ltype === 'report'
            ? <ReportViewer
                report={{ ...scriptPopup.page, paramData: (scriptPopup.page?.paramData ?? []).map((p: any) => ({ ...p, paramDefaultValue: scriptPopup.params?.[p.paramName] ?? p.paramDefaultValue })) }}
                feedParams={scriptPopup.params && Object.keys(scriptPopup.params).length ? scriptPopup.params : undefined}
                feedSignal={scriptPopup.params && Object.keys(scriptPopup.params).length ? 1 : undefined}
                autoRun={!!(scriptPopup.params && Object.keys(scriptPopup.params).length)}
              />
            : <FormPreview
                page={scriptPopup.page}
                hideToolbarSave
                openRecId={(scriptPopup.params?._recid ?? scriptPopup.params?.recid) || undefined}
                initialValues={!(scriptPopup.params?._recid ?? scriptPopup.params?.recid) ? scriptPopup.params : undefined}
                onSaveClose={() => setScriptPopup(null)}
              />
          }
        </PopupDialog>
      )}

      <style>{`
        @keyframes csspin { to { transform: rotate(360deg); } }
        ::-webkit-scrollbar { height: 4px; width: 4px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #d1d5db; border-radius: 2px; }
        @media (max-width: 900px) {
          .css-search-wrap { display: none !important; }
          .css-app-name { display: none !important; }
          .css-centre-title { font-size: 12px !important; }
          .css-sidebar {
            position: fixed !important;
            top: 50px !important;
            left: 0 !important;
            bottom: 0 !important;
            z-index: 50 !important;
            width: 280px !important;
            transition: transform .2s ease !important;
          }
          .css-sidebar-closed {
            transform: translateX(-100%) !important;
            box-shadow: none !important;
          }
          .css-mobile-backdrop { display: block !important; top: 50px !important; }
        }
        @media (max-width: 480px) {
          .css-app-logo { display: none !important; }
          .css-topbar-divider { display: none !important; }
        }
      `}</style>

      {/* ── Draft Record Confirm Dialog ──────────────────────────────────────── */}
      {draftConfirm && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: '24px 28px',
            maxWidth: 360, width: '90%',
            boxShadow: '0 24px 64px rgba(0,0,0,0.28)',
            fontFamily: 'Outfit, sans-serif',
          }}>
            <div style={{ fontSize: 22, marginBottom: 8 }}>📋</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#111', marginBottom: 6 }}>
              Draft Record Found
            </div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20, lineHeight: 1.5 }}>
              A draft was saved for this form.<br />
              Do you want to load the draft record?
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={draftConfirm.onYes} style={{
                flex: 1, padding: '9px 0', borderRadius: 8, border: 'none',
                background: primary, color: '#fff', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}>
                ✓ Yes, Load Draft
              </button>
              <button onClick={draftConfirm.onNo} style={{
                flex: 1, padding: '9px 0', borderRadius: 8,
                border: '1px solid #e5e7eb',
                background: '#fff', color: '#374151', fontSize: 13,
                fontWeight: 600, cursor: 'pointer',
              }}>
                ✕ No, New Form
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Unsaved Changes Guard Dialog ────────────────────────────────────── */}
      {unsavedGuard && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: '24px 28px',
            maxWidth: 380, width: '90%',
            boxShadow: '0 24px 64px rgba(0,0,0,0.28)',
            fontFamily: 'Outfit, sans-serif',
          }}>
            <div style={{ fontSize: 22, marginBottom: 8 }}>⚠️</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#111', marginBottom: 6 }}>
              Unsaved Changes
            </div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20, lineHeight: 1.5 }}>
              {unsavedGuard.message}<br />
              Do you want to save a draft or discard changes?
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {unsavedGuard.showDraft !== false && <button onClick={unsavedGuard.onDraft} style={{
                padding: '9px 0', borderRadius: 8, border: 'none',
                background: primary, color: '#fff', fontSize: 13,
                fontWeight: 600, cursor: 'pointer', width: '100%',
              }}>
                💾 Save Draft
              </button>}
              <button onClick={unsavedGuard.onClear} style={{
                padding: '9px 0', borderRadius: 8,
                border: '1px solid #e5e7eb',
                background: '#fff', color: '#374151', fontSize: 13,
                fontWeight: 600, cursor: 'pointer', width: '100%',
              }}>
                🗑 Discard Changes
              </button>
              <button onClick={unsavedGuard.onCancel} style={{
                padding: '9px 0', borderRadius: 8,
                border: '1px solid #e5e7eb',
                background: '#f9fafb', color: '#6b7280', fontSize: 13,
                fontWeight: 500, cursor: 'pointer', width: '100%',
              }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Chat Panel — only when plugin installed AND chat enabled ─────────── */}
      {!isQRLogin && chatbotEnabled && <ChatbotPanel open={chatbotOpen} onClose={() => setChatbotOpen(false)} onOpen={() => setChatbotOpen(true)}
        app={app ?? ''} apiInstance={apiInstance} currentUser={user?.username ?? ''} primary={primary}
        appVars={svc.variables as Record<string,any>} />}
      {chatEnabled && <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} primary={primary}
        onRead={() => setChatUnread(0)} onlineUsers={chatOnline} />}


      {/* ── Mobile notification slide-up popup ──────────────────────────────── */}
      {notifPopup && (
        <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 9999,
          padding: '0 12px 24px', pointerEvents: 'none' }}>
          <div style={{ background: '#fff', borderRadius: 16, overflow: 'hidden',
            boxShadow: '0 -4px 32px rgba(0,0,0,.2)', pointerEvents: 'all',
            border: '1px solid #e5e7eb',
            borderLeft: `5px solid ${
              notifPopup.type === 'error' ? '#ef4444'
              : notifPopup.type === 'warning' ? '#f59e0b'
              : notifPopup.type === 'success' ? '#22c55e'
              : primary}`,
            animation: 'slideUp .3s ease' }}>
            <style>{`@keyframes slideUp { from { transform:translateY(100%); opacity:0 } to { transform:translateY(0); opacity:1 } }`}</style>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 16px 8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18 }}>🔔</span>
                <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>{notifPopup.title}</span>
              </div>
              <button onClick={() => setNotifPopup(null)}
                style={{ background: 'none', border: 'none', fontSize: 20,
                  color: '#9ca3af', cursor: 'pointer', padding: '0 4px' }}>×</button>
            </div>
            <div style={{ padding: '0 16px 12px', fontSize: 13, color: '#6b7280', lineHeight: 1.6 }}>
              {notifPopup.message}
            </div>
            {notifPopup.imgpath && (
              <img src={notifPopup.imgpath} alt="" style={{ width: '100%', maxHeight: 120, objectFit: 'cover' }} />
            )}
            <div style={{ display: 'flex', gap: 8, padding: '8px 16px 16px' }}>
              {(notifPopup.linktype || notifPopup.url || notifPopup.link) && (
                <button
                  onClick={async () => {
                    setNotifPopup(null)
                    const lt = (notifPopup.linktype || '').toLowerCase()
                    if (lt === 'chat') {
                      setChatOpen(true); setChatUnread(0)
                      await svc.markNotificationRead(notifPopup.id || notifPopup.notification_id)
                      setNotifications(prev => prev.filter(n => (n.id || n.notification_id) !== (notifPopup.id || notifPopup.notification_id)))
                    } else if (lt === 'report') {
                      const params = notifPopup.linkvalue ? { _notifParam: notifPopup.linkvalue } : {}
                      const existing = tabs.find((t: any) => t.pageName === notifPopup.link)
                      if (existing) {
                        setTabs((prev: any) => prev.map((t: any) =>
                          t.id === existing.id ? { ...t, linkParams: params, loadKey: `notif_${Date.now()}` } : t
                        ))
                        setActiveTabId(existing.id)
                      } else {
                        openPageTab('report', notifPopup.link, params, false, false)
                      }
                    } else if (lt === 'screen' || lt === 'form' || lt === 'page') {
                      let params: Record<string,any> = {}; let lcate: string | undefined
                      if (notifPopup.linkvalue) {
                        try {
                          const p = JSON.parse(notifPopup.linkvalue)
                          if (p?.recid) { params = { _recid: p.recid }; lcate = 'load' }
                          else { params = p; lcate = 'open' }
                        } catch { params = {} }
                      }
                      openPageTab('screen', notifPopup.link || notifPopup.linkvalue, params, false, false, lcate)
                    } else if (notifPopup.url || notifPopup.link) {
                      window.open(notifPopup.url || notifPopup.link, '_blank')
                    }
                  }}
                  style={{ flex: 1, padding: '10px', borderRadius: 8, fontWeight: 600,
                    fontSize: 13, cursor: 'pointer', border: 'none',
                    background: primary, color: '#fff' }}>
                  {(notifPopup.linktype || '').toLowerCase() === 'report' ? '📊' :
                   (notifPopup.linktype || '').toLowerCase() === 'screen' ? '📋' : '🔗'} {notifPopup.linktype || 'View'}
                </button>
              )}
              <button
                onClick={async () => {
                  await svc.markNotificationRead(notifPopup.id || notifPopup.notification_id)
                  setNotifications((prev: any[]) => prev.filter(n => (n.id || n.notification_id) !== (notifPopup.id || notifPopup.notification_id)))
                  setNotifPopup(null)
                }}
                style={{ flex: 1, padding: '10px', borderRadius: 8, fontWeight: 600,
                  fontSize: 13, cursor: 'pointer', background: '#f3f4f6',
                  color: '#374151', border: '1px solid #e5e7eb' }}>
                ✓ Mark Read
              </button>
              <button onClick={() => { setNotifPopup(null); setNotifOpen(true) }}
                style={{ padding: '10px 14px', borderRadius: 8, fontSize: 13,
                  cursor: 'pointer', background: '#f3f4f6',
                  color: '#374151', border: '1px solid #e5e7eb' }}>
                All ({notifications.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}