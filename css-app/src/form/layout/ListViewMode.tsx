// ── ListViewMode.tsx ──────────────────────────────────────────────────────────
// Sortable, filterable, searchable list view with:
//   • Checkbox selection per row + select-all
//   • Bulk Delete  — DELETE each selected record, show per-row result
//   • Bulk Edit    — open first selected record in form view (single edit flow)
//   • Reference fields resolved via LEFT JOIN (display value, not raw FK bigint)
//   • Image fields rendered as 36×36 thumbnails
//   • Fields ordered by colWith (designer column order)
//
// Scroll fix: root + table-container both carry minHeight:0 so overflow:auto
// activates correctly inside a flex-column parent.

import { timeText } from '../fields/timeFormat'
import { useState, useEffect, useMemo, useRef } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react'
import { withPartitionFilter } from './partitionFilter'
import { useFormState } from '../service/FormContext'
import { evalCtrlExpr } from '../service/FormService'
import { apiInstance, queryData } from '../../api'
import { appService } from '../../services/AppService'
import toast from 'react-hot-toast'
import ColumnFilterPopup, {
  type ColFilter, makeEmptyFilter, FunnelIcon,
  isFilterActive, applyColFilter, compareFormatted,
} from '../components/ColumnFilterPopup'

interface Props { onSelect: (id: number, orderedIds: number[]) => void }
type SortDir = 'asc' | 'desc'

interface ColDef {
  name: string; caption: string
  isNum: boolean; isDate: boolean; dateMode?: string; timeSeconds?: boolean
  decimal?: number
  isImage: boolean
  isBinary: boolean
}

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()) || (window as any).__cssAppPrimary || appService.profile?.theme?.light?.primary || '#0d5eaa'
}

/** Blend a hex colour + 8-digit hex alpha onto white → opaque hex.
 *  e.g. '#0d5eaa0d' → '#f0f4fb'  (used for sticky cells on zebra rows) */
function blendOnWhite(hex8: string): string {
  // strip '#', take r/g/b/a components
  const h = hex8.replace('#', '')
  if (h.length !== 8) return hex8   // not 8-digit — return as-is
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  const a = parseInt(h.slice(6, 8), 16) / 255
  const blend = (c: number) => Math.round(c * a + 255 * (1 - a))
  return `#${[blend(r), blend(g), blend(b)].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

/**
 * The image paths in one cell. A grid image column marked Show In List View
 * holds every row's path, comma separated, so the cell shows several photos.
 */
function resolveImgList(value: any): string[] {
  if (!value || typeof value !== 'string') return []
  const s = value.trim()
  if (s.startsWith('data:')) { const r = resolveImgSrc(s); return r ? [r] : [] }
  return s.split(/[,;\n]+/).map(x => x.trim())
    .map(x => resolveImgSrc(x)).filter((x): x is string => !!x)
}

// ── Resolve image src (same logic as FieldComponents.resolveImgSrc) ───────────
function resolveImgSrc(value: any): string | null {
  if (!value || typeof value !== 'string') return null
  if (value.startsWith('data:')) return value   // base64 data URL
  if (value.startsWith('/')) {
    const base = ((apiInstance.defaults.baseURL ?? '') as string).replace(/\/+$/, '')
    return `${base}${value}`
  }
  return null
}

/**
 * Full-size image popup — the same one a report's image column opens.
 * `all` is every image in that cell, so a cell holding several grid photos
 * gets ‹ › arrows, an "n / total" counter and ←/→ keys; Esc or a click closes.
 */
function showImagePopup(src: string, all?: string[]) {
  if (!src) return
  const list = (all ?? []).filter(Boolean)
  const srcs = list.length ? list : [src]
  let i = Math.max(0, srcs.indexOf(src))

  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.82);z-index:99999;display:flex;align-items:center;justify-content:center;cursor:zoom-out'
  const img = document.createElement('img')
  img.style.cssText = 'max-width:92vw;max-height:90vh;object-fit:contain;border-radius:6px;box-shadow:0 8px 40px rgba(0,0,0,.6);background:#fff'
  overlay.appendChild(img)

  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey) }
  let show = () => { img.src = srcs[i] }

  if (srcs.length > 1) {
    const counter = document.createElement('div')
    counter.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);color:#fff;font:600 13px Outfit,sans-serif;background:rgba(0,0,0,.45);padding:4px 12px;border-radius:99px'
    const arrow = (left: boolean) => {
      const b = document.createElement('div')
      b.textContent = left ? '‹' : '›'
      b.style.cssText = `position:absolute;top:50%;${left ? 'left' : 'right'}:18px;transform:translateY(-50%);color:#fff;font-size:44px;line-height:1;cursor:pointer;padding:6px 16px;border-radius:8px;background:rgba(0,0,0,.35);user-select:none`
      b.addEventListener('click', e => { e.stopPropagation(); step(left ? -1 : 1) })
      return b
    }
    const prev = arrow(true), next = arrow(false)
    overlay.append(counter, prev, next)
    const base = show
    show = () => { base(); counter.textContent = `${i + 1} / ${srcs.length}` }
  }
  const step = (d: number) => { i = (i + d + srcs.length) % srcs.length; show() }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowLeft') step(-1)
    else if (e.key === 'ArrowRight') step(1)
  }
  overlay.addEventListener('click', close)
  document.addEventListener('keydown', onKey)
  show()
  document.body.appendChild(overlay)
}

