/**
 * PrivacyNoticePanel — DPDP Act 2023 compliant Privacy Notice
 * Shown via link in sidebar footer. Fetches from /api/dpdp-policy/privacy-notice.
 */

import { useState, useEffect } from 'react'
import { apiInstance } from '../api'

interface Props {
  open: boolean
  onClose: () => void
  primary?: string
}

function winBtn(bg: string): React.CSSProperties {
  return {
    width: 22, height: 22, borderRadius: '50%', border: 'none',
    background: bg, cursor: 'pointer', display: 'flex',
    alignItems: 'center', justifyContent: 'center', padding: 0,
  }
}

export default function PrivacyNoticePanel({ open, onClose, primary = '#0747bd' }: Props) {
  const [notice, setNotice]   = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [pos, setPos]         = useState({ x: 0, y: 0 })
  const [maximized, setMax]   = useState(false)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    apiInstance.get('/api/dpdp-policy/privacy-notice')
      .then(r => setNotice(r.data?.notice ?? null))
      .catch(() => setNotice(null))
      .finally(() => setLoading(false))
    setPos({ x: 0, y: 0 }); setMax(false)
  }, [open])

  const handleDrag = (e: React.MouseEvent) => {
    if (maximized) return
    e.preventDefault()
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y
    const onMove = (ev: MouseEvent) => setPos({ x: ev.clientX - sx, y: ev.clientY - sy })
    const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  if (!open) return null

  const winStyle: React.CSSProperties = maximized
    ? { position: 'fixed', inset: 0, borderRadius: 0, zIndex: 1400 }
    : {
        position: 'fixed',
        left: `calc(50% + ${pos.x}px)`,
        top: `calc(50% + ${pos.y}px)`,
        transform: 'translate(-50%,-50%)',
        width: 680, height: 600,
        borderRadius: 12, zIndex: 1400,
      }

  return (
    <>
      <div style={{ position: 'fixed', inset: 0, zIndex: 1399, background: 'rgba(0,0,0,.4)' }} onClick={onClose} />

      <div style={{ background: '#fff', boxShadow: '0 16px 56px rgba(0,0,0,.3)',
        display: 'flex', flexDirection: 'column', fontFamily: 'Outfit,sans-serif', ...winStyle }}>

        {/* Header */}
        <div onMouseDown={handleDrag} style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '0 12px 0 16px', height: 46, background: primary,
          flexShrink: 0, cursor: maximized ? 'default' : 'move', userSelect: 'none',
        }}>
          <span style={{ fontSize: 16 }}>🔏</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13, color: '#fff' }}>Privacy Notice</div>
            <div style={{ fontSize: 10, color: 'rgba(255,255,255,.7)' }}>
              Digital Personal Data Protection Act, 2023
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setMax(m => !m)} style={winBtn('#10b981')} title={maximized ? 'Restore' : 'Maximize'}>
              <svg width="8" height="8" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="#fff" strokeWidth="1.5" rx="1"/></svg>
            </button>
            <button onClick={onClose} style={winBtn('#ef4444')} title="Close">
              <svg width="8" height="8" viewBox="0 0 10 10">
                <line x1="1" y1="1" x2="9" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
                <line x1="9" y1="1" x2="1" y2="9" stroke="#fff" strokeWidth="1.8" strokeLinecap="round"/>
              </svg>
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflow: 'auto', padding: 24 }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#9ca3af' }}>Loading…</div>
          ) : !notice ? (
            <div style={{ textAlign: 'center', padding: 40, color: '#9ca3af' }}>Privacy notice not available</div>
          ) : (<>

            {/* Header info */}
            <div style={{ background: `${primary}0d`, border: `1px solid ${primary}30`,
              borderRadius: 10, padding: '14px 18px', marginBottom: 20 }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: primary, marginBottom: 4 }}>
                {notice.organization} — Privacy Notice
              </div>
              <div style={{ display: 'flex', gap: 20, fontSize: 11, color: '#6b7280' }}>
                <span>Version: <b>{notice.version}</b></span>
                <span>Effective: <b>{notice.effectiveDate}</b></span>
                <span>Last Updated: <b>{notice.lastUpdated}</b></span>
              </div>
              <div style={{ marginTop: 8, fontSize: 12, color: '#374151' }}>
                Data Protection Officer:
                <a href={`mailto:${notice.contact}`} style={{ color: primary, marginLeft: 6, fontWeight: 600 }}>
                  {notice.contact}
                </a>
              </div>
            </div>

            {/* Sections */}
            {(notice.sections || []).map((sec: any, i: number) => (
              <div key={i} style={{ marginBottom: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <div style={{
                    width: 24, height: 24, borderRadius: '50%', background: primary,
                    color: '#fff', fontSize: 11, fontWeight: 700,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  }}>{i + 1}</div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#1e293b' }}>{sec.title}</div>
                </div>
                <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.7,
                  paddingLeft: 32, borderLeft: `2px solid ${primary}20` }}>
                  {sec.content}
                </div>
              </div>
            ))}

            {/* Your Rights highlight */}
            <div style={{ background: '#fefce8', border: '1px solid #fde047',
              borderRadius: 8, padding: '12px 16px', marginTop: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 12, color: '#854d0e', marginBottom: 6 }}>
                ⚖️ Exercise Your Rights
              </div>
              <div style={{ fontSize: 12, color: '#713f12', lineHeight: 1.6 }}>
                To exercise your rights under the DPDP Act 2023 (Access, Correction, Erasure, Portability),
                open the relevant record in the application and use the <b>🛡️ DPDP</b> button in the toolbar
                to raise a Data Subject Request.
              </div>
            </div>

          </>)}
        </div>

        {/* Footer */}
        <div style={{ padding: '8px 16px', borderTop: '1px solid #e5e7eb',
          flexShrink: 0, fontSize: 11, color: '#9ca3af', background: '#f9fafb',
          display: 'flex', justifyContent: 'space-between' }}>
          <span>This notice is provided in compliance with DPDP Act 2023</span>
          <span>Section 5 & 6 — Notice and Consent</span>
        </div>
      </div>
    </>
  )
}