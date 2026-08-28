import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useAuthStore } from '../store/auth'
import { useAppService } from '../services/AppServiceContext'
import { getDashboards, runDashboardQuery } from '../api'
import {
  Chart,
  CategoryScale, LinearScale, BarElement, LineElement, PointElement,
  ArcElement, Title, Tooltip, Legend, Filler,
  BarController, LineController, PieController, DoughnutController,
  RadarController, RadialLinearScale, PolarAreaController
} from 'chart.js'

// Register all Chart.js components needed across dashboard widget types
Chart.register(
  CategoryScale, LinearScale, BarElement, LineElement, PointElement,
  ArcElement, Title, Tooltip, Legend, Filler,
  BarController, LineController, PieController, DoughnutController,
  RadarController, RadialLinearScale, PolarAreaController
)

// Expose on window so legacy win.Chart references in ChartCanvas still work
;(window as any).Chart = Chart

// ── Types (mirrors css-dev) ───────────────────────────────────────────────────
interface DashParam  { key: string; label: string; type: string; value: string; options?: string; sql?: string; expression?: string }
interface CompConfig {
  prefix?: string; suffix?: string; format?: string; deltaLabel?: string
  color?: string; valuePrefix?: string; columns?: string[]
  cardBg?: string; valueColor?: string; prefixColor?: string; suffixColor?: string
  titleColor?: string; titleBold?: boolean; subLabelColor?: string; hideDelta?: boolean; hideSubLabel?: boolean; hidden?: boolean
  autoRefresh?: boolean; refreshInterval?: number
  linkType?: string; linkName?: string; linkParam?: string; linkPopup?: boolean
  actions?: ActionItem[]; relations?: CompRelation[]
  drilldown?: boolean   // row click re-runs THIS component with clicked row params
  staticHtml?: string   // static HTML content for text type (skips SQL)
}
interface ActionItem  { id: string; caption: string; linkType: string; linkName: string; linkParam: string; popup?: boolean }
interface CompRelation { id: string; targetId: string; paramMap: string; drilldown?: boolean }
interface Component  { id: string; type: string; title: string; span: number; sql: string; config: CompConfig; data?: any; loading?: boolean; error?: string; drillLabel?: string }
interface DashRow    { id: string; components: Component[]; minHeight?: number }
interface Dashboard  { id: string; name: string; color: string; params: DashParam[]; rows?: DashRow[]; components: Component[] }

interface Props {
  /** If provided, shows only this dashboard by id. If absent, shows the first dashboard. */
  dashboardId?: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const fmtNum = (v: any, cfg: CompConfig): string => {
  const n = parseFloat(v) || 0
  if (cfg.format === 'lakh')    { const l = n / 100000; return l >= 1 ? l.toFixed(2) + 'L' : n.toLocaleString('en-IN') }
  if (cfg.format === 'decimal') return n.toFixed(1)
  return Math.round(n).toLocaleString('en-IN')
}

function badgeColor(s: string) {
  const l = s.toLowerCase()
  if (['active','ok','shipped','success','yes'].includes(l)) return 'green'
  if (['hold','pending','review','warning'].includes(l))     return 'amber'
  if (['inactive','failed','cancelled','no'].includes(l))    return 'red'
  return 'blue'
}

function parseCompData(type: string, rows: any[]): any {
  if (!rows.length) {
    if (['list','trend','progress','scatter','heatmap'].includes(type)) return []
    if (type === 'table')    return { rows: [], headers: [], rawRows: [] }
    if (type === 'gauge')    return { value: 0, max: 100, label: '' }
    if (type === 'number')   return { value: 0, label: '' }
    if (type === 'text')     return { content: '' }
    if (type === 'mixed')    return { labels: [], bars: [], lines: [] }
    return { labels: [], values: [] }  // bar, line, area, donut, pie
  }

  if (type === 'kpi') {
    const r = rows[0]; const keys = Object.keys(r)
    // Case-insensitive column lookup — SQL aliases like "Value", "Desc", "Delta" all work
    const ci = (aliases: string[]) => {
      for (const a of aliases) {
        const found = keys.find(k => k.toLowerCase() === a.toLowerCase())
        if (found !== undefined && r[found] !== undefined && r[found] !== null) return r[found]
      }
      return undefined
    }
    return {
      ...r,
      value:  ci(['value','val'])    ?? r[keys[0]] ?? 0,
      delta:  ci(['delta','change']) ?? null,
      desc:   ci(['desc','label','description']) ?? (keys[2] ? r[keys[2]] : null) ?? null,
      prefix: ci(['prefix'])         ?? (keys[3] ? r[keys[3]] : null) ?? null,
      suffix: ci(['suffix'])         ?? (keys[4] ? r[keys[4]] : null) ?? null,
    }
  }
  if (type === 'bar' || type === 'donut') {
    const keys = Object.keys(rows[0]); const lk = keys[0]; const vk = keys[1] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  if (type === 'list') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r,
      name:  String(r['name']   ?? r[keys[0]] ?? ''),
      value: String(r['value']  ?? r['val']   ?? r['amount'] ?? r[keys[1]] ?? ''),
      badge: String(r['status'] ?? r['badge'] ?? r['state']  ?? ''),
      btype: badgeColor(String(r['status'] ?? r['badge'] ?? '')),
    }))
  }
  if (type === 'table') {
    const hdr = rows.length ? Object.keys(rows[0]) : []
    return { headers: hdr, rows: rows.map(r => Object.values(r).map(v => String(v ?? ''))), rawRows: rows }
  }
  if (type === 'trend') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r, label: String(r[keys[0]] ?? ''), val: parseFloat(r[keys[1]] || '0') || 0, spark: [parseFloat(r[keys[1]] || '0')] }))
  }
  if (type === 'progress') {
    const keys = Object.keys(rows[0]); const vals = rows.map(r => parseFloat(r[keys[1]]) || 0); const max = Math.max(...vals, 1)
    return rows.map((r, i) => ({ ...r, label: String(r[keys[0]] ?? ''), val: String(vals[i]), pct: Math.round((vals[i] / max) * 100) }))
  }
  // line chart / area chart — same as bar
  if (type === 'line' || type === 'area') {
    const keys = Object.keys(rows[0]); const lk = keys[0]; const vk = keys[1] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  // pie — same as donut
  if (type === 'pie') {
    const keys = Object.keys(rows[0]); const lk = keys[0]; const vk = keys[1] ?? keys[0]
    return { labels: rows.map(r => String(r[lk] ?? '')), values: rows.map(r => parseFloat(r[vk]) || 0) }
  }
  // scatter — col0=x, col1=y, col2=label
  if (type === 'scatter') {
    const keys = Object.keys(rows[0])
    return rows.map(r => ({ ...r, x: parseFloat(r[keys[0]]) || 0, y: parseFloat(r[keys[1]] ?? keys[0]) || 0, label: String(r[keys[2]] ?? r[keys[0]] ?? '') }))
  }
  // gauge — single value 0-100
  if (type === 'gauge') {
    const r = rows[0]; const keys = Object.keys(r)
    return { value: parseFloat(r[keys[0]]) || 0, max: parseFloat(r[keys[1]] ?? '100') || 100, label: String(r[keys[2]] ?? '') }
  }
  // number — alias of kpi simplified
  if (type === 'number') {
    const r = rows[0]; const keys = Object.keys(r)
    return { value: r['value'] ?? r['val'] ?? r[keys[0]] ?? 0, label: r['label'] ?? r[keys[1]] ?? '' }
  }
  // heatmap — col0=row, col1=col, col2=value
  if (type === 'heatmap') {
    return rows.map(r => { const keys = Object.keys(r); return { ...r, row: String(r[keys[0]]??''), col: String(r[keys[1]]??''), val: parseFloat(r[keys[2]])||0 }})
  }
  // text/html — col0=content
  if (type === 'text') {
    return rows[0] ? { content: String(Object.values(rows[0])[0] ?? '') } : { content: '' }
  }
  // mixed bar+line — col0=label, col1=bar, col2=line
  if (type === 'mixed') {
    const keys = Object.keys(rows[0])
    return { labels: rows.map(r => String(r[keys[0]]??'')), bars: rows.map(r => parseFloat(r[keys[1]])||0), lines: rows.map(r => parseFloat(r[keys[2]]??keys[1])||0) }
  }
  return rows
}