// ── Build SQL with LEFT JOINs for isReference fields ─────────────────────────
function buildListQuery(schema: any, appVars: Record<string, any> = {}): { sql: string; cols: ColDef[]; filterParams: string[] } {
  const resolveCaption = (cap: string): string => {
    if (!cap || !cap.includes('{')) return cap
    return cap.replace(/\{([^}]+)\}/g, (_: string, k: string) =>
      appVars[k] != null ? String(appVars[k]) : `{${k}}`
    )
  }
  const nonGridDocs = (schema.documents || []).filter((d: any) => !d.asGrid)
  if (!nonGridDocs.length) return { sql: '', cols: [], filterParams: [] }

  const masterDoc = nonGridDocs[0]
  const tbl = masterDoc.tableName.toLowerCase()
  const pkCol = `${tbl}id`

  // Merge fields from all non-grid docs; skip hidden; dedup by name
  // ── SORT BY colWith so columns appear in designer order ───────────────────
  // ── Extract visual field order from gridTemplateAreas ─────────────────────
  // The form's CSS grid layout is stored in doc.styles as gridTemplateAreas.
  // e.g. "compimg add1 add2 add3 cityname statename" gives exact visual order.
  // We parse all area names from all DC styles and use that as the sort key.
  const visualOrderMap = new Map<string, number>()

  nonGridDocs.forEach((doc: any) => {
    const styles = doc.styles
    if (!styles) return
    const parsed = typeof styles === 'string' ? (() => { try { return JSON.parse(styles) } catch { return null } })() : styles
    if (!parsed) return
    const source = (parsed.body && typeof parsed.body === 'object') ? parsed.body : parsed

    // gridTemplateAreas: '"compimg add1 add2" "mobileno phoneno"'
    const gta: string = source.gridTemplateAreas ?? ''
    if (!gta) return

    // Strip quotes, split on whitespace — area names appear in visual order (left→right, top→bottom)
    const areaNames = gta.replace(/['"]/g, '').trim().split(/\s+/).filter(Boolean)
    let order = visualOrderMap.size
    for (const name of areaNames) {
      const key = name.toLowerCase()
      if (key !== '.' && !visualOrderMap.has(key)) {
        visualOrderMap.set(key, order++)
      }
    }
  })

  // Collect fields + position info
  const fieldEntries: Array<{ f: any; docIdx: number; fieldIdx: number }> = []
  nonGridDocs.forEach((doc: any, docIdx: number) => {
    ;(doc.fields || []).forEach((f: any, fieldIdx: number) => {
      if (f.name === 'recid' || !f.saveControl || f.hidden) return
      if (!fieldEntries.some(e => e.f.name === f.name)) {
        fieldEntries.push({ f, docIdx, fieldIdx })
      }
    })
  })

  // Sort: if gridTemplateAreas was found, use visual order from the CSS grid.
  // Otherwise fall back to docIdx → row → fieldIdx (schema array order).
  const fields = fieldEntries
    .sort((a, b) => {
      const va = visualOrderMap.get(a.f.name.toLowerCase())
      const vb = visualOrderMap.get(b.f.name.toLowerCase())

      // Both have visual positions → sort by visual order
      if (va !== undefined && vb !== undefined) return va - vb

      // One has visual position → it comes first
      if (va !== undefined) return -1
      if (vb !== undefined) return  1

      // Neither has visual position → docIdx → row → fieldIdx
      if (a.docIdx !== b.docIdx) return a.docIdx - b.docIdx
      const rowA = a.f.row ?? 0
      const rowB = b.f.row ?? 0
      if (rowA !== rowB) return rowA - rowB
      return a.fieldIdx - b.fieldIdx
    })
    .map(e => e.f)


  const selectParts: string[] = [`t1."${pkCol}" AS "${pkCol}"`]
  const joinParts: string[] = []
  const cols: ColDef[] = []
  let joinIdx = 1

  // A header DC kept in another table (einve: dc4 → shipdet) is a 1:1 row whose own
  // PK (<table>id) holds the master id (server saveExtraHeaderTables) — LEFT JOIN it,
  // so its fields are read from there instead of breaking the query on t1.
  const srcOf = new Map<string, string>()          // field name (lc) → table alias
  {
    const aliasOfTbl = new Map<string, string>()
    nonGridDocs.forEach((doc: any) => {
      const t = String(doc.tableName || '').trim().toLowerCase()
      if (!t || t === tbl || doc.asPopGrid) return
      if (!aliasOfTbl.has(t)) {
        const a = `x${aliasOfTbl.size + 1}`
        aliasOfTbl.set(t, a)
        joinParts.push(`LEFT JOIN "${t}" ${a} ON ${a}."${t}id" = t1."${pkCol}"`)
      }
      for (const f of doc.fields || []) if (f?.name && !srcOf.has(f.name.toLowerCase())) srcOf.set(f.name.toLowerCase(), aliasOfTbl.get(t)!)
    })
    // a field that also exists in the master DC stays on t1
    for (const f of (masterDoc.fields || [])) if (f?.name) srcOf.delete(f.name.toLowerCase())
  }
  const src = (name: string) => srcOf.get(String(name).toLowerCase()) ?? 't1'

  for (const f of fields) {
    const isImg = f.modeOfEntry === 'Image' || f.isImage || f.imgUpload

    const isRef =
      !isImg &&
      f.isReference && f.sql?.sourceField && f.sql?.sourceTable

    if (isRef) {
      const rawTable = String(f.sql.sourceTable)
      const isCrossSchema = rawTable.includes('.')
      // Cross-schema table (e.g. accountsweb.master) — use unquoted schema.table syntax
      // Single-schema table — use quoted identifier
      const refTable = isCrossSchema
        ? rawTable.toLowerCase()
        : rawTable.toLowerCase()
      const refPK = f.sql.sourceField.toLowerCase()
      const displayField = (
        f.sql.fields?.length > 1 ? f.sql.fields[1] : (f.sql.fields?.[0] ?? refPK)
      ).toLowerCase()
      const alias = `j${joinIdx++}`
      const joinTable = isCrossSchema
        ? `${refTable} ${alias}`
        : `"${refTable}" ${alias}`
      joinParts.push(`LEFT JOIN ${joinTable} ON ${src(f.name)}."${f.name}" = ${alias}."${refPK}"`)
      selectParts.push(`${alias}."${displayField}" AS "${f.name}"`)
    } else {
      // Image fields and plain fields are fetched from their DC's table (t1 = master)
      selectParts.push(`${src(f.name)}."${f.name}" AS "${f.name}"`)
    }

    cols.push({
      name: f.name, caption: resolveCaption(f.caption || f.name),
      isNum: f.fieldType === 'numeric',
      isDate: f.fieldType === 'date' || f.fieldType === 'datetime',
      dateMode: f.dateMode,
      timeSeconds: String((f as any).timeFormat ?? '').toUpperCase() === 'HH:MM:SS',
      decimal: f.fieldDecimal ?? 0,
      isImage: isImg,   // ← set image flag
      isBinary: f.fieldType === 'binary',
    })
  }

  // ── Grid image columns (field prop "Show In List View") ──────────────────
  // The list is built from the header DCs, so a photo that lives on a grid row
  // never reaches it. A grid image field marked Show In List View is pulled in
  // as ONE column holding every row's path, comma separated — which the viewer
  // renders as several thumbnails in that cell.
  const gridImgNames = new Set<string>()
  {
    const taken = new Set(cols.map(c => String(c.name).toLowerCase()))
    const scan: string[] = []          // what the scan saw, for the diagnostic below
    let added = 0
    // Every grid DC is scanned, pop-grids (dc3 / dc4 style sub-grids) included:
    // _buildSavePayload writes the master FK on each row of each asGrid doc, so
    // a sub-grid's rows carry "<master>id" exactly like a first-level grid's and
    // the subquery below can reach them straight from the master row.
    const gridDocs = (schema.documents || []).filter((d: any) => d.asGrid || d.asPopGrid)
    for (const gdoc of gridDocs) {
      const gt = String(gdoc.tableName || '').toLowerCase()
      if (!gt) { scan.push(`${gdoc.name}: no tableName`); continue }
      // asPopGrid without asGrid is not saved by that loop, so its rows have no
      // master FK — selecting on it would break the whole list query.
      if (!gdoc.asGrid) { scan.push(`${gdoc.name}: pop grid only, no master key`); continue }
      const gFields: any[] = gdoc.fields || []
      for (const f of gFields) {
        if (!f?.name) continue
        const isImgF = f.modeOfEntry === 'Image' || f.isImage || f.imgUpload
        // the designer only offers the toggle on a character image field, so the
        // flag on its own is enough — a field whose modeOfEntry has since been
        // edited must not silently drop out of the list
        if (!isImgF && !f.showInListView) continue
        if (!f.showInListView) {
          scan.push(`${gdoc.name}.${f.name}: image, showInListView=${JSON.stringify(f.showInListView)}`)
          continue
        }
        const nameLc = String(f.name).toLowerCase()
        if (taken.has(nameLc)) {                  // a header field already owns this name
          scan.push(`${gdoc.name}.${f.name}: skipped — a header field already has this name`)
          continue
        }
        taken.add(nameLc)
        gridImgNames.add(nameLc)
        added++
        // Keep the thumbnails in grid-row order. Every grid table carries its own
        // "<table>id" key — FormService builds rows on exactly that convention —
        // even when the designer never lists it as a field, so it is safe to order
        // by it without finding it in gdoc.fields.
        const ordCol = ` ORDER BY g."${gt}id"`
        // alias in lower case: the loader lower-cases every key of every row,
        // so a column aliased with a capital in it could never be read back
        selectParts.push(
          `(SELECT string_agg(g."${f.name}", ',' ${ordCol}) FROM "${gt}" g ` +
          `WHERE g."${pkCol}" = t1."${pkCol}" ` +
          `AND g."${f.name}" IS NOT NULL AND TRIM(g."${f.name}") <> '') AS "${nameLc}"`
        )
        cols.push({
          name: nameLc, caption: resolveCaption(f.caption || f.name),
          isNum: false, isDate: false, decimal: 0,
          isImage: true, isBinary: false,
        })
        console.info(`[ListView] grid image column "${nameLc}" from ${gdoc.name} ("${gt}") — Show In List View`)
      }
    }
    // Always report the scan, so a run that produced no column still says why.
    console.info(
      `[ListView] grid image scan: ${gridDocs.length} grid DC(s) ` +
      `[${gridDocs.map((d: any) => `${d.name}/${d.tableName}`).join(', ') || 'none'}], ` +
      `${added} column(s) added` +
      (scan.length ? ` — not used: ${scan.join(' | ')}` : ''),
    )
  }

  // ── Column order: photos first ───────────────────────────────────────────
  // The list reads best with the pictures on the left, so the columns are
  // banded: the header DC's image fields, then the grid DC's image columns,
  // then everything else. Inside each band the form's own field order is kept
  // (Array.prototype.sort is stable), so this only moves the images forward —
  // it never reshuffles the rest.
  {
    const bandOf = (name: string, isImage: boolean) =>
      !isImage ? 2 : gridImgNames.has(String(name).toLowerCase()) ? 1 : 0
    cols.sort((a, b) => bandOf(a.name, a.isImage) - bandOf(b.name, b.isImage))

    // Keep the SELECT list in the same order — the primary key stays first, and
    // a part whose alias is not a visible column (there are none yet at this
    // point) sorts with the plain columns rather than jumping to the front.
    const bandByAlias = new Map(cols.map(c => [c.name.toLowerCase(), bandOf(c.name, c.isImage)]))
    const head = selectParts[0]
    const rest = selectParts.slice(1)
    rest.sort((a, b) => {
      const alias = (p: string) => (p.match(/AS "([^"]+)"$/i)?.[1] ?? '').toLowerCase()
      return (bandByAlias.get(alias(a)) ?? 2) - (bandByAlias.get(alias(b)) ?? 2)
    })
    selectParts.length = 0
    selectParts.push(head, ...rest)
  }

  // ── Inject delCtrl / readonlyCtrl-referenced fields into SELECT ──────────
  // Fields referenced in delCtrl or readonlyCtrl that are hidden (hidden:true)
  // are skipped by the field loop above, arriving as undefined in the list row.
  // evalCtrlExpr then evaluates incorrectly (delete allowed / readonly ignored).
  // Fix: add them to selectParts so the value is fetched — but NOT to cols,
  // so they never appear as visible table columns.
  const _ctrlExprs = [schema.delCtrl, schema.readonlyCtrl].filter(Boolean).join(' ')
  if (_ctrlExprs.trim()) {
    const allDocFields = nonGridDocs.flatMap((d: any) => d.fields ?? [])
    const tokens: string[] = (_ctrlExprs.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g) ?? [])
    const alreadySelected = new Set(
      selectParts
        .map((p: string) => { const m = p.match(/AS "([^"]+)"$/i); return m ? m[1].toLowerCase() : '' })
        .filter(Boolean)
    )
    for (const token of tokens) {
      const lc = token.toLowerCase()
      if (alreadySelected.has(lc)) continue
      const fSchema = allDocFields.find((f: any) => f.name?.toLowerCase() === lc && f.saveControl)
      if (!fSchema) continue
      selectParts.push(`${src(fSchema.name)}."${fSchema.name}" AS "${fSchema.name}"`)
      alreadySelected.add(lc)
    }
  }

  // Extract named param names from filterData (e.g. ":login_company")
  // Keep :paramname syntax — the /query route handles :name → $N replacement.
  const filterParams: string[] = []
  const filterClause = schema.filterData
    ? ' AND (' + schema.filterData.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_: string, name: string) => {
        if (!filterParams.includes(name)) filterParams.push(name)
        return `:${name}`   // keep as-is; server replaces :name → $N
      }) + ')'
    : ''
  const sql = [
    `SELECT ${selectParts.join(', ')}, t1."createdby", t1."createdon", t1."updateby", t1."updateon"`,
    `FROM "${tbl}" t1`,
    ...joinParts,
    `WHERE t1."tsid" = :tsid${filterClause}`,
    `ORDER BY t1."${pkCol}" DESC`,
    `LIMIT :lv_limit`,
  ].join(' ')

  return { sql, cols, filterParams }
}


