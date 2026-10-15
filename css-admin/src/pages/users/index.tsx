import { useState, useEffect, useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'
import {
  getAppList, getAppUsers,
  createAppUser, updateAppUser, deleteAppUser, kickAppUser, getLicInfo,
  getAppUserGroups, getMfaUsers,
} from '../../api'
import UserMfaModal, { type MfaInfo } from './UserMfaModal'
import { useAuthStore } from '../../store/auth'
import {
  Btn, Badge, Modal, Field, PageHeader,
  Card, Table, Confirm,
} from '../../components/ui'

interface App  { lable: string; schema: string; dbtype?: string }
interface User {
  username: string; userrole: string; rollno: number
  build: string; email: string; reportingto: string; usergroup: string
  application: string; loginsession: string; sms: string; captcha: string
  skiplogincontrol: string; isactive: string; chat: string; chatbot: string
  /** 'T' = css-app login needs the authenticator code (2FA) */
  appmfa?: string
  defaultpage?: string
}
interface UserGroup { id: number; name: string; roles: string[]; rollcount: number }

const emptyCreate = {
  username: '', password: '', userrole: '',
  rollno: 1, build: 'F', email: '', reportingto: '', usergroup: '',
  application: 'F', loginsession: 'F', sms: 'F', captcha: 'F',
  skiplogincontrol: 'F', isactive: 'T', chat: 'F', chatbot: 'F', appmfa: 'F',
  defaultpage: '',
}


const DB_ICONS:  Record<string,string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }
const DB_LABELS: Record<string,string> = { postgres:'PostgreSQL', oracle:'Oracle', mssql:'SQL Server', mysql:'MySQL' }
const DB_COLORS: Record<string,string> = { postgres:'#1d4ed8', oracle:'#b45309', mssql:'#0f766e', mysql:'#be123c' }
export default function Users() {
  const [apps, setApps]             = useState<App[]>([])
  const [selectedApp, setSelectedApp] = useState<string>('')
  const [users, setUsers]           = useState<User[]>([])
  const [groups, setGroups]         = useState<UserGroup[]>([])
  const [loadingApps, setLoadingApps] = useState(true)
  const [loadingUsers, setLoadingUsers] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen]     = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [selected, setSelected]     = useState<User | null>(null)
  const [form, setForm]             = useState(emptyCreate)
  const [editForm, setEditForm]     = useState({ userrole:'', email:'', password:'', rollno:1, build:'F', debug:'F', appmfa:'F', usergroup:'', reportingto:'', application:'F', loginsession:'F', sms:'F', captcha:'F', skiplogincontrol:'F', isactive:'T', chat:'F', chatbot:'F', defaultpage:'' })
  const [saving, setSaving]         = useState(false)
  const [search, setSearch]         = useState('')
  const [devNoOfUsers, setDevNoOfUsers] = useState(0)
  const [mfaUsers, setMfaUsers]     = useState<Record<string, MfaInfo>>({})
  const [mfaFor, setMfaFor]         = useState<string | null>(null)

  // ── Map of group name → roles array, recomputed when groups list changes ──
  // Used to display the read-only role list under the User Group dropdown.
  // Both `cssusers.userrole` and `cssusers.usergroup` get set to the same
  // group name; the role list is informational only — at login the server
  // expands group → cssusergroups.userroles CSV → cssuseraccess screens.
  const groupRolesByName = useMemo(() => {
    const map = new Map<string, string[]>()
    groups.forEach(g => map.set(g.name, g.roles))
    return map
  }, [groups])
  const rolesFor = (groupName: string) =>
    groupRolesByName.get(groupName) ?? []

  // Load app list + Developer licence info on mount
  useEffect(() => {
    import('../../api/client').then(m => m.default.get('/api/v3/app/apps'))
      .then(({ data }) => setApps(data.apps || []))
      .catch(() => toast.error('Failed to load applications'))
      .finally(() => setLoadingApps(false))
    getLicInfo()
      .then(({ data }) => setDevNoOfUsers(parseInt(data.developer?.noOfUsers || '0', 10)))
      .catch(() => {})
  }, [])

  // Load users + groups when app selected
  const loadUsers = useCallback(async (app: string) => {
    if (!app) return
    setLoadingUsers(true)
    try {
      const [u, g] = await Promise.all([
        getAppUsers(app),
        // Groups are best-effort: if the endpoint fails (e.g. no groups
        // defined yet for this app), the dropdown stays empty but users
        // still load. We don't want a missing-groups error to block the
        // primary user table.
        getAppUserGroups(app).catch(() => ({ data: { groups: [] } })),
      ])
      setUsers(u.data.users || [])
      setGroups(g.data.groups || [])
      loadMfa(app)
    } catch {
      toast.error(`Failed to load users for ${app}`)
    } finally { setLoadingUsers(false) }
  }, [])

  // css-dev 2FA status per user — best-effort (older servers have no endpoint)
  const loadMfa = useCallback((app: string) => {
    getMfaUsers(app)
      .then(({ data }) => setMfaUsers(data.users || {}))
      .catch(() => setMfaUsers({}))
  }, [])
  const mfaOf = (username: string) => mfaUsers[String(username ?? '').trim().toLowerCase()]

  const handleAppSelect = (app: string) => {
    setSelectedApp(app)
    setUsers([])
    setGroups([])
    setSearch('')
    loadUsers(app)
  }

  // Create user
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true)
    try {
      await createAppUser(selectedApp, form)
      toast.success(`User "${form.username}" created in ${selectedApp}!`)
      setForm(emptyCreate); setCreateOpen(false)
      loadUsers(selectedApp)
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed')
    } finally { setSaving(false) }
  }

  // Open edit
  const openEdit = (u: User) => {
    setSelected(u)
    setEditForm({
      userrole: u.userrole, email: u.email || '',
      password: '', rollno: u.rollno || 1,
      build: u.build || 'F', usergroup: u.usergroup || 'default',
      reportingto: u.reportingto || '',
      application: u.application || 'F', loginsession: u.loginsession || 'F',
      sms: u.sms || 'F', captcha: u.captcha || 'F',
      skiplogincontrol: u.skiplogincontrol || 'F',
      isactive: u.isactive || 'T',
      chat: u.chat || 'F',
      chatbot: (u as any).chatbot || 'F',
      debug: (u as any).debug || 'F',
      appmfa: (u as any).appmfa || 'F',
      defaultpage: (u as any).defaultpage || '',
    })
    setEditOpen(true)
  }

  // Save edit
  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!selected) return; setSaving(true)
    try {
      await updateAppUser(selectedApp, selected.username, editForm)
      // If user is being deactivated, force-logout their active session
      if (editForm.isactive === 'F') {
        try { await kickAppUser(selectedApp, selected.username) } catch (_) {}
      }
      toast.success('User updated!')
      setEditOpen(false); loadUsers(selectedApp)
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed')
    } finally { setSaving(false) }
  }

  // Delete
  const handleDelete = async () => {
    if (!selected) return; setSaving(true)
    try {
      await deleteAppUser(selectedApp, selected.username)
      toast.success('User deleted')
      setDeleteOpen(false); loadUsers(selectedApp)
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed')
    } finally { setSaving(false) }
  }

  // Admin sees (and manages) only users without Build access; Super Admin sees everyone.
  // The server applies the same rule, so this is not only cosmetic.
  const isSuperAdmin = useAuthStore(s => s.user)?.role === 'superadmin'
  const visibleUsers = isSuperAdmin ? users : users.filter(u => u.build !== 'T')
  const filtered = visibleUsers.filter(u =>
    u.username?.toLowerCase().includes(search.toLowerCase()) ||
    u.email?.toLowerCase().includes(search.toLowerCase())
  )

  // Stable color per role/group name (not from a hardcoded list — roles
  // are dynamic now). admin keeps the red emphasis; everything else
  // hashes its name to one of a few palette colors.
  const roleColor = (v: string): string => {
    if (!v) return 'gray'
    if (v === 'admin') return 'red'
    const palette = ['blue', 'green', 'purple', 'orange', 'gray']
    let hash = 0
    for (let i = 0; i < v.length; i++) hash = (hash * 31 + v.charCodeAt(i)) >>> 0
    return palette[hash % palette.length]
  }

  const cols = [
    {
      key: 'username', label: 'Username',
      render: (v: string) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 30, height: 30, borderRadius: '50%',
            background: 'linear-gradient(135deg, var(--accent), var(--accent2))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 11, fontWeight: 700, flexShrink: 0,
          }}>{v?.[0]?.toUpperCase()}</div>
          <span style={{ fontWeight: 600, fontFamily: 'var(--font-mono)', fontSize: 12 }}>{v}</span>
        </div>
      )
    },
    {
      key: 'userrole', label: 'Role',
      render: (v: string) => <Badge color={roleColor(v)}>{v}</Badge>
    },
    { key: 'email', label: 'Email' },
    { key: 'usergroup', label: 'Group' },
    ...(isSuperAdmin ? [{
      key: 'build', label: 'Build',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'Yes' : 'No'}</Badge>
      )
    }] : []),
    {
      key: '_mfa', label: '2FA (Dev)',
      render: (_: any, row: User) => {
        const m = mfaOf(row.username)
        if (m?.locked)       return <Badge color="red">Locked</Badge>
        if (m?.enabled)      return <Badge color={m.backupCodesLeft <= 3 ? 'amber' : 'green'}>On · {m.backupCodesLeft}/10</Badge>
        if (m?.setupPending) return <Badge color="amber">Pending</Badge>
        return <Badge color="gray">{row.build === 'T' ? 'Not set' : '—'}</Badge>
      }
    },
    {
      key: 'application', label: 'Application',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'True' : 'False'}</Badge>
      )
    },
    {
      key: 'loginsession', label: 'Login Session',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'blue' : 'gray'}>{v === 'T' ? 'True' : 'False'}</Badge>
      )
    },
    {
      key: 'sms', label: 'SMS',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'True' : 'False'}</Badge>
      )
    },
    {
      key: 'captcha', label: 'Captcha',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'True' : 'False'}</Badge>
      )
    },
    {
      key: 'skiplogincontrol', label: 'Skip Login Control',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'Yes' : 'No'}</Badge>
      )
    },
    {
      key: 'isactive', label: 'Status',
      render: (v: string) => (
        <Badge color={v === 'F' ? 'red' : 'green'}>{v === 'F' ? 'Inactive' : 'Active'}</Badge>
      )
    },
    {
      key: 'chat', label: 'Chat',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'Yes' : 'No'}</Badge>
      )
    },
    {
      key: 'chatbot', label: 'Chatbot',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'Yes' : 'No'}</Badge>
      )
    },
    {
      key: 'appmfa', label: '2FA (css-app)',
      render: (v: string) => (
        <Badge color={v === 'T' ? 'green' : 'gray'}>{v === 'T' ? 'On' : 'Off'}</Badge>
      )
    },
    {
      key: 'actions', label: 'Actions',
      render: (_: any, row: User) => (
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn size="sm" variant="ghost" onClick={() => openEdit(row)}>Edit</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setMfaFor(row.username)}>2FA</Btn>
          <Btn size="sm" variant="danger"
            disabled={row.username === 'admin'}
            onClick={() => { setSelected(row); setDeleteOpen(true) }}>Delete</Btn>
        </div>
      )
    },
  ]

  return (
    <div className="animate-in">
      <PageHeader
        title="Users"
        subtitle="Manage users per application schema"
        action={
          selectedApp
            ? <Btn onClick={() => setCreateOpen(true)}>+ New User</Btn>
            : undefined
        }
      />

      {/* Application Selector */}
      <Card style={{ marginBottom: 20, padding: '20px 24px' }}>
        <div style={{
          fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)',
          textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12,
        }}>
          Select Application
        </div>
        {loadingApps ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading applications...</div>
        ) : apps.length === 0 ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>
            No applications found. Create one first.
          </div>
        ) : (
          (() => {
            const grouped = apps.reduce((g: Record<string,App[]>, a) => { const dt=a.dbtype||'postgres'; (g[dt]=g[dt]||[]).push(a); return g }, {})
            const dbtypes = Object.keys(grouped)
            const activeDb = dbtypes.find(dt => grouped[dt].some(a => a.lable === selectedApp)) || dbtypes[0] || 'postgres'
            return (
              <div>
                {/* DB type tabs */}
                <div style={{ display:'flex', gap:0, borderBottom:'2px solid var(--border)', marginBottom:12 }}>
                  {dbtypes.map(dt => (
                    <button key={dt}
                      onClick={() => { const first = grouped[dt][0]; if (first) handleAppSelect(first.lable) }}
                      style={{
                        padding:'7px 18px', cursor:'pointer', border:'none', borderBottom: activeDb===dt ? `2px solid ${DB_COLORS[dt]||'#1d4ed8'}` : '2px solid transparent',
                        background:'transparent', fontWeight:700, fontSize:12, marginBottom:-2,
                        color: activeDb===dt ? DB_COLORS[dt]||'#1d4ed8' : 'var(--text3)', transition:'all .15s',
                      }}>
                      {DB_ICONS[dt]||'🗄'} {DB_LABELS[dt]||dt}
                      <span style={{ marginLeft:5, fontSize:10, background:'var(--bg3)', borderRadius:10, padding:'1px 6px', color:'var(--text3)' }}>{grouped[dt].length}</span>
                    </button>
                  ))}
                </div>
                {/* Apps for active DB type */}
                <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                  {(grouped[activeDb]||[]).map(app => (
                    <button key={app.lable} onClick={() => handleAppSelect(app.lable)}
                      style={{
                        padding:'7px 16px', borderRadius:8, cursor:'pointer',
                        fontFamily:'var(--font-head)', fontWeight:700, fontSize:13,
                        border:`2px solid ${selectedApp===app.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--border)'}`,
                        background:selectedApp===app.lable ? (DB_COLORS[activeDb]||'#1d4ed8')+'15' : 'var(--bg3)',
                        color:selectedApp===app.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--text2)',
                        transition:'all .15s',
                      }}>
                      {app.lable}
                      <span style={{ marginLeft:6, fontSize:10, fontFamily:'var(--font-mono)', color:selectedApp===app.lable ? DB_COLORS[activeDb]||'var(--accent)' : 'var(--text3)', fontWeight:400 }}>{app.schema}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })()
        )}
      </Card>

      {/* Users Table */}
      {!selectedApp ? (
        <Card>
          <div style={{ padding: '60px', textAlign: 'center' }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>◈</div>
            <div style={{ color: 'var(--text2)', fontFamily: 'var(--font-head)', fontSize: 15 }}>
              Select an application above
            </div>
            <div style={{ color: 'var(--text3)', fontSize: 13, marginTop: 6 }}>
              Users will be loaded from that application's schema
            </div>
          </div>
        </Card>
      ) : (
        <Card>
          {/* Table header with schema label + search */}
          <div style={{
            padding: '14px 20px', borderBottom: '1px solid var(--border)',
            display: 'flex', alignItems: 'center', gap: 16,
          }}>
            <div style={{
              padding: '4px 10px', borderRadius: 6,
              background: 'rgba(7,71,189,.12)', border: '1px solid rgba(7,71,189,.3)',
              fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)', fontWeight: 600,
            }}>
              schema: {selectedApp.toLowerCase()}
            </div>
            <div style={{
              fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)',
            }}>
              cssusers → {users.length} record{users.length !== 1 ? 's' : ''}
            </div>
            <input
              value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search users..."
              style={{ maxWidth: 220, marginLeft: 'auto', padding: '7px 12px' }}
            />
          </div>
          {loadingUsers ? (
            <div style={{ padding: '48px', textAlign: 'center', color: 'var(--text3)' }}>
              Loading users...
            </div>
          ) : (
            <Table cols={cols} rows={filtered} empty={`No users in ${selectedApp}`} />
          )}
        </Card>
      )}

      {/* Create User Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)}
        title={`Create User — ${selectedApp}`} width={500} >
        <form onSubmit={handleCreate}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Username">
                <input value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))}
                  placeholder="john_doe" required style={{ fontFamily: 'var(--font-mono)' }} />
              </Field>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Password">
                <input type="password" value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                  placeholder="••••••••" required />
              </Field>
            </div>

            {/* User Group comes first — its selection drives userrole. Both
                fields on cssusers (userrole, usergroup) get set to the group
                name; login resolves group → CSV → screens automatically. */}
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="User Group">
                <select
                  value={form.usergroup}
                  required
                  onChange={e => {
                    const g = e.target.value
                    setForm(f => ({ ...f, usergroup: g, userrole: g }))
                  }}>
                  <option value="" disabled>— Select a group —</option>
                  <option value="default">default</option>
                  {groups.filter(g => g.name?.toLowerCase() !== 'default').map(g => (
                    <option key={g.id} value={g.name}>
                      {g.name} · {g.rollcount} {g.rollcount === 1 ? 'role' : 'roles'}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            {/* Read-only display of the roles this group expands to. Helps
                the admin see exactly what they're granting before saving. */}
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="User Role (from group)">
                <RoleDisplay roles={rolesFor(form.usergroup)} groupSelected={!!form.usergroup} />
              </Field>
            </div>

            <Field label="Email">
              <input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                placeholder="john@example.com" />
            </Field>
            <Field label="Reporting To">
              <input value={form.reportingto} onChange={e => setForm(f => ({ ...f, reportingto: e.target.value }))}
                placeholder="manager username" />
            </Field>
            {/* Roll No + Build Access + Debug Access — one row */}
            <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
              <Field label="Roll No">
                <input type="number" value={form.rollno} onChange={e => setForm(f => ({ ...f, rollno: parseInt(e.target.value, 10) || 1 }))} />
              </Field>
              {isSuperAdmin && (<>
              <Field label="Build Access">
                {(() => {
                  const buildCount = users.filter(u => u.build === 'T').length
                  const atLimit = devNoOfUsers > 0 && buildCount >= devNoOfUsers && form.build !== 'T'
                  return (
                    <>
                      <select value={form.build} onChange={e => setForm(f => ({ ...f, build: e.target.value }))}
                        disabled={atLimit}>
                        <option value="F">No</option>
                        <option value="T" disabled={atLimit}>Yes</option>
                      </select>
                      {devNoOfUsers > 0 && <div style={{ fontSize:11, color: buildCount >= devNoOfUsers ? '#dc2626' : 'var(--text3)', marginTop:3 }}>
                        {buildCount} / {devNoOfUsers} build users used
                      </div>}
                    </>
                  )
                })()}
              </Field>
              <Field label="🔍 Debug Access">
                <select value={(form as any).debug ?? 'F'}
                  onChange={e => setForm(f => ({ ...f, debug: e.target.value } as any))}
                  disabled={form.build !== 'T'}>
                  <option value="F">No</option>
                  <option value="T" disabled={form.build !== 'T'}>Yes</option>
                </select>
                {form.build !== 'T' && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 3 }}>Requires Build Access</div>}
              </Field>
              </>)}
            </div>
            {/* ── Yes/No toggles — 3 column layout ─────────────────── */}
            <div style={{ gridColumn: '1 / -1',
              display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px 16px',
              background: 'var(--bg3)', borderRadius: 8, padding: '14px 16px' }}>
              {([
                { key: 'application',      label: 'Application'        },
                { key: 'loginsession',     label: 'Login Session'      },
                { key: 'sms',              label: 'SMS'                },
                { key: 'captcha',          label: 'Captcha'            },
                { key: 'skiplogincontrol', label: 'Skip Login Control' },
                { key: 'chat',             label: 'Chat Access'        },
                { key: 'chatbot',          label: 'Chatbot Access'     },
                { key: 'appmfa',           label: '2FA (css-app)'      },
              ] as { key: keyof typeof form; label: string }[]).map(({ key, label }) => (
                <label key={key} style={{ display: 'flex', alignItems: 'center',
                  justifyContent: 'space-between', gap: 8, cursor: 'pointer',
                  padding: '6px 10px', borderRadius: 6,
                  background: form[key] === 'T' ? 'rgba(var(--accent-rgb),.08)' : 'var(--bg2)',
                  border: `1px solid ${form[key] === 'T' ? 'var(--accent)' : 'var(--border)'}`,
                  transition: 'all .15s' }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text)' }}>{label}</span>
                  <div onClick={() => setForm(f => ({ ...f, [key]: f[key] === 'T' ? 'F' : 'T' }))}
                    style={{ width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
                      background: form[key] === 'T' ? 'var(--accent)' : 'var(--border)',
                      position: 'relative', transition: 'background .2s', flexShrink: 0 }}>
                    <div style={{ position: 'absolute', top: 2,
                      left: form[key] === 'T' ? 18 : 2,
                      width: 16, height: 16, borderRadius: '50%', background: '#fff',
                      transition: 'left .2s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                  </div>
                </label>
              ))}
            </div>

            {/* Status — separate */}
            <Field label="Status">
              <select value={form.isactive} onChange={e => setForm(f => ({ ...f, isactive: e.target.value }))}>
                <option value="T">Active</option>
                <option value="F">Inactive</option>
              </select>
            </Field>
          </div>

          {/* Schema info strip */}
          <div style={{
            padding: '10px 14px', borderRadius: 7, marginBottom: 16,
            background: 'rgba(34,197,94,.08)', border: '1px solid rgba(34,197,94,.2)',
            fontSize: 12, color: 'var(--success)', fontFamily: 'var(--font-mono)',
          }}>
            ↳ Will be inserted into <strong>{selectedApp}.cssusers</strong>
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <Btn variant="ghost" type="button" onClick={() => setCreateOpen(false)}>Cancel</Btn>
            <Btn type="submit" loading={saving}>Create User</Btn>
          </div>
        </form>
      </Modal>

      {/* Edit User Modal */}
      <Modal open={editOpen} onClose={() => setEditOpen(false)}
        title={`Edit — ${selected?.username}`} width={500}>
        <form onSubmit={handleEdit}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            {/* User Group first (drives userrole) */}
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="User Group">
                <select
                  value={editForm.usergroup}
                  onChange={e => {
                    const g = e.target.value
                    setEditForm(f => ({ ...f, usergroup: g, userrole: g }))
                  }}>
                  <option value="" disabled>— Select a group —</option>
                  {groups.map(g => (
                    <option key={g.id} value={g.name}>
                      {g.name} · {g.rollcount} {g.rollcount === 1 ? 'role' : 'roles'}
                    </option>
                  ))}
                  {/* If the user's current group no longer exists in the
                      groups list (deleted/renamed elsewhere), we still need
                      to show its current value so the edit modal doesn't
                      silently lose it. */}
                  {editForm.usergroup && !groups.some(g => g.name === editForm.usergroup) && (
                    <option value={editForm.usergroup}>
                      {editForm.usergroup} · (not in current group list)
                    </option>
                  )}
                </select>
              </Field>
            </div>

            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="User Role (from group)">
                <RoleDisplay roles={rolesFor(editForm.usergroup)} groupSelected={!!editForm.usergroup} />
              </Field>
            </div>

            <Field label="Email">
              <input type="email" value={editForm.email} onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))} />
            </Field>
            <Field label="Reporting To">
              <input value={editForm.reportingto} onChange={e => setEditForm(f => ({ ...f, reportingto: e.target.value }))} />
            </Field>
            {/* Roll No + Build Access + Debug Access — one row */}
            <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
              <Field label="Roll No">
                <input type="number" value={editForm.rollno} onChange={e => setEditForm(f => ({ ...f, rollno: parseInt(e.target.value, 10) || 1 }))} />
              </Field>
              {isSuperAdmin && (<>
              <Field label="Build Access">
                {(() => {
                  const buildCount = users.filter(u => u.build === 'T' && u.username !== selected?.username).length
                  const atLimit = devNoOfUsers > 0 && buildCount >= devNoOfUsers && editForm.build !== 'T'
                  return (
                    <>
                      <select value={editForm.build} onChange={e => setEditForm(f => ({ ...f, build: e.target.value }))}
                        disabled={atLimit}>
                        <option value="F">No</option>
                        <option value="T" disabled={atLimit}>Yes</option>
                      </select>
                      {devNoOfUsers > 0 && <div style={{ fontSize:11, color: buildCount >= devNoOfUsers ? '#dc2626' : 'var(--text3)', marginTop:3 }}>
                        {buildCount} / {devNoOfUsers} build users used
                      </div>}
                    </>
                  )
                })()}
              </Field>
              <Field label="🔍 Debug Access">
                <select value={(editForm as any).debug ?? 'F'}
                  onChange={e => setEditForm(f => ({ ...f, debug: e.target.value } as any))}
                  disabled={editForm.build !== 'T'}>
                  <option value="F">No</option>
                  <option value="T" disabled={editForm.build !== 'T'}>Yes</option>
                </select>
                {editForm.build !== 'T' && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 3 }}>Requires Build Access</div>}
              </Field>
              </>)}
            </div>
            {/* ── Yes/No toggles — 3 column layout ─────────────────── */}
            <div style={{ gridColumn: '1 / -1',
              display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px 16px',
              background: 'var(--bg3)', borderRadius: 8, padding: '14px 16px' }}>
              {([
                { key: 'application',      label: 'Application'        },
                { key: 'loginsession',     label: 'Login Session'      },
                { key: 'sms',              label: 'SMS'                },
                { key: 'captcha',          label: 'Captcha'            },
                { key: 'skiplogincontrol', label: 'Skip Login Control' },
                { key: 'chat',             label: 'Chat Access'        },
                { key: 'chatbot',          label: 'Chatbot Access'     },
                { key: 'appmfa',           label: '2FA (css-app)'      },
              ] as { key: keyof typeof editForm; label: string }[]).map(({ key, label }) => (
                <label key={key} style={{ display: 'flex', alignItems: 'center',
                  justifyContent: 'space-between', gap: 8, cursor: 'pointer',
                  padding: '6px 10px', borderRadius: 6,
                  background: editForm[key] === 'T' ? 'rgba(var(--accent-rgb),.08)' : 'var(--bg2)',
                  border: `1px solid ${editForm[key] === 'T' ? 'var(--accent)' : 'var(--border)'}`,
                  transition: 'all .15s' }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text)' }}>{label}</span>
                  <div onClick={() => setEditForm(f => ({ ...f, [key]: f[key] === 'T' ? 'F' : 'T' }))}
                    style={{ width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
                      background: editForm[key] === 'T' ? 'var(--accent)' : 'var(--border)',
                      position: 'relative', transition: 'background .2s', flexShrink: 0 }}>
                    <div style={{ position: 'absolute', top: 2,
                      left: editForm[key] === 'T' ? 18 : 2,
                      width: 16, height: 16, borderRadius: '50%', background: '#fff',
                      transition: 'left .2s', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
                  </div>
                </label>
              ))}
            </div>

            {/* Status — separate */}
            <Field label="Status">
              <select value={editForm.isactive} onChange={e => setEditForm(f => ({ ...f, isactive: e.target.value }))}>
                <option value="T">Active</option>
                <option value="F">Inactive</option>
              </select>
            </Field>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="New Password (leave blank to keep)">
                <input type="password" value={editForm.password} onChange={e => setEditForm(f => ({ ...f, password: e.target.value }))}
                  placeholder="••••••••" />
              </Field>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Default Page (optional)">
                <input value={(editForm as any).defaultpage ?? ''} onChange={e => setEditForm(f => ({ ...f, defaultpage: e.target.value } as any))}
                  placeholder="form:OrderEntry  or  report:Sales  or  cview:Customer  or  dashboard:Main" />
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
                  Format: <b>form:</b>FormName &nbsp;|&nbsp; <b>report:</b>ReportName &nbsp;|&nbsp; <b>cview:</b>ViewName &nbsp;|&nbsp; <b>dashboard:</b>Name
                </div>
              </Field>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
            <Btn variant="ghost" type="button" onClick={() => setEditOpen(false)}>Cancel</Btn>
            <Btn type="submit" loading={saving} variant="success">Save Changes</Btn>
          </div>
        </form>
      </Modal>

      {/* Delete Confirm */}
      <Confirm open={deleteOpen} onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete} loading={saving}
        message={`Delete "${selected?.username}" from ${selectedApp}.cssusers? This cannot be undone.`}
      />
      {mfaFor && selectedApp && (
        <UserMfaModal
          app={selectedApp}
          username={mfaFor}
          info={mfaOf(mfaFor)}
          build={users.find(u => u.username === mfaFor)?.build}
          appmfa={(users.find(u => u.username === mfaFor) as any)?.appmfa}
          onClose={() => setMfaFor(null)}
          onChanged={() => loadMfa(selectedApp)}
        />
      )}
    </div>
  )
}

