/**
 * Release Notes — what changed in each V4 build, for developers (css-dev designers + css-app runtime).
 * Data: src/releaseNotes.json, written by tools/release.js at every build (PGBuild_EXE_Final.bat).
 */
import { useMemo, useState } from 'react'
import releasesRaw from '../../releaseNotes.json'
import { APP_VERSION } from '../../version'

type Item = { area: string; app: 'css-dev' | 'css-app' | 'both'; type: 'New' | 'Fix' | 'Change'; title: string; detail?: string; commits?: string[] }
type Release = { version: string; date: string; commit?: string; items: Item[] }

const releases = (releasesRaw as unknown as Release[]) ?? []
const AREAS = ['Form', 'Report', 'Dashboard', 'CView', 'Other']
const PRIMARY = '#0747bd'
const TYPE_COLOR: Record<string, string> = { New: '#16a34a', Change: '#0747bd', Fix: '#d97706' }

export default function ReleaseNotesPage() {
  const [area, setArea] = useState<string>('All')
  const [app, setApp] = useState<string>('All')
  const [type, setType] = useState<string>('All')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>(() => (releases[0] ? { [releases[0].version]: true } : {}))

  const ql = q.trim().toLowerCase()
  const shown = useMemo(() => releases.map(r => ({
    ...r,
    items: r.items.filter(it =>
      (area === 'All' || it.area === area) &&
      (app === 'All' || it.app === app || it.app === 'both') &&
      (type === 'All' || it.type === type) &&
      (!ql || `${it.title} ${it.detail ?? ''}`.toLowerCase().includes(ql))),
  })).filter(r => r.items.length || (area === 'All' && app === 'All' && type === 'All' && !ql)), [area, app, type, ql])
  const filtering = area !== 'All' || app !== 'All' || type !== 'All' || !!ql

  const chip = (label: string, on: boolean, click: () => void, color = PRIMARY) => (
    <button key={label} type="button" onClick={click}
      style={{ padding: '5px 12px', borderRadius: 999, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
        border: `1px solid ${on ? color : '#d1d5db'}`, background: on ? color : '#fff', color: on ? '#fff' : '#374151' }}>{label}</button>
  )

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: '#f5f7fa', fontFamily: "'Outfit', sans-serif" }}>
      <div style={{ maxWidth: 1000, margin: '0 auto', padding: '24px 20px 40px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 4 }}>
          <h1 style={{ margin: 0, fontSize: 22, color: '#0d1a3a' }}>Release Notes</h1>
          <span style={{ fontSize: 13, color: '#6b7280' }}>This build: <b style={{ color: PRIMARY, fontFamily: "'JetBrains Mono', monospace" }}>v{APP_VERSION}</b></span>
        </div>
        <p style={{ margin: '0 0 16px', fontSize: 13, color: '#6b7280' }}>
          New features and fixes in css-dev and css-app, per build. For developers.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16, padding: 14, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: '#6b7280', width: 48 }}>Area</span>
            {['All', ...AREAS].map(a => chip(a, area === a, () => setArea(a)))}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: '#6b7280', width: 48 }}>App</span>
            {['All', 'css-dev', 'css-app'].map(a => chip(a, app === a, () => setApp(a)))}
            <span style={{ fontSize: 12, color: '#6b7280', margin: '0 0 0 16px' }}>Type</span>
            {['All', 'New', 'Change', 'Fix'].map(t => chip(t, type === t, () => setType(t), TYPE_COLOR[t] ?? PRIMARY))}
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search notes…" aria-label="Search notes"
              style={{ marginLeft: 'auto', width: 220, maxWidth: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid #d1d5db', fontSize: 13, outline: 'none', fontFamily: 'inherit',
                background: '#fff', color: '#111827' }} />
          </div>
        </div>

        {releases.length === 0 && (
          <div style={{ padding: 30, textAlign: 'center', color: '#6b7280', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10 }}>
            No release notes yet — they are written at the next build.
          </div>
        )}
        {releases.length > 0 && shown.length === 0 && (
          <div style={{ padding: 30, textAlign: 'center', color: '#6b7280', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10 }}>
            Nothing matches these filters. <button type="button" onClick={() => { setArea('All'); setApp('All'); setType('All'); setQ('') }}
              style={{ border: 'none', background: 'none', color: PRIMARY, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Clear filters</button>
          </div>
        )}

        {shown.map(r => {
          const isOpen = filtering || !!open[r.version]
          return (
            <section key={r.version} style={{ marginBottom: 12, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden' }}>
              <button type="button" onClick={() => setOpen(p => ({ ...p, [r.version]: !isOpen }))} aria-expanded={isOpen}
                style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', border: 'none', cursor: 'pointer',
                  background: r.version === APP_VERSION ? '#eef4ff' : '#fff', fontFamily: 'inherit', textAlign: 'left' }}>
                <span style={{ color: PRIMARY, fontSize: 11, width: 10 }}>{isOpen ? '▼' : '▶'}</span>
                <span style={{ fontSize: 16, fontWeight: 700, color: '#0d1a3a', fontFamily: "'JetBrains Mono', monospace" }}>v{r.version}</span>
                <span style={{ fontSize: 12.5, color: '#6b7280' }}>{r.date}</span>
                {r.version === APP_VERSION && <span style={{ fontSize: 10.5, fontWeight: 700, color: '#fff', background: PRIMARY, borderRadius: 999, padding: '2px 8px' }}>THIS BUILD</span>}
                <span style={{ marginLeft: 'auto', fontSize: 12, color: '#6b7280' }}>{r.items.length} change{r.items.length === 1 ? '' : 's'}</span>
              </button>
              {isOpen && (
                <div style={{ padding: '4px 16px 14px' }}>
                  {r.items.length === 0 && <div style={{ fontSize: 13, color: '#9ca3af', padding: '8px 0' }}>No css-dev / css-app changes in this build.</div>}
                  {AREAS.map(a => {
                    const list = r.items.filter(i => i.area === a)
                    if (!list.length) return null
                    return (
                      <div key={a} style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#6b7280', letterSpacing: '.06em', textTransform: 'uppercase', marginBottom: 6 }}>{a}</div>
                        {list.map((it, i) => (
                          <div key={i} style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: i ? '1px solid #f1f5f9' : 'none' }}>
                            <span style={{ flexShrink: 0, width: 58, textAlign: 'center', fontSize: 11, fontWeight: 700, color: TYPE_COLOR[it.type] ?? PRIMARY,
                              border: `1px solid ${(TYPE_COLOR[it.type] ?? PRIMARY) + '55'}`, background: (TYPE_COLOR[it.type] ?? PRIMARY) + '12', borderRadius: 6, padding: '2px 0', height: 'fit-content' }}>{it.type}</span>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 600, color: '#111827' }}>
                                {it.title}
                                <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>
                                  {it.app === 'both' ? 'css-dev + css-app' : it.app}
                                </span>
                              </div>
                              {it.detail && <div style={{ fontSize: 12.5, color: '#4b5563', marginTop: 2, lineHeight: 1.5 }}>{it.detail}</div>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
