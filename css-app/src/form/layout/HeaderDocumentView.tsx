// ── HeaderDocumentView.tsx ────────────────────────────────────────────────────
// Matches Oracle Image 2:
//   - White background, light border
//   - Group title bar: primary bg, white text, collapse toggle
//   - Fields with labels above, placeholder = caption
//   - Auto-focus first editable field on mount

import { useRef, useEffect, useState } from 'react'
import { resolveThemeTokens } from './themeTokens'
import { useFormState } from '../service/FormContext'
import { IDocument } from '../service/FormService'
import { FieldWrapper, SmartField, suppressSelectOpenOnce } from '../fields/FieldComponents'
import { appService } from '../../services/AppService'

interface Props {
  doc: IDocument
  autoFocus?: boolean   // only true for the first visible non-grid DC
  style?: React.CSSProperties
}

// Parse a group.styles JSON string into its constituent parts
// Mirrors BSS HeaderGroupView: body / title / group / collaps keys
// Nested keys starting with '>' or '&' are CSS selectors injected as a <style> tag.
interface GroupStyles {
  container: React.CSSProperties   // everything except body/title/group/collaps/columnHeaders
  body:      React.CSSProperties   // grid body container — flat styles only
  title:     React.CSSProperties   // title text
  group:     React.CSSProperties   // title bar background
  collaps:   boolean               // initial collapsed state
  css:       string                // injected CSS string for nested selectors
  // columnHeaders — renders a styled header row above the fields with no
  // actual field required. Usage in group styles JSON:
  //   "columnHeaders": [
  //     { "label": "",      "style": {} },
  //     { "label": "COST",  "style": { "color": "red", "fontWeight": "bold" } },
  //     { "label": "PPC",   "style": { "color": "purple", "fontWeight": "bold" } }
  //   ]
  columnHeaders: { label: string; style?: React.CSSProperties }[]
}
const RESERVED_GROUP_KEYS = new Set(['body', 'title', 'group', 'collaps', 'columnHeaders'])

// Convert camelCase to kebab-case for CSS property names
function toKebab(s: string) {
  return s.replace(/([A-Z])/g, m => `-${m.toLowerCase()}`)
}

// Build CSS string from a flat style object
function styleObjToCSS(obj: Record<string, any>): string {
  return Object.entries(obj)
    .filter(([, v]) => typeof v !== 'object')
    .map(([k, v]) => `${toKebab(k)}: ${v};`)
    .join(' ')
}

// Recursively build CSS rules from nested style object
function buildNestedCSS(selector: string, obj: Record<string, any>): string {
  const flat: Record<string, any> = {}
  const nested: string[] = []
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'object' && !Array.isArray(v) && (k.startsWith('>') || k.startsWith('&') || k.startsWith('.') || k.startsWith(':') || k.startsWith('@'))) {
      // Nested selector — build child rule
      const childSelector = k.startsWith('&') ? k.replace('&', selector) : `${selector} ${k}`
      nested.push(buildNestedCSS(childSelector, v as Record<string, any>))
    } else if (typeof v !== 'object') {
      flat[k] = v
    }
  }
  const flatCSS = styleObjToCSS(flat)
  const rules: string[] = []
  if (flatCSS) rules.push(`${selector} { ${flatCSS} }`)
  rules.push(...nested)
  return rules.join('\n')
}

// Injects group CSS into document.head via useEffect — more reliable than
// inline <style> tags in production builds (avoids CSP/hydration issues).
function GroupStyleInjector({ css, groupClass }: { css: string; groupClass: string }) {
  useEffect(() => {
    if (!css) return
    const existing = document.getElementById(`grp-style-${groupClass}`)
    if (existing) { existing.textContent = css; return }
    const el = document.createElement('style')
    el.id = `grp-style-${groupClass}`
    el.textContent = css
    document.head.appendChild(el)
    return () => { document.getElementById(`grp-style-${groupClass}`)?.remove() }
  }, [css, groupClass])
  return null
}

