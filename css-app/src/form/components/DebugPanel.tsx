// ── DebugPanel.tsx ─────────────────────────────────────────────────────────
// Runtime diagnostic panel — mirrors BSS "Debug form" window.
// Shows: timestamp, user info, application variables, form field values,
// loaded Select options, pending FK values, field validation errors,
// schema summary (DC list + field counts).
//
// Usage: triggered by a "Debug" button in FormPreview toolbar (dev/admin only).
// ───────────────────────────────────────────────────────────────────────────

import React, { useState, useRef, useCallback, useMemo, useContext } from 'react'
import { FormServiceContext } from '../service/FormContext'
import { appService } from '../../services/AppService'

// ── Types ────────────────────────────────────────────────────────────────────

interface Props {
  onClose: () => void
}

type Tab = 'appvars' | 'values' | 'options' | 'schema' | 'errors'

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtVal(v: any): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'T' : 'F'
  if (typeof v === 'object' && 'label' in v) return `${v.label} (${v.value})`
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 120)
  return String(v)
}

function fmtNow(): string {
  const d = new Date()
  return d.toLocaleDateString('en-GB').replace(/\//g, '/') + ' ' + d.toTimeString().slice(0, 8)
}

const mono: React.CSSProperties = {
  fontFamily: 'Consolas, "Courier New", monospace',
  fontSize: 12,
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function DebugPanel({ onClose }: Props) {
  const ctx = useContext(FormServiceContext)
  const svc = ctx as any

  const [tab, setTab] = useState<Tab>('appvars')
  const [search, setSearch] = useState('')
  const [copied, setCopied] = useState(false)

  // Drag state
  const dragRef   = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const resizeRef = useRef<{ sx: number; sy: number; ow: number; oh: number } | null>(null)
  const [pos,  setPos]  = useState({ x: 80, y: 60 })
  const [size, setSize] = useState({ w: 760, h: 560 })
  const startDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y }
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return
      setPos({
        x: Math.max(0, dragRef.current.ox + ev.clientX - dragRef.current.sx),
        y: Math.max(0, dragRef.current.oy + ev.clientY - dragRef.current.sy),
      })
    }
    const onUp = () => { dragRef.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [pos])

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    resizeRef.current = { sx: e.clientX, sy: e.clientY, ow: size.w, oh: size.h }
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      setSize({ w: Math.max(400, resizeRef.current.ow + ev.clientX - resizeRef.current.sx), h: Math.max(250, resizeRef.current.oh + ev.clientY - resizeRef.current.sy) })
    }
    const onUp = () => { resizeRef.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
  }, [size])

  // ── Data gathering ──────────────────────────────────────────────────────────
  const appVars: Record<string, any> = useMemo(() => ({
    ...(appService.variables ?? {}),
    ...(svc?.appVars ?? {}),
  }), [svc])

  const schema = svc?.schema
  const username = appService.currentUser ?? (appService.variables as any)?.username ?? '—'
  const userGroup = String((appService.variables as any)?.usergroup ?? '—')
  const userRole = String((appService.variables as any)?.userrole ?? '—')
  const appName = svc?.appName ?? '—'

  // Field values — flatten all DC values
  const allValues: { key: string; val: any; isGrid: boolean }[] = useMemo(() => {
    if (!svc?.values) return []
    const result: { key: string; val: any; isGrid: boolean }[] = []
    const gridTables = new Set(
      (schema?.documents ?? []).filter((d: any) => d.asGrid).map((d: any) => d.tableName)
    )
    for (const [k, v] of Object.entries(svc.values as Record<string, any>)) {
      if (Array.isArray(v)) {
        // Grid table — show row count
        result.push({ key: k, val: `[${(v as any[]).length} row(s)]`, isGrid: true })
      } else if (gridTables.has(k)) {
        result.push({ key: k, val: v, isGrid: true })
      } else {
        result.push({ key: k, val: v, isGrid: false })
      }
    }
    return result
  }, [svc?.values, schema])

  // Grid row details
  const gridDetails: { dc: string; rows: any[] }[] = useMemo(() => {
    if (!svc?.values || !schema) return []
    return (schema.documents ?? [])
      .filter((d: any) => d.asGrid)
      .map((d: any) => ({
        dc: `${d.name} (${d.tableName})`,
        rows: (svc.values[d.tableName] as any[]) ?? [],
      }))
      .filter((g: any) => g.rows.length > 0)
  }, [svc?.values, schema])

  // Schema summary
  const schemaSummary = useMemo(() => {
    if (!schema) return []
    return (schema.documents ?? []).map((d: any) => ({
      dc: d.name,
      caption: d.caption || d.name,
      asGrid: !!d.asGrid,
      tableName: d.tableName,
      fieldCount: (d.fields ?? []).length,
      selectCount: (d.fields ?? []).filter((f: any) => f.modeOfEntry === 'Select').length,
      exprCount: (d.fields ?? []).filter((f: any) => f.exprMode === 'expr' && f.expression).length,
    }))
  }, [schema])

  // Loaded options summary
  const optionsSummary: { field: string; count: number; sample: string }[] = useMemo(() => {
    if (!svc?.fieldOptions) return []
    return Object.entries(svc.fieldOptions as Record<string, any[]>)
      .filter(([, opts]) => opts && opts.length > 0)
      .map(([field, opts]) => ({
        field,
        count: opts.length,
        sample: opts.slice(0, 3).map((o: any) => o.label ?? o.value ?? '?').join(', '),
      }))
  }, [svc?.fieldOptions])

  // Pending select values
  const pendingVals: { field: string; pending: any; isNumeric: boolean }[] = useMemo(() => {
    if (!svc?.pendingSelectValues) return []
    return Object.entries(svc.pendingSelectValues as Record<string, any>)
      .map(([field, pending]) => {
        const isNumeric = typeof pending === 'number' ||
          (typeof pending === 'string' && /^\d{6,}$/.test(String(pending).trim()))
        return { field, pending, isNumeric }
      })
      .filter(({ isNumeric }) => isNumeric)  // only show raw FK ids, not resolved label strings
  }, [svc?.pendingSelectValues])

  // Validation errors
  const validationErrors: { key: string; msg: string }[] = useMemo(() => {
    if (!svc?.fieldValidationErrors) return []
    return Object.entries(svc.fieldValidationErrors as Record<string, string>).map(([key, msg]) => ({
      key, msg,
    }))
  }, [svc?.fieldValidationErrors])

  // ── Export as text ──────────────────────────────────────────────────────────
  const buildTextDump = useCallback(() => {
    const lines: string[] = []
    lines.push(`Date Time: ${fmtNow()}`)
    lines.push(`User Name: ${username}`)
    lines.push(`User Group: ${userGroup}`)
    lines.push(`User Roles: ${userRole}`)
    lines.push(`App: ${appName}  |  Form: ${schema?.name ?? '—'}  |  Record ID: ${svc?.recid ?? 0}`)
    lines.push('')
    lines.push('Application Variables')
    for (const [k, v] of Object.entries(appVars)) {
      lines.push(`     ${k} = ${fmtVal(v)}`)
    }
    lines.push('')
    lines.push('Form Values')
    for (const { key, val, isGrid } of allValues) {
      lines.push(`     ${key} = ${isGrid ? val : fmtVal(val)}`)
    }
    for (const g of gridDetails) {
      lines.push(`  Grid: ${g.dc}`)
      g.rows.forEach((row, i) => {
        lines.push(`     Row ${i + 1}:`)
        for (const [k, v] of Object.entries(row)) {
          lines.push(`       ${k} = ${fmtVal(v)}`)
        }
      })
    }
    lines.push('')
    lines.push('Loaded Select Options')
    for (const o of optionsSummary) {
      lines.push(`     ${o.field}: ${o.count} options — ${o.sample}`)
    }
    if (pendingVals.length) {
      lines.push('')
      lines.push('Pending FK Values (unresolved)')
      for (const p of pendingVals) {
        lines.push(`     ${p.field} = ${fmtVal(p.pending)}`)
      }
    }
    if (validationErrors.length) {
      lines.push('')
      lines.push('Validation Errors')
      for (const e of validationErrors) {
        lines.push(`     ${e.key}: ${e.msg}`)
      }
    }
    return lines.join('\n')
  }, [appVars, allValues, gridDetails, optionsSummary, pendingVals, validationErrors, username, userGroup, userRole, appName, schema, svc])

  const handleCopy = () => {
    navigator.clipboard.writeText(buildTextDump()).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  const handleSave = () => {
    const txt = buildTextDump()
    const blob = new Blob([txt], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `debug_${schema?.name ?? 'form'}_${Date.now()}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleRefresh = () => {
    // Force re-render by toggling tab
    setTab((t: Tab) => { const x = t; setTimeout(() => setTab(x), 10); return 'appvars' })
  }

  // ── Set of actual isReference Select field names (for FK detection) ────────
  const refSelectNames = useMemo(() => {
    const s = new Set<string>()
    for (const doc of schema?.documents ?? []) {
      for (const f of doc.fields ?? []) {
        if (f.modeOfEntry === 'Select' && f.isReference) s.add(f.name)
      }
    }
    return s
  }, [schema])

  // ── Filtered rows ───────────────────────────────────────────────────────────
  const q = search.toLowerCase()
  const filteredVars = Object.entries(appVars).filter(([k, v]) =>
    !q || k.toLowerCase().includes(q) || fmtVal(v).toLowerCase().includes(q))
  const filteredValues = allValues.filter(({ key, val }) =>
    !q || key.toLowerCase().includes(q) || fmtVal(val).toLowerCase().includes(q))
  const filteredOpts = optionsSummary.filter(o =>
    !q || o.field.toLowerCase().includes(q) || o.sample.toLowerCase().includes(q))

  // ── Styles ──────────────────────────────────────────────────────────────────
  const primary = '#1e40af'
  const bg = '#0f172a'
  const surface = '#1e293b'
  const border = '#334155'
  const textMain = '#e2e8f0'
  const textMuted = '#94a3b8'
  const textGreen = '#4ade80'
  const textYellow = '#fbbf24'
  const textRed = '#f87171'
  const textBlue = '#60a5fa'

  const tabStyle = (active: boolean): React.CSSProperties => ({
    padding: '4px 12px',
    border: 'none',
    borderBottom: active ? `2px solid ${textBlue}` : '2px solid transparent',
    background: 'transparent',
    color: active ? textBlue : textMuted,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: active ? 700 : 400,
    fontFamily: 'Outfit, sans-serif',
  })

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    padding: '2px 8px',
    borderBottom: `1px solid ${border}`,
    gap: 8,
    alignItems: 'flex-start',
  }

  const keyStyle: React.CSSProperties = {
    ...mono,
    color: textYellow,
    minWidth: 180,
    flexShrink: 0,
    wordBreak: 'break-all',
  }

  const valStyle: React.CSSProperties = {
    ...mono,
    color: textGreen,
    flex: 1,
    wordBreak: 'break-all',
    whiteSpace: 'pre-wrap',
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{
      position: 'fixed',
      left: pos.x, top: pos.y,
      width: size.w, height: size.h,
      background: bg,
      border: `1px solid ${border}`,
      borderRadius: 6,
      display: 'flex',
      flexDirection: 'column',
      zIndex: 9999,
      boxShadow: '0 20px 60px rgba(0,0,0,.7)',
      fontFamily: 'Outfit, sans-serif',
      overflow: 'hidden',
    }}>
      {/* Title bar */}
      <div
        onMouseDown={startDrag}
        style={{
          background: primary,
          padding: '6px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'move',
          userSelect: 'none',
          flexShrink: 0,
        }}
      >
        <span style={{ color: '#fff', fontWeight: 700, fontSize: 13 }}>
          🔍 Debug Form — {schema?.caption ?? schema?.name ?? '—'}
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ color: '#bfdbfe', fontSize: 11 }}>
            {fmtNow()} | {username} | {appName}
          </span>
          <button onMouseDown={(e: React.MouseEvent) => e.stopPropagation()} onClick={handleRefresh}
            style={{ padding: '2px 8px', borderRadius: 3, border: 'none', background: 'rgba(255,255,255,0.15)', color: '#fff', cursor: 'pointer', fontSize: 11 }}>
            ↺ Refresh
          </button>
          <button onMouseDown={(e: React.MouseEvent) => e.stopPropagation()} onClick={handleSave}
            style={{ padding: '2px 8px', borderRadius: 3, border: 'none', background: 'rgba(255,255,255,0.15)', color: '#fff', cursor: 'pointer', fontSize: 11 }}>
            💾 Save
          </button>
          <button onMouseDown={(e: React.MouseEvent) => e.stopPropagation()} onClick={handleCopy}
            style={{ padding: '2px 8px', borderRadius: 3, border: 'none', background: copied ? '#16a34a' : 'rgba(255,255,255,0.15)', color: '#fff', cursor: 'pointer', fontSize: 11 }}>
            {copied ? '✓ Copied' : '📋 Copy'}
          </button>
          <button onMouseDown={(e: React.MouseEvent) => e.stopPropagation()} onClick={onClose}
            style={{ padding: '2px 8px', borderRadius: 3, border: 'none', background: '#dc2626', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
            ✕ Exit
          </button>
        </div>
      </div>

      {/* Info bar */}
      <div style={{ background: surface, padding: '3px 12px', flexShrink: 0, borderBottom: `1px solid ${border}` }}>
        <span style={{ ...mono, fontSize: 11, color: textMuted }}>
          User: <span style={{ color: textBlue }}>{username}</span>
          {' | '}Group: <span style={{ color: textBlue }}>{userGroup}</span>
          {' | '}Role: <span style={{ color: textBlue }}>{userRole}</span>
          {' | '}RecID: <span style={{ color: svc?.recid > 0 ? textGreen : textMuted }}>{svc?.recid ?? 0}</span>
          {' | '}Modified: <span style={{ color: svc?.modified ? textYellow : textMuted }}>{svc?.modified ? 'YES' : 'NO'}</span>
          {' | '}ReadOnly: <span style={{ color: svc?.readonly ? textRed : textMuted }}>{svc?.readonly ? 'YES' : 'NO'}</span>
          {' | '}OpenForm: <span style={{ color: svc?._isOpenForm ? textYellow : textMuted }}>{svc?._isOpenForm ? 'YES' : 'NO'}</span>
        </span>
      </div>

      {/* Tab bar + search */}
      <div style={{ background: surface, display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: `1px solid ${border}`, flexShrink: 0, padding: '0 8px' }}>
        <div style={{ display: 'flex' }}>
          {([
            ['appvars', `AppVars (${Object.keys(appVars).length})`],
            ['values', `Field Values (${allValues.length})`],
            ['options', `Options (${optionsSummary.length})`],
            ['schema', `Schema (${schemaSummary.length} DCs)`],
            ['errors', `Errors (${validationErrors.length})`],
          ] as [Tab, string][]).map(([t, label]: [Tab, string]) => (
            <button key={t} style={tabStyle(tab === t)} onClick={() => setTab(t)}>
              {label}
              {t === 'errors' && validationErrors.length > 0 && (
                <span style={{ marginLeft: 4, background: '#dc2626', color: '#fff', borderRadius: 10, padding: '0 5px', fontSize: 10 }}>{validationErrors.length}</span>
              )}
              {t === 'options' && pendingVals.length > 0 && (
                <span style={{ marginLeft: 4, background: '#d97706', color: '#fff', borderRadius: 10, padding: '0 5px', fontSize: 10 }}>{pendingVals.length} pending</span>
              )}
            </button>
          ))}
        </div>
        <input
          value={search}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
          placeholder="Filter..."
          style={{ ...mono, background: bg, border: `1px solid ${border}`, color: textMain, borderRadius: 3, padding: '2px 6px', fontSize: 11, width: 120, outline: 'none' }}
        />
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflow: 'auto', background: bg }}>

        {/* App Vars tab */}
        {tab === 'appvars' && (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {filteredVars.map(([k, v]: [string, any]) => (
                <tr key={k} style={{ borderBottom: `1px solid ${border}` }}>
                  <td style={{ ...keyStyle, padding: '2px 8px', width: 200 }}>{k}</td>
                  <td style={{ padding: '2px 4px', color: textMuted, fontSize: 11 }}>=</td>
                  <td style={{ ...valStyle, padding: '2px 8px' }}>{fmtVal(v)}</td>
                </tr>
              ))}
              {filteredVars.length === 0 && (
                <tr><td colSpan={3} style={{ ...mono, color: textMuted, padding: 16, textAlign: 'center' }}>No variables</td></tr>
              )}
            </tbody>
          </table>
        )}

        {/* Field Values tab */}
        {tab === 'values' && (
          <div>
            {/* Header fields */}
            <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700, letterSpacing: 1 }}>
              HEADER FIELDS
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {filteredValues.filter(r => !r.isGrid).map(({ key, val }) => {
                  const isRawFK = val !== null && val !== undefined &&
                    typeof val !== 'object' && typeof val !== 'boolean' &&
                    refSelectNames.has(key) &&
                    /^\d{6,}$/.test(String(val).trim())
                  return (
                    <tr key={key} style={{ borderBottom: `1px solid ${border}`, background: isRawFK ? 'rgba(220,38,38,0.08)' : 'transparent' }}>
                      <td style={{ ...keyStyle, padding: '2px 8px', width: 200 }}>{key}</td>
                      <td style={{ padding: '2px 4px', color: textMuted, fontSize: 11 }}>=</td>
                      <td style={{ ...mono, padding: '2px 8px', color: isRawFK ? textRed : textGreen, fontSize: 12 }}>
                        {fmtVal(val)}
                        {isRawFK && <span style={{ marginLeft: 8, fontSize: 10, color: '#f97316', fontWeight: 700 }}>⚠ unresolved FK</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {/* Grid rows */}
            {gridDetails.map(g => (
              <div key={g.dc}>
                <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700, letterSpacing: 1 }}>
                  GRID: {g.dc.toUpperCase()} — {g.rows.length} ROW(S)
                </div>
                {g.rows.map((row, ri) => (
                  <div key={ri} style={{ borderBottom: `2px solid ${border}` }}>
                    <div style={{ padding: '2px 8px', background: '#1a2744', color: textBlue, fontSize: 11, fontWeight: 600 }}>Row {ri + 1}</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <tbody>
                        {Object.entries(row).filter(([k]) => !q || k.toLowerCase().includes(q)).map(([k, v]: [string, any]) => {
                          const isRawFK = v !== null && v !== undefined &&
                            typeof v !== 'object' && typeof v !== 'boolean' &&
                            refSelectNames.has(k) &&
                            /^\d{6,}$/.test(String(v).trim())
                          return (
                            <tr key={k} style={{ borderBottom: `1px solid ${border}`, background: isRawFK ? 'rgba(220,38,38,0.08)' : 'transparent' }}>
                              <td style={{ ...keyStyle, padding: '1px 8px 1px 20px', width: 200, fontSize: 11 }}>{k}</td>
                              <td style={{ padding: '1px 4px', color: textMuted, fontSize: 10 }}>=</td>
                              <td style={{ ...mono, padding: '1px 8px', fontSize: 11, color: isRawFK ? textRed : textGreen }}>
                                {fmtVal(v as any)}
                                {isRawFK && <span style={{ marginLeft: 8, fontSize: 10, color: '#f97316', fontWeight: 700 }}>⚠ unresolved FK</span>}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {/* Options tab */}
        {tab === 'options' && (
          <div>
            {pendingVals.length > 0 && (
              <>
                <div style={{ padding: '4px 8px', background: '#78350f', color: textYellow, fontSize: 11, fontWeight: 700 }}>
                  ⚠ PENDING FK VALUES — Not Yet Resolved to Option Objects
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>
                    {pendingVals.map(p => (
                      <tr key={p.field} style={{ borderBottom: `1px solid ${border}` }}>
                        <td style={{ ...keyStyle, padding: '2px 8px', width: 200 }}>{p.field}</td>
                        <td style={{ padding: '2px 4px', color: textMuted, fontSize: 11 }}>=</td>
                        <td style={{ ...mono, padding: '2px 8px', color: textYellow, fontSize: 12 }}>
                          {fmtVal(p.pending)}
                          <span style={{ marginLeft: 8, color: textMuted, fontSize: 10 }}>← unresolved FK</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700 }}>
              LOADED SELECT OPTIONS
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: surface }}>
                  <th style={{ ...mono, color: textMuted, fontSize: 10, padding: '3px 8px', textAlign: 'left', fontWeight: 600 }}>FIELD</th>
                  <th style={{ ...mono, color: textMuted, fontSize: 10, padding: '3px 8px', textAlign: 'right', fontWeight: 600 }}>COUNT</th>
                  <th style={{ ...mono, color: textMuted, fontSize: 10, padding: '3px 8px', textAlign: 'left', fontWeight: 600 }}>SAMPLE (first 3)</th>
                </tr>
              </thead>
              <tbody>
                {filteredOpts.map(o => (
                  <tr key={o.field} style={{ borderBottom: `1px solid ${border}` }}>
                    <td style={{ ...keyStyle, padding: '2px 8px', width: 180 }}>{o.field}</td>
                    <td style={{ ...mono, padding: '2px 8px', color: textGreen, fontSize: 12, textAlign: 'right', width: 60 }}>{o.count}</td>
                    <td style={{ ...mono, padding: '2px 8px', color: textMuted, fontSize: 11 }}>{o.sample}</td>
                  </tr>
                ))}
                {filteredOpts.length === 0 && (
                  <tr><td colSpan={3} style={{ ...mono, color: textMuted, padding: 16, textAlign: 'center' }}>No options loaded</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Schema tab */}
        {tab === 'schema' && (
          <div>
            <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700 }}>
              SCHEMA: {schema?.name} — {schema?.caption}
            </div>
            <div style={{ padding: '4px 12px', color: textMuted, fontSize: 11, ...mono }}>
              delCtrl: <span style={{ color: textYellow }}>{schema?.delCtrl || '—'}</span>
              {'  |  '}readonlyCtrl: <span style={{ color: textYellow }}>{schema?.readonlyCtrl || '—'}</span>
              {'  |  '}saveCtrl: <span style={{ color: textYellow }}>{schema?.saveCtrl || '—'}</span>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: surface }}>
                  {['DC', 'Caption', 'Table', 'Grid?', 'Fields', 'Select', 'Expr'].map(h => (
                    <th key={h} style={{ ...mono, color: textMuted, fontSize: 10, padding: '3px 8px', textAlign: 'left', fontWeight: 600 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {schemaSummary.map((s: typeof schemaSummary[0]) => (
                  <tr key={s.dc} style={{ borderBottom: `1px solid ${border}` }}>
                    <td style={{ ...keyStyle, padding: '3px 8px', fontSize: 12 }}>{s.dc}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: textMain, fontSize: 12 }}>{s.caption}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: textMuted, fontSize: 11 }}>{s.tableName}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: s.asGrid ? textGreen : textMuted, fontSize: 12 }}>{s.asGrid ? 'YES' : '—'}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: textBlue, fontSize: 12, textAlign: 'right' }}>{s.fieldCount}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: textYellow, fontSize: 12, textAlign: 'right' }}>{s.selectCount}</td>
                    <td style={{ ...mono, padding: '3px 8px', color: textGreen, fontSize: 12, textAlign: 'right' }}>{s.exprCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Actions summary */}
            <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700, marginTop: 8 }}>
              SCHEME ACTIONS ({(schema?.action ?? []).length})
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {(schema?.action ?? []).map((a: any, i: number) => (
                  <tr key={i} style={{ borderBottom: `1px solid ${border}` }}>
                    <td style={{ ...mono, padding: '2px 8px', color: textYellow, fontSize: 11, width: 80 }}>event={a.event}</td>
                    <td style={{ ...mono, padding: '2px 8px', color: textBlue, fontSize: 11, width: 140 }}>{a.caption || a.name || '—'}</td>
                    <td style={{ ...mono, padding: '2px 8px', color: textMuted, fontSize: 11 }}>
                      {(a.commands ?? []).map((c: any) => c.type).join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Errors tab */}
        {tab === 'errors' && (
          <div>
            {validationErrors.length === 0 ? (
              <div style={{ ...mono, color: textGreen, padding: 20, textAlign: 'center' }}>✓ No validation errors</div>
            ) : (
              <>
                <div style={{ padding: '4px 8px', background: '#450a0a', color: textRed, fontSize: 11, fontWeight: 700 }}>
                  ⛔ VALIDATION ERRORS ({validationErrors.length})
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>
                    {validationErrors.map(e => (
                      <tr key={e.key} style={{ borderBottom: `1px solid ${border}` }}>
                        <td style={{ ...keyStyle, padding: '3px 8px', width: 220, color: textRed }}>{e.key}</td>
                        <td style={{ ...mono, padding: '3px 8px', color: textMain, fontSize: 12 }}>{e.msg}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <div style={{ padding: '4px 8px', background: surface, color: textMuted, fontSize: 11, fontWeight: 700, marginTop: 8 }}>
              FORM STATE FLAGS
            </div>
            {[
              ['deleteControl', svc?.deleteControl],
              ['saveControl', svc?.saveControl],
              ['readonly', svc?.readonly],
              ['modified', svc?.modified],
              ['enableDelete', svc?.enableDelete],
              ['enableNew', svc?.enableNew],
              ['_isOpenForm', svc?._isOpenForm],
              ['openRecordCount', svc?.openRecordCount],
            ].map(([k, v]: any[]) => (
              <div key={String(k)} style={rowStyle}>
                <span style={keyStyle}>{String(k)}</span>
                <span style={{ ...valStyle, color: v ? textGreen : textMuted }}>{String(v ?? '—')}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Status bar */}
      <div style={{ background: surface, borderTop: `1px solid ${border}`, padding: '2px 12px', flexShrink: 0 }}>
        <span style={{ ...mono, fontSize: 10, color: textMuted }}>
          AppVars: {Object.keys(appVars).length}
          {' | '}Values: {allValues.length}
          {' | '}Options loaded: {optionsSummary.length}
          {' | '}Pending: {pendingVals.length}
          {' | '}Errors: {validationErrors.length}
          {' | '}userModified: {(svc?.userModifiedFields as Set<string>)?.size ?? 0}
        </span>
      </div>
        {/* Resize handle */}
        <div onMouseDown={startResize} style={{
          position: 'absolute', bottom: 0, right: 0, width: 14, height: 14,
          cursor: 'se-resize', zIndex: 10,
          borderTop: `2px solid ${border}`, borderLeft: `2px solid ${border}`,
          borderRadius: '0 0 6px 0',
        }} />
    </div>
  )
}