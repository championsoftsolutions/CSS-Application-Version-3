import { useState, useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { getLicStatus, uploadLicence } from '../api'
import { PageHeader, Card, Btn } from '../components/ui'
import EnvConfigPanel from '../components/EnvConfigPanel'

interface LicInfo { valid: boolean; message: string; data: Record<string,any> }
interface LicStatus { developer: LicInfo; application: LicInfo }

const fmtDate = (d?: string) => d ? new Date(d).toLocaleDateString() : '—'
const fmtVal  = (v: any) => (v === undefined || v === null || v === '') ? '—' : String(v)

function LicCard({ title, info, icon }: { title: string; info: LicInfo; icon: string }) {
  const fields = [
    { label: 'Status',       val: info.valid ? '✅ Valid' : '❌ Invalid' },
    { label: 'Expires',      val: fmtDate(info.data.expDate) },
    { label: 'Users',        val: fmtVal(info.data.noOfUsers) },
    { label: 'Applications', val: fmtVal(info.data.noOfApplications) },
    ...(info.message ? [{ label: 'Message', val: info.message }] : []),
  ]
  return (
    <Card style={{ padding: 24 }}>
      <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:16 }}>
        <div style={{ width:42, height:42, borderRadius:10,
          background: info.valid ? 'rgba(34,197,94,.15)' : 'rgba(239,68,68,.15)',
          display:'flex', alignItems:'center', justifyContent:'center', fontSize:20 }}>
          {icon}
        </div>
        <div>
          <div style={{ fontWeight:700, fontSize:15 }}>{title}</div>
          <div style={{ fontSize:11, color: info.valid ? '#16a34a' : '#dc2626', fontWeight:600 }}>
            {info.valid ? 'Licensed' : 'Invalid'}
          </div>
        </div>
      </div>
      <div style={{ display:'grid', gap:6 }}>
        {fields.map(f => (
          <div key={f.label} style={{ display:'flex', justifyContent:'space-between',
            fontSize:13, padding:'6px 0', borderBottom:'1px solid var(--border)' }}>
            <span style={{ color:'var(--text3)' }}>{f.label}</span>
            <span style={{ fontWeight:500 }}>{f.val}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}

export default function LicMgr() {
  const [tab, setTab]             = useState<'licence' | 'env'>('env')
  const [status, setStatus]       = useState<LicStatus | null>(null)
  const [loading, setLoading]     = useState(true)
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver]   = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const loadStatus = () => {
    setLoading(true)
    getLicStatus()
      .then((r: any) => setStatus(r.data))
      .catch(() => toast.error('Failed to load licence status'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { loadStatus() }, [])

  const handleFile = async (file: File) => {
    if (!file.name.endsWith('.json')) return toast.error('Please select a .json licence file')
    setUploading(true)
    const tid = toast.loading('Uploading licence…')
    try {
      const { data } = await uploadLicence(file)
      toast.success(data.message, { id: tid })
      setStatus({ developer: data.developer, application: data.application })
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Upload failed', { id: tid })
    } finally { setUploading(false) }
  }

  return (
    <div className="animate-in">
      <PageHeader title="Licence" subtitle="View and update CSS Platform V3 licence" />
      <div style={{ display:'flex', gap:6, marginBottom:16, borderBottom:'1px solid var(--border)' }}>
        {([['env','⚙ Server Settings (.env)'],['licence','🔑 Licence']] as const).map(([k,l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} style={{
            padding:'9px 16px', background:'transparent', cursor:'pointer', fontSize:13, fontWeight:700,
            color: tab===k ? 'var(--text)' : 'var(--text2)', border:'none',
            borderBottom: tab===k ? '2px solid var(--accent)' : '2px solid transparent', marginBottom:-1,
          }}>{l}</button>
        ))}
      </div>
      {tab === 'env' && <EnvConfigPanel alwaysOpen />}
      {tab === 'licence' && (<>

      <Card style={{ marginBottom:24, padding:24 }}>
        <div style={{ fontSize:14, fontWeight:600, marginBottom:12 }}>Update Licence File</div>
        <div
          onClick={() => fileRef.current?.click()}
          onDragOver={e => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f) }}
          style={{ border:`2px dashed ${dragOver ? 'var(--accent)' : 'var(--border)'}`,
            borderRadius:10, padding:'28px 20px', textAlign:'center', cursor:'pointer',
            transition:'all .15s' }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🔑</div>
          <div style={{ fontWeight:600, marginBottom:4 }}>Drop licence.json here or click to browse</div>
          <div style={{ fontSize:12, color:'var(--text3)' }}>JSON only · Previous licence backed up automatically</div>
        </div>
        <input ref={fileRef} type="file" accept=".json" style={{ display:'none' }}
          onChange={e => e.target.files?.[0] && handleFile(e.target.files[0])} />
        <div style={{ display:'flex', justifyContent:'flex-end', marginTop:12 }}>
          <Btn loading={uploading} onClick={() => fileRef.current?.click()}>⬆ Upload Licence</Btn>
        </div>
      </Card>

      {loading ? (
        <div style={{ color:'var(--text3)', padding:32, textAlign:'center' }}>Loading…</div>
      ) : status ? (
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:20 }}>
          <LicCard title="Developer Licence"   info={status.developer}   icon="🛠" />
          <LicCard title="Application Licence" info={status.application} icon="⬡" />
        </div>
      ) : null}
      </>)}
    </div>
  )
}