function parseGroupStyles(s: any, groupClass?: string): GroupStyles {
  const empty: GroupStyles = { container: {}, body: {}, title: {}, group: {}, collaps: false, css: '', columnHeaders: [] }
  if (!s) return empty
  try {
    const parsed = typeof s === 'string' ? JSON.parse(s) : s
    if (!parsed || typeof parsed !== 'object') return empty
    const container: Record<string, any> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (!RESERVED_GROUP_KEYS.has(k)) container[k] = v
    }

    // Extract flat body styles and nested CSS selectors separately
    const bodyRaw: Record<string, any> = (parsed.body && typeof parsed.body === 'object') ? parsed.body : {}
    const bodyFlat: React.CSSProperties = {}
    let bodyCss = ''
    if (groupClass) {
      for (const [k, v] of Object.entries(bodyRaw)) {
        if (typeof v === 'object' && !Array.isArray(v)) {
          // Nested selector — build CSS rule
          const childSel = k.startsWith('&') ? k.replace('&', `.${groupClass}`) : `.${groupClass} ${k}`
          bodyCss += buildNestedCSS(childSel, v as Record<string, any>) + '\n'
        } else {
          (bodyFlat as any)[k] = v
        }
      }
    } else {
      // No class — just extract flat styles
      for (const [k, v] of Object.entries(bodyRaw)) {
        if (typeof v !== 'object') (bodyFlat as any)[k] = v
      }
    }
    // Convert CSS gap shorthand → rowGap + columnGap (React doesn't support gap shorthand)
    if ((bodyFlat as any).gap) {
      const parts = String((bodyFlat as any).gap).trim().split(/\s+/)
      ;(bodyFlat as any).rowGap    = parts[0]
      ;(bodyFlat as any).columnGap = parts[1] ?? parts[0]
      delete (bodyFlat as any).gap
    }

    // Resolve {theme.primary} / {theme.secondary} tokens in the generated CSS string
    // and in flat style values so group label color etc. can use the app theme.
    const resolveTok = (v: any) => resolveThemeTokens(v)
    if (bodyCss) bodyCss = resolveThemeTokens(bodyCss)
    for (const k of Object.keys(container)) container[k] = resolveTok(container[k])
    for (const k of Object.keys(bodyFlat)) (bodyFlat as any)[k] = resolveTok((bodyFlat as any)[k])

    return {
      container,
      body:    bodyFlat,
      title:   (parsed.title   && typeof parsed.title   === 'object') ? parsed.title   : {},
      group:   (parsed.group   && typeof parsed.group   === 'object') ? parsed.group   : {},
      collaps: !!parsed.collaps,
      css:     bodyCss,
      columnHeaders: Array.isArray(parsed.columnHeaders)
        ? parsed.columnHeaders.map((ch: any) => ({
            ...ch,
            style: ch.style ? Object.fromEntries(
              Object.entries(ch.style).map(([k, v]) => [k, resolveTok(v)])
            ) : ch.style,
          }))
        : [],
    }
  } catch { return empty }
}

// function parseStyles(s: any): React.CSSProperties | undefined {
//   if (!s) return undefined
//   try {
//     const parsed = typeof s === 'string' ? JSON.parse(s) : s
//     if (!parsed || typeof parsed !== 'object') return undefined
//     const flat: Record<string, any> = {}
//     for (const [k, v] of Object.entries(parsed)) {
//       if (typeof v !== 'object' || Array.isArray(v)) flat[k] = v
//     }
//     return Object.keys(flat).length ? flat : undefined
//   } catch { return undefined }
// }

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── resolveStyleTokens — replace {theme.primary} etc. in doc.styles values ──
function resolveStyleTokens(styles: Record<string, any> | undefined, primary: string): Record<string, any> {
  if (!styles) return {}
  const result: Record<string, any> = {}
  for (const [k, v] of Object.entries(styles)) {
    result[k] = typeof v === 'string' && v.includes('{theme.')
      ? v.replace(/\{theme\.primary\}/g, primary)
      : v
  }
  return result
}

