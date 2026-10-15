import { useState, useEffect, useCallback } from 'react'
import api from '../api/client'
import toast from 'react-hot-toast'

interface App { lable: string }
interface PromptTemplate {
  id: number
  name: string
  prompt: string
}
interface FieldMapping {
  id: number
  key: string
  caption: string | null
  modeofentry: string
  sql: string
  autoselect: boolean
  exp: string | null
  // Fill mode
  fillsource: string | null
  filltarget: string | null
  // AutoGenerate mode
  sourcecolumn: string | null
  seqcolumn: string | null
  // Field properties
  readonly: boolean
  hidden: boolean
  // Reference
  isreference: boolean
  reftable: string | null
  reffield: string | null
}

const DEFAULT_MAPPINGS: FieldMapping[] = [
  { id:1,  key:'company',    caption:null, modeofentry:'Select', sql:'select companyid,companyname,companycode from company order by 2', autoselect:true,  exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:2,  key:'branch',    caption:null,  modeofentry:'Select', sql:'select branchid,branchname,branchcode from branch a,company a1 where a.company=a1.companyid and a1.companyname=:company order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:3,  key:'finyear',    caption:null, modeofentry:'Select', sql:'select fyid,fyname from finyear order by 2', autoselect:true,  exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:4,  key:'party',    caption:null,   modeofentry:'Select', sql:'select partyid,partyname,partycode from party order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:5,  key:'supplier',   caption:null, modeofentry:'Select', sql:'select supplierid,suppliername,suppliercode from supplier order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:6,  key:'customer',   caption:null, modeofentry:'Select', sql:'select customerid,customername,customercode from customer order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:7,  key:'item',    caption:null,    modeofentry:'Select', sql:'select itemid,itemname,itemcode,uom from item order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:8,  key:'uom',    caption:null,     modeofentry:'Select', sql:'select uomid,uomname,uomcode from uom order by 2', autoselect:true,  exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:9,  key:'taxcode',    caption:null, modeofentry:'Select', sql:'select taxcodeid,taxcodename,taxpct from taxcode order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:10, key:'currency',   caption:null, modeofentry:'Select', sql:'select currencyid,currencyname,currencycode from currency order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:11, key:'department', caption:null, modeofentry:'Select', sql:'select deptid,deptname from department order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:12, key:'category',   caption:null, modeofentry:'Select', sql:'select categoryid,categoryname from category order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:13, key:'warehouse',  caption:null, modeofentry:'Select', sql:'select warehouseid,warehousename from warehouse order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:14, key:'employee',   caption:null, modeofentry:'Select', sql:'select empid,empname,empcode from employee order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
  { id:15, key:'account',    caption:null, modeofentry:'Select', sql:'select accountid,accountname,accountcode from accounts order by 2', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null },
]

const STORAGE_KEY = (app: string) => `css_ai_mappings_${app}`
const MODES = ['Select','Input','Fill','AutoGenerate','Calculation']

// ── Styles ────────────────────────────────────────────────────────────────────
const thS: any = { padding:'8px 10px', textAlign:'left', fontWeight:700, fontSize:11, color:'#6b7280', textTransform:'uppercase', letterSpacing:'0.05em', background:'#f9fafb', borderBottom:'1px solid #e5e7eb', whiteSpace:'nowrap' }
const tdS: any = { padding:'6px 8px', fontSize:12, color:'#111', borderBottom:'1px solid #f3f4f6', verticalAlign:'top' }
const btnSave: any    = { border:'none', borderRadius:4, padding:'5px 12px', background:'#16a34a', color:'#fff', fontSize:12, cursor:'pointer', fontWeight:600 }
const btnCancel: any  = { border:'1px solid #e5e7eb', borderRadius:4, padding:'5px 10px', background:'#fff', color:'#6b7280', fontSize:12, cursor:'pointer' }
const inpS: any = (color='#d1d5db') => ({ width:'100%', border:`1px solid ${color}`, borderRadius:4, padding:'5px 7px', fontSize:12, outline:'none', boxSizing:'border-box' as any, marginBottom:3 })
const labelS: any = { fontSize:10, fontWeight:600, color:'#6b7280', display:'block', marginBottom:2 }

// ── Mode-specific extra fields ────────────────────────────────────────────────
function ModeFields({ mode, data, onChange, color='#d1d5db' }: { mode: string; data: any; onChange: (k: string, v: any) => void; color?: string }) {
  if (mode === 'Select') return (
    <div>
      <label style={labelS}>SQL Query</label>
      <input value={data.sql||''} onChange={(e: any) => onChange('sql', e.target.value)}
        placeholder="select id,name from table order by 2" style={inpS(color)} />
      <div style={{ display:'flex', gap:16, marginTop:5, flexWrap:'wrap' }}>
        <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
          <input type="checkbox" checked={!!data.autoselect} onChange={(e: any) => onChange('autoselect', e.target.checked)} />
          <span>Auto Select</span>
        </label>
        <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
          <input type="checkbox" checked={!!data.isreference} onChange={(e: any) => onChange('isreference', e.target.checked)} />
          <span style={{ fontWeight:600 }}>Is Reference</span>
        </label>
        <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
          <input type="checkbox" checked={!!data.readonly} onChange={(e: any) => onChange('readonly', e.target.checked)} />
          <span>Readonly</span>
        </label>
        <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
          <input type="checkbox" checked={!!data.hidden} onChange={(e: any) => onChange('hidden', e.target.checked)} />
          <span>Hidden</span>
        </label>
      </div>
      {data.isreference && (
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:6, marginTop:5 }}>
          <div>
            <label style={labelS}>Reference Table</label>
            <input value={data.reftable||''} onChange={(e: any) => onChange('reftable', e.target.value)}
              placeholder="e.g. company" style={inpS(color)} />
          </div>
          <div>
            <label style={labelS}>Reference Field</label>
            <input value={data.reffield||''} onChange={(e: any) => onChange('reffield', e.target.value)}
              placeholder="e.g. companyid" style={inpS(color)} />
          </div>
        </div>
      )}
    </div>
  )

  if (mode === 'Fill') return (
    <div>
      <label style={labelS}>Fill Source (from field)</label>
      <input value={data.fillsource||''} onChange={(e: any) => onChange('fillsource', e.target.value)}
        placeholder="e.g. company" style={inpS(color)} />
      <label style={{...labelS, marginTop:4}}>Fill Target (to field)</label>
      <input value={data.filltarget||''} onChange={(e: any) => onChange('filltarget', e.target.value)}
        placeholder="e.g. companyname" style={inpS(color)} />
      <ReadonlyHidden data={data} onChange={onChange} />
    </div>
  )

  if (mode === 'AutoGenerate') return (
    <div>
      <label style={labelS}>Source Column (prefix expression)</label>
      <input value={data.sourcecolumn||''} onChange={(e: any) => onChange('sourcecolumn', e.target.value)}
        placeholder="e.g. 'PO'" style={inpS(color)} />
      <label style={{...labelS, marginTop:4}}>Sequence Column (format)</label>
      <input value={data.seqcolumn||''} onChange={(e: any) => onChange('seqcolumn', e.target.value)}
        placeholder="e.g. YYYY-####" style={inpS(color)} />
      <ReadonlyHidden data={data} onChange={onChange} />
    </div>
  )

  if (mode === 'Calculation') return (
    <div>
      <label style={labelS}>Expression</label>
      <input value={data.exp||''} onChange={(e: any) => onChange('exp', e.target.value)}
        placeholder="e.g. qty * rate" style={inpS(color)} />
      <ReadonlyHidden data={data} onChange={onChange} />
    </div>
  )

  // Input mode — Expression + SQL + Readonly/Hidden
  return (
    <div>
      <label style={labelS}>Expression (optional)</label>
      <input value={data.exp||''} onChange={(e: any) => onChange('exp', e.target.value)}
        placeholder="e.g. qty * rate" style={inpS(color)} />
      <label style={{...labelS, marginTop:4}}>SQL (optional)</label>
      <input value={data.sql||''} onChange={(e: any) => onChange('sql', e.target.value)}
        placeholder="e.g. select ..." style={inpS(color)} />
      <ReadonlyHidden data={data} onChange={onChange} />
    </div>
  )
}