// ── DashboardViewer ───────────────────────────────────────────────────────────
// ── DashboardViewer ───────────────────────────────────────────────────────────
export default function DashboardViewer({ dashboardId }: Props) {
  const { app, user } = useAuthStore()
  const currentUser = user?.username ?? ''
  const svc = useAppService()
  const navigate = (type: string, name: string, params?: Record<string,string>, popup?: boolean) => {
    if (!type || !name) return
    svc.onOpenPage?.(type.toLowerCase() as 'screen'|'report', name, params ?? {}, !!popup)
  }
  const [dashboards, setDashboards] = useState<Dashboard[]>([])
  const [exprApplied, setExprApplied] = useState(false)
  const [selectOpts, setSelectOpts] = useState<Record<string, {val:string;label:string}[]>>({})
  const [appVars, setAppVars] = useState<Record<string,any>>(() => svc.variables ?? {})
  const [overlayStack, setOverlayStack] = useState<{ comp: Component; label: string; srcId: string }[]>([])
  const overlay = overlayStack.length > 0 ? overlayStack[overlayStack.length - 1] : null
  const pushOverlay = (item: { comp: Component; label: string; srcId: string }) =>
    setOverlayStack(prev => [...prev, item])
  const popOverlay = () => setOverlayStack(prev => prev.slice(0, -1))
  const clearOverlay = () => setOverlayStack([])
  useEffect(() => {
    setAppVars({ ...svc.variables })
    const unsub = svc.isLoginSubject.subscribe(() => setAppVars({ ...svc.variables }))
    return () => unsub()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const cleanId = dashboardId
    ? (dashboardId.match(/\(([^)]+)\)$/) ? dashboardId.match(/\(([^)]+)\)$/)![1] : dashboardId)
    : null
  const [activeId,   setActiveId]   = useState<string | null>(cleanId)
  const [loading,    setLoading]    = useState(true)
  const [error,      setError]      = useState<string | null>(null)
  const chartRefs = useRef<Record<string, any>>({})
  const activeDash = dashboards.find(d => d.id === activeId) ?? dashboards[0] ?? null

  useEffect(() => {
    if (!app) return
    setLoading(true); setError(null)
    getDashboards(app)
      .then(r => {
        const data: Dashboard[] = r.data?.data ?? []
        const normalised = data.map((d: any) => {
          if (d.rows?.length) return d
          return { ...d, rows: [{ id: d.id+'_r0', components: d.components ?? [] }] }
        })
        const filtered = cleanId ? normalised.filter((d: any) => d.id === cleanId) : normalised
        setDashboards(filtered.length ? filtered : data)
        setActiveId(cleanId ?? data[0]?.id ?? null)
        setLoading(false)
      })
      .catch(e => { setError(e?.message ?? 'Failed to load dashboards'); setLoading(false) })
  }, [app, cleanId])

  const runAll = useCallback(async (dash: Dashboard) => {
    if (!app) return
    const paramValues: Record<string, any> = {}
    dash.params.forEach(p => { paramValues[p.key] = p.value })
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      const markLoad = (c: Component) => ({ ...c, loading: true, error: undefined })
      return { ...d, components: d.components.map(markLoad), rows: (d.rows ?? []).map(r => ({ ...r, components: r.components.map(markLoad) })) }
    }))
    const results = await Promise.all(dash.components.map(async comp => {
      try {
        // Skip query if staticHtml is set or sql is empty
        if ((comp.config as any)?.staticHtml || !comp.sql?.trim())
          return { ...comp, loading: false, data: comp.data ?? null }
        const r = await runDashboardQuery(app, comp.sql, paramValues)
        if (r.data?.status === false)
          return { ...comp, loading: false, error: r.data.message || 'Query error', data: undefined }
        return { ...comp, loading: false, data: parseCompData(comp.type, r.data?.rows ?? []) }
      } catch (e: any) {
        return { ...comp, loading: false, error: e.message }
      }
    }))
    setDashboards(prev => prev.map(d => {
      if (d.id !== dash.id) return d
      const compMap = new Map(results.map((c: Component) => [c.id, c]))
      const newRows = (d.rows ?? []).map(r => ({ ...r, components: r.components.map((c: Component) => compMap.get(c.id) ?? c) }))
      return { ...d, components: results, rows: newRows }
    }))
  }, [app])

  useEffect(() => {
    if (activeDash) runAll(activeDash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // ── Component Relations handler ──────────────────────────────────────────────
  const handleRelationClick = (sourceComp: Component, rowData: any, overrideSrcId?: string) => {
    const relations: CompRelation[] = sourceComp.config?.relations ?? []
    if (!relations.length || !app) return
    const dash = dashboards.find(d => d.id === activeId)
    if (!dash) return
    relations.forEach(rel => {
      if (!rel.targetId) return
      const overrides: Record<string,string> = {}
      const paramValues: Record<string,string> = {}
      dash.params.forEach(p => { paramValues[p.key] = p.value })
      rel.paramMap.split(',').forEach((entry: string) => {
        const e = entry.trim(); if (!e) return
        const arrowIdx = e.includes('→') ? e.indexOf('→') : e.includes('->') ? e.indexOf('->') : -1
        const colonIdx = e.indexOf(':')
        if (arrowIdx !== -1) {
          const sep = e.includes('→') ? '→' : '->'
          const [srcCol, targetParam] = e.split(sep).map((s: string) => s.trim())
          const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === srcCol.toLowerCase())
          const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
          overrides[targetParam] = dk ? String(rowData[dk] ?? '') : (srcCol === 'item' && rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : (paramValues[srcCol] ?? ''))
        } else if (colonIdx === -1) {
          const key = e
          const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === key.toLowerCase())
          if (dk) overrides[key] = String(rowData[dk] ?? '')
        } else {
          const key = e.slice(0, colonIdx).trim()
          const val = e.slice(colonIdx + 1).trim()
          if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
            overrides[key] = val.slice(1, -1)
          } else if (val.startsWith('item.')) {
            const col = val.slice(5)
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === col.toLowerCase())
            overrides[key] = dk ? String(rowData[dk] ?? '') : ''
          } else if (val === 'item') {
            const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === key.toLowerCase())
            overrides[key] = dk ? String(rowData[dk] ?? '') : (rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : '')
          } else if (val in appVars) {
            overrides[key] = String(appVars[val] ?? '')
          } else {
            const dk = Object.keys(rowData).find((k: string) => k.toLowerCase() === val.toLowerCase())
            const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark'].includes(k))
            overrides[key] = dk ? String(rowData[dk] ?? '') : (rawKeys[0] ? String(rowData[rawKeys[0]] ?? '') : (paramValues[val] ?? ''))
          }
        }
      })
      const merged: Record<string,string> = { ...paramValues, ...overrides }
      const drillLabel = Object.entries(overrides).filter(([,v]) => v !== '').map(([k,v]) => `${k}: ${v}`).join(', ') || undefined
      const targetCompDef = (dash.components ?? []).find((c: Component) => c.id === rel.targetId)
      const wasHidden = targetCompDef?.config?.hidden ?? false
      if (!targetCompDef) return
      runDashboardQuery(app, targetCompDef.sql, merged).then(r => {
        const errMsg = r.data?.status === false ? (r.data.message || 'Query error') : null
        const rows2: any[] = r.data?.rows ?? []
        if (wasHidden && targetCompDef) {
          // Show as inline overlay at source component position
          const overlayComp: Component = {
            ...targetCompDef, loading: false, error: errMsg||undefined,
            data: errMsg ? undefined : parseCompData(targetCompDef.type, rows2),
            drillLabel
          }
          pushOverlay({ comp: overlayComp, label: drillLabel ?? '', srcId: overrideSrcId ?? sourceComp.id })
          return
        }
        setDashboards(prev => prev.map(d => {
          if (d.id !== activeId) return d
          const upd = (cc: Component) => cc.id === rel.targetId
            ? { ...cc, loading: false, error: errMsg||undefined, data: errMsg ? undefined : parseCompData(cc.type, rows2), drillLabel }
            : cc
          return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
        }))
      }).catch(() => {})
    })
  }

  // ── Load select options + apply expressions ───────────────────────────────────
  const loadSelectOpts = async (params: DashParam[], resolvedValues: Record<string,string>) => {
    if (!app) return
    const newOpts: Record<string, {val:string;label:string}[]> = {}
    await Promise.all(params.map(async p => {
      if (p.type !== 'select' || !p.sql?.trim()) return
      try {
        const r = await runDashboardQuery(app, p.sql, {})
        const rows: any[] = r.data?.rows ?? []
        if (!rows.length) return
        const keys = Object.keys(rows[0])
        newOpts[p.key] = rows.map(row => ({ val: String(row[keys[0]] ?? ''), label: String(row[keys[1]] ?? row[keys[0]] ?? '') }))
      } catch {}
    }))
    setSelectOpts(prev => ({ ...prev, ...newOpts }))
    setDashboards(prev => prev.map(d => ({
      ...d,
      params: d.params.map(p => {
        const resolved = resolvedValues[p.key]
        if (!resolved) return p
        const opts = newOpts[p.key]
        if (opts) return opts.find(o => o.val === resolved) ? { ...p, value: resolved } : p
        return { ...p, value: resolved }
      })
    })))
    setExprApplied(true)
  }

  const prevExprApplied = useRef(false)
  useEffect(() => {
    if (!exprApplied || prevExprApplied.current) return
    prevExprApplied.current = true
    const dash = dashboards.find(d => d.id === activeId) ?? dashboards[0]
    if (dash) runAll(dash)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exprApplied])

  const appliedRef = useRef(false)
  useEffect(() => {
    appliedRef.current = false
    prevExprApplied.current = false
    setExprApplied(false)
    clearOverlay()
  }, [activeId])

  useEffect(() => {
    if (!dashboards.length || appliedRef.current) return
    const vars = appVars
    const resolvedValues: Record<string,string> = {}
    dashboards.forEach(d => {
      d.params.forEach(p => {
        if (!p.expression?.trim()) return
        const expr = p.expression.trim()
        if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(expr)) {
          const val = expr.split('.').reduce((o: any, k) => (o && typeof o === 'object' ? o[k] : undefined), vars)
          if (val !== undefined && val !== null && val !== '') { resolvedValues[p.key] = String(val); return }
        }
        try {
          const keys = Object.keys(vars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
          const vals = keys.map(k => vars[k])
          // eslint-disable-next-line no-new-func
          const result = new Function(...keys, `"use strict"; try { return (${expr}) } catch(e) { return undefined }`)(...vals)
          if (result !== undefined && result !== null && result !== '') resolvedValues[p.key] = String(result)
        } catch {}
      })
    })
    appliedRef.current = true
    const allParams = dashboards.flatMap(d => d.params)
    void loadSelectOpts(allParams, resolvedValues)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboards.length, Object.keys(appVars).length])

  // ── Auto-refresh ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!activeDash) return
    const timers: ReturnType<typeof setInterval>[] = []
    activeDash.components.forEach(comp => {
      if (!comp.config.autoRefresh) return
      if ((comp.config as any)?.staticHtml || !comp.sql?.trim()) return
      const mins = Math.max(0.5, comp.config.refreshInterval ?? 5)
      const id = setInterval(async () => {
        if (!app) return
        const paramValues: Record<string, any> = {}
        activeDash.params.forEach((p: DashParam) => { paramValues[p.key] = p.value })
        try {
          const r = await runDashboardQuery(app, comp.sql, paramValues)
          setDashboards(prev => prev.map(d => {
            if (d.id !== activeDash.id) return d
            const upd = (c: Component) => c.id === comp.id ? { ...c, data: parseCompData(c.type, r.data?.rows ?? []) } : c
            return { ...d, components: d.components.map(upd), rows: (d.rows ?? []).map(r2 => ({ ...r2, components: r2.components.map(upd) })) }
          }))
        } catch {}
      }, mins * 60 * 1000)
      timers.push(id)
    })
    return () => timers.forEach(clearInterval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, activeDash?.components.map((c: Component) => `${c.id}:${c.config.autoRefresh}:${c.config.refreshInterval}`).join(',')])

  const updateParam = (key: string, val: string) => {
    setDashboards(prev => {
      const next = prev.map(d => d.id === activeId
        ? { ...d, params: d.params.map(p => p.key === key ? { ...p, value: val } : p) }
        : d)
      const dash = next.find(d => d.id === activeId)
      if (dash) setTimeout(() => runAll(dash), 0)
      return next
    })
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  if (loading) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
      <div style={{ width: 28, height: 28, border: '3px solid #e5e7eb', borderTopColor: '#0747bd', borderRadius: '50%', animation: 'csspin .7s linear infinite' }} />
      <span style={{ fontSize: 13, color: '#9ca3af' }}>Loading dashboard…</span>
    </div>
  )
  if (error) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ca0c45', fontSize: 13 }}>{error}</div>
  )
  if (!dashboards.length || !activeDash) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#9ca3af' }}>
      <span style={{ fontSize: 32 }}>📊</span>
      <p style={{ fontSize: 13 }}>No dashboards configured for this app.</p>
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', background: '#f3f4f6' }}>
      <style>{`@keyframes csspin{to{transform:rotate(360deg)}} @keyframes overlayPop{from{transform:scale(.95);opacity:0}to{transform:scale(1);opacity:1}}`}</style>
      {/* ── Top bar ── */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e5e7eb', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        {!cleanId && dashboards.length > 1 && dashboards.map(d => (
          <button key={d.id} onClick={() => setActiveId(d.id)} style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 500,
            background: d.id === activeId ? d.color : '#f3f4f6', color: d.id === activeId ? '#fff' : '#6b7280', transition: 'background .15s',
          }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: d.id === activeId ? 'rgba(255,255,255,.7)' : d.color, flexShrink: 0 }} />
            {d.name}
          </button>
        ))}
        {(cleanId || dashboards.length === 1) && (
          <span style={{ fontWeight: 600, fontSize: 14, color: '#0d1a3a', marginRight: 8 }}>{activeDash.name}</span>
        )}
        {activeDash.params.map(p => (
          <ParamPill key={`${p.key}-${exprApplied}`} param={p} loadedOpts={selectOpts[p.key]} onChange={(val: string) => updateParam(p.key, val)} />
        ))}
        <button onClick={() => runAll(activeDash)} title="Refresh" style={{
          marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', border: '1px solid #e5e7eb', borderRadius: 7,
          background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit',
        }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4"/>
          </svg>
          Refresh
        </button>
      </div>

      {/* ── Canvas ── */}
      <div style={{ flex: 1, overflow: 'auto', padding: 16, background: '#f0f2f7' }}>
        {activeDash.components.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 200, color: '#9ca3af', fontSize: 13 }}>
            No components in this dashboard
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {(activeDash.rows ?? [{ id: 'r0', components: activeDash.components }]).map((row: DashRow) => (
              <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 12, gridAutoRows: row.minHeight === 9999 ? 'calc(100vh - 160px)' : `${row.minHeight ?? 120}px`, alignItems: 'stretch' }}>
                {row.components.map(comp => {
                  // Inline overlay — render hidden drilldown at source component position
                  if (overlay?.srcId === comp.id) {
                    const ov = overlay
                    return (
                      <div key={`overlay-${overlayStack.length}`} style={{ gridColumn: `span ${comp.span || 6}`, background: '#fff', border: '2px solid #0747bd', borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', animation: 'overlayPop .18s ease' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid #e5e7eb', background: '#eff6ff', flexShrink: 0 }}>
                          <button onClick={() => popOverlay()}
                            style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 8px', border: '1px solid #0747bd', borderRadius: 6, background: '#fff', cursor: 'pointer', fontSize: 11, color: '#0747bd', fontFamily: 'inherit', fontWeight: 700 }}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
                            Back{overlayStack.length > 1 ? ` (${overlayStack.length - 1})` : ''}
                          </button>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ fontWeight: 700, fontSize: 12, color: '#0d1a3a' }}>{ov.comp.title}</span>
                            {ov.label && <span style={{ fontSize: 10, color: '#9ca3af', marginLeft: 6 }}>{ov.label}</span>}
                          </div>
                          {overlayStack.length > 1 && (
                            <span style={{ fontSize: 10, color: '#9ca3af', background: '#f3f4f6', padding: '2px 7px', borderRadius: 4, whiteSpace: 'nowrap' as const }}>
                              {overlayStack.map((o, i) => (
                                <span key={i}>
                                  {i > 0 && <span style={{ margin: '0 3px' }}>›</span>}
                                  <span
                                    onClick={i < overlayStack.length - 1 ? () => setOverlayStack(prev => prev.slice(0, i + 1)) : undefined}
                                    title={i < overlayStack.length - 1 ? 'Go back here' : undefined}
                                    style={{ cursor: i < overlayStack.length - 1 ? 'pointer' : 'default', color: i === overlayStack.length - 1 ? '#0747bd' : '#6b7280', fontWeight: i === overlayStack.length - 1 ? 700 : 400 }}>
                                    {o.comp.title}
                                  </span>
                                </span>
                              ))}
                            </span>
                          )}
                        </div>
                        <div style={{ flex: 1, overflow: 'auto', padding: '8px 12px' }}>
                          {ov.comp.loading ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
                            : ov.comp.error ? <div style={{ color: '#ca0c45', fontSize: 12 }}>{ov.comp.error}</div>
                            : <CompBody comp={ov.comp} chartRefs={chartRefs}
                              onRowClick={(rowData: any) => {
                                // Fire relations on the OVERLAY component (e.g. Color Wise → Size Wise)
                                if (ov.comp.config?.relations?.length) {
                                  handleRelationClick(ov.comp, rowData, overlay?.srcId ?? undefined)
                                }
                              }}
                            />}
                        </div>
                      </div>
                    )
                  }
                  return (
                    <CompCard key={comp.id} comp={comp} chartRefs={chartRefs}
                      onNavigate={navigate}
                      dashParams={activeDash.params}
                      currentUser={currentUser}
                      appVars={appVars}
                      onRelationClick={handleRelationClick}
                      onDrilldown={(srcComp: Component, rowData: any) => {
                        if (!app) return
                        const dash = dashboards.find(d => d.id === activeId)
                        if (!dash) return
                        const paramValues: Record<string,any> = {}
                        dash.params.forEach(p => { paramValues[p.key] = p.value })
                        const rawKeys = Object.keys(rowData).filter((k: string) => !['label','val','spark','name','badge','btype','pct'].includes(k))
                        rawKeys.forEach((k: string) => { paramValues[k] = rowData[k] })
                        const drillLabel = rawKeys.map(k => `${k}: ${rowData[k]}`).slice(0, 2).join(', ')
                        runDashboardQuery(app, srcComp.sql, paramValues).then(r => {
                          setDashboards(prev => prev.map(d => {
                            if (d.id !== activeId) return d
                            const upd = (cc: Component) => cc.id === srcComp.id
                              ? { ...cc, loading: false, data: parseCompData(cc.type, r.data?.rows ?? []), drillLabel }
                              : cc
                            return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
                          }))
                        }).catch(() => {})
                      }}
                      onReset={() => {
                        if (!app) return
                        const dash = dashboards.find(d => d.id === activeId)
                        if (!dash) return
                        const paramValues: Record<string,any> = {}
                        dash.params.forEach((p: DashParam) => { paramValues[p.key] = p.value })
                        runDashboardQuery(app, comp.sql, paramValues).then(r => {
                          setDashboards(prev => prev.map(d => {
                            if (d.id !== activeDash.id) return d
                            const upd = (cc: Component) => cc.id === comp.id
                              ? { ...cc, loading: false, data: parseCompData(cc.type, r.data?.rows ?? []), drillLabel: undefined, config: { ...cc.config } }
                              : cc
                            return { ...d, components: (d.components ?? []).map(upd), rows: (d.rows ?? []).map(rw => ({ ...rw, components: rw.components.map(upd) })) }
                          }))
                        }).catch(() => {})
                      }}
                      onRefresh={() => {
                        if (!app) return
                        const paramValues: Record<string,any> = {}
                        activeDash.params.forEach((p: DashParam) => { paramValues[p.key] = p.value })
                        runDashboardQuery(app, comp.sql, paramValues)
                          .then(r => setDashboards(prev => prev.map(d => {
                            if (d.id !== activeDash.id) return d
                            const upd = (c: Component) => c.id === comp.id ? { ...c, data: parseCompData(c.type, r.data?.rows ?? []) } : c
                            return { ...d, components: d.components.map(upd), rows: (d.rows ?? []).map(r2 => ({ ...r2, components: r2.components.map(upd) })) }
                          })))
                          .catch(() => {})
                      }} />
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function CustomSelect({ value, opts, onChange }: {
  value: string; opts: {val:string;label:string}[]; onChange: (v: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const current = opts.find(o => o.val === value)

  useEffect(() => {
    if (!open) return
    // Use mousedown to close — but option items use onMouseDown with stopPropagation
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* Trigger */}
      <div onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', minWidth: 60, maxWidth: 180 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#0d1a3a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {current?.label || value || '—'}
        </span>
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ flexShrink: 0, color: '#9ca3af', transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none' }}>
          <path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
        </svg>
      </div>
      {/* Dropdown portal */}
      {open && createPortal(
        <div style={{
          position: 'fixed',
          top: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.bottom + 4 : 0 })(),
          left: (() => { const r = ref.current?.getBoundingClientRect(); return r ? r.left : 0 })(),
          minWidth: Math.max(140, ref.current?.getBoundingClientRect().width ?? 140),
          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
          boxShadow: '0 6px 20px rgba(0,0,0,.12)', zIndex: 9999,
          maxHeight: 240, overflowY: 'auto'
        }}>
          {opts.map((o, i) => (
            <div key={o.val}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); onChange(o.val); setOpen(false) }}
              style={{
                padding: '8px 12px', fontSize: 12, cursor: 'pointer',
                color: o.val === value ? '#0747bd' : '#0d1a3a',
                background: o.val === value ? '#eff6ff' : 'transparent',
                fontWeight: o.val === value ? 600 : 400,
                borderBottom: i < opts.length - 1 ? '1px solid #f3f4f6' : 'none',
              }}
              onMouseEnter={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = '#f8fafc' }}
              onMouseLeave={e => { if (o.val !== value) (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}>
              {o.label}
            </div>
          ))}
        </div>,
        document.body
      )}
    </div>
  )
}

function ParamPill({ param, onChange, loadedOpts }: {
  param: DashParam; onChange: (v: string) => void
  loadedOpts?: {val:string;label:string}[]
}) {
  const s: React.CSSProperties = { border: 'none', background: 'transparent', fontSize: 12, color: '#0d1a3a', padding: 0, outline: 'none', fontFamily: 'inherit' }
  const staticOpts = (param.options || '').split(',').filter(Boolean).map(o => ({ val: o.trim(), label: o.trim() }))
  const selectOpts = loadedOpts?.length ? loadedOpts : staticOpts

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, padding: '3px 10px', height: 30, boxSizing: 'border-box' as const }}>
      <span style={{ fontSize: 11, color: '#9ca3af', whiteSpace: 'nowrap', fontWeight: 500 }}>{param.label}</span>
      <span style={{ color: '#e5e7eb' }}>|</span>
      {param.type === 'date' && (
        <input type="date" value={param.value} onChange={e => onChange(e.target.value)}
          style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, cursor: 'pointer' }} />
      )}
      {param.type === 'select' && (
        <CustomSelect value={param.value} opts={selectOpts} onChange={onChange} />
      )}
      {(param.type === 'text' || param.type === 'number') && (
        <input type={param.type} value={param.value} onChange={e => onChange(e.target.value)}
          style={{ ...s, fontSize: 12, color: '#0d1a3a', fontWeight: 600, width: 90 }} />
      )}
    </div>
  )
}

