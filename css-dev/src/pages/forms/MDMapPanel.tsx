import React, { useState, useEffect } from 'react'
import { IFormBase, MDMapModel, MDMapField, IDocumentData, uid } from '../../types/form'
import { useAuthStore } from '../../store/auth'

const inp: React.CSSProperties = {
  width: '100%', padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 6,
  fontSize: 13, fontFamily: "'Outfit', sans-serif", outline: 'none', color: '#111',
  background: '#fff', boxSizing: 'border-box',
}
const sel: React.CSSProperties = { ...inp, appearance: 'none', cursor: 'pointer', paddingRight: 28 }
const Lbl = ({ children }: { children: React.ReactNode }) => (
  <span style={{ fontSize: 11, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4,
    textTransform: 'uppercase', letterSpacing: '0.05em' }}>{children}</span>
)
const Sel = ({ value, onChange, children, disabled }: {
  value: string; onChange: (v: string) => void; children: React.ReactNode; disabled?: boolean
}) => (
  <div style={{ position: 'relative' }}>
    <select style={{ ...sel, opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}
      value={value} onChange={e => onChange(e.target.value)} disabled={disabled}>
      {children}
    </select>
    <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
  </div>
)

function makeMap(sourcePage: string, n: number): MDMapModel {
  return {
    name: `md${n}`, caption: '', sourcePage, sourceDcName: '', sourceMapField: '',
    appName: null, targetPage: '', targetDcName: '', targetTableName: '',
    targetMapField: '', mapControl: '', fields: [],
  }
}

interface TargetFormDC { name: string; caption: string; tableName: string; fields: { name: string; caption: string; mapfield?: boolean }[] }

interface Props { form: IFormBase; onFormChange: (f: IFormBase) => void; docs: IDocumentData[] }

export default function MDMapPanel({ form, onFormChange, docs }: Props) {
  const { app: currentApp } = useAuthStore()
  const maps: MDMapModel[] = form.sdMap || []
  const setMaps = (next: MDMapModel[]) => onFormChange({ ...form, sdMap: next })

  const [selectedName, setSelectedName] = useState<string | null>(maps[0]?.name ?? null)
  const selected = maps.find(m => m.name === selectedName) ?? null

  const patch = (p: Partial<MDMapModel>) => {
    if (!selected) return
    setMaps(maps.map(m => m.name === selectedName ? { ...m, ...p } : m))
  }

  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

      {/* ── Left list ── */}
      <div style={{ width: 200, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '10px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f9fafb' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Data Maps</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button onClick={() => {
              const m = makeMap(form.name, maps.length + 1)
              setMaps([...maps, m])
              setSelectedName(m.name)
            }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1 }}>+</button>
            <button onClick={() => {
              if (!selected) return
              if (!window.confirm(`Delete map "${selected.caption || selected.name}"?`)) return
              const next = maps.filter(m => m.name !== selectedName)
              setMaps(next)
              setSelectedName(next[0]?.name ?? null)
            }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
              onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
              onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {maps.length === 0 && (
            <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic' }}>No maps — click + to add</div>
          )}
          {maps.map(m => (
            <div key={m.name} onClick={() => setSelectedName(m.name)}
              style={{
                padding: '8px 12px', cursor: 'pointer', fontSize: 13,
                background: selectedName === m.name ? 'rgba(7,71,189,.06)' : '#fff',
                borderLeft: selectedName === m.name ? '3px solid #0747bd' : '3px solid transparent',
                borderBottom: '1px solid #f3f4f6',
              }}>
              <div style={{ fontWeight: 600, fontSize: 12,color:'black' }}>{m.caption || m.name}</div>
              <div style={{ fontSize: 12, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace" }}>{m.name}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Right editor ── */}
      {!selected ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#d1d5db' }}>
          <div style={{ fontSize: 28 }}>⊙</div>
          <div style={{ fontSize: 13 }}>Select or create a data map</div>
        </div>
      ) : (
        <MDMapEditor key={selected.name} map={selected} docs={docs} currentApp={currentApp || ''} onChange={patch} />
      )}
    </div>
  )
}

// ── MDMapEditor ────────────────────────────────────────────────────────────────
function MDMapEditor({ map, docs, currentApp, onChange }: {
  map: MDMapModel; docs: IDocumentData[]; currentApp: string; onChange: (p: Partial<MDMapModel>) => void
}) {
  const { token } = useAuthStore()
  const [pageList,      setPageList]      = useState<{label: string; value: string}[]>([])
  const [targetDCList,  setTargetDCList]  = useState<TargetFormDC[]>([])
  const [loadingPages,  setLoadingPages]  = useState(false)
  const [loadingDCs,    setLoadingDCs]    = useState(false)

  const [appList, setAppList] = useState<string[]>([])

  // Load app list
  useEffect(() => {
    fetch('/api/v3/app/apps', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => setAppList((d.apps || []).map((a: any) => a.lable)))
      .catch(() => setAppList([]))
  }, [token])

  // Effective app: use map.appName if explicitly set, otherwise current app.
  // (Target Application is left empty by default — meaning "current application".)
  const effectiveApp = map.appName || currentApp

  // Load page list whenever effectiveApp changes
  useEffect(() => {
    if (!effectiveApp) { setPageList([]); setTargetDCList([]); return }
    setLoadingPages(true)
    fetch(`/api/app-users/${effectiveApp}/forms`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => setPageList((d.forms || []).map((f: any) => ({ label: f.caption || f.name, value: String(f.name).trim() }))))
      .catch(() => setPageList([]))
      .finally(() => setLoadingPages(false))
  }, [effectiveApp, token])

  // load target DC list when targetPage changes
  useEffect(() => {
    if (!map.targetPage) { setTargetDCList([]); return }
    setLoadingDCs(true)
    fetch(`/api/app-users/${effectiveApp}/forms/${map.targetPage}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => {
        const form = d.data
        setTargetDCList((form?.documents || []).map((dc: any) => ({
          name: dc.name, caption: dc.caption, tableName: dc.tableName,
          fields: (dc.fields || []).filter((f: any) => f.name !== 'recid').map((f: any) => ({
            name: f.name,
            caption: f.caption || f.name,
            mapfield: !!f.mapfield,
          })),
        })))
      })
      .catch(() => setTargetDCList([]))
      .finally(() => setLoadingDCs(false))
  }, [map.appName, map.targetPage, token])

  const sourceDc = docs.find(d => d.name === map.sourceDcName)
  const targetDC = targetDCList.find(d => d.name === map.targetDcName) ?? null

  // Source field options:
  //  • grid source DC  → that DC's own fields
  //  • header (asGrid:false) source DC → fields from ALL header DCs, merged
  const sourceFields = (() => {
    if (!sourceDc) return [] as { name: string }[]
    const list = sourceDc.asGrid
      ? (sourceDc.fields || [])
      : docs.filter(d => !d.asGrid).flatMap(d => d.fields || [])
    const seen = new Set<string>()
    const out: { name: string }[] = []
    for (const f of list) {
      if (!f?.name || f.name === 'recid' || seen.has(f.name)) continue
      seen.add(f.name); out.push(f)
    }
    return out
  })()

  const setFields = (fields: MDMapField[]) => onChange({ fields })
  const mfields: MDMapField[] = map.fields || []

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>

      {/* Caption */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div>
          <Lbl>Name</Lbl>
          <input style={{ ...inp, background: '#f9fafb', color: '#6b7280', cursor: 'default' }} value={map.name} readOnly />
        </div>
        <div>
          <Lbl>Caption</Lbl>
          <input style={inp} value={map.caption}
            onChange={e => onChange({ caption: e.target.value })}
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>
      </div>

      {/* Source + Target side by side */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>

        {/* Source */}
        <fieldset style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '12px 16px' }}>
          <legend style={{ fontSize: 12, fontWeight: 600, color: '#374151', padding: '0 6px' }}>Source</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <Lbl>Source Document</Lbl>
              <Sel value={map.sourceDcName} onChange={v => onChange({ sourceDcName: v, sourceMapField: '' })}>
                <option value="">— Select DC —</option>
                {docs.map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
              </Sel>
            </div>
            <div>
              <Lbl>Source Map Field</Lbl>
              <Sel value={map.sourceMapField} onChange={v => onChange({ sourceMapField: v })} disabled={!sourceDc}>
                <option value="">— Select Field —</option>
                {sourceFields.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
              </Sel>
            </div>
          </div>
        </fieldset>

        {/* Target */}
        <fieldset style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '12px 16px' }}>
          <legend style={{ fontSize: 12, fontWeight: 600, color: '#374151', padding: '0 6px' }}>Target</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <Lbl>Application</Lbl>
              <Sel value={map.appName || ''}
                onChange={v => onChange({ appName: v, targetPage: '', targetDcName: '', targetTableName: '', targetMapField: '' })}>
                <option value="">— Select App —</option>
                {appList.map(a => <option key={a} value={a}>{a}</option>)}
              </Sel>
            </div>
            <div>
              <Lbl>Target Form {loadingPages ? '(loading...)' : ''}</Lbl>
              <Sel value={map.targetPage} disabled={loadingPages}
                onChange={v => onChange({ targetPage: v, targetDcName: '', targetTableName: '', targetMapField: '' })}>
                <option value="">— Select Form —</option>
                {pageList.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </Sel>
            </div>
            <div>
              <Lbl>Target Document {loadingDCs ? '(loading...)' : ''}</Lbl>
              <Sel value={map.targetDcName} disabled={!map.targetPage || loadingDCs}
                onChange={v => {
                  const dc = targetDCList.find(d => d.name === v)
                  onChange({ targetDcName: v, targetTableName: dc?.tableName || '', targetMapField: dc ? `${dc.tableName}id` : '' })
                }}>
                <option value="">— Select DC —</option>
                {targetDCList.map(d => <option key={d.name} value={d.name}>{d.caption || d.name}</option>)}
              </Sel>
            </div>
            <div>
              <Lbl>Target Map Field</Lbl>
              <input style={{ ...inp, background: '#f9fafb', color: '#6b7280', cursor: 'default' }}
                value={map.targetMapField} readOnly />
            </div>
          </div>
        </fieldset>
      </div>

      {/* Condition */}
      <div>
        <Lbl>Condition (empty = always apply)</Lbl>
        <input style={inp} value={map.mapControl}
          onChange={e => onChange({ mapControl: e.target.value })}
          placeholder="true"
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
          When true the mapping is applied; when false it is skipped. You can use form variables in the expression.
        </div>
      </div>

      {/* Field mapping table */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Field Mappings</span>
          <button onClick={() => setFields([...mfields, { sourceField: '', targetField: '', type: 'replace' }])}
            style={{ padding: '5px 14px', borderRadius: 6, border: '1px solid #d1d5db', cursor: 'pointer', fontSize: 12, background: '#fff', color: '#374151' }}>
            + Add Field
          </button>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
              {['Source Field','Target Field','Action',''].map(h => (
                <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700,
                  color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mfields.length === 0 && (
              <tr><td colSpan={4} style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic', fontSize: 12 }}>
                No mappings
              </td></tr>
            )}
            {mfields.map((row, i) => (
              <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
                <td style={{ padding: '4px 6px' }}>
                  <div style={{ position: 'relative' }}>
                    <select style={{ ...sel, fontSize: 12 }} value={row.sourceField}
                      onChange={e => { const n = [...mfields]; n[i] = { ...n[i], sourceField: e.target.value }; setFields(n) }}>
                      <option value="">—</option>
                      {sourceFields.map(f => <option key={f.name} value={f.name}>{(f as any).caption || f.name}</option>)}
                    </select>
                    <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                  </div>
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <div style={{ position: 'relative' }}>
                    <select style={{ ...sel, fontSize: 12 }} value={row.targetField}
                      onChange={e => { const n = [...mfields]; n[i] = { ...n[i], targetField: e.target.value }; setFields(n) }}>
                      <option value="">—</option>
                      {(targetDC?.fields || [])
                        .filter(f => f.mapfield === true)
                        .map(f => <option key={f.name} value={f.name}>{f.caption || f.name}</option>)}
                    </select>
                    <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                  </div>
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <div style={{ position: 'relative' }}>
                    <select style={{ ...sel, fontSize: 12 }} value={row.type}
                      onChange={e => { const n = [...mfields]; n[i] = { ...n[i], type: e.target.value as any }; setFields(n) }}>
                      <option value="replace">Replace Value</option>
                      <option value="add">Add Value</option>
                      <option value="less">Subtract Value</option>
                      <option value="increment">Increment by 1</option>
                      <option value="decrement">Decrement by 1</option>
                    </select>
                    <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                  </div>
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <button onClick={() => setFields(mfields.filter((_, j) => j !== i))}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
                    onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                    onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  ) 
}