import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { getMenu, updateMenuBulk, createMenuItem, patchMenuItem, deleteMenuItem, getDashboards, getCViews } from '../../api'
import { MENU_ICON_GROUPS, MENU_ICON_PATHS, EMOJI_TO_ICON, iconLabel, MenuIconView } from './menuIcons'

// ── Types ─────────────────────────────────────────────────────────────────────

interface MenuItem {
  name: string
  caption: string
  visible: string       // 'T' | 'F'
  type: string          // 'h' (header/group) | 'p' (page)
  orientation?: string  // 'vertical' | null/undefined=horizontal
  parent: string | null
  pageord: number
  levelno: number
  pagetype: string | null
  pagecat: string | null
  pagedata: string | null
  url: string | null
  icon?: string | null   // menu icon — a named icon (see menuIcons) or any emoji / symbol
}

interface TreeNode extends MenuItem {
  children: TreeNode[]
  collapsed: boolean
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildTree(items: MenuItem[]): TreeNode[] {
  const map: Record<string, TreeNode> = {}
  items.forEach(item => {
    map[item.name] = { ...item, children: [], collapsed: item.type === 'h' }
  })
  const roots: TreeNode[] = []
  items.forEach(item => {
    if (item.parent && map[item.parent]) {
      map[item.parent].children.push(map[item.name])
    } else {
      roots.push(map[item.name])
    }
  })
  return roots
}

function flattenTree(nodes: TreeNode[], parentId: string | null = null, depth = 0): Array<TreeNode & { depth: number; parentId: string | null }> {
  const result: Array<TreeNode & { depth: number; parentId: string | null }> = []
  nodes.forEach(node => {
    result.push({ ...node, depth, parentId })
    if (!node.collapsed && node.children.length > 0) {
      result.push(...flattenTree(node.children, node.name, depth + 1))
    }
  })
  return result
}

function treeToFlat(nodes: TreeNode[], parentId: string | null = null, depth = 0): Array<MenuItem & { ordno: number; levelno: number }> {
  const result: Array<MenuItem & { ordno: number; levelno: number }> = []
  nodes.forEach((node, idx) => {
    result.push({ ...node, ordno: idx, levelno: depth, parent: parentId })
    if (node.children.length > 0) {
      result.push(...treeToFlat(node.children, node.name, depth + 1))
    }
  })
  return result
}

function uid(len = 8) {
  return Math.random().toString(36).slice(2, 2 + len)
}

function toggleNodeInTree(nodes: TreeNode[], name: string): TreeNode[] {
  return nodes.map(n => {
    if (n.name === name) return { ...n, collapsed: !n.collapsed }
    if (n.children.length) return { ...n, children: toggleNodeInTree(n.children, name) }
    return n
  })
}

function setVisibleInTree(nodes: TreeNode[], name: string, visible: string): TreeNode[] {
  return nodes.map(n => {
    if (n.name === name) return { ...n, visible }
    if (n.children.length) return { ...n, children: setVisibleInTree(n.children, name, visible) }
    return n
  })
}

function removeFromTree(nodes: TreeNode[], name: string): TreeNode[] {
  return nodes
    .filter(n => n.name !== name)
    .map(n => ({ ...n, children: removeFromTree(n.children, name) }))
}

function updateCaptionInTree(nodes: TreeNode[], name: string, caption: string): TreeNode[] {
  return nodes.map(n => {
    if (n.name === name) return { ...n, caption }
    if (n.children.length) return { ...n, children: updateCaptionInTree(n.children, name, caption) }
    return n
  })
}

function addChildToTree(nodes: TreeNode[], parentName: string, child: TreeNode): TreeNode[] {
  return nodes.map(n => {
    if (n.name === parentName) return { ...n, collapsed: false, children: [...n.children, child] }
    if (n.children.length) return { ...n, children: addChildToTree(n.children, parentName, child) }
    return n
  })
}

function countMenuInfo(nodes: TreeNode[]) {
  let total = 0, groups = 0, visible = 0, hidden = 0
  function walk(ns: TreeNode[]) {
    ns.forEach(n => {
      total++
      if (n.type === 'h') groups++
      if (n.visible === 'T') visible++; else hidden++
      if (n.children.length) walk(n.children)
    })
  }
  walk(nodes)
  return { total, groups, visible, hidden }
}

// ── Tree mutation helpers ─────────────────────────────────────────────────────

// Extract a node (any depth) and return it + the cleaned tree
function extractNode(nodes: TreeNode[], name: string): { node: TreeNode | null; tree: TreeNode[] } {
  let found: TreeNode | null = null
  function remove(ns: TreeNode[]): TreeNode[] {
    return ns.reduce<TreeNode[]>((acc, n) => {
      if (n.name === name) { found = { ...n }; return acc }
      acc.push({ ...n, children: remove(n.children) })
      return acc
    }, [])
  }
  const tree = remove(nodes)
  return { node: found, tree }
}

// Insert node as last child of a group
function insertAsChild(nodes: TreeNode[], parentName: string, node: TreeNode): TreeNode[] {
  return nodes.map(n => {
    if (n.name === parentName) return { ...n, collapsed: false, children: [...n.children, node] }
    return { ...n, children: insertAsChild(n.children, parentName, node) }
  })
}

// Insert node immediately after a sibling (at any depth)
function insertAfter(nodes: TreeNode[], afterName: string, node: TreeNode): TreeNode[] {
  // Try at this level first
  const idx = nodes.findIndex(n => n.name === afterName)
  if (idx !== -1) {
    const result = [...nodes]
    result.splice(idx + 1, 0, node)
    return result
  }
  // Recurse into children
  return nodes.map(n => ({ ...n, children: insertAfter(n.children, afterName, node) }))
}

// Main move: drag dragName → drop relative to overName
// dropPosition: 'before' | 'after' | 'inside'
function moveNode(
  nodes: TreeNode[],
  dragName: string,
  overName: string,
  dropPosition: 'before' | 'after' | 'inside',
): TreeNode[] {
  const { node: dragNode, tree: cleaned } = extractNode(nodes, dragName)
  if (!dragNode) return nodes

  if (dropPosition === 'inside') {
    return insertAsChild(cleaned, overName, dragNode)
  }

  if (dropPosition === 'after') {
    return insertAfter(cleaned, overName, dragNode)
  }

  // 'before' — insert before overName at same level
  function insertBefore(ns: TreeNode[]): TreeNode[] {
    const idx = ns.findIndex(n => n.name === overName)
    if (idx !== -1) {
      const result = [...ns]
      result.splice(idx, 0, dragNode!)
      return result
    }
    return ns.map(n => ({ ...n, children: insertBefore(n.children) }))
  }
  return insertBefore(cleaned)
}

// Check if `ancestorName` is an ancestor of `nodeName` in the tree
function isAncestor(nodes: TreeNode[], ancestorName: string, nodeName: string): boolean {
  function findNode(ns: TreeNode[], target: string): TreeNode | null {
    for (const n of ns) {
      if (n.name === target) return n
      const found = findNode(n.children, target)
      if (found) return found
    }
    return null
  }
  function hasDescendant(node: TreeNode, target: string): boolean {
    return node.children.some(c => c.name === target || hasDescendant(c, target))
  }
  const ancestor = findNode(nodes, ancestorName)
  return ancestor ? hasDescendant(ancestor, nodeName) : false
}

// ── Edit modal ────────────────────────────────────────────────────────────────

interface EditModalProps {
  item: TreeNode
  onClose: () => void
  onSave: (caption: string, visible: string, pagecat: string, url: string, pagetype: string, pagedata: string, orientation?: string, icon?: string) => void
}

function EditModal({ item, onClose, onSave }: EditModalProps) {
  const [caption, setCaption] = useState(item.caption)
  const [visible, setVisible] = useState(item.visible)
  const [pagecat, setPagecat] = useState(item.pagecat ?? '')
  const [url, setUrl] = useState(item.url ?? '')
  const [pagetype, setPagetype] = useState(item.pagetype ?? '')
  // For cView: pagedata is comma-separated viewids. For Dashboard: single id or 'Name (id)' format.
  const rawPagedata = item.pagedata ?? ''
  const cleanInitPagedata = rawPagedata.match(/\(([^)]+)\)$/) ? rawPagedata.match(/\(([^)]+)\)$/)![1] : rawPagedata
  const [pagedata, setPagedata] = useState(cleanInitPagedata)
  // cView multi-select: parse existing comma-separated viewids
  const [selectedViewIds, setSelectedViewIds] = useState<string[]>(() =>
    item.pagetype === 'cView' && rawPagedata ? rawPagedata.split(',').map(s => s.trim()).filter(Boolean) : []
  )
  const [dashList, setDashList] = useState<{id: string; name: string; kind?: string}[]>([])
  const [cviewList, setCviewList] = useState<{viewid: string; viewcaption: string}[]>([])
  const [inputFocused, setInputFocused] = useState(false)
  const [isVertical, setIsVertical] = useState(item.orientation === 'vertical')
  const [icon, setIcon] = useState<string>(item.icon ?? '')
  const iconNamed = icon && (MENU_ICON_PATHS[icon] ? icon : EMOJI_TO_ICON[icon.trim()])
  const { app } = useAuthStore()

  // Load available dashboards when pagetype is Dashboard
  useEffect(() => {
    if (pagetype !== 'Dashboard' || !app) return
    getDashboards(app).then(r => {
      const data: any[] = r.data?.data ?? []
      setDashList(data.map((d: any) => ({ id: d.id, name: d.kind === 'trace' ? (d.trace?.title || d.name) : d.name, kind: d.kind })).sort((a, b) => Number(b.kind === 'trace') - Number(a.kind === 'trace')))
    }).catch(() => {})
  }, [pagetype, app])

  // Load cViews when pagetype is cView
  useEffect(() => {
    if (pagetype !== 'cView' || !app) return
    getCViews(app).then(r => {
      setCviewList(r.data?.views || [])
    }).catch(() => {})
  }, [pagetype, app])

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(80,80,100,.35)', backdropFilter: 'blur(6px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }} onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{
        // header + footer stay put, the body scrolls (a later overflow:'hidden' here used to
        // cancel the overflowY:'auto', so a long form could not be scrolled at all)
        background: '#ffffff', borderRadius: 16, width: 460, maxHeight: '92vh',
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 32px 80px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.06)',
        animation: 'slideIn .18s ease',
        overflow: 'hidden',
      }}>

        {/* Header */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '18px 22px 16px',
          borderBottom: '1px solid #f0f0f0',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 22, lineHeight: 1 }}>
              {item.type === 'h' ? '📁' : '📄'}
            </span>
            <span style={{ fontWeight: 700, fontSize: 15, color: '#111827', fontFamily: "'Outfit', sans-serif" }}>
              Edit Menu Item
            </span>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              color: '#aab0bc', fontSize: 20, lineHeight: 1,
              width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: 6, transition: 'color .12s',
            }}
            onMouseEnter={e => e.currentTarget.style.color = '#374151'}
            onMouseLeave={e => e.currentTarget.style.color = '#aab0bc'}
          >×</button>
        </div>

        {/* Body */}
        <div style={{ padding: '20px 22px 8px', flex: 1, minHeight: 0, overflowY: 'auto' }}>

          {/* Caption field */}
          <div style={{ marginBottom: 18 }}>
            <label style={{
              display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em',
              textTransform: 'uppercase', color: '#374151', marginBottom: 7,
              fontFamily: "'Outfit', sans-serif",
            }}>
              CAPTION <span style={{ color: '#ca0c45' }}>*</span>
            </label>
            <input
              value={caption}
              onChange={e => setCaption(e.target.value)}
              placeholder="Menu item caption"
              autoFocus
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              style={{
                width: '100%', boxSizing: 'border-box',
                padding: '11px 14px', borderRadius: 10,
                border: `2px solid ${inputFocused ? '#0747bd' : '#e2e8f0'}`,
                background: '#ffffff', color: '#111827',
                fontSize: 14, outline: 'none',
                fontFamily: "'Outfit', sans-serif",
                transition: 'border-color .15s',
                WebkitAppearance: 'none',
              }}
            />
          </div>

          {/* Vertical orientation — groups only */}
          {item.type === 'h' && (
            <div style={{ marginBottom: 18, display: 'flex', alignItems: 'center', gap: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' as any }}>
                <input
                  type="checkbox"
                  checked={isVertical}
                  onChange={e => setIsVertical(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#6366f1', cursor: 'pointer' }}
                />
                <span style={{ fontSize: 13, fontWeight: 600, color: '#374151', fontFamily: "'Outfit', sans-serif" }}>
                  Vertical Menu
                </span>
              </label>
              <span style={{ fontSize: 11, color: '#9ca3af' }}>
                {isVertical ? '↕ Accordion expand in sidebar' : '↔ Flyout popup (default)'}
              </span>
            </div>
          )}

          {/* Menu icon — groups and pages (css-app shows it in the sidebar, flyouts and module cards) */}
          <div style={{ marginBottom: 18 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#374151', marginBottom: 7, fontFamily: "'Outfit', sans-serif" }}>
              MENU ICON
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
              <div style={{ width: 44, height: 44, borderRadius: 10, border: `2px solid ${icon ? '#bbf7d0' : '#e2e8f0'}`, background: icon ? '#f0fdf4' : '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#16a34a', flexShrink: 0 }}>
                <MenuIconView icon={icon} size={22} color="#16a34a" fallback={<span style={{ fontSize: 20 }}>{item.type === 'h' ? '📁' : '📄'}</span>} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, color: '#6b7280' }}>{icon ? 'Selected icon' : 'No icon — the default is used'}</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#111827' }}>{icon ? (iconNamed ? iconLabel(iconNamed) : icon) : (item.type === 'h' ? 'Folder' : 'By page type')}</div>
              </div>
              {icon && (
                <button type="button" onClick={() => setIcon('')}
                  style={{ padding: '6px 12px', borderRadius: 8, border: '1.5px solid #e2e8f0', background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer' }}>Clear</button>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <input value={MENU_ICON_PATHS[icon] ? '' : icon} onChange={e => setIcon(e.target.value)} maxLength={8}
                placeholder="Or type custom: ₹ 🏠 $ € £ ¥ ★ ✦ ✿ …"
                style={{ flex: 1, boxSizing: 'border-box', padding: '9px 12px', borderRadius: 10, border: '2px solid #e2e8f0', background: '#ffffff', color: '#111827', fontSize: 14, outline: 'none', fontFamily: "'Outfit', sans-serif" }} />
              <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap' }}>emoji / symbol</span>
            </div>
            <div style={{ border: '2px solid #e2e8f0', borderRadius: 10, background: '#f9fafb', maxHeight: 190, overflowY: 'auto', padding: '6px 8px' }}>
              {MENU_ICON_GROUPS.map(g => (
                <div key={g.title}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '.06em', margin: '6px 2px 2px' }}>{g.title}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 2 }}>
                    {g.names.map(n => (
                      <button key={n} type="button" title={iconLabel(n)} onClick={() => setIcon(n)}
                        style={{ height: 34, borderRadius: 8, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                          border: icon === n ? '2px solid #16a34a' : '2px solid transparent', background: icon === n ? '#f0fdf4' : 'transparent', color: icon === n ? '#16a34a' : '#374151' }}>
                        <MenuIconView icon={n} size={17} />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 5 }}>Click an icon above — or type any symbol / emoji in the box</div>
          </div>

          {/* Visible toggle */}
          <div style={{ marginBottom: 22 }}>
            <label style={{
              display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em',
              textTransform: 'uppercase', color: '#374151', marginBottom: 7,
              fontFamily: "'Outfit', sans-serif",
            }}>
              VISIBLE
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              {/* Visible button */}
              <button
                onClick={() => setVisible('T')}
                style={{
                  flex: 1, padding: '10px 0', borderRadius: 10, cursor: 'pointer',
                  border: `2px solid ${visible === 'T' ? '#16a34a' : '#e2e8f0'}`,
                  background: visible === 'T' ? '#f0fdf4' : '#ffffff',
                  color: visible === 'T' ? '#15803d' : '#9ca3af',
                  fontWeight: 600, fontSize: 14,
                  fontFamily: "'Outfit', sans-serif",
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                  transition: 'all .15s',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                  <circle cx="12" cy="12" r="3"/>
                </svg>
                Visible
              </button>

              {/* Hidden button */}
              <button
                onClick={() => setVisible('F')}
                style={{
                  flex: 1, padding: '10px 0', borderRadius: 10, cursor: 'pointer',
                  border: `2px solid ${visible === 'F' ? '#ca0c45' : '#e2e8f0'}`,
                  background: visible === 'F' ? '#fff1f2' : '#ffffff',
                  color: visible === 'F' ? '#be123c' : '#9ca3af',
                  fontWeight: 600, fontSize: 14,
                  fontFamily: "'Outfit', sans-serif",
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                  transition: 'all .15s',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
                </svg>
                Hidden
              </button>
            </div>
          </div>

          {/* Extra fields for pages */}
          {item.type === 'p' && (
            <>
              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#374151', marginBottom: 7, fontFamily: "'Outfit', sans-serif" }}>
                  PAGE TYPE
                </label>
                <select value={pagetype} onChange={e => setPagetype(e.target.value)}
                  style={{ width: '100%', boxSizing: 'border-box', padding: '11px 14px', borderRadius: 10, border: '2px solid #e2e8f0', background: '#fff', color: '#111827', fontSize: 14, outline: 'none', fontFamily: "'Outfit', sans-serif" }}>
                  <option value="">Screen (default)</option>
                  <option value="Screen">Screen</option>
                  <option value="Report">Report</option>
                  <option value="View">View</option>
                  <option value="Composite">Composite</option>
                  <option value="Dashboard">Dashboard</option>
                  <option value="cView">cView</option>
                  <option value="external">External URL</option>
                </select>
              </div>
              <PageField
                label="Page Category"
                value={pagecat}
                onChange={setPagecat}
                placeholder="e.g. ordm, prodrpt"
              />
              {pagetype === 'Dashboard' && (
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#374151', marginBottom: 7, fontFamily: "'Outfit', sans-serif" }}>
                    DASHBOARD (OPTIONAL)
                  </label>
                  {dashList.length > 0 ? (
                    <select value={pagedata} onChange={e => setPagedata(e.target.value)}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '11px 14px', borderRadius: 10, border: '2px solid #e2e8f0', background: '#fff', color: '#111827', fontSize: 14, outline: 'none', fontFamily: "'Outfit', sans-serif" }}>
                      <option value="">— Show all dashboards —</option>
                      {dashList.map(d => (
                        <option key={d.id} value={d.id}>{d.kind === 'trace' ? '⛓ Trace — ' : ''}{d.name} ({d.id})</option>
                      ))}
                    </select>
                  ) : (
                    <input value={pagedata} onChange={e => setPagedata(e.target.value)}
                      placeholder="leave blank to show all dashboards"
                      style={{ width: '100%', boxSizing: 'border-box', padding: '11px 14px', borderRadius: 10, border: '2px solid #e2e8f0', background: '#fff', color: '#111827', fontSize: 14, outline: 'none', fontFamily: "'Outfit', sans-serif" }} />
                  )}
                  <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                    Leave blank to show all dashboards as tabs
                  </div>
                </div>
              )}
              {pagetype === 'cView' && (
                <div style={{ marginBottom: 18 }}>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#374151', marginBottom: 7, fontFamily: "'Outfit', sans-serif" }}>
                    cVIEW (OPTIONAL)
                  </label>
                  {/* Multi-select checkbox list */}
                  <div style={{ border: '2px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', background: '#fff' }}>
                    {/* "Show all" option */}
                    <div
                      onClick={() => setSelectedViewIds([])}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', cursor: 'pointer', borderBottom: '1px solid #f3f4f6', background: selectedViewIds.length === 0 ? '#eff6ff' : '#fff', transition: 'background .1s' }}
                      onMouseEnter={e => { if (selectedViewIds.length !== 0) (e.currentTarget as HTMLDivElement).style.background = '#f9fafb' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = selectedViewIds.length === 0 ? '#eff6ff' : '#fff' }}>
                      <div style={{ width: 16, height: 16, borderRadius: 4, border: `2px solid ${selectedViewIds.length === 0 ? '#0747bd' : '#d1d5db'}`, background: selectedViewIds.length === 0 ? '#0747bd' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        {selectedViewIds.length === 0 && <svg width="10" height="10" viewBox="0 0 10 10"><polyline points="1.5,5 4,7.5 8.5,2" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                      </div>
                      <span style={{ fontSize: 13, color: selectedViewIds.length === 0 ? '#0747bd' : '#374151', fontWeight: selectedViewIds.length === 0 ? 600 : 400, fontFamily: "'Outfit', sans-serif" }}>— Show all cViews —</span>
                    </div>
                    {/* Individual cView checkboxes */}
                    <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                      {cviewList.length === 0 && (
                        <div style={{ padding: '12px 14px', fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>Loading cViews…</div>
                      )}
                      {cviewList.map(v => {
                        const checked = selectedViewIds.includes(v.viewid)
                        const toggle = () => setSelectedViewIds(prev =>
                          checked ? prev.filter(id => id !== v.viewid) : [...prev, v.viewid]
                        )
                        return (
                          <div key={v.viewid} onClick={toggle}
                            style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', cursor: 'pointer', borderBottom: '1px solid #f9fafb', background: checked ? '#eff6ff' : '#fff', transition: 'background .1s' }}
                            onMouseEnter={e => { if (!checked) (e.currentTarget as HTMLDivElement).style.background = '#f9fafb' }}
                            onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = checked ? '#eff6ff' : '#fff' }}>
                            <div style={{ width: 16, height: 16, borderRadius: 4, border: `2px solid ${checked ? '#0747bd' : '#d1d5db'}`, background: checked ? '#0747bd' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'all .1s' }}>
                              {checked && <svg width="10" height="10" viewBox="0 0 10 10"><polyline points="1.5,5 4,7.5 8.5,2" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13, color: checked ? '#0747bd' : '#111827', fontWeight: checked ? 600 : 400, fontFamily: "'Outfit', sans-serif", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.viewcaption}</div>
                              <div style={{ fontSize: 10, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace" }}>{v.viewid}</div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                  {/* Selected count badge */}
                  {selectedViewIds.length > 0 && (
                    <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#0747bd', background: '#eff6ff', borderRadius: 10, padding: '2px 8px' }}>
                        {selectedViewIds.length} selected
                      </span>
                      {selectedViewIds.map(id => {
                        const cv = cviewList.find(v => v.viewid === id)
                        return cv ? (
                          <span key={id} style={{ fontSize: 11, background: '#f3f4f6', color: '#374151', borderRadius: 6, padding: '2px 8px', display: 'flex', alignItems: 'center', gap: 4 }}>
                            {cv.viewcaption}
                            <span onClick={() => setSelectedViewIds(prev => prev.filter(x => x !== id))} style={{ cursor: 'pointer', color: '#9ca3af', fontSize: 13, lineHeight: 1 }}>×</span>
                          </span>
                        ) : null
                      })}
                    </div>
                  )}
                  <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
                    Leave blank (Show all) to display all cViews in sidebar
                  </div>
                </div>
              )}
              {pagetype === 'Composite' && (
                <PageField
                  label="Page Data (JSON config)"
                  value={pagedata}
                  onChange={setPagedata}
                  placeholder='{"sections": [...]}'
                />
              )}
              <PageField
                label="URL / Route"
                value={url}
                onChange={setUrl}
                placeholder="e.g. /home/forms"
              />
            </>
          )}
        </div>

        {/* Footer */}
        <div style={{
          display: 'flex', gap: 10, justifyContent: 'flex-end',
          padding: '12px 22px 20px',
        }}>
          <button
            onClick={onClose}
            style={{
              padding: '9px 24px', borderRadius: 10,
              border: '1.5px solid #e2e8f0', background: '#ffffff',
              color: '#374151', fontSize: 14, fontWeight: 500,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
              transition: 'background .12s',
            }}
            onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
            onMouseLeave={e => e.currentTarget.style.background = '#ffffff'}
          >
            Cancel
          </button>
          <button
            onClick={() => {
              // For cView: pagedata = comma-separated selected viewids (or '' for all)
              const finalPagedata = pagetype === 'cView'
                ? selectedViewIds.join(',')
                : pagedata
              onSave(caption, visible, pagecat, url, pagetype, finalPagedata, item.type === 'h' ? (isVertical ? 'vertical' : 'horizontal') : undefined, icon.trim())
            }}
            style={{
              padding: '9px 28px', borderRadius: 10, border: 'none',
              background: '#0747bd', color: '#fff',
              fontSize: 14, fontWeight: 700, cursor: 'pointer',
              fontFamily: "'Outfit', sans-serif",
              boxShadow: '0 2px 8px rgba(7,71,189,.3)',
              transition: 'background .12s',
            }}
            onMouseEnter={e => e.currentTarget.style.background = '#0636a0'}
            onMouseLeave={e => e.currentTarget.style.background = '#0747bd'}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

function PageField({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; placeholder: string
}) {
  const [focused, setFocused] = useState(false)
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{
        display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.07em',
        textTransform: 'uppercase', color: '#374151', marginBottom: 7,
        fontFamily: "'Outfit', sans-serif",
      }}>{label}</label>
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          width: '100%', boxSizing: 'border-box',
          padding: '11px 14px', borderRadius: 10,
          border: `2px solid ${focused ? '#0747bd' : '#e2e8f0'}`,
          background: '#ffffff', color: '#111827',
          fontSize: 14, outline: 'none',
          fontFamily: "'Outfit', sans-serif",
          transition: 'border-color .15s',
          WebkitAppearance: 'none',
        }}
      />
    </div>
  )
}

// ── Drag drop position type ───────────────────────────────────────────────────

type DropPosition = 'before' | 'after' | 'inside' | null

// ── Menu row ──────────────────────────────────────────────────────────────────

interface MenuRowProps {
  node: TreeNode & { depth: number; parentId: string | null }
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
  onToggleVisible: () => void
  onAddSubGroup: () => void
  onAddPage: () => void
  isDragging: boolean
  dropPos: DropPosition   // what drop would happen if released here
  onDragStart: () => void
  onDragOver: (pos: DropPosition) => void
  onDrop: () => void
  onDragEnd: () => void
}

function MenuRow({
  node, onToggle, onEdit, onDelete, onToggleVisible, onAddSubGroup, onAddPage,
  isDragging, dropPos, onDragStart, onDragOver, onDrop, onDragEnd,
}: MenuRowProps) {
  const isGroup = node.type === 'h'
  const isHidden = node.visible === 'F'
  const indent = node.depth * 22

  const handleDragOver = (e: React.DragEvent<HTMLLIElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const relY = e.clientY - rect.top
    const pct = relY / rect.height

    let pos: DropPosition
    if (isGroup && pct > 0.25 && pct < 0.75) {
      // Middle of a group → drop inside
      pos = 'inside'
    } else if (pct < 0.5) {
      pos = 'before'
    } else {
      pos = 'after'
    }
    onDragOver(pos)
  }

  const borderTop    = dropPos === 'before' ? '2px solid #0747bd' : '2px solid transparent'
  const borderBottom = dropPos === 'after'  ? '2px solid #0747bd' : '2px solid transparent'
  const insideHighlight = dropPos === 'inside'

  return (
    <li
      draggable
      onDragStart={e => { e.stopPropagation(); onDragStart() }}
      onDragOver={handleDragOver}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); onDrop() }}
      onDragEnd={onDragEnd}
      style={{
        display: 'flex', alignItems: 'center',
        padding: '7px 12px 7px 0',
        borderTop,
        borderBottom,
        background: insideHighlight
          ? 'rgba(7,71,189,.07)'
          : isDragging ? 'rgba(0,0,0,.03)' : 'transparent',
        opacity: isDragging ? 0.4 : 1,
        outline: insideHighlight ? '2px solid rgba(7,71,189,.3)' : 'none',
        outlineOffset: '-2px',
        transition: 'background .08s',
        cursor: 'grab',
        userSelect: 'none',
        minHeight: 38,
        boxSizing: 'border-box',
      }}
    >
      {/* Drag handle */}
      <span style={{ color: '#c8ccd4', fontSize: 13, padding: '0 6px 0 8px', flexShrink: 0, cursor: 'grab' }}>⣿</span>

      {/* Indent */}
      <span style={{ width: indent, flexShrink: 0 }} />

      {/* Collapse toggle for groups */}
      {isGroup ? (
        <button onClick={e => { e.stopPropagation(); onToggle() }} style={{
          background: 'none', border: 'none', cursor: 'pointer',
          padding: '0 3px', color: '#6b7280', fontSize: 11, flexShrink: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 18, height: 18,
          transform: node.collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
          transition: 'transform .15s',
        }}>▾</button>
      ) : (
        <span style={{ width: 18, flexShrink: 0 }} />
      )}

      {/* Icon */}
      <span style={{
        fontSize: 15, marginRight: 8, flexShrink: 0,
        color: isGroup ? '#f59e0b' : '#6366f1',
        filter: isHidden ? 'grayscale(1)' : 'none',
      }}>
        <MenuIconView icon={node.icon} size={15} color={isGroup ? '#d97706' : '#6366f1'} fallback={isGroup ? '📁' : '📄'} />
      </span>

      {/* Caption */}
      <span style={{
        flex: 1, fontSize: 13.5, fontFamily: "'Outfit', sans-serif",
        color: isHidden ? '#9ca3af' : '#111827',
        fontStyle: isHidden ? 'italic' : 'normal',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }}>
        {node.caption}
        {node.type === 'h' && node.orientation === 'vertical' && (
          <span style={{ marginLeft: 6, fontSize: 10, padding: '1px 5px', borderRadius: 3,
            background: '#f3f4f6', color: '#6b7280', fontWeight: 600 }}>↕</span>
        )}
        {node.pagecat && (
          <span style={{
            marginLeft: 8, fontSize: 10.5, padding: '2px 6px', borderRadius: 4,
            background: '#f0fdf4', color: '#15803d',
            fontFamily: "'JetBrains Mono', monospace", fontWeight: 500,
          }}>{node.pagecat}</span>
        )}
        {node.pagetype && !['', 'Screen', 'head'].includes(node.pagetype) && (
          <span style={{
            marginLeft: 4, fontSize: 10, padding: '2px 6px', borderRadius: 4,
            background: node.pagetype === 'Dashboard' ? '#eff6ff' : node.pagetype === 'Report' || node.pagetype === 'View' ? '#fef3c7' : node.pagetype === 'Composite' ? '#f5f3ff' : node.pagetype === 'cView' ? '#ecfdf5' : '#f3f4f6',
            color:      node.pagetype === 'Dashboard' ? '#1d4ed8' : node.pagetype === 'Report' || node.pagetype === 'View' ? '#b45309' : node.pagetype === 'Composite' ? '#6d28d9' : node.pagetype === 'cView' ? '#065f46' : '#374151',
            fontFamily: "'JetBrains Mono', monospace", fontWeight: 600,
          }}>{node.pagetype}</span>
        )}
      </span>

      {/* Action icons — stop drag propagation so clicks don't trigger drag */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
        onMouseDown={e => e.stopPropagation()}
      >
        {isGroup && (
          <>
            <IconBtn title="Add page item" color="#0747bd" onClick={onAddPage}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                <polyline points="14 2 14 8 20 8"/>
                <line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>
              </svg>
            </IconBtn>
            <IconBtn title="Add sub-group" color="#16a34a" onClick={onAddSubGroup}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
            </IconBtn>
          </>
        )}
        <IconBtn title="Edit" color="#0747bd" onClick={onEdit}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </IconBtn>
        <IconBtn title={isHidden ? 'Make visible' : 'Hide'} color="#6b7280" onClick={onToggleVisible}>
          {isHidden ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
              <line x1="1" y1="1" x2="23" y2="23"/>
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          )}
        </IconBtn>
        <IconBtn title="Delete" color="#ca0c45" onClick={onDelete}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>
            <path d="M9 6V4h6v2"/>
          </svg>
        </IconBtn>
      </div>
    </li>
  )
}

function IconBtn({ title, color, onClick, children }: { title: string; color: string; onClick: () => void; children: React.ReactNode }) {
  const [hover, setHover] = useState(false)
  return (
    <button
      title={title}
      onClick={e => { e.stopPropagation(); onClick() }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        width: 26, height: 26, borderRadius: 6, border: 'none', cursor: 'pointer',
        background: hover ? `${color}15` : 'transparent',
        color, transition: 'background .12s',
      }}
    >
      {children}
    </button>
  )
}

// ── Main Menu Page ────────────────────────────────────────────────────────────

export default function MenuPage() {
  const { app } = useAuthStore()
  const [tree, setTree] = useState<TreeNode[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const [editItem, setEditItem] = useState<TreeNode | null>(null)
  const [orderDirty, setOrderDirty] = useState(false)   // moved by drag, not applied yet
  useEffect(() => {
    if (!orderDirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [orderDirty])

  // Drag state
  const [dragName, setDragName] = useState<string | null>(null)
  const [overName, setOverName] = useState<string | null>(null)
  const [dropPosition, setDropPosition] = useState<DropPosition>(null)

  const loadMenu = useCallback(async () => {
    if (!app) return
    setLoading(true)
    try {
      const { data } = await getMenu(app)
      setTree(buildTree(data.menu || []))
      setOrderDirty(false)
    } catch {
      toast.error('Failed to load menu')
    } finally {
      setLoading(false)
    }
  }, [app])

  useEffect(() => { loadMenu() }, [loadMenu])

  const flatNodes = flattenTree(
    showHidden ? tree : filterHidden(tree)
  )

  function filterHidden(nodes: TreeNode[]): TreeNode[] {
    return nodes
      .filter(n => n.visible !== 'F')
      .map(n => ({ ...n, children: filterHidden(n.children) }))
  }

  const { total, groups, visible, hidden } = countMenuInfo(tree)

  // Apply changes
  const handleApply = async () => {
    if (!app) return
    setSaving(true)
    try {
      const flat = treeToFlat(tree)
      await updateMenuBulk(app, flat)
      setOrderDirty(false)
      toast.success('Menu changes applied')
    } catch {
      toast.error('Failed to save menu')
    } finally {
      setSaving(false)
    }
  }

  // Add top-level group
  const handleAddGroup = async () => {
    if (!app) return
    const name = 'grp_' + uid(6)
    const newNode: TreeNode = {
      name, caption: 'New Group', visible: 'T', type: 'h',
      parent: null, pageord: tree.length, levelno: 0,
      pagetype: 'head', pagecat: null, pagedata: null, url: null,
      children: [], collapsed: false,
    }
    try {
      await createMenuItem(app, newNode)
      setTree(prev => [...prev, newNode])
      toast.success('Group added')
    } catch {
      toast.error('Failed to add group')
    }
  }

  // Edit save
  const handleEditSave = async (caption: string, visible: string, pagecat: string, url: string, pagetype: string, pagedata: string, orientation?: string, icon?: string) => {
    if (!app || !editItem) return
    try {
      // Strip 'Name (id)' format for Dashboard — cView pagedata is already clean comma-separated ids
      const cleanPagedata = pagetype === 'cView'
        ? (pagedata || null)
        : pagedata ? (pagedata.match(/\(([^)]+)\)$/) ? pagedata.match(/\(([^)]+)\)$/)![1] : pagedata) : null
      const patchData: any = { caption, visible, pagecat: pagecat || null, url: url || null, pagetype: pagetype || null, pagedata: cleanPagedata, icon: icon || null }
      if (editItem.type === 'h') patchData.orientation = orientation || 'horizontal'
      await patchMenuItem(app, editItem.name, patchData)
      setTree(prev => {
        const updateNode = (nodes: TreeNode[]): TreeNode[] => nodes.map(n => {
          // url and icon too — the tree is what "Apply Changes" sends back, so a field left out
          // here was reverted to its old value by the next Apply
          if (n.name === editItem.name) return { ...n, caption, visible, pagecat: pagecat || null, pagetype: pagetype || null, pagedata: cleanPagedata || null, url: url || null, icon: icon || null, ...(editItem.type === 'h' ? { orientation: orientation || 'horizontal' } : {}) }
          if (n.children.length) return { ...n, children: updateNode(n.children) }
          return n
        })
        return updateNode(prev)
      })
      setEditItem(null)
      toast.success('Saved')
    } catch {
      toast.error('Failed to save')
    }
  }

  // Delete
  const handleDelete = async (name: string) => {
    if (!app) return
    // a group's items go with it — deleting only the group row left them in the database with
    // a missing parent, and they reappeared at the top level after a reload
    const subtree: string[] = []
    const collect = (ns: TreeNode[], inside: boolean) => ns.forEach(n => {
      const hit = inside || n.name === name
      if (hit) subtree.push(n.name)
      collect(n.children, hit)
    })
    collect(tree, false)
    const extra = subtree.length - 1
    if (!confirm(extra > 0 ? `Delete this group and its ${extra} item(s)?` : 'Delete this menu item?')) return
    try {
      for (const nm of subtree.reverse()) await deleteMenuItem(app, nm)   // children first
      setTree(prev => removeFromTree(prev, name))
      toast.success('Deleted')
    } catch {
      toast.error('Failed to delete')
    }
  }

  // Toggle visible
  const handleToggleVisible = async (node: TreeNode) => {
    if (!app) return
    const newVisible = node.visible === 'T' ? 'F' : 'T'
    try {
      await patchMenuItem(app, node.name, { visible: newVisible })
      setTree(prev => setVisibleInTree(prev, node.name, newVisible))
    } catch {
      toast.error('Failed to update visibility')
    }
  }

  // Add subgroup
  const handleAddSubGroup = async (parentNode: TreeNode) => {
    if (!app) return
    const name = 'grp_' + uid(6)
    const newNode: TreeNode = {
      name, caption: 'New Group', visible: 'T', type: 'h',
      parent: parentNode.name, pageord: parentNode.children.length,
      levelno: (parentNode.levelno || 0) + 1,
      pagetype: 'head', pagecat: null, pagedata: null, url: null,
      children: [], collapsed: false,
    }
    try {
      await createMenuItem(app, newNode)
      setTree(prev => addChildToTree(prev, parentNode.name, newNode))
      toast.success('Sub-group added')
    } catch {
      toast.error('Failed to add sub-group')
    }
  }

  // Add page item to a group
  const handleAddPage = async (parentNode: TreeNode) => {
    if (!app) return
    const name = 'pg_' + uid(6)
    const newNode: TreeNode = {
      name, caption: 'New Page', visible: 'T', type: 'p',
      parent: parentNode.name, pageord: parentNode.children.length,
      levelno: (parentNode.levelno || 0) + 1,
      pagetype: '', pagecat: null, pagedata: null, url: null,
      children: [], collapsed: false,
    }
    try {
      await createMenuItem(app, { ...newNode, type: 'p', pagetype: '' })
      setTree(prev => addChildToTree(prev, parentNode.name, newNode))
      // Open edit immediately so user can set pagetype/pagecat
      setEditItem(newNode)
      toast.success('Page item added — set its Page Type and Category')
    } catch {
      toast.error('Failed to add page item')
    }
  }

  // Drag handlers
  const handleDrop = (overNode: TreeNode & { depth: number; parentId: string | null }) => {
    if (!dragName || !overName || !dropPosition) return
    if (dragName === overName) { resetDrag(); return }

    // Prevent dropping a node into its own descendant
    if (dropPosition === 'inside' && isAncestor(tree, dragName, overName)) {
      toast.error("Can't drop a group into its own child")
      resetDrag(); return
    }
    // Also prevent dropping a group inside itself
    if (dropPosition === 'inside' && dragName === overName) { resetDrag(); return }

    setTree(prev => moveNode(prev, dragName, overName, dropPosition))
    setOrderDirty(true)
    resetDrag()
  }

  const resetDrag = () => {
    setDragName(null)
    setOverName(null)
    setDropPosition(null)
  }

  if (!app) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '60vh', color: '#9ca3af', fontSize: 14 }}>
        No application selected
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontFamily: "'Outfit', sans-serif" }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <h2 style={{ fontWeight: 700, fontSize: 22, color: '#111827', margin: 0 }}>Menu Builder</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <ToolBtn label="+ Add Group" color="#16a34a" hoverColor="#15803d" onClick={handleAddGroup} />
          <ToolBtn
            label={showHidden ? '🙈 Hide Hidden' : '👁 Toggle Hiddens'}
            color="#475569" hoverColor="#334155"
            onClick={() => setShowHidden(v => !v)}
          />
          <ToolBtn
            label={saving ? '⏳ Saving…' : '✓ Apply Changes'}
            color="#0747bd" hoverColor="#0636a0"
            onClick={handleApply}
            disabled={saving}
          />
          <ToolBtn
            label="↺ Reload"
            color="#0747bd" hoverColor="#0636a0"
            onClick={() => { if (!orderDirty || confirm('Discard the moves you have not applied?')) loadMenu() }}
          />
        </div>
      </div>

      {/* Stats bar */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {orderDirty && (
          <div style={{ padding: '5px 12px', borderRadius: 20, background: '#fffbeb', border: '1px solid #fde68a', fontSize: 13, fontWeight: 600, color: '#92400e' }}>
            ● Order changed — click Apply Changes to save
          </div>
        )}
        <StatChip label="Total Menu Items" value={total} bg="#f3f4f6" color="#374151" />
        <StatChip label="Total Groups" value={groups} bg="#eef2ff" color="#4338ca" />
        <StatChip label="Visible" value={visible} bg="#f0fdf4" color="#15803d" />
        <StatChip label="Hidden" value={hidden} bg="#fff1f2" color="#be123c" />
      </div>

      {/* Tree list */}
      <div style={{
        flex: 1, background: '#fff', borderRadius: 10,
        border: '1px solid #e5e7eb', overflow: 'hidden',
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 1px 4px rgba(0,0,0,.06)',
        maxWidth: 860,
      }}>
        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 200, color: '#9ca3af', fontSize: 14 }}>
            Loading menu…
          </div>
        ) : (
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto', flex: 1 }}
            onDragLeave={e => {
              // Only clear if leaving the list entirely (not just between rows)
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setOverName(null); setDropPosition(null)
              }
            }}
          >
            {flatNodes.length === 0 ? (
              <li style={{ padding: 40, textAlign: 'center', color: '#9ca3af', fontSize: 14 }}>
                No menu items yet. Click "Add Group" to start.
              </li>
            ) : flatNodes.map(node => (
              <MenuRow
                key={node.name}
                node={node}
                isDragging={dragName === node.name}
                dropPos={overName === node.name ? dropPosition : null}
                onToggle={() => setTree(prev => toggleNodeInTree(prev, node.name))}
                onEdit={() => setEditItem(node)}
                onDelete={() => handleDelete(node.name)}
                onToggleVisible={() => handleToggleVisible(node)}
                onAddPage={() => handleAddPage(node)}
                onAddSubGroup={() => handleAddSubGroup(node)}
                onDragStart={() => { setDragName(node.name); setOverName(null); setDropPosition(null) }}
                onDragOver={(pos) => { setOverName(node.name); setDropPosition(pos) }}
                onDrop={() => handleDrop(node)}
                onDragEnd={resetDrag}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Edit modal */}
      {editItem && (
        <EditModal
          item={editItem}
          onClose={() => setEditItem(null)}
          onSave={handleEditSave}
        />
      )}

      <style>{`
        @keyframes slideIn {
          from { opacity: 0; transform: scale(.95) translateY(-8px) }
          to   { opacity: 1; transform: scale(1) translateY(0) }
        }
      `}</style>
    </div>
  )
}

function ToolBtn({ label, color, hoverColor, onClick, disabled }: {
  label: string; color: string; hoverColor: string; onClick: () => void; disabled?: boolean
}) {
  const [hover, setHover] = useState(false)
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        padding: '7px 16px', borderRadius: 8, border: 'none', cursor: disabled ? 'wait' : 'pointer',
        background: hover ? hoverColor : color, color: '#fff',
        fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
        display: 'flex', alignItems: 'center', gap: 6,
        transition: 'background .15s', whiteSpace: 'nowrap',
      }}
    >
      {label}
    </button>
  )
}

function StatChip({ label, value, bg, color }: { label: string; value: number; bg: string; color: string }) {
  return (
    <div style={{ padding: '5px 12px', borderRadius: 20, background: bg, fontSize: 13, fontWeight: 500, color }}>
      {label}: <strong>{value}</strong>
    </div>
  )
}