// ── RoleDisplay ───────────────────────────────────────────────────────────────
// Read-only "field" that shows the role names a selected User Group expands
// to. Visually rendered as small Badge-style chips so it's clearly an output,
// not an editable input. Falls back to a placeholder when no group is picked
// or the picked group has zero roles.
function RoleDisplay({ roles, groupSelected }: { roles: string[]; groupSelected: boolean }) {
  if (!groupSelected) {
    return (
      <div style={{
        padding: '10px 12px', borderRadius: 6,
        background: 'var(--bg)', border: '1px dashed var(--border)',
        color: 'var(--text3)', fontSize: 12, fontStyle: 'italic',
      }}>
        Pick a group above to see its roles
      </div>
    )
  }
  if (roles.length === 0) {
    return (
      <div style={{
        padding: '10px 12px', borderRadius: 6,
        background: 'var(--bg)', border: '1px solid var(--border)',
        color: 'var(--text3)', fontSize: 12, fontStyle: 'italic',
      }}>
        This group has no roles assigned yet — login will grant no permissions.
      </div>
    )
  }
  return (
    <div style={{
      padding: '10px 12px', borderRadius: 6,
      background: 'var(--bg)', border: '1px solid var(--border)',
      display: 'flex', flexWrap: 'wrap', gap: 6,
    }}>
      {roles.map(r => (
        <span key={r} style={{
          fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600,
          padding: '3px 8px', borderRadius: 4,
          background: 'rgba(7,71,189,.15)', color: 'var(--accent)',
          border: '1px solid rgba(7,71,189,.3)',
        }}>
          {r}
        </span>
      ))}
    </div>
  )
}