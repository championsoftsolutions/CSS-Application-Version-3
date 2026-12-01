// ── DataContainerLayout.tsx ───────────────────────────────────────────────────
// Mirrors Oracle DataContainerDefaultView1:
//   - CSS grid with gridTemplateAreas from document names
//   - header dc → top, grids → fill remaining height
//   - header-tabbed / header-tabbed-footer layouts also supported
//   - dcProps.tabs → named tab groups occupying a grid area (e.g. tab1)

import { useState, useEffect, useMemo, useRef } from 'react'
import { resolveThemeStyles } from './themeTokens'
import { IDocument } from '../service/FormService'
import { useFormState } from '../service/FormContext'
import { appService } from '../../services/AppService'
import HeaderDocumentView from './HeaderDocumentView'
import GridDocumentView from './GridDocumentView'

/** A DC's designer styles, minus the VISUAL ones. The header/grid view applies the visual
 *  part (border, background, radius, shadow, padding) to its own card, so the wrapper
 *  repeating them drew everything twice — e.g. two 3px left accents side by side. */
const VISUAL_KEY = /^(border|background|boxShadow|padding|outline)/
function layoutStyles(styles: any): React.CSSProperties {
  const s: any = resolveThemeStyles(styles) ?? {}
  return Object.fromEntries(Object.entries(s).filter(([k]) => !VISUAL_KEY.test(k))) as React.CSSProperties
}


