/**
 * pages/PunchingMachine.tsx
 * Punching Machine Setup — devices, download logs, attendance viewer
 */

import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import api from '../api/client'
import { execPlugin, getAppProps, getPlugins } from '../api'
import { Btn, Badge, Modal, Field, PageHeader, Card, Table, Confirm } from '../components/ui'

// ── Types ─────────────────────────────────────────────────────────────────────

interface App { lable: string; dbtype?: string }

interface Device {
  device_id: string; name: string; location: string; ip: string
  port: number; comm_key: number; pull_mode: boolean; comm_type: string
  model: string; timeout: number; status: string; remarks: string
  last_pulled?: string; last_count?: number
}

interface AttRec {
  id: number; device_id: string; device_name?: string
  user_id: string; emp_code?: string
  punch_time: string; punch_type: number; verify_mode: number
  punchdate?: string; punchtime?: string
}

const EMPTY: Omit<Device, 'last_pulled' | 'last_count'> = {
  device_id: '', name: '', location: '', ip: '', port: 4370,
  comm_key: 0, pull_mode: false, comm_type: 'TCP/IP',
  model: '', timeout: 10, status: 'Active', remarks: '',
}

const MODELS = [
  'ESSL x990','ESSL E9','ESSL MB10','ESSL MB160',
  'ZKTeco K40','ZKTeco ZK4500','ZKTeco uFace800','Realtime T304','eSSL i9','Other',
]

const DB_ICONS: Record<string, string> = { postgres:'🐘', oracle:'🔶', mssql:'🪟', mysql:'🐬' }

const PUNCH_LABELS: Record<number, string> = {
  0:'Check-In', 1:'Check-Out', 2:'Break-Out', 3:'Break-In', 4:'OT-In', 5:'OT-Out', 15:'Attendance'
}
const PUNCH_COLORS: Record<number, string> = {
  0:'green', 1:'blue', 2:'amber', 3:'amber', 4:'gray', 5:'gray', 15:'gray'
}
// device verify codes (byte 26 of the log record): 1 Fingerprint, 15 Face, 0 / 3 Password, 2 / 4 Card
const VERIFY_LABELS: Record<number, string> = { 0:'Password', 1:'Fingerprint', 2:'Card', 3:'Password', 4:'Card', 15:'Face' }

function today()    { return new Date().toISOString().slice(0, 10) }
function monthStart() {
  const d = new Date(); d.setDate(1); return d.toISOString().slice(0, 10)
}
function fmtDate(d?: string) {
  if (!d) return '—'
  return new Date(d).toLocaleString('en-IN', {
    day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit',
    timeZone: 'Asia/Kolkata',
  })
}
function fmtDateTime(d: string) {
  return new Date(d).toLocaleString('en-IN', {
    day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit',
    timeZone: 'Asia/Kolkata',
  })
}
function statusColor(s: string) { return s === 'Active' ? 'green' : 'gray' }

// ── CSV / Excel export ────────────────────────────────────────────────────────

function toIST(d: string) {
  return new Date(d).toLocaleString('en-IN', {
    year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit',
    hour12: false, timeZone: 'Asia/Kolkata',
  }).replace(/(\d+)\/(\d+)\/(\d+),/, '$3-$2-$1')
}

// ── Attendance Summary (ESSL.SUMMARY) — one row per employee per IST day ─────
interface SumPunch { t: string; type: number; io: 'in' | 'out' | null; dup: boolean }
interface SumPair { in: string | null; out: string | null; hours: number }
interface SumRec {
  emp_id: string; punch_date: string; first_in: string; last_out: string
  total_punches: string | number; hours_present: string | number; devices?: string
  // In→Out pairs: by device In/Out state ('status') or in time order ('order'); repeats within 2 min marked dup
  punches?: SumPunch[]; pairs?: SumPair[]; pair_mode?: 'status' | 'order'
  valid_punches?: number; dup_count?: number; worked_hours?: number; break_hours?: number; missing_out?: boolean; missing_in?: boolean
}
/** "7.5" → "7h 30m" */
function fmtHours(h: string | number) {
  const n = Number(h); if (!isFinite(n) || n <= 0) return '0h 00m'
  let hh = Math.floor(n), mm = Math.round((n - hh) * 60); if (mm === 60) { hh++; mm = 0 }
  return `${hh}h ${String(mm).padStart(2, '0')}m`
}
/** "2026-12-07 09:05:00" → "09:05:00" */
const timeOf = (s?: string) => String(s ?? '').slice(11, 19) || '—'
const uniqDevices = (s?: string) => [...new Set(String(s ?? '').split(',').map(x => x.trim()).filter(Boolean))]