// ── Collapsible group section ────────────────────────────────────────────────
function GroupSection({ group, doc, primary }: {
  group: any; doc: IDocument; primary: string
}) {
  const svc = useFormState()
  const groupClass = `css-grp-${String(doc.name ?? 'dc').replace(/\s+/g, '-')}-${String(group.id ?? group.title ?? 'g').replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-_]/g, '')}`
  const gs  = parseGroupStyles(group.styles, groupClass)
  const [collapsed, setCollapsed] = useState(gs.collaps)

  // Responsive columns — reactive to window resize
  // Must be before any early returns (React hooks rules)
  const [winWidth, setWinWidth] = useState(window.innerWidth)
  useEffect(() => {
    const handler = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [])

  // Resolve fields for this group from items
  const groupFields = (group.items || [])
    .map((item: any) => {
      const base = doc.fields.find((f: any) => String(f.key) === String(item.id) || f.name === item.name)
      if (!base) return null
      return item.field ? { ...base, ...item.field } : base
    })
    .filter((f: any) => f && !f.hidden)

  if (groupFields.length === 0) return null

  const groupCols  = 24
  // collapsible defaults to true — when explicitly set to false:
  // the title bar is NOT clickable and the +/− symbol is hidden
  const isCollapsible = group.collapsible !== false
  const showTitle  = group.showTitle !== false && group.title

  // Responsive columns — honor the group's mcols (mobile) / tcols (tablet) / cols
  // (desktop). When mcols/tcols are not set, fall back to a sensible default.
  // The grid uses minmax(0,1fr) tracks + minWidth:0 cells (see below), so a high
  // column count compresses to fit rather than overflowing horizontally.
  const responsiveCols = winWidth <= 900
    ? (group.mcols != null ? group.mcols : 1)   // default to 1 col on mobile if unset
    : winWidth <= 1200
      ? (group.tcols != null ? group.tcols : Math.max(1, Math.ceil((group.cols ?? 24) / 2)))
      : (group.cols ?? 24)

  const columnCount = Math.max(1, responsiveCols)
  const colMultiply = Math.ceil(24 / columnCount)

  // Title bar background — use group.styles.group if set, else primary tint
  const titleBarSty: React.CSSProperties = Object.keys(gs.group).length
    ? gs.group
    : { background: `${primary}18`, borderLeft: `3px solid ${primary}`, borderBottom: `1px solid ${primary}22` }

  // Title text color — use group.styles.title if set, else primary
  const titleTextSty: React.CSSProperties = Object.keys(gs.title).length
    ? gs.title
    : { color: primary }

  return (
    <div style={{ marginBottom: 0, ...gs.container }}>
      {/* Group title bar */}
      {showTitle && (
        <div
          onClick={isCollapsible ? () => setCollapsed(c => !c) : undefined}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '7px 14px',
            cursor: isCollapsible ? 'pointer' : 'default',
            userSelect: 'none',
            marginBottom: collapsed ? 0 : 10,
            ...titleBarSty,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', ...titleTextSty }}>
            {group.title}
          </span>
          {isCollapsible && (
            <span style={{ fontSize: 14, fontWeight: 700, ...titleTextSty }}>
              {collapsed ? '+' : '−'}
            </span>
          )}
        </div>
      )}

      {!collapsed && (
        <>
          {gs.css && <GroupStyleInjector css={gs.css} groupClass={groupClass} />}
          <div className={groupClass} style={{
            ...((gs.body as any).display ? {} : {
              display: 'grid',
              gridTemplateColumns: `repeat(${groupCols}, minmax(0, 1fr))`,
              alignItems: 'start',
              // Breathing room between fields (was 3px 8px). The grid has up to 24 tracks, so
              // the column gap is paid 23 times: 12px on desktop, 2px on narrow screens —
              // 16px alone (368px) was wider than a phone and pushed fields off-screen.
              rowGap: 12,
              columnGap: winWidth <= 900 ? 2 : 12,
            }),
            padding:'0 0 4px',
            ...gs.body,
          }}>
          {/* Column headers row — hidden when all backing fields are hidden
              (e.g. calcaccval/tdsper/tdsamt all hidden by OnFormInit action) */}
          {gs.columnHeaders.length > 0 && groupFields.some((f: any) => {
            const isHidden = (svc as any)?.fieldOverrides?.[f.name]?.hidden ?? f.hidden
            return !isHidden
          }) && gs.columnHeaders.map((ch, ci) => (
            <span key={`ch_${ci}`} style={{
              fontSize: 12, fontWeight: 700, textAlign: 'right',
              padding: '2px 4px', userSelect: 'none',
              ...ch.style,
            }}>
              {ch.label}
            </span>
          ))}
          {groupFields.map((field: any) => {
            const effectiveColWith = winWidth <= 900
              ? (field.mColWith != null ? field.mColWith : 1)
              : winWidth <= 1200
                ? (field.tColWith != null ? field.tColWith : 1)
                : field.colWith
            const colspan = effectiveColWith ? (Math.min(Number(effectiveColWith), columnCount) * colMultiply) : 24;
             const isImage = field.modeOfEntry === 'Image';
            const rowspan =  field.rowSpan ? field.rowSpan : (isImage && columnCount > 1) ? 3 : undefined;
            const colStart = field.colOffset ? (Math.min(Number(field.colOffset), columnCount) * colMultiply) : undefined;
            const suppressInline = !!(gs.body as any).display

            return <FieldWrapper key={field.key} field={field} colspan={colspan} rowspan={rowspan}
      colStart={colStart} suppressInlineDisplay={suppressInline}>
              <SmartField
                field={field}
                value={svc.values[field.name]}
                onChange={(name, val) => {
                  svc.setFieldValue(name, val)
                  svc.fireDCEvent(doc.name, 'onDocumentValueChange')
                }}
                disabled={svc.readonly || doc.readonly}
                readOnly={field.readonly}
                appName={svc.appName}
                formValues={svc.values}

                appVars={svc.appVars}
              />
            </FieldWrapper>
          }

          )}
        </div>
        </>
      )}
    </div>
  )
}

export default function HeaderDocumentView({ doc, style, autoFocus: enableAutoFocus = false }: Props) {
  const svc = useFormState()
  const bodyRef = useRef<HTMLDivElement>(null)
  const primary = getPrimary()

  // Auto-focus the first editable (not readonly, not hidden) field on form open.
  // Re-runs when the record changes (new form / load). Includes custom focusable
  // controls (Select, Switch render as [tabindex="0"], not <input>) and skips
  // hidden fields (display:none → not visible).
  useEffect(() => {
    if (!enableAutoFocus) return   // only run on the designated first DC
    // a screen opened beside a report (composite page load): focusing its first empty Select
    // dropped that list open over the report's Filter dialog
    if ((svc as any).noAutoFocus) return
    const container = bodyRef.current
    if (!container) return
    const t = setTimeout(() => {
      const isVisible = (e: HTMLElement) => e.offsetParent !== null && e.getClientRects().length > 0
      const isCustomSelect = (e: HTMLElement) =>
        e.getAttribute('tabindex') === '0' && !e.matches('input,select,textarea')

      // Collect ALL focusable elements in the header container
      const allFocusable = Array.from(container.querySelectorAll<HTMLElement>(
        'input:not([readonly]):not([disabled]), ' +
        'textarea:not([readonly]):not([disabled]), ' +
        '[tabindex="0"]'
      )).filter(isVisible)

      // Find first field in DOM order — but skip textarea unless nothing else exists.
      // This respects field layout order (Name input before Parent Group Select)
      // while preventing Remarks textarea from stealing focus.
      const nonTextarea = allFocusable.filter(e => !e.matches('textarea'))
      const el = nonTextarea.length > 0
        ? nonTextarea[0]   // first visible input or custom Select in DOM order
        : allFocusable[0]  // fallback to textarea only if nothing else

      if (!el) return

      // Suppress dropdown if the Select already has a value (load form / new with default).
      // Empty Select on new form → let dropdown open normally.
      if (isCustomSelect(el) && el.getAttribute('data-hasvalue') === 'true') {
        suppressSelectOpenOnce()
      }
      el.focus()
    }, 50)   // 50ms: enough for React to render field values (data-hasvalue) before we read them
    return () => clearTimeout(t)
  }, [svc.recid, svc.isNew])

  const hasGroups = Array.isArray(doc.groups) && doc.groups.length > 0 &&
    doc.groups.some((g: any) => (g.items || []).length > 0)
    

  // customTheme: apply light primary tint to form background
  const _ctRaw = (appService as any).variables?.customTheme ?? (appService.profile as any)?.customTheme
  const customTheme = _ctRaw === true || _ctRaw === 'true' || _ctRaw === 1 || _ctRaw === '1'
  // customTheme = true → the panel takes a LIGHT shade of the theme colour (5% primary on
  // white, solid so it works without color-mix()); the fields inside stay white, so values
  // keep full contrast. customTheme off → plain white card.
  const mixWhite = (pct: number, fallback: string) => {
    try {
      const hex = primary.replace('#', '')
      if (!/^[0-9a-f]{6}$/i.test(hex)) return fallback
      const ch = (i: number) => Math.round(parseInt(hex.slice(i, i + 2), 16) * pct + 255 * (1 - pct))
      return `rgb(${ch(0)},${ch(2)},${ch(4)})`
    } catch { return fallback }
  }
  const formBg     = customTheme ? mixWhite(0.05, '#f5f8ff') : '#fff'
  const formBorder = customTheme ? mixWhite(0.22, '#dbe4f3') : 'var(--pf-card-border, #e2e8f0)'

  return (
    <div
      ref={bodyRef}
      id={doc.name}
      style={{
        // Professional card: hairline border, soft shadow; background white, or the light
        // theme shade when customTheme is on. A designer's doc.styles (e.g. a coloured left
        // accent) still applies on top.
        background: formBg,
        border: `1px solid ${formBorder}`,
        borderRadius: 8,
        boxShadow: '0 1px 2px rgba(15, 23, 42, .04)',
        padding: window.innerWidth <= 600 ? '12px' : '16px 20px',
        ...style,
        ...resolveStyleTokens(doc.styles, primary),
      }}
    >
      {/* Document title (when no groups) */}
      {doc.showTitle && !hasGroups && (
        <div style={{
          fontSize: 12, fontWeight: 700, color: primary,
          textTransform: 'uppercase', letterSpacing: '0.06em',
          marginBottom: 10, opacity: 0.9,
        }}>
          {(doc as any).captionIcon && (
            <span style={{ marginRight: 6, textTransform: 'none' }}>{(doc as any).captionIcon}</span>
          )}
          {(() => {
            const raw = doc.caption || doc.name
            if (!raw.includes('{')) return raw
            return raw.replace(/\{([^}]+)\}/g, (_: string, k: string) => {
              const v = (svc as any).appVars?.[k] ?? svc.values[k] ?? svc.values[k.toLowerCase()]
              return v != null ? String(v) : `{${k}}`
            })
          })()}
        </div>
      )}

      {hasGroups ? (
        doc.groups.map((group: any) => (
          <GroupSection
            key={group.id || group.title}
            group={group}
            doc={doc}
            primary={primary}
          />
        ))
      ) : (
        // Flat fallback — no groups
        <div style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${doc.noofCol || 2}, minmax(0, 1fr))`,
          alignItems: 'start',
          gap: '6px 12px',
        }}>
          {doc.fields.filter(f => !f.hidden).map(field => (
            <FieldWrapper key={field.key} field={field} colspan={field.colspan || 1}>
              <SmartField
                field={field}
                value={svc.values[field.name]}
                onChange={(name, val) => {
                  svc.setFieldValue(name, val)
                  svc.fireDCEvent(doc.name, 'onDocumentValueChange')
                }}
                disabled={svc.readonly || doc.readonly}
                readOnly={field.readonly}
                appName={svc.appName}
                formValues={svc.values}

                appVars={svc.appVars}
              />
            </FieldWrapper>
          ))}
        </div>
      )}
    </div>
  )
}