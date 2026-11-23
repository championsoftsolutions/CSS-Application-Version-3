import React, { useState, useEffect } from 'react'
 
import { useAuthStore } from '../../store/auth'
import { IDocumentData, IFillData, IFillMap, IFormBase } from '../../types/form'

// ── helpers ────────────────────────────────────────────────────────────────────
const inp: React.CSSProperties = {
  width: '100%', padding: '7px 10px', border: '1px solid #d1d5db',
  borderRadius: 6, fontSize: 13, fontFamily: "'Outfit', sans-serif",
  outline: 'none', color: '#111', background: '#fff', boxSizing: 'border-box',
}
const sel: React.CSSProperties = { ...inp, appearance: 'none', cursor: 'pointer', paddingRight: 28 }

const Lbl = ({ children }: { children: React.ReactNode }) => (
  <span style={{ fontSize: 11, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 4,
    textTransform: 'uppercase', letterSpacing: '0.05em' }}>{children}</span>
)
const Toggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <div onClick={() => onChange(!value)} style={{
    width: 40, height: 22, borderRadius: 11, cursor: 'pointer', position: 'relative', transition: 'background .2s',
    background: value ? '#2563eb' : '#d1d5db', flexShrink: 0,
  }}>
    <div style={{ position: 'absolute', top: 2, left: value ? 19 : 2, width: 18, height: 18, borderRadius: '50%',
      background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .2s' }} />
  </div>
)

function makeFill(name: string, formName: string): IFillData {
  return {
    name, caption: name, hidden: false, asGrid: false,
    sql: { sql: '', params: [], fields: [] },
    tScreen: formName, tarDCName: '', tarDCNo: '',
    mSelect: false, autoFill: false, exeOnSave: false, autoShow: false,
    loadOption: 'click', fillAction: 'append',
    dataMap: [], footer: '',
  }
}

function nextName(prefix: string, existing: string[]): string {
  let i = 1
  while (existing.includes(`${prefix}${i}`)) i++
  return `${prefix}${i}`
}

// ── Main FillGridPanel ─────────────────────────────────────────────────────────
interface Props { form: IFormBase; onFormChange: (f: IFormBase) => void; docs: IDocumentData[] }

export default function FillGridPanel({ form, onFormChange, docs }: Props) {
  const fills: IFillData[] = form.fillData || []
  const setFills = (next: IFillData[]) => onFormChange({ ...form, fillData: next })

  const [selectedName, setSelectedName] = useState<string | null>(fills[0]?.name ?? null)
  const selected = fills.find(f => f.name === selectedName) ?? null

  const patch = (p: Partial<IFillData>) => {
    if (!selected) return
    setFills(fills.map(f => f.name === selectedName ? { ...f, ...p } : f))
  }

  const gridDocs = docs.filter(d => d.asGrid)

  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

      {/* ── Left list ── */}
      <div style={{ width: 200, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '10px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f9fafb' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Fill List</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              onClick={() => {
                const name = nextName('fill', fills.map(f => f.name))
                const nf = makeFill(name, form.name)
                setFills([...fills, nf])
                setSelectedName(name)
              }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1 }}>+</button>
            <button
              onClick={() => {
                if (!selected) return
                if (!window.confirm(`Delete fill "${selected.caption}"?`)) return
                const next = fills.filter(f => f.name !== selectedName)
                setFills(next)
                setSelectedName(next[0]?.name ?? null)
              }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
              onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
              onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {fills.length === 0 && (
            <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic' }}>
              No fills — click + to add
            </div>
          )}
          {fills.map(f => (
            <div key={f.name} onClick={() => setSelectedName(f.name)}
              style={{
                padding: '8px 12px', cursor: 'pointer', fontSize: 13,
                background: selectedName === f.name ? 'rgba(7,71,189,.06)' : '#fff',
                borderLeft: selectedName === f.name ? '3px solid #0747bd' : '3px solid transparent',
                borderBottom: '1px solid #f3f4f6',
              }}>
              <div style={{ fontWeight: 600, fontSize: 12,color:'black' }}>{f.caption || f.name}</div>
              <div style={{ fontSize: 12, color: '#ccd2dc', fontFamily: "'JetBrains Mono', monospace" }}>{f.tarDCName || 'no target'}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Right editor ── */}
      {!selected ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#d1d5db' }}>
          <div style={{ fontSize: 28 }}>⊙</div>
          <div style={{ fontSize: 13 }}>Select or create a fill</div>
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>

          {/* Basic info */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 16 }}>
            <div>
              <Lbl>Name</Lbl>
              <input style={{ ...inp, background: '#f9fafb', color: '#6b7280', cursor: 'default' }}
                value={selected.name} readOnly />
            </div>
            <div>
              <Lbl>Caption</Lbl>
              <input style={inp} value={selected.caption}
                onChange={e => patch({ caption: e.target.value })}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </div>
            <div>
              <Lbl>Target Document (Grid)</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={sel} value={selected.tarDCName}
                  onChange={e => patch({ tarDCName: e.target.value })}>
                  <option value="">— Select Grid DC —</option>
                  {gridDocs.map(d => <option key={d.name} value={d.name}>{d.caption || d.name}</option>)}
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
            </div>
            <div>
              <Lbl>Unique Key (for Append)</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={{ ...sel, borderColor: selected.uniqueKey ? '#0747bd' : '#d1d5db', background: selected.uniqueKey ? '#f0f7ff' : '#fff' }}
                  value={selected.uniqueKey ?? ''}
                  onChange={e => patch({ uniqueKey: e.target.value || undefined })}>
                  <option value="">— None —</option>
                  {(selected.sql?.fields ?? []).map((f: string) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                  {(selected.dataMap ?? []).map((m: any) => m.srcField).filter(Boolean).map((f: string) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
              <span style={{ fontSize: 10, color: '#6b7280', marginTop: 3, display: 'block' }}>
                SQL column that identifies duplicate rows when appending
              </span>
            </div>
          </div>

          {/* Options row */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 16 }}>
            <div>
              <Lbl>Open On</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={sel} value={selected.loadOption}
                  onChange={e => patch({ loadOption: e.target.value as any })}>
                  <option value="click">Single Click</option>
                  <option value="dblclick">Double Click</option>
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
            </div>
            <div>
              <Lbl>Fill Action</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={sel} value={selected.fillAction}
                  onChange={e => patch({ fillAction: e.target.value as any })}>
                  <option value="append">Append</option>
                  <option value="refill">Clear and Fill</option>
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
            </div>
            {([
              { key: 'hidden',    label: 'Hidden'    },
              { key: 'mSelect',   label: 'Multi Select' },
              { key: 'autoFill',  label: 'Auto Fill' },
              { key: 'autoShow',  label: 'Auto Show' },
              { key: 'exeOnSave', label: 'Exec on Save' },
            ] as const).map(opt => (
              <div key={opt.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <Lbl>{opt.label}</Lbl>
                <Toggle value={!!(selected as any)[opt.key]}
                  onChange={v => patch({ [opt.key]: v })} />
              </div>
            ))}
          </div>

          {/* Popup size */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16 }}>
            <div>
              <Lbl>Popup Width</Lbl>
              <input style={{ ...inp, borderColor: selected.popupWidth?.trim() ? '#0747bd' : '#d1d5db',
                background: selected.popupWidth?.trim() ? '#f0f7ff' : '#fff' }}
                value={selected.popupWidth ?? ''}
                placeholder="680  |  80%  |  900px"
                onChange={e => patch({ popupWidth: e.target.value })} />
              <span style={{ fontSize: 10, color: '#6b7280', marginTop: 3, display: 'block' }}>
                px, % of screen or vw — empty = 680
              </span>
            </div>
            <div>
              <Lbl>Popup Height</Lbl>
              <input style={{ ...inp, borderColor: selected.popupHeight?.trim() ? '#0747bd' : '#d1d5db',
                background: selected.popupHeight?.trim() ? '#f0f7ff' : '#fff' }}
                value={selected.popupHeight ?? ''}
                placeholder="560  |  70%  |  600px"
                onChange={e => patch({ popupHeight: e.target.value })} />
              <span style={{ fontSize: 10, color: '#6b7280', marginTop: 3, display: 'block' }}>
                px, % of screen or vh — empty = 560
              </span>
            </div>
          </div>

          {/* Footer Expression */}
          <div>
            <Lbl>Footer Expression</Lbl>
            <textarea
              value={selected.footerExpr ?? ''}
              rows={2}
              onChange={e => patch({ footerExpr: e.target.value })}
              placeholder="e.g.  amount - sum(balance)   or   'Balance : {amount - balance}'"
              title="Expression for the footer / toolbar value. A SQL column name is that column's total for the selected rows; header fields are available by name; helpers: sum() avg() min() max() count rows[]"
              style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical',
                lineHeight: 1.6, borderColor: selected.footerExpr?.trim() ? '#0747bd' : '#d1d5db',
                background: selected.footerExpr?.trim() ? '#f0f7ff' : '#fff' }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = selected.footerExpr?.trim() ? '#0747bd' : '#d1d5db'}
            />
            <span style={{ fontSize: 10, color: '#6b7280', marginTop: 3, display: 'block', lineHeight: 1.7 }}>
              SQL column name = that column's total of the selected rows (<code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>balance</code>).
              Header fields by their own name (<code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>amount</code>).
              Helpers: <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>sum()</code>{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>avg()</code>{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>min()</code>{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>max()</code>{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>count</code>{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>rows[]</code>.
              Text + value: <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>{'Selected Balance is : {amount - balance}'}</code>.
              A column and a header field can share a name — then use{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>hdr.amount</code> /{' '}
              <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>col.balance</code>.
              Not sure of a name? Put <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>{'{vars()}'}</code>{' '}
              here — the popup lists every usable name (full list in the browser console).
            </span>
          </div>

          {/* Multi Select extras — Row Disable Expression / On Row Select */}
          {selected.mSelect && (
            <div style={{ display: 'grid', gap: 12, border: '1px dashed #cbd5e1', borderRadius: 8, padding: 12 }}>
              <div>
                <Lbl>Row Disable Expression</Lbl>
                <textarea
                  value={(selected as any).rowDisableExpr ?? ''}
                  rows={2}
                  onChange={e => patch({ rowDisableExpr: e.target.value } as any)}
                  placeholder="e.g.  outstanding < 0"
                  title="True → that row's checkbox is disabled in the picker. Variables: the row's SQL columns and application variables."
                  style={{ width: '100%', boxSizing: 'border-box', fontFamily: "'JetBrains Mono', monospace", fontSize: 12, padding: 8, border: '1px solid #d1d5db', borderRadius: 6, resize: 'vertical' }}
                />
              </div>
              <div>
                <Lbl>On Row Select (script)</Lbl>
                <textarea
                  value={(selected as any).onRowSelect ?? ''}
                  rows={5}
                  onChange={e => patch({ onRowSelect: e.target.value } as any)}
                  placeholder={"// runs when a row is ticked — return false or 'message' to refuse it\n// available: row, api, appname, username, vars\nconst r = await api.get('/api/app-users/' + appname + '/form/accpur/' + row.accpurid + '/lock')\nif (r.data.locked && !r.data.mine)\n  return 'This record is currently open by ' + r.data.lockedBy"}
                  title="Runs when a row is selected (also for Select All). Return false or a message to refuse the row."
                  style={{ width: '100%', boxSizing: 'border-box', fontFamily: "'JetBrains Mono', monospace", fontSize: 12, padding: 8, border: '1px solid #d1d5db', borderRadius: 6, resize: 'vertical' }}
                />
                <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4, lineHeight: 1.5 }}>
                  Lock check: use <code>api.get(…/lock)</code> — <b>not</b> <code>api.post</code>, which would lock the record in your name.
                  The row needs the record's id column (e.g. <code>accpurid</code>) in the fill SQL.
                  Test <code>!r.data.mine</code>, not <code>lockedBy !== username</code>: <code>mine</code> is true when the lock is your own
                  (same record open in another tab of yours) and that must not block the row.
                </div>
              </div>
            </div>
          )}

          {/* SQL */}
          <div>
            <Lbl>SQL Query</Lbl>
            <textarea
              value={selected.sql?.sql || ''}
              rows={7}
              onChange={e => patch({ sql: { ...selected.sql, sql: e.target.value } })}
              placeholder="SELECT col1, col2 FROM table WHERE ..."
              style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical', lineHeight: 1.6 }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
            />
          </div>

          {/* DataMap */}
          <FillDataMap
            selected={selected}
            targetDoc={docs.find(d => d.name === selected.tarDCName) ?? null}
            onChange={patch}
          />
        </div>
      )}
    </div>
  )
}

// ── FillDataMap ────────────────────────────────────────────────────────────────
function FillDataMap({ selected, targetDoc, onChange }: {
  selected: IFillData
  targetDoc: IDocumentData | null
  onChange: (p: Partial<IFillData>) => void
}) {
  const { token, app } = useAuthStore()
  const [sqlFields, setSqlFields] = useState<string[]>(selected.sql?.fields || [])
  const [running, setRunning] = useState(false)
  const [runErr, setRunErr] = useState<string | null>(null)

  // sync when selected fill changes
  useEffect(() => {
    setSqlFields(selected.sql?.fields || [])
    setRunErr(null)
  }, [selected.name])

  const runSQL = async () => {
    if (!selected.sql?.sql?.trim() || !app) return
    setRunning(true); setRunErr(null)
    try {
      // Read CSRF token from cookie (double-submit pattern)
      const csrfToken = document.cookie.split('; ').find(c => c.startsWith('csrf_token='))?.split('=')[1]
      const res = await fetch(`/api/app-users/${app}/execute-sql`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: JSON.stringify({ sql: selected.sql.sql }),
      })
      const data = await res.json()
      if (data.status) {
        const fields = (data.data?.metaData || []).map((m: any) => m.name.toLowerCase())
        setSqlFields(fields)
        onChange({ sql: { ...selected.sql, fields } })
      } else {
        setRunErr(data.error?.errMessage || 'Query failed')
      }
    } catch (e: any) {
      setRunErr(e.message)
    } finally {
      setRunning(false)
    }
  }

  const dataMap: IFillMap[] = selected.dataMap || []
  const setMap = (dm: IFillMap[]) => onChange({ dataMap: dm })
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  // targetFields still used nowhere — target field options now rendered inline with captions

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Field Mapping
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={runSQL} disabled={running || !selected.sql?.sql?.trim() || !app}
            style={{ padding: '5px 14px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
              background: running ? '#6b9fef' : '#0747bd', color: '#fff',
              opacity: (!selected.sql?.sql?.trim() || !app) ? 0.5 : 1 }}>
            {running ? 'Running...' : '▶ Run SQL'}
          </button>
          <button onClick={() => {
            // Auto Map: match sqlFields to targetDoc fields by name (case-insensitive)
            const tarFields = (targetDoc?.fields || []).filter(f => f.name !== 'recid')
            const existingSrc = new Set(dataMap.map(m => m.srcField?.toLowerCase()))
            const newMappings: IFillMap[] = []
            for (const srcField of sqlFields) {
              if (existingSrc.has(srcField.toLowerCase())) continue  // already mapped
              const match = tarFields.find(tf => tf.name.toLowerCase() === srcField.toLowerCase())
              if (match) {
                newMappings.push({
                  tScreen: '', fdName: '', srcField, tarField: match.name,
                  caption: match.caption || '', footer: 'none',
                  hidden: match.hidden === true, dataFor: 'label', fieldType: (match.fieldType ?? '') as any, defaultValue: ''
                })
              }
            }
            if (newMappings.length) setMap([...dataMap, ...newMappings])
            else alert('No matching fields found between SQL columns and target DC fields')
          }}
            disabled={!sqlFields.length || !(targetDoc?.fields?.length)}
            style={{ padding: '5px 14px', borderRadius: 6, border: '1px solid #0747bd', cursor: 'pointer', fontSize: 12,
              background: '#eff6ff', color: '#0747bd', fontWeight: 600,
              opacity: (!sqlFields.length || !(targetDoc?.fields?.length)) ? 0.4 : 1 }}>
            ⚡ Auto Map
          </button>
          <button onClick={() => {
            setMap([...dataMap, { tScreen: '', fdName: '', srcField: '', tarField: '', caption: '', footer: 'none', hidden: false, dataFor: 'label', fieldType: '', defaultValue: '' }])
          }}
            style={{ padding: '5px 14px', borderRadius: 6, border: '1px solid #d1d5db', cursor: 'pointer', fontSize: 12, background: '#fff', color: '#374151' }}>
            + Add Row
          </button>
        </div>
      </div>
      {runErr && (
        <div style={{ padding: '8px 12px', background: '#fee2e2', border: '1px solid #fca5a5', borderRadius: 6, fontSize: 12, color: '#b91c1c', marginBottom: 10 }}>
          {runErr}
        </div>
      )}
      {sqlFields.length === 0 && (
        <div style={{ padding: '8px 12px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 6, fontSize: 12, color: '#1d4ed8', marginBottom: 10 }}>
          Run the SQL query above to load source columns for mapping
        </div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
            {['', 'Source Field', 'Target Field', 'Caption', 'Field Type', 'Default Value', 'Footer', 'Data For', 'Hidden', ''].map(h => (
              <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700,
                color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {dataMap.length === 0 && (
            <tr><td colSpan={7} style={{ padding: '16px', textAlign: 'center', color: '#9ca3af', fontStyle: 'italic', fontSize: 12 }}>
              No mappings — add rows above
            </td></tr>
          )}
          {dataMap.map((row, i) => (
            <tr key={i}
              draggable
              onDragStart={() => setDragIdx(i)}
              onDragOver={e => { e.preventDefault(); setDragOverIdx(i) }}
              onDragEnd={() => { setDragIdx(null); setDragOverIdx(null) }}
              onDrop={e => {
                e.preventDefault()
                if (dragIdx === null || dragIdx === i) return
                const next = [...dataMap]
                const [moved] = next.splice(dragIdx, 1)
                next.splice(i, 0, moved)
                setMap(next)
                setDragIdx(null); setDragOverIdx(null)
              }}
              style={{
                borderBottom: '1px solid #f3f4f6',
                background: dragOverIdx === i ? '#eff6ff' : 'transparent',
                outline: dragOverIdx === i ? `2px solid #0747bd` : 'none',
                transition: 'background .1s',
              }}>
              {/* Drag handle */}
              <td style={{ padding: '4px 4px', cursor: 'grab', color: '#9ca3af', textAlign: 'center', width: 20, userSelect: 'none' }}
                title="Drag to reorder">⠿</td>
              <td style={{ padding: '4px 6px' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={row.srcField}
                    onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], srcField: e.target.value }; setMap(n) }}>
                    <option value="">—</option>
                    {sqlFields.map(f => <option key={f} value={f}>{f}</option>)}
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              <td style={{ padding: '4px 6px' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={row.tarField}
                    onChange={e => {
                      const tf = e.target.value
                      const tField = (targetDoc?.fields || []).find(f => f.name === tf)
                      // Auto-fill caption from target field's caption if caption is empty
                      const autoCap = !row.caption && tField?.caption ? tField.caption : row.caption
                      // Auto-set hidden from target field's hidden property
                      const autoHidden = tField?.hidden === true
                      const n = [...dataMap]; n[i] = { ...n[i], tarField: tf, caption: autoCap, hidden: autoHidden }; setMap(n)
                    }}>
                    <option value="">—</option>
                    {(targetDoc?.fields || []).filter(f => f.name !== 'recid').map(f => (
                      <option key={f.name} value={f.name}>{f.caption ? `${f.caption} (${f.name})` : f.name}</option>
                    ))}
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              <td style={{ padding: '4px 6px' }}>
                <input style={{ ...inp, fontSize: 12 }} value={row.caption}
                  onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], caption: e.target.value }; setMap(n) }}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
              </td>
              {/* Field Type */}
              <td style={{ padding: '4px 6px' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={row.fieldType ?? ''}
                    onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], fieldType: e.target.value as any }; setMap(n) }}>
                    <option value="">—</option>
                    <option value="character">Character</option>
                    <option value="numeric">Numeric</option>
                    <option value="date">Date</option>
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              {/* Default Value */}
              <td style={{ padding: '4px 6px' }}>
                <input style={{ ...inp, fontSize: 12 }} value={row.defaultValue ?? ''}
                  onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], defaultValue: e.target.value }; setMap(n) }}
                  placeholder="literal or expr"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
              </td>
              <td style={{ padding: '4px 6px' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={row.footer}
                    onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], footer: e.target.value as any }; setMap(n) }}>
                    <option value="none">None</option>
                    <option value="sum">Sum</option>
                    <option value="count">Count</option>
                    <option value="average">Average</option>
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={row.dataFor ?? 'label'}
                    onChange={e => { const n = [...dataMap]; n[i] = { ...n[i], dataFor: e.target.value as 'label' | 'value' }; setMap(n) }}>
                    <option value="label">Label</option>
                    <option value="value">Value</option>
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                <Toggle
                  value={!!row.hidden}
                  onChange={v => { const n = [...dataMap]; n[i] = { ...n[i], hidden: v }; setMap(n) }}
                />
              </td>
              <td style={{ padding: '4px 6px' }}>
                <button onClick={() => setMap(dataMap.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
                  onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                  onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}