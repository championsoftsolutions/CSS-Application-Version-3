/**
 * DPDPAuditPanel — DPDP Audit, Consent & Data Request panel for css-app.
 * Shows in FormToolbar as a shield button when schema.dpdpAudit=true.
 *
 * Tabs:
 *  📋 Access Log   — VIEW/EDIT/DELETE/EXPORT events for this record
 *  🔒 Consent      — grant/revoke consent for personal data use
 *  📨 Requests     — raise / view data subject requests
 */

import { useState, useEffect, useCallback } from 'react'
import { apiInstance } from '../api'
import { dpdpService } from '../services/DPDPService'
import toast from 'react-hot-toast'

interface Props {
  open: boolean
  onClose: () => void
  app: string
  schema: any
  recid: number
  username?: string
  primary?: string
}

type Tab = 'log' | 'consent' | 'requests'

const th: React.CSSProperties = {
  padding: '8px 12px', textAlign: 'left', fontWeight: 600,
  fontSize: 11, color: '#6b7280', textTransform: 'uppercase',
  letterSpacing: '.05em', borderBottom: '2px solid #e5e7eb', whiteSpace: 'nowrap',
  background: '#f9fafb',
}
const td: React.CSSProperties = { padding: '7px 12px', fontSize: 12, verticalAlign: 'top', borderBottom: '1px solid #f3f4f6' }

const EVENT_COLORS: Record<string, string> = {
  VIEW: '#2563eb', EDIT: '#d97706', DELETE: '#dc2626',
  EXPORT: '#7c3aed', CONSENT: '#16a34a', REQUEST: '#0891b2',
}

function fmt(dt: string) {
  try {
    return new Date(dt).toLocaleString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    })
  } catch { return dt }
}

function winBtn(bg: string): React.CSSProperties {
  return {
    width: 22, height: 22, borderRadius: '50%', border: 'none',
    background: bg, cursor: 'pointer', display: 'flex',
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    padding: 0,
  }
}