// ── Export to CSV/Excel ───────────────────────────────────────────────────────
function exportToExcel(rows: any[], cols: ColDef[], visibleCols: Set<string>, schemaName: string) {
  // Exclude image columns from CSV export
  const visCols = cols.filter(c => visibleCols.has(c.name) && !c.isImage)
  const header = visCols.map(c => `"${c.caption.replace(/"/g, '""')}"`).join(',')
  const body = rows.map(row =>
    visCols.map(c => {
      const v = fmtCell(row[c.name], c)
      return `"${String(v === '—' ? '' : v).replace(/"/g, '""')}"`
    }).join(',')
  ).join('\n')
  const csv = '\uFEFF' + header + '\n' + body
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${schemaName.trim()}_${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

// ── Format cell ───────────────────────────────────────────────────────────────
function fmtCell(val: any, col: ColDef): string {
  if (col.isImage) return ''   // images rendered separately in JSX
  if (col.isBinary) {
    if (val === null || val === undefined || val === '') return 'No'
    return (val === true || val === 1 || val === '1' || val === 'true' || val === 'T' || val === 'Y') ? 'Yes' : 'No'
  }
  if (val === null || val === undefined || val === '') return '—'
  if (col.isDate) {
    if (col.dateMode === 'time') return timeText(val, !!col.timeSeconds)
    const d = new Date(val)
    if (isNaN(d.getTime())) return String(val)
    const dd = d.getDate().toString().padStart(2, '0')
    const mm = (d.getMonth() + 1).toString().padStart(2, '0')
    const yy = d.getFullYear()
    const hh = d.getHours().toString().padStart(2, '0')
    const mi = d.getMinutes().toString().padStart(2, '0')
    if (col.dateMode === 'time') return `${hh}:${mi}`
    if (col.dateMode === 'datetime') return `${dd}/${mm}/${yy} ${hh}:${mi}`
    return `${dd}/${mm}/${yy}`
  }
  if (col.isNum) {
    const n = Number(val)
    if (isNaN(n)) return String(val)
    const dec = col.decimal ?? 0
    return new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    }).format(n)
  }
  return String(val)
}

// ── Toolbar button — matches FormToolbar exactly ──────────────────────────────
function TBtn({ label, icon, onClick, active = false, danger = false, disabled = false, loading = false, title }: {
  label: string; icon?: string; onClick: () => void
  active?: boolean; danger?: boolean; disabled?: boolean; loading?: boolean; title?: string
}) {
  const primary = getPrimary()
  const bg = danger ? (active ? '#fef2f2' : '#fff')
    : active ? `${primary}15` : '#fff'
  const border = danger ? '#fca5a5' : active ? primary : '#d1d5db'
  const color = danger ? '#dc2626' : active ? primary : '#374151'

  return (
    <button onClick={onClick} disabled={disabled || loading} title={title}
      style={{
        display: 'flex', alignItems: 'center', gap: 5,
        padding: '5px 13px', borderRadius: 5,
        border: `1px solid ${disabled ? '#e5e7eb' : border}`,
        background: disabled ? '#f9fafb' : bg,
        color: disabled ? '#d1d5db' : color,
        fontSize: 12, fontWeight: 500, fontFamily: 'Outfit, sans-serif',
        whiteSpace: 'nowrap', transition: 'all .12s',
        cursor: disabled || loading ? 'not-allowed' : 'pointer',
        userSelect: 'none', opacity: disabled ? 0.7 : 1,
      }}
      onMouseEnter={e => {
        if (disabled || loading) return
          ; (e.currentTarget as HTMLElement).style.background = danger ? '#fef2f2' : `${primary}12`
          ; (e.currentTarget as HTMLElement).style.borderColor = danger ? '#fca5a5' : primary
      }}
      onMouseLeave={e => {
        if (disabled || loading) return
          ; (e.currentTarget as HTMLElement).style.background = bg
          ; (e.currentTarget as HTMLElement).style.borderColor = disabled ? '#e5e7eb' : border
      }}
    >
      {loading && (
        <span style={{ width: 11, height: 11, border: '2px solid #d1d5db', borderTopColor: danger ? '#dc2626' : primary, borderRadius: '50%', display: 'inline-block', animation: 'spin .6s linear infinite', flexShrink: 0 }} />
      )}
      {!loading && icon && <span style={{ fontSize: 13 }}>{icon}</span>}
      {label}
    </button>
  )
}

// ── Sort arrows ───────────────────────────────────────────────────────────────
function SortArrows({ col, sortCol, sortDir }: { col: string; sortCol: string; sortDir: SortDir }) {
  const active = sortCol === col
  return (
    <span style={{ marginLeft: 5, display: 'inline-flex', flexDirection: 'column', gap: 1, verticalAlign: 'middle', opacity: active ? 1 : 0.4 }}>
      <svg width="6" height="4" viewBox="0 0 6 4">
        <path d="M3 0L6 4H0z" fill={active && sortDir === 'asc' ? '#fff' : 'rgba(255,255,255,0.6)'} />
      </svg>
      <svg width="6" height="4" viewBox="0 0 6 4">
        <path d="M3 4L0 0H6z" fill={active && sortDir === 'desc' ? '#fff' : 'rgba(255,255,255,0.6)'} />
      </svg>
    </span>
  )
}

// ── Binary value pill (Yes / No) ──────────────────────────────────────────────
function BinaryTag({ yes }: { yes: boolean }) {
  const bg = yes ? '#dcfce7' : '#f3f4f6'
  const color = yes ? '#15803d' : '#6b7280'
  const border = yes ? '#86efac' : '#d1d5db'
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4,
      padding: '2px 8px', borderRadius: 999,
      fontSize: 11, fontWeight: 600, fontFamily: 'Outfit, sans-serif',
      background: bg, color, border: `1px solid ${border}`,
      lineHeight: '14px', whiteSpace: 'nowrap',
    }}>
      <span style={{ fontSize: 9 }}>{yes ? '●' : '○'}</span>
      {yes ? 'Yes' : 'No'}
    </span>
  )
}

function isBinaryYes(val: any): boolean {
  return val === true || val === 1 || val === '1' || val === 'true' || val === 'T' || val === 'Y'
}

