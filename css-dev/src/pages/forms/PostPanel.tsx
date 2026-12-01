import React, { useState, useEffect } from 'react'
import { IFormBase, PostObject, IDocumentData, uid } from '../../types/form'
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

// ── Types for post maps ────────────────────────────────────────────────────────
interface PostMapField { targetField: string; sourceField?: string | null; defaultValue?: string | null }

// For header (non-grid) target DC → fields: PostMapField[]
// For grid target DC              → fields: PostMapSourceDC[]  (one entry per source DC)
interface PostMapSourceDC {
  sdcname: string          // source form DC name
  rowControl?: string      // JS expression to filter source rows
  fields: PostMapField[]
}
interface PostMap {
  dcname: string
  rowControl?: string      // legacy / header-level control
  fields: PostMapField[] | PostMapSourceDC[]
}

// Type guards
const isSourceDCList = (fields: any[]): fields is PostMapSourceDC[] =>
  fields.length === 0 || ('sdcname' in (fields[0] ?? {}))

function makePost(n: number, sourcePage: string): PostObject {
  return {
    postName: `post${n}`, appName: '', sourcePage,
    basedOn: '', targetPage: '', postControl: '', maps: [],
  }
}

interface TargetDoc { name: string; caption: string; asGrid: boolean; fields: { name: string; caption: string }[] }

interface Props { form: IFormBase; onFormChange: (f: IFormBase) => void; docs: IDocumentData[] }