export default function DataContainerLayout() {
  const svc  = useFormState()
  const docs = svc.schema.documents

  const [winWidth, setWinWidth] = useState(window.innerWidth)
  useEffect(() => {
    const h = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  // Pick layout based on screen width
  const layout = winWidth <= 900
    ? (svc.schema.mobileLayout ?? svc.schema.layout ?? 'default')
    : winWidth <= 1200
      ? (svc.schema.tabletLayout ?? svc.schema.layout ?? 'default')
      : (svc.schema.layout ?? 'default')

  switch (layout?.toLowerCase()) {
    case 'tabbed':
      return <TabbedView docs={docs} />
    case 'header-tabbed-footer':
      return <HeaderTabbedFooterView docs={docs} />
    // Legacy aliases
    case 'header-tabbed':
      return <TabbedView docs={docs} />
    default:
      return <DefaultView docs={docs} />
  }
}

// ── Default: renders all non-popgrid docs; supports gridTemplateAreas + dcProps layout ──
function DefaultView({ docs }: { docs: IDocument[] }) {
  const svc     = useFormState()
  const visible = docs.filter(d => !d.hidden && !(svc.dcOverrides?.[d.name]?.hidden))
  const nonGrids  = visible.filter(d => !d.asGrid)
  const grids     = visible.filter(d => d.asGrid && !d.asPopGrid)
  const headerDoc = nonGrids[0]
  const footerDocs = nonGrids.slice(1)

  const outerRef = useRef<HTMLDivElement>(null)

  // Responsive styles — re-evaluate on resize
  const [winWidth, setWinWidth] = useState(window.innerWidth)
  useEffect(() => {
    const h = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  // Resolve responsive styles: pick desktop/mobile/tablet branch
  const rawStyles = (svc.schema as any)._rawStyles
  const formStyles = useMemo(() => {
    if (!rawStyles) return svc.schema.styles ?? {}
    try {
      const parsed = typeof rawStyles === 'string' ? JSON.parse(rawStyles) : rawStyles
      if (!parsed) return svc.schema.styles ?? {}
      if ('desktop' in parsed || 'mobile' in parsed || 'tablet' in parsed) {
        const branch = winWidth <= 900
          ? (parsed.mobile ?? parsed.desktop ?? parsed)
          : winWidth <= 1200
            ? (parsed.tablet ?? parsed.desktop ?? parsed)
            : (parsed.desktop ?? parsed)
        // flatten branch
        const flat: Record<string, any> = {}
        for (const [k, v] of Object.entries(branch ?? {})) {
          if (k === 'dcProps') { flat[k] = v; continue }
          if (typeof v !== 'object' || Array.isArray(v)) flat[k] = v
        }
        return flat
      }
      return svc.schema.styles ?? {}
    } catch { return svc.schema.styles ?? {} }
  }, [rawStyles, winWidth, svc.schema.styles])

  const isGridLayout = 'gridTemplateAreas' in formStyles || 'gridTemplateColumns' in formStyles

  // DOM order is the keyboard Tab order. gridArea only moves a DC on screen, so the DCs are put in
  // the DOM in the designer's reading order of gridTemplateAreas (row by row, left to right). A
  // mobile/tablet branch without its own areas stacks the DCs in the desktop reading order.
  // DCs not named in the areas keep their old relative order, after the named ones.
  const areaRank = useMemo<Map<string, number>>(() => {
    const rank = new Map<string, number>()
    let parsed: any = rawStyles
    try { if (typeof parsed === 'string') parsed = JSON.parse(parsed) } catch { parsed = null }
    const areas = String((formStyles as any).gridTemplateAreas ?? parsed?.desktop?.gridTemplateAreas ?? parsed?.gridTemplateAreas ?? '')
    for (const n of areas.replace(/["']/g, ' ').split(/\s+/)) if (n && n !== '.' && !rank.has(n)) rank.set(n, rank.size)
    return rank
  }, [rawStyles, formStyles])
  const inReadingOrder = (items: { name: string; node: React.ReactNode }[]) =>
    (areaRank.size ? [...items].sort((a, b) => (areaRank.get(a.name) ?? 1e9) - (areaRank.get(b.name) ?? 1e9)) : items)
      .map(i => i.node)

  // ── dcProps: build tab-group membership set ─────────────────────────────────
  // dcProps shape: { tabs: ['tab1'], tab1: ['dc2','dc4','dc7','dc5'], ... }
  const dcProps = (formStyles as any)?.dcProps as
    | { tabs: string[]; [tabName: string]: string[] | string }
    | undefined

  // Set of all dc names that belong to any tab group
  const tabDocNames = useMemo<Set<string>>(() => {
    if (!dcProps?.tabs?.length) return new Set()
    return new Set(
      dcProps.tabs.flatMap((tab: string) =>
        Array.isArray(dcProps[tab]) ? (dcProps[tab] as string[]) : []
      )
    )
  }, [dcProps])

  if (isGridLayout) {
    // Grids NOT in any tab group → render at their own gridArea
    const standaloneGrids = grids.filter(dc => !tabDocNames.has(dc.name))
    // a non-grid (form) DC can be a tab too — then it has no area of its own; the first one
    // left outside the tab groups is the header
    const freeNonGrids = nonGrids.filter(d => !tabDocNames.has(d.name))
    const gHeaderDoc = freeNonGrids[0]
    const gFooterDocs = freeNonGrids.slice(1)

    const items: { name: string; node: React.ReactNode }[] = []

    // Header (non-grid) doc
    if (gHeaderDoc) items.push({ name: gHeaderDoc.name, node: (
      <div key={gHeaderDoc.name} style={{ gridArea: gHeaderDoc.name, overflow: 'auto', ...layoutStyles(gHeaderDoc.styles) }}>
        <HeaderDocumentView doc={gHeaderDoc} autoFocus />
      </div>
    ) })

    // dcProps tab groups — each tab group occupies its named grid area
    dcProps?.tabs?.forEach((tabName: string) => items.push({ name: tabName, node: (() => {
          const memberNames: string[] = Array.isArray(dcProps[tabName])
            ? (dcProps[tabName] as string[])
            : []
          // grid and non-grid (form) DCs; a pop grid opens from its button, so never a tab
          const tabDocs = memberNames
            .map(n => visible.find(dc => dc.name === n && !(dc.asGrid && dc.asPopGrid)))
            .filter((dc): dc is IDocument => !!dc)

          if (!tabDocs.length) return null
          // The designer height is the area's MINIMUM, not a lock: in a "1fr" row the
          // tab area has to take the height the row gives it, otherwise a taller window
          // (or full screen) leaves a gap under the grid while the header DC next to it
          // stretches. To cap the height instead, set maxHeight in the DC's own Styles.
          const minH = Math.max(...tabDocs.map(dc => dc.height && dc.height > 10 ? dc.height : 0))

          return (
            <div
              key={tabName}
              style={{
                gridArea: tabName,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                minHeight: minH > 0 ? minH : undefined,
              }}
            >
              <TabGroupView docs={tabDocs} />
            </div>
          )
        })() }))

    // Standalone grids (not in any tab group)
    standaloneGrids.forEach((dc, idx) => items.push({ name: dc.name, node: (
          <div
            key={dc.name}
            style={{
              gridArea: dc.name,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              // height = minimum (see the tab group above); cap with maxHeight in DC Styles
              minHeight: dc.height && dc.height > 10 ? dc.height : undefined,
              ...layoutStyles(dc.styles),
            }}
          >
            <GridDocumentView doc={dc} autoFocus={!gHeaderDoc && idx === 0} />
          </div>
    ) }))

    // Footer (non-grid) docs
    gFooterDocs.forEach(doc => items.push({ name: doc.name, node: (
      <div key={doc.name} style={{ gridArea: doc.name, overflow: 'auto', ...layoutStyles(doc.styles) }}>
        <HeaderDocumentView doc={doc} />
      </div>
    ) }))

    return <>{inReadingOrder(items)}</>
  }

  const stacked: { name: string; node: React.ReactNode }[] = []
  if (headerDoc) stacked.push({ name: headerDoc.name, node: (
    <div key={headerDoc.name} style={{ flexShrink: 0, ...layoutStyles(headerDoc.styles) }}>
      <HeaderDocumentView doc={headerDoc} autoFocus />
    </div>
  ) })
  // When designer sets height (e.g. 300px):
  //   - flex: 0 0 300px  → exact fixed size, no grow/shrink
  //   - minHeight + maxHeight = 300 → hard lock
  // When no height set:
  //   - flex: 1 1 300px  → grows to fill remaining space, min 300px
  // GridDocumentView inner wrapper has flex:1+minHeight:0 so it fills this wrapper.
  grids.forEach((dc, idx) => stacked.push({ name: dc.name, node: (
    <div key={dc.name} style={{
      flex: dc.height && dc.height > 50 ? `0 0 ${dc.height}px` : '1 1 300px',
      minHeight: dc.height && dc.height > 50 ? dc.height : 300,
      maxHeight: dc.height && dc.height > 50 ? dc.height : undefined,
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      ...layoutStyles(dc.styles),
    }}>
      <GridDocumentView doc={dc} autoFocus={!headerDoc && idx === 0} />
    </div>
  ) }))
  // footer panels are white cards like the header (HeaderDocumentView draws the card)
  footerDocs.forEach(doc => stacked.push({ name: doc.name, node: (
    <div key={doc.name} style={{ flexShrink: 0, overflow: 'auto', ...layoutStyles(doc.styles) }}>
      <HeaderDocumentView doc={doc} />
    </div>
  ) }))

  return (
    // Light grey page with white cards spaced by a 12px gap — the panels read as sections
    // of one document instead of tinted bands glued together.
    <div ref={outerRef} style={{ display: 'flex', flexDirection: 'column', overflow: 'auto', height: '100%', WebkitOverflowScrolling: 'touch',
      background: 'var(--pf-page-bg, #f3f5f8)', padding: winWidth <= 600 ? 8 : 12, gap: winWidth <= 600 ? 8 : 12, boxSizing: 'border-box' } as React.CSSProperties}>
      {inReadingOrder(stacked)}
    </div>
  )
}

// ── Tabbed: ALL DCs are tabs (no fixed header DC) ──────────────────────────
// layout='tabbed': every DC (grid or non-grid) becomes a tab.
// The first tab is active by default. DC caption is used as tab label.
function TabbedView({ docs }: { docs: IDocument[] }) {
  const svc        = useFormState()
  const visible    = docs.filter(d => !d.hidden && !(svc.dcOverrides?.[d.name]?.hidden))
  const _cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  const primary    = _cssVar || (window as any).__cssAppPrimary || appService?.profile?.theme?.light?.primary || '#0d5eaa'
  // Tabbed: ALL visible DCs become tabs — no fixed header
  const tabDocs    = visible
  const [tab, setTab] = useState(tabDocs[0]?.name ?? '')

  // Allow action scripts to switch the active tab via dc.activate() / activateTab('dc5')
  useEffect(() => {
    const h = (e: Event) => {
      const n = (e as CustomEvent).detail?.docName
      if (n && tabDocs.some(d => d.name === n)) setTab(n)
    }
    window.addEventListener('css:activateDC', h)
    return () => window.removeEventListener('css:activateDC', h)
  }, [tabDocs])

  const [winWidth, setWinWidth] = useState(window.innerWidth)
  useEffect(() => {
    const h = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const isMobile = winWidth <= 900

  const activeDoc = tabDocs.find(d => d.name === tab) ?? tabDocs[0]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%' }}>

      {/* Tab bar — ALL DCs as tabs */}
      {tabDocs.length >= 1 && (
        <div style={{
          display: 'flex', borderBottom: `2px solid #e5e7eb`,
          background: '#f9fafb', flexShrink: 0, overflowX: 'auto',
        }}>
          {tabDocs.map(d => (
            <button key={d.name} onClick={() => setTab(d.name)}
              style={{
                padding: isMobile ? '10px 16px' : '8px 18px',
                border: 'none', cursor: 'pointer',
                fontSize: isMobile ? 13 : 12,
                fontFamily: 'Outfit, sans-serif',
                fontWeight: tab === d.name ? 700 : 400,
                color: tab === d.name ? primary : '#6b7280',
                background: 'transparent',
                borderBottom: tab === d.name ? `2px solid ${primary}` : '2px solid transparent',
                marginBottom: -2,
                whiteSpace: 'nowrap', transition: 'color .15s',
                display: 'flex', alignItems: 'center', gap: 5,
              }}>
              {d.captionIcon && (
                <span style={{ color: primary, fontSize: 13, lineHeight: 1, flexShrink: 0 }}>{d.captionIcon}</span>
              )}
              {d.caption || d.name}
            </button>
          ))}
        </div>
      )}

      {/* Active DC content — always scrollable so long non-grid DCs (like address forms) scroll */}
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', minHeight: 0,
        ...(activeDoc?.styles ?? {}) }}>
        {activeDoc && (
          activeDoc.asGrid
            ? <GridDocumentView key={activeDoc.name} doc={activeDoc} />
            : <HeaderDocumentView key={activeDoc.name} doc={activeDoc} />
        )}
      </div>
    </div>
  )
}

// ── Header-Tabbed-Footer: first non-grid DC = header, asGrid DCs = tabs, rest = footer ──
function HeaderTabbedFooterView({ docs }: { docs: IDocument[] }) {
  const svc        = useFormState()
  const visible    = docs.filter(d => !d.hidden && !(svc.dcOverrides?.[d.name]?.hidden))
  const _cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  const primary    = _cssVar || (window as any).__cssAppPrimary || appService?.profile?.theme?.light?.primary || '#0d5eaa'
  // Header = first non-grid DC (top); tabs = all grids (middle);
  // footer = remaining non-grid DCs (bottom).
  const nonGrids   = visible.filter(d => !d.asGrid)
  const headerDoc  = nonGrids[0]
  const footerDocs = nonGrids.slice(1)
  const tabDocs    = visible.filter(d => d.asGrid && !d.asPopGrid)
  const [tab, setTab] = useState(tabDocs[0]?.name ?? '')

  // Allow action scripts to switch the active tab via dc.activate() / activateTab('dc5')
  useEffect(() => {
    const h = (e: Event) => {
      const n = (e as CustomEvent).detail?.docName
      if (n && tabDocs.some(d => d.name === n)) setTab(n)
    }
    window.addEventListener('css:activateDC', h)
    return () => window.removeEventListener('css:activateDC', h)
  }, [tabDocs])

  const [winWidth, setWinWidth] = useState(window.innerWidth)
  useEffect(() => {
    const h = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const isMobile = winWidth <= 900

  const activeDoc = tabDocs.find(d => d.name === tab) ?? tabDocs[0]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%' }}>

      {/* Header DC — fixed at top, allow overflow-y scroll in popup */}
      {headerDoc && (
        <div style={{ flexShrink: 0, overflowY: 'auto', maxHeight: '60%' }}>
          <HeaderDocumentView key={headerDoc.name} doc={headerDoc} autoFocus />
        </div>
      )}

      {/* Tab bar */}
      {tabDocs.length >= 1 && (
        <div style={{
          display: 'flex', borderBottom: `2px solid #e5e7eb`,
          background: '#f9fafb', flexShrink: 0, overflowX: 'auto',
        }}>
          {tabDocs.map(d => (
            <button key={d.name} onClick={() => setTab(d.name)}
              style={{
                padding: isMobile ? '10px 16px' : '8px 18px',
                border: 'none', cursor: 'pointer',
                fontSize: isMobile ? 13 : 12,
                fontFamily: 'Outfit, sans-serif',
                fontWeight: tab === d.name ? 700 : 400,
                color: tab === d.name ? primary : '#6b7280',
                background: 'transparent',
                borderBottom: tab === d.name ? `2px solid ${primary}` : '2px solid transparent',
                marginBottom: -2,
                whiteSpace: 'nowrap', transition: 'color .15s',
                display: 'flex', alignItems: 'center', gap: 5,
              }}>
              {d.captionIcon && (
                <span style={{ color: primary, fontSize: 13, lineHeight: 1, flexShrink: 0 }}>{d.captionIcon}</span>
              )}
              {d.caption || d.name}
            </button>
          ))}
        </div>
      )}

      {/* Active tab content */}
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', minHeight: 0,
        ...(activeDoc?.styles ?? {}) }}>
        {activeDoc && (
          activeDoc.asGrid
            ? <GridDocumentView key={activeDoc.name} doc={activeDoc} />
            : <HeaderDocumentView key={activeDoc.name} doc={activeDoc} />
        )}
      </div>

      {/* Footer DCs — remaining non-grid DCs, fixed at bottom */}
      {footerDocs.map(fd => (
        <div key={fd.name} style={{ flexShrink: 0, borderTop: '1px solid #e5e7eb' }}>
          <HeaderDocumentView doc={fd} />
        </div>
      ))}
    </div>
  )
}

// ── TabGroupView — tab group for dcProps (grid-layout forms) ─────────────────
// Renders a set of grids as tabs, all sharing one named grid area (e.g. "tab1").
// Unlike TabbedGrids (which is used for header-tabbed layouts), this one is
// specifically for the dcProps.tabs pattern in gridTemplateAreas forms.
function TabGroupView({ docs }: { docs: IDocument[] }) {
  const _cssVar2 = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  const primary = _cssVar2 || (window as any).__cssAppPrimary || appService?.profile?.theme?.light?.primary || '#0d5eaa'
  const [active, setActive] = useState(docs[0]?.name ?? '')
  const activeDoc = docs.find(d => d.name === active) ?? docs[0]

  // Allow action scripts to switch the active tab via dc.activate() / activateTab('dc5')
  useEffect(() => {
    const h = (e: Event) => {
      const n = (e as CustomEvent).detail?.docName
      if (n && docs.some(d => d.name === n)) setActive(n)
    }
    window.addEventListener('css:activateDC', h)
    return () => window.removeEventListener('css:activateDC', h)
  }, [docs])

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 }}>
      {docs.length > 1 && (
        <div style={{
          display: 'flex',
          borderBottom: '2px solid #e5e7eb',
          background: '#f9fafb',
          flexShrink: 0,
          overflowX: 'auto',
        }}>
          {docs.map(dc => (
            <button
              key={dc.name}
              onClick={() => setActive(dc.name)}
              style={{
                padding: '8px 18px',
                border: 'none',
                cursor: 'pointer',
                fontSize: 12,
                fontFamily: 'Outfit, sans-serif',
                fontWeight: active === dc.name ? 700 : 400,
                color: active === dc.name ? primary : '#6b7280',
                background: 'transparent',
                borderBottom: active === dc.name ? `2px solid ${primary}` : '2px solid transparent',
                marginBottom: -2,
                whiteSpace: 'nowrap',
                transition: 'color .15s',
                display: 'flex', alignItems: 'center', gap: 5,
              }}
            >
              {dc.captionIcon && (
                <span style={{ color: primary, fontSize: 13, lineHeight: 1, flexShrink: 0 }}>{dc.captionIcon}</span>
              )}
              {dc.caption || dc.name}
            </button>
          ))}
        </div>
      )}
      <div style={{ flex: 1, overflow: activeDoc && !activeDoc.asGrid ? 'auto' : 'hidden', display: 'flex', flexDirection: 'column',
        ...(activeDoc?.styles ?? {}) }}>
        {activeDoc && (activeDoc.asGrid
          ? <GridDocumentView key={activeDoc.name} doc={activeDoc} />
          : <HeaderDocumentView key={activeDoc.name} doc={activeDoc} />)}
      </div>
    </div>
  )
}