// ── Column visibility panel ───────────────────────────────────────────────────
function ColVisPanel({ cols, visible, onChange, onClose }: {
  cols: ColDef[]; visible: Set<string>
  onChange: (name: string, show: boolean) => void; onClose: () => void
}) {
  const primary = getPrimary()
  return (
    <>
      {/* Backdrop */}
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'rgba(0,0,0,0.2)' }} />
      {/* Popover */}
      <div style={{
        position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
        zIndex: 300, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10,
        boxShadow: '0 16px 48px rgba(0,0,0,0.18)', width: 300,
        fontFamily: 'Outfit, sans-serif', overflow: 'hidden',
      }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1px solid #f3f4f6', background: '#f9fafb' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Columns</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => cols.forEach(c => onChange(c.name, true))}
            style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, border: `1px solid ${primary}`, background: 'transparent', color: primary, cursor: 'pointer', fontFamily: 'Outfit, sans-serif' }}>Show All</button>
          <button onClick={() => cols.forEach(c => onChange(c.name, false))}
            style={{ fontSize: 11, padding: '2px 8px', borderRadius: 4, border: '1px solid #d1d5db', background: 'transparent', color: '#6b7280', cursor: 'pointer', fontFamily: 'Outfit, sans-serif' }}>Hide All</button>
          <button onClick={onClose} style={{ fontSize: 14, padding: '0 4px', border: 'none', background: 'none', color: '#9ca3af', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>
      </div>
      <div style={{ maxHeight: 340, overflowY: 'auto', padding: '6px 0' }}>
        {cols.map(c => {
          const isVis = visible.has(c.name)
          return (
            <label key={c.name}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 14px', cursor: 'pointer' }}
              onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f9fafb'}
              onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}
            >
              <div onClick={() => onChange(c.name, !isVis)}
                style={{ width: 32, height: 18, borderRadius: 9, flexShrink: 0, background: isVis ? primary : '#d1d5db', position: 'relative', transition: 'background .15s', cursor: 'pointer' }}>
                <div style={{ position: 'absolute', top: 2, left: isVis ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: '#fff', transition: 'left .15s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)' }} />
              </div>
              <span style={{ fontSize: 12, color: isVis ? '#111827' : '#9ca3af', fontWeight: isVis ? 500 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {c.caption}
                {c.isImage && <span style={{ marginLeft: 4, fontSize: 10, color: '#9ca3af' }}>📷</span>}
              </span>
            </label>
          )
        })}
      </div>
      </div>
    </>
  )
}

// ── Pagination button ─────────────────────────────────────────────────────────
function PagBtn({ label, onClick, active = false, disabled = false, title }: {
  label: string; onClick: () => void; active?: boolean; disabled?: boolean; title?: string
}) {
  const primary = getPrimary()
  return (
    <button onClick={onClick} disabled={disabled} title={title}
      style={{
        minWidth: 30, height: 28, padding: '0 8px', borderRadius: 5,
        border: `1px solid ${active ? primary : disabled ? '#e5e7eb' : '#d1d5db'}`,
        background: active ? primary : disabled ? '#f9fafb' : '#fff',
        color: active ? '#fff' : disabled ? '#d1d5db' : '#374151',
        fontSize: 13, fontWeight: active ? 600 : 400,
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontFamily: 'Outfit, sans-serif', transition: 'all .1s',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
      onMouseEnter={e => {
        if (disabled || active) return
        ;(e.currentTarget as HTMLElement).style.borderColor = primary
        ;(e.currentTarget as HTMLElement).style.color = primary
      }}
      onMouseLeave={e => {
        if (disabled || active) return
        ;(e.currentTarget as HTMLElement).style.borderColor = '#d1d5db'
        ;(e.currentTarget as HTMLElement).style.color = '#374151'
      }}
    >{label}</button>
  )
}

type RowStatus = 'deleting' | 'deleted' | 'error'

// ── Main component ────────────────────────────────────────────────────────────
export default function ListViewMode({ onSelect }: Props) {
  const svc = useFormState()
  const schema = svc.schema

  const [records, setRecords] = useState<any[]>([])
  const [loading, setLoading] = useState(false)
  const [loadLimit, setLoadLimit] = useState<number>(1000)   // 1000 | 2000 | ... | Infinity
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [sortCol, setSortCol] = useState('')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [filterRow, setFilterRow] = useState(false)
  const [colFilters, setColFilters] = useState<Record<string, ColFilter>>({})

  // Funnel popup state
  const [openFilterCol, setOpenFilterCol] = useState<string | null>(null)
  const filterAnchors = useRef<Record<string, HTMLButtonElement | null>>({})

  // Selection
  const [selected, setSelected] = useState<Set<number>>(new Set())

  // Bulk operation state
  const [rowStatus, setRowStatus] = useState<Record<number, RowStatus>>({})
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)

  // Column visibility
  const [showColPanel, setShowColPanel] = useState(false)
  const [visibleCols, setVisibleCols] = useState<Set<string> | null>(null)
  // Per-column width in px, set by dragging a header's right edge
  const [colW, setColW] = useState<Record<string, number>>({})
  const colPanelRef = useRef<HTMLDivElement>(null)

  // Mobile detection - starts as card on mobile, table on desktop; user can toggle
  const [cardView, setCardView] = useState(window.innerWidth <= 900)
  useEffect(() => {
    const h = () => {
      const mobile = window.innerWidth <= 900
      if (mobile) setCardView(true) // auto-switch to card on mobile resize
    }
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  const showCards = cardView

  // Pagination
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 25

  const { sql, cols, filterParams } = useMemo(() => buildListQuery(schema, (svc as any).appVars ?? {}), [schema, svc])

  const headerDoc = schema.documents.find((d: any) => !d.asGrid)
  const tbl = headerDoc?.tableName ?? schema.name.trim()
  const pkCol = `${tbl}id`
  const formName = schema.name.trim()

  const getRowId = (row: any): number =>
    Number(row[pkCol] ?? row[pkCol.toUpperCase()] ?? row['recid'] ?? 0)

  // ── Load ──────────────────────────────────────────────────────────────────
  const load = () => {
    if (!sql) { setLoading(false); return }
    setLoading(true)
    setSelected(new Set())
    setRowStatus({})

    // Build named params object for the /query route's :name → $N replacement.
    // Always include tsid; resolve filterData params (e.g. login_company) from appVars.
    const appVars: Record<string, any> = (svc as any).appVars ?? {}
    const params: Record<string, any> = {
      tsid: schema.name.trim(),
      lv_limit: isFinite(loadLimit) ? loadLimit : 999999999,
    }
    for (const paramName of filterParams) {
      params[paramName] = appVars[paramName]
        ?? appVars[paramName.toLowerCase()]
        ?? (paramName.toLowerCase() === 'username' ? appVars['user_name'] ?? appVars['login_user'] : undefined)
        ?? null
    }

    // canAll=false → inject WHERE clause to filter by current user's records
    const canAll = (svc as any).permCanAll
    let filteredSql = sql
    let filteredParams = { ...params }
    if (!canAll) {
      const currentUser = String(appVars['username'] ?? appVars['login_user'] ?? '').trim()
      if (currentUser) {
        filteredParams = { ...filteredParams, __canall_user: currentUser }
        // Inject before ORDER BY / LIMIT, after existing WHERE or as new WHERE
        const upper = filteredSql.toUpperCase()
        const orderIdx = upper.lastIndexOf('ORDER BY')
        const limitIdx = upper.lastIndexOf('LIMIT')
        const insertIdx = orderIdx > 0 ? orderIdx : limitIdx > 0 ? limitIdx : filteredSql.length
        const beforeInsert = filteredSql.slice(0, insertIdx).trimEnd()
        const afterInsert  = filteredSql.slice(insertIdx)
        const hasWhere = upper.slice(0, insertIdx).includes('WHERE')
        const userClause = hasWhere
          ? ` AND (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
          : ` WHERE (t1."createdby" = :__canall_user OR t1."username" = :__canall_user) `
        filteredSql = beforeInsert + userClause + afterInsert
      }
    }
    // Table Partition filter (Form Properties): only the current partition value (e.g. login_finyear)
    ;({ sql: filteredSql, params: filteredParams } = withPartitionFilter(filteredSql, filteredParams, svc))
    queryData(svc.appName, filteredSql, filteredParams)
      .then(res => {
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        setRecords(rows.map(r => {
          const out: any = {}
          for (const k of Object.keys(r)) out[k.toLowerCase()] = r[k]
          return out
        }))
      })
      .catch(e => toast.error(e.message || 'Failed to load'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { load() }, [sql, loadLimit])

  // All columns visible to begin with — and a column that appears LATER (the
  // screen was edited, e.g. a grid photo was given Show In List View) is shown
  // too. Without this the set is built once and anything added afterwards stays
  // invisible until the whole page is reloaded. Columns the user turned off by
  // hand are remembered, because only names never seen before are added.
  const seenColsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!cols.length) return
    const fresh = cols.map(c => c.name).filter(n => !seenColsRef.current.has(n))
    if (!fresh.length) return
    fresh.forEach(n => seenColsRef.current.add(n))
    setVisibleCols(prev => {
      if (!prev) return new Set(cols.map(c => c.name))
      const next = new Set(prev)
      fresh.forEach(n => next.add(n))
      return next
    })
  }, [cols])

  // Reset page on filter/search/sort change
  useEffect(() => { setPage(1) }, [search, colFilters, sortCol, sortDir])

  // ── Sort ──────────────────────────────────────────────────────────────────
  const handleSort = (col: string) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortCol(col); setSortDir('asc') }
  }

  // ── Filter + sort ─────────────────────────────────────────────────────────
  const displayed = useMemo(() => {
    let rows = [...records]
    if (search) {
      const q = search.toLowerCase()
      // skip image cols from text search
      rows = rows.filter(r => cols.filter(c => !c.isImage).some(c => String(r[c.name] ?? '').toLowerCase().includes(q)))
    }
    // Per-column filters (mode-based value + checkbox selection)
    const activeFilterEntries = Object.entries(colFilters).filter(([, f]) => isFilterActive(f))
    if (activeFilterEntries.length > 0) {
      rows = rows.filter(r =>
        activeFilterEntries.every(([colName, f]) => {
          const cd = cols.find(c => c.name === colName)
          if (!cd) return true
          return applyColFilter(fmtCell(r[colName], cd), f, cd)
        })
      )
    }
    if (sortCol) {
      const cd = cols.find(c => c.name === sortCol)
      rows.sort((a, b) => {
        const av = a[sortCol] ?? '', bv = b[sortCol] ?? ''
        const cmp = cd?.isNum
          ? Number(av) - Number(bv)
          : cd?.isDate
            ? new Date(av).getTime() - new Date(bv).getTime()
            : String(av).localeCompare(String(bv))
        return sortDir === 'asc' ? cmp : -cmp
      })
    }
    return rows
  }, [records, search, colFilters, sortCol, sortDir, cols])

  // Pagination slice
  const totalPages = Math.max(1, Math.ceil(displayed.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageRows = displayed.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  // Visible columns
  const effectiveVisible = visibleCols ?? new Set(cols.map(c => c.name))
  const AUDIT_COLS: ColDef[] = [
    { name: 'createdby', caption: 'Created By', isNum: false, isDate: false, isImage: false, isBinary: false, decimal: 0 },
    { name: 'createdon', caption: 'Created On', isNum: false, isDate: true,  dateMode: 'datetime', isImage: false, isBinary: false, decimal: 0 },
    { name: 'updateby',  caption: 'Updated By', isNum: false, isDate: false, isImage: false, isBinary: false, decimal: 0 },
    { name: 'updateon',  caption: 'Updated On', isNum: false, isDate: true,  dateMode: 'datetime', isImage: false, isBinary: false, decimal: 0 },
  ]
  const auditCols = AUDIT_COLS.filter(c => effectiveVisible.has(c.name))
  const visCols = [...cols.filter(c => effectiveVisible.has(c.name)), ...auditCols]

  // ── Selection helpers ─────────────────────────────────────────────────────

  const delCtrlExpr     = svc.schema.delCtrl
  const readonlyCtrlExpr = svc.schema.readonlyCtrl
  const deleteEnabled   = svc.enableDelete

  const isRowDeletable = (row: any): boolean => {
    if (!deleteEnabled) return false
    // If readonlyCtrl marks this row as readonly, delete is also not allowed —
    // same as page view where setReadOnly(true) disables the Delete button.
    if (readonlyCtrlExpr?.trim() && evalCtrlExpr(readonlyCtrlExpr, row)) return false
    // delCtrl: explicit delete-lock expression
    if (!delCtrlExpr || !delCtrlExpr.trim()) return true
    return evalCtrlExpr(delCtrlExpr, row)
  }

  // lockedCount: rows that cannot be deleted (readonly or delete-locked per-row)
  const lockedCount = !deleteEnabled ? selected.size
    : Array.from(selected).filter(id => {
      const row = records.find(r => getRowId(r) === id)
      return row ? !isRowDeletable(row) : true
    }).length

  // canBulkDelete: true as long as at least one selected row is deletable.
  // Locked rows are skipped inside handleBulkDelete — partial delete is allowed.
  const canBulkDelete = deleteEnabled && lockedCount < selected.size

  const handleBulkDelete = async () => {
    if (!selected.size) return
    if (!canBulkDelete) { toast.error('Delete is not allowed for this form'); return }
    setConfirmDel(false)
    setBulkDeleting(true)

    const ids = Array.from(selected)
    const resultMap = new Map<number, RowStatus>()
    let okCount = 0, errCount = 0, lockedCount = 0
    const errorMessages: string[] = []

    for (const id of ids) {
      const row = records.find(r => getRowId(r) === id)
      if (row && !isRowDeletable(row)) {
        resultMap.set(id, 'error')
        setRowStatus(prev => ({ ...prev, [id]: 'error' }))
        errCount++
        continue
      }

      // ── Load full record data + run OnBeforeDelete scheme actions ───────────
      // _loadValuesForId fetches the complete record (header + grid rows) silently:
      //   1. Populates svc.values so field proxies work in OnBeforeDelete scripts.
      //   2. Populates svc.dbOriginal so _executeSDMapDelete has the full data
      //      needed to build the cross-app sdMap delete payload.
      // Always load — even when no OnBeforeDelete actions — so sdMap always works.
      const hasSdMap = ((svc.schema as any).sdMap?.length ?? 0) > 0
      const hasOnBeforeDelete = svc.schema?.action?.some((a: any) => a.event === 4)
      if (hasSdMap || hasOnBeforeDelete) {
        try {
          await (svc as any)._loadValuesForId?.(id)
        } catch { /* non-fatal — proceed */ }
      }
      if (hasOnBeforeDelete) {
        try {
          const proceed = await (svc as any).runSchemeActions(4) // 4 = OnBeforeDelete
          if (proceed === false) {
            // OnBeforeDelete returned false — record is locked by business rule
            resultMap.set(id, 'error')
            setRowStatus(prev => ({ ...prev, [id]: 'error' }))
            errCount++
            lockedCount++
            continue
          }
        } catch { /* non-fatal — proceed */ }
      }

      setRowStatus(prev => ({ ...prev, [id]: 'deleting' }))
      try {
        const res = await apiInstance.delete(
          `/api/app-users/${svc.appName}/form/${formName}/${id}`,
          { data: [] }
        )
        if (res.data?.status === false)
          throw new Error(res.data?.error?.errMessage || 'Delete failed')

        // ── Post-delete hooks (mirrors deleteForm()) ──────────────────────
        // 1. sdMap: the SERVER takes back what the record's maps added, inside the delete
        //    transaction — no second reversal from here (it would subtract twice)

        // 2. Attachments folder cleanup
        try {
          await apiInstance.delete(
            `/api/app-users/${svc.appName}/forms/${formName}/${id}/attachments`
          )
        } catch { /* attachments folder may not exist — non-fatal */ }

        resultMap.set(id, 'deleted')
        setRowStatus(prev => ({ ...prev, [id]: 'deleted' }))
        okCount++
      } catch (e: any) {
        resultMap.set(id, 'error')
        setRowStatus(prev => ({ ...prev, [id]: 'error' }))
        errCount++
        // Capture server error message to show user
        const serverMsg = e?.response?.data?.error?.errMessage
          || e?.response?.data?.message
          || e?.message
          || 'Delete failed'
        errorMessages.push(serverMsg)
      }
    }

    await new Promise(r => setTimeout(r, 700))
    setRecords(prev => prev.filter(r => {
      const id = getRowId(r)
      if (!resultMap.has(id)) return true
      return resultMap.get(id) === 'error'
    }))

    setSelected(new Set())
    setRowStatus({})
    setBulkDeleting(false)

    const total = okCount + errCount
    const serverErrCount = errCount - lockedCount  // errors NOT from OnBeforeDelete

    if (okCount > 0 && errCount > 0) {
      // Mixed: some deleted, some blocked/errored
      const parts = []
      if (lockedCount > 0)     parts.push(`${lockedCount} locked`)
      if (serverErrCount > 0)  parts.push(`${serverErrCount} error`)
      toast.success(`${okCount} of ${total} deleted (${parts.join(', ')})`)
    } else if (okCount > 0) {
      toast.success(`${okCount} record${okCount > 1 ? 's' : ''} deleted`)
    } else if (lockedCount > 0 && serverErrCount === 0) {
      // All blocked by OnBeforeDelete — alert already shown per record
      if (total > 1) toast.error(`${lockedCount} record${lockedCount > 1 ? 's' : ''} locked — delete not allowed`)
    } else if (serverErrCount > 0) {
      // Show server error message
      const uniqueErrors = [...new Set(errorMessages)]
      const errMsg = uniqueErrors.length === 1
        ? uniqueErrors[0]
        : `${serverErrCount} record${serverErrCount > 1 ? 's' : ''} failed — ${uniqueErrors[0]}`
      toast.error(errMsg, { duration: 6000 })
    }
  }

  const handleEditSelected = () => {
    const ids = Array.from(selected)
    if (!ids.length) return
    const orderedIds = displayed.map(r => getRowId(r))
    onSelect(ids[0], orderedIds)
  }

  const primary = getPrimary()

  if (loading) return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, background: '#fff' }}>
      <div style={{ width: 26, height: 26, border: '3px solid #e5e7eb', borderTopColor: primary, borderRadius: '50%', animation: 'spin .7s linear infinite' }} />
      <span style={{ fontSize: 12, color: '#6b7280', fontFamily: 'Outfit, sans-serif' }}>Loading records...</span>
    </div>
  )

  const selCount = selected.size

  // ── Column resize ──────────────────────────────────────────────────────
  // A width set here wins over the column's default. Dragging the handle on a
  // header's right edge sets it; double-clicking the handle clears it again.
  const defaultColW = (c: ColDef) => c.isImage ? 80 : 140
  const sizedCell = (c: ColDef): CSSProperties => {
    const w = colW[c.name]
    return w
      ? { width: w, minWidth: w, maxWidth: w, overflow: 'hidden', textOverflow: 'ellipsis' }
      : { minWidth: defaultColW(c) }
  }
  const startResize = (e: ReactMouseEvent<HTMLDivElement>, name: string) => {
    e.preventDefault()
    e.stopPropagation()                         // never sort on a resize drag
    const th = e.currentTarget.parentElement as HTMLElement | null
    const startW = th?.offsetWidth ?? 140
    const startX = e.clientX
    const move = (ev: MouseEvent) =>
      setColW(prev => ({ ...prev, [name]: Math.max(56, startW + (ev.clientX - startX)) }))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }
  const resetWidth = (name: string) =>
    setColW(prev => { const n = { ...prev }; delete n[name]; return n })

  // Alternate row colour, drawn from the theme's primary at a low alpha so it
  // stays a light tint of whatever colour the app is themed with.
  const zebra = (i: number) => (i % 2 ? `${primary}0d` : '#ffffff')

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#fff', fontFamily: 'Outfit, sans-serif' }}>

      <style>{`
        .css-lv::-webkit-scrollbar { width: 8px; height: 8px; }
        .css-lv::-webkit-scrollbar-track { background: #f1f5f9; }
        .css-lv::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }
        .css-lv::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
        .css-lv::-webkit-scrollbar-corner { background: #f1f5f9; }
        @keyframes spin { to { transform: rotate(360deg) } }

        /* ── Grid lines ───────────────────────────────────────────────────
           Every cell gets a right edge; the row's own border-bottom draws the
           horizontal one. The header keeps a lighter divider so the lines do
           not cut through the solid theme colour. */
        .css-lv-tbl td, .css-lv-tbl th { border-right: 1px solid #e8ebef; }
        .css-lv-tbl thead th { border-right-color: rgba(255,255,255,.28); }
        .css-lv-tbl td:last-child, .css-lv-tbl th:last-child { border-right: none; }

        /* ── Cursor-move highlight ────────────────────────────────────────
           The row under the pointer lifts to a stronger tint. !important is
           needed because the zebra colour is an inline style on the row, and
           targeting the cells carries it into the two sticky columns too. */
        .css-lv-tbl tbody tr:hover > td { background: ${primary}24 !important; }
        .css-lv-tbl tbody tr { cursor: default; }

        /* A column being dragged must not also select text or sort. */
        .css-lv-rsz { position: absolute; top: 0; right: -3px; width: 7px; height: 100%;
          cursor: col-resize; z-index: 4; user-select: none; }
        .css-lv-rsz::after { content: ''; position: absolute; top: 6px; bottom: 6px; left: 3px;
          width: 1px; background: rgba(255,255,255,.45); }
        .css-lv-rsz:hover::after { background: #fff; width: 2px; }
      `}</style>

      {/* ── Toolbar ── */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: showCards ? 4 : 8,
        flexShrink: 0, padding: showCards ? '0 8px' : '0 16px',
        minHeight: 44, borderBottom: '1px solid #e5e7eb', background: '#fff',
        overflowX: 'auto', flexWrap: 'nowrap',
      }}>
        {/* Record count — short on mobile */}
        <span style={{ fontSize: showCards ? 11 : 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace", flexShrink: 0, whiteSpace: 'nowrap' }}>
          {selCount > 0
            ? <><b style={{ color: primary }}>{selCount}</b>{!showCards && <> / {displayed.length} selected</>}</>
            : <><b>{displayed.length}</b>{!showCards && (displayed.length !== records.length ? `/${records.length}` : ' rec')}{showCards && ' rec'}</>
          }
        </span>

        {selCount > 0 && (
          <>
            <div style={{ width: 1, height: 20, background: '#e5e7eb', flexShrink: 0 }} />
            <TBtn icon="✏️" label={showCards ? '' : `Edit${selCount === 1 ? '' : ` (${selCount})`}`} title={`Edit (${selCount})`} onClick={handleEditSelected} active />
            {deleteEnabled ? (
              !confirmDel ? (
                <TBtn icon="🗑" label={showCards ? '' : (lockedCount > 0 ? `Delete (${selCount - lockedCount}/${selCount})` : `Delete (${selCount})`)}
                  title={lockedCount > 0 ? `${lockedCount} row${lockedCount > 1 ? 's' : ''} locked` : `Delete (${selCount})`}
                  onClick={() => setConfirmDel(true)} danger disabled={bulkDeleting || selCount === lockedCount} />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: '#fef2f2', border: '1px solid #fca5a5' }}>
                  <span style={{ fontSize: 12, color: '#dc2626', fontWeight: 500 }}>
                    Delete {selCount - lockedCount} of {selCount} record{selCount > 1 ? 's' : ''}
                    {lockedCount > 0 && <span style={{ color: '#b45309', marginLeft: 4 }}>({lockedCount} locked)</span>}?
                  </span>
                  <button onClick={handleBulkDelete} style={{ padding: '3px 10px', borderRadius: 4, border: 'none', background: '#dc2626', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Outfit, sans-serif' }}>Yes, Delete</button>
                  <button onClick={() => setConfirmDel(false)} style={{ padding: '3px 10px', borderRadius: 4, border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', fontSize: 12, cursor: 'pointer', fontFamily: 'Outfit, sans-serif' }}>Cancel</button>
                </div>
              )
            ) : (
              <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 10px', borderRadius: 20, background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', flexShrink: 0, whiteSpace: 'nowrap' }}>🔒 Delete Locked</span>
            )}
            <TBtn label="Clear" onClick={() => { setSelected(new Set()); setConfirmDel(false) }} />
          </>
        )}

        <div style={{ position: 'relative', width: showCards ? 130 : 220, flexShrink: 0 }}>
          <span style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', fontSize: 12, color: '#9ca3af', pointerEvents: 'none' }}>🔍</span>
          <input value={searchInput} onChange={e => setSearchInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') setSearch(searchInput) }}
            onBlur={e => { setSearch(searchInput); e.currentTarget.style.borderColor = '#d1d5db' }}
            onFocus={e => e.currentTarget.style.borderColor = primary}
            placeholder="Search all columns..."
            style={{ width: '100%', padding: '5px 26px 5px 28px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff', fontSize: 12, color: '#374151', outline: 'none', fontFamily: 'Outfit, sans-serif', boxSizing: 'border-box', transition: 'border-color .15s' }}
          />
          {searchInput && (
            <button onClick={() => { setSearchInput(''); setSearch('') }}
              style={{ position: 'absolute', right: 7, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 12, lineHeight: 1, padding: 0 }}>✕</button>
          )}
        </div>

        <TBtn icon="⊟" label={showCards ? '' : 'Filter'}
          active={filterRow || Object.keys(colFilters).length > 0}
          onClick={() => { setFilterRow(v => !v); if (filterRow) setColFilters({}) }}
          title="Filter" />
        <TBtn icon="↺" label={showCards ? '' : 'Refresh'} onClick={load} title="Refresh" />
        {!showCards && <TBtn icon="⬇" label="Export" onClick={() => exportToExcel(displayed, cols, effectiveVisible, formName)} title="Export to Excel (.csv)" />}

        <div ref={colPanelRef} style={{ position: 'relative' }}>
          <TBtn icon="▤" label={showCards ? '' : `Columns${effectiveVisible.size < cols.length ? ` (${effectiveVisible.size}/${cols.length})` : ''}`}
            active={showColPanel} onClick={() => setShowColPanel(v => !v)} title="Columns" />
          {showColPanel && (
            <ColVisPanel cols={[...cols, ...AUDIT_COLS]} visible={effectiveVisible}
              onChange={(name, show) => setVisibleCols(prev => {
                const s = new Set(prev ?? cols.map(c => c.name))
                show ? s.add(name) : s.delete(name); return s
              })}
              onClose={() => setShowColPanel(false)}
            />
          )}
        </div>

        <div style={{ flex: 1 }} />
        {/* Card / Table toggle */}
        <button
          onClick={() => setCardView(v => !v)}
          title={cardView ? 'Table View' : 'Card View'}
          style={{
            display: 'flex', alignItems: 'center', gap: 4,
            padding: showCards ? '4px 8px' : '4px 10px', borderRadius: 5, fontSize: 12,
            border: `1px solid ${cardView ? primary : '#d1d5db'}`,
            background: cardView ? `${primary}15` : '#fff',
            color: cardView ? primary : '#374151',
            cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
            fontWeight: 500, transition: 'all .12s', flexShrink: 0,
          }}>
          {cardView ? (showCards ? '☰' : '☰ Table') : (showCards ? '⊞' : '⊞ Cards')}
        </button>
        {!svc.isFormViewHidden() && (
          <TBtn icon="←" label={showCards ? '' : 'Form View'} title="Form View" onClick={async () => { await svc.newForm(); svc.setFormMode('page') }} />
        )}
      </div>

      {/* ── Card Filter Panel (mobile) ── */}
      {showCards && filterRow && (
        <div style={{
          flexShrink: 0, borderBottom: '1px solid #e5e7eb',
          background: '#f8fafc', padding: '8px 10px',
          display: 'flex', flexDirection: 'column', gap: 6,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Filters</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {Object.keys(colFilters).length > 0 && (
                <button onClick={() => setColFilters({})}
                  style={{ fontSize: 11, color: primary, background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontFamily: 'Outfit, sans-serif' }}>
                  Clear all
                </button>
              )}
              <button onClick={() => setFilterRow(false)}
                style={{ fontSize: 15, color: '#9ca3af', background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', lineHeight: 1 }}
                title="Close filters">✕</button>
            </div>
          </div>
          {visCols.filter(c => !c.isImage).map(c => {
            const f = colFilters[c.name] ?? makeEmptyFilter(c)
            const active = isFilterActive(f)
            return (
              <div key={c.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: '#6b7280', minWidth: 80, flexShrink: 0 }}>{c.caption}</span>
                <input
                  value={f.value}
                  onChange={e => setColFilters(prev => ({ ...prev, [c.name]: { ...makeEmptyFilter(c), value: e.target.value } }))}
                  placeholder={`Filter ${c.caption}...`}
                  style={{
                    flex: 1, padding: '4px 8px', borderRadius: 4, fontSize: 12,
                    border: `1px solid ${active ? primary : '#d1d5db'}`,
                    background: active ? `${primary}08` : '#fff',
                    outline: 'none', fontFamily: 'Outfit, sans-serif', color: '#374151',
                  }}
                />
                {active && (
                  <button onClick={() => setColFilters(prev => { const n = { ...prev }; delete n[c.name]; return n })}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 13, padding: 0, lineHeight: 1 }}>✕</button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── Table / Card View ── */}
      <div className="css-lv" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {showCards ? (
          /* ── Mobile Card View ── */
          <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {displayed.map((row, ri) => {
              const id = Number(row[pkCol] ?? row['recid'] ?? 0)
              const isSel = selected.has(id)
              const status = rowStatus[id]
              if (status === 'deleted') return null
              return (
                <div key={id}
                  onClick={() => onSelect(id, displayed.map(r => Number(r[pkCol] ?? r['recid'] ?? 0)))}
                  style={{
                    background: isSel ? `${primary}10` : '#fff',
                    border: `1px solid ${isSel ? primary : '#e5e7eb'}`,
                    borderRadius: 8, padding: '10px 12px',
                    cursor: 'pointer', position: 'relative',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                  }}>
                  {/* Row number badge */}
                  <span style={{
                    position: 'absolute', top: 8, right: 10,
                    fontSize: 10, color: '#9ca3af', fontFamily: 'var(--mono)',
                  }}>{(page - 1) * PAGE_SIZE + ri + 1}</span>

                  {/* Fields as label: value rows */}
                  {visCols.map((c, ci) => {
                    const raw = row[c.name]
                    if (raw === null || raw === undefined || raw === '') return null
                    const formatted = fmtCell(raw, c)
                    if (c.isImage) {
                      const srcs = resolveImgList(raw)
                      if (!srcs.length) return null
                      return (
                        <div key={c.name} style={{ marginBottom: 6, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {srcs.map((src, si) => (
                            <img key={si} src={src} alt={c.caption}
                              title={srcs.length > 1 ? `${si + 1} / ${srcs.length}` : undefined}
                              style={{ width: 60, height: 60, objectFit: 'cover', borderRadius: 6, border: '1px solid #e5e7eb', cursor: 'zoom-in' }}
                              // stopPropagation: the card itself opens the record on click
                              onClick={e => { e.stopPropagation(); showImagePopup(src, srcs) }}
                              onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
                          ))}
                        </div>
                      )
                    }
                    return (
                      <div key={c.name} style={{
                        display: 'flex', gap: 8, alignItems: 'baseline',
                        ...(ci === 0 ? {} : { marginTop: 4 }),
                      }}>
                        {ci > 0 && (
                          <span style={{ fontSize: 11, color: '#9ca3af', minWidth: 80, flexShrink: 0, fontWeight: 500 }}>
                            {c.caption}
                          </span>
                        )}
                        <span style={{
                          fontSize: ci === 0 ? 14 : 13,
                          fontWeight: ci === 0 ? 600 : 400,
                          color: ci === 0 ? '#111' : '#374151',
                          flex: 1,
                        }}>
                          {c.isBinary ? (formatted === 'Yes'
                            ? <span style={{ color: '#16a34a', fontWeight: 600 }}>Yes</span>
                            : <span style={{ color: '#6b7280' }}>No</span>
                          ) : formatted}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {displayed.length === 0 && !loading && (
              <div style={{ textAlign: 'center', color: '#9ca3af', padding: '40px 0', fontSize: 13 }}>
                No records found
              </div>
            )}
          </div>
        ) : (
        <div style={{ minHeight: '100%', paddingBottom: 12 }}>
          <table className="css-lv-tbl" style={{ width: 'max-content', minWidth: '100%', borderCollapse: 'collapse', tableLayout: 'auto' }}>

            <thead>
              <tr>
                
                <th style={{ padding: '9px 12px', width: 40, minWidth: 40, background: primary, position: 'sticky', top: 0, left: 0, zIndex: 3, textAlign: 'center', color: '#fff', fontSize: 11 }}>#</th>
                <th style={{ padding: '9px 12px', width: 40, minWidth: 40, background: primary, position: 'sticky', top: 0, left: 40, zIndex: 3 }} />
                {visCols.map(c => (
                  <th key={c.name} onClick={() => !c.isImage && handleSort(c.name)}
                    style={{
                      padding: '9px 12px',
                      ...sizedCell(c),
                      textAlign: c.isNum ? 'right' : 'left',
                      fontSize: 11, fontWeight: 700, color: '#fff',
                      textTransform: 'uppercase', letterSpacing: '0.04em',
                      background: primary, borderBottom: '1px solid rgba(0,0,0,0.1)',
                      position: 'sticky', top: 0, zIndex: 2,
                      cursor: c.isImage ? 'default' : 'pointer',
                      userSelect: 'none', whiteSpace: 'nowrap',
                    }}>
                    {c.caption}
                    {!c.isImage && <SortArrows col={c.name} sortCol={sortCol} sortDir={sortDir} />}
                    {c.isImage && <span style={{ marginLeft: 4, opacity: 0.7 }}>📷</span>}
                    {/* drag to resize, double-click to go back to the default */}
                    <div className="css-lv-rsz" title="Drag to resize · double-click to reset"
                      onMouseDown={e => startResize(e, c.name)}
                      onClick={e => e.stopPropagation()}
                      onDoubleClick={e => { e.stopPropagation(); resetWidth(c.name) }} />
                  </th>
                ))}
              </tr>

              {filterRow && (
                <tr>
                  <th /><th />
                  {visCols.map(c => {
                    const fEmpty = makeEmptyFilter(c)
                    const f = colFilters[c.name] ?? fEmpty
                    const active = isFilterActive(f)
                    return (
                      <th key={c.name} style={{ padding: '4px 8px', background: '#f1f5f9', borderBottom: '2px solid #e2e8f0', position: 'sticky', top: 39, zIndex: 2 }}>
                        {!c.isImage && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <input value={f.value}
                              onChange={e => setColFilters(prev => ({
                                ...prev,
                                [c.name]: { ...(prev[c.name] ?? fEmpty), value: e.target.value },
                              }))}
                              placeholder="Search"
                              style={{ flex: 1, minWidth: 0, padding: '3px 7px', borderRadius: 4, border: `1px solid ${active ? primary : '#d1d5db'}`, background: '#fff', fontSize: 11, color: '#374151', outline: 'none', fontFamily: 'Outfit, sans-serif', boxSizing: 'border-box' }}
                              onFocus={e => e.currentTarget.style.borderColor = primary}
                              onBlur={e => e.currentTarget.style.borderColor = active ? primary : '#d1d5db'} />
                            <FunnelIcon
                              active={active}
                              title={`Filter ${c.caption}`}
                              onClick={e => {
                                filterAnchors.current[c.name] = e.currentTarget
                                setOpenFilterCol(prev => prev === c.name ? null : c.name)
                              }} />
                          </div>
                        )}
                      </th>
                    )
                  })}
                </tr>
              )}
            </thead>

            <tbody>
              {displayed.length === 0 ? (
                <tr>
                  <td colSpan={visCols.length + 2} style={{ padding: 40, textAlign: 'center', fontSize: 13, color: '#9ca3af', fontStyle: 'italic' }}>
                    {records.length === 0 ? 'No records found' : 'No records match the filter'}
                  </td>
                </tr>
              ) : pageRows.map((row, i) => {
                const id = getRowId(row)
                const status = rowStatus[id]
                // A status colour wins; otherwise the row takes its zebra tint.
                const rowBg =
                  status === 'deleted' ? '#f0fdf4' :
                  status === 'error'   ? '#fef2f2' :
                  status === 'deleting'? '#fffbeb' : zebra(i)
                // Sticky cells must be fully opaque — zebra tint is semi-transparent
                // (e.g. #0d5eaa0d) so blend it onto white for the sticky columns.
                const stickyBg = rowBg.length === 9 ? blendOnWhite(rowBg) : rowBg

                return (
                  <tr key={i} style={{ borderBottom: '1px solid #e8ebef', background: rowBg, transition: 'background .1s', opacity: status === 'deleted' ? 0.5 : 1 }}>

                    {/* S.NO */}
                    <td style={{ padding: '8px 12px', width: 40, minWidth: 40, position: 'sticky', left: 0, background: stickyBg, zIndex: 1, textAlign: 'center', fontSize: 12, color: '#9ca3af' }}>
                      {(page - 1) * PAGE_SIZE + i + 1}
                    </td>

                    {/* Edit icon */}
                    <td style={{ padding: '8px 12px', width: 40, minWidth: 40, position: 'sticky', left: 40, background: stickyBg, zIndex: 1, textAlign: 'center', cursor: 'pointer' }}
                      onClick={() => { if (!status) { const orderedIds = displayed.map(r => getRowId(r)); onSelect(id, orderedIds) } }}>
                      ✏️
                    </td>

                    {/* Data cells */}
                    {visCols.map(c => {
                      const rawVal = row[c.name]

                      // ── Image cell ────────────────────────────────────────
                      if (c.isImage) {
                        const srcs = resolveImgList(rawVal)
                        return (
                          <td key={c.name} style={{ padding: '6px 12px', ...sizedCell(c), verticalAlign: 'middle' }}>
                            {srcs.length ? (
                              <div style={{ display: 'flex', gap: 3 }}>
                                {srcs.map((src, si) => (
                                  <img key={si} src={src} alt={c.caption} title={srcs.length > 1 ? `${si + 1} / ${srcs.length}` : undefined}
                                    style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, border: '1px solid #e5e7eb', display: 'block', flexShrink: 0, cursor: 'zoom-in' }}
                                    // stopPropagation: the row itself opens the record on click
                                    onClick={e => { e.stopPropagation(); showImagePopup(src, srcs) }}
                                    onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
                                  />
                                ))}
                              </div>
                            ) : (
                              <div style={{ width: 40, height: 40, borderRadius: 6, border: '1px dashed #d1d5db', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d1d5db', fontSize: 16 }}>📷</div>
                            )}
                          </td>
                        )
                      }

                      // ── Binary cell (Yes/No pill) ─────────────────────────
                      if (c.isBinary) {
                        return (
                          <td key={c.name} style={{ padding: '8px 12px', ...sizedCell(c), textAlign: c.isNum ? 'right' : 'left', whiteSpace: 'nowrap' }}>
                            <BinaryTag yes={isBinaryYes(rawVal)} />
                          </td>
                        )
                      }

                      // ── Regular cell ──────────────────────────────────────
                      return (
                        <td key={c.name} title={colW[c.name] ? String(fmtCell(rawVal, c)) : undefined}
                          style={{ padding: '8px 12px', ...sizedCell(c), fontSize: 13, color: '#374151', textAlign: c.isNum ? 'right' : 'left', whiteSpace: 'nowrap' }}>
                          {fmtCell(rawVal, c)}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>

            {/* Footer totals for numeric columns */}
            {displayed.length > 0 && cols.some(c => c.isNum) && (
              <tfoot>
                <tr style={{ borderTop: '2px solid #e5e7eb', background: '#f9fafb' }}>
                  <td style={{ padding: '7px 12px', width: 40, minWidth: 40, position: 'sticky', left: 0, background: '#f9fafb', zIndex: 1 }} />
                  <td style={{ padding: '7px 12px', width: 40, minWidth: 40, position: 'sticky', left: 40, background: '#f9fafb', zIndex: 1 }} />
                  {visCols.map((c, i) => c.isImage ? (
                    <td key={c.name} style={{ padding: '7px 12px', ...sizedCell(c) }} />
                  ) : !c.isNum ? (
                    <td key={c.name} style={{ padding: '7px 12px', fontSize: 11, color: '#6b7280', fontWeight: 600, ...sizedCell(c) }}>
                      {i === 0 ? `Total (${displayed.length})` : ''}
                    </td>
                  ) : (
                    <td key={c.name} style={{ padding: '7px 12px', fontSize: 12, textAlign: 'right', fontWeight: 700, color: '#374151', ...sizedCell(c) }}>
                      {new Intl.NumberFormat('en-IN', { minimumFractionDigits: c.decimal ?? 0, maximumFractionDigits: c.decimal ?? 0 }).format(displayed.reduce((s, r) => s + (Number(r[c.name]) || 0), 0))}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}

          </table>
        </div>
        )} {/* end of !showCards table branch */}
      </div> {/* end of css-lv scroll container */}

      {/* ── Pagination ── */}
      {totalPages > 1 && (
        <div style={{
          flexShrink: 0, display: 'flex', alignItems: 'center',
          justifyContent: 'space-between', flexWrap: 'wrap', gap: 6,
          padding: showCards ? '6px 8px' : '8px 16px',
          borderTop: '1px solid #e5e7eb', background: '#f9fafb',
          fontFamily: 'Outfit, sans-serif',
        }}>
          {/* ── Load More / Load All bar — shown when records == loadLimit ── */}
          {records.length >= loadLimit && isFinite(loadLimit) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0' }}>
              <span style={{ fontSize: 11, color: '#f59e0b', fontWeight: 600 }}>
                ⚠ Showing first {loadLimit.toLocaleString()} records
              </span>
              <button
                onClick={() => { setLoadLimit(l => l + 1000); setPage(1) }}
                style={{ padding: '3px 10px', borderRadius: 5, border: '1px solid #0747bd', background: '#eff6ff', color: '#0747bd', fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'Outfit,sans-serif' }}
              >+ Next 1000</button>
              <button
                onClick={() => { setLoadLimit(Infinity); setPage(1) }}
                style={{ padding: '3px 10px', borderRadius: 5, border: '1px solid #6b7280', background: '#f9fafb', color: '#374151', fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'Outfit,sans-serif' }}
              >Load All</button>
            </div>
          )}

          <span style={{ fontSize: showCards ? 11 : 12, color: '#6b7280', whiteSpace: 'nowrap' }}>
            {showCards
              ? <><b style={{ color: '#374151' }}>{(safePage - 1) * PAGE_SIZE + 1}</b>–<b style={{ color: '#374151' }}>{Math.min(safePage * PAGE_SIZE, displayed.length)}</b> / <b style={{ color: '#374151' }}>{displayed.length}</b></>
              : <>Showing <b style={{ color: '#374151' }}>{(safePage - 1) * PAGE_SIZE + 1}</b>–<b style={{ color: '#374151' }}>{Math.min(safePage * PAGE_SIZE, displayed.length)}</b> of <b style={{ color: '#374151' }}>{displayed.length}</b></>
            }
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: showCards ? 2 : 4 }}>
            <PagBtn label="«" disabled={safePage === 1} onClick={() => setPage(1)} title="First" />
            <PagBtn label="‹" disabled={safePage === 1} onClick={() => setPage(p => Math.max(1, p - 1))} title="Previous" />
            {showCards
              ? <span style={{ fontSize: 12, color: '#374151', padding: '0 6px', fontWeight: 500 }}>{safePage} / {totalPages}</span>
              : (() => {
                  const pages: (number | '...')[] = []
                  if (totalPages <= 7) { for (let i = 1; i <= totalPages; i++) pages.push(i) }
                  else {
                    pages.push(1)
                    if (safePage > 3) pages.push('...')
                    for (let i = Math.max(2, safePage - 1); i <= Math.min(totalPages - 1, safePage + 1); i++) pages.push(i)
                    if (safePage < totalPages - 2) pages.push('...')
                    pages.push(totalPages)
                  }
                  return pages.map((p, i) => p === '...' ? <span key={`e${i}`} style={{ fontSize: 12, color: '#9ca3af', padding: '0 2px' }}>…</span> : <PagBtn key={p} label={String(p)} active={p === safePage} onClick={() => setPage(p as number)} />)
                })()
            }
            <PagBtn label="›" disabled={safePage === totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))} title="Next" />
            <PagBtn label="»" disabled={safePage === totalPages} onClick={() => setPage(totalPages)} title="Last" />
          </div>
          {!showCards && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12, color: '#6b7280' }}>Page</span>
            <input type="number" min={1} max={totalPages} value={safePage}
              onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 1 && v <= totalPages) setPage(v) }}
              style={{ width: 48, padding: '3px 6px', borderRadius: 4, border: '1px solid #d1d5db', fontSize: 12, textAlign: 'center', fontFamily: 'Outfit, sans-serif', outline: 'none' }}
              onFocus={e => e.currentTarget.style.borderColor = primary}
              onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            <span style={{ fontSize: 12, color: '#6b7280' }}>of {totalPages}</span>
          </div>
          )}
        </div>
      )}

      {/* ── Per-column filter popup ── */}
      {openFilterCol && filterAnchors.current[openFilterCol] && (() => {
        const col = cols.find(c => c.name === openFilterCol)
        if (!col) return null
        const f = colFilters[openFilterCol] ?? makeEmptyFilter(col)
        return (
          <ColumnFilterPopup
            anchorEl={filterAnchors.current[openFilterCol]!}
            colName={openFilterCol}
            colCaption={col.caption}
            col={col}
            filter={f}
            getDistinctValues={() => {
              const set = new Set<string>()
              for (const r of records) set.add(fmtCell(r[openFilterCol], col))
              return Array.from(set).sort((a, b) => compareFormatted(a, b, col))
            }}
            onChange={next => setColFilters(prev => ({ ...prev, [openFilterCol]: next }))}
            onClear={() => {
              setColFilters(prev => {
                const next = { ...prev }
                delete next[openFilterCol]
                return next
              })
              setOpenFilterCol(null)
            }}
            onClose={() => setOpenFilterCol(null)}
          />
        )
      })()}
    </div>
  )
}