export default function PostPanel({ form, onFormChange, docs }: Props) {
  const posts: PostObject[] = (form.sdPost || []) as PostObject[]
  const setPosts = (next: PostObject[]) => onFormChange({ ...form, sdPost: next as any })

  const [selectedName, setSelectedName] = useState<string | null>(posts[0]?.postName ?? null)
  const selected = posts.find(p => p.postName === selectedName) ?? null

  const patch = (p: Partial<PostObject>) => {
    if (!selected) return
    setPosts(posts.map(x => x.postName === selectedName ? { ...x, ...p } : x))
  }


  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

      {/* ── Left list ── */}
      <div style={{ width: 200, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '10px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f9fafb' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Post Maps</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button onClick={() => {
              const p = makePost(posts.length + 1, form.name)
              setPosts([...posts, p])
              setSelectedName(p.postName)
            }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1 }}>+</button>
            <button onClick={() => {
              if (!selected) return
              if (!window.confirm(`Delete post "${selected.postName}"?`)) return
              const next = posts.filter(p => p.postName !== selectedName)
              setPosts(next)
              setSelectedName(next[0]?.postName ?? null)
            }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
              onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
              onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {posts.length === 0 && (
            <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic' }}>No posts — click + to add</div>
          )}
          {posts.map(p => (
            <div key={p.postName} onClick={() => setSelectedName(p.postName)}
              style={{
                padding: '8px 12px', cursor: 'pointer', fontSize: 13,
                background: selectedName === p.postName ? 'rgba(7,71,189,.06)' : '#fff',
                borderLeft: selectedName === p.postName ? '3px solid #0747bd' : '3px solid transparent',
                borderBottom: '1px solid #f3f4f6',
              }}>
              <div style={{ fontWeight: 600, fontSize: 12,color:'black' }}>{(p as any).caption || p.postName}</div>
              <div style={{ fontSize: 12, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace" }}>{(p as any).appDynamic && (p as any).appField ? `app = ${(p as any).appField}` : (p.appName || 'no app')}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Right editor ── */}
      {!selected ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#d1d5db' }}>
          <div style={{ fontSize: 28 }}>⊙</div>
          <div style={{ fontSize: 13 }}>Select or create a post</div>
        </div>
      ) : (
        <React.Fragment key={selected.postName}>
          <PostEditor post={selected} docs={docs} onChange={patch} />
        </React.Fragment>
      )}
    </div>
  )
}


// ── PostEditor ─────────────────────────────────────────────────────────────────
function PostEditor({ post, docs, onChange }: {
  post: PostObject
  docs: IDocumentData[]
  onChange: (p: Partial<PostObject>) => void
}) {
  const { token, app } = useAuthStore()
  // When no target App is chosen, default the Target Form list to the CURRENT
  // scheme's app (post posts back into the same application).
  const targetApp = post.appName || app || ''
  const [appList,      setAppList]      = useState<string[]>([])
  const [pageList,     setPageList]     = useState<{label: string; value: string}[]>([])
  const [targetDocs,   setTargetDocs]   = useState<TargetDoc[]>([])
  const [loadingPages, setLoadingPages] = useState(false)
  const [loadingDocs,  setLoadingDocs]  = useState(false)
  const [activeMapDC,  setActiveMapDC]  = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/v3/app/apps', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json()).then(d => setAppList((d.apps || []).map((a: any) => a.lable)))
      .catch(() => setAppList([]))
  }, [token])

  useEffect(() => {
    if (!targetApp) { setPageList([]); return }
    setLoadingPages(true)
    fetch(`/api/app-users/${targetApp}/forms`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => setPageList((d.forms || []).map((f: any) => ({ label: f.caption || f.name, value: f.name }))))
      .catch(() => setPageList([]))
      .finally(() => setLoadingPages(false))
  }, [targetApp, token])

  useEffect(() => {
    if (!targetApp || !post.targetPage) { setTargetDocs([]); return }
    setLoadingDocs(true)
    fetch(`/api/app-users/${targetApp}/forms/${post.targetPage}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => {
        const form = d.data
        const tdocs: TargetDoc[] = (form?.documents || []).map((dc: any) => ({
          name: dc.name, caption: dc.caption || dc.name, asGrid: !!dc.asGrid,
          fields: (dc.fields || []).map((f: any) => ({ name: f.name, caption: f.caption || f.name })),
        }))
        setTargetDocs(tdocs)
        if (!post.maps || (post.maps as unknown as PostMap[]).length === 0) {
          onChange({ maps: tdocs.map(d => ({ dcname: d.name, rowControl: '', fields: [] })) as any })
        }
        setActiveMapDC(tdocs[0]?.name ?? null)
      })
      .catch(() => setTargetDocs([]))
      .finally(() => setLoadingDocs(false))
  }, [targetApp, post.targetPage, token])

  const maps: PostMap[] = (post.maps as unknown as PostMap[]) || []
  const setMaps = (next: PostMap[]) => onChange({ maps: next as any })
  const patchMap = (dcname: string, p: Partial<PostMap>) =>
    setMaps(maps.map(m => m.dcname === dcname ? { ...m, ...p } : m))

  const activeDCMap = maps.find(m => m.dcname === activeMapDC) ?? null
  const activeDCDef = targetDocs.find(d => d.name === activeMapDC) ?? null

  // Is Dynamic: the target application comes from a header (dc1) field's value at run time
  const isDynamic = (post as any).appDynamic === true || String((post as any).appDynamic) === 'true'
  const headerDoc = docs.find(d => d.name === 'dc1') ?? docs.find(d => !d.asGrid) ?? null
  // The field's design-time value: its Default Value, or an Expression that is a plain literal
  // ('Accounts' / "Accounts" / Accounts) — that names the application whose forms are mapped
  const literalAppOf = (fname: string): string => {
    const f: any = (headerDoc?.fields || []).find(x => x.name === fname)
    if (!f) return ''
    for (const raw of [f.defaultValue, f.expression]) {
      const t = String(raw ?? '').trim()
      if (!t) continue
      const m = t.match(/^(['"])(.*)\1$/)
      const v = (m ? m[2] : (/^[A-Za-z_][\w ]*$/.test(t) ? t : '')).trim()
      if (v) return v
    }
    return ''
  }
  const fieldAppValue = isDynamic && (post as any).appField ? literalAppOf((post as any).appField) : ''
  // the field's value names a different app than the one selected (e.g. accapp changed to 'Finance')
  const fieldAppHit = fieldAppValue ? appList.find(a => a.toLowerCase() === fieldAppValue.toLowerCase()) : undefined
  const appMismatch = !!fieldAppValue && (post.appName || '').toLowerCase() !== fieldAppValue.toLowerCase()
  const pickAppField = (fname: string) => {
    const v = fname ? literalAppOf(fname) : ''
    const hit = v ? appList.find(a => a.toLowerCase() === v.toLowerCase()) : undefined
    if (hit && hit !== post.appName) onChange({ appField: fname, appName: hit, targetPage: '', maps: [] } as any)
    else onChange({ appField: fname } as any)
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
        <div>
          <Lbl>Post Name</Lbl>
          <input style={{ ...inp, background: '#f9fafb', color: '#6b7280' }} value={post.postName} readOnly />
        </div>
        <div>
          <Lbl>Caption</Lbl>
          <input style={inp} value={(post as any).caption || ''}
            onChange={e => onChange({ ...({} as any), caption: e.target.value })}
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>
        <div>
          <Lbl>Based On (Source DC)</Lbl>
          <Sel value={post.basedOn || ''} onChange={v => onChange({ basedOn: v })}>
            <option value="">— Select DC —</option>
            {docs.map(d => <option key={d.name} value={d.name}>{d.name} ({d.tableName})</option>)}
          </Sel>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
        <div>
          <Lbl>Is Dynamic</Lbl>
          <button type="button" role="switch" aria-checked={isDynamic}
            onClick={() => onChange({ appDynamic: !isDynamic, ...(isDynamic ? { appField: '' } : {}) } as any)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, border: 'none', background: 'none',
              padding: '5px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, color: '#374151' }}>
            <span style={{ width: 38, height: 22, borderRadius: 11, position: 'relative', flexShrink: 0,
              background: isDynamic ? '#0747bd' : '#d1d5db', transition: 'background .15s' }}>
              <span style={{ position: 'absolute', top: 3, left: isDynamic ? 19 : 3, width: 16, height: 16,
                borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,.25)', transition: 'left .15s' }} />
            </span>
            {isDynamic ? 'On' : 'Off'}
          </button>
        </div>
        {isDynamic && (
          <div>
            <Lbl>Application Field (dc1)</Lbl>
            <Sel value={(post as any).appField || ''} onChange={pickAppField}>
              <option value="">— Select Field —</option>
              {(headerDoc?.fields || []).map(f => (
                <option key={f.name} value={f.name}>{f.hidden ? '[H] ' : ''}{f.caption ? `${f.caption} (${f.name})` : f.name}</option>
              ))}
            </Sel>
            <span style={{ fontSize: 10.5, color: '#6b7280', display: 'block', marginTop: 3 }}>
              This field's value is the target application name
              {fieldAppValue ? <> — now <b>{fieldAppValue}</b></> : null}
            </span>
          </div>
        )}
        <div>
          <Lbl>Application (Target)</Lbl>
          <Sel value={post.appName || ''} onChange={v => onChange({ appName: v, targetPage: '', maps: [] })}>
            <option value="">— Select App —</option>
            {appList.map(a => <option key={a} value={a}>{a}</option>)}
          </Sel>
          {isDynamic && !appMismatch && (
            <span style={{ fontSize: 10.5, color: '#6b7280', display: 'block', marginTop: 3 }}>
              Set from the field's value; its forms are listed in Target Form
            </span>
          )}
          {appMismatch && (
            <div style={{ marginTop: 4, padding: '5px 8px', borderRadius: 6, background: '#fff7ed',
              border: '1px solid #fdba74', fontSize: 11, color: '#9a3412', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>Field value is <b>{fieldAppValue}</b>, Application is <b>{post.appName || 'empty'}</b></span>
              {fieldAppHit && (
                <button type="button" onClick={() => onChange({ appName: fieldAppHit })}
                  title="Switch the Application; Target Form and field mapping are kept"
                  style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid #ea580c', background: '#ea580c',
                    color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                  Use {fieldAppHit}
                </button>
              )}
              {!fieldAppHit && <span>(no application named {fieldAppValue})</span>}
            </div>
          )}
        </div>
        <div>
          <Lbl>Target Form {loadingPages ? '(loading...)' : ''}</Lbl>
          <Sel value={post.targetPage || ''} disabled={!targetApp || loadingPages}
            onChange={v => onChange({ targetPage: v })}>
            <option value="">— Select Form —</option>
            {pageList.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Sel>
        </div>
        <div>
          <Lbl>
            Save Control
            {(post.postControl || '').trim() === 'false' && (
              <span style={{ marginLeft: 6, fontSize: 10, background: '#fee2e2', color: '#b91c1c',
                padding: '2px 6px', borderRadius: 3, fontWeight: 700, letterSpacing: 0 }}>
                DISABLED — change to "" to enable
              </span>
            )}
          </Lbl>
          <input style={{ ...inp, borderColor: (post.postControl || '').trim() === 'false' ? '#f87171' : '#d1d5db' }}
            value={post.postControl || ''}
            onChange={e => onChange({ postControl: e.target.value })}
            placeholder="empty = always run | false = disabled | expression"
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor =
              (post.postControl || '').trim() === 'false' ? '#f87171' : '#d1d5db'} />
        </div>
        <div>
          <Lbl>Trace</Lbl>
          <Sel value={(post as any).trace ? 'true' : 'false'}
            onChange={v => onChange({ trace: v === 'true', ...(v === 'true' ? { traceEffect: (post as any).traceEffect || 'None' } : { traceEffect: '' }) } as any)}>
            <option value="false">False</option>
            <option value="true">True</option>
          </Sel>
        </div>
        {!!(post as any).trace && (
          <div>
            <Lbl>Trace Effect</Lbl>
            <Sel value={(post as any).traceEffect || 'None'} onChange={v => onChange({ traceEffect: v } as any)}>
              <option value="Plus">Plus</option>
              <option value="Minus">Minus</option>
              <option value="None">None</option>
            </Sel>
          </div>
        )}
      </div>

      {loadingDocs && (
        <div style={{ padding: '12px 16px', background: '#eff6ff', borderRadius: 8, fontSize: 13, color: '#1d4ed8' }}>
          Loading target form structure...
        </div>
      )}

      {!loadingDocs && targetDocs.length > 0 && (
        <div>
          <div style={{ display: 'flex', gap: 2, borderBottom: '1px solid #e5e7eb', marginBottom: 0 }}>
            {targetDocs.map(d => (
              <button key={d.name} onClick={() => setActiveMapDC(d.name)}
                style={{
                  padding: '6px 14px', border: 'none', cursor: 'pointer', fontSize: 12,
                  fontFamily: "'Outfit', sans-serif",
                  fontWeight: activeMapDC === d.name ? 600 : 400,
                  color: activeMapDC === d.name ? '#111' : '#6b7280',
                  background: activeMapDC === d.name ? '#fff' : 'transparent',
                  borderBottom: activeMapDC === d.name ? '2px solid #0747bd' : '2px solid transparent',
                }}>
                {d.caption || d.name}
                {d.asGrid && <span style={{ marginLeft: 5, fontSize: 10, background: '#ede9fe', color: '#7c3aed', padding: '1px 5px', borderRadius: 3, fontWeight: 600 }}>grid</span>}
              </button>
            ))}
          </div>

          {activeDCMap && activeDCDef && (
            <PostMapTable
              map={activeDCMap}
              isGrid={activeDCDef.asGrid}
              targetFields={activeDCDef.fields}
              docs={docs}
              basedOn={post.basedOn || ''}
              onChange={p => patchMap(activeDCMap.dcname, p)}
            />
          )}
        </div>
      )}

      {!loadingDocs && post.targetPage && targetDocs.length === 0 && (
        <div style={{ padding: '12px 16px', background: '#fef2f2', borderRadius: 8, fontSize: 13, color: '#b91c1c' }}>
          Could not load target form documents. Check the application and form selection.
        </div>
      )}
    </div>
  )
}

// ── FieldMappingTable — flat field rows for one source DC ──────────────────────
function FieldMappingTable({ fields, targetFields, sourceFields, onChange }: {
  fields: PostMapField[]
  targetFields: { name: string; caption: string }[]
  sourceFields: { name: string; caption: string; hidden?: boolean }[]
  onChange: (f: PostMapField[]) => void
}) {
  // recid is a system column (not a form field) but the server's post data carries it,
  // so offer it as a source — e.g. to store the source record id in the target.
  const srcList = sourceFields.some(f => f.name.toLowerCase() === 'recid')
    ? sourceFields
    : [{ name: 'recid', caption: 'Record ID' }, ...sourceFields]
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
      <thead>
        <tr style={{ background: '#f3f4f6' }}>
          {['Target Field', 'Source Field', 'Default Value', ''].map(h => (
            <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700,
              color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em',
              borderBottom: '1px solid #e5e7eb' }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {fields.length === 0 && (
          <tr><td colSpan={4} style={{ padding: 12, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic', fontSize: 12 }}>
            No field mappings — click + Add Field
          </td></tr>
        )}
        {fields.map((row, i) => (
          <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
            <td style={{ padding: '4px 8px' }}>
              <div style={{ position: 'relative' }}>
                <select style={{ ...sel, fontSize: 12 }} value={row.targetField ?? ''}
                  onChange={e => { const n = [...fields]; n[i] = { ...n[i], targetField: e.target.value }; onChange(n) }}>
                  <option value="">—</option>
                  {targetFields.map(f => <option key={f.name} value={f.name}>{f.caption ? `${f.caption} (${f.name})` : f.name}</option>)}
                </select>
                <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
              </div>
            </td>
            <td style={{ padding: '4px 8px' }}>
              <div style={{ position: 'relative' }}>
                <select style={{ ...sel, fontSize: 12 }} value={row.sourceField ?? ''}
                  onChange={e => { const n = [...fields]; n[i] = { ...n[i], sourceField: e.target.value || '' }; onChange(n) }}>
                  <option value="">— (use default) —</option>
                  {srcList.map((f: { name: string; caption: string; hidden?: boolean }) => <option key={f.name} value={f.name}>{f.hidden ? `[H] ` : ''}{f.caption ? `${f.caption} (${f.name})` : f.name}</option>)}
                </select>
                <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
              </div>
            </td>
            <td style={{ padding: '4px 8px' }}>
              <input style={{ ...inp, fontSize: 12 }} value={row.defaultValue ?? ''}
                onChange={e => { const n = [...fields]; n[i] = { ...n[i], defaultValue: e.target.value }; onChange(n) }}
                placeholder="literal or expression"
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </td>
            <td style={{ padding: '4px 8px' }}>
              <button onClick={() => onChange(fields.filter((_, j) => j !== i))}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 14 }}
                onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>✕</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// ── PostMapTable — header: flat fields | grid: multi-source-DC ────────────────
function PostMapTable({ map, isGrid, targetFields, docs, basedOn, onChange }: {
  map: PostMap; isGrid: boolean
  targetFields: { name: string; caption: string }[]
  docs: IDocumentData[]
  basedOn: string
  onChange: (p: Partial<PostMap>) => void
}) {
  // Source fields come from the selected "Based On (Source DC)" first, then any
  // header (non-grid) DC fields for context — deduped by name. Falls back to all
  // docs only when no Based-On DC is selected.
  const baseDoc  = docs.find(d => d.name === basedOn)
  const srcDocs  = baseDoc
    ? [baseDoc, ...docs.filter(d => !d.asGrid && d.name !== baseDoc.name)]
    : docs
  const seen = new Set<string>()
  const allSourceFields = srcDocs.flatMap(d => d.fields)
    .filter(f => (seen.has(f.name) ? false : (seen.add(f.name), true)))
    .map(f => ({ name: f.name, caption: f.caption || f.name, hidden: f.hidden ?? false }))

  // ── Header DC: flat field list ─────────────────────────────────────────────
  if (!isGrid) {
    const fields = (map.fields as unknown as PostMapField[]) || []
    return (
      <div style={{ border: '1px solid #e5e7eb', borderTop: 'none', borderRadius: '0 0 8px 8px', overflow: 'hidden' }}>
        <div style={{ padding: '8px 12px', display: 'flex', justifyContent: 'flex-end', borderBottom: '1px solid #f3f4f6' }}>
          <button onClick={() => onChange({ fields: [...fields, { targetField: '', sourceField: '', defaultValue: '' }] as any })}
            style={{ padding: '5px 14px', borderRadius: 6, border: '1px solid #d1d5db', cursor: 'pointer', fontSize: 12, background: '#fff', color: '#374151' }}>
            + Add Field
          </button>
        </div>
        <FieldMappingTable fields={fields} targetFields={targetFields} sourceFields={allSourceFields}
          onChange={f => onChange({ fields: f as any })} />
      </div>
    )
  }

  // ── Grid DC: multi-source-DC list ──────────────────────────────────────────
  const sdcList = (map.fields as unknown as PostMapSourceDC[]) || []
  const setSdcList = (next: PostMapSourceDC[]) => onChange({ fields: next as any })
  const patchSdc = (idx: number, p: Partial<PostMapSourceDC>) =>
    setSdcList(sdcList.map((s, i) => i === idx ? { ...s, ...p } : s))
  const delSdc = (idx: number) => setSdcList(sdcList.filter((_, i) => i !== idx))
  const addSdc = () => setSdcList([...sdcList, { sdcname: '', rowControl: '', fields: [] }])

  return (
    <div style={{ border: '1px solid #e5e7eb', borderTop: 'none', borderRadius: '0 0 8px 8px', overflow: 'hidden' }}>
      <div style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        borderBottom: '1px solid #f3f4f6', background: '#fafafa' }}>
        <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 600 }}>
          Source DCs — rows appended to target grid in order
        </span>
        <button onClick={addSdc}
          style={{ padding: '5px 14px', borderRadius: 6, border: '1px solid #0747bd', cursor: 'pointer',
            fontSize: 12, background: '#0747bd', color: '#fff', fontWeight: 600 }}>
          + Add Source DC
        </button>
      </div>

      {sdcList.length === 0 && (
        <div style={{ padding: 20, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic', fontSize: 13 }}>
          No source DCs — click "+ Add Source DC"
        </div>
      )}

      {sdcList.map((sdc, idx) => {
        const srcDoc = docs.find(d => d.name === sdc.sdcname)
        const headerFields = docs.filter(d => !d.asGrid).flatMap(d => d.fields)
          .map(f => ({ name: f.name, caption: f.caption || f.name, hidden: f.hidden ?? false }))
        const srcFields = srcDoc
          ? (srcDoc.asGrid
              // grid DC → its own fields PLUS all header fields (so you can map partyledger, company etc.)
              ? [
                  ...srcDoc.fields.map(f => ({ name: f.name, caption: f.caption || f.name, hidden: f.hidden ?? false })),
                  ...headerFields.filter(h => !srcDoc.fields.some(f => f.name === h.name)),
                ]
              // header DC → all non-grid fields
              : headerFields
            )
          : allSourceFields

        return (
          <div key={idx} style={{ borderBottom: idx < sdcList.length - 1 ? '2px solid #e5e7eb' : 'none' }}>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, padding: '10px 14px',
              background: 'rgba(7,71,189,.04)', borderBottom: '1px solid #e5e7eb' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#0747bd', minWidth: 20, paddingBottom: 6 }}>#{idx + 1}</span>
              <div style={{ flex: '0 0 180px' }}>
                <Lbl>Source DC (sdcname)</Lbl>
                <Sel value={sdc.sdcname} onChange={v => patchSdc(idx, { sdcname: v, fields: [] })}>
                  <option value="">— Select DC —</option>
                  {docs.map(d => (
                    <option key={d.name} value={d.name}>
                      {d.name} — {d.caption || d.tableName}{d.asGrid ? ' [grid]' : ' [header]'}
                    </option>
                  ))}
                </Sel>
              </div>
              <div style={{ flex: 1 }}>
                <Lbl>Row Control <span style={{ color: '#9ca3af', fontWeight: 400 }}>(skip row if false)</span></Lbl>
                <input style={{ ...inp, fontSize: 12 }} value={sdc.rowControl ?? ''}
                  onChange={e => patchSdc(idx, { rowControl: e.target.value })}
                  placeholder="e.g. tdsamt > 0"
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => patchSdc(idx, { fields: [...sdc.fields, { targetField: '', sourceField: '', defaultValue: '' }] })}
                  style={{ padding: '5px 10px', borderRadius: 5, border: '1px solid #d1d5db', cursor: 'pointer', fontSize: 11, background: '#fff', color: '#374151' }}>
                  + Field
                </button>
                <button onClick={() => delSdc(idx)}
                  style={{ padding: '5px 8px', borderRadius: 5, border: '1px solid #fca5a5', cursor: 'pointer', fontSize: 12, background: '#fff', color: '#dc2626' }}
                  title="Remove source DC">✕</button>
              </div>
            </div>
            <FieldMappingTable
              fields={sdc.fields}
              targetFields={targetFields}
              sourceFields={srcFields}
              onChange={f => patchSdc(idx, { fields: f })}
            />
          </div>
        )
      })}
    </div>
  )
}