// ── ActionMenu ────────────────────────────────────────────────────────────────
function ActionMenu({ actions, comp, darkBg, onNavigate, dashParams, currentUser, appVars }: {
  actions: ActionItem[]
  comp: Component
  darkBg: boolean
  onNavigate: (t: string, n: string, p?: Record<string,string>, popup?: boolean) => void
  dashParams?: DashParam[]
  currentUser?: string
  appVars?: Record<string,any>
}) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const btnRef  = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pos) return
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) &&
          btnRef.current  && !btnRef.current.contains(e.target as Node)) setPos(null)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [pos])

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (pos) { setPos(null); return }
    const rect = btnRef.current!.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const filtered = actions.filter(a => a.linkType && a.linkName)
    const menuH = filtered.length * 44
    if (spaceBelow > menuH + 10) {
      setPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
    } else {
      setPos({ top: rect.top - menuH - 4, right: window.innerWidth - rect.right })
    }
  }

  const buildParams = (linkParam: string): Record<string,string> | undefined => {
    if (!linkParam.trim()) return undefined
    const result: Record<string,string> = {}
    const data = comp.data as any ?? {}
    const pm: Record<string,string> = {}
    dashParams?.forEach(p => { pm[p.key] = p.value })
    const vars = appVars ?? {}
    const isUserCol = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())

    // Parse comma-separated entries — each entry is either:
    //   key              → look up in SQL result, then dashParams, then currentUser if user col
    //   key:'value'      → hardcoded string value
    //   key:"value"      → hardcoded string value
    //   key:item.col     → item.col means SQL result column named col
    //   key:varname      → app variable (svc.variables.varname)
    const entries = linkParam.split(',').map(s => s.trim()).filter(Boolean)
    entries.forEach(entry => {
      const colonIdx = entry.indexOf(':')
      if (colonIdx === -1) {
        // Plain column name — look up in SQL result, then dashParams, then user fallback
        const key = entry
        const dk = Object.keys(data).find(k => k.toLowerCase() === key.toLowerCase())
        const dataVal = dk ? String(data[dk] ?? '') : ''
        if (!dataVal && isUserCol(key)) result[key] = currentUser ?? ''
        else result[key] = dataVal || (pm[key] ?? '')
      } else {
        const key = entry.slice(0, colonIdx).trim()
        const val = entry.slice(colonIdx + 1).trim()
        // Quoted string literal: 'ALL' or "ALL"
        if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
          result[key] = val.slice(1, -1)
        }
        // item.colname — SQL result column
        else if (val.startsWith('item.')) {
          const col = val.slice(5)
          const dk = Object.keys(data).find(k => k.toLowerCase() === col.toLowerCase())
          result[key] = dk ? String(data[dk] ?? '') : ''
        }
        // App variable reference (e.g. username, login_branch)
        else if (val in vars) {
          result[key] = String(vars[val] ?? '')
        }
        // username/currentUser shorthand
        else if (['username','currentuser','uname'].includes(val.toLowerCase())) {
          result[key] = currentUser ?? ''
        }
        // Fallback: treat as column name in SQL result; 'item' = first raw SQL col
        else {
          const dk = Object.keys(data).find(k => k.toLowerCase() === val.toLowerCase())
          const rawKeys = Object.keys(data).filter(k => !['label','val','spark'].includes(k))
          const dkItem = val === 'item' ? rawKeys[0] : undefined
          result[key] = dk ? String(data[dk] ?? '') : (dkItem ? String(data[dkItem] ?? '') : (pm[val] ?? ''))
        }
      }
    })
    return Object.keys(result).length ? result : undefined
  }
  const getParamVal = (act: ActionItem) => buildParams(act.linkParam)

  const iconBg    = darkBg ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.05)'
  const iconColor = darkBg ? 'rgba(255,255,255,.85)' : '#6b7280'
  const filtered  = actions.filter(a => a.linkType && a.linkName)

  return (
    <div style={{ position: 'absolute', bottom: 10, right: 10 }}>
      <button ref={btnRef} onClick={toggle} title="Actions"
        style={{ width: 28, height: 28, borderRadius: 6, border: 'none',
          background: pos ? (darkBg ? 'rgba(255,255,255,.25)' : '#e5e8f0') : iconBg,
          color: iconColor, cursor: 'pointer', display: 'flex', alignItems: 'center',
          justifyContent: 'center', fontSize: 16, fontWeight: 700 }}>
        ⋮
      </button>
      {pos && createPortal(
        <div ref={menuRef} style={{ position: 'fixed', top: pos.top, right: pos.right,
          minWidth: 180, background: '#fff', border: '1px solid #e5e7eb',
          borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,.16)',
          zIndex: 9999, overflow: 'hidden' }}>
          {filtered.map((act, i) => (
            <button key={act.id}
              onClick={e => { e.stopPropagation(); setPos(null); onNavigate(act.linkType, act.linkName, getParamVal(act), act.popup) }}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = '#f8f9fc' }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                padding: '10px 14px', border: 'none', background: 'transparent',
                cursor: 'pointer', fontSize: 13, color: '#0d1a3a', textAlign: 'left',
                borderBottom: i < filtered.length - 1 ? '1px solid #f3f4f6' : 'none',
                fontFamily: 'inherit' }}>
              <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4,
                background: act.linkType === 'Report' ? '#fef3c7' : '#eff6ff',
                color: act.linkType === 'Report' ? '#b45309' : '#1d4ed8',
                fontWeight: 600, flexShrink: 0 }}>{act.linkType}</span>
              <span style={{ flex: 1 }}>{act.caption || act.linkName}</span>
              {act.popup && <span style={{ fontSize: 10, color: '#9ca3af',
                background: '#f3f4f6', padding: '1px 5px', borderRadius: 3 }}>popup</span>}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  )
}


