// ── Application Parameters Page ───────────────────────────────────────────────
// Standalone sidebar page — same content as Settings > Application Parameters tab.
// Loads appprops for the selected app and lets the user manage parameters in-place.

import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../../store/auth'
import { getAppProps, saveAppProps } from '../../api'

type ParamType      = 'variable' | 'parameter'
type ParamValueType = 'Value' | 'Expression' | 'Query'

interface Parameter {
  id:        string
  name:      string
  title:     string
  type:      ParamType
  valueType: ParamValueType
  value:     string
  hidden:    boolean
}

interface AppProps {
  general:    { applicationTitle: string; applicationDescription: string; applicationIcon: string; applicationLogo: string }
  parameters: Parameter[]
  version:    string
}

const uid = () => `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

const inp: React.CSSProperties = {
  width: '100%', padding: '9px 12px',
  border: '1px solid #e5e7eb', borderRadius: 7,
  fontSize: 13, fontFamily: "'Outfit', sans-serif",
  color: '#111', outline: 'none', background: '#fff',
  transition: 'border-color .15s',
  boxSizing: 'border-box' as const,
}

const defaultProps: AppProps = {
  general:    { applicationTitle: '', applicationDescription: '', applicationIcon: '', applicationLogo: '' },
  parameters: [],
  version:    '2.0.0',
}

export default function ParametersPage() {
  const { app } = useAuthStore()
  const [props, setProps]       = useState<AppProps>(defaultProps)
  const [loading, setLoading]   = useState(false)
  const [saving, setSaving]     = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [typeOpen, setTypeOpen] = useState(false)
  const [vtOpen, setVtOpen]     = useState(false)

  // ── Load appprops ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!app) return
    setLoading(true)
    getAppProps(app)
      .then(({ data }) => {
        const raw = data.appprops ?? data
        setProps({
          general:    raw.general    ?? defaultProps.general,
          parameters: (raw.parameters ?? []).map((p: any) => ({
            id:        p.id        ?? uid(),
            name:      p.name      ?? '',
            title:     p.title     ?? p.name ?? '',
            type:      p.type      ?? 'parameter',
            valueType: p.valueType ?? 'Value',
            value:     p.value     ?? '',
            hidden:    p.hidden    ?? false,
          })),
          version: raw.version ?? '2.0.0',
        })
      })
      .catch(() => toast.error('Failed to load app properties'))
      .finally(() => setLoading(false))
  }, [app])

  // ── Auto-select first param ───────────────────────────────────────────────
  useEffect(() => {
    if (!selectedId && props.parameters.length > 0) {
      setSelectedId(props.parameters[0].id)
    }
  }, [props.parameters, selectedId])

  const params   = props.parameters
  const selected = params.find(p => p.id === selectedId) ?? null

  const setParams = (fn: (prev: Parameter[]) => Parameter[]) =>
    setProps(p => ({ ...p, parameters: fn(p.parameters) }))

  const addParam = () => {
    const np: Parameter = {
      id: uid(), name: 'new_param', title: 'New Parameter',
      type: 'parameter', valueType: 'Value', value: '', hidden: false,
    }
    setParams(prev => [...prev, np])
    setSelectedId(np.id)
  }

  const deleteParam = (id: string) => {
    setParams(prev => prev.filter(p => p.id !== id))
    if (selectedId === id) setSelectedId(params.find(p => p.id !== id)?.id ?? null)
  }

  const patchSelected = (patch: Partial<Parameter>) => {
    if (!selectedId) return
    setParams(prev => prev.map(p => p.id === selectedId ? { ...p, ...patch } : p))
  }

  const handleSave = async () => {
    if (!app) return
    setSaving(true)
    try {
      await saveAppProps(app, props)
      toast.success('Parameters saved')
    } catch {
      toast.error('Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const TypeBadge = ({ t }: { t: ParamType }) => (
    <span style={{
      padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      background: t === 'variable' ? '#eff6ff' : '#f0fdf4',
      color:      t === 'variable' ? '#1d4ed8' : '#15803d',
      border: `1px solid ${t === 'variable' ? '#bfdbfe' : '#bbf7d0'}`,
    }}>{t}</span>
  )

  const VtBadge = ({ vt }: { vt: ParamValueType }) => (
    <span style={{
      padding: '1px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      background: '#f9fafb', color: '#6b7280', border: '1px solid #e5e7eb',
    }}>{vt}</span>
  )

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
      height: 300, gap: 12, color: '#9ca3af', fontSize: 13 }}>
      <div style={{ width: 20, height: 20, border: '2px solid #e5e7eb',
        borderTopColor: '#0747bd', borderRadius: '50%',
        animation: 'paramspin .7s linear infinite' }} />
      Loading parameters...
      <style>{`@keyframes paramspin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 0 }}>

      {/* ── Page header ───────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        marginBottom: 20 }}>
        <div>
          <h2 style={{ fontWeight: 800, fontSize: 20, color: '#0d1a3a', margin: 0 }}>
            Application Parameters
          </h2>
          <p style={{ color: '#6b7280', fontSize: 13, margin: '4px 0 0' }}>
            Define variables and parameters for <code style={{ fontFamily: "'JetBrains Mono', monospace",
              background: '#f3f4f6', padding: '1px 6px', borderRadius: 4 }}>{app}</code>
          </p>
        </div>
        <button onClick={handleSave} disabled={saving}
          style={{ display: 'flex', alignItems: 'center', gap: 7,
            padding: '9px 22px', borderRadius: 8, border: 'none',
            background: saving ? '#6b9fef' : '#0747bd', color: '#fff',
            fontSize: 14, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer',
            fontFamily: "'Outfit', sans-serif", transition: 'background .15s',
            boxShadow: '0 2px 8px rgba(7,71,189,.3)',
          }}
          onMouseEnter={e => { if (!saving) (e.currentTarget as HTMLElement).style.background = '#0636a0' }}
          onMouseLeave={e => { if (!saving) (e.currentTarget as HTMLElement).style.background = '#0747bd' }}
        >
          {saving ? (
            <><span style={{ display: 'inline-block', width: 14, height: 14,
              border: '2px solid rgba(255,255,255,.3)', borderTopColor: '#fff',
              borderRadius: '50%', animation: 'paramspin .65s linear infinite' }} />
            Saving...</>
          ) : (
            <><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
              <polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>
            </svg> Save Parameters</>
          )}
        </button>
      </div>

      {/* ── Content: list + editor ─────────────────────────────────────────── */}
      <div style={{ display: 'flex', flex: 1, border: '1px solid #e5e7eb',
        borderRadius: 10, overflow: 'hidden', background: '#fff',
        boxShadow: '0 1px 4px rgba(0,0,0,.06)', minHeight: 0 }}>

        {/* ── Left: parameter list ── */}
        <div style={{ width: 300, borderRight: '1px solid #e5e7eb', flexShrink: 0,
          display: 'flex', flexDirection: 'column' }}>

          {/* List header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '14px 16px 12px', borderBottom: '1px solid #f3f4f6' }}>
            <span style={{ fontWeight: 700, fontSize: 14, color: '#111' }}>
              Parameters
              <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 400,
                color: '#9ca3af' }}>({params.length})</span>
            </span>
            <button onClick={addParam} style={{ display: 'flex', alignItems: 'center', gap: 5,
              padding: '6px 14px', borderRadius: 20, border: 'none',
              background: '#111', color: '#fff', fontSize: 12, fontWeight: 600,
              cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}>
              <span style={{ fontSize: 15, lineHeight: 1 }}>+</span> Add
            </button>
          </div>

          {/* List items */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {params.length === 0 ? (
              <div style={{ padding: '32px 16px', textAlign: 'center',
                color: '#9ca3af', fontSize: 13 }}>
                No parameters yet.<br />Click <strong>+ Add</strong> to create one.
              </div>
            ) : params.map(p => (
              <div key={p.id} onClick={() => setSelectedId(p.id)} style={{
                padding: '12px 14px', cursor: 'pointer',
                borderBottom: '1px solid #f3f4f6',
                background: selectedId === p.id ? '#f0f9ff' : '#fff',
                borderLeft: `3px solid ${selectedId === p.id ? '#0747bd' : 'transparent'}`,
                transition: 'all .1s',
              }}
                onMouseEnter={e => { if (selectedId !== p.id) (e.currentTarget as HTMLElement).style.background = '#f9fafb' }}
                onMouseLeave={e => { if (selectedId !== p.id) (e.currentTarget as HTMLElement).style.background = '#fff' }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                  <span style={{ color: '#9ca3af', fontSize: 14, marginTop: 1, flexShrink: 0 }}>⚙</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: '#111', marginBottom: 2 }}>
                      {p.name}
                    </div>
                    {p.title && p.title !== p.name && (
                      <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 4 }}>{p.title}</div>
                    )}
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 4 }}>
                      <TypeBadge t={p.type} />
                      <VtBadge vt={p.valueType} />
                      {p.hidden && (
                        <span style={{ padding: '1px 7px', borderRadius: 4, fontSize: 11,
                          background: '#f3f4f6', color: '#6b7280', border: '1px solid #e5e7eb' }}>
                          hidden
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: '#9ca3af',
                      fontFamily: "'JetBrains Mono', monospace",
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      maxWidth: 200 }}>
                      {p.value || '—'}
                    </div>
                  </div>
                  <button onClick={e => { e.stopPropagation(); deleteParam(p.id) }} style={{
                    background: 'none', border: '1px solid #e5e7eb', borderRadius: 5,
                    cursor: 'pointer', color: '#9ca3af',
                    width: 26, height: 26, display: 'flex', alignItems: 'center',
                    justifyContent: 'center', flexShrink: 0, padding: 0,
                  }}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = '#fca5a5'; e.currentTarget.style.color = '#ca0c45'; e.currentTarget.style.background = '#fff1f2' }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = '#e5e7eb'; e.currentTarget.style.color = '#9ca3af'; e.currentTarget.style.background = 'none' }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="3 6 5 6 21 6"/>
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                      <path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/>
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Right: editor ── */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px 28px' }}>
          {!selected ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
              height: '100%', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 36 }}>⚙</span>
              <span style={{ fontSize: 14 }}>Select a parameter to edit</span>
            </div>
          ) : (
            <>
              {/* Edit card */}
              <div style={{ border: '1px solid #e5e7eb', borderRadius: 10,
                overflow: 'hidden', maxWidth: 560, marginBottom: 20 }}>
                <div style={{ padding: '14px 20px', borderBottom: '1px solid #e5e7eb',
                  background: '#fafafa', display: 'flex', alignItems: 'center',
                  justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#111' }}>Edit Parameter</div>
                    <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 2 }}>
                      Changes apply on Save
                    </div>
                  </div>
                  <TypeBadge t={selected.type} />
                </div>

                <div style={{ padding: '20px' }}>

                  {/* Type */}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600,
                      color: '#374151', marginBottom: 7 }}>Type</label>
                    <div style={{ position: 'relative', display: 'inline-block' }}>
                      <button onClick={() => { setTypeOpen(o => !o); setVtOpen(false) }} style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        width: 180, padding: '9px 12px', border: '1px solid #e5e7eb',
                        borderRadius: 6, background: '#fff', cursor: 'pointer',
                        fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                        gap: 8,
                      }}>
                        <span style={{ textTransform: 'capitalize' }}>{selected.type}</span>
                        <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                      </button>
                      {typeOpen && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 50,
                          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                          boxShadow: '0 4px 16px rgba(0,0,0,.1)', minWidth: 180, marginTop: 4 }}>
                          {(['variable', 'parameter'] as ParamType[]).map(t => (
                            <button key={t} onClick={() => { patchSelected({ type: t }); setTypeOpen(false) }} style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                              width: '100%', padding: '10px 14px', border: 'none', background: 'none',
                              cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif",
                              color: '#111', textTransform: 'capitalize',
                            }}
                              onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                              onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'none'}
                            >
                              {t}
                              {selected.type === t && <span style={{ fontSize: 12, color: '#0747bd' }}>✓</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Name */}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600,
                      color: '#374151', marginBottom: 7 }}>Name</label>
                    <input value={selected.name}
                      onChange={e => patchSelected({ name: e.target.value })}
                      style={{ ...inp, maxWidth: 460 }}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                    />
                  </div>

                  {/* Title */}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600,
                      color: '#374151', marginBottom: 7 }}>
                      Title
                      <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 400, color: '#9ca3af' }}>
                        — display label shown to user
                      </span>
                    </label>
                    <input value={selected.title ?? ''}
                      onChange={e => patchSelected({ title: e.target.value })}
                      placeholder={selected.name}
                      style={{ ...inp, maxWidth: 460 }}
                      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                      onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                    />
                  </div>

                  {/* Value Type */}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600,
                      color: '#374151', marginBottom: 7 }}>Value Type</label>
                    <div style={{ position: 'relative', display: 'inline-block' }}>
                      <button onClick={() => { setVtOpen(o => !o); setTypeOpen(false) }} style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        width: 180, padding: '9px 12px', border: '1px solid #e5e7eb',
                        borderRadius: 6, background: '#fff', cursor: 'pointer',
                        fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                        gap: 8,
                      }}>
                        {selected.valueType}
                        <span style={{ fontSize: 9, color: '#9ca3af' }}>▼</span>
                      </button>
                      {vtOpen && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 50,
                          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
                          boxShadow: '0 4px 16px rgba(0,0,0,.1)', minWidth: 180, marginTop: 4 }}>
                          {(['Value', 'Expression', 'Query'] as ParamValueType[]).map(vt => (
                            <button key={vt} onClick={() => { patchSelected({ valueType: vt }); setVtOpen(false) }} style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                              width: '100%', padding: '10px 14px', border: 'none', background: 'none',
                              cursor: 'pointer', fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
                            }}
                              onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
                              onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'none'}
                            >
                              {vt}
                              {selected.valueType === vt && <span style={{ fontSize: 12, color: '#0747bd' }}>✓</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Value / Expression / SQL */}
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600,
                      color: '#374151', marginBottom: 7 }}>
                      {selected.valueType === 'Value' ? 'Value'
                        : selected.valueType === 'Expression' ? 'Expression'
                        : 'SQL Query'}
                    </label>
                    {selected.valueType === 'Value' ? (
                      <input value={selected.value}
                        onChange={e => patchSelected({ value: e.target.value })}
                        style={{ ...inp, maxWidth: 460 }}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                      />
                    ) : (
                      <textarea value={selected.value}
                        onChange={e => patchSelected({ value: e.target.value })}
                        rows={4}
                        placeholder={selected.valueType === 'Query'
                          ? 'SELECT column FROM table ORDER BY 1'
                          : 'Enter expression...'}
                        style={{ ...inp, maxWidth: 460, resize: 'vertical', lineHeight: 1.6,
                          fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                      />
                    )}
                  </div>

                  {/* Hidden toggle */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' }}
                    onClick={() => patchSelected({ hidden: !selected.hidden })}>
                    <div style={{
                      width: 36, height: 20, borderRadius: 10,
                      background: selected.hidden ? '#374151' : '#e5e7eb',
                      position: 'relative', transition: 'background .2s', flexShrink: 0,
                      border: `1px solid ${selected.hidden ? '#374151' : '#d1d5db'}`,
                    }}>
                      <div style={{
                        position: 'absolute', top: 2,
                        left: selected.hidden ? 17 : 2,
                        width: 14, height: 14, borderRadius: '50%',
                        background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)',
                        transition: 'left .2s',
                      }} />
                    </div>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>
                      Hidden
                      <span style={{ marginLeft: 6, fontSize: 12, fontWeight: 400, color: '#9ca3af' }}>
                        — auto-resolved, not shown in modal
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Preview */}
              <div style={{ border: '1px solid #e5e7eb', borderRadius: 10,
                overflow: 'hidden', maxWidth: 560 }}>
                <div style={{ padding: '12px 20px', borderBottom: '1px solid #e5e7eb',
                  background: '#fafafa', fontWeight: 700, fontSize: 13, color: '#111' }}>
                  Preview — JSON output
                </div>
                <pre style={{
                  margin: 0, padding: '14px 20px',
                  background: '#0d1117', color: '#e6edf3',
                  fontSize: 12, fontFamily: "'JetBrains Mono', monospace",
                  lineHeight: 1.7, overflowX: 'auto',
                }}>
                  {JSON.stringify({
                    id:        selected.id,
                    name:      selected.name,
                    title:     selected.title,
                    type:      selected.type,
                    valueType: selected.valueType,
                    value:     selected.value,
                    hidden:    selected.hidden,
                  }, null, 2)}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>

      <style>{`@keyframes paramspin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}