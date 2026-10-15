import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuthStore } from '../../store/auth'
import { getForms, getReports, getPages, savePage, deletePage, getReportData } from '../../api'
import { downloadPacked, unpackText } from '../../utils/cssPack'
import toast from 'react-hot-toast'
import MonacoEditor from '@monaco-editor/react'

// ── Monaco type definitions for page button action helpers ────────────────────
const PAGE_ACTION_DEFS = `
declare function openScreen(name: string, params?: Record<string, any>, target?: string): void;
declare function openReport(name: string, params?: Record<string, any>, target?: string): void;
declare function openIn(container: string, name: string, params?: Record<string, any>, kind?: 'screen' | 'report'): void;
declare function openInReport(container: string, name: string, params?: Record<string, any>): void;
declare function openInScreen(container: string, name: string, params?: Record<string, any>): void;
declare function navigate(name: string, params?: Record<string, any>): void;
declare function popUp(name: string, params?: Record<string, any>, ltype?: string): void;
/** Form print as PDF. print: '' = first print · 'invoice' · 'invoice.frx' (FastReport) · 'design:invoice' (Visual).
 *  target: 'popup' (default) · 'full' (full-screen popup) · '<container name>' · 'tab'. The popup's ⛶ button toggles full screen. */
declare function printPdf(screen: string, recid: number | string | Record<string, any>, print?: string, target?: string, size?: { width?: number; height?: number; full?: boolean } | 'full'): void;
/** Download the form print as a .pdf file. */
declare function downloadPdf(screen: string, recid: number | string | Record<string, any>, print?: string): Promise<void>;
/** last clicked / selected row of a report container on this page (row() = last clicked anywhere). e.g. row('report1').iono */
declare function row(container?: string): Record<string, any>;
/** current values of a container: a screen's fields (Select → its value) or a Plain container's input / select components. e.g. values('plain1').iono */
declare function values(container: string): Record<string, any>;
declare function setVar(key: string, value: any): void;
declare function getVar(key: string): any;
declare function alert(message: string): void;
declare function api(url: string, opts?: RequestInit): Promise<any>;
declare const toast: { success(msg: string): void; error(msg: string): void; info(msg: string): void };
declare const svc: { appName: string; values: Record<string, any>; variables: Record<string, any> };
declare const console: Console;
`
const registerPageActionCompletions = (monaco: any) => {
  monaco.languages.typescript.javascriptDefaults.addExtraLib(PAGE_ACTION_DEFS, 'page-action-helpers.d.ts')
  monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
}

// ── Page builder ──────────────────────────────────────────────────────────────
// A Page has page-level styles and one or more Containers. A container has a kind:
//   • screen  → holds exactly ONE screen
//   • report  → holds exactly ONE report
//   • plain   → holds multiple components (button / text / image / input)
// Stored in csspages.pagedata as JSON ({ version:2, page, containers }).

type CompType  = 'button' | 'text' | 'image' | 'input' | 'row' | 'select'
type Kind      = 'screen' | 'report' | 'plain' | 'html' | 'iframe'
interface PageComp {
  id: string; type: CompType; name: string; css: string
  label?: string; value?: string; src?: string; inputType?: string; placeholder?: string
  defaultValue?: string   // for type 'input' — initial value
  sql?: string            // for type 'select' — SQL to load options
  action?: string         // for type 'button' — script run on click
  children?: PageComp[]   // for type 'row'
}
interface Container {
  id: string; name: string; kind: Kind
  width: string; height: string; position: string; justify: string; align: string; css: string
  screen: string; report: string; components: PageComp[]
  htmlContent?: string   // for kind='html' — static HTML/JS content
  url?: string           // for kind='iframe' — page shown until a relation fills it (optional)
}
interface MapRow  { id: string; target: string; source: string }
interface Relation {
  id: string; name: string; master: string; detail: string; relateTo: string; autoRefresh: boolean
  detailMode: 'load' | 'new'; map: MapRow[]
  openKind?: 'report' | 'screen'; openName?: string   // set → open this report / screen
  openTarget?: 'container' | 'popup' | 'tab'           // where: the detail container (default), a popup or a new tab
  popupWidth?: number; popupHeight?: number
  openDynamic?: boolean; openNameCol?: string; openKindCol?: string   // name (and type) taken from master report columns per row
  printName?: string; printNameCol?: string            // detail = iFrame: which print of the screen (blank = its first print)
}
type Layout = 'custom' | 'tab' | 'row' | 'column'
interface FormRow   { tscid: number; name: string; caption: string }
interface ReportRow { iviewid: number; rname: string; rcaption: string }
interface PageRow   { id: number; name: string; caption: string; pagedata: string | null }

const uid  = () => Math.random().toString(36).slice(2, 9)
const BLUE = '#0747bd'
const RED  = '#ca0c45'
const GREY = '#6b7280'
const PLAIN_TYPES: CompType[] = ['button', 'text', 'image', 'input', 'select']
const LAYOUTS: Layout[] = ['custom', 'tab', 'row', 'column']

// Default page style JSON (a CSS-style object, like Form Styles).
const defaultStyleJson = () => '{\n  "height": "100%",\n  "padding": "16px"\n}'

// Pretty-print a stored style object back into the editor.
function normalizeStyleJson(v: any): string {
  if (v == null) return defaultStyleJson()
  if (typeof v === 'string') { try { return JSON.stringify(JSON.parse(v), null, 2) } catch { return v || defaultStyleJson() } }
  try { return JSON.stringify(v, null, 2) } catch { return defaultStyleJson() }
}

const newContainer = (kind: Kind, n: number): Container => ({
  id: uid(), name: `${kind}${n}`, kind,
  width: '100%', height: '', position: 'static', justify: 'flex-start', align: 'stretch', css: '',
  screen: '', report: '', components: [],
})
const newComp = (type: CompType, n: number): PageComp => ({
  id: uid(), type, name: `${type}${n}`, css: '',
  label: type === 'button' ? 'Button' : '', value: type === 'text' ? 'Text' : '',
  src: '', inputType: 'text', placeholder: '', defaultValue: '', sql: '',
  action: type === 'button' ? '' : undefined,
  children: type === 'row' ? [] : undefined,
})
const newRelation = (n: number): Relation => ({
  id: uid(), name: `r${n}`, master: '', detail: '', relateTo: '', autoRefresh: true, detailMode: 'load',
  map: [{ id: uid(), target: '', source: '' }],
})

function cssError(css?: string): string | null {
  const s = (css || '').trim()
  if (!s) return null
  if (s.includes('{') || s.includes('}')) return 'use declarations only, no { } braces'
  for (const decl of s.split(';')) {
    const d = decl.trim(); if (!d) continue
    if (!/^[a-zA-Z-]+\s*:\s*.+$/.test(d)) return `invalid CSS near "${d}"`
  }
  return null
}

const inp: React.CSSProperties = {
  width: '100%', padding: '6px 9px', border: '1px solid #d1d5db', borderRadius: 6,
  fontSize: 12.5, outline: 'none', boxSizing: 'border-box', background: '#fff', color: '#111',
}
const lbl: React.CSSProperties = { fontSize: 10.5, fontWeight: 600, color: GREY, marginBottom: 3, display: 'block' }
const sel: React.CSSProperties = { ...inp, appearance: 'auto' as any }
const kindColor = (k: Kind) => k === 'screen' ? BLUE : k === 'report' ? RED : k === 'html' ? '#f030f3' : k === 'iframe' ? '#0e7490' : GREY
const compColor = (t: CompType) => t === 'row' ? '#7c3aed' : t === 'button' ? BLUE : GREY