// ── isDarkColor helper ────────────────────────────────────────────────────────
function isDarkColor(hex: string): boolean {
  const h = hex.replace('#', '')
  if (h.length !== 6) return false
  const r = parseInt(h.slice(0,2),16)/255
  const g = parseInt(h.slice(2,4),16)/255
  const b = parseInt(h.slice(4,6),16)/255
  return (0.2126*r + 0.7152*g + 0.0722*b) < 0.45
}

// ── CompCard ──────────────────────────────────────────────────────────────────
function CompCard({ comp, onRefresh, onReset, onNavigate, chartRefs, dashParams, currentUser, appVars, onRelationClick, onDrilldown }: { comp: Component; onRefresh: () => void; onReset?: () => void; onNavigate: (type: string, name: string, params?: Record<string,string>, popup?: boolean) => void; chartRefs: React.MutableRefObject<Record<string, any>>; dashParams?: DashParam[]; currentUser?: string; appVars?: Record<string,any>; onRelationClick?: (src: Component, row: any) => void; onDrilldown?: (comp: Component, rowData: any) => void }) {
  const { app: _app } = useAuthStore()
  const cardBg = comp.config?.cardBg || '#fff'
  const darkBg = isDarkColor(cardBg)
  const iconColor   = darkBg ? 'rgba(255,255,255,.7)' : '#9ca3af'
  const iconHoverBg = darkBg ? 'rgba(255,255,255,.15)' : '#f3f4f6'
  const defaultTitleColor = darkBg ? 'rgba(255,255,255,.7)' : '#9ca3af'

  return (
    <div style={{ gridColumn: `span ${comp.span || 6}`, background: cardBg, border: darkBg ? 'none' : '1px solid #e5e7eb', borderRadius: 12, overflow: 'hidden', display: comp.config?.hidden ? 'none' : 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      <div style={{ padding: '12px 14px 6px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 12, color: comp.config?.titleColor || defaultTitleColor, fontWeight: comp.config?.titleBold ? 700 : 400 }}>{comp.title}</span>
          {comp.drillLabel && (
            <span style={{ fontSize: 10, background: '#fef3c7', color: '#b45309', padding: '1px 6px', borderRadius: 4, fontWeight: 600, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}
              title={comp.drillLabel}>⬇ {comp.drillLabel}</span>
          )}
          {comp.config?.autoRefresh && (
            <span title={`Auto-refresh every ${comp.config.refreshInterval ?? 5}m`}
              style={{ fontSize: 10, color: darkBg ? '#86efac' : '#16a34a', background: darkBg ? 'rgba(255,255,255,.15)' : '#dcfce7', padding: '1px 5px', borderRadius: 4, fontWeight: 600 }}>
              ↺{comp.config.refreshInterval ?? 5}m
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {comp.drillLabel && (
            <button onClick={e => { e.stopPropagation(); onReset?.() }} title="Reset drilldown"
              style={{ border: '1px solid #fca5a5', background: '#fff5f5', cursor: 'pointer', color: '#ca0c45', fontSize: 10, padding: '2px 6px', borderRadius: 5, fontWeight: 600, fontFamily: 'inherit' }}>
              ↩ Reset
            </button>
          )}
          <button onClick={onRefresh} title="Refresh"
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = iconHoverBg }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: iconColor, fontSize: 14, padding: '2px 6px', borderRadius: 5, lineHeight: 1, transition: 'background .1s' }}>
            ↺
          </button>
        </div>
      </div>
      <div
        onClick={comp.config?.linkType && comp.config?.linkName && !['trend','list','bar','donut','line','area','pie','scatter','mixed','progress','table','heatmap','gauge','number','text'].includes(comp.type)
          ? () => {
              let params: Record<string,string> | undefined = undefined
              if (comp.config.linkParam?.trim()) {
                const d2 = comp.data as any ?? {}
                const pm2: Record<string,string> = {}
                dashParams?.forEach((p: DashParam) => { pm2[p.key] = p.value })
                const vars2 = appVars ?? {}
                const isUC = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())
                params = {}
                comp.config.linkParam.split(',').map((s: string) => s.trim()).filter(Boolean).forEach((entry: string) => {
                  const ci = entry.indexOf(':')
                  if (ci === -1) {
                    const key = entry
                    const dk = Object.keys(d2).find(k => k.toLowerCase() === key.toLowerCase())
                    const dv = dk ? String(d2[dk] ?? '') : ''
                    params![key] = (!dv && isUC(key)) ? (currentUser ?? '') : (dv || (pm2[key] ?? ''))
                  } else {
                    const key = entry.slice(0, ci).trim()
                    const val = entry.slice(ci + 1).trim()
                    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
                      params![key] = val.slice(1, -1)
                    } else if (val.startsWith('item.')) {
                      const col = val.slice(5)
                      const dk = Object.keys(d2).find(k => k.toLowerCase() === col.toLowerCase())
                      params![key] = dk ? String(d2[dk] ?? '') : ''
                    } else if (val in vars2) {
                      params![key] = String(vars2[val] ?? '')
                    } else if (isUC(val)) {
                      params![key] = currentUser ?? ''
                    } else {
                      const dk = Object.keys(d2).find(k => k.toLowerCase() === val.toLowerCase())
                      params![key] = dk ? String(d2[dk] ?? '') : (pm2[val] ?? val)
                    }
                  }
                })
              }
              onNavigate(comp.config.linkType!, comp.config.linkName!, params, comp.config.linkPopup)
            }
          : undefined}
        style={{ padding: '4px 14px 14px', flex: 1, overflow: 'auto', minHeight: 0, cursor: comp.config?.linkType && comp.config?.linkName ? 'pointer' : 'default' }}>
        {comp.loading
          ? <div style={{ color: '#9ca3af', fontSize: 12 }}>Loading…</div>
          : comp.error
          ? <div style={{ color: '#ca0c45', fontSize: 11 }}>{comp.error}</div>
          : <CompBody comp={comp} chartRefs={chartRefs} appName={_app || ''} dashParams={dashParams}
            onRowClick={(rowData: any) => {
              // Self-drilldown — re-run this component with clicked row params
              if (comp.config?.drilldown) { onDrilldown?.(comp, rowData); return }
              if (comp.config?.relations?.length) onRelationClick?.(comp, rowData)
              if (comp.config?.linkType && comp.config?.linkName) {
              // Build params using the clicked row's data instead of comp.data
              let params: Record<string,string> | undefined = undefined
              if (comp.config.linkParam?.trim()) {
                const pm2: Record<string,string> = {}
                dashParams?.forEach((p: DashParam) => { pm2[p.key] = p.value })
                const vars2 = appVars ?? {}
                const isUC2 = (k: string) => ['uname','username','user_name','userid','user'].includes(k.toLowerCase())
                params = {}
                comp.config.linkParam.split(',').map((s: string) => s.trim()).filter(Boolean).forEach((entry: string) => {
                  const ci = entry.indexOf(':')
                  if (ci === -1) {
                    const key = entry
                    const dk = Object.keys(rowData).find(k => k.toLowerCase() === key.toLowerCase())
                    const dv = dk ? String(rowData[dk] ?? '') : ''
                    params![key] = (!dv && isUC2(key)) ? (currentUser ?? '') : (dv || (pm2[key] ?? ''))
                  } else {
                    const key = entry.slice(0, ci).trim()
                    const val = entry.slice(ci + 1).trim()
                    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
                      params![key] = val.slice(1, -1)
                    } else if (val.startsWith('item.')) {
                      const col = val.slice(5)
                      const dk = Object.keys(rowData).find(k => k.toLowerCase() === col.toLowerCase())
                      params![key] = dk ? String(rowData[dk] ?? '') : ''
                    } else if (val in vars2) {
                      params![key] = String(vars2[val] ?? '')
                    } else if (isUC2(val)) {
                      params![key] = currentUser ?? ''
                    } else {
                      const dk = Object.keys(rowData).find(k => k.toLowerCase() === val.toLowerCase())
                      // 'item' shorthand = first SQL col (skip label/val/spark which are derived)
                      const rawKeys = Object.keys(rowData).filter(k => !['label','val','spark'].includes(k))
                      const dkItem = val === 'item' ? rawKeys[0] : undefined
                      params![key] = dk ? String(rowData[dk] ?? '') : (dkItem ? String(rowData[dkItem] ?? '') : (pm2[val] ?? ''))
                    }
                  }
                })
              }
              onNavigate(comp.config.linkType!, comp.config.linkName!, params, comp.config.linkPopup)
            }
            }}
          />}
      </div>
      {comp.config?.actions && comp.config.actions.length > 0 && (
        <ActionMenu actions={comp.config.actions} comp={comp} darkBg={darkBg} onNavigate={onNavigate} dashParams={dashParams} currentUser={currentUser} appVars={appVars} />
      )}
    </div>
  )
}

// ── ChartCanvas: isolated component so unmount fully destroys canvas DOM node ──
function ChartCanvas({ comp, onRowClick }: { comp: Component; onRowClick?: (rowData: any) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { type, config, data } = comp
  const PALETTE = ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50']

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const win = window as any
    if (!win.Chart) return
    const color = config.color || '#0747bd'
    const d: any = data || { labels: [], values: [] }
    let chart: any = null

    if (type === 'bar') {
      chart = new win.Chart(canvas, {
        type: 'bar',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: color, borderRadius: 4, borderSkipped: false }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) { const i = els[0].index; onRowClick({ item: d.labels[i]??'', label: d.labels[i]??'', value: String(d.values[i]??0), val: d.values[i]??0 }) } } : undefined }
      })
    } else if (type === 'line' || type === 'area') {
      chart = new win.Chart(canvas, {
        type: 'line',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], borderColor: color, backgroundColor: type==='area' ? color+'33' : 'transparent', fill: type==='area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) { const i = els[0].index; onRowClick({ item: d.labels[i]??'', label: d.labels[i]??'', value: String(d.values[i]??0), val: d.values[i]??0 }) } } : undefined }
      })
    } else if (type === 'donut') {
      chart = new win.Chart(canvas, {
        type: 'doughnut',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) { const i = els[0].index; onRowClick({ item: d.labels[i]??'', label: d.labels[i]??'', value: String(d.values[i]??0), val: d.values[i]??0 }) } } : undefined }
      })
    } else if (type === 'pie') {
      chart = new win.Chart(canvas, {
        type: 'pie',
        data: { labels: d.labels||[], datasets: [{ data: d.values||[], backgroundColor: PALETTE, hoverOffset: 4 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) { const i = els[0].index; onRowClick({ item: d.labels[i]??'', label: d.labels[i]??'', value: String(d.values[i]??0), val: d.values[i]??0 }) } } : undefined }
      })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      chart = new win.Chart(canvas, {
        type: 'scatter',
        data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color+'cc', pointRadius: 5 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, onClick: onRowClick ? (_: any, els: any[]) => { if (els.length) onRowClick(rows2[els[0].index]??{}) } : undefined }
      })
    } else if (type === 'mixed') {
      const dm: any = data || { labels: [], bars: [], lines: [] }
      chart = new win.Chart(canvas, {
        type: 'bar',
        data: { labels: dm.labels||[], datasets: [
          { type: 'bar' as const, data: dm.bars||[], backgroundColor: color+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' },
          { type: 'line' as const, data: dm.lines||[], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }
        ]},
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } }, scales: { x: { grid: { display: false } }, y: { position: 'left' as const }, y1: { grid: { display: false }, position: 'right' as const } } }
      })
    }
    return () => { try { chart?.destroy() } catch {} }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <canvas ref={canvasRef} role="img" aria-label={comp.title} style={{ cursor: onRowClick ? 'pointer' : 'default', width: '100%', height: '100%' }} />
}

