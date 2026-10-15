import { useState } from 'react'
import PrintDesignerPanel from './PrintDesignerPanel'
import FrxManagerPanel from './FrxManagerPanel'

/** Form Designer → Print tab: built-in visual designer, or FastReport .frx files. */
export default function PrintTab({ form, onFormChange, docs }: { form: any; onFormChange: (f: any) => void; docs: any[] }) {
  const [mode, setMode] = useState<'visual' | 'frx'>('visual')
  const tab = (m: 'visual' | 'frx', label: string) => (
    <button onClick={() => setMode(m)} style={{
      padding: '6px 14px', border: 'none', borderBottom: `2px solid ${mode === m ? '#2563eb' : 'transparent'}`,
      background: 'transparent', color: mode === m ? '#2563eb' : '#6b7280', fontSize: 12, fontWeight: 600, cursor: 'pointer',
    }}>{label}</button>
  )
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 4, padding: '0 12px', background: '#fff', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
        {tab('visual', '🖨 Visual Designer')}
        {tab('frx', '📄 FastReport (.frx)')}
      </div>
      {mode === 'visual'
        ? <PrintDesignerPanel form={form} onFormChange={onFormChange} docs={docs} />
        : <FrxManagerPanel formName={String(form?.name ?? '').trim()} formCaption={form?.caption} />}
    </div>
  )
}