export default function DPDPAuditPanel({ open, onClose, app, schema, recid, primary = '#0747bd' }: Props) {
  const [tab,      setTab]      = useState<Tab>('log')
  const [logs,     setLogs]     = useState<any[]>([])
  const [consents, setConsents] = useState<any[]>([])
  const [requests, setRequests] = useState<any[]>([])
  const [loading,  setLoading]  = useState(false)
  const [pos,      setPos]      = useState({ x: 0, y: 0 })
  const [maximized,setMax]      = useState(false)

  // Consent form
  const [consentFor, setConsentFor] = useState('')
  const [consentNote, setConsentNote] = useState('')

  // Request form
  const [reqType, setReqType] = useState<'ACCESS'|'ERASURE'|'CORRECTION'|'PORTABILITY'>('ACCESS')
  const [reqNote, setReqNote] = useState('')

  const screenName = schema?.name ?? ''
  const piiFields  = dpdpService.getPIIFields(schema)

  const loadLogs = useCallback(async () => {
    if (!app || !screenName || !recid) return
    setLoading(true)
    try {
      const [l, c, r] = await Promise.all([
        apiInstance.get(`/api/dpdp/${app}/logs`, { params: { screen: screenName, record_id: recid, limit: 200 } }),
        apiInstance.get(`/api/dpdp/${app}/consents`, { params: { screen: screenName, record_id: recid } }),
        apiInstance.get(`/api/dpdp/${app}/requests`, { params: { screen: screenName } }),
      ])
      setLogs(l.data?.logs ?? [])
      setConsents(c.data?.consents ?? [])
      setRequests(r.data?.requests ?? [])
    } catch { }
    finally { setLoading(false) }
  }, [app, screenName, recid])

  useEffect(() => { if (open) loadLogs() }, [open, loadLogs])
  useEffect(() => { if (open) { setPos({ x: 0, y: 0 }); setMax(false) } }, [open])

  const handleDrag = (e: React.MouseEvent) => {
    if (maximized) return
    e.preventDefault()
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y
    const onMove = (ev: MouseEvent) => setPos({ x: ev.clientX - sx, y: ev.clientY - sy })
    const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const grantConsent = async (granted: boolean) => {
    if (!consentFor.trim()) { toast.error('Please specify what the consent is for'); return }
    try {
      await dpdpService.recordConsent(app, screenName, recid, consentFor, granted, consentNote)
      toast.success(granted ? 'Consent granted' : 'Consent revoked')
      setConsentFor(''); setConsentNote('')
      loadLogs()
    } catch { toast.error('Failed to record consent') }
  }

  const raiseRequest = async () => {
    try {
      await dpdpService.raiseRequest(app, reqType, screenName, recid, reqNote)
      toast.success('Data request submitted')
      setReqNote('')
      loadLogs()
    } catch { toast.error('Failed to submit request') }
  }

  // ── ERASURE: anonymize PII fields in DB ──────────────────────────────────────
  const handleErasure = async (requestId: number) => {
    if (!confirm('⚠️ இந்த record-இன் PII fields நிரந்தரமாக [ERASED] ஆகும். தொடரவா?')) return
    try {
      await apiInstance.post(`/api/dpdp/${app}/requests/${requestId}/erasure`, {
        handled_by: dpdpService.getUsername()
      })
      toast.success('✅ PII fields erased successfully')
      loadLogs()
    } catch (e: any) {
      toast.error('Erasure failed: ' + (e?.response?.data?.error || e.message))
    }
  }

  // ── PORTABILITY: export record data as JSON download ─────────────────────────
  const handlePortability = async (requestId: number) => {
    try {
      const { data } = await apiInstance.post(`/api/dpdp/${app}/requests/${requestId}/portability`, {
        handled_by: dpdpService.getUsername()
      })
      if (data.status && data.export) {
        // Trigger JSON download
        const blob = new Blob([JSON.stringify(data.export, null, 2)], { type: 'application/json' })
        const url  = URL.createObjectURL(blob)
        const a    = document.createElement('a')
        a.href     = url
        a.download = `data_export_${data.export.screen}_${data.export.recordId}_${Date.now()}.json`
        a.click()
        URL.revokeObjectURL(url)
        toast.success('✅ Data exported and downloaded')
        loadLogs()
      }
    } catch (e: any) {
      toast.error('Export failed: ' + (e?.response?.data?.error || e.message))
    }
  }

  // ── CORRECTION: open form in edit mode ───────────────────────────────────────
  const handleCorrection = (requestId: number) => {
    // Close the panel and let parent open the form in edit mode
    // The form is already open (this panel opens from within a form)
    toast.success('📝 Record edit mode — PII fields திருத்தவும், பிறகு Save பண்ணவும்')
    // Mark request as IN_PROGRESS automatically
    apiInstance.put(`/api/dpdp/${app}/requests/${requestId}`, {
      status: 'IN_PROGRESS',
      handled_by: dpdpService.getUsername()
    }).then(() => loadLogs()).catch(() => {})
    onClose()
  }

  if (!open) return null

  const winStyle: React.CSSProperties = maximized
    ? { position: 'fixed', inset: 0, width: '100vw', height: '100vh', borderRadius: 0, zIndex: 1400 }
    : { position: 'fixed', left: `calc(50% + ${pos.x}px)`, top: `calc(50% + ${pos.y}px)`,
        transform: 'translate(-50%,-50%)', width: 860, height: 580,
        borderRadius: 12, zIndex: 1400 }

  const inp: React.CSSProperties = {
    width: '100%', padding: '7px 10px', border: '1px solid #d1d5db',
    borderRadius: 6, fontSize: 12, fontFamily: 'inherit', outline: 'none',
    background: '#fff', color: '#111', boxSizing: 'border-box',
  }

  return (
    <>
      {/* Backdrop */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 1399, background: 'rgba(0,0,0,.4)' }} onClick={onClose} />

      <div style={{ background: '#fff', boxShadow: '0 16px 56px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column', fontFamily: 'Outfit,sans-serif', ...winStyle }}>

        {/* Header */}
        <div onMouseDown={handleDrag} style={{
          display: 'flex', alignItems: 'center', gap: 10, padding: '0 12px 0 16px', height: 46,
          background: '#1e293b', flexShrink: 0, cursor: maximized ? 'default' : 'move', userSelect: 'none',
        }}>
          <span style={{ fontSize: 16 }}>🛡️</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13, color: '#fff' }}>DPDP Audit — {schema?.caption || screenName}</div>
            <div style={{ fontSize: 10, color: '#94a3b8' }}>
              Record #{recid} · {piiFields.length} PII field{piiFields.length !== 1 ? 's' : ''}: {piiFields.join(', ') || 'none marked'}
            </div>
          </div>
          <button onClick={loadLogs} style={{ border: 'none', background: 'rgba(255,255,255,.1)', color: '#fff', cursor: 'pointer', borderRadius: 6, padding: '4px 10px', fontSize: 12 }}>↻</button>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setMax(m => !m)} style={winBtn('#10b981')} title={maximized ? 'Restore' : 'Maximize'}>
              <svg width="8" height="8" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="#fff" strokeWidth="1.5" rx="1"/></svg>
            </button>
            <button onClick={onClose} style={winBtn('#ef4444')} title="Close">
              <svg width="8" height="8" viewBox="0 0 10 10"><line x1="1" y1="1" x2="9" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/><line x1="9" y1="1" x2="1" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/></svg>
            </button>
          </div>
        </div>

        {/* Tab bar */}
        <div style={{ display: 'flex', borderBottom: '2px solid #e5e7eb', background: '#f9fafb', flexShrink: 0 }}>
          {([
            { id: 'log',      label: '📋 Access Log',  count: logs.length },
            { id: 'consent',  label: '🔒 Consent',     count: consents.length },
            { id: 'requests', label: '📨 Data Requests', count: requests.length },
          ] as const).map(t => (
            <button key={t.id} onClick={() => setTab(t.id)}
              style={{
                padding: '10px 20px', border: 'none', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit',
                fontWeight: tab === t.id ? 700 : 400,
                color: tab === t.id ? primary : '#6b7280',
                background: 'transparent',
                borderBottom: tab === t.id ? `2px solid ${primary}` : '2px solid transparent',
                marginBottom: -2, whiteSpace: 'nowrap',
              }}>
              {t.label}
              {t.count > 0 && (
                <span style={{ marginLeft: 6, background: tab === t.id ? primary : '#e5e7eb',
                  color: tab === t.id ? '#fff' : '#6b7280', borderRadius: 10,
                  padding: '1px 7px', fontSize: 10, fontWeight: 700 }}>
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>Loading…</div>
          ) : (

            /* ── ACCESS LOG TAB ── */
            tab === 'log' ? (
              <div style={{ flex: 1, overflow: 'auto' }}>
                {logs.length === 0 ? (
                  <div style={{ padding: 48, textAlign: 'center', color: '#9ca3af' }}>
                    <div style={{ fontSize: 28, marginBottom: 8 }}>🛡️</div>
                    <div style={{ fontSize: 13 }}>No DPDP access events recorded for this record</div>
                  </div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th style={th}>Date / Time</th>
                        <th style={th}>Event</th>
                        <th style={th}>User</th>
                        <th style={th}>Purpose</th>
                        <th style={th}>PII Fields</th>
                        <th style={th}>Outcome</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.map((log, i) => (
                        <tr key={log.id} style={{ background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                          <td style={td}>{fmt(log.logged_on)}</td>
                          <td style={td}>
                            <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 4,
                              background: (EVENT_COLORS[log.event_type] ?? '#6b7280') + '18',
                              color: EVENT_COLORS[log.event_type] ?? '#6b7280', fontWeight: 700, fontSize: 11 }}>
                              {log.event_type}
                            </span>
                          </td>
                          <td style={{ ...td, fontWeight: 600, color: primary }}>{log.username}</td>
                          <td style={td}>{log.purpose}</td>
                          <td style={{ ...td, color: '#6b7280' }}>
                            {log.pii_fields
                              ? (() => { try { const p = typeof log.pii_fields === 'string' ? JSON.parse(log.pii_fields) : log.pii_fields; return Array.isArray(p) ? p.join(', ') : String(p) } catch { return log.pii_fields } })()
                              : '—'}
                          </td>
                          <td style={{ ...td, color: log.outcome === 'SUCCESS' ? '#16a34a' : '#dc2626' }}>{log.outcome}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )

            /* ── CONSENT TAB ── */
            : tab === 'consent' ? (
              <div style={{ flex: 1, overflow: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>

                {/* Grant/Revoke form */}
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 16 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                    Record Consent
                  </div>
                  <div style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', marginBottom: 4 }}>Consent Purpose</div>
                      <input style={inp} value={consentFor} onChange={e => setConsentFor(e.target.value)}
                        placeholder="e.g. Marketing communications, Data sharing with partners…"
                        onFocus={e => e.currentTarget.style.borderColor = primary}
                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', marginBottom: 4 }}>Notes (optional)</div>
                      <input style={inp} value={consentNote} onChange={e => setConsentNote(e.target.value)}
                        placeholder="Additional notes…"
                        onFocus={e => e.currentTarget.style.borderColor = primary}
                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => grantConsent(true)}
                      style={{ padding: '7px 18px', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      ✓ Grant Consent
                    </button>
                    <button onClick={() => grantConsent(false)}
                      style={{ padding: '7px 18px', borderRadius: 6, border: '1px solid #dc2626', background: '#fff', color: '#dc2626', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      ✕ Revoke Consent
                    </button>
                  </div>
                </div>

                {/* Consent history */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                    Consent History ({consents.length})
                  </div>
                  {consents.length === 0 ? (
                    <div style={{ color: '#9ca3af', fontSize: 12, fontStyle: 'italic' }}>No consent records</div>
                  ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr>
                          <th style={th}>Date</th>
                          <th style={th}>User</th>
                          <th style={th}>Purpose</th>
                          <th style={th}>Status</th>
                          <th style={th}>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {consents.map((c, i) => (
                          <tr key={c.id} style={{ background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                            <td style={td}>{fmt(c.granted_on)}</td>
                            <td style={{ ...td, fontWeight: 600, color: primary }}>{c.username}</td>
                            <td style={td}>{c.consent_for}</td>
                            <td style={td}>
                              <span style={{ color: c.granted ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                                {c.granted ? '✓ Granted' : '✕ Revoked'}
                              </span>
                            </td>
                            <td style={{ ...td, color: '#6b7280' }}>{c.notes || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )

            /* ── DATA REQUESTS TAB ── */
            : (
              <div style={{ flex: 1, overflow: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>

                {/* Raise request form */}
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 16 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                    Raise Data Subject Request
                  </div>
                  <div style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', marginBottom: 4 }}>Request Type</div>
                      <select value={reqType} onChange={e => setReqType(e.target.value as any)}
                        style={{ ...inp, width: 200 }}>
                        <option value="ACCESS">Access — View my data</option>
                        <option value="CORRECTION">Correction — Fix my data</option>
                        <option value="ERASURE">Erasure — Delete my data</option>
                        <option value="PORTABILITY">Portability — Export my data</option>
                      </select>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', marginBottom: 4 }}>Notes</div>
                      <input style={inp} value={reqNote} onChange={e => setReqNote(e.target.value)}
                        placeholder="Describe your request…"
                        onFocus={e => e.currentTarget.style.borderColor = primary}
                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
                    </div>
                  </div>
                  <button onClick={raiseRequest}
                    style={{ padding: '7px 18px', borderRadius: 6, border: 'none', background: primary, color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                    📨 Submit Request
                  </button>
                </div>

                {/* Requests list */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '.05em' }}>
                    Data Requests ({requests.length})
                  </div>
                  {requests.length === 0 ? (
                    <div style={{ color: '#9ca3af', fontSize: 12, fontStyle: 'italic' }}>No data requests raised</div>
                  ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr>
                          <th style={th}>Date</th>
                          <th style={th}>Type</th>
                          <th style={th}>Requester</th>
                          <th style={th}>Status</th>
                          <th style={th}>Handled By</th>
                          <th style={th}>Notes</th>
                          <th style={th}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {requests.map((r, i) => {
                          const STATUS_COLOR: Record<string,string> = {
                            PENDING: '#d97706', IN_PROGRESS: '#2563eb',
                            COMPLETED: '#16a34a', REJECTED: '#dc2626',
                          }
                          const updateStatus = async (newStatus: string) => {
                            try {
                              await apiInstance.put(`/api/dpdp/${app}/requests/${r.id}`, {
                                status: newStatus,
                                handled_by: dpdpService.getUsername(),
                              })
                              toast.success(`Request ${newStatus.toLowerCase().replace('_', ' ')}`)
                              loadLogs()
                            } catch { toast.error('Failed to update request') }
                          }
                          return (
                            <tr key={r.id} style={{ background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                              <td style={td}>{fmt(r.requested_on)}</td>
                              <td style={td}>
                                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 4,
                                  background: '#0891b218', color: '#0891b2', fontWeight: 700, fontSize: 11 }}>
                                  {r.request_type}
                                </span>
                              </td>
                              <td style={{ ...td, fontWeight: 600, color: primary }}>{r.requester}</td>
                              <td style={td}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span style={{ fontWeight: 700, color: STATUS_COLOR[r.status] ?? '#6b7280' }}>{r.status}</span>
                                  {r.status === 'PENDING' && (
                                    <button onClick={() => updateStatus('IN_PROGRESS')}
                                      style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid #2563eb',
                                        background: '#eff6ff', color: '#2563eb', cursor: 'pointer', fontWeight: 600 }}>
                                      Start
                                    </button>
                                  )}
                                  {r.status === 'IN_PROGRESS' && (<>
                                    <button onClick={() => updateStatus('COMPLETED')}
                                      style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid #16a34a',
                                        background: '#f0fdf4', color: '#16a34a', cursor: 'pointer', fontWeight: 600 }}>
                                      Complete
                                    </button>
                                    <button onClick={() => updateStatus('REJECTED')}
                                      style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid #dc2626',
                                        background: '#fef2f2', color: '#dc2626', cursor: 'pointer', fontWeight: 600 }}>
                                      Reject
                                    </button>
                                  </>)}
                                  {(r.status === 'COMPLETED' || r.status === 'REJECTED') && (
                                    <button onClick={() => updateStatus('PENDING')}
                                      style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid #d1d5db',
                                        background: '#f9fafb', color: '#6b7280', cursor: 'pointer', fontWeight: 600 }}>
                                      Reopen
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td style={td}>{r.handled_by || '—'}</td>
                              <td style={{ ...td, color: '#6b7280' }}>{r.notes || '—'}</td>
                              <td style={td}>
                                {/* Action buttons per request type — only when PENDING or IN_PROGRESS */}
                                {r.status !== 'COMPLETED' && r.status !== 'REJECTED' && (
                                  <div style={{ display: 'flex', gap: 4 }}>
                                    {r.request_type === 'ERASURE' && (
                                      <button
                                        onClick={() => handleErasure(r.id)}
                                        title="PII fields-ஐ [ERASED] ஆக்கு"
                                        style={{ fontSize: 10, padding: '2px 8px', borderRadius: 4,
                                          border: '1px solid #dc2626', background: '#fef2f2',
                                          color: '#dc2626', cursor: 'pointer', fontWeight: 700 }}>
                                        🗑 Erase PII
                                      </button>
                                    )}
                                    {r.request_type === 'PORTABILITY' && (
                                      <button
                                        onClick={() => handlePortability(r.id)}
                                        title="Record data-ஐ JSON-ஆக download பண்ணு"
                                        style={{ fontSize: 10, padding: '2px 8px', borderRadius: 4,
                                          border: '1px solid #0891b2', background: '#ecfeff',
                                          color: '#0891b2', cursor: 'pointer', fontWeight: 700 }}>
                                        📥 Export JSON
                                      </button>
                                    )}
                                    {r.request_type === 'CORRECTION' && (
                                      <button
                                        onClick={() => handleCorrection(r.id)}
                                        title="Form திறந்து data திருத்து"
                                        style={{ fontSize: 10, padding: '2px 8px', borderRadius: 4,
                                          border: '1px solid #d97706', background: '#fffbeb',
                                          color: '#d97706', cursor: 'pointer', fontWeight: 700 }}>
                                        ✏️ Edit Record
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: '8px 16px', borderTop: '1px solid #e5e7eb', flexShrink: 0,
          display: 'flex', justifyContent: 'space-between', color: '#9ca3af', fontSize: 11, background: '#f9fafb' }}>
          <span>Record #{recid} · {screenName}</span>
          <span style={{ color: piiFields.length ? '#dc2626' : '#9ca3af' }}>
            {piiFields.length > 0 ? `🔒 PII: ${piiFields.join(', ')}` : 'No PII fields marked'}
          </span>
        </div>
      </div>
    </>
  )
}