import { useState, useEffect, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import {
  getAppList, getAppRoles,
  getAppUserGroups, getAppUserGroup,
  createAppUserGroup, updateAppUserGroup, deleteAppUserGroup,
} from '../../api'
import { Btn, PageHeader, Card, Confirm, Field } from '../../components/ui'
import api from '../../api/client'

// ── Types ─────────────────────────────────────────────────────────────────────
interface AppEntry  { lable: string; schema: string; dbtype?: string }
interface Role      { name: string; permcount: number }
interface UserGroup { id: number; name: string; roles: string[]; rollcount: number }


const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function UserGroups() {
  // ── App + selection state ────────────────────────────────────────────────
  const [apps, setApps]                 = useState<AppEntry[]>([])
  const [selectedApp, setSelectedApp]   = useState<string>('')

  // ── Lists ────────────────────────────────────────────────────────────────
  const [groups, setGroups]             = useState<UserGroup[]>([])
  const [allRoles, setAllRoles]         = useState<Role[]>([])
  const [loadingLists, setLoadingLists] = useState(false)

  // ── Selected group + form state ──────────────────────────────────────────
  const [selectedId, setSelectedId]     = useState<number | null>(null)
  const [name, setName]                 = useState('')
  const [memberSet, setMemberSet]       = useState<Set<string>>(new Set())
  const [searchRole, setSearchRole]     = useState('')

  const [loadingDetail, setLoadingDetail] = useState(false)
  const [saving, setSaving]               = useState(false)
  const [dirty, setDirty]                 = useState(false)
  const [isNew, setIsNew]                 = useState(false)
  const [deleteOpen, setDeleteOpen]       = useState(false)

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

  // ── Refresh both groups and roles when app changes ───────────────────────
  const refresh = useCallback(async (app: string) => {
    if (!app) return
    setLoadingLists(true)
    try {
      const [g, r] = await Promise.all([
        getAppUserGroups(app),
        getAppRoles(app),
      ])
      setGroups(g.data.groups || [])
      setAllRoles(r.data.roles || [])
    } catch {
      toast.error(`Failed to load data for ${app}`)
    } finally {
      setLoadingLists(false)
    }
  }, [])

  useEffect(() => {
    setSelectedId(null); setName(''); setMemberSet(new Set())
    setIsNew(false); setDirty(false); setSearchRole('')
    refresh(selectedApp)
  }, [selectedApp, refresh])

  // ── Select a group ───────────────────────────────────────────────────────
  const handleSelect = useCallback(async (g: UserGroup) => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    setSelectedId(g.id); setIsNew(false); setDirty(false)
    setLoadingDetail(true)
    try {
      const { data } = await getAppUserGroup(selectedApp, g.id)
      setName(data.group.name)
      setMemberSet(new Set<string>(data.group.roles || []))
    } catch {
      toast.error('Failed to load group')
      setMemberSet(new Set())
    } finally {
      setLoadingDetail(false)
    }
  }, [selectedApp, dirty])

  // ── New group ────────────────────────────────────────────────────────────
  const handleNew = () => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    setSelectedId(null); setName(''); setMemberSet(new Set())
    setIsNew(true); setDirty(true); setSearchRole('')
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    const trimmedName = name.trim()
    if (!trimmedName) { toast.error('Group name is required'); return }
    setSaving(true)
    try {
      const roles: string[] = Array.from(memberSet)
      if (isNew || selectedId == null) {
        const { data } = await createAppUserGroup(selectedApp, trimmedName, roles)
        const id = data.data?.id
        await refresh(selectedApp)
        if (id) {
          setSelectedId(id); setIsNew(false); setDirty(false)
        }
      } else {
        await updateAppUserGroup(selectedApp, selectedId, trimmedName, roles)
        await refresh(selectedApp)
        setIsNew(false); setDirty(false)
      }
      toast.success('Group saved')
    } catch (err: any) {
      const msg = err?.response?.data?.error?.errMessage || err?.response?.data?.message || err.message
      toast.error(msg || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  // ── Delete ───────────────────────────────────────────────────────────────
  const handleDelete = async () => {
    if (selectedId == null) return
    setSaving(true)
    try {
      await deleteAppUserGroup(selectedApp, selectedId)
      await refresh(selectedApp)
      setSelectedId(null); setName(''); setMemberSet(new Set()); setDirty(false)
      toast.success('Group deleted')
      setDeleteOpen(false)
    } catch (err: any) {
      const msg = err?.response?.data?.error?.errMessage || 'Delete failed'
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  // ── Toggle role membership ───────────────────────────────────────────────
  const toggleRole = (roleName: string) => {
    setMemberSet(prev => {
      const next = new Set(prev)
      if (next.has(roleName)) next.delete(roleName); else next.add(roleName)
      return next
    })
    setDirty(true)
  }

  const toggleAllVisible = () => {
    const visibleNames = filteredRoles.map(r => r.name)
    const allChecked = visibleNames.length > 0 && visibleNames.every(n => memberSet.has(n))
    setMemberSet(prev => {
      const next = new Set(prev)
      if (allChecked) visibleNames.forEach(n => next.delete(n))
      else            visibleNames.forEach(n => next.add(n))
      return next
    })
    setDirty(true)
  }

  const filteredRoles = useMemo(() => {
    const q = searchRole.trim().toLowerCase()
    if (!q) return allRoles
    return allRoles.filter(r => r.name.toLowerCase().includes(q))
  }, [allRoles, searchRole])

  const allFilteredChecked = filteredRoles.length > 0 && filteredRoles.every(r => memberSet.has(r.name))

  const canEdit = selectedId != null || isNew

  return (
    <div className="animate-in" style={{ minHeight: 'calc(100vh - 72px)' }}>
      <PageHeader
        title="User Groups"
        subtitle="Bundle multiple roles into a group · stored in cssusergroups.userroles · login expands group → roles → screens"
      />

      <Card style={{ marginBottom: 16 }}>
        <div style={{
          padding: '14px 20px',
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
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16 }}>
        {/* Left — group list */}
        <Card style={{ alignSelf: 'start' }}>
          <div style={{
            padding: '12px 16px', borderBottom: '1px solid var(--border)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          }}>
            <span style={{
              fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
              textTransform: 'uppercase', letterSpacing: '0.06em',
            }}>
              Groups · {groups.length}
            </span>
          </div>
          {loadingLists ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
          ) : groups.length === 0 && !isNew ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
              No user groups yet. Click <b>New</b>.
            </div>
          ) : (
            <div>
              {groups.map(g => {
                const active = g.id === selectedId && !isNew
                return (
                  <button key={g.id} onClick={() => handleSelect(g)}
                    style={{
                      display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
                      width: '100%', padding: '12px 16px', border: 'none', cursor: 'pointer',
                      background: active ? 'rgba(7,71,189,.12)' : 'transparent',
                      borderLeft: active ? '3px solid var(--accent)' : '3px solid transparent',
                      color: active ? 'var(--text)' : 'var(--text2)',
                      textAlign: 'left', transition: 'all .15s',
                      gap: 8,
                    }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{
                        fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600,
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      }}>
                        {g.name}
                      </div>
                      {g.roles.length > 0 && (
                        <div style={{
                          fontSize: 10, color: 'var(--text3)', marginTop: 4,
                          fontFamily: 'var(--font-mono)',
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                        }}>
                          {g.roles.join(', ')}
                        </div>
                      )}
                    </div>
                    <span style={{
                      fontSize: 10, color: 'var(--text3)', fontWeight: 500,
                      flexShrink: 0, marginTop: 2,
                    }}>
                      {g.rollcount} {g.rollcount === 1 ? 'role' : 'roles'}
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
                  {name || '(new group)'} <span style={{ fontSize: 10, opacity: 0.7 }}>· unsaved</span>
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Right — form + role multi-select */}
        <Card>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '14px 20px', borderBottom: '1px solid var(--border)',
          }}>
            <span style={{ fontFamily: 'var(--font-head)', fontWeight: 700, fontSize: 16 }}>
              User Group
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
                disabled={selectedId == null || isNew}>
                Delete
              </Btn>
            </div>
          </div>

          <div style={{ padding: 20 }}>
            {(!canEdit) ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                Select a group on the left or click <b>New</b> to create one.
              </div>
            ) : loadingDetail ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div>
            ) : (
              <>
                <Field label="Group Name *">
                  <input value={name}
                    onChange={e => { setName(e.target.value); setDirty(true) }}
                    placeholder="e.g. sales_manager"
                    style={{ fontFamily: 'var(--font-mono)' }} />
                </Field>

                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  marginBottom: 8, gap: 12, flexWrap: 'wrap',
                }}>
                  <span style={{
                    fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
                    textTransform: 'uppercase', letterSpacing: '0.06em',
                  }}>
                    Roles · {memberSet.size} of {allRoles.length} selected
                  </span>
                  <input
                    value={searchRole}
                    onChange={e => setSearchRole(e.target.value)}
                    placeholder="Search roles…"
                    style={{ flex: 1, minWidth: 180, maxWidth: 280, fontSize: 12 }}
                  />
                </div>

                {allRoles.length === 0 ? (
                  <div style={{
                    padding: 32, textAlign: 'center', color: 'var(--text3)', fontSize: 13,
                    border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)',
                  }}>
                    No roles defined for this app. Create roles first in the <b>User Roles</b> tab.
                  </div>
                ) : (
                  <div style={{
                    border: '1px solid var(--border)', borderRadius: 8,
                    background: 'var(--bg)', maxHeight: 380, overflowY: 'auto',
                  }}>
                    <button
                      type="button"
                      onClick={toggleAllVisible}
                      disabled={filteredRoles.length === 0}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 12,
                        width: '100%', padding: '10px 14px',
                        border: 'none', background: 'transparent',
                        borderBottom: '1px solid var(--border)',
                        cursor: filteredRoles.length === 0 ? 'default' : 'pointer',
                        fontSize: 12, color: 'var(--text2)',
                        fontWeight: 600, fontFamily: 'var(--font-mono)',
                        textTransform: 'uppercase', letterSpacing: '0.05em',
                        textAlign: 'left',
                      }}
                    >
                      <CheckBox state={
                        filteredRoles.length === 0 ? 'empty' :
                        allFilteredChecked ? 'checked' :
                        filteredRoles.some(r => memberSet.has(r.name)) ? 'partial' : 'empty'
                      } onClick={toggleAllVisible} />
                      Select all {searchRole ? '(filtered)' : ''}
                    </button>

                    {filteredRoles.map(role => {
                      const checked = memberSet.has(role.name)
                      return (
                        <button
                          key={role.name}
                          type="button"
                          onClick={() => toggleRole(role.name)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 12,
                            width: '100%', padding: '10px 14px',
                            border: 'none', background: checked ? 'rgba(7,71,189,.06)' : 'transparent',
                            cursor: 'pointer', fontSize: 13, color: 'var(--text)',
                            textAlign: 'left',
                          }}
                          onMouseEnter={e => {
                            if (!checked) e.currentTarget.style.background = 'var(--bg3)'
                          }}
                          onMouseLeave={e => {
                            e.currentTarget.style.background = checked ? 'rgba(7,71,189,.06)' : 'transparent'
                          }}>
                          <CheckBox state={checked ? 'checked' : 'empty'} onClick={() => toggleRole(role.name)} />
                          <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, flex: 1 }}>
                            {role.name}
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--text3)' }}>
                            {role.permcount} {role.permcount === 1 ? 'screen' : 'screens'}
                          </span>
                        </button>
                      )
                    })}

                    {filteredRoles.length === 0 && (
                      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                        No roles match "{searchRole}".
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </Card>
      </div>

      <Confirm open={deleteOpen} onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete} loading={saving}
        message={`Delete group "${name}" from ${selectedApp}? The group row in cssusergroups will be removed. The roles themselves remain available. This cannot be undone.`} />
    </div>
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