function exportSummaryCSV(rows: SumRec[], filename: string) {
  const header = 'Emp ID,Date,First In (IST),Last Out (IST),Punches,Repeats,Worked Hours,Break Hours,Span Hours,Missing Out,Missing In,Paired By,In-Out Pairs,Devices'
  const lines = rows.map(r => [
    r.emp_id, r.punch_date, timeOf(r.first_in), timeOf(r.last_out),
    r.total_punches, r.dup_count ?? 0, Number(r.worked_hours ?? 0).toFixed(2), Number(r.break_hours ?? 0).toFixed(2),
    Number(r.hours_present).toFixed(2), r.missing_out ? 'Yes' : '', r.missing_in ? 'Yes' : '',
    r.pair_mode === 'status' ? 'In/Out state' : 'Time order',
    (r.pairs ?? []).map(p => `${p.in ?? '?'}-${p.out ?? '?'}`).join(' '), uniqDevices(r.devices).join(' '),
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
  const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
}

function exportCSV(rows: AttRec[], filename: string) {
  const header = 'Device,User ID,Emp Code,Punch Date,Punch Time (IST),Punch Type,Verify Mode'
  const lines = rows.map(r =>
    [
      r.device_name || r.device_id,
      r.user_id,
      r.emp_code || '',
      r.punchdate || toIST(r.punch_time).slice(0, 10),
      r.punchtime || toIST(r.punch_time).slice(11, 19),
      PUNCH_LABELS[r.punch_type] ?? r.punch_type,
      VERIFY_LABELS[r.verify_mode] ?? r.verify_mode,
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
  )
  const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
}

// ── Main component ────────────────────────────────────────────────────────────

export default function PunchingMachine() {
  const [apps, setApps]             = useState<App[]>([])
  const [selectedApp, setSelectedApp] = useState('')
  const [devices, setDevices]       = useState<Device[]>([])
  const [loadingApps, setLoadingApps] = useState(true)
  const [loadingDevices, setLoadingDevices] = useState(false)
  const [dbReady, setDbReady]       = useState<Record<string, boolean>>({})
  const [pluginActive, setPluginActive] = useState<boolean | null>(null)  // false = plugin uninstalled
  // device modal state
  const [addOpen, setAddOpen]   = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [delOpen, setDelOpen]   = useState(false)
  const [selected, setSelected] = useState<Device | null>(null)
  const [form, setForm]         = useState({ ...EMPTY })
  const [saving, setSaving]     = useState(false)
  const [deleting, setDeleting] = useState(false)

  // test/pull state
  const [testing, setTesting]       = useState<string | null>(null)
  const [testResult, setTestResult] = useState<Record<string, 'ok' | 'fail'>>({})

  // ── Download panel state ─────────────────────────────────────────────────
  const [dlDevice, setDlDevice]     = useState('ALL')
  const [dlFrom, setDlFrom]         = useState(monthStart())
  const [dlTo, setDlTo]             = useState(today())
  const [pulling, setPulling]       = useState(false)
  const [pullResult, setPullResult] = useState<string>('')

  // ── Attendance viewer state ──────────────────────────────────────────────
  const [viewDevice, setViewDevice] = useState('ALL')
  const [viewFrom, setViewFrom]     = useState(monthStart())
  const [viewTo, setViewTo]         = useState(today())
  const [viewEmp, setViewEmp]       = useState('')
  const [attRows, setAttRows]       = useState<AttRec[]>([])
  const [attTotal, setAttTotal]     = useState(0)
  const [attPage, setAttPage]       = useState(1)
  const [loadingAtt, setLoadingAtt] = useState(false)
  const PAGE_SIZE = 200

  // ── Attendance Summary state ─────────────────────────────────────────────
  const [sumDevice, setSumDevice]   = useState('ALL')
  const [sumFrom, setSumFrom]       = useState(monthStart())
  const [sumTo, setSumTo]           = useState(today())
  const [sumEmp, setSumEmp]         = useState('')
  const [sumRows, setSumRows]       = useState<SumRec[]>([])
  const [sumDone, setSumDone]       = useState(false)
  const [loadingSum, setLoadingSum] = useState(false)
  const [sumOpen, setSumOpen]       = useState<Set<string>>(new Set())   // rows with the punch list shown
  const toggleSum = (k: string) => setSumOpen(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })

  // ── Load apps (only those with esslEnabled = true in Security settings) ─────
  useEffect(() => {
    api.get('/api/v3/app/apps')
      .then(async ({ data }: any) => {
        const allApps: App[] = data.apps || []
        const checks = await Promise.all(
          allApps.map(async app => {
            try {
              const { data: pd } = await getAppProps(app.lable)
              const esslEnabled = pd?.appprops?.others?.esslEnabled
              // undefined = never configured, true = enabled, false = explicitly disabled
              return { app, esslEnabled }
            } catch { return { app, esslEnabled: undefined } }
          })
        )
        const neverConfigured = checks.every(c => c.esslEnabled === undefined)
        const enabled = checks.filter(c => c.esslEnabled === true).map(c => c.app)
        // If nobody has ever configured eSSL → show all apps (first-time setup)
        // If at least one app has been configured → show only enabled ones
        setApps(neverConfigured ? allApps : enabled)
      })
      .catch(() => toast.error('Failed to load applications'))
      .finally(() => setLoadingApps(false))
  }, [])

  // ── Load devices ─────────────────────────────────────────────────────────
  // Check plugin is active on mount
  useEffect(() => {
    getPlugins()
      .then(({ data }) => {
        const essl = (data.data || []).find((p: any) => p.id === 'com.css.essl')
        setPluginActive(essl?.status === 'Running')
      })
      .catch(() => setPluginActive(false))
  }, [])

  const loadDevices = useCallback(async (app: string) => {
    if (!app) return
    setLoadingDevices(true)
    try {
      if (!dbReady[app]) {
        const init = await execPlugin(app, 'com.css.essl', 'ESSL.INIT_DB', {})
        if (!init.data.status) {
          setPluginActive(false); setLoadingDevices(false); return
        }
        setDbReady(prev => ({ ...prev, [app]: true }))
      }
      const { data } = await execPlugin(app, 'com.css.essl', 'ESSL.DEVICE_LIST', {})
      if (!data.status) {
        setPluginActive(false); return
      }
      setPluginActive(true)
      setDevices(data.data || [])
    } catch { toast.error('Failed to load devices') }
    finally { setLoadingDevices(false) }
  }, [dbReady])

  useEffect(() => {
    if (selectedApp) loadDevices(selectedApp)
    else setDevices([])
  }, [selectedApp, loadDevices])

  // ── Form helpers ─────────────────────────────────────────────────────────
  const patch = (k: keyof typeof EMPTY, v: any) => setForm(f => ({ ...f, [k]: v }))

  const openAdd = () => { setForm({ ...EMPTY }); setAddOpen(true) }
  const openEdit = (dev: Device) => {
    setSelected(dev)
    setForm({
      device_id: dev.device_id, name: dev.name, location: dev.location || '',
      ip: dev.ip || '', port: dev.port || 4370, comm_key: dev.comm_key || 0,
      pull_mode: dev.pull_mode || false, comm_type: dev.comm_type || 'TCP/IP',
      model: dev.model || '', timeout: dev.timeout || 10,
      status: dev.status || 'Active', remarks: dev.remarks || '',
    })
    setEditOpen(true)
  }

  const saveDevice = async (isEdit: boolean) => {
    if (!form.device_id.trim()) return toast.error('Machine ID is required')
    if (!form.name.trim())      return toast.error('Machine Name is required')
    if (!form.ip.trim())        return toast.error('IP Address is required')
    setSaving(true)
    try {
      const param = {
        device_id: form.device_id.trim(), name: form.name.trim(),
        location: form.location.trim(), ip: form.ip.trim(),
        port: Number(form.port) || 4370, comm_key: Number(form.comm_key) || 0,
        pull_mode: form.pull_mode,
        remarks: JSON.stringify({
          comm_type: form.comm_type, model: form.model,
          timeout: form.timeout, status: form.status, remarks: form.remarks,
        }),
      }
      const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.DEVICE_ADD', param)
      if (!data.status) throw new Error(data.message)
      toast.success(isEdit ? 'Device updated' : 'Device added')
      isEdit ? setEditOpen(false) : setAddOpen(false)
      loadDevices(selectedApp)
    } catch (e: any) { toast.error(e.message || 'Save failed') }
    finally { setSaving(false) }
  }

  const deleteDevice = async () => {
    if (!selected) return
    setDeleting(true)
    try {
      await execPlugin(selectedApp, 'com.css.essl', 'ESSL.DEVICE_DELETE', { device_id: selected.device_id })
      toast.success('Device removed'); setDelOpen(false); loadDevices(selectedApp)
    } catch { toast.error('Delete failed') }
    finally { setDeleting(false) }
  }

  // ── Test connection ───────────────────────────────────────────────────────
  const testConnection = async (dev: Device) => {
    setTesting(dev.device_id)
    setTestResult(prev => { const n = { ...prev }; delete n[dev.device_id]; return n })
    try {
      const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.PULL', { device_id: dev.device_id })
      if (data.status) {
        setTestResult(prev => ({ ...prev, [dev.device_id]: 'ok' }))
        toast.success(`${dev.name} — ${data.data?.total ?? 0} records pulled, ${data.data?.inserted ?? 0} new saved`)
      } else throw new Error(data.message)
    } catch (e: any) {
      setTestResult(prev => ({ ...prev, [dev.device_id]: 'fail' }))
      toast.error(`Connection failed: ${e.message}`)
    } finally { setTesting(null) }
  }

  // ── Pull / Download logs ──────────────────────────────────────────────────
  const pullLogs = async () => {
    if (!selectedApp) return
    setPulling(true); setPullResult('')
    try {
      if (dlDevice === 'ALL') {
        const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.PULL_ALL', {
          from_date: dlFrom, to_date: dlTo,
        })
        if (data.status) {
          const results: any[] = data.data || []
          const total    = results.reduce((s: number, r: any) => s + (r.total || 0), 0)
          const inserted = results.reduce((s: number, r: any) => s + (r.inserted || 0), 0)
          const errors   = results.filter((r: any) => r.status === 'error')
          setPullResult(`✅ All devices: ${total} records pulled, ${inserted} new saved${errors.length ? ` | ⚠️ ${errors.length} device(s) failed` : ''}`)
          toast.success(`Downloaded from ${results.length} device(s)`)
        } else throw new Error(data.message)
      } else {
        const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.PULL', {
          device_id: dlDevice, from_date: dlFrom, to_date: dlTo,
        })
        if (data.status) {
          setPullResult(`✅ ${dlDevice}: ${data.data?.total ?? 0} records pulled, ${data.data?.inserted ?? 0} new saved`)
          toast.success(data.message)
        } else throw new Error(data.message)
      }
      loadDevices(selectedApp)
    } catch (e: any) {
      setPullResult(`❌ ${e.message}`)
      toast.error(e.message)
    } finally { setPulling(false) }
  }

  // ── View attendance records ───────────────────────────────────────────────
  const loadAttendance = async (page = 1) => {
    if (!selectedApp) return
    setLoadingAtt(true)
    try {
      const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.ATTENDANCE', {
        from_date:  viewFrom,
        to_date:    viewTo,
        emp_id:     viewEmp,
        device_id:  viewDevice === 'ALL' ? '' : viewDevice,
        page,
        page_size:  PAGE_SIZE,
      })
      if (data.status) {
        setAttRows(data.data || [])
        setAttTotal(data.total || 0)
        setAttPage(page)
      } else throw new Error(data.message)
    } catch (e: any) { toast.error(e.message) }
    finally { setLoadingAtt(false) }
  }

  // ── Attendance Summary ───────────────────────────────────────────────────
  const loadSummary = async () => {
    if (!selectedApp) return
    if (sumFrom && sumTo && sumFrom > sumTo) { toast.error('From Date is after To Date'); return }
    setLoadingSum(true)
    try {
      const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.SUMMARY', {
        from_date: sumFrom, to_date: sumTo, emp_id: sumEmp.trim(),
        device_id: sumDevice === 'ALL' ? '' : sumDevice,
      })
      if (!data.status) throw new Error(data.message)
      setSumRows(data.data || []); setSumDone(true); setSumOpen(new Set())
    } catch (e: any) { toast.error(e.message || 'Summary failed') }
    finally { setLoadingSum(false) }
  }
  // another application → its own summary
  useEffect(() => { setSumRows([]); setSumDone(false); setSumDevice('ALL') }, [selectedApp])

  // ── Download all records for export ──────────────────────────────────────
  const downloadAllForExport = async (fmt: 'csv') => {
    if (!selectedApp) return
    toast('Preparing export…')
    try {
      const { data } = await execPlugin(selectedApp, 'com.css.essl', 'ESSL.ATTENDANCE', {
        from_date: viewFrom, to_date: viewTo,
        emp_id: viewEmp,
        device_id: viewDevice === 'ALL' ? '' : viewDevice,
        page: 1, page_size: 50000,
      })
      if (!data.status) throw new Error(data.message)
      const rows: AttRec[] = data.data || []
      if (!rows.length) { toast.error('No records to export'); return }
      const fname = `attendance_${viewFrom}_${viewTo}.csv`
      exportCSV(rows, fname)
      toast.success(`Exported ${rows.length} records`)
    } catch (e: any) { toast.error(e.message) }
  }

  // ── Enriched device rows ─────────────────────────────────────────────────
  const parseRemarks = (raw?: string) => {
    try { if (raw) return JSON.parse(raw) } catch { /**/ }
    return { comm_type:'TCP/IP', model:'', timeout:10, status:'Active', remarks:'' }
  }
  const rows = devices.map(d => ({ ...d, ...parseRemarks(d.remarks) }))

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="animate-in">
      <PageHeader
        title="Punching Machine"
        subtitle="Manage ESSL / ZKTeco biometric devices and download attendance logs"
        action={selectedApp && pluginActive === true ? <Btn onClick={openAdd}>＋ Add Device</Btn> : undefined} />

      {/* ── App selector ──────────────────────────────────────────────────── */}
      <Card style={{ marginBottom: 24, padding: 20 }}>
        <div style={{ display:'flex', alignItems:'center', gap:16, flexWrap:'wrap' }}>
          <div style={{ fontSize:13, fontWeight:600, color:'var(--text2)', whiteSpace:'nowrap' }}>Application</div>
          <div style={{ display:'flex', gap:10, flexWrap:'wrap' }}>
            {loadingApps ? (
              <span style={{ color:'var(--text3)', fontSize:13 }}>Loading…</span>
            ) : apps.map(app => (
              <button key={app.lable} onClick={() => setSelectedApp(app.lable)} style={{
                padding:'6px 14px', borderRadius:6, border:'1px solid',
                borderColor: selectedApp===app.lable ? 'var(--accent)' : 'var(--border)',
                background:  selectedApp===app.lable ? 'rgba(7,71,189,0.10)' : 'var(--bg3)',
                color:       selectedApp===app.lable ? 'var(--accent)' : 'var(--text2)',
                fontWeight:  selectedApp===app.lable ? 700 : 500,
                fontSize:13, cursor:'pointer', display:'flex', alignItems:'center', gap:6, transition:'all .15s',
              }}>
                <span>{DB_ICONS[app.dbtype||'postgres']||'🗄'}</span>{app.lable}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {!selectedApp ? (
        <Card>
          <div style={{ padding:'64px 24px', textAlign:'center', color:'var(--text3)', fontSize:14 }}>
            <div style={{ fontSize:40, marginBottom:12 }}>🖐</div>
            Select an application above to manage its biometric devices
          </div>
        </Card>
      ) :  pluginActive === false ? (
        <Card>
          <div style={{ padding:'48px 24px', textAlign:'center' }}>
            <div style={{ fontSize:40, marginBottom:12 }}>⚠️</div>
            <div style={{ fontSize:16, fontWeight:700, color:'var(--danger)', marginBottom:8 }}>
              ESSL Biometric Plugin Not Installed
            </div>
            <div style={{ fontSize:13, color:'var(--text3)', marginBottom:20 }}>
              The <strong>com.css.essl</strong> plugin is not active. Your registered devices and attendance data are safe.
            </div>
            <a href="/admin/plugins" style={{
              display:'inline-block', padding:'9px 20px', borderRadius:'var(--radius)',
              background:'var(--accent)', color:'#fff', fontWeight:600, fontSize:13,
              textDecoration:'none',
            }}>
              Go to Plugins → Install ESSL Biometric
            </a>
          </div>
        </Card>
      ) : (<>

        {/* ── Device table ────────────────────────────────────────────────── */}
        {loadingDevices ? (
          <Card style={{ marginBottom:24 }}>
            <div style={{ padding:'48px', textAlign:'center', color:'var(--text3)' }}>Loading devices…</div>
          </Card>
        ) : (
          <Card style={{ marginBottom:24 }}>
            {/* Stats */}
            <div style={{ display:'flex', gap:0, borderBottom:'1px solid var(--border)' }}>
              {[
                { label:'Total Devices', value: rows.length },
                { label:'Active',        value: rows.filter(r => r.status==='Active').length },
                { label:'Inactive',      value: rows.filter(r => r.status==='Inactive').length },
              ].map((s,i) => (
                <div key={i} style={{ flex:1, padding:'14px 20px', borderRight: i<2 ? '1px solid var(--border)' : 'none' }}>
                  <div style={{ fontSize:22, fontWeight:800, fontFamily:'var(--font-head)', color:'var(--text)' }}>{s.value}</div>
                  <div style={{ fontSize:11, color:'var(--text3)', marginTop:2 }}>{s.label}</div>
                </div>
              ))}
            </div>

            <Table
              empty="No devices registered — click Add Device to get started"
              cols={[
                {
                  key:'name', label:'Device',
                  render:(_v,row) => (
                    <div>
                      <div style={{ fontWeight:600, fontSize:13 }}>{row.name}</div>
                      <div style={{ fontSize:11, color:'var(--text3)', fontFamily:'var(--font-mono)', marginTop:2 }}>ID: {row.device_id}</div>
                    </div>
                  ),
                },
                {
                  key:'ip', label:'Network',
                  render:(_v,row) => (
                    <div>
                      <div style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{row.ip}:{row.port}</div>
                      <div style={{ fontSize:11, color:'var(--text3)', marginTop:2 }}>{row.comm_type||'TCP/IP'}</div>
                    </div>
                  ),
                },
                { key:'model',    label:'Model',    render:(_v,row) => row.model||'—' },
                { key:'location', label:'Location', render:(_v,row) => row.location||'—' },
                { key:'status',   label:'Status',   render:(_v,row) => <Badge color={statusColor(row.status)}>{row.status}</Badge> },
                {
                  key:'last_pulled', label:'Last Pulled',
                  render:(_v,row) => (
                    <div>
                      <div style={{ fontSize:12 }}>{fmtDate(row.last_pulled)}</div>
                      {row.last_count != null && (
                        <div style={{ fontSize:11, color:'var(--text3)' }}>{row.last_count} records</div>
                      )}
                    </div>
                  ),
                },
                {
                  key:'_actions', label:'Actions',
                  render:(_v,row) => {
                    const res = testResult[row.device_id]
                    return (
                      <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                        <Btn
                          size="sm"
                          variant={res==='ok' ? 'success' : res==='fail' ? 'danger' : 'ghost'}
                          loading={testing===row.device_id}
                          onClick={() => testConnection(row)}
                          title="Test & Pull All Records"
                        >
                          {res==='ok' ? '✓ OK' : res==='fail' ? '✕ Fail' : '⚡ Test'}
                        </Btn>
                        <Btn size="sm" variant="ghost" onClick={() => openEdit(row)}>Edit</Btn>
                        <Btn size="sm" variant="danger" onClick={() => { setSelected(row); setDelOpen(true) }}>✕</Btn>
                      </div>
                    )
                  },
                },
              ]}
              rows={rows}
            />
          </Card>
        )}

        {/* ── Download Logs Panel ──────────────────────────────────────────── */}
        <Card style={{ marginBottom:24 }}>
          <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', fontFamily:'var(--font-head)', fontWeight:700, fontSize:15 }}>
            ⬇ Download Attendance Logs
          </div>
          <div style={{ padding:20 }}>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 160px 160px auto', gap:12, alignItems:'flex-end', flexWrap:'wrap' }}>
              {/* Device selector */}
              <Field label="Device">
                <select value={dlDevice} onChange={e => setDlDevice(e.target.value)}>
                  <option value="ALL">All Devices</option>
                  {devices.map(d => <option key={d.device_id} value={d.device_id}>{d.name} ({d.device_id})</option>)}
                </select>
              </Field>
              {/* Date from */}
              <Field label="From Date">
                <input type="date" value={dlFrom} onChange={e => setDlFrom(e.target.value)} />
              </Field>
              {/* Date to */}
              <Field label="To Date">
                <input type="date" value={dlTo} onChange={e => setDlTo(e.target.value)} />
              </Field>
              {/* Pull button */}
              <div style={{ marginBottom:16 }}>
                <Btn onClick={pullLogs} loading={pulling} style={{ whiteSpace:'nowrap' }}>
                  ⬇ Download Now
                </Btn>
              </div>
            </div>

            {/* Quick date presets */}
            <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom: pullResult ? 12 : 0 }}>
              {[
                { label:'Today',        from: today(),       to: today() },
                { label:'Yesterday',    from: (() => { const d=new Date(); d.setDate(d.getDate()-1); return d.toISOString().slice(0,10) })(), to: (() => { const d=new Date(); d.setDate(d.getDate()-1); return d.toISOString().slice(0,10) })() },
                { label:'This Week',    from: (() => { const d=new Date(); d.setDate(d.getDate()-d.getDay()); return d.toISOString().slice(0,10) })(), to: today() },
                { label:'This Month',   from: monthStart(),  to: today() },
                { label:'Last 3 Months',from: (() => { const d=new Date(); d.setMonth(d.getMonth()-3); return d.toISOString().slice(0,10) })(), to: today() },
                { label:'All Records',  from: '2020-01-01',  to: today() },
              ].map(p => (
                <button key={p.label} onClick={() => { setDlFrom(p.from); setDlTo(p.to) }} style={{
                  padding:'4px 10px', borderRadius:6, border:'1px solid var(--border)',
                  background:'var(--bg3)', color:'var(--text2)', fontSize:12, cursor:'pointer',
                  transition:'all .15s',
                }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor='var(--accent)'; e.currentTarget.style.color='var(--accent)' }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor='var(--border)'; e.currentTarget.style.color='var(--text2)' }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Result message */}
            {pullResult && (
              <div style={{
                marginTop:12, padding:'10px 14px', borderRadius:'var(--radius)',
                background: pullResult.startsWith('✅') ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                border: `1px solid ${pullResult.startsWith('✅') ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'}`,
                color: pullResult.startsWith('✅') ? 'var(--success)' : 'var(--danger)',
                fontSize:13, fontWeight:600,
              }}>
                {pullResult}
              </div>
            )}
          </div>
        </Card>

        {/* ── Attendance Records Viewer ────────────────────────────────────── */}
        <Card>
          <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <div style={{ fontFamily:'var(--font-head)', fontWeight:700, fontSize:15 }}>
              📋 Attendance Records
              {attTotal > 0 && (
                <span style={{ marginLeft:10, fontSize:12, fontWeight:500, color:'var(--text3)' }}>
                  {attTotal.toLocaleString()} records
                </span>
              )}
            </div>
            <div style={{ display:'flex', gap:8 }}>
              {attRows.length > 0 && (
                <Btn size="sm" variant="ghost" onClick={() => downloadAllForExport('csv')}>
                  ↓ Export CSV
                </Btn>
              )}
            </div>
          </div>

          {/* Filter row */}
          <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', display:'grid', gridTemplateColumns:'1fr 150px 150px 150px auto', gap:12, alignItems:'flex-end' }}>
            <Field label="Device">
              <select value={viewDevice} onChange={e => setViewDevice(e.target.value)}>
                <option value="ALL">All Devices</option>
                {devices.map(d => <option key={d.device_id} value={d.device_id}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="From Date">
              <input type="date" value={viewFrom} onChange={e => setViewFrom(e.target.value)} />
            </Field>
            <Field label="To Date">
              <input type="date" value={viewTo} onChange={e => setViewTo(e.target.value)} />
            </Field>
            <Field label="Employee ID">
              <input value={viewEmp} onChange={e => setViewEmp(e.target.value)} placeholder="Filter by ID…" />
            </Field>
            <div style={{ marginBottom:16 }}>
              <Btn onClick={() => loadAttendance(1)} loading={loadingAtt}>
                🔍 Search
              </Btn>
            </div>
          </div>

          {/* Quick presets for viewer */}
          <div style={{ padding:'8px 20px', borderBottom:'1px solid var(--border)', display:'flex', gap:8, flexWrap:'wrap' }}>
            {[
              { label:'Today',       from:today(),      to:today() },
              { label:'This Week',   from:(() => { const d=new Date(); d.setDate(d.getDate()-d.getDay()); return d.toISOString().slice(0,10) })(), to:today() },
              { label:'This Month',  from:monthStart(), to:today() },
              { label:'Last Month',  from:(() => { const d=new Date(); d.setDate(1); d.setMonth(d.getMonth()-1); return d.toISOString().slice(0,10) })(),
                                     to:  (() => { const d=new Date(); d.setDate(0); return d.toISOString().slice(0,10) })() },
              { label:'All',         from:'2020-01-01', to:today() },
            ].map(p => (
              <button key={p.label} onClick={() => { setViewFrom(p.from); setViewTo(p.to) }} style={{
                padding:'3px 10px', borderRadius:6, border:'1px solid var(--border)',
                background:'var(--bg3)', color:'var(--text2)', fontSize:11, cursor:'pointer', transition:'all .15s',
              }}
                onMouseEnter={e => { e.currentTarget.style.borderColor='var(--accent)'; e.currentTarget.style.color='var(--accent)' }}
                onMouseLeave={e => { e.currentTarget.style.borderColor='var(--border)'; e.currentTarget.style.color='var(--text2)' }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Table */}
          <Table
            empty={loadingAtt ? 'Loading…' : 'No records — use the Download panel above to pull logs from devices, then Search here'}
            cols={[
              { key:'user_id',    label:'User ID',   render:(_v,r) => <span style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{r.user_id}</span> },
              { key:'emp_code',   label:'Emp Code',  render:(_v,r) => r.emp_code || <span style={{ color:'var(--text3)' }}>—</span> },
              { key:'device_name',label:'Device',    render:(_v,r) => r.device_name || r.device_id },
              {
                key:'punch_time', label:'Date & Time',
                render:(_v,r) => {
                  const display = (r.punchdate && r.punchtime)
                    ? `${r.punchdate} ${r.punchtime}`
                    : fmtDateTime(r.punch_time)
                  return <span style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{display}</span>
                },
              },
              {
                key:'punch_type', label:'Punch',
                render:(_v,r) => (
                  <Badge color={PUNCH_COLORS[r.punch_type]||'gray'}>
                    {PUNCH_LABELS[r.punch_type] ?? `Type ${r.punch_type}`}
                  </Badge>
                ),
              },
              {
                key:'verify_mode', label:'Method',
                render:(_v,r) => (
                  <span style={{ fontSize:12, color:'var(--text2)' }}>
                    {VERIFY_LABELS[r.verify_mode] ?? `Mode ${r.verify_mode}`}
                  </span>
                ),
              },
            ]}
            rows={attRows}
          />

          {/* Pagination */}
          {attTotal > PAGE_SIZE && (
            <div style={{ padding:'12px 20px', borderTop:'1px solid var(--border)', display:'flex', gap:8, alignItems:'center', justifyContent:'space-between' }}>
              <span style={{ fontSize:12, color:'var(--text3)' }}>
                Showing {((attPage-1)*PAGE_SIZE)+1}–{Math.min(attPage*PAGE_SIZE, attTotal)} of {attTotal.toLocaleString()}
              </span>
              <div style={{ display:'flex', gap:6 }}>
                <Btn size="sm" variant="ghost" disabled={attPage<=1} onClick={() => loadAttendance(attPage-1)}>← Prev</Btn>
                <span style={{ padding:'6px 10px', fontSize:12, color:'var(--text2)' }}>Page {attPage} of {Math.ceil(attTotal/PAGE_SIZE)}</span>
                <Btn size="sm" variant="ghost" disabled={attPage*PAGE_SIZE>=attTotal} onClick={() => loadAttendance(attPage+1)}>Next →</Btn>
              </div>
            </div>
          )}
        </Card>

        {/* ── Attendance Summary — first in / last out per employee per day ── */}
        <Card>
          <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <div style={{ fontFamily:'var(--font-head)', fontWeight:700, fontSize:15 }}>
              🕘 Attendance Summary
              {sumRows.length > 0 && (
                <span style={{ marginLeft:10, fontSize:12, fontWeight:500, color:'var(--text3)' }}>
                  {sumRows.length.toLocaleString()} employee-days · {new Set(sumRows.map(r => r.emp_id)).size} employees
                </span>
              )}
            </div>
            {sumRows.length > 0 && (
              <Btn size="sm" variant="ghost" onClick={() => { exportSummaryCSV(sumRows, `attendance_summary_${sumFrom}_${sumTo}.csv`); toast.success(`Exported ${sumRows.length} rows`) }}>
                ↓ Export CSV
              </Btn>
            )}
          </div>

          {/* Filter row */}
          <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--border)', display:'grid', gridTemplateColumns:'1fr 150px 150px 150px auto', gap:12, alignItems:'flex-end' }}>
            <Field label="Device">
              <select value={sumDevice} onChange={e => setSumDevice(e.target.value)} aria-label="Summary device">
                <option value="ALL">All Devices</option>
                {devices.map(d => <option key={d.device_id} value={d.device_id}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="From Date">
              <input type="date" value={sumFrom} onChange={e => setSumFrom(e.target.value)} aria-label="Summary from date" />
            </Field>
            <Field label="To Date">
              <input type="date" value={sumTo} onChange={e => setSumTo(e.target.value)} aria-label="Summary to date" />
            </Field>
            <Field label="Employee ID">
              <input value={sumEmp} onChange={e => setSumEmp(e.target.value)} placeholder="All employees" aria-label="Summary employee ID"
                onKeyDown={e => { if (e.key === 'Enter') loadSummary() }} />
            </Field>
            <div style={{ marginBottom:16 }}>
              <Btn onClick={loadSummary} loading={loadingSum}>📊 Show Summary</Btn>
            </div>
          </div>

          {/* Quick presets */}
          <div style={{ padding:'8px 20px', borderBottom:'1px solid var(--border)', display:'flex', gap:8, flexWrap:'wrap', alignItems:'center' }}>
            {[
              { label:'Today',       from:today(),      to:today() },
              { label:'Yesterday',   from:(() => { const d=new Date(); d.setDate(d.getDate()-1); return d.toISOString().slice(0,10) })(),
                                     to:  (() => { const d=new Date(); d.setDate(d.getDate()-1); return d.toISOString().slice(0,10) })() },
              { label:'This Week',   from:(() => { const d=new Date(); d.setDate(d.getDate()-d.getDay()); return d.toISOString().slice(0,10) })(), to:today() },
              { label:'This Month',  from:monthStart(), to:today() },
              { label:'Last Month',  from:(() => { const d=new Date(); d.setDate(1); d.setMonth(d.getMonth()-1); return d.toISOString().slice(0,10) })(),
                                     to:  (() => { const d=new Date(); d.setDate(0); return d.toISOString().slice(0,10) })() },
            ].map(p => (
              <button key={p.label} onClick={() => { setSumFrom(p.from); setSumTo(p.to) }} style={{
                padding:'3px 10px', borderRadius:6, border:'1px solid var(--border)',
                background:'var(--bg3)', color:'var(--text2)', fontSize:11, cursor:'pointer', transition:'all .15s',
              }}
                onMouseEnter={e => { e.currentTarget.style.borderColor='var(--accent)'; e.currentTarget.style.color='var(--accent)' }}
                onMouseLeave={e => { e.currentTarget.style.borderColor='var(--border)'; e.currentTarget.style.color='var(--text2)' }}
              >
                {p.label}
              </button>
            ))}
            <span style={{ marginLeft:'auto', fontSize:11, color:'var(--text3)' }}>
              Worked = sum of In→Out pairs (device In/Out state; time order when it is missing or all In / all Out) · repeats within 2 min ignored · Break = gaps between pairs
            </span>
          </div>

          <Table
            empty={loadingSum ? 'Loading…' : sumDone ? 'No punches in this period' : 'Choose a period and click Show Summary'}
            cols={[
              { key:'emp_id',     label:'Emp ID', render:(_v,r) => <span style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{r.emp_id}</span> },
              { key:'punch_date', label:'Date',   render:(_v,r) => <span style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{r.punch_date}</span> },
              { key:'first_in',   label:'First In', render:(_v,r) => <span style={{ fontFamily:'var(--font-mono)', fontSize:12, color:'var(--green, #16a34a)' }}>{timeOf(r.first_in)}</span> },
              { key:'last_out',   label:'Last Out', render:(_v,r) => Number(r.total_punches) > 1
                  ? <span style={{ fontFamily:'var(--font-mono)', fontSize:12, color:'var(--accent)' }}>{timeOf(r.last_out)}</span>
                  : <span style={{ fontSize:12, color:'var(--text3)' }} title="Only one punch this day">—</span> },
              { key:'total_punches', label:'Punches', render:(_v,r) => {
                  const k = `${r.emp_id}|${r.punch_date}`, open = sumOpen.has(k)
                  return (
                    <div>
                      <button type="button" onClick={() => toggleSum(k)} aria-expanded={open} aria-label={`Punch list of ${r.emp_id} on ${r.punch_date}`}
                        title="Show every punch and the In→Out pairs"
                        style={{ background:'none', border:'1px solid var(--border)', borderRadius:6, padding:'2px 8px', fontSize:12, cursor:'pointer', color:'var(--text)' }}>
                        {open ? '▾' : '▸'} {r.total_punches}{r.dup_count ? <span style={{ color:'var(--text3)' }}> ({r.dup_count} repeat)</span> : null}
                      </button>
                      {open && (
                        <div style={{ marginTop:8, display:'flex', flexDirection:'column', gap:6, minWidth:260 }}>
                          <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
                            {(r.punches ?? []).map((p: SumPunch, i: number) => (
                              <span key={i} title={p.dup ? 'Repeat within 2 min — ignored' : p.io ? (p.io === 'in' ? 'Device state: In' : 'Device state: Out') : 'No device In/Out state'}
                                style={{ fontFamily:'var(--font-mono)', fontSize:11, padding:'1px 6px', borderRadius:4, background:'var(--bg3)',
                                  color: p.dup ? 'var(--text3)' : 'var(--text)', textDecoration: p.dup ? 'line-through' : 'none' }}>
                                {p.t}{p.io && r.pair_mode === 'status'
                                  ? <b style={{ marginLeft:4, color: p.io === 'in' ? 'var(--green, #16a34a)' : 'var(--accent)' }}>{p.io === 'in' ? 'IN' : 'OUT'}</b> : null}
                              </span>
                            ))}
                          </div>
                          {(r.pairs ?? []).map((p: SumPair, i: number) => (
                            <div key={i} style={{ fontFamily:'var(--font-mono)', fontSize:11, color:'var(--text2)' }}>
                              {p.in ? <span style={{ color:'var(--green, #16a34a)' }}>{p.in}</span> : <span style={{ color:'var(--amber, #d97706)' }}>no In</span>}
                              {' → '}
                              {p.out ? <span style={{ color:'var(--accent)' }}>{p.out}</span> : <span style={{ color:'var(--amber, #d97706)' }}>no Out</span>}
                              {p.in && p.out ? <> · {fmtHours(p.hours)}</> : null}
                            </div>
                          ))}
                          <div style={{ fontSize:10, color:'var(--text3)' }}>
                            Paired by {r.pair_mode === 'status' ? 'device In/Out state' : 'time order (no usable device In/Out state)'}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                } },
              { key:'worked_hours', label:'Worked', render:(_v,r) => (r.valid_punches ?? Number(r.total_punches)) <= 1
                  ? <Badge color="amber">Single punch</Badge>
                  : <span style={{ display:'inline-flex', alignItems:'center', gap:6 }} title={`Span (Last Out − First In): ${fmtHours(r.hours_present)}`}>
                      <span style={{ fontFamily:'var(--font-mono)', fontSize:12, fontWeight:600 }}>{fmtHours(r.worked_hours ?? r.hours_present)}</span>
                      {r.missing_out && <Badge color="amber">Missing Out</Badge>}
                      {r.missing_in && <Badge color="amber">Missing In</Badge>}
                    </span> },
              { key:'break_hours', label:'Break', render:(_v,r) => Number(r.break_hours) > 0
                  ? <span style={{ fontFamily:'var(--font-mono)', fontSize:12, color:'var(--text2)' }}>{fmtHours(r.break_hours ?? 0)}</span>
                  : <span style={{ fontSize:12, color:'var(--text3)' }}>—</span> },
              { key:'devices', label:'Devices', render:(_v,r) => (
                  <span style={{ fontSize:12, color:'var(--text2)' }}>
                    {uniqDevices(r.devices).map(id => devices.find(d => d.device_id === id)?.name || id).join(', ')}
                  </span>
                ) },
            ]}
            rows={sumRows}
          />
        </Card>

      </>)}

      {/* ── Add / Edit Modal ─────────────────────────────────────────────── */}
      {(addOpen || editOpen) && (
        <DeviceModal
          title={editOpen ? 'Edit Device' : 'Add Biometric Device'}
          form={form} patch={patch} saving={saving}
          onClose={() => { setAddOpen(false); setEditOpen(false) }}
          onSave={() => saveDevice(editOpen)}
          isEdit={editOpen}
        />
      )}

      <Confirm
        open={delOpen} onClose={() => setDelOpen(false)}
        onConfirm={deleteDevice} loading={deleting}
        message={`Remove device "${selected?.name}" (${selected?.device_id})? Attendance logs will be retained.`}
      />
    </div>
  )
}

// ── Device form modal ─────────────────────────────────────────────────────────

interface DeviceModalProps {
  title:string; form:typeof EMPTY; patch:(k:keyof typeof EMPTY,v:any)=>void
  saving:boolean; onClose:()=>void; onSave:()=>void; isEdit:boolean
}

function DeviceModal({ title, form, patch, saving, onClose, onSave, isEdit }: DeviceModalProps) {
  return (
    <Modal open title={title} onClose={onClose} width={560}>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <Field label="Machine Name *">
          <input value={form.name} onChange={e => patch('name', e.target.value)} placeholder="e.g. Main Gate" />
        </Field>
        <Field label="Machine ID *">
          <input value={form.device_id} onChange={e => patch('device_id', e.target.value.replace(/\s/g,''))}
            placeholder="e.g. D001" disabled={isEdit} style={isEdit?{opacity:0.6}:{}} />
        </Field>
      </div>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 120px', gap:16 }}>
        <Field label="Machine IP Address *">
          <input value={form.ip} onChange={e => patch('ip', e.target.value.trim())} placeholder="192.168.1.201" />
        </Field>
        <Field label="Port Number">
          <input type="number" value={form.port} onChange={e => patch('port', parseInt(e.target.value,10)||4370)} placeholder="4370" />
        </Field>
      </div>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <Field label="Communication Type">
          <select value={form.comm_type} onChange={e => patch('comm_type', e.target.value)}>
            <option>TCP/IP</option><option>UDP</option>
          </select>
        </Field>
        <Field label="Communication Key">
          <input type="number" value={form.comm_key} onChange={e => patch('comm_key', parseInt(e.target.value,10)||0)} placeholder="0 (default)" />
        </Field>
      </div>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <Field label="Device Model">
          <select value={form.model} onChange={e => patch('model', e.target.value)}>
            <option value="">— Select model —</option>
            {MODELS.map(m => <option key={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="Connection Timeout (sec)">
          <input type="number" value={form.timeout} onChange={e => patch('timeout', parseInt(e.target.value,10)||10)} placeholder="10" min={5} max={60} />
        </Field>
      </div>
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <Field label="Location / Branch">
          <input value={form.location} onChange={e => patch('location', e.target.value)} placeholder="e.g. HO – Ground Floor" />
        </Field>
        <Field label="Status">
          <select value={form.status} onChange={e => patch('status', e.target.value)}>
            <option>Active</option><option>Inactive</option>
          </select>
        </Field>
      </div>
      <Field label="Mode">
        <div style={{ display:'flex', gap:16 }}>
          {[{ v:false, label:'⬇ Pull (server connects to device)' }, { v:true, label:'⬆ Push (device pushes to server)' }].map(opt => (
            <label key={String(opt.v)} style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', fontSize:13, color:'var(--text2)' }}>
              <input type="radio" checked={form.pull_mode===opt.v} onChange={() => patch('pull_mode', opt.v)}
                style={{ width:'auto', accentColor:'var(--accent)' }} />
              {opt.label}
            </label>
          ))}
        </div>
      </Field>
      <Field label="Remarks (optional)">
        <textarea value={form.remarks} onChange={e => patch('remarks', e.target.value)}
          placeholder="Any notes about this device…" rows={2} style={{ resize:'vertical' }} />
      </Field>
      <div style={{ display:'flex', gap:10, justifyContent:'flex-end', marginTop:8, paddingTop:16, borderTop:'1px solid var(--border)' }}>
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn onClick={onSave} loading={saving}>{isEdit ? 'Save Changes' : 'Add Device'}</Btn>
      </div>
    </Modal>
  )
}