// ── CompBody ──────────────────────────────────────────────────────────────────
function CompBody({ comp, chartRefs, onRowClick, appName, dashParams }: { comp: Component; chartRefs: React.MutableRefObject<Record<string, any>>; onRowClick?: (rowData: any) => void; appName?: string; dashParams?: DashParam[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const chartInstanceRef = useRef<any>(null)
  const { type, config, data } = comp

  const canvasId = `chart-canvas-${comp.id}`

  useLayoutEffect(() => {
    if (!['bar','donut','line','area','pie','scatter','mixed'].includes(type) || !canvasRef.current) return
    const win = window as any
    if (!win.Chart) return
    // Destroy via canvas id — most reliable method across Chart.js versions
    const destroyAll = () => {
      // Method 1: local instance ref
      try { chartInstanceRef.current?.destroy() } catch {}
      chartInstanceRef.current = null
      // Method 2: shared chartRefs
      try { chartRefs.current[comp.id]?.destroy() } catch {}
      delete chartRefs.current[comp.id]
      // Method 3: Chart.getChart by DOM id (most reliable in v3/v4)
      try { win.Chart?.getChart?.(canvasId)?.destroy() } catch {}
      // Method 4: Chart.getChart by canvas element
      try { win.Chart?.getChart?.(canvasRef.current)?.destroy() } catch {}
      // Method 5: iterate all instances
      try {
        Object.values(win.Chart?.instances ?? {}).forEach((inst: any) => {
          if (inst?.canvas === canvasRef.current || inst?.canvas?.id === canvasId) {
            try { inst.destroy() } catch {}
          }
        })
      } catch {}
    }
    destroyAll()
    const d = (data as any) || { labels: [], values: [] }
    const color = config.color || '#0747bd'
    if (type === 'bar') {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d.labels || [], datasets: [{ data: d.values || [], backgroundColor: color, borderRadius: 4, borderSkipped: false }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d.labels || [])[idx] ?? ''
            const value = (d.values || [])[idx] ?? 0
            // Provide same shape as SQL row: item = label (first col), value = value
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined,
          ...(onRowClick ? { hover: { mode: 'nearest' as const } } : {})
        }
      })
    } else {
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'doughnut',
        data: { labels: d.labels || [], datasets: [{ data: d.values || [], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517'], hoverOffset: 4 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d.labels||[])[idx] ?? ''
            const value = (d.values||[])[idx] ?? 0
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined
        }
      })
    }
    if (type === 'line' || type === 'area') {
      const d2 = (data as any) || { labels: [], values: [] }
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'line',
        data: { labels: d2.labels || [], datasets: [{ data: d2.values || [], borderColor: color2, backgroundColor: type === 'area' ? color2+'33' : 'transparent', fill: type === 'area', tension: 0.4, pointRadius: 3, pointBackgroundColor: color2 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false }, ticks: { font: { size: 10 } } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, ticks: { font: { size: 10 } } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            onRowClick({ item: (d2.labels||[])[idx]??'', label: (d2.labels||[])[idx]??'', value: String((d2.values||[])[idx]??0), val: (d2.values||[])[idx]??0 })
          } : undefined
        }
      })
    } else if (type === 'pie') {
      const d2 = (data as any) || { labels: [], values: [] }
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'pie',
        data: { labels: d2.labels || [], datasets: [{ data: d2.values || [], backgroundColor: ['#0747bd','#1D9E75','#D85A30','#7F77DD','#BA7517','#E91E8C','#00BCD4','#FF9800','#9C27B0','#4CAF50'], hoverOffset: 4 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            const idx = elements[0].index
            const label = (d2.labels||[])[idx]??''; const value = (d2.values||[])[idx]??0
            onRowClick({ item: label, label, value: String(value), val: value })
          } : undefined
        }
      })
    } else if (type === 'scatter') {
      const rows2: any[] = Array.isArray(data) ? data : []
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'scatter',
        data: { datasets: [{ data: rows2.map(r => ({ x: r.x, y: r.y })), backgroundColor: color2+'cc', pointRadius: 5 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx: any) => { const r = rows2[ctx.dataIndex]; return `${r.label}: (${r.x}, ${r.y})` } } } },
          scales: { x: { grid: { color: 'rgba(0,0,0,.04)' } }, y: { grid: { color: 'rgba(0,0,0,.04)' } } },
          onClick: onRowClick ? (_: any, elements: any[]) => {
            if (!elements.length) return
            onRowClick(rows2[elements[0].index] ?? {})
          } : undefined
        }
      })
    } else if (type === 'mixed') {
      const d2 = (data as any) || { labels: [], bars: [], lines: [] }
      const color2 = config.color || '#0747bd'
      chartRefs.current[comp.id] = new win.Chart(canvasRef.current, {
        type: 'bar',
        data: { labels: d2.labels || [], datasets: [
          { type: 'bar' as const, data: d2.bars || [], backgroundColor: color2+'cc', borderRadius: 3, label: 'Bar', yAxisID: 'y' },
          { type: 'line' as const, data: d2.lines || [], borderColor: '#D85A30', backgroundColor: 'transparent', tension: 0.4, pointRadius: 3, pointBackgroundColor: '#D85A30', label: 'Line', yAxisID: 'y1' }
        ]},
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: true, labels: { font: { size: 10 }, boxWidth: 10 } } },
          scales: { x: { grid: { display: false } }, y: { grid: { color: 'rgba(0,0,0,.04)' }, position: 'left' }, y1: { grid: { display: false }, position: 'right' } }
        }
      })
    }
    // Track instance locally
    chartInstanceRef.current = chartRefs.current[comp.id] ?? null
    return () => { destroyAll() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, type, config.color])

  if (type === 'kpi') {
    const d: any = data || {}; const val = d.value ?? '—'; const delta = d.delta
    const prefix  = d.prefix != null ? String(d.prefix) : (config.prefix  || '')
    const suffix  = d.suffix != null ? String(d.suffix) : (config.suffix  || '')
    const subText = d.desc   != null ? String(d.desc)   : (config.deltaLabel || '')
    // Only apply fmtNum if value is a pure number — strings like '4 / 6,20,141' should render as-is
    const strVal = String(val)
    const isNumeric = val !== '—' && /^-?[\d.,]+$/.test(strVal.trim())
    const up = parseFloat(delta) >= 0
    const valueColor    = config.valueColor    || '#0d1a3a'
    const prefixColor   = config.prefixColor   || valueColor
    const suffixColor   = config.suffixColor   || valueColor
    const subLabelColor = config.subLabelColor || '#9ca3af'
    return (
      <div>
        <div style={{ fontSize: 28, fontWeight: 800, lineHeight: 1 }}>
          {prefix && <span style={{ color: prefixColor }}>{prefix}</span>}
          <span style={{ color: valueColor }}>{isNumeric ? fmtNum(val, config) : strVal}</span>
          {suffix && <span style={{ color: suffixColor }}>{suffix}</span>}
        </div>
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
          {!config.hideDelta && delta !== null && delta !== undefined && (
            <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 10, background: up ? '#dcfce7' : '#fee2e2', color: up ? '#16a34a' : '#dc2626' }}>
              {up ? '▲' : '▼'} {Math.abs(parseFloat(delta)).toFixed(1)}%
            </span>
          )}
          {!config.hideSubLabel && subText && <span style={{ fontSize: 11, color: subLabelColor }}>{subText}</span>}
        </div>
      </div>
    )
  }
  if (['bar','donut','line','area','pie','scatter','mixed'].includes(type)) {
    // Key on data identity + type forces ChartCanvas to fully unmount+remount,
    // giving Chart.js a brand-new canvas DOM node — no "canvas already in use" possible
    const chartKey = `${comp.id}-${type}-${JSON.stringify(data)?.length ?? 0}`
    return <div style={{ position: 'relative', height: 180 }}>
      <ChartCanvas key={chartKey} comp={comp} onRowClick={onRowClick} />
    </div>
  }
  if (type === 'list') {
    const rows: any[] = Array.isArray(data) ? data : []
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', padding: '6px 0', borderBottom: i < rows.length - 1 ? '1px solid #f3f4f6' : 'none', gap: 8, fontSize: 12 }}>
            <span style={{ width: 18, color: '#d1d5db', textAlign: 'right', flexShrink: 0 }}>{i + 1}</span>
            <span style={{ flex: 1, color: '#0d1a3a' }}>{r.name}</span>
            <span style={{ color: '#374151', fontVariantNumeric: 'tabular-nums' }}>{r.value}</span>
            {r.badge && (
              <span style={{ padding: '2px 7px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: r.btype === 'green' ? '#dcfce7' : r.btype === 'amber' ? '#fef3c7' : r.btype === 'red' ? '#fee2e2' : '#dbeafe', color: r.btype === 'green' ? '#16a34a' : r.btype === 'amber' ? '#b45309' : r.btype === 'red' ? '#dc2626' : '#1d4ed8' }}>
                {r.badge}
              </span>
            )}
          </div>
        ))}
      </div>
    )
  }
  if (type === 'table') {
    const d: any = data || {}; const cfg: any = comp.config || {}
    const cols: string[] = cfg.columns || Object.keys((d.rows || [[]])[0] || {})
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr>{cols.map((c: string) => <th key={c} style={{ padding: '5px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap' }}>{c}</th>)}</tr></thead>
          <tbody>{(d.rows || []).map((row: string[], i: number) => (
            <tr key={i} onClick={e => { e.stopPropagation(); onRowClick?.((d.rawRows||[])[i] ?? {}) }}
              style={{ cursor: onRowClick ? 'pointer' : 'default' }}
              onMouseEnter={e => { if (onRowClick) (e.currentTarget as HTMLTableRowElement).style.background='#f8fafc' }}
              onMouseLeave={e => { (e.currentTarget as HTMLTableRowElement).style.background='' }}>
              {row.map((cell, j) => <td key={j} style={{ padding: '5px 8px', borderBottom: '1px solid #f9fafb', color: '#374151' }}>{cell}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    )
  }
  if (type === 'progress') {
    const rows: any[] = Array.isArray(data) ? data : []; const color = config.color || '#0747bd'
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 80, color: '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0 }}>{r.label}</span>
            <div style={{ flex: 1, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${r.pct}%`, height: '100%', background: color, borderRadius: 3 }} />
            </div>
            <span style={{ width: 44, textAlign: 'right', color: '#374151', fontVariantNumeric: 'tabular-nums' }}>{r.val}</span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'trend') {
    const rows: any[] = Array.isArray(data) ? data : []; const color = config.color || '#0747bd'
    // Global max across all rows for proportional bars
    const maxVal = Math.max(...rows.map(r => r.val || 0), 1)
    return (
      <div>
        {rows.map((r, i) => (
          <div key={i} onClick={e => { e.stopPropagation(); onRowClick?.(r) }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: i < rows.length - 1 ? '1px solid #f3f4f6' : 'none', fontSize: 12, cursor: onRowClick ? 'pointer' : 'default' }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: color, flexShrink: 0 }} />
            <span style={{ flex: 1, color: '#6b7280' }}>{r.label}</span>
            {/* Proportional bar — width based on global max */}
            <div style={{ width: 60, height: 6, background: '#f3f4f6', borderRadius: 3, overflow: 'hidden', flexShrink: 0 }}>
              <div style={{ width: `${Math.max(2, Math.round((r.val / maxVal) * 100))}%`, height: '100%', background: color, borderRadius: 3 }} />
            </div>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: '#0d1a3a', minWidth: 48, textAlign: 'right' }}>
              {Number.isInteger(r.val) ? r.val.toLocaleString('en-IN') : r.val.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
            </span>
          </div>
        ))}
      </div>
    )
  }
  if (type === 'number') {
    const d: any = data || {}
    const val = d.value ?? '—'
    const color2 = config.color || '#0d1a3a'
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 4 }}>
        <div style={{ fontSize: 48, fontWeight: 900, color: color2, lineHeight: 1 }}>
          {config.prefix && <span style={{ fontSize: 28 }}>{config.prefix}</span>}
          {typeof val === 'number' ? val.toLocaleString('en-IN') : val}
          {config.suffix && <span style={{ fontSize: 28 }}>{config.suffix}</span>}
        </div>
        {d.label && <div style={{ fontSize: 13, color: '#9ca3af' }}>{d.label}</div>}
      </div>
    )
  }
  if (type === 'gauge') {
    const d: any = data || { value: 0, max: 100 }
    const pct = Math.min(100, Math.max(0, (d.value / (d.max || 100)) * 100))
    const color2 = config.color || '#0747bd'
    const r = 60; const cx = 80; const cy = 80
    const toXY = (deg: number, radius: number) => {
      const rad = (deg - 90) * Math.PI / 180
      return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) }
    }
    const startAngle = -135; const endAngle = startAngle + (pct / 100) * 270
    const largeArc = (pct / 100) * 270 > 180 ? 1 : 0
    const s = toXY(startAngle, r); const e = toXY(endAngle, r)
    const sAll = toXY(-135, r); const eAll = toXY(135, r)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <svg width="160" height="100" viewBox="0 0 160 110">
          <path d={`M ${sAll.x} ${sAll.y} A ${r} ${r} 0 1 1 ${eAll.x} ${eAll.y}`} fill="none" stroke="#f3f4f6" strokeWidth="12" strokeLinecap="round" />
          {pct > 0 && <path d={`M ${s.x} ${s.y} A ${r} ${r} 0 ${largeArc} 1 ${e.x} ${e.y}`} fill="none" stroke={color2} strokeWidth="12" strokeLinecap="round" />}
          <text x="80" y="85" textAnchor="middle" fontSize="18" fontWeight="800" fill={color2}>{Math.round(d.value)}</text>
          <text x="80" y="100" textAnchor="middle" fontSize="10" fill="#9ca3af">{d.label || ''}</text>
        </svg>
      </div>
    )
  }
  if (type === 'heatmap') {
    const rows2: any[] = Array.isArray(data) ? data : []
    const rowKeys = [...new Set(rows2.map(r => r.row))]
    const colKeys = [...new Set(rows2.map(r => r.col))]
    const maxV = Math.max(...rows2.map(r => r.val), 1)
    const color2 = config.color || '#0747bd'
    const lookup = (row: string, col: string) => rows2.find(r => r.row === row && r.col === col)?.val ?? 0
    const hex2rgb = (hex: string) => { const r2 = parseInt(hex.slice(1,3),16); const g = parseInt(hex.slice(3,5),16); const b = parseInt(hex.slice(5,7),16); return [r2,g,b] }
    const [r2,g,b] = hex2rgb(color2.startsWith('#') ? color2 : '#0747bd')
    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', fontSize: 10 }}>
          <thead><tr>
            <th style={{ padding: '2px 6px' }} />
            {colKeys.map(col => <th key={col} style={{ padding: '2px 6px', color: '#6b7280', fontWeight: 500, whiteSpace: 'nowrap' }}>{col}</th>)}
          </tr></thead>
          <tbody>{rowKeys.map(row => (
            <tr key={row}>
              <td style={{ padding: '2px 6px', color: '#6b7280', fontWeight: 500, whiteSpace: 'nowrap' }}>{row}</td>
              {colKeys.map(col => {
                const v = lookup(row, col); const alpha = v / maxV
                return <td key={col} title={`${row} / ${col}: ${v}`}
                  style={{ padding: '4px 8px', textAlign: 'center', background: `rgba(${r2},${g},${b},${alpha.toFixed(2)})`, color: alpha > 0.5 ? '#fff' : '#374151', fontSize: 10 }}>
                  {v || ''}
                </td>
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
    )
  }
  if (type === 'text') {
    const d: any = data || { content: '' }
    // config.staticHtml takes priority over SQL data (for large static HTML stored in config)
    const cfg: any = comp.config || {}
    const html: string = cfg.staticHtml || d.content || ''
    // Full HTML page (has <html> or <!DOCTYPE or <script>) → iframe so scripts execute
    const isFullHtml = /<(!DOCTYPE|html|script)/i.test(html)
    if (isFullHtml) {
      return (
        <iframe
          srcDoc={html}
          style={{ width: '100%', height: '100%', minHeight: 0, border: 'none', display: 'block', flex: 1 }}
          sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
          title="html-content"
        />
      )
    }
    return <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.6 }} dangerouslySetInnerHTML={{ __html: html }} />
  }
  if (type === 'tabs') {
    const resolvedParams: Record<string, any> = {}
    for (const p of (dashParams ?? [])) resolvedParams[p.key] = p.value
    return <TabsComp comp={comp} appName={appName ?? ''} params={resolvedParams} dashParams={dashParams} />
  }
  return <div style={{ color: '#9ca3af', fontSize: 12 }}>No data</div>
}

// ── TabsComp — renders a tabs dashboard component ────────────────────────────
function TabsComp({ comp, dashParams }: { comp: any; appName: string; params: Record<string, any>; dashParams?: any[] }) {
  const { app } = useAuthStore()
  const appName = app || ''
  const chartRefs = useRef<Record<string, any>>({})
  const [activeTab, setActiveTab] = useState(0)
  const [tabComps, setTabComps] = useState<Record<number, any>>({})
  const [loading, setLoading] = useState<Record<number, boolean>>({})

  const tabItems: { label: string; compType: string; sql: string; staticHtml: string; config: any }[] =
    (comp.config?.tabItems ?? [{ label: 'Tab 1', compType: 'table', sql: '', staticHtml: '', config: {} }])

  const paramsKey = JSON.stringify((dashParams ?? []).map((p: any) => `${p.key}=${p.value}`))
  useEffect(() => { setTabComps({}) }, [paramsKey])

  useEffect(() => {
    const tab = tabItems[activeTab]
    if (!tab || tabComps[activeTab]) return
    if (!tab.sql?.trim()) {
      setTabComps(d => ({ ...d, [activeTab]: {
        id: `${comp.id}_tab_${activeTab}`, type: tab.compType || 'table',
        title: '', sql: '', config: tab.config || {}, data: parseCompData(tab.compType || 'table', []), loading: false
      }}))
      return
    }
    setLoading(l => ({ ...l, [activeTab]: true }))
    const bindParams: Record<string, any> = {}
    for (const p of (dashParams ?? [])) { bindParams[p.key] = p.value }
    runDashboardQuery(appName, tab.sql, bindParams)
      .then(res => {
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        setTabComps(d => ({ ...d, [activeTab]: {
          id: `${comp.id}_tab_${activeTab}`,
          type: tab.compType || 'table',
          title: '', sql: tab.sql,
          config: Object.keys(tab.config || {}).length ? tab.config : comp.config || {},
          data: parseCompData(tab.compType || 'table', rows),
          loading: false
        }}))
      })
      .catch(() => setTabComps(d => ({ ...d, [activeTab]: {
        id: `${comp.id}_tab_${activeTab}`, type: 'text', title: '', sql: '', config: {},
        data: { content: '<p style="color:#ef4444;font-size:12px;padding:8px">Query failed</p>' }, loading: false
      }})))
      .finally(() => setLoading(l => ({ ...l, [activeTab]: false })))
  }, [activeTab, paramsKey, JSON.stringify(tabItems.map(t => t.sql + t.compType))])

  const activeComp = tabComps[activeTab]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 2, borderBottom: '2px solid #e5e8f0', marginBottom: 8, flexShrink: 0 }}>
        {tabItems.map((tab, i) => (
          <button key={i} onClick={() => setActiveTab(i)}
            style={{ padding: '6px 16px', fontSize: 13, border: 'none', borderBottom: activeTab===i ? '2px solid #0747bd' : '2px solid transparent', marginBottom: -2,
              background: 'none', cursor: 'pointer', fontWeight: activeTab===i ? 600 : 400,
              color: activeTab===i ? '#0747bd' : '#6b7280', borderRadius: '4px 4px 0 0' }}>
            {tab.label || `Tab ${i+1}`}
          </button>
        ))}
      </div>
      {/* Tab content — renders as a full CompBody */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        {loading[activeTab] ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af', fontSize: 13 }}>Loading...</div>
        ) : activeComp ? (
          <CompBody comp={activeComp as Component} chartRefs={chartRefs} appName={appName} dashParams={dashParams} />
        ) : (
          <div style={{ color: '#9ca3af', fontSize: 12, padding: 8 }}>No data</div>
        )}
      </div>
    </div>
  )
}