import { useState, useEffect, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import {
  getAppList, getAppRoles, getAppRolePermissions,
  createAppRole, saveAppRolePermissions, deleteAppRole,
  getAppScreens,
} from '../../api'
import { Btn, PageHeader, Card, Confirm, Field } from '../../components/ui'
import api from '../../api/client'

// ── Types ─────────────────────────────────────────────────────────────────────
interface AppEntry { lable: string; schema: string; dbtype?: string }
interface Role     { name: string; permcount: number }
interface ScreenNode {
  name: string
  caption: string
  type: 'h' | 'p'
  parent: string | null
  pagetype: string
  children: ScreenNode[]
}

interface ScreenPerm {
  screen: string
  canNew: boolean
  canView: boolean
  canEdit: boolean
  canDelete: boolean
  canAll: boolean   // true = show all users' data in list/search; false = show only own data
}

type Tab = 'user'


const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function Roles() {
  // ── App + tab state ──────────────────────────────────────────────────────
  const [apps, setApps]                 = useState<AppEntry[]>([])
  const [selectedApp, setSelectedApp]   = useState<string>('')
  const [tab, setTab]                   = useState<Tab>('user')

  // ── Lists ────────────────────────────────────────────────────────────────
  const [roles, setRoles]               = useState<Role[]>([])
  const [tree, setTree]                 = useState<ScreenNode[]>([])
  const [loadingLists, setLoadingLists] = useState(false)

  // ── Selected-role state ──────────────────────────────────────────────────
  // selectedName tracks the CURRENT role (matches what's saved in DB). The
  // editable text input is `roleName` — when it differs from selectedName,
  // saving will rename. For new roles selectedName is null and roleName is
  // free to type.
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [roleName, setRoleName]         = useState('')
  const [permSet, setPermSet]           = useState<Map<string, ScreenPerm>>(new Map())
  const [expanded, setExpanded]         = useState<Set<string>>(new Set())
  const [loadingPerms, setLoadingPerms] = useState(false)
  const [saving, setSaving]             = useState(false)
  const [dirty, setDirty]               = useState(false)
  const [isNew, setIsNew]               = useState(false)
  const [deleteOpen, setDeleteOpen]     = useState(false)

  // ── Load app list once ───────────────────────────────────────────────────
  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(({ data }: { data: any }) => {
        const list: AppEntry[] = data.apps || []
        setApps(list)
        if (list[0]) setSelectedApp(list[0].lable)
      })
      .catch(() => toast.error('Failed to load applications'))
  }, [])

  // ── Refresh both roles + tree when app changes ───────────────────────────
  const refreshRoles = useCallback(async (app: string) => {
    const { data } = await getAppRoles(app)
    setRoles(data.roles || [])
  }, [])

  useEffect(() => {
    if (!selectedApp) return
    setSelectedName(null); setRoleName(''); setPermSet(new Map<string, ScreenPerm>())
    setIsNew(false); setDirty(false)
    setLoadingLists(true)
    Promise.all([
      refreshRoles(selectedApp),
      getAppScreens(selectedApp).then(({ data }) => setTree(data.tree || [])),
    ])
      .catch(() => toast.error(`Failed to load roles for ${selectedApp}`))
      .finally(() => setLoadingLists(false))
  }, [selectedApp, refreshRoles])

  // ── Select a role ────────────────────────────────────────────────────────
  const handleSelectRole = useCallback(async (role: Role) => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    setSelectedName(role.name)
    setRoleName(role.name)
    setIsNew(false); setDirty(false)
    setLoadingPerms(true)
    try {
      const { data } = await getAppRolePermissions(selectedApp, role.name)
      const permsArr: any[] = data.permissions || []
      const permsMap = new Map<string, ScreenPerm>()
      for (const p of permsArr) {
        if (typeof p === 'string') {
          permsMap.set(p, { screen: p, canNew: true, canView: true, canEdit: true, canDelete: true, canAll: true })
        } else if (p?.screen) {
          permsMap.set(p.screen, { screen: p.screen, canNew: p.canNew !== false, canView: p.canView !== false, canEdit: p.canEdit !== false, canDelete: p.canDelete !== false, canAll: p.canAll !== false })
        }
      }
      setPermSet(permsMap)
    } catch {
      toast.error('Failed to load permissions')
      setPermSet(new Map())
    } finally {
      setLoadingPerms(false)
    }
  }, [selectedApp, dirty])

  // ── New role (unsaved until Save) ────────────────────────────────────────
  const handleNew = () => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    setSelectedName(null)
    setRoleName('')
    setPermSet(new Map<string, ScreenPerm>())
    setIsNew(true); setDirty(true)
  }

  // ── Save (create-with-perms OR replace-perms-with-optional-rename) ───────
  const handleSave = async () => {
    const trimmed = roleName.trim()
    if (!trimmed) { toast.error('Role name is required'); return }
    setSaving(true)
    try {
      const perms = Array.from(permSet.values())
      if (isNew || selectedName == null) {
        await createAppRole(selectedApp, trimmed, perms)
      } else {
        const newName = trimmed !== selectedName ? trimmed : undefined
        await saveAppRolePermissions(selectedApp, selectedName, perms, newName)
      }
      await refreshRoles(selectedApp)
      setSelectedName(trimmed)
      setIsNew(false); setDirty(false)
      toast.success('Role saved')
    } catch (err: any) {
      const msg = err?.response?.data?.error?.errMessage || err?.response?.data?.message || err.message
      toast.error(msg || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  // ── Delete (confirm dialog) ──────────────────────────────────────────────
  const handleDelete = async () => {
    if (selectedName == null) return
    setSaving(true)
    try {
      await deleteAppRole(selectedApp, selectedName)
      await refreshRoles(selectedApp)
      setSelectedName(null); setRoleName(''); setPermSet(new Map<string, ScreenPerm>()); setDirty(false)
      toast.success('Role deleted')
      setDeleteOpen(false)
    } catch (err: any) {
      const msg = err?.response?.data?.error?.errMessage || 'Delete failed'
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  // ── Tree helpers ─────────────────────────────────────────────────────────
  const collectLeaves = (n: ScreenNode): string[] => {
    if (n.children.length === 0) return n.type === 'p' ? [n.name] : []
    return n.children.flatMap(collectLeaves)
  }
  const DEFAULT_PERM = (screen: string): ScreenPerm => ({ screen, canNew: true, canView: true, canEdit: true, canDelete: true, canAll: true })

  const togglePermission = (n: ScreenNode) => {
    const leaves = n.children.length === 0 && n.type === 'p' ? [n.name] : collectLeaves(n)
    if (leaves.length === 0) return
    setPermSet(prev => {
      const next = new Map(prev)
      const allChecked = leaves.every(l => next.has(l))
      if (allChecked) leaves.forEach(l => next.delete(l))
      else leaves.forEach(l => { if (!next.has(l)) next.set(l, DEFAULT_PERM(l)) })
      return next
    })
    setDirty(true)
  }

  const toggleCrud = (screen: string, key: string) => {
    setPermSet(prev => {
      const next = new Map(prev)
      const cur = next.get(screen) ?? DEFAULT_PERM(screen)
      // Simple toggle for all keys including canAll (data visibility flag)
      next.set(screen, { ...cur, [key]: !(cur as any)[key] })
      return next
    })
    setDirty(true)
  }
  const toggleExpanded = (name: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name); else next.add(name)
      return next
    })
  }

  const getCheckState = (n: ScreenNode): 'checked' | 'partial' | 'empty' => {
    if (n.children.length === 0 && n.type === 'p') {
      return permSet.has(n.name) ? 'checked' : 'empty'
    }
    const leaves = collectLeaves(n)
    if (leaves.length === 0) return 'empty'
    const checkedCount = leaves.filter(l => permSet.has(l)).length
    if (checkedCount === 0) return 'empty'
    if (checkedCount === leaves.length) return 'checked'
    return 'partial'
  }

  const totalLeaves = useMemo(() => {
    const count = (n: ScreenNode): number =>
      n.children.length === 0 && n.type === 'p'
        ? 1
        : n.children.reduce((s, c) => s + count(c), 0)
    return tree.reduce((s, c) => s + count(c), 0)
  }, [tree])

  return (
    <div className="animate-in" style={{ minHeight: 'calc(100vh - 72px)' }}>
      <PageHeader
        title="User Roles"
        subtitle="Each role = a named permission set in cssuseraccess. Pick screens from the menu tree."
      />

      {/* App selector + tabs */}
      <Card style={{ marginBottom: 16 }}>
        <div style={{
          padding: '14px 20px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap',
        }}>
          <span style={{
            fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
            textTransform: 'uppercase', letterSpacing: '0.06em',
          }}>
            Application
          </span>
          {(() => {
            const grouped = apps.reduce((g: Record<string,AppEntry[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
            const dbtypes = Object.keys(grouped)
            const activeDb = dbtypes.find(dt => grouped[dt].some(a => a.lable === selectedApp)) || dbtypes[0] || 'postgres'
            return apps.length === 0 ? <span style={{ color:'var(--text3)', fontSize:13 }}>Loading…</span> : (
              <div style={{ flex:1 }}>
                {/* DB type tabs */}
                <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:10 }}>
                  {dbtypes.map(dt => (
                    <button key={dt}
                      onClick={() => { const first = grouped[dt][0]; if (first) setSelectedApp(first.lable) }}
                      style={{
                        padding:'5px 14px', cursor:'pointer', border:'none', borderBottom:activeDb===dt?`2px solid ${DB_COLORS[dt]||'#1d4ed8'}`:'2px solid transparent',
                        background:'transparent', fontWeight:700, fontSize:11, marginBottom:-2,
                        color:activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s',
                      }}>
                      {DB_ICONS[dt]||'🗄'} {DB_LABELS[dt]||dt}
                    </button>
                  ))}
                </div>
                <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                  {(grouped[activeDb]||[]).map(a => (
                    <button key={a.lable} onClick={() => setSelectedApp(a.lable)}
                      style={{
                        padding:'5px 12px', borderRadius:6, cursor:'pointer',
                        fontFamily:'var(--font-head)', fontWeight:700, fontSize:12,
                        border:`2px solid ${selectedApp===a.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--border)'}`,
                        background:selectedApp===a.lable ? (DB_COLORS[activeDb]||'#1d4ed8')+'15' : 'var(--bg3)',
                        color:selectedApp===a.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--text2)',
                        transition:'all .15s',
                      }}>
                      {a.lable}
                    </button>
                  ))}
                </div>
              </div>
            )
          })()}
        </div>
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)' }}>
          <TabBtn active={tab === 'user'}      onClick={() => setTab('user')}>User Roles</TabBtn>
        </div>
      </Card>

      
        <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16 }}>
          {/* Left — role list */}
          <Card style={{ alignSelf: 'start' }}>
            <div style={{
              padding: '12px 16px', borderBottom: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span style={{
                fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
                textTransform: 'uppercase', letterSpacing: '0.06em',
              }}>
                Roles · {roles.length}
              </span>
            </div>
            {loadingLists ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
            ) : roles.length === 0 && !isNew ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                No roles yet. Click <b>New</b>.
              </div>
            ) : (
              <div>
                {roles.map(r => {
                  const active = r.name === selectedName && !isNew
                  return (
                    <button key={r.name} onClick={() => handleSelectRole(r)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        width: '100%', padding: '12px 16px', border: 'none', cursor: 'pointer',
                        background: active ? 'rgba(239,68,68,.12)' : 'transparent',
                        borderLeft: active ? '3px solid var(--danger)' : '3px solid transparent',
                        color: active ? 'var(--text)' : 'var(--text2)',
                        fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600,
                        textAlign: 'left', transition: 'all .15s',
                      }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                      <span style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 500, flexShrink: 0, marginLeft: 8 }}>
                        {r.permcount}
                      </span>
                    </button>
                  )
                })}
                {isNew && (
                  <div style={{
                    padding: '12px 16px',
                    background: 'rgba(34,197,94,.10)',
                    borderLeft: '3px solid var(--success)',
                    fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600,
                    color: 'var(--success)',
                  }}>
                    {roleName || '(new role)'} <span style={{ fontSize: 10, opacity: 0.7 }}>· unsaved</span>
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* Right — name + tree */}
          <Card>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '14px 20px', borderBottom: '1px solid var(--border)',
            }}>
              <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 16 }}>
                User Role
                {dirty && <span style={{ color: 'var(--warn)', fontSize: 12, marginLeft: 8 }}>● unsaved</span>}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <Btn size="sm" variant="ghost" onClick={handleNew}>New</Btn>
                <Btn size="sm" variant="success"
                  onClick={handleSave}
                  loading={saving}
                  disabled={!dirty && !isNew}>
                  Save
                </Btn>
                <Btn size="sm" variant="danger"
                  onClick={() => setDeleteOpen(true)}
                  disabled={selectedName == null || isNew}>
                  Delete
                </Btn>
              </div>
            </div>

            <div style={{ padding: 20 }}>
              <Field label="Role Name *">
                <input
                  value={roleName}
                  onChange={e => { setRoleName(e.target.value); setDirty(true) }}
                  placeholder="e.g. accountant"
                  style={{ fontFamily: 'var(--font-mono)' }}
                  disabled={selectedName == null && !isNew}
                />
              </Field>

              <div style={{
                fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
                textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8,
              }}>
                Permissions · {permSet.size} of {totalLeaves} screens
              </div>

              {(selectedName == null && !isNew) ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                  Select a role on the left or click <b>New</b> to create one.
                </div>
              ) : loadingLists || loadingPerms ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div>
              ) : tree.length === 0 ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                  No screens defined for this application.
                </div>
              ) : (
                <div style={{
                  border: '1px solid var(--border)', borderRadius: 8,
                  background: 'var(--bg)', maxHeight: 480, overflowY: 'auto',
                  padding: '8px 4px',
                }}>
                  {tree.map(node => (
                    <TreeRow key={node.name} node={node} depth={0}
                      expanded={expanded} toggleExpanded={toggleExpanded}
                      getCheckState={getCheckState}
                      togglePermission={togglePermission}
                      toggleCrud={toggleCrud}
                      permSet={permSet} />
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      

      <Confirm open={deleteOpen} onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete} loading={saving}
        message={`Delete role "${selectedName}" from ${selectedApp}? All cssuseraccess rows for this role will be removed and the role will be detached from any User Group that references it. This cannot be undone.`} />
    </div>
  )
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick}
      style={{
        padding: '11px 22px', border: 'none', cursor: 'pointer',
        background: 'transparent',
        borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
        color: active ? 'var(--accent)' : 'var(--text2)',
        fontWeight: 600, fontSize: 13, fontFamily: 'var(--font-head)',
        transition: 'all .15s',
      }}>
      {children}
    </button>
  )
}

