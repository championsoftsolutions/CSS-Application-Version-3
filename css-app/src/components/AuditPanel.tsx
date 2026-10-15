import { useState, useEffect, useCallback, useMemo } from 'react'
import type { AxiosInstance } from 'axios'

// Audit log viewer: the history of ONE record (default) or of all records of the form,
// one block per transaction (a save / delete / cancel) — header fields and grid fields
// (grid + row position), old → new.
interface AuditLog {
  id?: number
  fieldname: string; fieldcaption: string
  oldvalue: string; newvalue: string
  username: string; loggedon: string; recid: string
  action?: string | null; dcname?: string | null; rowno?: number | null; rowstate?: string | null; txnid?: string | null
}
interface Props {
  open: boolean
  onClose: () => void
  app: string
  formname: string
  caption?: string
  /** the open record — its history is shown first */
  recid?: number | string
  /** the record's own createdby / createdon / updateby / updateon */
  recordInfo?: { createdby?: string; createdon?: string; updateby?: string; updateon?: string }
  apiInstance: AxiosInstance
  primary?: string
}

const ACTION: Record<string, { label: string; bg: string; fg: string }> = {
  insert: { label: 'Created',   bg: '#dcfce7', fg: '#166534' },
  update: { label: 'Updated',   bg: '#dbeafe', fg: '#1e40af' },
  delete: { label: 'Deleted',   bg: '#fee2e2', fg: '#991b1b' },
  cancel: { label: 'Cancelled', bg: '#fef3c7', fg: '#92400e' },
}
const fmt = (dt: string) => {
  try { return new Date(dt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) }
  catch { return dt }
}
const th: React.CSSProperties = { padding: '6px 10px', textAlign: 'left', fontWeight: 600, fontSize: 11, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '.04em', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap', background: '#f9fafb' }
const td: React.CSSProperties = { padding: '6px 10px', fontSize: 12, verticalAlign: 'top', borderBottom: '1px solid #f1f5f9' }

export default function AuditPanel({ open, onClose, app, formname, caption, recid, recordInfo, apiInstance, primary = '#0747bd' }: Props) {
  const hasRec = Number(recid) > 0
  const [scope, setScope]     = useState<'record' | 'all'>(hasRec ? 'record' : 'all')
  const [logs, setLogs]       = useState<AuditLog[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState<string | null>(null)
  const [search, setSearch]   = useState('')
  const [maxed, setMaxed]     = useState(false)
  // expanded transactions: the newest one opens by default
  const [openTx, setOpenTx]   = useState<Set<string> | null>(null)

  useEffect(() => { if (open) { setScope(hasRec ? 'record' : 'all'); setSearch(''); setOpenTx(null) } }, [open, hasRec])
  useEffect(() => { setOpenTx(null) }, [scope])

  const load = useCallback(() => {
    if (!open || !app || !formname) return
    setLoading(true); setError(null)
    const params: any = { formname, limit: scope === 'record' ? 2000 : 500 }
    if (scope === 'record' && hasRec) params.recid = String(recid)
    apiInstance.get(`/api/audit/${app}/logs`, { params })
      .then(r => setLogs(r.data?.logs || []))
      .catch((e: any) => { setLogs([]); setError(e?.response?.data?.message || e?.message || 'Could not load the audit log') })
      .finally(() => setLoading(false))
  }, [open, app, formname, scope, recid, hasRec, apiInstance])
  useEffect(() => { load() }, [load])

  // one block per transaction (txnid; older entries: same time + user + record)
  const txns = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = q ? logs.filter(l => [l.fieldcaption, l.fieldname, l.username, l.oldvalue, l.newvalue, l.dcname, l.recid].some(v => String(v ?? '').toLowerCase().includes(q))) : logs
    const map = new Map<string, { key: string; at: string; user: string; action: string; recid: string; items: AuditLog[] }>()
    for (const l of rows) {
      const key = l.txnid || `${String(l.loggedon).slice(0, 19)}|${l.username}|${l.recid}`
      if (!map.has(key)) map.set(key, { key, at: l.loggedon, user: l.username, action: l.action || 'update', recid: l.recid, items: [] })
      map.get(key)!.items.push(l)
    }
    const list = [...map.values()]
    for (const t of list) t.items.sort((a, b) => (a.dcname ? 1 : 0) - (b.dcname ? 1 : 0) || String(a.dcname ?? '').localeCompare(String(b.dcname ?? '')) || (Number(a.rowno ?? 0) - Number(b.rowno ?? 0)) || (Number(a.id ?? 0) - Number(b.id ?? 0)))
    return list
  }, [logs, search])

  const isOpen = (k: string, i: number) => openTx ? openTx.has(k) : i === 0
  const toggle = (k: string, i: number) => setOpenTx(prev => {
    const n = new Set(prev ?? (txns[0] ? [txns[0].key] : []))
    if (isOpen(k, i)) n.delete(k); else n.add(k)
    return n
  })
  // who created / last changed the record: its own columns, else the log
  const created = useMemo(() => {
    if (recordInfo?.createdby || recordInfo?.createdon) return { by: recordInfo.createdby || '', on: recordInfo.createdon || '' }
    const ins = [...logs].reverse().find(l => l.action === 'insert')
    return ins ? { by: ins.username, on: ins.loggedon } : null
  }, [recordInfo, logs])
  const updated = useMemo(() => {
    if (recordInfo?.updateby) return { by: recordInfo.updateby, on: recordInfo.updateon || '' }
    const up = logs.find(l => l.action === 'update')
    return up ? { by: up.username, on: up.loggedon } : null
  }, [recordInfo, logs])

  if (!open) return null
  const title = caption || formname
  return (
    <div role="dialog" aria-modal="true" aria-label="Audit log" onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: maxed ? 0 : 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: maxed ? 0 : 12, width: maxed ? '100vw' : 'min(980px, 100%)', height: maxed ? '100vh' : 'min(640px, 92vh)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 24px 60px rgba(0,0,0,.3)' }}>
        <div style={{ background: primary, color: '#fff', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ fontWeight: 700, fontSize: 14, flex: 1 }}>Audit Log — {title}{scope === 'record' && hasRec ? ` · record ${recid}` : ''}</div>
          <button onClick={() => setMaxed(m => !m)} title={maxed ? 'Restore' : 'Maximize'} style={{ background: 'rgba(255,255,255,.15)', color: '#fff', border: 'none', borderRadius: 6, padding: '3px 8px', cursor: 'pointer' }}>{maxed ? '❐' : '⛶'}</button>
          <button onClick={onClose} title="Close" style={{ background: '#ef4444', color: '#fff', border: 'none', borderRadius: 6, padding: '3px 9px', cursor: 'pointer', fontWeight: 700 }}>✕</button>
        </div>
        <div style={{ padding: '10px 14px', display: 'flex', gap: 10, alignItems: 'center', borderBottom: '1px solid #e5e7eb', flexWrap: 'wrap' }}>
          {hasRec && (
            <div style={{ display: 'flex', border: '1px solid #d1d5db', borderRadius: 7, overflow: 'hidden' }}>
              {(['record', 'all'] as const).map(sc => (
                <button key={sc} onClick={() => setScope(sc)} style={{ padding: '5px 12px', fontSize: 12, border: 'none', cursor: 'pointer',
                  background: scope === sc ? primary : '#fff', color: scope === sc ? '#fff' : '#374151' }}>{sc === 'record' ? 'This record' : 'All records'}</button>
              ))}
            </div>
          )}
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search field, value, user…"
            style={{ flex: 1, minWidth: 180, padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 7, fontSize: 12 }} />
          <button onClick={load} style={{ padding: '5px 12px', fontSize: 12, border: '1px solid #d1d5db', borderRadius: 7, background: '#fff', cursor: 'pointer' }}>↻ Refresh</button>
          <span style={{ fontSize: 12, color: '#6b7280' }}>{txns.length} transaction{txns.length === 1 ? '' : 's'}</span>
          <button onClick={() => setOpenTx(new Set(txns.map(t => t.key)))} style={{ padding: '5px 10px', fontSize: 12, border: '1px solid #d1d5db', borderRadius: 7, background: '#fff', cursor: 'pointer' }}>Expand all</button>
          <button onClick={() => setOpenTx(new Set())} style={{ padding: '5px 10px', fontSize: 12, border: '1px solid #d1d5db', borderRadius: 7, background: '#fff', cursor: 'pointer' }}>Collapse all</button>
        </div>
        {scope === 'record' && hasRec && (created || updated) && (
          <div style={{ padding: '8px 14px', display: 'flex', gap: 24, flexWrap: 'wrap', borderBottom: '1px solid #e5e7eb', background: '#fff', fontSize: 12.5, color: '#374151' }}>
            {created && <span><span style={{ color: '#6b7280' }}>Created by</span> <b>{created.by || '—'}</b>{created.on ? <> <span style={{ color: '#6b7280' }}>on</span> <b>{fmt(created.on)}</b></> : null}</span>}
            {updated && <span><span style={{ color: '#6b7280' }}>Last updated by</span> <b>{updated.by || '—'}</b>{updated.on ? <> <span style={{ color: '#6b7280' }}>on</span> <b>{fmt(updated.on)}</b></> : null}</span>}
          </div>
        )}
        <div style={{ flex: 1, overflow: 'auto', padding: 14, background: '#f8fafc' }}>
          {loading ? <div style={{ color: '#6b7280', fontSize: 13 }}>Loading…</div>
            : error ? <div style={{ color: '#b91c1c', fontSize: 13 }}>{error}</div>
            : txns.length === 0 ? <div style={{ color: '#6b7280', fontSize: 13 }}>No changes recorded{scope === 'record' && hasRec ? ' for this record' : ''}.</div>
            : txns.map((t, ti) => {
              const a = ACTION[t.action] ?? ACTION.update
              const recordOnly = t.items.length === 1 && t.items[0].fieldname === '*'
              const expanded = !recordOnly && isOpen(t.key, ti)
              return (
                <div key={t.key} style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, marginBottom: 12, overflow: 'hidden' }}>
                  <div role={recordOnly ? undefined : 'button'} tabIndex={recordOnly ? undefined : 0} aria-expanded={recordOnly ? undefined : expanded}
                    onClick={() => { if (!recordOnly) toggle(t.key, ti) }}
                    onKeyDown={e => { if (!recordOnly && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(t.key, ti) } }}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderBottom: expanded ? '1px solid #e5e7eb' : 'none', cursor: recordOnly ? 'default' : 'pointer', userSelect: 'none' }}>
                    <span style={{ width: 12, color: '#6b7280', fontSize: 11 }}>{recordOnly ? '' : expanded ? '▾' : '▸'}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: a.bg, color: a.fg }}>{a.label}</span>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: '#111827' }}>{fmt(t.at)}</span>
                    <span style={{ fontSize: 12, color: '#4b5563' }}>by <b>{t.user}</b></span>
                    {scope === 'all' && <span style={{ fontSize: 12, color: '#6b7280' }}>· record {t.recid}</span>}
                    {!recordOnly && <span style={{ marginLeft: 'auto', fontSize: 11.5, color: '#6b7280' }}>{t.items.length} change{t.items.length === 1 ? '' : 's'}</span>}
                  </div>
                  {expanded && (
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead><tr><th style={th}>Field</th><th style={th}>Grid</th><th style={{ ...th, textAlign: 'right' }}>Row</th><th style={th}>Old value</th><th style={th}>New value</th></tr></thead>
                      <tbody>
                        {t.items.map((l, i) => (
                          <tr key={i}>
                            <td style={{ ...td, fontWeight: 600 }}>{l.fieldcaption || l.fieldname}</td>
                            <td style={{ ...td, color: '#4b5563' }}>{l.dcname || ''}</td>
                            <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono, monospace)', whiteSpace: 'nowrap' }}>
                              {l.rowno ?? ''}
                              {l.rowstate && l.rowstate !== 'changed' && (
                                <span style={{ marginLeft: 6, fontFamily: 'inherit', fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999,
                                  background: l.rowstate === 'deleted' ? '#fee2e2' : '#dcfce7', color: l.rowstate === 'deleted' ? '#991b1b' : '#166534' }}>{l.rowstate}</span>
                              )}
                            </td>
                            <td style={{ ...td, color: '#b91c1c', textDecoration: l.oldvalue ? 'line-through' : 'none', wordBreak: 'break-word' }}>{l.oldvalue || <span style={{ color: '#9ca3af', textDecoration: 'none' }}>—</span>}</td>
                            <td style={{ ...td, color: '#15803d', wordBreak: 'break-word' }}>{l.newvalue || <span style={{ color: '#9ca3af' }}>—</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )
            })}
        </div>
      </div>
    </div>
  )
}