function ReadonlyHidden({ data, onChange }: { data: any; onChange: (k: string, v: any) => void }) {
  return (
    <div style={{ display:'flex', gap:16, marginTop:6 }}>
      <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
        <input type="checkbox" checked={!!data.readonly} onChange={(e: any) => onChange('readonly', e.target.checked)} />
        <span style={{ color:'#374151' }}>Readonly</span>
      </label>
      <label style={{ fontSize:11, display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
        <input type="checkbox" checked={!!data.hidden} onChange={(e: any) => onChange('hidden', e.target.checked)} />
        <span style={{ color:'#374151' }}>Hidden</span>
      </label>
    </div>
  )
}

// ── Row display ───────────────────────────────────────────────────────────────
function ModeDisplay({ row }: { row: FieldMapping }) {
  if (row.modeofentry === 'Select') return (
    <span style={{ fontFamily:'monospace', fontSize:11 }} title={row.sql}>
      {(row.sql||'').length > 50 ? (row.sql||'').slice(0,50)+'...' : (row.sql||'—')}
      {row.autoselect && <span style={{ marginLeft:4, color:'#16a34a', fontSize:10 }}>✓ auto</span>}
      {row.isreference && <span style={{ marginLeft:4, background:'#ede9fe', color:'#7c3aed', fontSize:10, padding:'1px 4px', borderRadius:3, fontWeight:600 }}>REF:{row.reftable}</span>}
    </span>
  )
  if (row.modeofentry === 'Fill') return (
    <span style={{ fontSize:11 }}>
      <span style={{ color:'#6b7280' }}>Source:</span> <b>{row.fillsource||'—'}</b>
      {' → '}
      <span style={{ color:'#6b7280' }}>Target:</span> <b>{row.filltarget||'—'}</b>
    </span>
  )
  if (row.modeofentry === 'AutoGenerate') return (
    <span style={{ fontSize:11 }}>
      <span style={{ color:'#6b7280' }}>Src:</span> <b>{row.sourcecolumn||'—'}</b>
      {' | '}
      <span style={{ color:'#6b7280' }}>Seq:</span> <b>{row.seqcolumn||'—'}</b>
    </span>
  )
  if (row.modeofentry === 'Calculation') return (
    <span style={{ fontFamily:'monospace', fontSize:11 }}>{row.exp||'—'}</span>
  )
  return <span style={{ color:'#9ca3af', fontSize:11 }}>—</span>
}

function PropBadges({ row }: { row: FieldMapping }) {
  return (
    <span style={{ display:'inline-flex', gap:4, marginLeft:6 }}>
      {row.readonly && <span style={{ background:'#fef3c7', color:'#92400e', fontSize:10, padding:'1px 5px', borderRadius:3, fontWeight:600 }}>RO</span>}
      {row.hidden  && <span style={{ background:'#f3f4f6', color:'#6b7280', fontSize:10, padding:'1px 5px', borderRadius:3, fontWeight:600 }}>HID</span>}
    </span>
  )
}

// ── Edit Row ──────────────────────────────────────────────────────────────────
function EditRow({ row, onSave, onCancel }: { row: FieldMapping; onSave: (r: FieldMapping) => void; onCancel: () => any }) {
  const [key,  setKey]  = useState(row.key)
  const [caption, setCaption] = useState(row.caption ?? '')
  const [mode, setMode] = useState(row.modeofentry)
  const [data, setData] = useState<any>({
    sql: row.sql, autoselect: row.autoselect, exp: row.exp,
    fillsource: row.fillsource, filltarget: row.filltarget,
    sourcecolumn: row.sourcecolumn, seqcolumn: row.seqcolumn,
    readonly: row.readonly, hidden: row.hidden,
    isreference: row.isreference, reftable: row.reftable, reffield: row.reffield,
  })

  const handleData = (k: string, v: any) => setData((p: any) => ({ ...p, [k]: v }))
  const save = () => onSave({ ...row, key, caption: caption.trim() || null, modeofentry: mode, ...data })

  return (
    <tr style={{ background:'#eff6ff' }}>
      <td style={tdS}><span style={{ color:'#9ca3af', fontSize:11 }}>{row.id}</span></td>
      <td style={tdS}>
        <input value={key} onChange={(e: any) => setKey(e.target.value)}
          style={inpS('#93c5fd')} placeholder="key" />
      </td>
      <td style={tdS}>
        <input value={caption} onChange={(e: any) => setCaption(e.target.value)}
          style={inpS('#93c5fd')} placeholder="caption (optional)" />
      </td>
      <td style={tdS}>
        <select value={mode} onChange={(e: any) => setMode(e.target.value)}
          style={{ ...inpS('#93c5fd'), marginBottom:0 }}>
          {MODES.map(m => <option key={m}>{m}</option>)}
        </select>
      </td>
      <td style={tdS}>
        <ModeFields mode={mode} data={data} onChange={handleData} color='#93c5fd' />
      </td>
      <td style={tdS}>
        <div style={{ display:'flex', gap:6, paddingTop:2 }}>
          <button onClick={save} style={btnSave}>✓ Save</button>
          <button onClick={onCancel} style={btnCancel}>✕</button>
        </div>
      </td>
    </tr>
  )
}

// ── Add Row ───────────────────────────────────────────────────────────────────
function AddRow({ onSave, onCancel, nextId }: { onSave: (r: FieldMapping) => void; onCancel: () => any; nextId: number }) {
  const [key,  setKey]  = useState('')
  const [caption, setCaption] = useState('')
  const [mode, setMode] = useState('Select')
  const [data, setData] = useState<any>({ sql:'', autoselect:false, exp:null, fillsource:null, filltarget:null, sourcecolumn:null, seqcolumn:null, readonly:false, hidden:false, isreference:false, reftable:null, reffield:null })

  const handleData = (k: string, v: any) => setData((p: any) => ({ ...p, [k]: v }))
  const save = () => {
    if (!key.trim()) { toast.error('Key is required'); return }
    onSave({ id: nextId, key, caption: caption.trim() || null, modeofentry: mode, ...data })
  }

  return (
    <tr style={{ background:'#f0fdf4' }}>
      <td style={tdS}><span style={{ color:'#9ca3af' }}>*</span></td>
      <td style={tdS}>
        <input value={key} onChange={(e: any) => setKey(e.target.value)}
          placeholder="e.g. company" style={inpS()} />
      </td>
      <td style={tdS}>
        <input value={caption} onChange={(e: any) => setCaption(e.target.value)}
          placeholder="caption (optional)" style={inpS()} />
      </td>
      <td style={tdS}>
        <select value={mode} onChange={(e: any) => setMode(e.target.value)}
          style={{ ...inpS(), marginBottom:0 }}>
          {MODES.map(m => <option key={m}>{m}</option>)}
        </select>
      </td>
      <td style={tdS}>
        <ModeFields mode={mode} data={data} onChange={handleData} />
      </td>
      <td style={tdS}>
        <div style={{ display:'flex', gap:6, paddingTop:2 }}>
          <button onClick={save} style={btnSave}>✓ Add</button>
          <button onClick={onCancel} style={btnCancel}>✕</button>
        </div>
      </td>
    </tr>
  )
}

// ── Template Form ─────────────────────────────────────────────────────────────
function TemplateForm({ tpl, onSave, onCancel }: { tpl: PromptTemplate; onSave: (t: PromptTemplate) => void; onCancel: () => void }) {
  const [name, setName]     = useState(tpl.name)
  const [prompt, setPrompt] = useState(tpl.prompt)
  const save = () => {
    if (!name.trim()) { alert('Template name is required'); return }
    if (!prompt.trim()) { alert('Prompt description is required'); return }
    onSave({ ...tpl, name: name.trim(), prompt: prompt.trim() })
  }
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
      <div>
        <label style={{ fontSize:11, fontWeight:600, color:'#374151', display:'block', marginBottom:3 }}>Template Name *</label>
        <input value={name} onChange={(e: any) => setName(e.target.value)} placeholder="e.g. Payable Advance"
          style={{ width:'100%', padding:'7px 10px', border:'1px solid #d1d5db', borderRadius:6, fontSize:13, fontFamily:'inherit', boxSizing:'border-box' as any }} />
      </div>
      <div>
        <label style={{ fontSize:11, fontWeight:600, color:'#374151', display:'block', marginBottom:3 }}>Prompt Description *</label>
        <textarea value={prompt} onChange={(e: any) => setPrompt(e.target.value)}
          placeholder={'e.g. Create Payable Advance\nin Header company,branch,voucher_date,finyear,voucher_type,vapproval\nin Grid party,amount,narration'}
          rows={5} style={{ width:'100%', padding:'7px 10px', border:'1px solid #d1d5db', borderRadius:6, fontSize:12, fontFamily:'monospace', resize:'vertical', boxSizing:'border-box' as any }} />
      </div>
      <div style={{ display:'flex', gap:8 }}>
        <button onClick={save} style={{ border:'none', borderRadius:6, padding:'6px 16px', background:'#16a34a', color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>✓ Save</button>
        <button onClick={onCancel} style={{ border:'1px solid #d1d5db', borderRadius:6, padding:'6px 12px', background:'#fff', fontSize:12, cursor:'pointer', fontFamily:'inherit' }}>✕ Cancel</button>
      </div>
    </div>
  )
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function AIAgentAdmin() {
  const [apps, setApps]       = useState<App[]>([])
  const [selApp, setSelApp]   = useState('')
  const [rows, setRows]       = useState<FieldMapping[]>([])
  const [editId, setEditId]   = useState<number | null>(null)
  const [addMode, setAddMode] = useState(false)
  const [search, setSearch]   = useState('')
  const [activeTab, setActiveTab] = useState<'mappings' | 'templates'>('mappings')
  const [templates, setTemplates] = useState<PromptTemplate[]>([])
  const [editTplId, setEditTplId] = useState<number | null>(null)
  const [addTplMode, setAddTplMode] = useState(false)
  const primary = '#0747bd'

  useEffect(() => {
    api.get('/api/v3/app/apps').then(({ data }: { data: any }) => {
      setApps(data.apps || data || [])
    }).catch(() => {})
  }, [])

  const [saveLoading, setSaveLoading] = useState(false)

  const loadMappings = useCallback(async (app: string) => {
    try {
      const { data } = await api.get(`/api/ai/mappings/${app}`)
      if (data.mappings && data.mappings.length > 0) {
        setRows(data.mappings)
      } else {
        setRows(DEFAULT_MAPPINGS.map(m => ({ ...m })))
      }
      setTemplates(data.templates || [])
    } catch {
      setRows(DEFAULT_MAPPINGS.map(m => ({ ...m })))
      setTemplates([])
    }
  }, [])

  useEffect(() => { if (selApp) loadMappings(selApp) }, [selApp, loadMappings])

  const save = async (updated: FieldMapping[], updatedTpl?: PromptTemplate[]) => {
    setRows(updated)
    if (updatedTpl !== undefined) setTemplates(updatedTpl)
    setSaveLoading(true)
    try {
      await api.post(`/api/ai/mappings/${selApp}`, { mappings: updated, templates: updatedTpl ?? templates })
      toast.success('Saved to server!')
    } catch {
      toast.error('Save failed')
    } finally {
      setSaveLoading(false)
    }
  }

  const saveTemplates = async (updatedTpl: PromptTemplate[]) => {
    setTemplates(updatedTpl)
    setSaveLoading(true)
    try {
      await api.post(`/api/ai/mappings/${selApp}`, { mappings: rows, templates: updatedTpl })
      toast.success('Templates saved!')
    } catch {
      toast.error('Save failed')
    } finally {
      setSaveLoading(false)
    }
  }

  const filtered = rows.filter((r: FieldMapping) =>
    r.key.toLowerCase().includes(search.toLowerCase()) ||
    r.modeofentry.toLowerCase().includes(search.toLowerCase()) ||
    (r.sql||'').toLowerCase().includes(search.toLowerCase())
  )

  const nextId = Math.max(0, ...rows.map((r: FieldMapping) => r.id)) + 1

  const modeColor: any = { Select:'#dbeafe', Fill:'#fef3c7', AutoGenerate:'#dcfce7', Calculation:'#f3e8ff', Input:'#f3f4f6' }
  const modeTColor: any = { Select:'#1d4ed8', Fill:'#92400e', AutoGenerate:'#166534', Calculation:'#7c3aed', Input:'#374151' }

  return (
    <div style={{ padding:24, fontFamily:"'Outfit',sans-serif", height:'100%', overflowY:'auto', boxSizing:'border-box' as any }}>
      {/* Header */}
      <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:20 }}>
        <div style={{ width:36, height:36, borderRadius:8, background:`linear-gradient(135deg,${primary},#6366f1)`, display:'flex', alignItems:'center', justifyContent:'center', fontSize:18 }}>✨</div>
        <div>
          <h2 style={{ margin:0, fontSize:18, fontWeight:700, color:'#111' }}>AI Form Builder — Field Mappings</h2>
          <p style={{ margin:0, fontSize:12, color:'#6b7280' }}>Configure field key → mode mappings used by AI Prompt Builder in css-app</p>
        </div>
      </div>

      {/* App selector */}
      <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, padding:16, marginBottom:16, display:'flex', alignItems:'center', gap:12 }}>
        <label style={{ fontSize:13, fontWeight:600, color:'#374151', whiteSpace:'nowrap' }}>Select Application:</label>
        <select value={selApp} onChange={(e: any) => setSelApp(e.target.value)}
          style={{ border:'1px solid #d1d5db', borderRadius:6, padding:'6px 10px', fontSize:13, fontFamily:'inherit', outline:'none', minWidth:220 }}>
          <option value=''>-- Select Application --</option>
          {apps.map((a: any, i: number) => <option key={i} value={a.lable}>{a.lable}</option>)}
        </select>
        {selApp && <span style={{ fontSize:12, color:'#16a34a', fontWeight:600 }}>✓ {selApp}</span>}
      </div>

      {!selApp ? (
        <div style={{ textAlign:'center', padding:60, color:'#9ca3af' }}>
          <div style={{ fontSize:40, marginBottom:12 }}>✨</div>
          <div style={{ fontSize:16, fontWeight:600, color:'#374151', marginBottom:4 }}>Select an Application</div>
          <div style={{ fontSize:13 }}>Choose an application to manage AI field mappings</div>
        </div>
      ) : (
        <>
          {/* Tabs */}
          <div style={{ display:'flex', gap:0, marginBottom:16, borderBottom:'2px solid #e5e7eb' }}>
            {(['mappings','templates'] as const).map(tab => (
              <button key={tab} onClick={() => setActiveTab(tab)}
                style={{ padding:'8px 20px', border:'none', borderBottom: activeTab===tab ? `2px solid ${primary}` : '2px solid transparent',
                  background:'none', fontSize:13, fontWeight:600, cursor:'pointer', fontFamily:'inherit',
                  color: activeTab===tab ? primary : '#6b7280', marginBottom:-2 }}>
                {tab === 'mappings' ? '🗂 Field Mappings' : '📝 Prompt Templates'}
              </button>
            ))}
          </div>

          {activeTab === 'mappings' && (<>
          {/* Toolbar */}
          <div style={{ display:'flex', gap:8, marginBottom:12, alignItems:'center', flexWrap:'wrap' }}>
            <input value={search} onChange={(e: any) => setSearch(e.target.value)} placeholder="Search key, mode or SQL..."
              style={{ border:'1px solid #d1d5db', borderRadius:6, padding:'6px 10px', fontSize:12, outline:'none', width:220 }} />
            <button onClick={() => { setAddMode(true); setEditId(null) }}
              style={{ border:'none', borderRadius:6, padding:'6px 14px', background:primary, color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>
              + Add New Key
            </button>
            <button onClick={() => { if (!confirm('Reset to defaults?')) return; save(DEFAULT_MAPPINGS.map(m => ({...m}))) }}
              style={{ border:'1px solid #e5e7eb', borderRadius:6, padding:'6px 12px', background:'#fff', color:'#374151', fontSize:12, cursor:'pointer', fontFamily:'inherit' }}>
              ↺ Reset Defaults
            </button>
            <button onClick={() => {
              const blob = new Blob([JSON.stringify(rows,null,2)], {type:'application/json'})
              const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
              a.download = `ai_mappings_${selApp}.json`; a.click()
            }} style={{ border:'1px solid #e5e7eb', borderRadius:6, padding:'6px 12px', background:'#fff', color:'#374151', fontSize:12, cursor:'pointer', fontFamily:'inherit' }}>
              ⬇ Export JSON
            </button>
            <span style={{ marginLeft:'auto', fontSize:12, color:'#6b7280' }}>{filtered.length} mappings</span>
          </div>

          {/* Grid */}
          <div style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:10, overflow:'hidden', maxHeight:'calc(100vh - 320px)', overflowY:'auto' }}>
            <div style={{ overflowX:'auto' }}>
              <table style={{ width:'100%', borderCollapse:'collapse' }}>
                <thead>
                  <tr>
                    <th style={{...thS, width:30}}>#</th>
                    <th style={{...thS, width:120}}>Key</th>
                    <th style={{...thS, width:140}}>Caption</th>
                    <th style={{...thS, width:130}}>Mode of Entry</th>
                    <th style={thS}>Details</th>
                    <th style={{...thS, width:100}}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {addMode && (
                    <AddRow nextId={nextId} onSave={r => { save([...rows, r]); setAddMode(false) }} onCancel={() => setAddMode(false)} />
                  )}
                  {filtered.map((row: FieldMapping, i: number) =>
                    editId === row.id ? (
                      <EditRow
                        {...{key:'edit_'+row.id} as any}
                        row={row}
                        onSave={r => { save(rows.map((x: FieldMapping) => x.id===r.id?r:x)); setEditId(null) }}
                        onCancel={() => setEditId(null)}
                      />
                    ) : (
                      <tr key={row.id} style={{ background: i%2===0?'#fff':'#fafafa' }}>
                        <td style={tdS}><span style={{ color:'#9ca3af', fontSize:11 }}>{i+1}</span></td>
                        <td style={tdS}><span style={{ fontWeight:700, color:primary, fontFamily:'monospace', fontSize:13 }}>{row.key}</span><PropBadges row={row} /></td>
                        <td style={tdS}><span style={{ fontSize:12, color:'#374151' }}>{row.caption || <span style={{ color:'#9ca3af' }}>—</span>}</span></td>
                        <td style={tdS}>
                          <span style={{ background: modeColor[row.modeofentry]||'#f3f4f6', color: modeTColor[row.modeofentry]||'#374151', padding:'3px 8px', borderRadius:4, fontSize:11, fontWeight:600, whiteSpace:'nowrap' as any }}>
                            {row.modeofentry}
                          </span>
                        </td>
                        <td style={tdS}><ModeDisplay row={row} /></td>
                        <td style={tdS}>
                          <div style={{ display:'flex', gap:4 }}>
                            <button onClick={() => { setEditId(row.id); setAddMode(false) }}
                              style={{ border:'1px solid #d1d5db', borderRadius:4, padding:'3px 10px', background:'#fff', color:'#374151', fontSize:11, cursor:'pointer', fontWeight:600 }}>✏️ Edit</button>
                            <button onClick={() => { if (!confirm('Delete?')) return; save(rows.filter((r: FieldMapping) => r.id!==row.id)) }}
                              style={{ border:'1px solid #fecaca', borderRadius:4, padding:'3px 8px', background:'#fff', color:'#ef4444', fontSize:11, cursor:'pointer' }}>🗑</button>
                          </div>
                        </td>
                      </tr>
                    )
                  )}
                  {filtered.length===0 && !addMode && (
                    <tr><td colSpan={5} style={{ textAlign:'center', padding:30, color:'#9ca3af', fontSize:13 }}>No mappings found</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Info */}
          <div style={{ background:'#f0f9ff', border:'1px solid #bae6fd', borderRadius:8, padding:12, marginTop:12, fontSize:12, color:'#0369a1' }}>
            <strong>💡 Modes:</strong>{' '}
            <b>Select</b> — SQL popup lookup &nbsp;|&nbsp;
            <b>Fill</b> — Auto-fill target from source field &nbsp;|&nbsp;
            <b>AutoGenerate</b> — Auto-number with prefix &amp; sequence &nbsp;|&nbsp;
            <b>Calculation</b> — Expression-based computed field &nbsp;|&nbsp;
            <b>Input</b> — Manual text input
          </div>
          </>)}

          {activeTab === 'templates' && (
            <div>
              {/* Template toolbar */}
              <div style={{ display:'flex', gap:8, marginBottom:12, alignItems:'center' }}>
                <button onClick={() => { setAddTplMode(true); setEditTplId(null) }}
                  style={{ border:'none', borderRadius:6, padding:'6px 14px', background:primary, color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit' }}>
                  + Add Template
                </button>
                {saveLoading && <span style={{ fontSize:12, color:'#9ca3af' }}>Saving...</span>}
              </div>

              {/* Templates list */}
              {addTplMode && (
                <div style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:8, padding:16, marginBottom:12 }}>
                  <div style={{ fontSize:12, fontWeight:700, color:'#16a34a', marginBottom:10 }}>New Template</div>
                  <TemplateForm
                    tpl={{ id: Date.now(), name:'', prompt:'' }}
                    onSave={t => {
                      const next = [...templates, t]
                      setAddTplMode(false)
                      saveTemplates(next)
                    }}
                    onCancel={() => setAddTplMode(false)}
                  />
                </div>
              )}

              {templates.length === 0 && !addTplMode && (
                <div style={{ textAlign:'center', padding:40, color:'#9ca3af', fontSize:13 }}>
                  No templates yet. Click <b>+ Add Template</b> to create one.
                </div>
              )}

              {templates.map(t => (
                <div key={t.id} style={{ background:'#fff', border:'1px solid #e5e7eb', borderRadius:8, padding:14, marginBottom:8 }}>
                  {editTplId === t.id ? (
                    <TemplateForm tpl={t}
                      onSave={updated => {
                        const next = templates.map(x => x.id===t.id ? updated : x)
                        setEditTplId(null)
                        saveTemplates(next)
                      }}
                      onCancel={() => setEditTplId(null)}
                    />
                  ) : (
                    <div style={{ display:'flex', gap:10, alignItems:'flex-start' }}>
                      <div style={{ flex:1 }}>
                        <div style={{ fontWeight:700, fontSize:13, color:'#111', marginBottom:4 }}>{t.name}</div>
                        <div style={{ fontSize:12, color:'#6b7280', whiteSpace:'pre-wrap', lineHeight:1.5 }}>{t.prompt}</div>
                      </div>
                      <div style={{ display:'flex', gap:6, flexShrink:0 }}>
                        <button onClick={() => setEditTplId(t.id)}
                          style={{ border:'1px solid #d1d5db', borderRadius:5, padding:'4px 10px', background:'#fff', fontSize:11, cursor:'pointer' }}>✏ Edit</button>
                        <button onClick={() => { if (!confirm('Delete template?')) return; const next = templates.filter(x=>x.id!==t.id); saveTemplates(next) }}
                          style={{ border:'1px solid #fca5a5', borderRadius:5, padding:'4px 10px', background:'#fff', color:'#ef4444', fontSize:11, cursor:'pointer' }}>🗑</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}