// Styled on/off toggle switch (replaces plain checkboxes).
const Toggle = ({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) => (
  <label onClick={() => onChange(!on)} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: '#374151', cursor: 'pointer', paddingBottom: 6, userSelect: 'none' }}>
    <span style={{ position: 'relative', display: 'inline-block', width: 34, height: 18, borderRadius: 9, background: on ? BLUE : '#cbd5e1', transition: 'background .15s', flexShrink: 0 }}>
      <span style={{ position: 'absolute', top: 2, left: on ? 18 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 2px rgba(0,0,0,.25)' }} />
    </span>
    {label}
  </label>
)

function Field({ label, children, w }: { label: string; children: React.ReactNode; w?: number }) {
  return <div style={{ width: w }}>{label && <label style={lbl}>{label}</label>}{children}</div>
}
function Section({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, marginBottom: 14, background: '#fff' }}>
      <div onClick={() => setOpen(o => !o)} style={{ padding: '10px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: '#374151', userSelect: 'none' }}>
        <span style={{ fontSize: 9, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}>▶</span>{title}
      </div>
      {open && <div style={{ padding: '0 14px 14px' }}>{children}</div>}
    </div>
  )
}

export default function PagesPage() {
  const { app } = useAuthStore()
  const [pages,   setPages]   = useState<PageRow[]>([])
  const [forms,   setForms]   = useState<FormRow[]>([])
  const [reports, setReports] = useState<ReportRow[]>([])
  const [loading, setLoading] = useState(false)
  const [saving,  setSaving]  = useState(false)

  const [editing,    setEditing]    = useState(false)
  const [loadedName, setLoadedName] = useState<string | null>(null)
  const [name,    setName]    = useState('')
  const [caption, setCaption] = useState('')
  const [style,   setStyle]   = useState<string>(defaultStyleJson())   // page style JSON text
  const [layout,  setLayout]  = useState<Layout>('column')
  const [containers, setContainers] = useState<Container[]>([])
  const [relations, setRelations]   = useState<Relation[]>([])
  // rname → its columns (hidden ones too: a hidden column stacked in another can still be mapped / related to)
  const [reportCols, setReportCols] = useState<Record<string, { cname: string; caption: string; hidden?: boolean; stackedIn?: string }[]>>({})
  const [openAction, setOpenAction] = useState<string | null>(null)  // button id whose Action editor is open

  const loadLists = useCallback(async () => {
    if (!app) return
    setLoading(true)
    try {
      const [p, f, r] = await Promise.all([getPages(app), getForms(app), getReports(app)])
      setPages(p.data?.pages ?? []); setForms(f.data?.forms ?? []); setReports(r.data?.reports ?? [])
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Failed to load pages')
    } finally { setLoading(false) }
  }, [app])
  useEffect(() => { loadLists() }, [loadLists])

  // Fetch a report's column names (cached) so relation Source can pick from them.
  const ensureReportCols = useCallback(async (rname: string) => {
    const key = (rname || '').trim()
    if (!app || !key || reportCols[key]) return
    const rep = reports.find(r => (r.rname || '').trim() === key)
    if (!rep) return
    try {
      const { data } = await getReportData(app, rep.iviewid)
      const row = data?.data ?? data ?? {}
      let cols: any = row.columnname ?? row.column ?? []
      if (typeof cols === 'string') { try { cols = JSON.parse(cols) } catch { cols = [] } }
      const nameOf = (c: any) => c.cname || c.name || c.colName || c.columnName || c.field || ''
      const host: Record<string, string> = {}     // stacked column → the column it is shown in
      if (Array.isArray(cols)) cols.forEach((c: any) => (Array.isArray(c.stackCols) ? c.stackCols : []).forEach((sc: string) => { if (!host[sc]) host[sc] = nameOf(c) }))
      const visible = Array.isArray(cols)
        ? cols.map((c: any) => {
              const cn = nameOf(c)
              return { cname: cn, caption: c.caption || c.ccaption || c.title || cn || '', hidden: !!(c.hidden || c.hide), stackedIn: host[cn] }
            })
            .filter((c: any) => c.cname && (!c.hidden || c.stackedIn))   // hidden columns only when stacked somewhere
        : []
      // stacked columns listed right under the column they are shown in
      const ordered = visible.filter((c: any) => !c.stackedIn)
        .flatMap((c: any) => [c, ...visible.filter((x: any) => x.stackedIn === c.cname)])
      visible.forEach((c: any) => { if (!ordered.includes(c)) ordered.push(c) })
      visible.splice(0, visible.length, ...ordered)
      setReportCols(p => ({ ...p, [key]: visible }))
    } catch { /* leave uncached; Source stays free-text */ }
  }, [app, reports, reportCols])

  // Prefetch columns for any relation whose master is a report container.
  useEffect(() => {
    relations.forEach(r => {
      const mc = containers.find(c => c.name === r.master)
      if (mc?.kind === 'report' && mc.report) ensureReportCols(mc.report)
    })
  }, [relations, containers, ensureReportCols])

  const newPage = () => {
    setLoadedName(null); setName(''); setCaption(''); setStyle(defaultStyleJson()); setLayout('column')
    setContainers([newContainer('screen', 1)]); setRelations([]); setEditing(true)
  }

  const openPage = (p: PageRow) => {
    let d: any = {}
    try { d = p.pagedata ? JSON.parse(p.pagedata) : {} } catch { d = {} }
    setLoadedName(p.name); setName(p.name); setCaption(p.caption || p.name)

    if (Array.isArray(d.containers)) {
      setLayout(LAYOUTS.includes(d.layout) ? d.layout : 'column')
      setStyle(normalizeStyleJson(d.page))
      setContainers(d.containers.map((c: any) => {
        const comps: any[] = Array.isArray(c.components) ? c.components : []
        // Infer kind for older containers that lack it
        let kind: Kind = (c.kind === 'screen' || c.kind === 'report' || c.kind === 'plain' || c.kind === 'html' || c.kind === 'iframe') ? c.kind : 'plain'
        let screen = c.screen ?? ''
        let report = c.report ?? ''
        if (!c.kind) {
          const sc = comps.find(m => m.type === 'screen')
          const rc = comps.find(m => m.type === 'report')
          if (sc)      { kind = 'screen'; screen = sc.screen ?? sc.name ?? '' }
          else if (rc) { kind = 'report'; report = rc.report ?? rc.name ?? '' }
          else           kind = 'plain'
        }
        return {
          id: uid(), name: c.name || kind, kind,
          width: c.width ?? '100%', height: c.height ?? '', position: c.position ?? 'static',
          justify: c.justify ?? 'flex-start', align: c.align ?? 'stretch', css: c.css ?? '',
          screen, report,
          htmlContent: c.htmlContent ?? '',
          url: c.url ?? '',
          components: comps.filter(m => PLAIN_TYPES.includes(m.type) || m.type === 'row').map(m => ({
            id: uid(), css: '', ...m,
            children: m.type === 'row' && Array.isArray(m.children)
              ? m.children.filter((ch: any) => PLAIN_TYPES.includes(ch.type)).map((ch: any) => ({ id: uid(), css: '', ...ch }))
              : undefined,
          })),
        } as Container
      }))
    } else if (Array.isArray(d.panes)) {
      setLayout(d.arrange === 'tabs' ? 'tab' : d.arrange === 'cols' ? 'column' : 'row')
      setStyle(defaultStyleJson())
      setContainers(d.panes.map((pn: any, i: number) => ({
        ...newContainer(pn.kind === 'report' ? 'report' : 'screen', i + 1),
        screen: pn.kind === 'report' ? '' : (pn.name ?? ''),
        report: pn.kind === 'report' ? (pn.name ?? '') : '',
      })))
    } else {
      setLayout('column'); setStyle(defaultStyleJson()); setContainers([newContainer('screen', 1)])
    }
    setRelations(Array.isArray(d.relations) ? d.relations.map((r: any) => ({
      id: uid(), name: r.name || 'r', master: r.master || '', detail: r.detail || '',
      relateTo: r.relateTo || '',
      openKind: r.openKind === 'screen' ? 'screen' : 'report', openName: r.openName || '',
      openTarget: r.openTarget === 'popup' || r.openTarget === 'tab' ? r.openTarget : 'container',
      popupWidth: Number(r.popupWidth) || undefined, popupHeight: Number(r.popupHeight) || undefined,
      openDynamic: !!r.openDynamic, openNameCol: r.openNameCol || '', openKindCol: r.openKindCol || '',
      printName: r.printName || '', printNameCol: r.printNameCol || '',
      autoRefresh: r.autoRefresh !== false, detailMode: r.detailMode === 'new' ? 'new' : 'load',
      map: Array.isArray(r.map) && r.map.length ? r.map.map((m: any) => ({ id: uid(), target: m.target || '', source: m.source || '' })) : [{ id: uid(), target: '', source: '' }],
    })) : [])
    setEditing(true)
  }

  // container ops
  const addContainer = (kind: Kind) => setContainers(cs => [...cs, newContainer(kind, cs.length + 1)])
  const updContainer = (id: string, patch: Partial<Container>) => setContainers(cs => cs.map(c => c.id === id ? { ...c, ...patch } : c))
  const delContainer = (id: string) => setContainers(cs => cs.filter(c => c.id !== id))
  const moveContainer = (i: number, dir: -1 | 1) => setContainers(cs => { const a = [...cs]; const j = i + dir; if (j < 0 || j >= a.length) return a;[a[i], a[j]] = [a[j], a[i]]; return a })

  // component ops (plain only)
  const addComp = (cid: string, type: CompType, rowId?: string) => setContainers(cs => cs.map(c => {
    if (c.id !== cid) return c
    if (!rowId) return { ...c, components: [...c.components, newComp(type, c.components.length + 1)] }
    return { ...c, components: c.components.map(m => m.id === rowId ? { ...m, children: [...(m.children || []), newComp(type, (m.children?.length || 0) + 1)] } : m) }
  }))

  // Move a component left/right within its parent (row or container)
  const moveComp = (cid: string, mid: string, dir: -1 | 1, rowId?: string) => setContainers(cs => cs.map(c => {
    if (c.id !== cid) return c
    if (rowId) {
      return { ...c, components: c.components.map(m => {
        if (m.id !== rowId) return m
        const arr = [...(m.children || [])]
        const idx = arr.findIndex(ch => ch.id === mid)
        if (idx < 0) return m
        const newIdx = idx + dir
        if (newIdx < 0 || newIdx >= arr.length) return m
        const moved = [...arr];
        [moved[idx], moved[newIdx]] = [moved[newIdx], moved[idx]]
        return { ...m, children: moved }
      })}
    }
    const arr = [...c.components]
    const idx = arr.findIndex(m => m.id === mid)
    if (idx < 0) return c
    const newIdx = idx + dir
    if (newIdx < 0 || newIdx >= arr.length) return c
    const moved = [...arr];
    [moved[idx], moved[newIdx]] = [moved[newIdx], moved[idx]]
    return { ...c, components: moved }
  }))
  const updComp = (cid: string, mid: string, patch: Partial<PageComp>, rowId?: string) => setContainers(cs => cs.map(c => {
    if (c.id !== cid) return c
    if (!rowId) return { ...c, components: c.components.map(m => m.id === mid ? { ...m, ...patch } : m) }
    return { ...c, components: c.components.map(m => m.id === rowId ? { ...m, children: (m.children || []).map(ch => ch.id === mid ? { ...ch, ...patch } : ch) } : m) }
  }))
  const delComp = (cid: string, mid: string, rowId?: string) => setContainers(cs => cs.map(c => {
    if (c.id !== cid) return c
    if (!rowId) return { ...c, components: c.components.filter(m => m.id !== mid) }
    return { ...c, components: c.components.map(m => m.id === rowId ? { ...m, children: (m.children || []).filter(ch => ch.id !== mid) } : m) }
  }))

  // One component editor row (button/text/image/input). Reused for top-level
  // components and for children inside a Row.
  const compEditor = (cid: string, m: PageComp, rowId?: string) => (
    <div key={m.id} style={{ marginBottom: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', border: '1px solid #eef0f3', borderRadius: openAction === m.id ? '6px 6px 0 0' : 6, flexWrap: rowId ? 'nowrap' : 'wrap', background: '#fff', minWidth: 0 }}>
        <span style={{ flexShrink: 0, width: 56, textAlign: 'center', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: compColor(m.type), background: `${compColor(m.type)}14`, borderRadius: 4, padding: '3px 6px' }}>{m.type}</span>
        <input style={{ ...inp, width: 110, fontFamily: "'JetBrains Mono', monospace" }} value={m.name} placeholder="name" onChange={e => updComp(cid, m.id, { name: e.target.value.replace(/\s+/g, '_') }, rowId)} />
        {m.type === 'button' && <input style={{ ...inp, width: rowId ? 90 : undefined, flex: rowId ? undefined : 1, minWidth: rowId ? undefined : 120 }} value={m.label} placeholder="Label" onChange={e => updComp(cid, m.id, { label: e.target.value }, rowId)} />}
        {m.type === 'text'   && <input style={{ ...inp, flex: 1, minWidth: 120 }} value={m.value} placeholder="Text content" onChange={e => updComp(cid, m.id, { value: e.target.value }, rowId)} />}
        {m.type === 'image'  && <input style={{ ...inp, flex: 1, minWidth: 120 }} value={m.src} placeholder="Image URL" onChange={e => updComp(cid, m.id, { src: e.target.value }, rowId)} />}
        {m.type === 'input'  && <>
          <select style={{ ...sel, width: 100 }} value={m.inputType} onChange={e => updComp(cid, m.id, { inputType: e.target.value }, rowId)}>{['text','number','date','email','password'].map(v => <option key={v} value={v}>{v}</option>)}</select>
          <input style={{ ...inp, flex: 1, minWidth: 100 }} value={m.placeholder} placeholder="Placeholder" onChange={e => updComp(cid, m.id, { placeholder: e.target.value }, rowId)} />
          <input style={{ ...inp, width: 130 }} value={m.defaultValue ?? ''} placeholder="Default value" onChange={e => updComp(cid, m.id, { defaultValue: e.target.value }, rowId)} />
        </>}
        {m.type === 'select' && <>
          <input style={{ ...inp, flex: 1, minWidth: 140 }} value={m.placeholder ?? ''} placeholder="Placeholder text" onChange={e => updComp(cid, m.id, { placeholder: e.target.value }, rowId)} />
          <input style={{ ...inp, width: rowId ? 180 : undefined, flex: rowId ? undefined : 2, minWidth: rowId ? undefined : 200, fontFamily: "'JetBrains Mono', monospace" }} value={m.sql ?? ''} placeholder="SQL" onChange={e => updComp(cid, m.id, { sql: e.target.value }, rowId)} />
          <input style={{ ...inp, width: 150, fontFamily: "'JetBrains Mono', monospace" }} value={m.defaultValue ?? ''} placeholder="Default: {login_company}" onChange={e => updComp(cid, m.id, { defaultValue: e.target.value }, rowId)} />
        </>}
        <input style={{ ...inp, width: 150, fontFamily: "'JetBrains Mono', monospace" }} value={m.css} placeholder="css: color:red;" onChange={e => updComp(cid, m.id, { css: e.target.value }, rowId)} />
        {m.type === 'button' && (
          <button onClick={() => setOpenAction(openAction === m.id ? null : m.id)}
            title="Action script (runs on click)"
            style={{ background: m.action?.trim() ? `${BLUE}14` : 'none', border: `1px solid ${m.action?.trim() ? BLUE : '#e5e7eb'}`, color: m.action?.trim() ? BLUE : GREY, borderRadius: 6, padding: '4px 9px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>
            {'{ }'} Action{m.action?.trim() ? ' •' : ''}
          </button>
        )}
        {/* Position move buttons — only show when inside a row */}
        {rowId && <>
          <button onClick={() => moveComp(cid, m.id, -1, rowId)}
            title="Move left" style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', color: '#6b7280', fontSize: 11, padding: '2px 6px', lineHeight: 1 }}>←</button>
          <button onClick={() => moveComp(cid, m.id, 1, rowId)}
            title="Move right" style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', color: '#6b7280', fontSize: 11, padding: '2px 6px', lineHeight: 1 }}>→</button>
        </>}
        <button onClick={() => { if (openAction === m.id) setOpenAction(null); delComp(cid, m.id, rowId) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 13 }} onMouseEnter={e => (e.currentTarget.style.color = RED)} onMouseLeave={e => (e.currentTarget.style.color = '#d1d5db')}>✕</button>
      </div>
      {m.type === 'button' && openAction === m.id && (
        /* ── Action editor modal popup ── */
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.35)' }}
          onClick={e => { if (e.target === e.currentTarget) setOpenAction(null) }}>
          <div style={{ background: '#fff', borderRadius: 10, boxShadow: '0 8px 40px rgba(0,0,0,0.18)', width: 700, maxWidth: '95vw', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #eef0f3', background: '#f9fafb' }}>
              <div>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Button Action — </span>
                <span style={{ fontSize: 12, fontWeight: 600, color: BLUE, fontFamily: "'JetBrains Mono', monospace" }}>{m.name}</span>
                <span style={{ fontSize: 11, color: '#9ca3af', marginLeft: 8 }}>runs on click</span>
              </div>
              <button onClick={() => setOpenAction(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: '#9ca3af', lineHeight: 1 }}>✕</button>
            </div>
            {/* Helpers */}
            <div style={{ padding: '6px 16px', background: '#f0f9ff', borderBottom: '1px solid #e0f2fe', fontSize: 10, color: '#0369a1', lineHeight: 1.6 }}>
              <strong>Helpers:</strong> openScreen(name,params,target) · openReport(name,params,target) · openIn(container,name,params,'report'|'screen') · openInReport(container,name,params) · openInScreen(container,name,params) · navigate(name,params) · popUp(name,params) · printPdf(screen,recid | {'{'}iono, styleno{'}'},print,target) · downloadPdf(screen,recid,print) · row('report1') · values('screen1') · api(url,opts) · setVar(k,v) · getVar(k) · svc · toast · alert
            </div>
            {/* Monaco editor */}
            <div style={{ height: 320 }}>
              <MonacoEditor
                height="100%" language="javascript" theme="vs"
                value={m.action || ''}
                beforeMount={registerPageActionCompletions}
                onChange={v => updComp(cid, m.id, { action: v ?? '' }, rowId)}
                options={{ fontSize: 13, fontFamily: "'JetBrains Mono', monospace", lineNumbers: 'on', minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on', tabSize: 2, automaticLayout: true, padding: { top: 8, bottom: 8 }, scrollbar: { verticalScrollbarSize: 6 }, fixedOverflowWidgets: true }}
              />
            </div>
            {/* Footer */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '10px 16px', borderTop: '1px solid #eef0f3', background: '#f9fafb' }}>
              <button onClick={() => setOpenAction(null)}
                style={{ padding: '6px 20px', borderRadius: 6, border: 'none', background: BLUE, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )

  // relation ops
  const addRelation = () => setRelations(rs => [...rs, newRelation(rs.length + 1)])
  const updRelation = (id: string, patch: Partial<Relation>) => setRelations(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r))
  const delRelation = (id: string) => setRelations(rs => rs.filter(r => r.id !== id))
  const addMap = (rid: string) => setRelations(rs => rs.map(r => r.id === rid ? { ...r, map: [...r.map, { id: uid(), target: '', source: '' }] } : r))
  const updMap = (rid: string, mid: string, patch: Partial<MapRow>) => setRelations(rs => rs.map(r => r.id === rid ? { ...r, map: r.map.map(m => m.id === mid ? { ...m, ...patch } : m) } : r))
  const delMap = (rid: string, mid: string) => setRelations(rs => rs.map(r => r.id === rid ? { ...r, map: r.map.filter(m => m.id !== mid) } : r))

  const validate = (): string | null => {
    if (!name.trim())    return 'Page name is required'
    if (!caption.trim()) return 'Caption is required'
    // page style must be a valid JSON object
    if (style.trim()) {
      try {
        const o = JSON.parse(style)
        if (typeof o !== 'object' || Array.isArray(o) || o === null) return 'Page Style must be a JSON object'
      } catch { return 'Page Style is not valid JSON' }
    }
    if (containers.length === 0) return 'Add at least one container'
    const cseen = new Set<string>(); const mseen = new Set<string>()
    for (const c of containers) {
      if (!c.name.trim()) return 'Every container needs a name'
      const k = c.name.trim().toLowerCase()
      if (cseen.has(k)) return `Duplicate container name: ${c.name}`
      cseen.add(k)
      const ce = cssError(c.css); if (ce) return `Container "${c.name}" CSS: ${ce}`
      if (c.kind === 'html' || c.kind === 'iframe') { /* always valid */ }
      else if (c.kind === 'screen' && !c.screen) return `Container "${c.name}": choose a screen`
      if (c.kind === 'report' && !c.report) return `Container "${c.name}": choose a report`
      if (c.kind === 'plain') {
        const checkComp = (m: PageComp): string | null => {
          if (!m.name.trim()) return `A component in "${c.name}" needs a name`
          const mk = m.name.trim().toLowerCase()
          if (mseen.has(mk)) return `Duplicate component name: ${m.name}`
          mseen.add(mk)
          const me = cssError(m.css); if (me) return `Component "${m.name}" CSS: ${me}`
          if (m.type === 'row') {
            for (const ch of (m.children || [])) { const e = checkComp(ch); if (e) return e }
          }
          return null
        }
        for (const m of c.components) { const e = checkComp(m); if (e) return e }
      }
    }
    // relations
    const rseen = new Set<string>()
    for (const r of relations) {
      if (!r.name.trim()) return 'Every relation needs a name'
      const rk = r.name.trim().toLowerCase()
      if (rseen.has(rk)) return `Duplicate relation name: ${r.name}`
      rseen.add(rk)
      if (!r.master) return `Relation "${r.name}": choose a master container`
      const toWindow = r.openTarget === 'popup' || r.openTarget === 'tab'
      if (r.openDynamic && !r.openNameCol) return `Relation "${r.name}": choose the column that holds the report / screen name`
      if (toWindow && !r.openDynamic && !r.openName?.trim()) return `Relation "${r.name}": choose the report / screen to open`
      if (!toWindow && !r.detail) return `Relation "${r.name}": choose a detail container`
      if (!toWindow && r.master === r.detail) return `Relation "${r.name}": master and detail must differ`
      if (!toWindow && containers.find(c => c.name === r.detail)?.kind === 'iframe' && !r.openDynamic && !r.openName?.trim())
        return `Relation "${r.name}": choose the screen whose print shows in the iFrame`
      const rows = r.map.filter(m => m.target.trim() || m.source.trim())
      for (const m of rows) {
        if (!m.target.trim() || !m.source.trim()) return `Relation "${r.name}": each map row needs both target and source`
      }
    }
    return null
  }

  const save = async () => {
    if (!app) return
    const err = validate(); if (err) { toast.error(err); return }
    setSaving(true)
    try {
      const pagedata = {
        version: 2, layout, page: style.trim() ? JSON.parse(style) : {},
        containers: containers.map(c => {
          const base: any = {
            name: c.name.trim(), kind: c.kind, width: c.width, height: c.height,
            position: c.position, justify: c.justify, align: c.align, css: c.css,
          }
          if (c.kind === 'screen') base.screen = c.screen
          else if (c.kind === 'report') base.report = c.report
          else if (c.kind === 'html') base.htmlContent = c.htmlContent ?? ''
          else if (c.kind === 'iframe') { if (c.url?.trim()) base.url = c.url.trim() }
          else base.components = c.components.map(function buildComp(m: PageComp): any {
            const b: any = { type: m.type, name: m.name.trim(), css: m.css }
            if (m.type === 'button') { b.label = m.label; b.action = m.action || '' }
            if (m.type === 'text')   b.value = m.value
            if (m.type === 'image')  b.src = m.src
            if (m.type === 'input')  { b.inputType = m.inputType; b.placeholder = m.placeholder; if (m.defaultValue) b.defaultValue = m.defaultValue }
            if (m.type === 'select') { b.placeholder = m.placeholder; b.sql = m.sql; if (m.defaultValue) b.defaultValue = m.defaultValue }
            if (m.type === 'row')    b.children = (m.children || []).map(buildComp)
            return b
          })
          return base
        }),
        relations: relations.map(r => ({
          name: r.name.trim(), master: r.master, detail: r.detail, relateTo: r.relateTo, autoRefresh: r.autoRefresh, detailMode: r.detailMode,
          ...(r.openDynamic && r.openNameCol ? { openDynamic: true, openNameCol: r.openNameCol, openKind: r.openKind === 'screen' ? 'screen' : 'report',
            ...(r.openKindCol ? { openKindCol: r.openKindCol } : {}),
            ...(r.openTarget === 'popup' || r.openTarget === 'tab' ? { openTarget: r.openTarget } : {}),
            ...(r.openTarget === 'popup' && r.popupWidth ? { popupWidth: r.popupWidth } : {}),
            ...(r.openTarget === 'popup' && r.popupHeight ? { popupHeight: r.popupHeight } : {}) } : {}),
          ...(!r.openDynamic && r.openName?.trim() ? { openKind: r.openKind === 'screen' ? 'screen' : 'report', openName: r.openName.trim(),
            ...(r.openTarget === 'popup' || r.openTarget === 'tab' ? { openTarget: r.openTarget } : {}),
            ...(r.openTarget === 'popup' && r.popupWidth ? { popupWidth: r.popupWidth } : {}),
            ...(r.openTarget === 'popup' && r.popupHeight ? { popupHeight: r.popupHeight } : {}) } : {}),
          ...(containers.find(c => c.name === r.detail)?.kind === 'iframe' && (r.openTarget || 'container') === 'container'
            ? { ...(r.printNameCol ? { printNameCol: r.printNameCol } : r.printName?.trim() ? { printName: r.printName.trim() } : {}) } : {}),
          map: r.map.filter(m => m.target.trim() && m.source.trim()).map(m => ({ target: m.target.trim(), source: m.source.trim() })),
        })),
      }
      await savePage(app, { name: name.trim(), caption: caption.trim(), pagedata })
      toast.success('Page saved'); setLoadedName(name.trim()); await loadLists()
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Save failed')
    } finally { setSaving(false) }
  }

  // ── Export / Import (JSON file: one page, or a list of pages) ──
  const parsePD = (pd: any) => { if (pd && typeof pd === 'object') return pd; try { return pd ? JSON.parse(pd) : {} } catch { return {} } }
  const download = (data: any, file: string) => downloadPacked('CSSPAGE1', data, file)
  const exportPage = (p: PageRow) =>
    download({ type: 'css-page', version: 1, exportedAt: new Date().toISOString(), name: p.name, caption: p.caption, pagedata: parsePD(p.pagedata) }, `page_${p.name}.csspage`)
  const exportAll = () =>
    download({ type: 'css-pages', version: 1, exportedAt: new Date().toISOString(),
      pages: pages.map(p => ({ name: p.name, caption: p.caption, pagedata: parsePD(p.pagedata) })) }, `pages_all.csspage`)
  const importInput = useRef<HTMLInputElement>(null)
  const importPages = async (file: File) => {
    if (!app) return
    let json: any
    try { json = await unpackText(await file.text(), 'CSSPAGE1', 'page export (.csspage)') } catch (e: any) { toast.error(e?.message || 'Not a valid page export file'); return }
    const list: any[] = Array.isArray(json) ? json : Array.isArray(json?.pages) ? json.pages : [json]
    const items = list.filter(x => x && typeof x.name === 'string' && x.name.trim() && x.pagedata !== undefined)
    if (!items.length) { toast.error('No page found in the file (needs name + pagedata)'); return }
    const existing = new Set(pages.map(p => p.name.toLowerCase()))
    const clash = items.filter(x => existing.has(x.name.trim().toLowerCase())).map(x => x.name.trim())
    if (clash.length && !window.confirm(`These pages already exist and will be REPLACED:\n\n${clash.join(', ')}\n\nContinue?`)) return
    setSaving(true)
    let ok = 0
    try {
      for (const x of items) {
        await savePage(app, { name: x.name.trim().replace(/\s+/g, '_'), caption: String(x.caption ?? x.name).trim(), pagedata: parsePD(x.pagedata) })
        ok++
      }
      toast.success(`Imported ${ok} page${ok === 1 ? '' : 's'}`)
    } catch (e: any) {
      toast.error(`${e.response?.data?.message || 'Import failed'} (imported ${ok} of ${items.length})`)
    } finally { setSaving(false); await loadLists() }
  }

  const del = async () => {
    if (!app || !loadedName) return
    if (!window.confirm(`Delete page "${caption || loadedName}"? This removes it from the menu.`)) return
    setSaving(true)
    try {
      await deletePage(app, loadedName)
      toast.success('Page deleted')
      setEditing(false); setLoadedName(null)
      await loadLists()
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Delete failed')
    } finally { setSaving(false) }
  }

  return (
    <div style={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
      {/* list */}
      <div style={{ width: 230, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', background: '#fafafa' }}>
        <div style={{ padding: '12px 14px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#374151' }}>Pages</span>
          <span style={{ display: 'flex', gap: 4 }}>
            <button onClick={() => importInput.current?.click()} disabled={saving} title="Import page(s) from a .csspage file"
              style={{ background: '#fff', color: BLUE, border: `1px solid ${BLUE}`, borderRadius: 6, padding: '4px 7px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>⤒</button>
            <button onClick={exportAll} disabled={!pages.length} title="Export all pages to one .csspage file"
              style={{ background: '#fff', color: BLUE, border: `1px solid ${BLUE}`, borderRadius: 6, padding: '4px 7px', fontSize: 12, fontWeight: 600, cursor: pages.length ? 'pointer' : 'default', opacity: pages.length ? 1 : 0.5 }}>⤓</button>
            <button onClick={newPage} style={{ background: BLUE, color: '#fff', border: 'none', borderRadius: 6, padding: '5px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ New</button>
          </span>
          <input ref={importInput} type="file" accept=".csspage" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importPages(f) }} />
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {loading ? <div style={{ padding: 16, fontSize: 12, color: '#9ca3af' }}>Loading…</div>
            : pages.length === 0 ? <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>No pages yet</div>
            : pages.map(p => (
              <div key={p.id} onClick={() => openPage(p)} style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid #f0f0f0',
                background: loadedName === p.name && editing ? 'rgba(7,71,189,.06)' : 'transparent',
                borderLeft: loadedName === p.name && editing ? `3px solid ${BLUE}` : '3px solid transparent' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: '#111', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.caption || p.name}</div>
                    <div style={{ fontSize: 11, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace" }}>{p.name}</div>
                  </div>
                  <button onClick={e => { e.stopPropagation(); exportPage(p) }} title={`Export "${p.name}" to a .csspage file`}
                    style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 5, color: '#6b7280', fontSize: 12, padding: '2px 6px', cursor: 'pointer', flexShrink: 0 }}>⤓</button>
                </div>
              </div>
            ))}
        </div>
      </div>

      {/* editor */}
      {!editing ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 10, color: '#9ca3af' }}>
          <div style={{ fontSize: 30 }}>▦</div><div style={{ fontSize: 14 }}>Select a page or create a new one</div>
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '12px 18px', borderBottom: '1px solid #e5e7eb', background: '#fff', display: 'flex', gap: 12, alignItems: 'flex-end', flexShrink: 0 }}>
            <Field label="Name" w={170}><input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", opacity: loadedName ? 0.6 : 1 }} value={name} disabled={!!loadedName} placeholder="pagename" onChange={e => setName(e.target.value.replace(/\s+/g, '_'))} /></Field>
            <Field label="Caption" w={220}><input style={inp} value={caption} placeholder="Page caption" onChange={e => setCaption(e.target.value)} /></Field>
            <div style={{ flex: 1 }} />
            {loadedName && pages.some(p => p.name === loadedName) && (
              <button onClick={() => { const p = pages.find(x => x.name === loadedName); if (p) exportPage(p) }} title="Export the saved page to a .csspage file"
                style={{ background: '#fff', color: BLUE, border: `1px solid ${BLUE}`, borderRadius: 6, padding: '8px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                ⤓ Export
              </button>
            )}
            {loadedName && (
              <button onClick={del} disabled={saving}
                style={{ background: '#fff', color: RED, border: `1px solid ${RED}`, borderRadius: 6, padding: '8px 16px', fontSize: 13, fontWeight: 600, cursor: saving ? 'wait' : 'pointer' }}>
                Delete
              </button>
            )}
            <button onClick={save} disabled={saving} style={{ background: BLUE, color: '#fff', border: 'none', borderRadius: 6, padding: '8px 18px', fontSize: 13, fontWeight: 600, cursor: saving ? 'wait' : 'pointer' }}>{saving ? 'Saving…' : 'Save Page'}</button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', background: '#f9fafb' }}>
            <Section title="Layout & Style">
              <Field label="Page Layout">
                <select style={{ ...sel, width: 220 }} value={layout} onChange={e => setLayout(e.target.value as Layout)}>
                  <option value="custom">Custom (CSS grid)</option>
                  <option value="tab">Tab</option>
                  <option value="row">Row (stacked)</option>
                  <option value="column">Column (side by side)</option>
                </select>
              </Field>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '12px 0 4px' }}>
                <label style={lbl}>Page Style</label>
                <div style={{ fontSize: 10.5, color: '#9ca3af' }}>
                  JSON object · e.g. <code style={{ fontFamily: "'JetBrains Mono', monospace" }}>{`{ "gridTemplateColumns": "1fr 2fr" }`}</code>
                  {layout === 'custom' && <> · place a container with <code style={{ fontFamily: "'JetBrains Mono', monospace" }}>grid-area: containerName</code></>}
                </div>
              </div>
              <div style={{ height: 220, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>
                <MonacoEditor
                  height="100%" language="json" theme="vs"
                  value={style}
                  onChange={v => setStyle(v ?? '')}
                  options={{
                    fontSize: 13, fontFamily: "'JetBrains Mono', monospace", lineNumbers: 'on',
                    minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on',
                    tabSize: 2, automaticLayout: true, padding: { top: 10, bottom: 10 },
                    scrollbar: { verticalScrollbarSize: 6 }, fixedOverflowWidgets: true, formatOnPaste: true,
                  }}
                />
              </div>
            </Section>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: '#374151' }}>Containers ({containers.length})</span>
              <div style={{ flex: 1 }} />
              <span style={{ fontSize: 11, color: GREY }}>Add:</span>
              <button onClick={() => addContainer('screen')} style={{ background: '#fff', color: BLUE, border: `1px solid ${BLUE}`, borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ Screen</button>
              <button onClick={() => addContainer('report')} style={{ background: '#fff', color: RED, border: `1px solid ${RED}`, borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ Report</button>
              <button onClick={() => addContainer('plain')} style={{ background: '#fff', color: GREY, border: `1px solid ${GREY}`, borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ Plain</button>
              <button onClick={() => addContainer('html')} style={{ background: '#fff', color: '#f030f3', border: '1px solid #f030f3', borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ HTML</button>
              <button onClick={() => addContainer('iframe')} title="Shows a screen record's print (PDF) when a relation fires — or a fixed URL" style={{ background: '#fff', color: '#0e7490', border: '1px solid #0e7490', borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ iFrame</button>
            </div>

            {containers.map((c, ci) => (
              <div key={c.id} style={{ border: '1px solid #d1d5db', borderRadius: 8, marginBottom: 14, background: '#fff' }}>
                <div style={{ padding: '10px 12px', borderBottom: '1px solid #eef0f3', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <span style={{ alignSelf: 'center', flexShrink: 0, fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: kindColor(c.kind), background: `${kindColor(c.kind)}14`, borderRadius: 4, padding: '4px 8px' }}>{c.kind}</span>
                  <Field label="Container name" w={140}><input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }} value={c.name} onChange={e => updContainer(c.id, { name: e.target.value.replace(/\s+/g, '_') })} /></Field>
                  <Field label="Width" w={70}><input style={inp} value={c.width} onChange={e => updContainer(c.id, { width: e.target.value })} /></Field>
                  <Field label="Height" w={70}><input style={inp} value={c.height} placeholder="auto" onChange={e => updContainer(c.id, { height: e.target.value })} /></Field>
                  <Field label="Position" w={100}><select style={sel} value={c.position} onChange={e => updContainer(c.id, { position: e.target.value })}><option value="static">static</option><option value="relative">relative</option><option value="absolute">absolute</option></select></Field>
                  <Field label="Justify" w={115}><select style={sel} value={c.justify} onChange={e => updContainer(c.id, { justify: e.target.value })}>{['flex-start','center','flex-end','space-between','space-around'].map(v => <option key={v} value={v}>{v}</option>)}</select></Field>
                  <Field label="Align" w={100}><select style={sel} value={c.align} onChange={e => updContainer(c.id, { align: e.target.value })}>{['stretch','flex-start','center','flex-end'].map(v => <option key={v} value={v}>{v}</option>)}</select></Field>
                  <div style={{ flex: 1 }} />
                  <button onClick={() => moveContainer(ci, -1)} disabled={ci === 0} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}>▲</button>
                  <button onClick={() => moveContainer(ci, 1)} disabled={ci === containers.length - 1} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af' }}>▼</button>
                  <button onClick={() => delContainer(c.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: RED, fontWeight: 700 }}>✕</button>
                </div>

                <div style={{ padding: '10px 12px' }}>
                  <Field label="Container CSS (declarations, e.g. border:1px solid #ddd; border-radius:8px)">
                    <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }} value={c.css} onChange={e => updContainer(c.id, { css: e.target.value })} placeholder="border:1px solid #e5e7eb; border-radius:8px" />
                  </Field>

                  {/* kind-specific body */}
                  {c.kind === 'screen' && (
                    <div style={{ marginTop: 10 }}>
                      <Field label="Screen">
                        <select style={sel} value={c.screen} onChange={e => updContainer(c.id, { screen: e.target.value })}>
                          <option value="">— select screen —</option>
                          {forms.map(f => <option key={f.tscid} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                        </select>
                      </Field>
                    </div>
                  )}
                  {c.kind === 'report' && (
                    <div style={{ marginTop: 10 }}>
                      <Field label="Report">
                        <select style={sel} value={c.report} onChange={e => updContainer(c.id, { report: e.target.value })}>
                          <option value="">— select report —</option>
                          {reports.map(r => <option key={r.iviewid} value={r.rname}>{r.rcaption || r.rname} ({r.rname})</option>)}
                        </select>
                      </Field>
                    </div>
                  )}
                  {c.kind === 'html' && (
                    <div style={{ marginTop: 10 }}>
                      <label style={lbl}>HTML / JavaScript Content</label>
                      <div style={{ border: '1px solid #d1d5db', borderRadius: 6, overflow: 'hidden', height: 300 }}>
                        <MonacoEditor
                          height="300px"
                          language="html"
                          theme="vs"
                          value={c.htmlContent || ''}
                          onChange={v => updContainer(c.id, { htmlContent: v ?? '' })}
                          options={{ fontSize: 12, fontFamily: "'JetBrains Mono', monospace", minimap: { enabled: false }, wordWrap: 'on', scrollBeyondLastLine: false, lineNumbers: 'on', padding: { top: 8 }, automaticLayout: true }}
                        />
                      </div>
                      <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>Full HTML pages (with &lt;script&gt;) render in an iframe. Plain HTML snippets render inline.</div>
                    </div>
                  )}
                  {c.kind === 'iframe' && (
                    <div style={{ marginTop: 10 }}>
                      <Field label="URL (optional — shown until a relation fills it)">
                        <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }} value={c.url || ''} placeholder="https://… (blank = empty until a row is clicked)" onChange={e => updContainer(c.id, { url: e.target.value })} />
                      </Field>
                      <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
                        Print PDF: add a Relation with this container as <b>Detail</b>, pick the screen (or 🔀 Dynamic — screen name from a column),
                        and in Map give either the record id (<b>recid</b> ← id column) or the print's SQL parameters (e.g. <b>iono</b> ← ciono, <b>styleno</b> ← cstyleno — for a Visual print whose data all comes from its SQL). The print is shown here as a PDF (print / download from the viewer).
                      </div>
                    </div>
                  )}
                  {c.kind === 'plain' && (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 0 8px' }}>
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: '#374151' }}>Components ({c.components.length})</span>
                        <div style={{ flex: 1 }} />
                        <select defaultValue="" style={{ ...sel, width: 160 }} onChange={e => { if (e.target.value) { addComp(c.id, e.target.value as CompType); e.target.value = '' } }}>
                          <option value="">+ Add component…</option>
                          <option value="button">Button</option><option value="text">Text</option>
                          <option value="image">Image</option><option value="input">Input</option>
                          <option value="select">Select (dropdown)</option>
                          <option value="row">Row (group)</option>
                        </select>
                      </div>
                      {c.components.length === 0 && <div style={{ padding: 14, textAlign: 'center', fontSize: 12, color: '#9ca3af', border: '1px dashed #e5e7eb', borderRadius: 6 }}>No components yet</div>}
                      {c.components.map(m => m.type === 'row' ? (
                        <div key={m.id} style={{ border: '1px dashed #c7cdd6', borderRadius: 6, padding: '8px 10px', marginBottom: 6, background: '#faf9ff' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                            <span style={{ flexShrink: 0, width: 56, textAlign: 'center', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: compColor('row'), background: `${compColor('row')}14`, borderRadius: 4, padding: '3px 6px' }}>row</span>
                            <input style={{ ...inp, width: 110, fontFamily: "'JetBrains Mono', monospace" }} value={m.name} placeholder="name" onChange={e => updComp(c.id, m.id, { name: e.target.value.replace(/\s+/g, '_') })} />
                            <input style={{ ...inp, width: 180, fontFamily: "'JetBrains Mono', monospace" }} value={m.css} placeholder="row css: gap:8px; align-items:center" onChange={e => updComp(c.id, m.id, { css: e.target.value })} />
                            <div style={{ flex: 1 }} />
                            <select defaultValue="" style={{ ...sel, width: 140 }} onChange={e => { if (e.target.value) { addComp(c.id, e.target.value as CompType, m.id); e.target.value = '' } }}>
                              <option value="">+ Add to row…</option>
                              <option value="button">Button</option><option value="text">Text</option>
                              <option value="image">Image</option><option value="input">Input</option>
                              <option value="select">Select (dropdown)</option>
                            </select>
                            <button onClick={() => delComp(c.id, m.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: RED, fontWeight: 700 }}>✕</button>
                          </div>
                          {(m.children || []).length === 0
                            ? <div style={{ padding: '8px 14px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>empty row — add components above</div>
                            : (
                              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                <thead>
                                  <tr style={{ background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
                                    <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', width: 70 }}>Type</th>
                                    <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', width: 110 }}>Name</th>
                                    <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280' }}>Properties</th>
                                    <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 600, color: '#6b7280', width: 130 }}>CSS</th>
                                    <th style={{ padding: '4px 8px', textAlign: 'center', fontWeight: 600, color: '#6b7280', width: 120, whiteSpace: 'nowrap' }}>Actions</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {(m.children || []).map((ch, chIdx) => (
                                    <tr key={ch.id} style={{ borderBottom: '1px solid #f0f0f0', background: chIdx % 2 === 0 ? '#fff' : '#fafafa' }}>
                                      {/* Type badge */}
                                      <td style={{ padding: '5px 8px' }}>
                                        <span style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: compColor(ch.type), background: `${compColor(ch.type)}14`, borderRadius: 4, padding: '2px 6px' }}>{ch.type}</span>
                                      </td>
                                      {/* Name */}
                                      <td style={{ padding: '5px 8px' }}>
                                        <input style={{ ...inp, width: '100%', fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                                          value={ch.name} placeholder="name"
                                          onChange={e => updComp(c.id, ch.id, { name: e.target.value.replace(/\s+/g, '_') }, m.id)} />
                                      </td>
                                      {/* Properties — type-specific */}
                                      <td style={{ padding: '5px 8px', width: ch.type === 'button' ? 200 : undefined }}>
                                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap' }}>
                                          {ch.type === 'button' && (
                                            <input style={{ ...inp, width: 150 }} value={ch.label ?? ''} placeholder="Label"
                                              onChange={e => updComp(c.id, ch.id, { label: e.target.value }, m.id)} />
                                          )}
                                          {ch.type === 'text' && (
                                            <input style={{ ...inp, flex: 1 }} value={ch.value ?? ''} placeholder="Text"
                                              onChange={e => updComp(c.id, ch.id, { value: e.target.value }, m.id)} />
                                          )}
                                          {ch.type === 'image' && (
                                            <input style={{ ...inp, flex: 1 }} value={ch.src ?? ''} placeholder="Image URL"
                                              onChange={e => updComp(c.id, ch.id, { src: e.target.value }, m.id)} />
                                          )}
                                          {ch.type === 'input' && <>
                                            <select style={{ ...sel, width: 90 }} value={ch.inputType ?? 'text'}
                                              onChange={e => updComp(c.id, ch.id, { inputType: e.target.value }, m.id)}>
                                              {['text','number','date','email','password'].map(v => <option key={v} value={v}>{v}</option>)}
                                            </select>
                                            <input style={{ ...inp, flex: 1 }} value={ch.placeholder ?? ''} placeholder="Placeholder"
                                              onChange={e => updComp(c.id, ch.id, { placeholder: e.target.value }, m.id)} />
                                            <input style={{ ...inp, width: 110 }} value={ch.defaultValue ?? ''} placeholder="Default"
                                              onChange={e => updComp(c.id, ch.id, { defaultValue: e.target.value }, m.id)} />
                                          </>}
                                          {ch.type === 'select' && <>
                                            <input style={{ ...inp, width: 120 }} value={ch.placeholder ?? ''} placeholder="Placeholder"
                                              onChange={e => updComp(c.id, ch.id, { placeholder: e.target.value }, m.id)} />
                                            <input style={{ ...inp, flex: 1, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }} value={ch.sql ?? ''} placeholder="SQL"
                                              onChange={e => updComp(c.id, ch.id, { sql: e.target.value }, m.id)} />
                                            <input style={{ ...inp, width: 120, fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }} value={ch.defaultValue ?? ''} placeholder="Default: {var}"
                                              onChange={e => updComp(c.id, ch.id, { defaultValue: e.target.value }, m.id)} />
                                          </>}
                                        </div>
                                      </td>
                                      {/* CSS */}
                                      <td style={{ padding: '5px 8px' }}>
                                        <input style={{ ...inp, width: '100%', fontFamily: "'JetBrains Mono', monospace", fontSize: 11 }}
                                          value={ch.css ?? ''} placeholder="css"
                                          onChange={e => updComp(c.id, ch.id, { css: e.target.value }, m.id)} />
                                      </td>
                                      {/* Actions: move + action editor + delete */}
                                      <td style={{ padding: '5px 8px' }}>
                                        <div style={{ display: 'flex', gap: 4, alignItems: 'center', justifyContent: 'center', whiteSpace: 'nowrap', flexWrap: 'nowrap' }}>
                                          <button onClick={() => moveComp(c.id, ch.id, -1, m.id)} title="Move up"
                                            style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', color: '#6b7280', fontSize: 11, padding: '2px 5px', lineHeight: 1 }}>↑</button>
                                          <button onClick={() => moveComp(c.id, ch.id, 1, m.id)} title="Move down"
                                            style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: 4, cursor: 'pointer', color: '#6b7280', fontSize: 11, padding: '2px 5px', lineHeight: 1 }}>↓</button>
                                          {ch.type === 'button' && (
                                            <button onClick={() => setOpenAction(openAction === ch.id ? null : ch.id)}
                                              title="Action script"
                                              style={{ background: ch.action?.trim() ? `${BLUE}14` : 'none', border: `1px solid ${ch.action?.trim() ? BLUE : '#e5e7eb'}`, color: ch.action?.trim() ? BLUE : GREY, borderRadius: 4, padding: '2px 6px', fontSize: 10.5, fontWeight: 600, cursor: 'pointer' }}>
                                              {'{ }'}{ch.action?.trim() ? ' •' : ''}
                                            </button>
                                          )}
                                          <button onClick={() => { if (openAction === ch.id) setOpenAction(null); delComp(c.id, ch.id, m.id) }}
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 13 }}
                                            onMouseEnter={e => (e.currentTarget.style.color = RED)}
                                            onMouseLeave={e => (e.currentTarget.style.color = '#d1d5db')}>✕</button>
                                        </div>
                                        {/* Action modal */}
                                        {ch.type === 'button' && openAction === ch.id && (
                                          <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.35)' }}
                                            onClick={e => { if (e.target === e.currentTarget) setOpenAction(null) }}>
                                            <div style={{ background: '#fff', borderRadius: 10, boxShadow: '0 8px 40px rgba(0,0,0,0.18)', width: 700, maxWidth: '95vw', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #eef0f3', background: '#f9fafb' }}>
                                                <div>
                                                  <span style={{ fontSize: 13, fontWeight: 700, color: '#111827' }}>Button Action — </span>
                                                  <span style={{ fontSize: 12, fontWeight: 600, color: BLUE, fontFamily: "'JetBrains Mono', monospace" }}>{ch.name}</span>
                                                  <span style={{ fontSize: 11, color: '#9ca3af', marginLeft: 8 }}>runs on click</span>
                                                </div>
                                                <button onClick={() => setOpenAction(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: '#9ca3af' }}>✕</button>
                                              </div>
                                              <div style={{ padding: '6px 16px', background: '#f0f9ff', borderBottom: '1px solid #e0f2fe', fontSize: 10, color: '#0369a1', lineHeight: 1.6 }}>
                                                <strong>Helpers:</strong> openScreen · openReport · openIn(container,name,params,'report'|'screen') · openInReport · openInScreen · navigate · popUp · printPdf(screen,recid | {'{'}iono, styleno{'}'},print,'popup'|'full'|container|'tab') · downloadPdf · row('report1').iono · values('screen1') · api · setVar · getVar · svc · toast · alert
                                              </div>
                                              <div style={{ height: 320 }}>
                                                <MonacoEditor height="100%" language="javascript" theme="vs"
                                                  value={ch.action || ''}
                                                  beforeMount={registerPageActionCompletions}
                                                  onChange={v => updComp(c.id, ch.id, { action: v ?? '' }, m.id)}
                                                  options={{ fontSize: 13, fontFamily: "'JetBrains Mono', monospace", lineNumbers: 'on', minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on', tabSize: 2, automaticLayout: true, padding: { top: 8, bottom: 8 }, scrollbar: { verticalScrollbarSize: 6 }, fixedOverflowWidgets: true }}
                                                />
                                              </div>
                                              <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '10px 16px', borderTop: '1px solid #eef0f3', background: '#f9fafb' }}>
                                                <button onClick={() => setOpenAction(null)}
                                                  style={{ padding: '6px 20px', borderRadius: 6, border: 'none', background: BLUE, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Done</button>
                                              </div>
                                            </div>
                                          </div>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                        </div>
                      ) : compEditor(c.id, m))}
                    </>
                  )}
                </div>
              </div>
            ))}

            {/* ── Relations (container → container) ── */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '18px 0 10px' }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: '#374151' }}>Relations ({relations.length})</span>
              <span style={{ fontSize: 11, color: GREY }}>master → detail; detail refreshes with mapped params</span>
              <div style={{ flex: 1 }} />
              <button onClick={addRelation} style={{ background: '#fff', color: BLUE, border: `1px solid ${BLUE}`, borderRadius: 6, padding: '5px 11px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>+ Add Relation</button>
            </div>

            {relations.map(r => {
              const masterC = containers.find(c => c.name === r.master)
              const detailC = containers.find(c => c.name === r.detail)
              const masterCols = masterC?.kind === 'report' && masterC.report ? (reportCols[masterC.report.trim()] || []) : []
              const dlId = `dl_${r.id}`
              const isFrame = (r.openTarget || 'container') === 'container' && detailC?.kind === 'iframe'
              return (
              <div key={r.id} style={{ border: '1px solid #d1d5db', borderRadius: 8, marginBottom: 14, background: '#fff' }}>
                <div style={{ padding: '10px 12px', borderBottom: '1px solid #eef0f3', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <Field label="Relation name" w={150}><input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }} value={r.name} onChange={e => updRelation(r.id, { name: e.target.value.replace(/\s+/g, '_') })} /></Field>
                  <Field label="Master container" w={190}>
                    <select style={sel} value={r.master} onChange={e => updRelation(r.id, { master: e.target.value })}>
                      <option value="">— select —</option>
                      {containers.map(c => <option key={c.id} value={c.name}>{c.name} ({c.kind})</option>)}
                    </select>
                  </Field>
                  {masterC?.kind === 'report' && (
                    <Field label="Related To (column)" w={190}>
                      {masterCols.length > 0 ? (
                        // pick from the master report's columns (no typos: the value must be the column NAME)
                        <select style={sel} value={r.relateTo || ''} onChange={e => updRelation(r.id, { relateTo: e.target.value })}
                          title="Click on this column fires the relation (values stacked in it count too); blank = any row click">
                          <option value="">— any row click —</option>
                          {r.relateTo && !masterCols.some(c => c.cname === r.relateTo) && <option value={r.relateTo}>{r.relateTo} (not a column)</option>}
                          {masterCols.map(c => <option key={c.cname} value={c.cname}>{c.stackedIn ? '  ↳ ' : ''}{c.caption && c.caption !== c.cname ? `${c.caption} (${c.cname})` : c.cname}{c.stackedIn ? ` — stacked in ${masterCols.find(x => x.cname === c.stackedIn)?.caption || c.stackedIn}` : ''}</option>)}
                        </select>
                      ) : (
                        <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }}
                          value={r.relateTo} placeholder="blank = any row click"
                          onChange={e => updRelation(r.id, { relateTo: e.target.value })} />
                      )}
                    </Field>
                  )}
                  <Field label="Open as" w={130}>
                    <select style={sel} value={r.openTarget || 'container'} onChange={e => updRelation(r.id, { openTarget: e.target.value as any })}
                      title="Container = inside a container of this page · Popup = a popup window · Tab = a new tab">
                      <option value="container">Container</option>
                      <option value="popup">Popup</option>
                      <option value="tab">New Tab</option>
                    </select>
                  </Field>
                  {(r.openTarget || 'container') === 'container' && (
                  <Field label="Detail container" w={190}>
                    <select style={sel} value={r.detail} onChange={e => updRelation(r.id, { detail: e.target.value })}>
                      <option value="">— select —</option>
                      {containers.map(c => <option key={c.id} value={c.name}>{c.name} ({c.kind})</option>)}
                    </select>
                  </Field>
                  )}
                  {((r.openTarget || 'container') !== 'container' || detailC) && (
                    <Field label={isFrame ? 'Print of screen' : (r.openTarget || 'container') === 'container' ? 'Open in detail' : 'Report / Screen'} w={230}>
                      <select style={sel} value={r.openDynamic ? '__dyn' : r.openName ? `${r.openKind === 'screen' ? 'screen' : 'report'}:${r.openName}` : ''}
                        title="Each relation can open its own report / screen — or take the name from a column of the clicked row"
                        onChange={e => { const v = e.target.value
                          if (v === '__dyn') { updRelation(r.id, { openDynamic: true, openName: '', ...(isFrame ? { openKind: 'screen', openKindCol: '' } : {}) }); return }
                          if (!v) { updRelation(r.id, { openName: '', openDynamic: false }); return }
                          const [k, ...n] = v.split(':'); updRelation(r.id, { openKind: k === 'screen' ? 'screen' : 'report', openName: n.join(':'), openDynamic: false }) }}>
                        <option value="">{(r.openTarget || 'container') === 'container' && (detailC?.kind === 'report' || detailC?.kind === 'screen') ? '— the container’s own —' : '— select —'}</option>
                        {masterCols.length > 0 && <option value="__dyn">🔀 Dynamic — {isFrame ? 'screen' : 'name'} from a column</option>}
                        {!isFrame && <optgroup label="Reports">{reports.map(rp => <option key={`r${rp.iviewid}`} value={`report:${rp.rname}`}>{rp.rcaption || rp.rname} ({rp.rname})</option>)}</optgroup>}
                        <optgroup label="Screens">{forms.map(f => <option key={`s${f.tscid}`} value={`screen:${f.name}`}>{f.caption || f.name} ({f.name})</option>)}</optgroup>
                      </select>
                    </Field>
                  )}
                  {r.openDynamic && ((r.openTarget || 'container') !== 'container' || detailC) && (<>
                    <Field label={isFrame ? 'Screen name column' : 'Name column'} w={180}>
                      <select style={sel} value={r.openNameCol || ''} onChange={e => updRelation(r.id, { openNameCol: e.target.value })}
                        title="Column of the clicked row that holds the report / screen NAME">
                        <option value="">— select —</option>
                        {masterCols.map(c => <option key={c.cname} value={c.cname}>{c.caption && c.caption !== c.cname ? `${c.caption} (${c.cname})` : c.cname}</option>)}
                      </select>
                    </Field>
                    {!isFrame && <Field label="Type" w={170}>
                      <select style={sel} value={r.openKindCol ? `col:${r.openKindCol}` : (r.openKind === 'screen' ? 'screen' : 'report')}
                        title="Report / Screen — or a column whose value says which (report / screen)"
                        onChange={e => { const v = e.target.value
                          if (v.startsWith('col:')) updRelation(r.id, { openKindCol: v.slice(4) })
                          else updRelation(r.id, { openKind: v === 'screen' ? 'screen' : 'report', openKindCol: '' }) }}>
                        <option value="report">Report</option>
                        <option value="screen">Screen</option>
                        <optgroup label="From column">{masterCols.map(c => <option key={c.cname} value={`col:${c.cname}`}>{c.caption && c.caption !== c.cname ? `${c.caption} (${c.cname})` : c.cname}</option>)}</optgroup>
                      </select>
                    </Field>}
                  </>)}
                  {isFrame && (<>
                    <Field label="Print" w={200}>
                      <select style={sel} value={r.printNameCol ? `col:${r.printNameCol}` : r.printName ? '__name' : ''}
                        title="Which print of the screen — its first print, a print name, or a column holding the print name"
                        onChange={e => { const v = e.target.value
                          if (v.startsWith('col:')) updRelation(r.id, { printNameCol: v.slice(4), printName: '' })
                          else if (v === '__name') updRelation(r.id, { printNameCol: '', printName: r.printName || 'print1' })
                          else updRelation(r.id, { printNameCol: '', printName: '' }) }}>
                        <option value="">First print of the screen</option>
                        <option value="__name">Print name…</option>
                        {masterCols.length > 0 && <optgroup label="From column">{masterCols.map(c => <option key={c.cname} value={`col:${c.cname}`}>{c.caption && c.caption !== c.cname ? `${c.caption} (${c.cname})` : c.cname}</option>)}</optgroup>}
                      </select>
                    </Field>
                    {!r.printNameCol && !!r.printName && (
                      <Field label="Print name" w={170}>
                        <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace" }} value={r.printName} placeholder="design name / caption or .frx"
                          onChange={e => updRelation(r.id, { printName: e.target.value })} />
                      </Field>
                    )}
                  </>)}
                  {r.openTarget === 'popup' && (<>
                    <Field label="Popup width" w={95}><input style={inp} type="number" value={r.popupWidth ?? ''} placeholder="auto" onChange={e => updRelation(r.id, { popupWidth: Number(e.target.value) || undefined })} /></Field>
                    <Field label="Popup height" w={95}><input style={inp} type="number" value={r.popupHeight ?? ''} placeholder="auto" onChange={e => updRelation(r.id, { popupHeight: Number(e.target.value) || undefined })} /></Field>
                  </>)}
                  {!isFrame && (r.openDynamic ? (r.openKind === 'screen' || !!r.openKindCol) : r.openName ? r.openKind === 'screen' : detailC?.kind === 'screen') && (
                    <Field label="Mode" w={110}>
                      <select style={sel} value={r.detailMode} onChange={e => updRelation(r.id, { detailMode: e.target.value as 'load' | 'new' })}>
                        <option value="load">Load</option>
                        <option value="new">New</option>
                      </select>
                    </Field>
                  )}
                  <Toggle on={r.autoRefresh} onChange={v => updRelation(r.id, { autoRefresh: v })} label="Auto refresh" />
                  <div style={{ flex: 1 }} />
                  <button onClick={() => delRelation(r.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: RED, fontWeight: 700, paddingBottom: 6 }}>✕</button>
                </div>

                <div style={{ padding: '10px 12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#374151' }}>Map</span>
                    <span style={{ fontSize: 10.5, color: GREY }}>Target = detail field/param · Source = {masterCols.length ? 'master report column' : 'master column or :param'}</span>
                    <div style={{ flex: 1 }} />
                    <button onClick={() => addMap(r.id)} style={{ background: 'none', border: `1px solid ${BLUE}`, color: BLUE, borderRadius: 6, padding: '3px 9px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>+ Add row</button>
                  </div>
                  {masterCols.length > 0 && <datalist id={dlId}>{masterCols.map(c => <option key={c.cname} value={c.cname}>{c.caption}{c.stackedIn ? ` (stacked in ${c.stackedIn})` : ''}</option>)}</datalist>}
                  <div style={{ display: 'flex', gap: 8, padding: '0 28px 4px 0' }}>
                    <div style={{ flex: 1, fontSize: 10.5, fontWeight: 600, color: GREY }}>Target</div>
                    <div style={{ flex: 1, fontSize: 10.5, fontWeight: 600, color: GREY }}>Source</div>
                  </div>
                  {r.map.map(m => (
                    <div key={m.id} style={{ display: 'flex', gap: 8, marginBottom: 5, alignItems: 'center' }}>
                      <input style={{ ...inp, flex: 1, fontFamily: "'JetBrains Mono', monospace" }} value={m.target} placeholder="VOCTYPE" onChange={e => updMap(r.id, m.id, { target: e.target.value })} />
                      <span style={{ color: GREY }}>←</span>
                      <input list={masterCols.length ? dlId : undefined} style={{ ...inp, flex: 1, fontFamily: "'JetBrains Mono', monospace" }} value={m.source} placeholder={masterCols.length ? 'pick a column…' : ':vtype'} onChange={e => updMap(r.id, m.id, { source: e.target.value })} />
                      <button onClick={() => delMap(r.id, m.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 13, width: 20 }} onMouseEnter={e => (e.currentTarget.style.color = RED)} onMouseLeave={e => (e.currentTarget.style.color = '#d1d5db')}>✕</button>
                    </div>
                  ))}
                </div>
              </div>
              )
            })}

            <div style={{ fontSize: 11, color: '#9ca3af' }}>Saved to the menu (csspages) — opens in css-app as <code>{name || 'pagename'}</code>.</div>
          </div>
        </div>
      )}
    </div>
  )
}