// CRUD action labels and keys
const CRUD_ACTIONS: { key: 'canNew'|'canView'|'canEdit'|'canDelete'|'canAll'; label: string; icon: string; color: string; tip: string }[] = [
  { key: 'canNew',    label: 'New',    icon: '＋',  color: '#16a34a', tip: 'Allow creating new records' },
  { key: 'canView',   label: 'View',   icon: '👁',  color: '#2563eb', tip: 'Allow viewing records' },
  { key: 'canEdit',   label: 'Edit',   icon: '✏️',  color: '#d97706', tip: 'Allow editing records' },
  { key: 'canDelete', label: 'Delete', icon: '🗑',  color: '#dc2626', tip: 'Allow deleting records' },
  { key: 'canAll',    label: 'All Data', icon: '👥', color: '#7c3aed', tip: 'Show all users\' data (OFF = show only own data in list/search)' },
]

const CRUD_KEYS = ['canNew','canView','canEdit','canDelete'] as const

function TreeRow({
  node, depth, expanded, toggleExpanded, getCheckState, togglePermission, toggleCrud, permSet,
}: {
  node: ScreenNode
  depth: number
  expanded: Set<string>
  toggleExpanded: (name: string) => void
  getCheckState: (n: ScreenNode) => 'checked' | 'partial' | 'empty'
  togglePermission: (n: ScreenNode) => void
  toggleCrud: (screen: string, key: string) => void
  permSet: Map<string, ScreenPerm>
}) {
  const isHeader = node.type === 'h' || node.children.length > 0
  const isOpen   = expanded.has(node.name)
  const state    = getCheckState(node)
  const isScreen = !isHeader && node.type === 'p' && node.pagetype === 'Screen'
  const perm     = isScreen ? permSet.get(node.name) : undefined
  const hasAccess = !!perm

  return (
    <>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '4px 8px',
        paddingLeft: 8 + depth * 22,
        borderRadius: 4, cursor: 'default',
      }}
        onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg3)')}
        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
      >
        {/* Expand/collapse arrow */}
        <button
          onClick={() => isHeader && toggleExpanded(node.name)}
          disabled={!isHeader || node.children.length === 0}
          style={{
            width: 16, height: 16, padding: 0, border: 'none',
            background: 'transparent', color: 'var(--text2)',
            fontSize: 10, cursor: isHeader && node.children.length > 0 ? 'pointer' : 'default',
            opacity: isHeader && node.children.length > 0 ? 1 : 0,
            transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
            transition: 'transform .15s',
          }}>▶</button>

        {/* Main access checkbox */}
        <CheckBox state={state} onClick={() => togglePermission(node)} />

        {/* Icon */}
        <span style={{ fontSize: 13, color: isHeader ? 'var(--success)' : 'var(--accent)' }}>
          {isHeader ? '📁' : '📄'}
        </span>

        {/* Screen/folder name */}
        <span style={{
          fontSize: 13,
          fontFamily: isHeader ? 'var(--font-body)' : 'var(--font-mono)',
          fontWeight: isHeader ? 600 : 400,
          color: 'var(--text)',
          minWidth: 160,
        }}>
          {node.caption || node.name}
        </span>

        {/* CRUD toggles — only for Form screens that have access */}
        {isScreen && hasAccess && (
          <div style={{ display: 'flex', gap: 4, marginLeft: 8, alignItems: 'center' }}>
            {CRUD_ACTIONS.map(({ key, label, icon, color, tip }) => {
              const isDataVis = key === 'canAll'
              const enabled = !!(perm as any)[key]
              return (
                <button
                  key={key}
                  title={tip}
                  onClick={e => { e.stopPropagation(); toggleCrud(node.name, key) }}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 3,
                    padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600,
                    border: `1.5px solid ${enabled ? color : 'var(--border2)'}`,
                    background: enabled ? color + '18' : 'transparent',
                    color: enabled ? color : 'var(--text3)',
                    cursor: 'pointer', transition: 'all .15s',
                    marginLeft: isDataVis ? 6 : 0,
                    borderLeftWidth: isDataVis ? 2 : 1.5,
                  }}
                >
                  <span style={{ fontSize: 12 }}>{icon}</span>
                  {label}
                </button>
              )
            })}
          </div>
        )}
        {/* Placeholder to keep layout consistent */}
        {isScreen && !hasAccess && (
          <div style={{ display: 'flex', gap: 4, marginLeft: 8, opacity: 0.2, pointerEvents: 'none' }}>
            {CRUD_ACTIONS.map(({ label, icon }) => (
              <span key={label} style={{
                display: 'inline-flex', alignItems: 'center', gap: 3,
                padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600,
                border: '1.5px solid var(--border2)', color: 'var(--text3)',
              }}>
                <span style={{ fontSize: 11 }}>{icon}</span>
                {label}
              </span>
            ))}
          </div>
        )}
      </div>
      {isHeader && isOpen && node.children.map(c => (
        <TreeRow key={c.name} node={c} depth={depth + 1}
          expanded={expanded} toggleExpanded={toggleExpanded}
          getCheckState={getCheckState}
          togglePermission={togglePermission}
          toggleCrud={toggleCrud}
          permSet={permSet} />
      ))}
    </>
  )
}

function CheckBox({ state, onClick }: {
  state: 'checked' | 'partial' | 'empty'
  onClick: () => void
}) {
  const filled = state !== 'empty'
  return (
    <span
      onClick={(e) => { e.stopPropagation(); onClick() }}
      role="checkbox"
      aria-checked={state === 'checked' ? true : state === 'empty' ? false : 'mixed'}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 16, height: 16, borderRadius: 3, flexShrink: 0,
        border: `1.5px solid ${filled ? 'var(--accent)' : 'var(--border2)'}`,
        background: filled ? 'var(--accent)' : 'transparent',
        cursor: 'pointer', transition: 'all .15s',
      }}>
      {state === 'checked' && (
        <svg width="10" height="10" viewBox="0 0 9 7" fill="none">
          <path d="M1 3.5L3.5 6L8 1" stroke="#fff" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {state === 'partial' && (
        <span style={{ width: 8, height: 2, background: '#fff', borderRadius: 1 }} />
      )}
    </span>
  )
}