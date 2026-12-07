import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { KpiCardsBody, KpiLoading, LoadingSpinner } from './kpiCards'
import { useAppService } from '../services/AppServiceContext'
import FormPreview from '../form/FormPreview'
import ReportViewer, { type LinkClickInfo } from './ReportViewer'
import toast from 'react-hot-toast'
import { apiInstance } from '../api'

// ── Renders a composite Page ───────────────────────────────────────────────────
// v2 model: { version:2, page:{styles}, containers:[{ ...styles, components:[…] }] }
//   component types: button | screen | report | text | image | input
// Legacy model: { arrange:'tabs'|'rows'|'cols', panes:[{kind,name,title}] }

type CompType = 'button' | 'screen' | 'report' | 'text' | 'image' | 'input' | 'row' | 'select' | 'kpi'
interface PageComp {
  type: CompType; name: string; css?: string
  label?: string; value?: string; src?: string
  inputType?: string; placeholder?: string; screen?: string; report?: string
  action?: string         // for type 'button' — script run on click
  sql?: string            // for type 'select' / 'kpi' — SQL that feeds it
  kpi?: Record<string, any>   // for type 'kpi' — KPI Cards settings (see kpiCards.tsx)
  children?: PageComp[]
}
interface Container {
  name: string; kind?: 'screen' | 'report' | 'plain' | 'html' | 'iframe'
  url?: string            // kind 'iframe': page shown before any relation fires (optional)
  width?: string; height?: string; position?: string
  justify?: string; align?: string; css?: string
  screen?: string; report?: string; components?: PageComp[]
  htmlContent?: string
}
interface PaneDef { kind: 'screen' | 'report'; name: string; title?: string }
interface RelMap { target: string; source: string }
interface Relation { name: string; master: string; detail: string; relateTo?: string; autoRefresh?: boolean; detailMode?: 'load' | 'new'; map?: RelMap[]
  openKind?: 'report' | 'screen'; openName?: string   // set → this relation OPENS that report / screen in the detail container
  openTarget?: 'container' | 'popup' | 'tab'           // where it opens (default: the detail container)
  popupWidth?: number; popupHeight?: number
  openDynamic?: boolean; openNameCol?: string; openKindCol?: string   // name / type from the clicked row's columns
  printName?: string; printNameCol?: string            // detail = iFrame container: which print of the screen (blank = its first print)
}
interface CompositeConfig {
  version?: number; layout?: 'custom' | 'tab' | 'row' | 'column'; page?: any; containers?: Container[]
  relations?: Relation[]
  arrange?: 'tabs' | 'rows' | 'cols'; panes?: PaneDef[]
}
interface ScreenFeed { mode: 'load' | 'new'; params: Record<string, any>; key: number }
// A screen/report dynamically placed into a (plain) container by a button action.
interface Slot { kind: 'screen' | 'report' | 'pdf'; name: string; mode: 'load' | 'new'; params: Record<string, any>; key: number; printName?: string }

// ── Page variables ────────────────────────────────────────────────────────────
// Input / select values of a page are kept PER PAGE (Home keeps every page tab mounted: two
// pages with a select named "comp" used to drive each other). They are still mirrored into
// the app variables for the screens / reports inside the page — but a real application
// variable (login_company, username …) is never overwritten by a component of the same name.
const PAGE_WRITTEN = new Set<string>()           // app-variable keys that came from a page
interface PageVarsCtx { scope: string; vars: Record<string, any>; setVar: (k: string, v: any) => void; getVar: (k: string) => any }
const PageVars = React.createContext<PageVarsCtx | null>(null)
function writeAppVar(svc: any, k: string, v: any) {
  if (!svc) return
  if (!svc.variables) svc.variables = {}
  if (k in svc.variables && !PAGE_WRITTEN.has(k)) return    // a real app variable — leave it alone
  PAGE_WRITTEN.add(k)
  svc.variables[k] = v
}

/** HTML from a page's html container shown inline: scripts, on* handlers and javascript:
 *  URLs removed (it is rendered into the app itself, next to the user's session) */
function sanitizeHtml(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html')
    doc.querySelectorAll('script, iframe, object, embed, link[rel="import"], meta[http-equiv]').forEach(el => el.remove())
    doc.querySelectorAll('*').forEach(el => {
      for (const a of Array.from(el.attributes)) {
        const n = a.name.toLowerCase(), v = String(a.value || '').trim().toLowerCase()
        if (n.startsWith('on')) el.removeAttribute(a.name)
        else if ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'action' || n === 'formaction') && /^(javascript|vbscript|data:text\/html)/.test(v)) el.removeAttribute(a.name)
      }
    })
    return doc.body.innerHTML
  } catch { return '' }
}

/** a screen / report NAME taken from data (a row column) is opened only when the user may
 *  open it — the menu filters by permissions, a data-driven name skipped that */
function canOpenByName(svc: any, kind: 'screen' | 'report', name: string): boolean {
  const vars = svc?.variables ?? {}
  const perms = vars.permissions
  const role = String(vars.userrole ?? '').trim().toLowerCase(), grp = String(vars.usergroup ?? '').trim().toLowerCase()
  if (!Array.isArray(perms) || ['admin', 'default'].includes(role) || ['admin', 'default'].includes(grp)) return true
  const allowed = new Set(perms.map((p: any) => String(typeof p === 'string' ? p : p?.screen ?? '').trim().toLowerCase()).filter(Boolean))
  const n = String(name || '').trim().toLowerCase()
  return allowed.has(n) || allowed.has((kind === 'report' ? 'rpt' : 'page') + n)
}

// CSS declarations string → React style object
function cssToObj(css?: string): React.CSSProperties {
  const out: any = {}
  if (!css) return out
  for (const decl of css.split(';')) {
    const i = decl.indexOf(':')
    if (i < 0) continue
    const prop = decl.slice(0, i).trim()
    const val  = decl.slice(i + 1).trim()
    if (!prop || !val) continue
    out[prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = val
  }
  return out
}

// Apply the page-style JSON object verbatim (kebab keys → camelCase for React).
function pageStyle(p: any): React.CSSProperties {
  const out: any = { minHeight: '100%', boxSizing: 'border-box' }
  if (p && typeof p === 'object') {
    for (const k of Object.keys(p)) {
      const key = k.includes('-') ? k.replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : k
      out[key] = p[k]
    }
  }
  return out
}

// ── A screen/report pane (loads its own schema, no global side effects) ───────
export function Pane({ kind, name, onCellClick, onLinkClick, feed, onValues, external }: { kind: 'screen' | 'report'; name: string; onCellClick?: (cname: string, row: any, isLink?: boolean) => boolean | void; onLinkClick?: (info: LinkClickInfo) => void; feed?: ScreenFeed; onValues?: (values: Record<string, any>) => void; external?: boolean }) {
  const svc = useAppService()
  const [page, setPage]       = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr]         = useState(false)
  useEffect(() => {
    let alive = true
    setLoading(true); setErr(false)
    svc.loadPageData(name, kind === 'report' ? 'report' : 'screen')
      .then((p: any) => { if (alive) { setPage(p); setLoading(false) } })
      .catch(() => { if (alive) { setErr(true); setLoading(false) } })
    return () => { alive = false }
  }, [name, kind])
  if (loading) return <LoadingSpinner text={`Loading ${name}…`} pad={24} />
  if (err || !page) return <div style={{ padding: 24, color: '#ca0c45', fontSize: 13 }}>Failed to load {kind} “{name}”</div>
  if (kind === 'report') return <ReportViewer report={page} onCellClick={onCellClick} onLinkClick={onLinkClick} feedParams={feed?.params} feedSignal={feed?.key} external={external}
    autoRun={!!(feed?.params && Object.keys(feed.params).length > 0)} />
  // screen — apply relation feed (Load by id / New prefilled)
  const params = feed?.params || {}
  const openRecId = feed?.mode === 'load'
    ? (params._recid ?? (Object.values(params)[0] as any) ?? undefined)
    : undefined
  const initialValues = feed?.mode === 'new' ? params : undefined
  // page load (no feed yet): no auto-focus, so the empty form does not open a dropdown over the
  // report beside it; after a report row / Add link feeds it, focusing its first field is wanted
  return <FormPreview key={feed?.key ?? 'base'} page={page} openRecId={openRecId} initialValues={initialValues} onValues={onValues} noAutoFocus={!feed} />
}

// ── One component inside a container ──────────────────────────────────────────
function ComponentView({ m, onAction }: { m: PageComp; onAction?: (script: string) => void }) {
  const css = cssToObj(m.css)
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const _appSvc = useAppService()
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const _pv = React.useContext(PageVars)
  // a page variable first, then the application variable
  const getV = (k: string) => _pv ? _pv.getVar(k) : (_appSvc as any)?.variables?.[k]
  const setV = (k: string, v: any) => {
    if (_pv) { _pv.setVar(k, v); return }
    writeAppVar(_appSvc, k, v)
    window.dispatchEvent(new CustomEvent('css-page-var-change', { detail: { key: k, value: v } }))
  }
  // events of ANOTHER page are ignored
  const _mine = (e: Event) => { const sc = (e as CustomEvent).detail?.scope; return !sc || !_pv || sc === _pv.scope }
  switch (m.type) {
    case 'select': {
      // Resolve {variable} tokens in defaultValue from appVars/variables
      const rawDefault = (m as any).defaultValue ?? ''
      const resolvedDefault = rawDefault.replace(/\{([^}]+)\}/g, (_: string, key: string) =>
        String(getV(key.trim()) ?? '')
      )
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [selVal, setSelVal] = React.useState(resolvedDefault)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const selValRef = React.useRef(selVal); selValRef.current = selVal
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [selOpts, setSelOpts] = React.useState<{value:string;label:string}[]>([])

      // Extract :param names from SQL and build params object from variables
      // This allows branch SQL like: WHERE companyname = :comp
      // where :comp is set by another select component via __setVar__
      const sql = (m as any).sql?.trim() ?? ''
      // "::numeric" and other PostgreSQL casts are not parameters
      const sqlParamNames: string[] = Array.from(new Set<string>(
        (sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1))
      ))
      // Build fresh params from variables on every render (varTick ensures re-render on change)
      const sqlParams = Object.fromEntries(
        sqlParamNames.map(k => [k, getV(k) ?? ''])
      )
      const sqlParamsKey = JSON.stringify(sqlParams)

      // Listen for variable changes so dependent selects re-fetch when :param source changes
      // eslint-disable-next-line react-hooks/rules-of-hooks
      // Start at 1 so the initial useEffect fetch always runs even before any event
      const [varTick, setVarTick] = React.useState(1)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => {
        if (!sqlParamNames.length) return
        const handler = (e: Event) => {
          const key = (e as CustomEvent).detail?.key
          if (_mine(e) && sqlParamNames.includes(key)) setVarTick(t => t + 1)
        }
        window.addEventListener('css-page-var-change', handler)
        // Also trigger immediately in case params are already set (e.g. comp already has login_company)
        const allReady = sqlParamNames.every(k => getV(k) !== undefined && getV(k) !== '')
        if (allReady) setVarTick(t => t + 1)
        return () => window.removeEventListener('css-page-var-change', handler)
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [sqlParamNames.join(',')])

      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => {
        if (!sql) return
        // Skip if any required param is still empty
        const hasEmpty = sqlParamNames.some(k => !sqlParams[k] && sqlParams[k] !== 0)
        if (hasEmpty) return
        const appName = (_appSvc as any)?.appName ?? ''
        let dead = false   // a newer parameter value started another fetch — this answer is stale
        apiInstance.post(`/api/app-users/${appName}/query`, { sql, params: sqlParams })
          .then(res => {
            if (dead) return
            const rows: any[] = res.data?.rows ?? []
            if (!rows.length) { setSelOpts([]); return }
            const keys = Object.keys(rows[0])
            const opts = rows.map(r => ({ value: String(r[keys[0]] ?? ''), label: String(r[keys[1]] ?? r[keys[0]] ?? '') }))
            setSelOpts(opts)
            // Auto-select resolved default or first option (side effects OUTSIDE the state
            // updater — it runs twice in StrictMode)
            const defResolved = rawDefault.replace(/\{([^}]+)\}/g, (_2: string, key: string) => String(getV(key.trim()) ?? ''))
            const prev = selValRef.current
            const chosen = (defResolved && opts.some(o => o.value === defResolved || o.label === defResolved))
              ? defResolved : ((prev && opts.some(o => o.value === prev)) ? prev : (opts[0]?.value || ''))
            setSelVal(chosen)
            if (chosen) setV(m.name, chosen)
          }).catch(() => {})
        return () => { dead = true }
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [sql, sqlParamsKey, (_appSvc as any)?.appName, varTick])
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => { setV(m.name, selVal) }, [selVal])
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: '0 0 auto', minWidth: 120, ...css }}>
          {(m as any).placeholder && <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280' }}>{(m as any).placeholder}</span>}
          <select value={selVal} onChange={e => {
              const v = e.target.value
              setSelVal(v)
              setV(m.name, v)
            }}
            style={{ height: 34, padding: '0 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, outline: 'none', background: '#fff', minWidth: 120 }}>
            {selOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      )
    }
    case 'kpi': {
      // KPI Cards — one SQL, one or many cards. :params come from page variables
      // (an input / select component on the page), exactly like the select component,
      // and the cards refresh when one of those variables changes.
      // a trailing ";" breaks the server when it wraps the query, so it is dropped here
      const sqlK = ((m as any).sql ?? '').trim().replace(/;\s*$/, '')
      const cfgK = ((m as any).kpi ?? {}) as Record<string, any>
      // :param names — "::numeric" and other PostgreSQL casts are NOT parameters
      const pNames: string[] = Array.from(new Set<string>(
        (sqlK.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((x: string) => x.slice(1))
      ))
      const pVals = Object.fromEntries(pNames.map(k => [k, getV(k) ?? '']))
      const pKey = JSON.stringify(pVals)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [kRows, setKRows] = React.useState<any[]>([])
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [kLoading, setKLoading] = React.useState(true)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [kTick, setKTick] = React.useState(1)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => {
        if (!pNames.length) return
        const h = (e: Event) => { if (_mine(e) && pNames.includes((e as CustomEvent).detail?.key)) setKTick(t => t + 1) }
        window.addEventListener('css-page-var-change', h)
        return () => window.removeEventListener('css-page-var-change', h)
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [pNames.join(',')])
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => {
        if (!sqlK) { setKRows([]); setKLoading(false); return }
        // a parameter is still empty → nothing to show (the cards spun "loading" forever)
        if (pNames.some(k => !pVals[k] && pVals[k] !== 0)) { setKRows([]); setKLoading(false); return }
        setKLoading(true)
        const appName = (_appSvc as any)?.appName ?? ''
        let alive = true
        apiInstance.post(`/api/app-users/${appName}/query`, { sql: sqlK, params: pVals })
          .then(res => { if (alive) { setKRows(res.data?.rows ?? []); setKLoading(false) } })
          .catch(() => { if (alive) { setKRows([]); setKLoading(false) } })
        return () => { alive = false }
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [sqlK, pKey, (_appSvc as any)?.appName, kTick])
      return (
        <div style={{ flex: '1 1 auto', minWidth: 0, ...css }}>
          {kLoading && !kRows.length ? <KpiLoading config={cfgK} /> : <KpiCardsBody config={cfgK} data={kRows}
            onRowClick={String(cfgK?.kpisAction ?? '').trim() ? (r: any) => {
              // the clicked card's record → `card` inside the action script (card.title, card.value, card.<column>)
              const card = { ...r, title: r.label ?? r.item, value: r.value }
              onAction?.(`const card = ${JSON.stringify(card)};\n` + cfgK.kpisAction)
            } : undefined} />}
        </div>
      )
    }
    case 'button':
      return <button onClick={() => { if (m.action?.trim()) onAction?.(m.action) }}
        style={{ padding: '0 16px', height: 34, borderRadius: 6, border: '1px solid #0747bd', background: '#0747bd', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', ...css }}>{m.label || m.name}</button>
    case 'text': {
      // {variable} tokens → application / page variables (login_company, login_branch, an input's name …).
      // (variable) in round brackets is also replaced, but only when that variable exists.
      const rawT = String(m.value ?? '')
      const namesT = Array.from(rawT.matchAll(/\{\{?\s*([A-Za-z_]\w*)\s*\}?\}|\(([A-Za-z_]\w*)\)/g)).map(x => x[1] || x[2])
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const [, setTTick] = React.useState(0)
      // eslint-disable-next-line react-hooks/rules-of-hooks
      React.useEffect(() => {
        if (!namesT.length) return
        const h = (e: Event) => { if (_mine(e) && namesT.includes((e as CustomEvent).detail?.key)) setTTick(t => t + 1) }
        window.addEventListener('css-page-var-change', h)
        return () => window.removeEventListener('css-page-var-change', h)
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [namesT.join(',')])
      const varsT: Record<string, any> = { ...((_appSvc as any)?.variables ?? {}), ...(_pv?.vars ?? {}) }
      const hasV = (k: string) => Object.prototype.hasOwnProperty.call(varsT, k)
      const textT = rawT
        .replace(/\{\{?\s*([A-Za-z_]\w*)\s*\}?\}/g, (all: string, k: string) => hasV(k) ? String(varsT[k] ?? '') : all)
        .replace(/\(([A-Za-z_]\w*)\)/g, (all: string, k: string) => hasV(k) ? String(varsT[k] ?? '') : all)
      return <div style={{ fontSize: 14, color: '#374151', lineHeight: '34px', ...css }}>{textT}</div>
    }
    case 'image':
      return m.src ? <img src={m.src} alt={m.name} style={{ maxWidth: '100%', ...css }} /> : null
    case 'input': {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      // Date inputs default to today if no defaultValue set
      // defaultValue 'today()' is a special token that resolves to current date
      const todayISO = ((d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date())
      const rawDefault = (m as any).defaultValue ?? ''
      const resolvedDefault = rawDefault === 'today()' ? todayISO
        : rawDefault === 'yesterday()' ? ((d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(Date.now() - 86400000))
        : rawDefault === 'tomorrow()' ? ((d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(Date.now() + 86400000))
        : rawDefault
      const initVal = resolvedDefault || (m.inputType === 'date' ? todayISO : '')
      const [val, setVal] = React.useState(initVal)
      // Store value in svc.variables so button actions can read it via getVar(name)
      React.useEffect(() => { setV(m.name, val) }, [val])
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 120, flex: '0 0 auto', ...css }}>
          {m.placeholder && <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280' }}>{m.placeholder}</span>}
          <input
            type={m.inputType || 'text'}
            placeholder={m.inputType === 'date' ? '' : (m.placeholder || '')}
            value={val}
            onChange={e => setVal(e.target.value)}
            style={{ padding: '0 10px', height: 34, border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, outline: 'none', width: 'auto', minWidth: 120, boxSizing: 'border-box' as const }} />
        </div>
      )
    }
    case 'row':
      return (
        <div style={{ display: 'flex', flexDirection: 'row', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', width: '100%', ...css }}>
          {(m.children || []).map((ch, i) => <ComponentView key={i} m={ch} onAction={onAction} />)}
        </div>
      )
    case 'screen':
      return m.screen
        ? <div style={{ flex: '1 1 auto', minHeight: 320, width: '100%', display: 'flex', flexDirection: 'column', overflow: 'auto', ...css }}><Pane kind="screen" name={m.screen} /></div>
        : null
    case 'report':
      return m.report
        ? <div style={{ flex: '1 1 auto', minHeight: 320, width: '100%', display: 'flex', flexDirection: 'column', overflow: 'auto', ...css }}><Pane kind="report" name={m.report} /></div>
        : null
    default:
      return null
  }
}

// ── iFrame container: a screen record's print as a PDF ─────────────────────────
function PdfFrame({ screen, recid, printName }: { screen: string; recid: any; printName?: string }) {   // recid: id or { params }
  const appSvc = useAppService()
  const [state, setState] = useState<{ url?: string; err?: string; loading: boolean }>({ loading: true })
  useEffect(() => {
    let alive = true, made = ''
    setState({ loading: true })
    import('../form/print/screenPdf')
      .then(m => m.screenPrintPdf(appSvc, screen, recid, printName))
      .then(r => { made = r.url; if (alive) setState({ url: r.url, loading: false }); else URL.revokeObjectURL(r.url) })
      .catch(e => { if (alive) setState({ err: e?.message || String(e), loading: false }) })
    return () => { alive = false; if (made) URL.revokeObjectURL(made) }
  }, [appSvc, screen, typeof recid === 'object' ? JSON.stringify(recid) : recid, printName])
  if (state.loading) return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, color: '#6b7280', fontSize: 13 }}>
      <div style={{ width: 22, height: 22, border: '3px solid #e5e7eb', borderTopColor: '#0747bd', borderRadius: '50%', animation: 'csspin .7s linear infinite' }} />
      Preparing print…<style>{'@keyframes csspin{to{transform:rotate(360deg)}}'}</style>
    </div>)
  if (state.err) return <div style={{ padding: 20, color: '#ca0c45', fontSize: 13 }}>Print failed: {state.err}</div>
  // #navpanes=0 → the PDF viewer opens with its thumbnail sidebar CLOSED (toggle still works); FitH = fit width
  return <iframe src={`${state.url}#navpanes=0&view=FitH`} title={`${screen}-print`} style={{ flex: 1, width: '100%', minHeight: 0, border: 'none', display: 'block' }} />
}

// ── Popup window showing a screen record's print PDF (button action printPdf(..., 'popup')) ──
interface PdfPopupState { screen: string; recid: any; printName?: string; width?: number; height?: number; full?: boolean; key: number }
function PdfPopup({ p, onClose }: { p: PdfPopupState; onClose: () => void }) {
  const [full, setFull] = useState(!!p.full)     // ⛶ full screen (toggle, or size { full: true })
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} style={{ width: full ? '100vw' : p.width ? Math.min(p.width, window.innerWidth - 24) : 'min(1000px, 96vw)', height: full ? '100vh' : p.height ? Math.min(p.height, window.innerHeight - 24) : '92vh',
        background: '#fff', borderRadius: full ? 0 : 10, boxShadow: '0 20px 50px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div onDoubleClick={() => setFull(f => !f)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#0d5aa7', color: '#fff', fontSize: 13, fontWeight: 600, userSelect: 'none' }}>
          <span style={{ flex: 1 }}>Print — {p.screen}</span>
          <button onClick={() => setFull(f => !f)} title={full ? 'Exit full screen' : 'Full screen'} style={{ background: 'rgba(255,255,255,.18)', border: 'none', color: '#fff', fontSize: 15, cursor: 'pointer', lineHeight: 1, width: 28, height: 26, borderRadius: 5 }}>{full ? '🗗' : '⛶'}</button>
          <button onClick={onClose} title="Close" style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <PdfFrame key={p.key} screen={p.screen} recid={p.recid} printName={p.printName} />
        </div>
      </div>
    </div>
  )
}

/** At or below this width a grid / side-by-side composite page stacks its containers (phones) */
const PHONE_W = 768

// ── One container (div) ───────────────────────────────────────────────────────
function ContainerView({ c, extra, onCellClick, onLink, feed, onAction, slot, onValues, external }: { c: Container; extra?: React.CSSProperties; onCellClick?: (cname: string, row: any, isLink?: boolean) => boolean | void; onLink?: (info: LinkClickInfo) => void; feed?: ScreenFeed; onAction?: (script: string) => void; slot?: Slot; onValues?: (values: Record<string, any>) => void; external?: boolean }) {
  const hasFixedH = !!(c.height && c.height.trim() && c.height.trim() !== 'auto')
  const style: React.CSSProperties = {
    display: 'flex', flexDirection: 'column', gap: 8, boxSizing: 'border-box',
    width: c.width || '100%',
    height: c.height && c.height.trim() ? c.height : undefined,
    minHeight: hasFixedH ? 0 : undefined,   // let an explicit % height actually apply
    overflow: hasFixedH ? 'hidden' : undefined,
    flexShrink: hasFixedH ? 0 : undefined,  // keep its size in a flex row/column
    position: (c.position as any) || 'static',
    justifyContent: c.justify || 'flex-start',
    alignItems: c.align || 'stretch',
    ...(extra || {}),       // layout-driven (grid-area / flex)
    ...cssToObj(c.css),     // container CSS overrides everything
  }
  // Pane fills the container. Only impose a minimum height when the container
  // height is auto (otherwise the 320 min would override an explicit % height).
  const paneWrap: React.CSSProperties = {
    flex: 1, minHeight: hasFixedH ? 0 : 320, width: '100%',
    display: 'flex', flexDirection: 'column', overflow: 'auto',
  }
  // A screen/report dynamically placed here by a button action (openScreen/openReport/openIn with a target).
  const slotPane = slot ? (
    <div key={`slot-${slot.key}`} style={paneWrap}>
      {slot.kind === 'pdf'
        ? <PdfFrame screen={slot.name} recid={slot.params} printName={slot.printName} />
        : slot.kind === 'report'
        ? <Pane kind="report" name={slot.name} onCellClick={onCellClick} onLinkClick={onLink} feed={{ mode: 'load', params: slot.params, key: slot.key }} />
        : <Pane kind="screen" name={slot.name} feed={{ mode: slot.mode, params: slot.params, key: slot.key }} />}
    </div>
  ) : null

  let body: React.ReactNode
  if (c.kind === 'iframe') {
    const recid = slot?.kind === 'pdf' ? slot.params : undefined          // record id, or the mapped SQL params
    body = slot?.kind === 'pdf'
      ? <div key={`pdf-${slot.key}`} style={{ ...paneWrap, overflow: 'hidden', minHeight: hasFixedH ? 0 : 480 }}><PdfFrame screen={slot.name} recid={recid} printName={slot.printName} /></div>
      : c.url?.trim()
        ? <iframe src={c.url.trim()} title={c.name} style={{ width: '100%', flex: 1, minHeight: hasFixedH ? 0 : 480, border: 'none', display: 'block' }} />
        : <div style={{ flex: 1, minHeight: 160, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', fontSize: 13, border: '1px dashed #d1d5db', borderRadius: 8 }}>Click a row to show its print here</div>
  } else if (c.kind === 'html') {
    const html = c.htmlContent || ''
    const isFullHtml = /<(!DOCTYPE|html|script)/i.test(html)
    body = isFullHtml
      // no allow-same-origin: with it the frame's script could reach the app (parent, its token)
      ? <iframe srcDoc={html} style={{ width: '100%', height: '100%', flex: 1, minHeight: 0, border: 'none', display: 'block' }} sandbox="allow-scripts allow-popups allow-forms" title={c.name} />
      : <div style={{ fontSize: 13, color: '#374151', lineHeight: 1.6, overflow: 'auto', flex: 1 }} dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }} />
  } else if (c.kind === 'screen') {
    body = slot ? slotPane : (c.screen?.trim() ? <div style={paneWrap}><Pane kind="screen" name={c.screen.trim()} feed={feed} onValues={onValues} /></div> : null)
  } else if (c.kind === 'report') {
    body = slot ? slotPane : (c.report?.trim() ? <div style={paneWrap}><Pane kind="report" name={c.report.trim()} onCellClick={onCellClick} onLinkClick={onLink} feed={feed} external={external} /></div> : null)
  } else {
    // plain container — its components, plus any dynamically-placed screen/report
    body = <>{(c.components || []).map((m, i) => <ComponentView key={i} m={m} onAction={onAction} />)}{slotPane}</>
  }
  return <div data-page-container={c.name} style={style}>{body}</div>
}
const ContainerViewMemo = React.memo(ContainerView)

export default function CompositePage({ config, onExternalLink }: { config: CompositeConfig; onExternalLink?: (info: LinkClickInfo) => void }) {
  // ── v2 page-builder model ──
  if (Array.isArray(config?.containers)) return <V2Page config={config} onExternalLink={onExternalLink} />
  // ── legacy { arrange, panes } model ──
  return <LegacyComposite config={config} />
}

function V2Page({ config, onExternalLink }: { config: CompositeConfig; onExternalLink?: (info: LinkClickInfo) => void }) {
  const containers = config.containers!
  const _svcPV = useAppService()
  const pageVarsRef = useRef<Record<string, any>>({})
  const pageScope = useMemo(() => 'pg_' + Math.random().toString(36).slice(2, 10), [])
  const pageVarsCtx = useMemo<PageVarsCtx>(() => ({
    scope: pageScope,
    vars: pageVarsRef.current,
    getVar: (k: string) => (k in pageVarsRef.current ? pageVarsRef.current[k] : (_svcPV as any)?.variables?.[k]),
    setVar: (k: string, v: any) => {
      pageVarsRef.current[k] = v
      writeAppVar(_svcPV, k, v)     // screens / reports inside the page still read it
      window.dispatchEvent(new CustomEvent('css-page-var-change', { detail: { key: k, value: v, scope: pageScope } }))
    },
  }), [pageScope, _svcPV])
  const relations = Array.isArray(config.relations) ? config.relations : []

  // Detail feeds: master row-click → mapped params → detail screen Load/New.
  const [feeds, setFeeds] = useState<Record<string, ScreenFeed>>({})
  // Dynamic slots: a button action can place a screen/report into a named container.
  const [slots, setSlots] = useState<Record<string, Slot>>({})
  // Print PDF popup opened by a button action: printPdf(screen, recid, print, 'popup')
  const [pdfPopup, setPdfPopup] = useState<PdfPopupState | null>(null)
  const closePdfPopup = useCallback(() => setPdfPopup(null), [])

  // Keep the row handler in a ref so per-container callbacks stay stable
  // (changing feeds must NOT change the master report's handler, or the
  // master would re-render/flicker on every click).
  const relRef = useRef(relations); relRef.current = relations
  const contRef = useRef(containers); contRef.current = containers
  const onMasterCell = useCallback((masterName: string, cname: string, row: any, isLink?: boolean): boolean => {
    let consumed = false
    const feedUpd: Record<string, ScreenFeed> = {}
    const slotUpd: Record<string, Slot> = {}
    const mine = relRef.current.filter(rel => rel.master === masterName)
    const pick = new Set<Relation>()
    mine.forEach(rel => {
      const relTo = (rel.relateTo || '').trim().toLowerCase()
      if (relTo) {
        // Explicit column → fire only on that column (link cell or plain), and
        // consume the click so the column's own link doesn't also run.
        // A value stacked inside that column counts too (row.__stackedIn = the column it sits in).
        const hit = relTo === String(cname || '').toLowerCase() || relTo === String(row?.__stackedIn || '').toLowerCase()
        if (!hit) return
        consumed = true
      } else {
        // Empty relateTo = any row click; don't hijack link cells (let links work)
        if (isLink) return
      }
      pick.add(rel)
    })
    // Card view: a click on the card (or on a field no relation is tied to) → the "any row click"
    // relations, else the master's first relation — so cards work like rows
    if (!pick.size && !isLink && (cname === '__card__' || row?.__card)) {
      const anyRow = mine.filter(r => !(r.relateTo || '').trim())
      ;(anyRow.length ? anyRow : mine.slice(0, 1)).forEach(r => pick.add(r))
    }
    pick.forEach(rel => {
      const params: Record<string, any> = {}
      ;(rel.map || []).forEach(m => {
        const src = (m.source || '').trim()
        const col = src.startsWith(':') ? src.slice(1) : src
        params[(m.target || '').trim()] = row?.[col] ?? row?.[src] ?? ''
      })
      const mode: 'load' | 'new' = rel.detailMode === 'new' ? 'new' : 'load'
      // Dynamic: the report / screen NAME (and optionally its type) comes from columns of the clicked row
      const colVal = (c?: string) => {
        if (!c) return undefined
        if (row && c in row) return row[c]
        const k = row ? Object.keys(row).find(x => x.toLowerCase() === c.toLowerCase()) : undefined
        return k !== undefined ? row[k] : undefined
      }
      const openName = String((rel.openDynamic ? colVal(rel.openNameCol) : rel.openName) ?? '').trim()
      if (rel.openDynamic && !openName) return          // this row has no name → nothing to open
      const kindVal = rel.openDynamic && rel.openKindCol ? String(colVal(rel.openKindCol) ?? '').trim().toLowerCase() : ''
      const kind: 'report' | 'screen' = kindVal
        ? (/^(screen|s|form|f|tstruct|entry)$/.test(kindVal) ? 'screen' : 'report')
        : (rel.openKind === 'screen' ? 'screen' : 'report')
      // a name that comes from the DATA is opened only when the user has the right to it
      if (rel.openDynamic && !canOpenByName(svcRef.current, kind, openName)) { toast.error(`No access to ${kind} "${openName}"`); return }
      const detailIsFrame = (!rel.openTarget || rel.openTarget === 'container') && !!rel.detail &&
        contRef.current.some(c => c.name === rel.detail && c.kind === 'iframe')
      if (detailIsFrame) {
        // iFrame container: show the print (PDF) of that screen's record — the 1st mapped param is the record id
        if (!openName) return
        const printName = String((rel.printNameCol ? colVal(rel.printNameCol) : rel.printName) ?? '').trim()
        slotUpd[rel.detail] = { kind: 'pdf', name: openName, mode: 'load', params, printName: printName || undefined, key: Date.now() }
      } else if (openName && (rel.openTarget === 'popup' || rel.openTarget === 'tab')) {
        // open in a popup window / a new tab (no detail container needed)
        const openType = rel.openTarget === 'popup' ? 'Popup' : 'Tab'
        extRef.current?.({ ltype: kind, name: openName, lcate: kind === 'screen' && mode === 'load' ? 'load' : 'open',   // screen: load = record id (1st param), open = new record prefilled
          openType, popUp: openType === 'Popup', refOnClose: false, params,
          popupWidth: rel.popupWidth || undefined, popupHeight: rel.popupHeight || undefined } as LinkClickInfo)
      } else if (openName && rel.detail) {
        // this relation's own report / screen goes INTO the detail container (each relation can open a different one)
        slotUpd[rel.detail] = { kind, name: openName, mode, params, key: Date.now() }
      } else if (rel.detail) {
        feedUpd[rel.detail] = { mode, params, key: Date.now() }
      }
    })
    if (Object.keys(feedUpd).length) setFeeds(prev => ({ ...prev, ...feedUpd }))
    if (Object.keys(slotUpd).length) setSlots(prev => ({ ...prev, ...slotUpd }))
    // phone: the containers are stacked — bring the one that just got its print / screen into view
    const shown = Object.keys(slotUpd)[0] ?? Object.keys(feedUpd)[0]
    if (shown && window.innerWidth <= PHONE_W)
      setTimeout(() => document.querySelector<HTMLElement>(`[data-page-container="${CSS.escape(shown)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
    return consumed
  }, [])

  const svcRef = useRef<any>(null); svcRef.current = _svcPV
  const masterNames = useMemo(() => new Set(relations.map(r => r.master)), [relations])
  const detailNames = useMemo(() => new Set(relations.map(r => r.detail)), [relations])
  const layout = config.layout || 'column'

  // Screen → Report relation: when the master screen's field values change (and
  // Auto refresh is on), map them to the report's params and (re)run the report.
  const valueTimers = useRef<Record<string, any>>({})
  const lastFeedRef = useRef<Record<string, string>>({})   // detail → last params sent from a screen master
  useEffect(() => () => { Object.values(valueTimers.current).forEach(t => clearTimeout(t)) }, [])
  // Button actions read the page's current data: row('report1') = last clicked row of a report container,
  // values('screen1') = current field values of a screen container
  const pageRowsRef = useRef<Record<string, any>>({})
  const pageValsRef = useRef<Record<string, any>>({})
  const lastRowRef = useRef<any>(null)
  const valueHandlers = useMemo(() => {
    const h: Record<string, (values: Record<string, any>) => void> = {}
    containers.forEach(c => {
      if (c.kind !== 'screen') return
      h[c.name] = (values: Record<string, any>) => {
        pageValsRef.current[c.name.trim().toLowerCase()] = values      // for button actions: values('screen1')
        if (!relRef.current.some(r => r.master === c.name)) return
        clearTimeout(valueTimers.current[c.name])
        valueTimers.current[c.name] = setTimeout(() => {
          setFeeds(prev => {
            const next = { ...prev }
            relRef.current.forEach(rel => {
              if (rel.master !== c.name || rel.autoRefresh === false) return
              const params: Record<string, any> = {}
              ;(rel.map || []).forEach(m => {
                let src = (m.source || '').trim()
                if (src.startsWith(':')) src = src.slice(1)
                // optional .label / .value suffix picks which part of an FK option to send
                let part: 'label' | 'value' | '' = ''
                if (src.endsWith('.label')) { part = 'label'; src = src.slice(0, -6) }
                else if (src.endsWith('.value')) { part = 'value'; src = src.slice(0, -6) }
                let v = values?.[src]
                if (v && typeof v === 'object') v = part === 'label' ? (v.label ?? v.value) : (v.value ?? v.label)
                params[(m.target || '').trim()] = v ?? ''
              })
              // only when the mapped values really changed — a new feed REMOUNTS the detail, and a
              // detail screen lost the user's typing 400 ms after any master field changed
              const sig = JSON.stringify(params)
              if (lastFeedRef.current[rel.detail] === sig) return
              lastFeedRef.current[rel.detail] = sig
              next[rel.detail] = { mode: rel.detailMode === 'new' ? 'new' : 'load', params, key: Date.now() }
            })
            return next
          })
        }, 400)
      }
    })
    return h
  }, [containers])

  // A report column-link that opens a screen present on THIS page loads into
  // that screen container (used for links NOT consumed by a Related-To relation).
  const screenContainers = useMemo(() => containers.filter(c => c.kind === 'screen'), [containers])
  const extRef = useRef(onExternalLink); extRef.current = onExternalLink
  // Shared link router: a report column-link that opens a screen present on THIS
  // page loads into that screen container; otherwise it opens the normal way
  // (popup / tab) via Home. Used by both report containers and reports placed
  // into a plain container by an action (openReport(...,'row2')).
  const routeLink = useCallback((info: LinkClickInfo) => {
    if ((info.ltype || '') === 'screen') {
      const want = (info.name || '').trim().toLowerCase()
      const target = screenContainers.find(s => (s.screen || '').trim().toLowerCase() === want)
      if (target) {
        setFeeds(prev => ({ ...prev, [target.name]: { mode: info.lcate === 'load' ? 'load' : 'new', params: info.params || {}, key: Date.now() } }))
        return
      }
    }
    extRef.current?.(info)
  }, [screenContainers])
  const linkHandlers = useMemo(() => {
    const h: Record<string, (info: LinkClickInfo) => void> = {}
    containers.forEach(c => { if (c.kind === 'report') h[c.name] = routeLink })
    return h
  }, [containers, routeLink])

  // ── Button Action runtime ──────────────────────────────────────────────────
  const svc = useAppService()
  const runAction = useCallback((script: string) => {
    if (!script || !script.trim()) return
    // Internal: input/select components store their value via __setVar__name__value
    if (script.startsWith('__setVar__')) {
      // __setVar__<name>__<json>: the value is the JSON after the LAST "__" that starts JSON —
      // split('__') broke names / values containing "__" (and threw inside an effect)
      try {
        const body = script.slice('__setVar__'.length)
        const at = body.search(/__(?=["\[{\dtfn-])/)
        if (at > 0) pageVarsCtx.setVar(body.slice(0, at), JSON.parse(body.slice(at + 2)))
      } catch (e) { console.warn('[page] __setVar__', e) }
      return
    }
    const norm = (n: any) => String(n ?? '').trim()
    const open = (ltype: string, name: any, params: any, openType: 'Tab' | 'Popup', popupSize?: { width?: number; height?: number }) =>
      extRef.current?.({ ltype, name: norm(name), lcate: 'open', openType, popUp: openType === 'Popup', refOnClose: false, params: params || {}, popupWidth: popupSize?.width, popupHeight: popupSize?.height } as LinkClickInfo)
    // place a screen/report INTO a named container on this page (else fall back to a Tab)
    const place = (target: any, kind: 'screen' | 'report', name: any, params: any) => {
      const want = norm(target).toLowerCase()
      const c = containers.find(c => c.name.trim().toLowerCase() === want)
      if (!c) { open(kind, name, params, 'Tab'); return }
      setSlots(prev => ({ ...prev, [c.name]: { kind, name: norm(name), mode: params && params._recid != null ? 'load' : 'new', params: params || {}, key: Date.now() } }))
    }
    const ctx: Record<string, any> = {
      // open a screen — into a target container if given; else into a matching on-page
      // screen container; else open as a Tab
      openScreen: (name: any, params?: any, target?: any) => {
        if (target) { place(target, 'screen', name, params); return }
        const want = norm(name).toLowerCase()
        const t = containers.find(c => c.kind === 'screen' && (c.screen || '').trim().toLowerCase() === want)
        if (t) { setFeeds(prev => ({ ...prev, [t.name]: { mode: params && (params._recid != null) ? 'load' : 'new', params: params || {}, key: Date.now() } })); return }
        open('screen', name, params, 'Tab')
      },
      openReport: (name: any, params?: any, target?: any) => { if (target) { place(target, 'report', name, params); return } open('report', name, params, 'Tab') },
      // place anything into a named container: openIn('row2','cityma',{...})  (kind defaults to screen)
      // special target 'popup': openIn('popup','vocapp',{...},'report',{width:1200,height:800})
      openIn: (target: any, name: any, params?: any, kind?: string, popupSize?: { width?: number; height?: number }) => {
        if (target === 'popup') { open(kind === 'report' ? 'report' : 'screen', name, params, 'Popup', popupSize); return }
        place(target, kind === 'report' ? 'report' : 'screen', name, params)
      },
      openInReport: (target: any, name: any, params?: any) => place(target, 'report', name, params),
      openInScreen: (target: any, name: any, params?: any) => place(target, 'screen', name, params),
      navigate:   (name: any, params?: any) => open('screen', name, params, 'Tab'),
      popUp:      (name: any, params?: any, ltype?: string, popupSize?: { width?: number; height?: number }) => open(ltype || 'screen', name, params, 'Popup', popupSize),
      // ── Form print as PDF ──────────────────────────────────────────────────
      // printPdf(screen, recid, print?, target?, size?)
      //   print  : '' = the screen's first print · 'invoice' (Visual design, else invoice.frx)
      //            · 'invoice.frx' (FastReport only) · 'design:invoice' (Visual only)
      //   target : 'popup' (default) · 'full' (popup in full screen) · '<container name>' · 'tab' (new browser tab)
      //   size   : { width, height } or { full: true } for the popup — the ⛶ button toggles full screen too
      printPdf: (screen: any, recid: any, printName?: any, target?: any, popupSize?: { width?: number; height?: number; full?: boolean } | 'full') => {
        const scr = norm(screen), pn = printName ? norm(printName) : undefined
        if (!scr) { toast.error('printPdf: screen name missing'); return }
        const isParams = recid && typeof recid === 'object'
        if (!isParams && !(Number(recid) > 0)) { toast.error('printPdf: record id (or { param: value }) missing'); return }
        const t = norm(target || 'popup').toLowerCase()
        if (t === 'popup' || t === 'full') { const ps: any = popupSize === 'full' ? { full: true } : (popupSize || {}); setPdfPopup({ screen: scr, recid, printName: pn, width: ps.width, height: ps.height, full: t === 'full' || !!ps.full, key: Date.now() }); return }
        if (t === 'tab') {
          const w = window.open('', '_blank')     // open now (inside the click) so the pop-up blocker allows it
          if (w) w.document.write('<p style="font:14px sans-serif;color:#6b7280;padding:20px">Preparing print…</p>')
          import('../form/print/screenPdf').then(m => m.screenPrintPdf(svc, scr, recid, pn))
            .then(r => { if (w) w.location.href = r.url; else window.open(r.url, '_blank'); setTimeout(() => URL.revokeObjectURL(r.url), 60000) })
            .catch(e => { w?.close(); toast.error('Print failed: ' + (e?.message || e)) })
          return
        }
        const c = containers.find(c => c.name.trim().toLowerCase() === t)
        if (!c) { toast.error(`printPdf: container "${target}" not found`); return }
        setSlots(prev => ({ ...prev, [c.name]: { kind: 'pdf', name: scr, mode: 'load', params: isParams ? { ...recid } : { _recid: recid }, printName: pn, key: Date.now() } }))
      },
      // downloadPdf(screen, recid, print?) — save the print as a .pdf file (no preview)
      downloadPdf: async (screen: any, recid: any, printName?: any) => {
        const id = toast.loading('Preparing PDF…')
        try {
          const m = await import('../form/print/screenPdf')
          const r = await m.screenPrintPdf(svc, norm(screen), recid, printName ? norm(printName) : undefined)
          const a = document.createElement('a'); a.href = r.url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove()
          setTimeout(() => URL.revokeObjectURL(r.url), 5000)
          toast.success('PDF downloaded', { id })
        } catch (e: any) { toast.error('Print failed: ' + (e?.message || e), { id }) }
      },
      // ── the page's current data ─────────────────────────────────────────────
      // row('report1')  → last clicked / selected row of that report container (row() = last clicked anywhere)
      // values('screen1') → current field values of that screen container (Select fields → their value)
      // e.g. printPdf('purord', { iono: row('report1').iono, styleno: row('report1').styleno }, '', 'plain2')
      row: (name?: any) => (name ? pageRowsRef.current[norm(name).toLowerCase()] : lastRowRef.current) ?? {},
      values: (name: any) => {
        const key = norm(name).toLowerCase()
        // a Plain container: the values of its input / select components (rows included), by component name
        const pc = containers.find(c => c.name.trim().toLowerCase() === key && (c.components?.length ?? 0) > 0)
        if (pc && !pageValsRef.current[key]) {
          const out: Record<string, any> = {}
          const walk = (list: PageComp[] = []) => list.forEach(m => { if (m.children?.length) walk(m.children); else if (m.name) out[m.name] = svc.variables?.[m.name] ?? '' })
          ;(function walk2(list: PageComp[] = []) { list.forEach(m => { if (m.children?.length) walk2(m.children); else if (m.name) out[m.name] = pageVarsCtx.getVar(m.name) ?? '' }) })(pc.components)
          void walk
          return out
        }
        const v = pageValsRef.current[key] ?? {}
        const out: Record<string, any> = {}
        Object.entries(v).forEach(([k, x]: [string, any]) => { out[k] = x && typeof x === 'object' && !Array.isArray(x) && 'value' in x ? x.value : x })
        return out
      },
      api: async (url: string, opts?: any) => { try { const r = await fetch(url, opts); return await r.json() } catch (e) { console.error('[page action api]', e); return null } },
      setVar: (k: string, v: any) => pageVarsCtx.setVar(k, v),
      getVar: (k: string) => pageVarsCtx.getVar(k),
      svc, toast,
      alert: (m: any) => window.alert(String(m)),
      console,
    }
    try {
      // Application variables (login_company, login_branch, username …) are usable by name in the
      // script — e.g. openIn('reports','bslib',{ comp: login_company }). A snapshot at click time.
      const RESERVED = new Set(['card', 'arguments', 'eval', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public'])
      const appVars: Record<string, any> = {}
      Object.entries({ ...((svc as any)?.variables ?? {}), ...pageVarsRef.current }).forEach(([k, v]) => {
        if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !RESERVED.has(k) && !(k in ctx)) appVars[k] = v ?? ''
      })
      const allCtx: Record<string, any> = { ...ctx, ...appVars }
      // eslint-disable-next-line no-new-func
      const fn = new Function(...Object.keys(allCtx), script)
      fn(...Object.values(allCtx))
    } catch (e: any) {
      console.error('[page action]', e)
      toast.error('Action error: ' + (e?.message || e))
    }
  }, [containers, svc, pageVarsCtx])

  // printPdf(..., '<container>') from a REPORT action inside this page → show the PDF in that container
  useEffect(() => {
    const h = (e: Event) => {
      const d: any = (e as CustomEvent).detail
      if (!d || d.handled) return
      const c = contRef.current.find(c => c.name.trim().toLowerCase() === String(d.target || '').trim().toLowerCase())
      if (!c) return
      d.handled = true
      const isParams = d.recid && typeof d.recid === 'object'
      setSlots(prev => ({ ...prev, [c.name]: { kind: 'pdf', name: d.screen, mode: 'load', params: isParams ? { ...d.recid } : { _recid: d.recid }, printName: d.printName, key: Date.now() } }))
    }
    window.addEventListener('css-page-print-pdf', h)
    return () => window.removeEventListener('css-page-print-pdf', h)
  }, [])

  // Stable per-container onRowSelect handlers + layout extras (don't change with feeds)
  const handlers = useMemo(() => {
    const h: Record<string, (cname: string, row: any, isLink?: boolean) => boolean | void> = {}
    containers.forEach(c => {
      const isMaster = masterNames.has(c.name)
      h[c.name] = (cname: string, row: any, isLink?: boolean) => {
        if (row && typeof row === 'object') { pageRowsRef.current[c.name.trim().toLowerCase()] = row; lastRowRef.current = row }
        return isMaster ? onMasterCell(c.name, cname, row, isLink) : undefined
      }
    })
    return h
  }, [containers, masterNames, onMasterCell])
  // Phone (≤ PHONE_W px): a grid / side-by-side page stacks its containers full width, in the grid's
  // reading order — side by side they got ~120 px each (the print showed as unreadable thumbnails).
  // A print (iFrame) container then takes most of the screen height.
  const [phone, setPhone] = useState(() => window.innerWidth <= PHONE_W)
  useEffect(() => {
    const h = () => setPhone(window.innerWidth <= PHONE_W)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const stack = phone && (layout === 'custom' || layout === 'column')
  const stackOrder = useMemo(() => {
    if (!stack) return containers
    const areas = String((config.page as any)?.gridTemplateAreas ?? '')
    const rank = new Map<string, number>()
    for (const n of areas.replace(/["']/g, ' ').split(/\s+/)) if (n && n !== '.' && !rank.has(n)) rank.set(n, rank.size)
    return [...containers].sort((a, b) => (rank.get(a.name) ?? 1e9) - (rank.get(b.name) ?? 1e9))
  }, [stack, containers, config.page])
  const extras = useMemo(() => {
    const e: Record<string, React.CSSProperties> = {}
    containers.forEach(c => {
      e[c.name] = stack ? { width: '100%', minWidth: 0, ...(c.kind === 'iframe' ? { minHeight: '78vh' } : {}) }
        : layout === 'custom' ? { gridArea: c.name }
        : layout === 'column' ? { flex: '1 1 0', minWidth: 0 }
        : { width: '100%' }
    })
    return e
  }, [containers, layout, stack])

  const renderContainer = useCallback((c: Container) => (
    <ContainerViewMemo c={c} extra={extras[c.name]} onCellClick={handlers[c.name]} onLink={linkHandlers[c.name] || routeLink} feed={feeds[c.name]} onAction={runAction} slot={slots[c.name]} onValues={valueHandlers[c.name]} external={detailNames.has(c.name)} />
  ), [extras, handlers, linkHandlers, routeLink, feeds, runAction, slots, valueHandlers, detailNames])

  if (containers.length === 0)
    return <div style={{ flex: 1, padding: 24, color: '#9ca3af', fontSize: 13 }}>This page has no containers.</div>

  const root = pageStyle(config.page)
  const pdfPop = pdfPopup ? <PdfPopup p={pdfPopup} onClose={closePdfPopup} /> : null
  if (layout === 'tab') return <PageVars.Provider value={pageVarsCtx}><TabbedContainers containers={containers} root={root} render={renderContainer} />{pdfPop}</PageVars.Provider>

  // custom / row / column → one flow container
  const wrap: React.CSSProperties = { ...root, height: (root as any).height || '100%' }
  if (stack) {
    // phone: one column, natural height (the page scrolls); the grid template is ignored
    delete (wrap as any).gridTemplateAreas; delete (wrap as any).gridTemplateColumns; delete (wrap as any).gridTemplateRows
    wrap.display = 'flex'; wrap.flexDirection = 'column'; wrap.height = 'auto'; wrap.gap = (root as any).gap ?? 8
  } else if (layout === 'custom') {
    if (wrap.display !== 'grid' && wrap.display !== 'inline-grid') wrap.display = 'grid'
  } else if (layout === 'row') {
    wrap.display = 'flex'; wrap.flexDirection = 'column'
  } else {
    wrap.display = 'flex'; wrap.flexDirection = 'row'
  }

  return (
    <PageVars.Provider value={pageVarsCtx}>
    <div style={{ flex: 1, overflow: 'auto', height: '100%' }}>
      <div style={wrap}>
        {stackOrder.map(c => <React.Fragment key={c.name}>{renderContainer(c)}</React.Fragment>)}
      </div>
      {pdfPop}
    </div>
    </PageVars.Provider>
  )
}

// Tab layout: one tab per container, lazy-mounted and kept mounted.
function TabbedContainers({ containers, root, render }: { containers: Container[]; root: React.CSSProperties; render: (c: Container) => React.ReactNode }) {
  const [active, setActive] = useState(0)
  const [visited, setVisited] = useState<Set<number>>(() => new Set([0]))
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%' }}>
      <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', background: '#fafafa', flexShrink: 0, overflowX: 'auto' }}>
        {containers.map((c, i) => (
          <button key={i} onClick={() => { setActive(i); setVisited(s => new Set(s).add(i)) }}
            style={{ padding: '9px 16px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap',
              fontWeight: active === i ? 600 : 400, color: active === i ? '#0747bd' : '#374151',
              borderBottom: active === i ? '2px solid #0747bd' : '2px solid transparent' }}>
            {c.name}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, overflow: 'auto' }}>
        <div style={root}>
          {containers.map((c, i) => (
            <div key={i} style={{ display: active === i ? 'block' : 'none' }}>
              {visited.has(i) && render(c)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function LegacyComposite({ config }: { config: CompositeConfig }) {
  const panes   = Array.isArray(config?.panes) ? config!.panes! : []
  const arrange = config?.arrange === 'rows' || config?.arrange === 'cols' ? config.arrange : 'tabs'
  const [active, setActive] = useState(0)
  const [visited, setVisited] = useState<Set<number>>(() => new Set([0]))

  if (panes.length === 0) return <div style={{ flex: 1, padding: 24, color: '#9ca3af', fontSize: 13 }}>This page has no panes.</div>

  if (arrange === 'tabs') {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%' }}>
        <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', background: '#fafafa', flexShrink: 0, overflowX: 'auto' }}>
          {panes.map((p, i) => (
            <button key={i} onClick={() => { setActive(i); setVisited(s => new Set(s).add(i)) }}
              style={{ padding: '9px 16px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap',
                fontWeight: active === i ? 600 : 400, color: active === i ? '#0747bd' : '#374151',
                borderBottom: active === i ? '2px solid #0747bd' : '2px solid transparent' }}>
              {p.title || p.name}
            </button>
          ))}
        </div>
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {panes.map((p, i) => (
            <div key={i} style={{ display: active === i ? 'flex' : 'none', flex: 1, flexDirection: 'column', overflow: 'auto' }}>
              {visited.has(i) && <Pane kind={p.kind === 'report' ? 'report' : 'screen'} name={p.name} />}
            </div>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div style={{ flex: 1, display: 'flex', height: '100%', flexDirection: arrange === 'cols' ? 'row' : 'column', overflow: 'auto' }}>
      {panes.map((p, i) => (
        <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'auto',
          minHeight: arrange === 'rows' ? 280 : undefined, minWidth: arrange === 'cols' ? 320 : undefined,
          borderBottom: arrange === 'rows' && i < panes.length - 1 ? '1px solid #e5e7eb' : undefined,
          borderRight:  arrange === 'cols' && i < panes.length - 1 ? '1px solid #e5e7eb' : undefined }}>
          {p.title && <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em', color: '#6b7280', background: '#f9fafb', borderBottom: '1px solid #f0f0f0', flexShrink: 0 }}>{p.title}</div>}
          <Pane kind={p.kind === 'report' ? 'report' : 'screen'} name={p.name} />
        </div>
      ))}
    </div>
  )
}