import { appService } from '../../services/AppService'
import { apiInstance } from '../../api/index'
import toast from 'react-hot-toast'
// ── GridDocumentView.tsx ──────────────────────────────────────────────────────
// Renders an asGrid document as an inline grid.
// Supports exprMode='expr' fields: auto-calculates when dependencies change.

// ── resolveBindParam (module-level) ──────────────────────────────────────────
// Resolve a SQL bind param value from a raw field value (option obj or primitive).
// Takes docFields so it can be used from any hook/callback without closure issues.
// Select fields store option objects {value: FK_id, label: display_text}.
// SQL direction depends on field schema type:
//   - character → use label (display text: 'JUKI DDL-8700', 'CSS/IND/...')
//   - numeric   → use value (FK id: 10000000000060)
//   - primitive → use as-is
function resolveBindParam(paramName: string, raw: any, docFields: any[] = []): any {
  if (raw === null || raw === undefined) return raw
  if (raw && typeof raw === 'object' && 'value' in raw) {
    const fieldSchema = docFields.find((ff: any) => ff.name?.toLowerCase() === paramName.toLowerCase())
    const fieldType = fieldSchema?.fieldType ?? 'character'
    if (fieldType === 'character' && (raw as any).label !== undefined) {
      return (raw as any).label
    }
    return (raw as any).value
  }
  return raw
}

import React, { useCallback, useState, useContext, useEffect, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useFormState, FormServiceContext } from '../service/FormContext'
import { IDocument, IField } from '../service/FormService'
import { SmartField } from '../fields/FieldComponents'
import { queryData } from '../../api'

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (window as any).__cssAppPrimary || appService?.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── useGridSelectOptions ──────────────────────────────────────────────────────
// Pre-loads SQL Select options for grid fields that have no bind params.
// Param-dependent fields (e.g. branch depends on :company) are skipped —
// they load per-row when the row becomes active via SmartField/useFieldOptions.
// This ensures inactive rows show labels instead of raw FK ids after addRow().
function useGridSelectOptions(doc: IDocument, appName: string) {
  const ctx = useContext(FormServiceContext)

  // Separate fields into:
  //   • noParamFields  — SQL with no bind params → load once, cache globally
  //   • paramFields    — SQL with :paramName bind params → reload when header values change
  const { noParamFields, paramFields } = useMemo(() => {
    const noParam: typeof doc.fields = []
    const withParam: typeof doc.fields = []
    for (const f of doc.fields) {
      if (f.modeOfEntry !== 'Select' && f.selectMode !== 'sql') continue
      if (!f.sql?.sql?.trim()) continue
      const params = (f.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
      if (params.length === 0) noParam.push(f)
      else withParam.push(f)
    }
    return { noParamFields: noParam, paramFields: withParam }
  }, [doc.fields])

  // Load no-param fields once (cached)
  useEffect(() => {
    if (!ctx || !noParamFields.length) return
    const toLoad = noParamFields.filter(f => (ctx.fieldOptions[f.name] ?? []).length === 0)
    console.debug('[fieldOptions:init] noParam fields:', noParamFields.map(f=>f.name), 'toLoad:', toLoad.map(f=>f.name), 'cached:', Object.keys(ctx.fieldOptions))
    if (!toLoad.length) return

    toLoad.forEach(async f => {
      try {
        const res = await queryData(appName, f.sql!.sql, {})
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        if (!rows.length) return
        const cols = Object.keys(rows[0])
        const srcField = (f.sql!.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
        const labelCol = cols.length > 1 ? cols[1] : cols[0]
        const opts = rows.map((row: any) => {
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const c of cols) opt[c] = row[c]
          return opt
        })
        ctx.fieldOptions = { ...ctx.fieldOptions, [f.name]: opts }
        const currentRows = ctx.values[doc.tableName]
        if (Array.isArray(currentRows) && currentRows.length > 0) {
          ctx.setGridRows(doc.tableName, currentRows)
        } else {
          ctx.refresh()
        }
      } catch (e) {
        console.warn('[GridSelectOptions] failed to load options for', f.name, e)
      }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.name, appName])

  // Subscribe to FormService field changes for header-param fields only.
  // This fires ONLY when the user explicitly changes a header field (e.g. Buyer)
  // via setFieldValue — NOT on initial load or programmatic data population.
  useEffect(() => {
    if (!ctx || !paramFields.length) return

    const gridFieldNames = new Set(doc.fields.map(f => f.name.toLowerCase()))
    // Pure header fields: ALL params come from header (no grid params)
    const headerParamFields = paramFields.filter(f => {
      const sqlParams = [...f.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
      return sqlParams.every(p => !gridFieldNames.has(p))
    })
    // Mixed fields: some params from header, some from the current grid row
    // e.g. appqty(:reqno, :itemname) — reqno=header, itemname=grid
    // These must re-run per-row when the header param (reqno) changes
    const mixedParamFields = paramFields.filter(f => {
      const sqlParams = [...f.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
      const hasHeaderParam = sqlParams.some(p => !gridFieldNames.has(p))
      const hasGridParam   = sqlParams.some(p => gridFieldNames.has(p))
      return hasHeaderParam && hasGridParam
    })
    if (!headerParamFields.length && !mixedParamFields.length) return

    // Collect the header field names that are used as SQL params (pure + mixed)
    const watchedParamNames = new Set<string>()
    for (const f of [...headerParamFields, ...mixedParamFields]) {
      for (const m of f.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        const pName = m[1].toLowerCase()
        if (!gridFieldNames.has(pName)) watchedParamNames.add(pName)
      }
    }

    const handleHeaderParamChange = async (changedFieldName: string, newValue: any) => {
      if (!watchedParamNames.has(changedFieldName.toLowerCase())) return

      // ── Guard: skip reload if the effective param value hasn't changed ────
      // When partyledger fills company via svr relation, it sets company = FK bigint.
      // But company was already resolved to the same company's option object.
      // Reloading accountname options in this case is wasteful and sends wrong params.
      // Compare the effective (primitive) value — if unchanged, skip entirely.
      const _oldVal = ctx.values[changedFieldName] ?? ctx.values[changedFieldName.toLowerCase()]
      const _oldPrim = _oldVal && typeof _oldVal === 'object' && 'value' in _oldVal
        ? String((_oldVal as any).value ?? '')
        : String(_oldVal ?? '')
      const _newPrim = newValue && typeof newValue === 'object' && 'value' in newValue
        ? String((newValue as any).value ?? '')
        : String(newValue ?? '')
      if (_oldPrim === _newPrim && _oldPrim !== '' && _oldPrim !== 'null' && _oldPrim !== 'undefined') return

      // Clear options cache for all header-param fields
      const clearedOpts: Record<string, any[]> = {}
      for (const f of headerParamFields) clearedOpts[f.name] = []
      ctx.fieldOptions = { ...ctx.fieldOptions, ...clearedOpts }

      // Clear ALL grid row values for header-param fields and their row-level dependents
      const currentRows: any[] = ctx.values[doc.tableName] ?? []
      if (currentRows.length > 0) {
        const clearedRows = currentRows.map(row => {
          const updated = { ...row }
          for (const f of headerParamFields) {
            updated[f.name] = null
            for (const rf of paramFields) {
              if (rf === f) continue
              const rfParams = [...rf.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
              if (rfParams.some(p => p === f.name.toLowerCase() || p === (f.sql?.sourceField ?? '').toLowerCase())) {
                updated[rf.name] = null
              }
            }
          }
          return updated
        })
        ctx.setGridRows(doc.tableName, clearedRows)
      }

      // Reload options with the new param value
      const newVal = newValue && typeof newValue === 'object' && 'value' in newValue ? newValue.value : newValue
      if (newVal === null || newVal === undefined || newVal === '') {
        ctx.refresh()
        return
      }

      for (const f of headerParamFields) {
        try {
          const bindParams: Record<string, any> = {}
          for (const m of f.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
            const pName = m[1]
            const v = pName.toLowerCase() === changedFieldName.toLowerCase()
              ? newVal
              : (ctx.values[pName.toLowerCase()] ?? ctx.values[pName] ?? null)
            bindParams[pName] = v
          }
          const res = await queryData(appName, f.sql!.sql, bindParams)
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          const cols = rows.length > 0 ? Object.keys(rows[0]) : []
          const srcField = (f.sql!.sourceField ?? '').toLowerCase()
          const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0] ?? ''
          const labelCol = cols.length > 1 ? cols[1] : cols[0] ?? ''
          const opts = rows.map((row: any) => {
            const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
            for (const c of cols) opt[c] = row[c]
            return opt
          })
          ctx.fieldOptions = { ...ctx.fieldOptions, [f.name]: opts }
          ctx.refresh()
        } catch (e) {
          console.warn('[GridSelectOptions] failed to reload param options for', f.name, e)
        }
      }

      // ── Mixed-param sql fields: re-run per row with current row's grid values ──
      // e.g. appqty(:reqno, :itemname) — when reqno changes, re-run for each row
      // using that row's itemname so appqty reflects the new request.
      if (mixedParamFields.length > 0) {
        const currentRowsMixed: any[] = ctx.values[doc.tableName] ?? []
        if (currentRowsMixed.length > 0) {
          const mixedPatch: Record<number, Record<string, any>> = {}
          await Promise.all(currentRowsMixed.map(async (row: any, ri: number) => {
            for (const sf of mixedParamFields) {
              const sqlParamsMx = [...sf.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1])
              const bindMx: Record<string, any> = {}
              let missingMx = false
              for (const p of sqlParamsMx) {
                const pLow = p.toLowerCase()
                const isHeaderParam = !gridFieldNames.has(pLow)
                let v: any
                if (isHeaderParam) {
                  const raw = pLow === changedFieldName.toLowerCase() ? newVal
                    : (ctx.values[pLow] ?? ctx.values[p] ?? null)
                  // Use label for character header Select fields (e.g. reqno → docid text)
                  v = resolveBindParam(pLow, raw, doc.fields)
                } else {
                  // Grid param: use this row's value with label resolution
                  const rv = row[pLow] ?? row[p] ?? row[p.toUpperCase()]
                  v = resolveBindParam(pLow, rv, doc.fields)
                }
                if (v === null || v === undefined || v === '') { missingMx = true; break }
                bindMx[p] = v
              }
              if (missingMx) continue
              try {
                const resMx = await queryData(appName, sf.sql!.sql, bindMx)
                const rowsMx: any[] = resMx.data?.rows ?? []
                if (rowsMx.length > 0) {
                  if (!mixedPatch[ri]) mixedPatch[ri] = {}
                  mixedPatch[ri][sf.name] = Object.values(rowsMx[0])[0] ?? null
                }
              } catch { /* skip */ }
            }
          }))
          if (Object.keys(mixedPatch).length > 0) {
            const latestMx = ctx.values[doc.tableName] as any[] ?? []
            ctx.setGridRows(doc.tableName, latestMx.map((r: any, i: number) =>
              mixedPatch[i] ? { ...r, ...mixedPatch[i] } : r
            ))
          }
        }
      }
    }

    // Register callback with FormService — fires only on explicit user field changes
    const svcAny = ctx as any
    if (typeof svcAny.onFieldChange === 'function') {
      const unsubscribe = svcAny.onFieldChange(handleHeaderParamChange)
      return unsubscribe
    }
    // Fallback: if onFieldChange not available, load options once on mount using current values
    headerParamFields.forEach(async f => {
      try {
        const bindParams: Record<string, any> = {}
        for (const m of f.sql!.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
          const pName = m[1]
          const v = ctx.values[pName.toLowerCase()] ?? ctx.values[pName]
          bindParams[pName] = v ?? null
        }
        if (Object.values(bindParams).every(v => v === null || v === undefined)) return
        const res = await queryData(appName, f.sql!.sql, bindParams)
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        const cols = rows.length > 0 ? Object.keys(rows[0]) : []
        const srcField = (f.sql!.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0] ?? ''
        const labelCol = cols.length > 1 ? cols[1] : cols[0] ?? ''
        const opts = rows.map((row: any) => {
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const c of cols) opt[c] = row[c]
          return opt
        })
        ctx.fieldOptions = { ...ctx.fieldOptions, [f.name]: opts }
        ctx.refresh()
      } catch (e) {
        console.warn('[GridSelectOptions] fallback load failed for', f.name, e)
      }
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.name, appName])
}

// ── Evaluate a simple arithmetic expression against a row's values ────────────
// Supports: field names as variables, +  -  *  /  ()  numeric literals
// Shared builtins available in grid row expressions (mirrors FormService EXPR_BUILTINS)
const ROW_EXPR_BUILTINS: Record<string, any> = {
  randomNo(length: number = 15): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
  },
  now():   string { return new Date().toISOString() },
  today(): string { return new Date().toISOString().slice(0, 10) },
  year():  number { return new Date().getFullYear() },
  upper(s: string): string { return String(s ?? '').toUpperCase() },
  lower(s: string): string { return String(s ?? '').toLowerCase() },
}

function evalRowExpr(expression: string, row: Record<string, any>, allRows?: any[]): any {
  if (!expression) return null
  try {
    // Numeric fields → coerce to number; other fields → pass as-is
    const rowValues: Record<string, any> = {}
    for (const k of Object.keys(row)) {
      const v = row[k]
      rowValues[k] = (v === null || v === undefined || v === '') ? 0 : (isNaN(Number(v)) ? v : Number(v))
    }
    // getRowValue(fieldName, rowIndex) — reads another row's field value
    // e.g. getRowValue('kdia', $rowIndex - 1)
    const getRowValue = (fieldName: string, idx: number): any => {
      if (!allRows || idx < 0 || idx >= allRows.length) return 0
      const r = allRows[idx]
      if (!r) return 0
      const v = r[fieldName]
      if (v === null || v === undefined || v === '') return 0
      if (typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
        const num = Number(v.value)
        return isNaN(num) ? (v.label ?? v.value ?? 0) : num
      }
      const num = Number(v)
      return isNaN(num) ? v : num
    }
    const merged: Record<string, any> = { ...ROW_EXPR_BUILTINS, getRowValue, ...rowValues }
    const keys = Object.keys(merged)
    const vals = keys.map(k => merged[k])
    // eslint-disable-next-line no-new-func
    const result = new Function(...keys, `"use strict"; return (${expression})`)(...vals)
    return result
  } catch(e: any) {
    if (expression?.includes('sumWhere')) {
      console.warn('[evalRowExpr] sumWhere expr failed:', expression, e?.message)
    }
    return null
  }
}

// ── Re-compute all expr fields in a row after any cell change ─────────────────
// "once" expressions (containing randomNo / now / today) are only evaluated
// when the field has no value yet — they must not regenerate on every keystroke.
const ONCE_EXPR_PATTERN = /\b(randomNo|uuid|now|today)\s*\(/

// Helper: build DC proxy map for cross-DC expressions (dc2.sumWhere etc.)
function _getDCProxies(svc: any): Record<string, any> {
  const proxies: Record<string, any> = {}
  try {
    const buildProxy = svc.buildDCProxy?.bind(svc)
    if (typeof buildProxy === 'function') {
      for (const d of (svc.schema?.documents ?? [])) {
        proxies[d.name] = buildProxy(d.name)
      }
    }
  } catch {}
  return proxies
}

function applyRowExpressions(
  row: Record<string, any>, fields: IField[],
  formValues: Record<string, any> = {},
  isNewRow = false,
  dcProxies: Record<string, any> = {},
  userModifiedKeys: Set<string> = new Set(),
  rowIdx: number = 0,
  allRows?: any[],   // all grid rows — for getRowValue($rowIndex - 1) expressions
): Record<string, any> {
  const exprFields = fields.filter(f => f.exprMode === 'expr' && f.expression)
  if (!exprFields.length) return row

  // Multi-pass so chained exprs resolve correctly:
  // e.g. grnqty(user)→qty(isCalculated:false)→qlqty(isCalculated:true)
  // Pass 1: qty picks up new grnqty. Pass 2: qlqty picks up new qty.
  let updated = { ...row }
  for (let pass = 0; pass < 4; pass++) {
    let changed = false
    for (const f of exprFields) {
      // "Once" expressions (randomNo / uuid / now / today) must ONLY fire during
      // initial row creation (isNewRow=true). Never regenerate on setCell.
      const isOnce = ONCE_EXPR_PATTERN.test(f.expression!)
      if (isOnce && !isNewRow) continue

      // isCalculated=false: user-overridable default.
      // Skip if the user explicitly modified this cell.
      if (f.isCalculated === false) {
        if (userModifiedKeys.has(f.name)) continue
        // On new row: always apply as default.
        // On setCell: only apply if value is empty/zero (not yet set).
        if (!isNewRow) {
          const cur = updated[f.name]
          const hasVal = cur !== null && cur !== undefined && cur !== '' && cur !== 0
          if (hasVal) continue
        }
      } else {
        // isCalculated=true (default): always recalculate UNLESS it's a once-expr.
        // (falls through to eval below)
      }

      // Merge formValues (header fields) into scope so cross-dc exprs resolve
      // $rowIndex and dc proxies are injected so expressions like
      // dc2.sumWhereTill(..., (row,i) => i >= $rowIndex) work correctly
      const result = evalRowExpr(f.expression!, { ...formValues, ...updated, ...dcProxies, $rowIndex: rowIdx }, allRows)
      if (result !== null && result !== undefined) {
        const rounded = (f.fieldType === 'numeric' && typeof result === 'number')
          ? parseFloat(result.toFixed(f.fieldDecimal ?? 2))
          : result
        if (rounded !== updated[f.name]) {
          updated = { ...updated, [f.name]: rounded }
          changed = true
        }
      }
    }
    if (!changed) break
  }
  return updated
}

// colWith in the form JSON is a character-width unit (like Oracle Forms).
// colWith=1→57px, colWith=4→78px, colWith=10→120px, colWith=25→225px
// Formula: clamp(colWith * 7 + 50, 50, 400)
const colWidthPx = (colWith?: number) => {
  if (!colWith) return 150
  // colWith <= 150: size units (10=150px, 50=550px)
  // colWith > 150: direct pixel width
  if (colWith > 150) return Math.min(800, Math.max(60, colWith))
  return Math.min(800, Math.max(60, colWith * 10 + 50))
}

// th is built as a function so it picks up the current primary at render time
const makeTh = (primary: string): React.CSSProperties => ({
  padding: '6px 8px', textAlign: 'center', fontSize: 11, fontWeight: 700,
  color: '#fff', textTransform: 'uppercase', letterSpacing: '0.04em',
  borderBottom: `2px solid rgba(255,255,255,0.4)`,
  borderRight: `1px solid rgba(255,255,255,0.25)`,
  background: primary,
  whiteSpace: 'nowrap', userSelect: 'none',
})

// ── ResizeHandle ──────────────────────────────────────────────────────────────
// Renders the column's right border as a draggable resize handle. The visible
// 1px white line brightens and thickens on hover/drag so it reads as
// interactive — the border IS the handle, not a separate invisible strip.
// Must be positioned at the parent <th>'s true right edge (right: 0, full
// height) so the line lines up exactly with the <td> borders in rows below.
function ResizeHandle({ onResizeStart }: { onResizeStart: (clientX: number) => void }) {
  const [active, setActive] = useState(false)   // hovering or currently dragging
  return (
    <div
      style={{
        position: 'absolute', right: 0, top: 0, bottom: 0,
        width: 7, marginRight: -3,   // center the 7px hit-zone on the 1px edge
        cursor: 'col-resize', zIndex: 2,
        display: 'flex', justifyContent: 'center',
      }}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onMouseDown={e => {
        e.preventDefault()
        e.stopPropagation()
        setActive(true)
        onResizeStart(e.clientX)
        const onUp = () => { setActive(false); window.removeEventListener('mouseup', onUp) }
        window.addEventListener('mouseup', onUp)
      }}
    >
      <div style={{
        width: active ? 2 : 1, height: '100%',
        background: active ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.25)',
        transition: 'background-color 0.1s, width 0.1s',
      }} />
    </div>
  )
}

interface Props { doc: IDocument; style?: React.CSSProperties }

export default function GridDocumentView({ doc, style }: Props) {
  const svc = useFormState()
  const ctx = useContext(FormServiceContext)
  const primary = getPrimary()

  // Resolve {variable} templates in captions using app-level variables
  // Used in both grid column headers and grid document caption
  const resolveGridCaption = (caption: string): string => {
    if (!caption || !caption.includes('{')) return caption
    const av: Record<string, any> = (svc as any).appVars ?? {}
    return caption.replace(/\{([^}]+)\}/g, (_: string, key: string) => {
      const v = av[key.trim()] ?? av[key.trim().toLowerCase()]
      return v != null ? String(v) : `{${key}}`
    })
  }
  const rows: any[] = svc.values[doc.tableName] ?? []
  const dcOverride = svc.dcOverrides?.[doc.name]
  const isDisabled = svc.readonly || doc.readonly || !!(dcOverride?.readonly)
  useGridSelectOptions(doc, svc.appName)
  // ── FK label cache ─────────────────────────────────────────────────────────
  // Inactive grid cells render FK/Select fields by their resolved label rather
  // than the raw FK id. The label can come from three places (in order):
  //   1. The cell value itself if it's already an option object {value,label}
  //   2. ctx.fieldOptions[fieldName] — globally cached options
  //   3. Another row's cell that has a resolved option object for the same id
  //
  // Source #3 is necessary for row-param-dependent Selects (etaxcode, dimfor)
  // whose options are loaded for the active row only. The original code
  // scanned every other row for every cell — O(n²) overall, which locked up
  // the browser at 2k+ rows. Here we build a once-per-render Map<fieldName, Map<id, label>>
  // so per-cell lookup is O(1).
  const fkLabelCache = (() => {
    const cache: Record<string, Map<string, string>> = {}
    const referenceFields = (doc.fields ?? []).filter((f: any) =>
      f.modeOfEntry === 'Select' || f.isReference
    )
    for (const f of referenceFields) {
      const m = new Map<string, string>()
      for (const r of rows) {
        const v = r[f.name]
        if (v && typeof v === 'object' && 'value' in v) {
          const id = String((v as any).value)
          if (!m.has(id)) m.set(id, String((v as any).label ?? id))
        }
      }
      cache[f.name] = m
    }
    return cache
  })()
  const [activeRow, setActiveRow] = useState<number | null>(svc.activeRowIndex[doc.name] ??  (rows.length > 0 ? 0 : null))
  const scrollRef = useRef<HTMLDivElement>(null)
  const prevRowCountRef = useRef(rows.length)
  // Column widths — overridable by drag-resize
  const [colWidths, setColWidths] = useState<Record<string, number>>({})
  const getColWidth = (f: IField) => colWidths[f.name] ?? colWidthPx(f.colWith)

  // Resize drag handler
  const onResizeStart = (fieldName: string, startX: number, startW: number) => {
    const onMove = (e: MouseEvent) => {
      const newW = Math.max(50, startW + (e.clientX - startX))
      setColWidths(prev => ({ ...prev, [fieldName]: newW }))
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'col-resize'
  }

  // Scroll to bottom when new rows are added (via button OR scheme script dc2.addRow)
  useEffect(() => {
    if (rows.length > prevRowCountRef.current) {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    }
    prevRowCountRef.current = rows.length
  }, [rows.length])
  const [fillDialog, setFillDialog] = useState<{ fill: any } | null>(null)
  const [fillRows, setFillRows]     = useState<any[]>([])
  const [fillLoading, setFillLoading] = useState(false)
  const [fillSelected, setFillSelected] = useState<Set<number>>(new Set())
  const [fillSearch,   setFillSearch]   = useState('')
  const [fillConfirm,  setFillConfirm]  = useState<{ fill: any } | null>(null)
  const [fillSort,     setFillSort]     = useState<{ col: string; dir: 'asc'|'desc' } | null>(null)
  const [fillColW,     setFillColW]     = useState<Record<string,number>>({})
  const [fillPage,     setFillPage]     = useState(0)
  const [fillColFilters, setFillColFilters] = useState<Record<string, Set<string>>>({})
  const [fillColDropdown, setFillColDropdown] = useState<string | null>(null)
  const [fillColSearch, setFillColSearch] = useState<Record<string,string>>({})
  const [fillRangeFilters, setFillRangeFilters] = useState<Record<string, { from?: string; to?: string }>>({})
  const [fillMaximized, setFillMaximized]   = useState(false)
  const [fillSize,      setFillSize]        = useState({ w: 680, h: 560 })
  const [fillPos,       setFillPos]         = useState<{ x: number; y: number } | null>(null)
  const FILL_PAGE_SIZE = 15

  // ── Auto-open trigger for default row (allowEmpty:false) ─────────────────
  // ── Build field display order from group items (mirrors designer tab order) ──
  // Groups define the intended column order. Fall back to doc.fields if no groups.
  // Exclude PK column (tableName + 'id') and other system fields.
  const pkFieldName = `${doc.tableName}id`
  // 'recid' and the PK column are always system-hidden.
  // subkey{dcName} is the internal row-linking key — hide it UNLESS the designer
  // explicitly set hidden:false (they may want to show it as a column).
  const ownSubKeyName  = `subkey${doc.name}`
  const ownSubKeyField = doc.fields.find((f: any) => f.name === ownSubKeyName)
  const hideOwnSubKey  = !ownSubKeyField || ownSubKeyField.hidden !== false
  const systemFieldNames = new Set([
    'recid', pkFieldName,
    ...(hideOwnSubKey ? [ownSubKeyName] : []),
  ])

  const visibleFields = (() => {
    // isHidden checks both static field.hidden AND runtime fieldOverrides from action scripts.
    // Uses svc.fieldOverrides (from useFormState) so re-renders on notify() when setHidden() is called.
    const isHidden = (f: IField) =>
      (svc.fieldOverrides?.[f.name]?.hidden ?? f.hidden ?? false)

    const fieldMap = new Map(doc.fields.map(f => [f.key, f]))
    const nameMap  = new Map(doc.fields.map(f => [f.name, f]))

    if (doc.groups && doc.groups.length > 0) {
      const ordered: typeof doc.fields = []
      for (const group of doc.groups) {
        for (const item of (group.items || [])) {
          const f = fieldMap.get(String(item.id)) ?? nameMap.get(item.name)
          if (f && !isHidden(f) && !systemFieldNames.has(f.name)) ordered.push(f)
        }
      }
      if (ordered.length > 0) return ordered
    }
    return doc.fields.filter(f => !isHidden(f) && !systemFieldNames.has(f.name))
  })()

  // Compute sticky left offsets for frozen columns — depends on visibleFields
  const hasFrozenCols = visibleFields.some((f: any) => f.freeze)
  const getFreezeLeft = (f: IField): number | undefined => {
    if (!(f as any).freeze) return undefined
    let left = 48 // S No column width
    for (const vf of visibleFields) {
      if (vf.name === f.name) return left
      if ((vf as any).freeze) left += getColWidth(vf)
    }
    return left
  }

  // ── resolveChainedSqlFields ───────────────────────────────────────────────
  // Resolves sql-expr fields in dependency order for a single grid row.
  // Loops until no new values are resolved — handles chains of any depth:
  //   itemname → taxgroup → itemledger → ledgname → ...  (N levels deep)
  // Works for: setCell, setProgrammaticCell, applyFillRows, action addRow.
  //
  // resolvedSoFar: values already resolved (pass 1 results or initial row values)
  // Returns: Record of all newly resolved field values (all passes combined)
  const resolveChainedSqlFields = async (
    sqlExprFieldsList: any[],
    resolvedSoFar: Record<string, any>,
    headerValues: Record<string, any>
  ): Promise<Record<string, any>> => {
    const allResolved: Record<string, any> = {}   // accumulates across all passes
    const pending = new Set(sqlExprFieldsList.map((f: any) => f.name))
    // Build set of all grid field names so we never pull grid params from headerValues.
    // e.g. appqty(:reqno, :itemname) — itemname IS a grid field, must only come from
    // the current row (resolvedSoFar / allResolved), NOT from stale svc.values.
    const gridFieldNameSet = new Set(doc.fields.map((f: any) => f.name.toLowerCase()))

    // Max 10 passes — prevents infinite loops in circular deps
    for (let pass = 0; pass < 10 && pending.size > 0; pass++) {
      const passResolved: Record<string, any> = {}

      for (const sf of sqlExprFieldsList) {
        if (!pending.has(sf.name)) continue  // already resolved
        const sqlParams = (sf.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
          .map((p: string) => p.slice(1).toLowerCase())

        const bindParams: Record<string, any> = {}
        let hasMissing = false
        for (const p of sqlParams) {
          // Resolution priority:
          // 1. Already resolved in this chain (allResolved + passResolved)
          // 2. Current row data (resolvedSoFar — fill data / current row values)
          // 3. Header form values — ONLY for non-grid params
          //    Grid params (e.g. itemname) must NOT fall back to headerValues
          //    because svc.values may hold stale data from a previous row/fill
          const chainVal = allResolved[p] ?? allResolved[p.toUpperCase()] ??
                           passResolved[p] ?? passResolved[p.toUpperCase()]
          const rowVal   = resolvedSoFar[p] ?? resolvedSoFar[p.toUpperCase()]
          const isGridParam = gridFieldNameSet.has(p)
          const hdrVal   = isGridParam ? undefined
                         : (headerValues[p] ?? headerValues[p.toLowerCase()])
          const raw = chainVal ?? rowVal ?? hdrVal
          if (raw === null || raw === undefined || raw === '') { hasMissing = true; break }
          // For header Select fields: use .label (display text like docid) when the sql
          // field schema is 'character' — e.g. reqno stores {value: purindmasid, label: 'CSS/IND/26-27/00001'}
          // but appqty SQL needs a.docid=:reqno (the text label, not the FK id)
          // Use resolveBindParam for consistent label/value resolution
          // (character fields → label/display text, numeric fields → FK value)
          bindParams[p] = isGridParam
            ? resolveBindParam(p, raw, doc.fields)
            : (() => {
                // For header Select fields: use label for character type
                const fieldSchema2 = doc?.fields?.find((ff: any) => ff.name?.toLowerCase() === p)
                const useLabel2 = fieldSchema2?.fieldType === 'character' &&
                  raw && typeof raw === 'object' && 'label' in raw &&
                  typeof (raw as any).label === 'string'
                return useLabel2 ? (raw as any).label
                  : (raw && typeof raw === 'object' && 'value' in raw ? (raw as any).value : raw)
              })()
        }
        if (hasMissing) continue  // params not ready yet — try next pass

        try {
          const res = await queryData(svc.appName, sf.sql.sql, bindParams)
          const rows2: any[] = res.data?.rows ?? []
          const val = rows2.length > 0 ? (Object.values(rows2[0])[0] ?? null) : null
          passResolved[sf.name] = val
          pending.delete(sf.name)
        } catch { /* skip this field */ }
      }

      if (Object.keys(passResolved).length === 0) break  // nothing new resolved — stop
      Object.assign(allResolved, passResolved)
    }

    // ── Apply defaultValue field references for empty fields ─────────────────
    // e.g. qty field has defaultValue='appqty' — after appqty sql resolves,
    // copy appqty → qty only if qty is currently empty (not yet entered by user).
    // This handles the async timing gap: defaultValue evaluated at row creation
    // before sql fields resolve, so appqty was 0/null at that point.
    for (const f of doc.fields) {
      const dv = f.defaultValue
      if (!dv || typeof dv !== 'string') continue
      // Only apply if defaultValue is a plain field name reference (no spaces/operators)
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dv.trim())) continue
      const refFieldName = dv.trim().toLowerCase()
      // Check if the referenced field was just resolved in this chain
      const resolvedRefVal = allResolved[refFieldName] ?? allResolved[refFieldName.toUpperCase()]
      if (resolvedRefVal === null || resolvedRefVal === undefined) continue
      // Only set if this field is currently empty in the row
      const currentVal = resolvedSoFar[f.name] ?? resolvedSoFar[f.name.toUpperCase()]
      // Treat 0, "0", "", null, undefined, or matching defaultValue as empty
      const numDv = Number(f.defaultValue)
      const dvIsZero = !isNaN(numDv) && numDv === 0
      const isEmpty = currentVal === null || currentVal === undefined ||
        currentVal === '' ||
        (dvIsZero && (currentVal === 0 || currentVal === '0' || Number(currentVal) === 0)) ||
        currentVal === f.defaultValue
      if (!isEmpty) continue
      // Don't overwrite if already resolved by sql chain itself
      if (allResolved[f.name] !== undefined) continue
      allResolved[f.name] = resolvedRefVal
    }

    return allResolved
  }

  const setCell = useCallback((rowIdx: number, fieldName: string, val: any) => {
    // Track grid cell as user-modified so isCalculated=false expr fields aren't overwritten
    if (!(svc as any)._isOpenForm) {
      const rowKey = `${doc.tableName}.${rowIdx}.${fieldName}`
      ;(svc as any).userModifiedFields?.add(rowKey)
    }
    // Check if any expr field uses sumWhere — needs full sequential re-eval of all rows
    const hasSumWhere = doc.fields.some(f =>
      f.exprMode === 'expr' && f.expression && /sumWhere/i.test(f.expression)
    )

    const next = rows.map((r, i) => {
      if (i !== rowIdx && !hasSumWhere) return r

      let updated = { ...r, [fieldName]: val }

      // ── Apply fill logic for grid rows ───────────────────────────────────
      // When a Select field (fill-source) changes and its value is an option
      // object, copy the mapped column into the Fill target field(s).
      // e.g. vchname.fillTarget='VOUCHERCODE' → copies into vchcode
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const fillFields = doc.fields.filter(
          f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName && f.fillTarget
        )
        for (const ff of fillFields) {
          const target = ff.fillTarget!
          // Try exact key match first, then case-insensitive fallback
          const colVal = target in val
            ? val[target]
            : Object.entries(val).find(([k]) => k.toLowerCase() === target.toLowerCase())?.[1]
          if (colVal !== undefined) {
            updated = { ...updated, [ff.name]: colVal }
          }
        }
      } else if (val === null || val === undefined) {
        // Clear fill targets when source is cleared
        const fillFields = doc.fields.filter(
          f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName
        )
        for (const ff of fillFields) {
          updated = { ...updated, [ff.name]: null }
        }
      }

      // ── Clear row-param-dependent fields when their source field changes ───
      // e.g. STYLENO uses :iono — when CO NUMBER (iono source) changes in this
      // row, clear STYLENO value so stale data from the old selection is removed.
      const changedFieldName = fieldName.toLowerCase()
      for (const depField of doc.fields) {
        if (depField.name === fieldName) continue
        if (depField.modeOfEntry !== 'Select' && depField.selectMode !== 'sql') continue
        if (!depField.sql?.sql?.trim()) continue
        const sqlParams = [...depField.sql.sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
        // depField depends on changedField if one of its SQL params matches:
        //   • the changed field's name, OR
        //   • the changed field's sql.sourceField (the FK value column, e.g. 'iono')
        const changedSrcField = (doc.fields.find(f => f.name === fieldName)?.sql?.sourceField ?? '').toLowerCase()
        const isDependent = sqlParams.some(p => p === changedFieldName || (changedSrcField && p === changedSrcField))
        if (isDependent) {
          updated = { ...updated, [depField.name]: null }
        }
      }

      // Re-run row expressions after fill is applied
      // Build per-row modified keys from svc.userModifiedFields (e.g. 'fabgrndet.0.grnqty' → 'grnqty')
      const rowPrefix = `${doc.tableName}.${rowIdx}.`
      const modifiedInRow = new Set<string>(
        [...((svc as any).userModifiedFields ?? new Set<string>())]
          .filter((k: string) => k.startsWith(rowPrefix))
          .map((k: string) => k.slice(rowPrefix.length))
      )
      return applyRowExpressions(updated, doc.fields, svc.values, false, _getDCProxies(svc), modifiedInRow, rowIdx, rows)
    })
    svc.setGridRows(doc.tableName, next, fieldName, rowIdx)

    // ── exprMode:sql fields: evaluate SQL for this row when a param field changes ──
    const sqlExprFields = doc.fields.filter(f =>
      f.exprMode === 'sql' && f.sql?.sql?.trim() && f.name !== fieldName
    )
    if (sqlExprFields.length > 0) {
      const changedRow = next[rowIdx] ?? {}
      const changedFieldLower = fieldName.toLowerCase()
      const changedSrcField = (doc.fields.find(f => f.name === fieldName)?.sql?.sourceField ?? '').toLowerCase()
      // Collect ALL fields that changed in this row update (compared to before)
      // This catches Fill targets set during this setCell call
      const prevRow = rows[rowIdx] ?? {}
      const allChangedFields = Object.keys(changedRow).filter(k =>
        changedRow[k] !== (prevRow as any)[k]
      ).map(k => k.toLowerCase())
      const fillTargetNames = doc.fields
        .filter(f => f.modeOfEntry === 'Fill' && f.fillSource === fieldName)
        .map(f => f.name.toLowerCase())
      ;(async () => {
        const rowUpdates: Record<string, any> = {}
        for (const sf of sqlExprFields) {
          const sqlParams = (sf.sql!.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
          const isTriggered = sqlParams.some((p: string) =>
            p === changedFieldLower ||
            (changedSrcField && p === changedSrcField) ||
            fillTargetNames.includes(p) ||
            allChangedFields.includes(p)
          )
          if (!isTriggered) continue
          try {
            const bindParams: Record<string, any> = {}
            for (const p of sqlParams) {
              const v = changedRow[p] ?? changedRow[p.toUpperCase()] ?? (svc.values as any)[p] ?? (svc.values as any)[p.toLowerCase()]
              bindParams[p] = resolveBindParam(p, v, doc.fields)
            }
            const hasMissing = Object.values(bindParams).some(v => v === null || v === undefined || v === '')
            if (hasMissing) { rowUpdates[sf.name] = null; continue }
            const res = await queryData(svc.appName, sf.sql!.sql, bindParams)
            const rows2: any[] = res.data?.rows ?? []
            if (rows2.length > 0) {
              rowUpdates[sf.name] = Object.values(rows2[0])[0] ?? null
            } else {
              rowUpdates[sf.name] = null
            }
          } catch {
            rowUpdates[sf.name] = null
          }
        }  // end for sqlExprFields
        if (Object.keys(rowUpdates).length > 0) {
          const latest = (svc.values[doc.tableName] as any[]) ?? []
          const patched = latest.map((r: any, i: number) =>
            i === rowIdx ? { ...r, ...rowUpdates } : r
          )
          svc.setGridRows(doc.tableName, patched)

          // Resolve any remaining sql fields that depend on pass-1 results
          // Handles chains of any depth: A→B→C→D→E all resolve automatically
          const currentRow = { ...(latest[rowIdx] ?? {}), ...rowUpdates }
          const remaining = sqlExprFields.filter((sf: any) => rowUpdates[sf.name] === undefined)
          if (remaining.length > 0) {
            const chained = await resolveChainedSqlFields(remaining, currentRow, svc.values as any)
            if (Object.keys(chained).length > 0) {
              const l2 = (svc.values[doc.tableName] as any[]) ?? []
              svc.setGridRows(doc.tableName, l2.map((r: any, i: number) =>
                i === rowIdx ? { ...r, ...chained } : r
              ))
            }
          }
        }
      })()
    }

    // Scheme action: OnRowChange — target is dc name
    svc.runSchemeActions(17, doc.name)
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
  }, [rows, svc, doc.tableName, doc.fields, doc.name])

  // setProgrammaticCell — same as setCell but skips OnRowChange.
  // Used by SmartField's onProgrammaticChange (autoSelect, raw-primitive resolve)
  // so that async scheme-action side-effects don't fire spurious OnRowChange events.
  const setProgrammaticCell = useCallback((rowIdx: number, fieldName: string, val: any) => {
    // Check if any expr field uses sumWhere — needs full sequential re-eval of all rows
    const hasSumWhere = doc.fields.some(f =>
      f.exprMode === 'expr' && f.expression && /sumWhere/i.test(f.expression)
    )

    const next = rows.map((r, i) => {
      if (i !== rowIdx && !hasSumWhere) return r
      const updated = { ...r, [fieldName]: val }
      // Build per-row modified keys from svc.userModifiedFields (e.g. 'fabgrndet.0.grnqty' → 'grnqty')
      const rowPrefix = `${doc.tableName}.${rowIdx}.`
      const modifiedInRow = new Set<string>(
        [...((svc as any).userModifiedFields ?? new Set<string>())]
          .filter((k: string) => k.startsWith(rowPrefix))
          .map((k: string) => k.slice(rowPrefix.length))
      )
      return applyRowExpressions(updated, doc.fields, svc.values, false, _getDCProxies(svc), modifiedInRow, rowIdx, rows)
    })
    svc.setGridRows(doc.tableName, next, fieldName, rowIdx)
    // intentionally NO runSchemeActions(17) here

    // Trigger exprMode:sql evaluation for fields whose params include this field
    // e.g. itemledger uses :taxgroup — when Fill sets taxgroup, itemledger must re-run
    const sqlExprFieldsP = doc.fields.filter(f =>
      f.exprMode === 'sql' && f.sql?.sql?.trim() && f.name !== fieldName
    )
    if (sqlExprFieldsP.length > 0) {
      const changedRow = next[rowIdx] ?? {}
      const changedFieldLowerP = fieldName.toLowerCase()
      ;(async () => {
        const rowUpdates: Record<string, any> = {}
        for (const sf of sqlExprFieldsP) {
          const sqlParams = (sf.sql!.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
          const isTriggered = sqlParams.some((p: string) => p === changedFieldLowerP)
          if (!isTriggered) continue
          try {
            const bindParams: Record<string, any> = {}
            for (const p of sqlParams) {
              const v = changedRow[p] ?? changedRow[p.toUpperCase()] ?? (svc.values as any)[p]
              bindParams[p] = resolveBindParam(p, v, doc.fields)
            }
            const hasMissing = Object.values(bindParams).some(v => v === null || v === undefined || v === '')
            if (hasMissing) { rowUpdates[sf.name] = null; continue }
            const res = await queryData(svc.appName, sf.sql!.sql, bindParams)
            const rows2: any[] = res.data?.rows ?? []
            if (rows2.length > 0) {
              rowUpdates[sf.name] = Object.values(rows2[0])[0] ?? null
            } else {
              rowUpdates[sf.name] = null
            }
          } catch { rowUpdates[sf.name] = null }
        }
        if (Object.keys(rowUpdates).length > 0) {
          const latest = (svc.values[doc.tableName] as any[]) ?? []
          const patched = latest.map((r: any, i: number) => i === rowIdx ? { ...r, ...rowUpdates } : r)
          svc.setGridRows(doc.tableName, patched)

          // Resolve chain: any sql fields depending on pass-1 results (N levels deep)
          const currentRowP = { ...changedRow, ...rowUpdates }
          const remainingP = sqlExprFieldsP.filter((sf: any) => rowUpdates[sf.name] === undefined)
          if (remainingP.length > 0) {
            const chainedP = await resolveChainedSqlFields(remainingP, currentRowP, svc.values as any)
            if (Object.keys(chainedP).length > 0) {
              const l2 = (svc.values[doc.tableName] as any[]) ?? []
              svc.setGridRows(doc.tableName, l2.map((r: any, i: number) =>
                i === rowIdx ? { ...r, ...chainedP } : r
              ))
            }
          }
        }
      })()
    }
  }, [rows, svc, doc.tableName, doc.fields])

  const addRow = () => {
    const newRow: any = { [`${doc.tableName}id`]: 0 }
    for (const f of doc.fields) {
      const dv = f.defaultValue ?? null
      if (dv && (f as any).modeOfEntry === 'Select' && (f as any).listType === 'list' && typeof dv === 'string') {
        const listItems = ((f as any).paramList ?? '').split(',').map((s: string) => s.trim()).filter(Boolean)
        const match = listItems.find((item: string) => {
          const [val] = item.includes(':') ? item.split(':') : [item, item]
          return val === dv || item === dv
        })
        if (match) {
          const [val, lbl] = match.includes(':') ? match.split(':') : [match, match]
          newRow[f.name] = { value: val.trim(), label: (lbl ?? val).trim() }
        } else {
          newRow[f.name] = dv
        }
      } else {
        newRow[f.name] = dv
      }
    }
    // Run expressions immediately; pass formValues so cross-dc exprs (e.g. "hqty") resolve
    const initialised = applyRowExpressions(newRow, doc.fields, svc.values, true, _getDCProxies(svc))
    // Apply autoSelect for grid fields that have exactly 1 option loaded
    for (const f of doc.fields) {
      if (!f.autoSelect) continue
      if (initialised[f.name] !== null && initialised[f.name] !== undefined && initialised[f.name] !== '') continue
      const opts: any[] = (svc as any).fieldOptions?.[f.name] ?? []
      if (opts.length === 1) initialised[f.name] = opts[0]
    }
    const newRowIdx = rows.length
    svc.setGridRows(doc.tableName, [...rows, initialised])
    setActiveRow(newRowIdx)   // auto-activate the new row
    svc.setActiveRowIndex(doc.name, newRowIdx)
    ;(svc as any).triggerAutoOpen?.(doc.name, newRowIdx)
    // Scheme action: OnRowAdd — target is dc name
    svc.runSchemeActions(18, doc.name)
    // DC event: onRowAdd (advancedMode only — fireDCEvent checks internally)
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowAdd')
    // Scheme action: OnRowChange — fires after add so actions can initialise the new row
    svc.runSchemeActions(17, doc.name, newRowIdx)
    // Scroll to bottom (new row visible) AND back to the left edge (first column,
    // e.g. LEDGER NAME) — without this, tabbing out of the last column of a wide
    // grid leaves the view scrolled right, so the new row appears to start at
    // whatever column was last visible instead of the first one. Also focus the
    // first focusable cell in the new row so the user can keep typing immediately.
    setTimeout(() => {
      const el = scrollRef.current
      if (el) {
        el.scrollTop = el.scrollHeight
        el.scrollLeft = 0
      }
      const newTr = el?.querySelector<HTMLElement>(`tr[data-rowindex="${newRowIdx}"]`)
      const firstFocusable = newTr?.querySelector<HTMLElement>(
        'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.grid-del-btn)'
      )
      firstFocusable?.focus()
    }, 50)
  }

  // ── resolveFillParams — resolves SQL bind params from header formValues ────
  // parentRow: the specific parent grid row (e.g. dc2 row) that opened this popgrid.
  // Used to resolve params like :stno from the specific row, not all rows joined.
  const resolveFillParams = (fill: any, parentRow?: Record<string, any>): Record<string, any> => {
    const sql: string = fill.sql?.sql ?? ''
    const paramNames: string[] = (sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
    const allFields = (svc.schema as any).documents?.flatMap((d: any) => d.fields) ?? []
    const gridDocs  = ((svc.schema as any).documents ?? []).filter((d: any) => d.asGrid)
    const params: Record<string, any> = {}
    for (const key of paramNames) {
      // ── Check parent row first (for popgrid context) ──────────────────────
      // When dc3 is a popgrid opened from dc2, parentRow is the specific dc2 row.
      // Use it for params like :stno so we get THIS row's value, not all dc2 rows joined.
      if (parentRow) {
        const lkey = key.toLowerCase()
        const matchKey = Object.keys(parentRow).find(k => k.toLowerCase() === lkey)
        if (matchKey) {
          const v = parentRow[matchKey]
          if (v != null && v !== '') {
            params[key] = (typeof v === 'object' && 'value' in v) ? (v.label ?? v.value) : v
            continue
          }
        }
      }
      // ── Check if param matches a field in any grid document ──────────────
      // e.g. :iono in SQL → collect all iono values from dc2 rows → joined string
      // Used for IN clauses: AND a.iono IN (:iono)
      let resolvedFromGrid = false
      for (const gDoc of gridDocs) {
        const gField = (gDoc.fields ?? []).find((f: any) => f.name === key)
        if (!gField) continue
        const gridRows: any[] = (svc.values[gDoc.tableName] as any[]) ?? []
        if (!gridRows.length) { params[key] = null; resolvedFromGrid = true; break }
        // Extract each row's value for this field (unwrap option objects)
        const vals = gridRows.map((row: any) => {
          const v = row[key]
          if (v == null) return null
          if (typeof v === 'object' && 'value' in v) {
            // Select/reference field — use label (the display/text value like 'CSS/26-27/E/01')
            // NOT value (the FK numeric id) since SQL typically joins on the text column
            return v.label ?? v.value
          }
          return v
        }).filter(v => v != null && v !== '')
        // Join as comma-separated string for SQL IN clause
        params[key] = vals.length ? vals.join(',') : null
        resolvedFromGrid = true
        break
      }
      if (resolvedFromGrid) continue

      // ── Resolve from appVars (e.g. :username, :login_company) ─────────────
      const liveAppVars = (svc as any)._appVarsRef?.current ?? (svc as any).appVars ?? {}
      const avVal = liveAppVars[key] ?? liveAppVars[key.toLowerCase()]
      if (avVal != null) { params[key] = avVal; continue }

      // ── Resolve from header values ────────────────────────────────────────
      const raw = (svc.values as any)[key]
      if (raw == null) { params[key] = null; continue }
      if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
        // For isReference fields: use label (text name) — SQL joins on name columns
        // Exception: params ending with 'id' need the FK numeric value
        const srcField = allFields.find((f: any) => f.name === key)
        if (srcField?.isReference && !key.toLowerCase().endsWith('id')) {
          params[key] = raw.label ?? raw.value
        } else {
          params[key] = raw.value
        }
      } else {
        params[key] = raw
      }
    }
    return params
  }

  // ── Register fill handler so scheme actions can call dc2.fillData('fill1') ──
  // Merges both schema.fillData and schema.dcFillData so dc2.fillData('fill1')
  // works regardless of which array the fill is defined in.
  useEffect(() => {
    const fills = [
      ...((svc.schema as any).fillData   ?? []),
      ...((svc.schema as any).dcFillData ?? []),
    ] as any[]
    const dcFills = fills.filter((f: any) => f.tarDCName === doc.name)
    if (!dcFills.length) return
    // Handler signature: (fillName, confirm?, extraParams?)
    //   fillName    — name of dcFillData entry (required)
    //   confirm     — true (default) show confirm dialog on refill, false skip it
    //   extraParams — additional SQL bind params merged over resolveFillParams result
    ;(svc as any)._fillHandlers[doc.name] = async (
      fillName: string,
      confirm: boolean = true,
      extraParams?: Record<string, any>
    ) => {
      const fill = dcFills.find((f: any) => f.name === fillName)
      if (!fill) { console.warn('[fillData] fill not found:', fillName); return }
      const existing = (svc.values[doc.tableName] as any[]) ?? []

      // mSelect:true — open the selection popup so the user can pick rows.
      // EXCEPTION: when called from exeOnSave context (extraParams._silent=true),
      // bypass the popup and run the SQL directly, applying ALL rows automatically.
      if (fill.mSelect && !extraParams?._silent) {
        setFillSelected(new Set())
        setFillRows([])
        setFillLoading(true)
        setFillDialog({ fill: { ...fill, _extraParams: extraParams } })
        return
      }

      // mSelect:false — direct fill without popup
      if (confirm && fill.fillAction === 'refill' && existing.length > 0) {
        const ok = window.confirm(`Clear ${existing.length} existing row(s) and refill?`)
        if (!ok) return
      }
      // If extraParams contains parent row data (from autoFill context), use it as parentRow
      const params = { ...resolveFillParams(fill, extraParams && Object.keys(extraParams).length ? extraParams : undefined), ...(extraParams ?? {}) }
      const res = await queryData(svc.appName, fill.sql.sql, params)
      const srcRows = res.data?.rows ?? []
      await applyFillRows(srcRows, fill, existing)
    }
    // Replay any fillData calls that were queued before this handler was registered
    // (e.g. OnFieldValueChange for initialValues fields fires during newForm() before grid mounts)
    const pending = (svc as any)._pendingFillCalls as Array<{ docName: string; fillName: string; confirm: boolean; params?: Record<string, any> }>
    const myPending = pending.filter(p => p.docName === doc.name)
    if (myPending.length) {
      ;(svc as any)._pendingFillCalls = pending.filter(p => p.docName !== doc.name)
      const handler = (svc as any)._fillHandlers[doc.name]
      setTimeout(() => {
        myPending.forEach(p => handler(p.fillName, p.confirm, p.params))
      }, 0)
    }

    // ── Auto-trigger fills with autoFill:true when the grid mounts ──────────
    // fillData entries with autoFill:true should run automatically (no popevents script needed).
    // This mirrors Oracle behaviour where autoFill:true means the fill runs without user action.
    // Pass parentRowData as extra params so :stno/:iono params from the parent row resolve.
    const autoFills = dcFills.filter((f: any) => f.autoFill === true)
    if (autoFills.length) {
      const handler = (svc as any)._fillHandlers[doc.name]
      // parentParams will be populated at call-time from the popgrid context
      // (passed via extraParams when the fill handler is invoked from SubGridDialog)
      const parentParams: Record<string, any> = {}
      // Pre-load options for isReference no-param fields targeted by fill dataMap
      // so applyFillRows Strategy 3 (text→isReference) can match by label correctly
      const preloadForFill = async () => {
        // ── Guard: skip autoFill for fills whose fillAction would destroy
        // server-loaded rows (refill/clear-and-fill) when the grid already has data.
        // openForm loads saved rows from the DB; autoFill must not wipe them.
        // Only run autoFill on a genuinely new/empty grid, or for fills that
        // append (append/fill action) rather than replace.
        const currentRows = (svc.values[doc.tableName] as any[]) ?? []
        const hasServerRows = currentRows.length > 0
        const fillsToRun = hasServerRows
          ? autoFills.filter((f: any) =>
              f.fillAction !== 'refill' && f.fillAction !== 'clear and fill' && f.fillAction !== 'Clear and Fill'
            )
          : autoFills
        if (!fillsToRun.length) return

        for (const fill of fillsToRun) {
          const tarFields = (fill.dataMap ?? []).map((m: any) => m.tarField).filter(Boolean)
          for (const tarFieldName of tarFields) {
            if ((svc as any).fieldOptions?.[tarFieldName]?.length > 0) continue
            const fSchema = doc.fields.find((f: any) => f.name === tarFieldName)
            if (!fSchema?.isReference || !fSchema?.sql?.sql?.trim()) continue
            const sqlParams = (fSchema.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
            if (sqlParams.length > 0) continue  // skip param-dependent fields
            try {
              const res = await queryData(svc.appName, fSchema.sql.sql, {})
              const rows: any[] = res.data?.rows ?? []
              if (!rows.length) continue
              const cols = Object.keys(rows[0])
              const srcField = (fSchema.sql.sourceField ?? '').toLowerCase()
              const valueCol = cols.find((c: string) => c.toLowerCase() === srcField) ?? cols[0]
              const labelCol = cols.length > 1 ? cols[1] : cols[0]
              const opts = rows.map((row: any) => ({
                value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? ''),
                ...row
              }))
              ;(svc as any).fieldOptions = { ...(svc as any).fieldOptions, [tarFieldName]: opts }
            } catch {}
          }
        }
        // Now run the fills with parent params
        fillsToRun.forEach((f: any) => handler(f.name, false, Object.keys(parentParams).length ? parentParams : undefined))
      }
      setTimeout(() => { preloadForFill() }, 100)
    }
    // ── Auto Show: if any fill has autoShow=true, open popup when all params are ready ──
    // Conditions:
    //   1. autoShow=true on the fill
    //   2. This grid (doc) has 0 rows (new record or cleared)
    //   3. ALL SQL params have non-empty values (e.g. :iono from dc2 needs dc2 to have rows)
    // On mount: check once (covers case where params are already set).
    // Also subscribes to onGridRowsChange so when a SOURCE grid (e.g. dc2) gets rows,
    // dc3 auto-triggers its fill with the now-available :iono param.
    const autoShowFills = dcFills.filter((f: any) => f.autoShow)
    if (autoShowFills.length > 0) {
      const handler = (svc as any)._fillHandlers[doc.name]
      let _autoShowFired = false  // only trigger once per mount

      const checkAndAutoShow = () => {
        if (_autoShowFired) return
        const currentRows = (svc.values[doc.tableName] as any[]) ?? []
        if (currentRows.length > 0) { _autoShowFired = true; return }  // has data — skip
        for (const f of autoShowFills) {
          const params = resolveFillParams(f)
          const allReady = Object.values(params).every(v => v !== null && v !== undefined && v !== '')
          if (allReady) {
            _autoShowFired = true
            handler(f.name, false)
            break
          }
        }
      }

      // Check on mount (delayed to let form finish loading)
      setTimeout(checkAndAutoShow, 400)

      // Also re-check whenever ANY grid's rows change (e.g. dc2 filled → :iono now available)
      const unsubGrid = (svc as any).onGridRowsChange?.((changedTable: string, changedRows: any[]) => {
        if (_autoShowFired) return
        // Only react to OTHER grids (not ourselves)
        if (changedTable === doc.tableName) return
        if (changedRows.length > 0) {
          setTimeout(checkAndAutoShow, 100)
        }
      })
      const origCleanup = () => { delete (svc as any)._fillHandlers[doc.name] }
      return () => { origCleanup(); unsubGrid?.() }
    }

    return () => { delete (svc as any)._fillHandlers[doc.name] }
  }, [svc, doc.name, doc.tableName])

  // ── Load fill rows when fillDialog is opened programmatically (dc2.fillData) ──
  useEffect(() => {
    if (!fillDialog || !fillLoading) return
    const fill = fillDialog.fill
    if (!fill?.sql?.sql) { setFillLoading(false); return }
    const params = { ...resolveFillParams(fill), ...(fill._extraParams ?? {}) }
    queryData(svc.appName, fill.sql.sql, params)
      .then(res => {
        const rows = res.data?.rows ?? []
        // For 'append' mode, exclude rows already in the grid (by uniqueKey)
        if (fill.fillAction === 'append' && fill.uniqueKey) {
          const existing = (svc.values[doc.tableName] as any[]) ?? []
          const usedKeys = new Set(existing.map((r: any) => String(r[fill.uniqueKey] ?? '')))
          setFillRows(rows.filter((r: any) => !usedKeys.has(String(r[fill.uniqueKey] ?? ''))))
        } else {
          setFillRows(rows)
        }
      })
      .catch(() => setFillRows([]))
      .finally(() => setFillLoading(false))

    // Pre-load fieldOptions for all isReference fields so Strategy 2 cache
    // lookup works synchronously when Apply is clicked — no race with Save.
    ;(async () => {
      const refFields = doc.fields.filter((f: any) =>
        f.isReference && f.sql?.sourceField && f.sql?.sql &&
        ((svc as any).fieldOptions?.[f.name] ?? []).length === 0
      )
      for (const rf of refFields) {
        try {
          const rfSql = rf.sql.sql
          const rfParams: Record<string, any> = {}
          const rfParamNames = (rfSql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1))
          for (const pName of rfParamNames) {
            const pv = (svc.values as any)[pName] ?? (svc.values as any)[pName.toLowerCase()]
            rfParams[pName] = pv && typeof pv === 'object' && 'value' in pv ? (pv as any).value : pv
          }
          const allReady = Object.values(rfParams).every(v => v !== null && v !== undefined && v !== '')
          if (!allReady) continue
          const rfRes = await queryData(svc.appName, rfSql, rfParams)
          const rfRows: any[] = rfRes.data?.rows ?? []
          if (rfRows.length) {
            const rfCols = Object.keys(rfRows[0])
            const srcF = rf.sql.sourceField.toLowerCase()
            const vCol = rfCols.find((c: string) => c.toLowerCase() === srcF) ?? rfCols[0]
            const lCol = rfCols.length > 1 ? rfCols[1] : rfCols[0]
            const opts = rfRows.map((r: any) => ({ value: r[vCol], label: String(r[lCol] ?? r[vCol] ?? '') }))
            ;(svc as any).fieldOptions = { ...(svc as any).fieldOptions, [rf.name]: opts }
          }
        } catch { /* silently skip */ }
      }
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillDialog, fillLoading])

  // ── applyFillRows — shared by mSelect:false direct fill and Apply button ─────
  // Sets the grid rows then fires all scheme/field events that addRow() fires.
  const applyFillRows = async (srcRows: any[], fill: any, existingRows: any[]) => {
    const fieldMap = Object.fromEntries(doc.fields.map((f: any) => [f.name, f]))
    const newRows = await Promise.all(srcRows.map(async (srcRow: any) => {
      // Start with default values + evaluated expressions (same as addRow)
      const newRow: any = { [`${doc.tableName}id`]: 0 }
      for (const f of doc.fields) newRow[f.name] = f.defaultValue ?? null
      // Apply row expressions for defaults (e.g. expr fields, computed defaults)
      const initialised = applyRowExpressions(newRow, doc.fields, svc.values, true, _getDCProxies(svc), new Set(), rows.length)
      // Apply autoSelect for fields with exactly 1 option
      for (const f of doc.fields) {
        if (!f.autoSelect) continue
        if (initialised[f.name] !== null && initialised[f.name] !== undefined && initialised[f.name] !== '') continue
        const opts: any[] = (svc as any).fieldOptions?.[f.name] ?? []
        if (opts.length === 1) initialised[f.name] = opts[0]
      }
      // Copy initialised values into newRow so dataMap overrides below work correctly
      Object.assign(newRow, initialised)
      for (const m of fill.dataMap) {
        const rawSrc = srcRow[m.srcField] ?? srcRow[m.srcField?.toUpperCase()]

        if (rawSrc === undefined) continue
        const fSchema = fieldMap[m.tarField]

        // For plain Input/character fields (not isReference), unwrap any option object
        // that may have been created by resolveChainedSqlFields, storing just the primitive.
        const isPlainField = !fSchema?.isReference && fSchema?.modeOfEntry !== 'Select'
        const raw = (isPlainField && rawSrc && typeof rawSrc === 'object' && 'value' in rawSrc && !Array.isArray(rawSrc))
          ? (rawSrc as any).value ?? (rawSrc as any).label ?? rawSrc
          : rawSrc

        if (fSchema?.fieldType === 'numeric') {
          // Coerce to number, respect fieldDecimal
          const num = Number(raw)
          newRow[m.tarField] = isNaN(num) ? null : num
        } else if (fSchema?.fieldType === 'date' || fSchema?.fieldType === 'datetime') {
          // Normalise date to YYYY-MM-DD (HTML date input format)
          // Accept DD/MM/YYYY, DD-MM-YYYY, or ISO
          if (raw) {
            const s = String(raw).trim()
            const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/)
            if (dmyMatch) {
              newRow[m.tarField] = `${dmyMatch[3]}-${dmyMatch[2].padStart(2,'0')}-${dmyMatch[1].padStart(2,'0')}`
            } else {
              newRow[m.tarField] = s  // assume ISO or leave as-is
            }
          } else {
            newRow[m.tarField] = null
          }
        } else if (fSchema?.isReference && fSchema?.sql?.sourceField) {
          // isReference Select field: needs {value: FK_id, label: display_text}.
          // Strategy 1: fill SQL includes the sourceField column directly
          const srcValueField = fSchema.sql.sourceField
          const fkFromSrc = srcRow[srcValueField]
            ?? srcRow[srcValueField.toUpperCase()]
            ?? srcRow[srcValueField.toLowerCase()]

          if (fkFromSrc !== undefined && fkFromSrc !== null) {
            // FK id found directly in fill SQL — verify it exists in the field's loaded options
            // Try exact match first, then case-insensitive key lookup
            const _fo = ctx?.fieldOptions ?? (svc as any).fieldOptions ?? {}
            const _foKey = Object.keys(_fo).find(k => k.toLowerCase() === m.tarField.toLowerCase()) ?? m.tarField
            const tarOpts: any[] = _fo[_foKey] ?? []
            console.debug('[fillData:FK]', { tarField: m.tarField, foKey: _foKey, tarOptsCount: tarOpts.length, fkFromSrc, allFoKeys: Object.keys(_fo) })
            const optMatch = tarOpts.find((o: any) => String(o.value) === String(fkFromSrc))
            if (optMatch) {
              // FK exists in options — use the matched option (correct label from options)
              newRow[m.tarField] = optMatch
            } else if (tarOpts.length > 0) {
              // FK not in current options — re-fetch field SQL to get all options including this FK
              console.debug('[fillData:FK:refetch]', { tarField: m.tarField, fkFromSrc, reason: 'not in cached opts' })
              try {
                const reRes = await queryData(svc.appName, fSchema.sql!.sql, svc.values as any)
                const reRows: any[] = reRes.data?.rows ?? []
                if (reRows.length) {
                  const reCols = Object.keys(reRows[0])
                  const reSrcF = (fSchema.sql!.sourceField ?? '').toLowerCase()
                  const reVCol = reCols.find((c: string) => c.toLowerCase() === reSrcF) ?? reCols[0]
                  const reLCol = reCols.length > 1 ? reCols[1] : reCols[0]
                  const freshOpts = reRows.map((r: any) => ({ value: r[reVCol], label: String(r[reLCol] ?? r[reVCol] ?? ''), ...r }))
                  if (ctx) ctx.fieldOptions = { ...ctx.fieldOptions, [m.tarField]: freshOpts }
                  console.debug('[fillData:FK:refetch] fresh opts:', freshOpts.length, freshOpts.map((o:any)=>o.label))
                  const freshMatch = freshOpts.find((o: any) => String(o.value) === String(fkFromSrc))
                  if (freshMatch) {
                    newRow[m.tarField] = freshMatch
                  } else {
                    // Still not found — label fallback
                    const rawStr = String(raw ?? '').toLowerCase().trim()
                    const lm = freshOpts.find((o: any) => String(o.label ?? '').toLowerCase() === rawStr)
                    newRow[m.tarField] = lm ?? { value: fkFromSrc, label: String(raw ?? '') }
                  }
                } else {
                  newRow[m.tarField] = { value: fkFromSrc, label: String(raw ?? '') }
                }
              } catch (e) {
                console.warn('[fillData:FK:refetch] failed', e)
                newRow[m.tarField] = { value: fkFromSrc, label: String(raw ?? '') }
              }
            } else {
              // Options not loaded yet — fetch now and validate
              try {
                const optRes = await queryData(svc.appName, fSchema.sql!.sql, svc.values as any)
                const optRows: any[] = optRes.data?.rows ?? []
                if (optRows.length) {
                  const oCols = Object.keys(optRows[0])
                  const srcF = (fSchema.sql!.sourceField ?? '').toLowerCase()
                  const vCol = oCols.find((c: string) => c.toLowerCase() === srcF) ?? oCols[0]
                  const lCol = oCols.length > 1 ? oCols[1] : oCols[0]
                  const freshOpts = optRows.map((r: any) => ({ value: r[vCol], label: String(r[lCol] ?? r[vCol] ?? ''), ...r }))
                  if (ctx) ctx.fieldOptions = { ...ctx.fieldOptions, [m.tarField]: freshOpts }
                  const match = freshOpts.find((o: any) => String(o.value) === String(fkFromSrc))
                  newRow[m.tarField] = match ?? { value: fkFromSrc, label: String(raw ?? '') }
                } else {
                  newRow[m.tarField] = { value: fkFromSrc, label: String(raw ?? '') }
                }
              } catch {
                newRow[m.tarField] = { value: fkFromSrc, label: String(raw ?? '') }
              }
            }
          } else {
            const rawNum = Number(raw)
            const isNumericFk = !isNaN(rawNum) && rawNum > 0 &&
              String(raw).trim() !== '' && /^\d+$/.test(String(raw).trim())
            const opts: any[] = (svc as any).fieldOptions?.[m.tarField] ?? []

            const rawStr2 = String(raw ?? '').toLowerCase().trim()
            // dataFor='label' (default): match fill value against option labels
            if ((m.dataFor ?? 'label') === 'label' && rawStr2) {
              console.debug('[fillData:label]', { tarField: m.tarField, rawStr2, optsCount: opts.length, fSchema_sql: fSchema?.sql?.sql?.slice(0,80) })
              let searchOpts = opts
              // If options empty, fetch now
              if (!searchOpts.length && fSchema?.sql?.sql) {
                try {
                  const oRes = await queryData(svc.appName, fSchema.sql!.sql, svc.values as any)
                  const oRows: any[] = oRes.data?.rows ?? []
                  if (oRows.length) {
                    const oCols = Object.keys(oRows[0])
                    const srcF2 = (fSchema.sql!.sourceField ?? '').toLowerCase()
                    const vCol2 = oCols.find((c: string) => c.toLowerCase() === srcF2) ?? oCols[0]
                    const lCol2 = oCols.length > 1 ? oCols[1] : oCols[0]
                    searchOpts = oRows.map((r: any) => ({ value: r[vCol2], label: String(r[lCol2] ?? r[vCol2] ?? ''), ...r }))
                    if (ctx) ctx.fieldOptions = { ...ctx.fieldOptions, [m.tarField]: searchOpts }
                  }
                } catch {}
              }
              const labelMatch = searchOpts.find((o: any) =>
                String(o.label ?? '').toLowerCase().trim() === rawStr2 ||
                Object.values(o).some((v: any) => String(v ?? '').toLowerCase().trim() === rawStr2)
              )
              if (labelMatch) {
                newRow[m.tarField] = labelMatch
              } else {
                // No label match — store as raw string for now
                newRow[m.tarField] = raw
              }
            } else if (isNumericFk && (m.dataFor ?? 'label') === 'value') {
              // Strategy 2a: dataFor='value' — raw IS the FK id — look up label from cached options
              const matched = opts.find((o: any) => String(o.value) === String(rawNum))
              if (matched) {
                newRow[m.tarField] = matched
              } else {
                // Options not cached (param-dependent field like uom requires itemname).
                // Try to load options on-demand using already-resolved row params.
                const sqlParams = (fSchema?.sql?.sql ?? '').match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []
                const bindP: Record<string, any> = {}
                let canLoad = sqlParams.length > 0
                for (const sp of sqlParams) {
                  const pName = sp.slice(1)
                  const pLow  = pName.toLowerCase()
                  const pVal  = newRow[pLow] ?? newRow[pName] ?? (svc.values as any)[pLow]
                  const pRaw  = resolveBindParam(pLow, pVal, doc.fields)
                  if (pRaw === null || pRaw === undefined || pRaw === '') { canLoad = false; break }
                  bindP[pName] = pRaw
                }
                if (canLoad && fSchema?.sql?.sql) {
                  try {
                    const optRes = await queryData(svc.appName, fSchema.sql.sql, bindP)
                    const optRows: any[] = optRes.data?.rows ?? []
                    const srcF = fSchema.sql.sourceField
                    const lblCols = (fSchema.sql.fields ?? []).filter((c: string) => c !== srcF)
                    const loadedOpts = optRows.map((r: any) => {
                      // PostgreSQL returns lowercase col names; schema fields are uppercase
                      const getCol = (c: string) => r[c] ?? r[c?.toLowerCase()] ?? r[c?.toUpperCase()]
                      return {
                        value: getCol(srcF),
                        label: String(getCol(lblCols[0]) ?? ''),
                        ...r,
                      }
                    })
                    // Cache for future use
                    ;(svc as any).fieldOptions = { ...(svc as any).fieldOptions, [m.tarField]: loadedOpts }
                    const found = loadedOpts.find((o: any) => String(o.value) === String(rawNum))
                    newRow[m.tarField] = found ?? { value: rawNum, label: String(rawNum) }
                  } catch {
                    newRow[m.tarField] = { value: rawNum, label: String(rawNum) }
                  }
                } else {
                  newRow[m.tarField] = { value: rawNum, label: String(rawNum) }
                }
              }
            } else {
              // Strategy 3: raw is display text — look up FK from options cache by label
              // ONLY match within this field's own options to prevent cross-cache contamination
              // (e.g. ptype cache {value:'DYEING'} wrongly matching proname fill 'DYEING')
              const rawStr = String(raw ?? '').toLowerCase().trim()
              const matchedByLabel = opts.find((o: any) =>
                String(o.label ?? '').toLowerCase() === rawStr ||
                String(o.value ?? '') === rawStr
              )
              if (matchedByLabel) {
                newRow[m.tarField] = matchedByLabel
              } else if (opts.length > 0) {
                // Options loaded but no label match — fill value is invalid for this field.
                // Store __invalid__ sentinel so resolveAndNotify skips cross-cache matching.
                // Also fire toast immediately so user sees the error right after fill applies.
                const rawLabel = String(raw ?? '')
                newRow[m.tarField] = { __invalid__: true, value: null, label: rawLabel, _rawFill: rawLabel }
                const tarFieldSchema = fSchema
                const tarCaption = tarFieldSchema?.caption || m.tarField
                // Show error immediately after fill renders
                setTimeout(() => toast.error(`Invalid selection for ${tarCaption}: '${rawLabel}' does not exist in ${tarCaption} list`), 100)
              } else if (fSchema?.sql?.sql && opts.length === 0) {
                // Options cache empty (param-dependent field) — load on-demand by label
                // e.g. uom stores text "NOS" in purinddet, needs {value: UOMMASID, label: "NOS"}
                const sqlParams3 = (fSchema.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
                const bindP3: Record<string, any> = {}
                let canLoad3 = true
                for (const sp of sqlParams3) {
                  const pName = sp.slice(1)
                  const pLow  = pName.toLowerCase()
                  const pVal  = newRow[pLow] ?? newRow[pName] ?? (svc.values as any)[pLow]
                  // Use resolveBindParam: character fields get .label (display text like docid),
                  // numeric FK fields get .value. This fixes :iono → docid text for styleno SQL.
                  const pRaw  = resolveBindParam(pLow, pVal, doc.fields)
                  if (pRaw === null || pRaw === undefined || pRaw === '') { canLoad3 = false; break }
                  bindP3[pName] = pRaw
                }
                if (canLoad3) {
                  try {
                    const optRes3 = await queryData(svc.appName, fSchema.sql.sql, bindP3)
                    const optRows3: any[] = optRes3.data?.rows ?? []
                    const srcF3   = fSchema.sql.sourceField
                    const lblCols3 = (fSchema.sql.fields ?? []).filter((c: string) => c !== srcF3)
                    const getCol3  = (r: any, c: string) => r[c] ?? r[c?.toLowerCase()] ?? r[c?.toUpperCase()]
                    const loadedOpts3 = optRows3.map((r: any) => ({
                      value: getCol3(r, srcF3),
                      label: String(getCol3(r, lblCols3[0]) ?? ''),
                      ...r,
                    }))
                    ;(svc as any).fieldOptions = { ...(svc as any).fieldOptions, [m.tarField]: loadedOpts3 }
                    const found3 = loadedOpts3.find((o: any) =>
                      String(o.label ?? '').toLowerCase() === rawStr ||
                      String(o.value ?? '') === rawStr
                    )
                    newRow[m.tarField] = found3 ?? { value: raw, label: String(raw) }
                  } catch {
                    newRow[m.tarField] = { value: raw, label: String(raw) }
                  }
                } else {
                  // Strategy 4: batch FK resolution after Promise.all
                  newRow[m.tarField] = { __needsFK: true, label: String(raw ?? ''), field: m.tarField, fSchema }
                }
              } else {
                // Strategy 4: batch FK resolution after Promise.all
                newRow[m.tarField] = { __needsFK: true, label: String(raw ?? ''), field: m.tarField, fSchema }
              }
            }
          }
        } else {
          // For Select List fields (selectMode='list'): wrap as option object
          // {value: raw, label: raw} to match runtime format when user selects manually.
          // e.g. cate = 'Supply' → {value: "Supply", label: "Supply"}
          // For plain Input/Fill fields: store raw directly.
          // Only wrap as option object if field is a TRUE list Select
          // (has actual listValue options). Many Input fields have selectMode:'list'
          // as a default — checking listValue prevents wrapping plain text fields
          // like 'formulae' that are Input type with no list options.
          const tarFieldDef = fSchema ?? doc.fields.find((ff: any) => ff.name === m.tarField)
          const isTrueListSelect = tarFieldDef?.modeOfEntry === 'Select' &&
            (tarFieldDef?.selectMode === 'list') &&
            !!(tarFieldDef?.listValue?.trim() || tarFieldDef?.listConfig?.listValue?.length)
          if (isTrueListSelect) {
            const rawStr = String(raw ?? '')
            newRow[m.tarField] = { value: rawStr, label: rawStr }
          } else {
            newRow[m.tarField] = raw
          }
        }
      }
      // ── Resolve Fill child fields from fieldOptions cache ──────────────────
      // Fill children (e.g. hsncode, taxgroup from itemname) are only set when
      // setCell fires. In applyFillRows we must resolve them manually.
      //
      // The option object in newRow[fillSource] only has { value, label } —
      // NOT the extra SQL columns like HSNCODE, TAXGRNAME.
      // The FULL option object (with all SQL columns) lives in fieldOptions cache.
      // Strategy: find the full option from fieldOptions using the stored FK value.
      const fillChildFields = doc.fields.filter((f: any) =>
        f.modeOfEntry === 'Fill' && f.fillSource && f.fillTarget
      )
      for (const fc of fillChildFields as any[]) {
        if (newRow[fc.name] !== null && newRow[fc.name] !== undefined && newRow[fc.name] !== '') continue
        const srcVal = newRow[fc.fillSource] ?? initialised[fc.fillSource]
        if (srcVal === null || srcVal === undefined || srcVal === '') continue

        const srcId = srcVal && typeof srcVal === 'object' && 'value' in srcVal
          ? (srcVal as any).value
          : srcVal

        // Look up full option from fieldOptions cache
        // The itemname Select SQL returns all columns (HSNCODE, TAXGRNAME, etc.)
        // so the cached option object has all Fill target columns.
        let opts: any[] = (svc as any).fieldOptions?.[fc.fillSource] ?? []

        // If cache empty, check if srcRow itself has the fillTarget column
        // (fill SQL may have selected it directly)
        if (!opts.length) {
          // Try srcRow columns directly before giving up
          const target2 = String(fc.fillTarget)
          const fromSrcDirect = srcRow[target2] ?? srcRow[target2.toUpperCase()] ?? srcRow[target2.toLowerCase()]
          if (fromSrcDirect !== undefined && fromSrcDirect !== null) {
            newRow[fc.name] = fromSrcDirect
            continue
          }
        }

        const fullOpt = opts.find((o: any) => String(o.value) === String(srcId))

        if (fullOpt) {
          const target = String(fc.fillTarget)
          const v = fullOpt[target] ?? fullOpt[target.toUpperCase()] ?? fullOpt[target.toLowerCase()]
          if (v !== undefined && v !== null) { newRow[fc.name] = v; continue }
        }

        // Fallback: check srcRow directly (fill SQL may include the column)
        const target = String(fc.fillTarget)
        const fromSrc = srcRow[target] ?? srcRow[target.toUpperCase()] ?? srcRow[target.toLowerCase()]
        if (fromSrc !== undefined && fromSrc !== null) newRow[fc.name] = fromSrc
      }

      // ── Apply field-level fills (modeOfEntry=Fill, fillSource) ──────────────
      // Fields like taxgroup (fillSource=process, fillTarget=TAXGROUP) get their
      // value from the option object of their fillSource field in the same row.
      for (const fc of doc.fields) {
        if (fc.modeOfEntry !== 'Fill' || !fc.fillSource || !fc.fillTarget) continue
        const srcVal = newRow[fc.fillSource]
        if (!srcVal || typeof srcVal !== 'object' || !('value' in srcVal)) continue
        const targetCol = String(fc.fillTarget).toUpperCase()
        const fillVal = srcVal[targetCol] ?? srcVal[targetCol.toLowerCase()] ??
          Object.entries(srcVal).find(([k]) => k.toUpperCase() === targetCol)?.[1]
        if (fillVal !== undefined && fillVal !== null) newRow[fc.name] = fillVal
      }

      return newRow
    }))  

    // ── Batch-resolve any isReference fields that still need FK lookup ────────
    // Collect all unique (field, label) pairs needing resolution
    const needsResolve = new Map<string, { fSchema: any, labels: Set<string> }>()
    for (const row of newRows) {
      for (const key of Object.keys(row)) {
        const v = row[key]
        if (v && typeof v === 'object' && v.__needsFK) {
          if (!needsResolve.has(key)) needsResolve.set(key, { fSchema: v.fSchema, labels: new Set() })
          needsResolve.get(key)!.labels.add(v.label)
        }
      }
    }

    // For each field needing resolution, do ONE query to get all FK ids at once
    const fkCache: Record<string, Record<string, any>> = {}  // field → label → fkId
    for (const [fieldName, { fSchema: rfs, labels }] of needsResolve) {
      fkCache[fieldName] = {}
      try {
        const refTable = rfs.sourceTable ?? ''
        const refField = rfs.sql?.sourceField ?? ''
        const sqlCols  = (rfs.sql?.sql ?? '').match(/select\s+([\w.]+)\s*,\s*([\w.]+)/i)
        const labelCol = sqlCols ? sqlCols[2].replace(/.*\./, '') : ''
        if (refTable && refField && labelCol && labels.size > 0) {
          // Use IN clause to resolve all labels in one query
          const labelList = [...labels].map((_, i) => `:v${i}`).join(',')
          const labelVals = Object.fromEntries([...labels].map((l, i) => [`v${i}`, l]))
          const res = await queryData(svc.appName,
            `SELECT ${refField}, ${labelCol} FROM ${refTable} WHERE ${labelCol} IN (${labelList})`,
            labelVals
          )
          for (const r of (res.data?.rows ?? [])) {
            const lbl = String(r[labelCol] ?? r[labelCol.toUpperCase()] ?? '')
            const fkId = r[refField] ?? r[refField.toUpperCase()] ?? r[refField.toLowerCase()]
            if (lbl && fkId != null) fkCache[fieldName][lbl.toLowerCase()] = fkId
          }
        }
      } catch { /* skip */ }
    }

    // Apply resolved FK ids to rows
    const resolvedRows = newRows.map(row => {
      const r = { ...row }
      for (const key of Object.keys(r)) {
        const v = r[key]
        if (v && typeof v === 'object' && v.__needsFK) {
          const fkId = fkCache[key]?.[v.label.toLowerCase()]
          r[key] = fkId != null ? { value: fkId, label: v.label } : v.label
        }
      }
      return r
    })

    const merged = fill.fillAction === 'refill' ? resolvedRows : [...existingRows, ...resolvedRows]
    svc.setGridRows(doc.tableName, merged)

    // ── Re-evaluate cross-DC expr fields after fill rows are set ─────────────
    // Fields like agross=dc2.sumWhere(...) read OTHER dc's svc.values.
    // They must evaluate AFTER svc.setGridRows so svc.values[dc3.tableName]
    // has the fully populated rows with staxcode, taxparticulars etc.
    const crossDcExprFields = doc.fields.filter((f: any) =>
      f.exprMode === 'expr' && f.expression &&
      (f.expression.includes('dc2') || f.expression.includes('dc3') || f.expression.includes('dc4') || f.expression.includes('dc5'))
    )
    if (crossDcExprFields.length > 0) {
      setTimeout(() => {
        const proxies = _getDCProxies(svc)
        const current = (svc.values[doc.tableName] as any[]) ?? []
        if (!current.length) return
        const reEvaled = current.map((row: any) => {
          let updated = { ...row }
          for (const f of crossDcExprFields as any[]) {
            try {
              // Unwrap option objects in row so dc2.sumWhere(key, staxcode, val)
              // receives the label string not [object Object]
              const unwrappedRow: Record<string, any> = {}
              for (const [k, v] of Object.entries(updated)) {
                if (v && typeof v === 'object' && 'value' in v && 'label' in v) {
                  // For Select fields: keep the full option object so sumWhere
                  // can match by both value (FK id) and label.
                  // The buildDCProxy sumWhere already handles option objects:
                  //   cellRaw = cellVal.value ?? cellVal.label
                  //   matched = String(cellRaw) === String(matchValue)
                  // So pass the FK value directly for exact match.
                  unwrappedRow[k] = (v as any).value
                } else {
                  unwrappedRow[k] = v
                }
              }
              const scope = { ...svc.values, ...unwrappedRow, ...proxies }
              const result = evalRowExpr(f.expression, scope)
              if (result !== null && result !== undefined) {
                updated = { ...updated, [f.name]: result }
              }
            } catch { /* skip */ }
          }
          return updated
        })
        const changed = reEvaled.some((r: any, i: number) => {
          return crossDcExprFields.some((f: any) => r[f.name] !== current[i]?.[f.name])
        })
        if (changed) svc.setGridRows(doc.tableName, reEvaled)
      }, 100)
    }

    // ── Trigger exprMode:sql fields for each newly filled row ────────────────
    // applyFillRows sets row values via setGridRows (not setCell), so SQL expr
    // evaluation never fires automatically. Run it here for each filled row.
    const sqlExprFieldsFill = doc.fields.filter((f: any) =>
      f.exprMode === 'sql' && f.sql?.sql?.trim()
    )
    if (sqlExprFieldsFill.length > 0) {
      ;(async () => {
        // Small delay to let svc.values settle after setGridRows
        await new Promise(r => setTimeout(r, 50))
        // Use merged directly — svc.values may lag or have empty Fill values
        // merged has the fresh Fill data applied
        const patchAll: Record<number, Record<string, any>> = {}
        for (let ri = 0; ri < merged.length; ri++) {
          const row = merged[ri]
          for (const sf of sqlExprFieldsFill) {
            try {
              const sqlParams = (sf.sql.sql.match(/:([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
              const bindParams: Record<string, any> = {}
              for (const p of sqlParams) {
                let v: any = resolveBindParam(p, row[p] ?? row[p.toUpperCase()], doc.fields)
                // Already resolved via resolveBindParam — try Fill source if still empty
                // e.g. taxgroup param → look in itemname option object for TAXGRNAME column
                if (v === null || v === undefined || v === '') {
                  const fillSrcField = doc.fields.find((ff: any) =>
                    ff.modeOfEntry === 'Fill' && (ff.name.toLowerCase() === p || (ff.fillTarget ?? '').toLowerCase() === p)
                  )
                  if (fillSrcField?.fillSource) {
                    const srcVal = row[fillSrcField.fillSource] ?? row[fillSrcField.fillSource.toUpperCase()]
                    if (srcVal && typeof srcVal === 'object') {
                      // Option object from Select field — look for column matching param name
                      v = srcVal[p] ?? srcVal[p.toUpperCase()] ?? srcVal[fillSrcField.fillTarget ?? p]
                    }
                  }
                  // Also try fieldOptions cache — find option matching current itemname value
                  if ((v === null || v === undefined || v === '') && fillSrcField?.fillSource) {
                    const srcFieldName = fillSrcField.fillSource
                    const srcVal = row[srcFieldName]
                    const srcId = srcVal && typeof srcVal === 'object' ? srcVal.value : srcVal
                    const opts: any[] = (svc as any).fieldOptions?.[srcFieldName] ?? []
                    const opt = opts.find((o: any) => String(o.value) === String(srcId))
                    if (opt) v = opt[p] ?? opt[p.toUpperCase()] ?? opt[(fillSrcField.fillTarget ?? '').toUpperCase()]
                  }
                }
                // Fall back to header values
                if (v === null || v === undefined || v === '') {
                  v = (svc.values as any)[p] ?? (svc.values as any)[p.toLowerCase()]
                }
                bindParams[p] = resolveBindParam(p, v, doc.fields)
              }
              const hasMissing = Object.values(bindParams).some(v => v === null || v === undefined || v === '')
              if (hasMissing) { continue }
              const res = await queryData(svc.appName, sf.sql.sql, bindParams)
              const rows2: any[] = res.data?.rows ?? []
              if (rows2.length > 0) {
                if (!patchAll[ri]) patchAll[ri] = {}
                patchAll[ri][sf.name] = Object.values(rows2[0])[0] ?? null
              }
            } catch { /* skip */ }
          }
        }
        if (Object.keys(patchAll).length > 0) {
          const current = (svc.values[doc.tableName] as any[]) ?? []
          const patched = current.map((r: any, i: number) =>
            patchAll[i] ? { ...r, ...patchAll[i] } : r
          )
          svc.setGridRows(doc.tableName, patched)

          // Resolve chain for each row — handles any depth (A→B→C→D→E)
          const chainPatch: Record<number, Record<string, any>> = {}
          await Promise.all(merged.map(async (row: any, ri: number) => {
            const rowBase = { ...row, ...(patchAll[ri] ?? {}) }
            const remaining = sqlExprFieldsFill.filter((sf: any) => patchAll[ri]?.[sf.name] === undefined)
            if (remaining.length === 0) return
            const chained = await resolveChainedSqlFields(remaining, rowBase, svc.values as any)
            if (Object.keys(chained).length > 0) chainPatch[ri] = chained
          }))
          if (Object.keys(chainPatch).length > 0) {
            const current2 = (svc.values[doc.tableName] as any[]) ?? []
            const patched2 = current2.map((r: any, i: number) =>
              chainPatch[i] ? { ...r, ...chainPatch[i] } : r
            )
            svc.setGridRows(doc.tableName, patched2)
          }
        }
      })()
    }

    // ── Per-row event firing ──────────────────────────────────────────────────
    // For each new row we'd normally fire: OnRowAdd (18), DC.onRowAdd, every
    // field's OnInit, OnFieldValueChange for mapped fields, and OnRowChange (17).
    // That's ~ (3 + fieldCount × 2) event invocations per row. At 15k rows it
    // runs into hundreds of thousands of scheme-action iterations and locks
    // the browser for many seconds. For typical interactive single-row adds
    // (Add Row button, mSelect:false direct fill, small selections) per-row
    // events are essential. For bulk fills they are virtually never needed —
    // the user is dumping data, not triggering business logic per row.
    //
    // Threshold: skip per-row events when adding > BULK_FILL_THRESHOLD rows.
    // Raised to 2500 so typical "select all and apply" with up to 2k rows
    // still fires every per-row event (OnRowAdd, OnRowChange, OnFieldValueChange).
    // Below the threshold the per-row loop is wrapped in svc.batchNotify so
    // all the cascading setValue notifications collapse into a single React
    // re-render at the end — that's what makes 2k rows feel interactive.
    const BULK_FILL_THRESHOLD = 2500
    const isBulk = newRows.length > BULK_FILL_THRESHOLD

    if (!isBulk) {
      // Batch all notifications from inside the per-row event loop. Each
      // setValue inside a scheme action would normally trigger a notify(),
      // and at 2k rows × ~12 events × 1 notify each ≈ 24k React re-renders.
      // batchNotify collapses them to one final reconciliation.
      ;(svc as any).batchNotify(() => {
        // Suppress cascade OnRowChange (17) fires that originate from setValue calls
        // inside ledgervc / scheme actions. We fire OnRowChange explicitly per row below.
        ;(svc as any)._suppressOnRowChange = true
        // Fire events for each new row — mirrors addRow() lifecycle
        const startIdx = fill.fillAction === 'refill' ? 0 : existingRows.length
        merged.slice(startIdx).forEach((_: any, offset: number) => {
          const rowIdx = startIdx + offset
          svc.setActiveRowIndex(doc.name, rowIdx)
          svc.runSchemeActions(18, doc.name, rowIdx)              // OnRowAdd (per row)
          ;(svc as any).fireDCEvent?.(doc.name, 'onRowAdd')
          for (const f of doc.fields) {
            if (f.name) svc.fireFieldEvent(f.name, 'init', rowIdx)
            // Fire OnFieldValueChange for fields that received a mapped value
            const mapped = fill.dataMap.find((m: any) => m.tarField === f.name)
            if (mapped) svc.fireFieldEvent(f.name, 'valueChange', rowIdx)
          }
        })
        // Lift suppression then fire OnRowChange once per row with correct rowIdx
        ;(svc as any)._suppressOnRowChange = false
        merged.slice(startIdx).forEach((_: any, offset: number) => {
          const rowIdx = startIdx + offset
          svc.setActiveRowIndex(doc.name, rowIdx)
          svc.runSchemeActions(17, doc.name, rowIdx)              // OnRowChange (per row)
          ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
        })

        // ── Re-enforce fill-mapped values after scheme actions ────────────────
        // ledgervc / OnFieldValueChange scheme actions may call setValue(null) to
        // reset fields before their own async lookups (e.g. etaxcode cleared, then
        // set by TDS async). On the 2nd fill the async wins and clears the fill value.
        // Re-apply any mapped value that is now null/empty to restore fill data.
        const currentRows = (svc.values[doc.tableName] as any[]) ?? []
        const reEnforced = currentRows.map((row: any, i: number) => {
          const offset = i - startIdx
          if (offset < 0 || offset >= newRows.length) return row
          const srcRow = newRows[offset]
          let patched = { ...row }
          let changed = false
          for (const m of fill.dataMap) {
            const cur = patched[m.tarField]
            const isEmpty = cur === null || cur === undefined || cur === ''
            if (isEmpty && srcRow[m.tarField] !== null && srcRow[m.tarField] !== undefined && srcRow[m.tarField] !== '') {
              patched[m.tarField] = srcRow[m.tarField]
              changed = true
            }
          }
          return changed ? patched : row
        })
        const anyPatched = reEnforced.some((r: any, i: number) => r !== currentRows[i])
        if (anyPatched) svc.setGridRows(doc.tableName, reEnforced)
      })
    } else {
      // Bulk fill — let the user know we skipped per-row scheme actions.
      // Use console.info rather than a toast so it doesn't disrupt the flow,
      // but is visible to developers debugging missing per-row behaviour.
      console.info(
        `[FillGrid] Bulk fill: ${newRows.length} rows added without firing per-row events ` +
        `(threshold ${BULK_FILL_THRESHOLD}). OnRowAdd, OnRowChange, OnFieldValueChange ` +
        `and per-field OnInit were skipped. setGridRows was called once.`
      )
    }

    // ── Apply dataMap hidden overrides ────────────────────────────────────────
    // For each mapping with hidden:true, hide the target field column globally
    // using _setFieldHidden so the column header and all cells are hidden,
    // while the value is still preserved in svc.values for save/POST.

    ///saravan change for Fill Grid Hidden Field Value Not Show in DC Fieled Value
    // const hiddenMappings = (fill.dataMap || []).filter((m: any) => m.hidden === true)
    // if (hiddenMappings.length > 0) {
    //   for (const m of hiddenMappings) {
    //     // Use global field hidden override — hides the column for all rows
    //     ;(svc as any)._setFieldHidden(m.tarField, true)
    //   }
    // }
  }

  const deleteRow = (idx: number) => {
    // Capture the deleted row data BEFORE removing it
    const deletedRow = rows[idx] ? { ...rows[idx] } : undefined

    // Remove the row first so dc2.values shows the correct post-delete count
    // inside OnRowDelete scripts — previously runSchemeActions fired before
    // setGridRows, so scripts always saw the pre-delete row count.
    const newRows = rows.filter((_, i) => i !== idx)
    svc.setGridRows(doc.tableName, newRows)
    setActiveRow(prev => prev === idx ? null : prev !== null && prev > idx ? prev - 1 : prev)

    // Scheme action: OnRowDelete — fires AFTER removal with deletedRow in scope
    // Pass rowIdx so currentRow/field proxies build from deletedRow snapshot,
    // and pass deletedRow via extraScope so scripts can access deleted row data.
    void svc.runSchemeActions(16, doc.name, idx, deletedRow ? { deletedRow } : undefined)
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowDelete')

    // Delete linked pop-grid rows (e.g. dc4 rows where subnodc4 === subkeydc2)
    if (deletedRow) {
      const popFields = doc.fields.filter((f: any) => f.popDCName)
      for (const pf of popFields) {
        const popDCName: string = (pf as any).popDCName
        const popDoc = svc.schema?.documents?.find((d: any) => d.name === popDCName)
        if (!popDoc) continue
        const subKeyField = `subkey${doc.name}`
        const subNoField  = `subno${popDCName}`
        const subKeyValue = deletedRow[subKeyField]
        if (subKeyValue == null) continue
        const popRows: any[] = svc.values[(popDoc as any).tableName] ?? []
        const filtered = popRows.filter((r: any) => r[subNoField] !== subKeyValue)
        if (filtered.length !== popRows.length) {
          svc.setGridRows((popDoc as any).tableName, filtered)
        }
      }
    }
  }

  return (
    <>
    <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden',
      flex: 1,
      minHeight: 0,
      border: '1px solid #e5e7eb', borderRadius: 6, margin: '8px 16px',
      // Note: doc.styles (width, minHeight etc.) are applied by DataContainerLayout wrapper.
      // Only apply non-layout styles here to avoid double-applying width/height.
      ...Object.fromEntries(Object.entries(doc.styles ?? {}).filter(([k]) =>
        !['width','height','minWidth','minHeight','maxWidth','maxHeight','flex','flexBasis','margin','padding'].includes(k)
      )),
      ...style }}>

      {/* Grid header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '6px 10px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#6b7280',
          textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          {doc.showTitle ? (() => {
            // Resolve {VarName} tokens in grid title.
            // Supports: appVars (e.g. {IO_Caption}), form field values (e.g. {buyer}),
            // and grid row count placeholder {rowCount}.
            const raw = doc.caption || doc.name
            if (!raw.includes('{')) return raw
            return raw.replace(/\{([^}]+)\}/g, (_: string, k: string) => {
              if (k === 'rowCount') return String(rows.length)
              const v = (svc as any).appVars?.[k] ?? svc.values[k] ?? svc.values[k.toLowerCase()]
              return v != null ? String(v) : `{${k}}`
            })
          })() : ''}
          <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 400, color: '#6b7280',
            fontFamily: 'var(--mono)' }}>{rows.length} rows</span>
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {/* FillGrid dropdown — dcFillData entries targeting this DC */}
          {/* Hidden when readonly (isDisabled) — data-load fills are not user actions */}
          {!isDisabled && (() => {
            const fills = ((svc.schema as any).dcFillData ?? [])
              .filter((f: any) => f.tarDCName === doc.name && !f.hidden)
            if (!fills.length) return null
            return (
              <FillDropdown
                fills={fills}
                onSelect={async (fill: any) => {
                  // Confirm if dc already has rows
                  const existing: any[] = [...(svc.values[doc.tableName] ?? [])]
                  if (existing.length > 0) {
                    // refill: use original 2-button confirm (already handled by fillConfirm with refill flag)
                    // append: show new 3-button confirm
                    setFillConfirm({ fill })
                    return
                  }
                  if (!fill.mSelect) {
                    // No popup — fetch and fill directly
                    try {
                      const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill))
                      const rows: any[] = res.data?.rows ?? []
                      await applyFillRows(rows, fill, existing)
                    } catch {}
                  } else {
                    // Popup with table for mSelect:true
                    setFillDialog({ fill })
                    setFillSelected(new Set())
                    setFillRows([])
                    setFillLoading(true)
                    setFillColFilters({}); setFillColDropdown(null); setFillColSearch({})
                    setFillColDropdown(null)
                    setFillColSearch({})
                    setFillMaximized(false)
                    setFillPos(null)
                    try {
                      const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill))
                      setFillRows(res.data?.rows ?? [])
                    } catch { setFillRows([]) }
                    finally { setFillLoading(false) }
                  }
                }}
              />
            )
          })()}
          {!isDisabled && doc.allowNewRow && (
            <button
              onClick={addRow}
              style={{ padding: '4px 12px', borderRadius: 5, border: 'none',
                background: primary, color: '#fff', fontSize: 11, fontWeight: 700,
                cursor: 'pointer', fontFamily: 'var(--font)' }}>
              + Add Row
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div ref={scrollRef} className="css-grid-scroll" style={{ flex: 1, overflowY: 'auto', overflowX: 'auto' }}>
        <table style={{
          width: hasFrozenCols ? 'max-content' : `${doc.tableWidth ?? 100}%`,
          // border-collapse:separate is required for position:sticky on td to work
          // Use border-spacing:0 + explicit td borders to maintain visual appearance
          borderCollapse: hasFrozenCols ? 'separate' : 'collapse',
          borderSpacing: hasFrozenCols ? 0 : undefined,
          // When frozen cols: use auto layout with explicit col widths via <col> elements
          // When no frozen: use fixed layout with percentage width for performance
          tableLayout: hasFrozenCols ? 'auto' : 'fixed',
          minWidth: [48, ...visibleFields.map(f => getColWidth(f)), 36].reduce((a, b) => a + b, 0),
        }}>
          <colgroup>
            <col style={{ width: 48, minWidth: 48 }} />
            {visibleFields.map(f => (
              <col key={f.name} style={{ width: getColWidth(f), minWidth: 50 }} />
            ))}
            {!isDisabled && doc.allowDelRow && <col style={{ width: 36, minWidth: 36 }} />}
          </colgroup>
          <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
            <tr style={{ borderBottom: '2px solid rgba(255,255,255,0.5)' }}>
              <th style={{ ...makeTh(primary), width: 48, minWidth: 48, textAlign: 'center',
                position: 'sticky', left: 0, zIndex: 3 }}>S No</th>
              {visibleFields.map(f => {
                const w = getColWidth(f)
                const freezeLeft = getFreezeLeft(f)
                const isFrozen = freezeLeft !== undefined
                return (
                  <th key={f.name} style={{
                    ...makeTh(primary),
                    width: w,
                    minWidth: w,
                    maxWidth: hasFrozenCols ? w : undefined,
                    textAlign: 'center',
                    position: 'relative',
                    boxShadow: isFrozen ? '2px 0 4px rgba(0,0,0,0.2)' : undefined,
                    borderRight: 'none',
                    ...(isFrozen ? { left: freezeLeft, zIndex: 3, position: 'sticky' } : {}),
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                      userSelect: 'none' }}>
                      <span style={{ whiteSpace: 'pre-line', textAlign: 'center' }}>
                        {resolveGridCaption((ctx?.fieldOverrides?.[f.name]?.caption ?? f.caption ?? f.name) || '').replace(/~/g, '\n')}
                      </span>
                      {!f.allowEmpty && <span style={{ color: '#fde68a', marginLeft: 2 }}>*</span>}
                    </div>
                    {/* Resize handle: the visible white border line IS the drag target.
                        Positioned against the <th> cell's own right edge (right: 0) so it
                        lines up exactly with the <td> borders below it — must be a direct
                        child of <th>, not nested inside the inner flex/content div, or its
                        right edge measures against the wrong box. */}
                    <ResizeHandle onResizeStart={(clientX) => onResizeStart(f.name, clientX, w)} />
                  </th>
                )
              })}
              {!isDisabled && doc.allowDelRow && (
                <th style={{ ...makeTh(primary), width: 36, minWidth: 36, textAlign: 'center' }} />
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={visibleFields.length + 2}
                  style={{ padding: '20px', textAlign: 'center', color: '#6b7280',
                    fontStyle: 'italic', fontSize: 12 }}>
                  No rows — click + Add Row
                </td>
              </tr>
            ) : rows.map((row, ri) => {
              const aRow = activeRow === null ? svc.activeRowIndex[doc.name] : activeRow
              const rowOverride = svc.rowOverrides?.[doc.name]?.[ri]
              const rowStyle = rowOverride?.style ?? {}
              const rowReadonly = isDisabled || (rowOverride?.readonly ?? false)

              // Check if any field in this row has a duplicate-validation error
              const tblNameForErr = doc.tableName || doc.name
              const hasDupError = (svc as any).fieldValidationErrors &&
                Object.keys((svc as any).fieldValidationErrors).some(k =>
                  k.startsWith(`${tblNameForErr}:${ri}:`) &&
                  ((svc as any).fieldValidationErrors[k] as string)?.includes('Duplicate')
                )

              return (
              <tr key={ri}
                data-rowindex={ri}
                onClick={() => { if (!rowReadonly) { if (aRow !== ri) (svc as any).triggerAutoOpen?.(doc.name, ri); setActiveRow(ri); svc.setActiveRowIndex(doc.name, ri) } }}
                onKeyDown={e => {
                  // Tab out of the last editable cell of the active row
                  // → move to next row, or add new row if allowNewRow=true
                  if (e.shiftKey || rowReadonly || aRow !== ri) return
                  if (e.key === 'Tab') {
                    // After tab, scroll the newly focused element into view within the grid container
                    setTimeout(() => {
                      const focused = document.activeElement as HTMLElement
                      const container = scrollRef.current
                      if (!focused || !container) return
                      const containerRect = container.getBoundingClientRect()
                      const focusedRect = focused.getBoundingClientRect()
                      // Calculate frozen columns total width
                      const frozenCols = container.querySelectorAll<HTMLElement>('th[style*="sticky"], th[style*="position: sticky"]')
                      let frozenWidth = 0
                      frozenCols.forEach(col => {
                        if (getComputedStyle(col).position === 'sticky') frozenWidth += col.offsetWidth
                      })
                      // If focused element is hidden behind frozen area or right edge, scroll
                      if (focusedRect.left < containerRect.left + frozenWidth) {
                        container.scrollLeft -= (containerRect.left + frozenWidth - focusedRect.left + 8)
                      } else if (focusedRect.right > containerRect.right) {
                        container.scrollLeft += (focusedRect.right - containerRect.right + 8)
                      }
                    }, 30)
                  }
                  if (e.key !== 'Tab') return
                  const tr = e.currentTarget as HTMLElement
                  // Find all focusable inputs/selects/buttons within this row (excluding delete btn)
                  const focusable = Array.from(tr.querySelectorAll<HTMLElement>(
                    'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.grid-del-btn)'
                  ))
                  const last = focusable[focusable.length - 1]
                  // Check if the currently focused element is the last focusable in this row
                  if (last && (last === document.activeElement || last.contains(document.activeElement))) {
                    e.preventDefault()
                    if (ri === rows.length - 1) {
                      // Last row: add new row only if allowNewRow=true
                      if (doc.allowNewRow) addRow()
                      // else: do nothing — no more rows to navigate to
                    } else {
                      // Move to next existing row regardless of allowNewRow
                      setActiveRow(ri + 1)
                      svc.setActiveRowIndex(doc.name, ri + 1)
                      // Scroll non-frozen area to show first non-frozen column
                      setTimeout(() => {
                        const container = scrollRef.current
                        if (!container) return
                        // Scroll back to start of non-frozen area
                        const frozenCols = container.querySelectorAll<HTMLElement>('th')
                        let frozenWidth = 0
                        frozenCols.forEach(col => {
                          if (getComputedStyle(col).position === 'sticky') frozenWidth += col.offsetWidth
                        })
                        // Reset scroll to beginning of non-frozen area
                        container.scrollLeft = 0
                        // Focus first input in next row
                        const rows2 = container.querySelectorAll('tr[data-rowindex]')
                        const nextTr = Array.from(rows2).find(r => r.getAttribute('data-rowindex') === String(ri + 1)) as HTMLElement
                        if (nextTr) {
                          const firstInput = nextTr.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled])')
                          firstInput?.focus()
                        }
                      }, 50)
                    }
                  }
                }}
                style={{ background: hasDupError ? '#fff5f5' : (ri % 2 === 0 ? 'transparent' : 'rgba(255,255,255,.02)'),
                  borderBottom: '1px solid #e5e7eb',
                  borderLeft: hasDupError ? '3px solid #ef4444' : '3px solid transparent',
                  cursor: rowReadonly ? 'default' : 'pointer',
                  outline: aRow === ri ? `2px solid ${primary}20` : 'none',
                  outlineOffset: -1,
                  ...rowStyle }}>
                <td style={{ padding: '2px 8px', textAlign: 'center', fontSize: 11,
                  color: '#6b7280', fontFamily: 'var(--mono)',
                  borderRight: '1px solid #e5e7eb', width: 48, minWidth: 48,
                  position: 'sticky', left: 0, background: ri % 2 === 0 ? '#fff' : '#fafafa',
                  zIndex: 1 }}>{ri + 1}</td>
                {visibleFields.map(f => {
                  const freezeLeft = getFreezeLeft(f)
                  const isFrozen = freezeLeft !== undefined
                  const bgColor = ri % 2 === 0 ? '#fff' : '#fafafa'
                  return (
                <td key={f.name} style={{
                  padding: '2px 4px', borderRight: '1px solid #e5e7eb',
                  width: getColWidth(f),
                  minWidth: getColWidth(f),
                  maxWidth: getColWidth(f),
                  position: isFrozen ? 'sticky' : undefined,
                  left: isFrozen ? freezeLeft : undefined,
                  background: isFrozen ? bgColor : undefined,
                  boxShadow: isFrozen ? '2px 0 4px rgba(0,0,0,0.08)' : undefined,
                  zIndex: isFrozen ? 1 : undefined,
                  overflow: 'hidden',
                }}>
                    {rowReadonly || aRow !== ri ? (() => {
                      const raw = row[f.name]
                      let displayVal: string
                      if (f.fieldType === 'numeric' && raw != null) {
                        displayVal = Number(raw).toLocaleString(undefined, { minimumFractionDigits: f.fieldDecimal ?? 2, maximumFractionDigits: f.fieldDecimal ?? 2 })
                      } else if ((f.fieldType === 'date' || f.fieldType === 'datetime') && raw != null && raw !== '') {
                        // Match the active-row DateInput rendering: DD-MM-YYYY (or with HH:MM for datetime, HH:MM for time-only)
                        let formatted = ''
                        try {
                          const d = new Date(raw)
                          if (!isNaN(d.getTime())) {
                            if (f.dateMode === 'time') {
                              formatted = d.toTimeString().slice(0, 5)
                            } else {
                              const dd = String(d.getDate()).padStart(2, '0')
                              const mm = String(d.getMonth() + 1).padStart(2, '0')
                              const yyyy = d.getFullYear()
                              if (f.dateMode === 'datetime') {
                                const hh = String(d.getHours()).padStart(2, '0')
                                const mi = String(d.getMinutes()).padStart(2, '0')
                                formatted = `${dd}-${mm}-${yyyy} ${hh}:${mi}`
                              } else {
                                formatted = `${dd}-${mm}-${yyyy}`
                              }
                            }
                          }
                        } catch { /* fall through to String(raw) below */ }
                        displayVal = formatted || String(raw)
                      } else if (f.fieldType === 'binary') {
                        displayVal = raw === true || raw === 1 || raw === 'true' || raw === 'T' || raw === 'Y' ? '✓' : '✗'
                      } else if (raw != null && raw !== '') {
                        // Resolve label for reference/select fields
                        if (typeof raw === 'object' && 'label' in raw) {
                          displayVal = raw.label ?? raw.value ?? ''
                        } else {
                          const opts = ctx?.fieldOptions?.[f.name] ?? []
                          const match = opts.find((o: any) => String(o.value) === String(raw))
                          let resolved: string | undefined = match?.label
                          // Fall back to the per-render FK label cache. This
                          // replaces the previous O(n) per-cell row scan which
                          // made grids quadratic in row count for FK fields.
                          if (resolved === undefined) {
                            resolved = fkLabelCache[f.name]?.get(String(raw))
                          }
                          // Last resort: search ALL fieldOptions caches for this FK value.
                          // Covers readonly rows where the field's own options were never
                          // loaded (row-param fields like natofpay depend on partycat and
                          // are skipped by useGridSelectOptions). GridSelectLoad may have
                          // stored options under this field name from openForm.
                          if (resolved === undefined && ctx?.fieldOptions) {
                            const rawStr = String(raw)
                            for (const [, cache] of Object.entries(ctx.fieldOptions)) {
                              if (!Array.isArray(cache)) continue
                              const found = (cache as any[]).find((o: any) => String(o.value) === rawStr)
                              if (found?.label) { resolved = found.label; break }
                            }
                          }
                          displayVal = resolved !== undefined ? resolved : String(raw)
                        }
                      } else {
                        displayVal = ''
                      }
                      return (
                        (f.isImage || f.imgUpload || f.camera || f.modeOfEntry === 'Image') ? (() => {
                            const rv = (row[f.name] as string | null | undefined) ?? ''
                            const iv = rv.startsWith('_grid_img_:') ? rv.slice(11) : rv
                            const base = (apiInstance.defaults.baseURL ?? '').replace(/\/+$/, '')
                            const src = iv.startsWith('/') ? `${base}${iv}` : iv
                            return src
                              ? <img key={f.name} src={src} alt="" style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 4, border: '1px solid #e5e7eb', display: 'block', margin: '2px 4px' }} />
                              : <span key={f.name} style={{ padding: '4px 8px', fontSize: 16, color: '#d1d5db' }}>🖼</span>
                          })() :
                        <span
                          onMouseEnter={(e) => {
                            const el = e.currentTarget
                            if (el.scrollWidth > el.clientWidth) {
                              if (el.title !== displayVal) el.title = displayVal
                            } else if (el.title) {
                              el.title = ''
                            }
                          }}
                          style={{ padding: '4px 8px', fontSize: 12, display: 'block',
                            color: '#111', textAlign: f.fieldType === 'numeric' ? 'right' : 'left',
                            minHeight: 28, lineHeight: '20px',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {displayVal}
                        </span>
                      )
                    })() : (
                      <SmartField
                        field={f}
                        value={
                          f.fieldType === 'numeric' && row[f.name] != null
                            ? parseFloat(Number(row[f.name]).toFixed(f.fieldDecimal ?? 2))
                            : row[f.name]
                        }
                        onChange={(name, val) => setCell(ri, name, val)}
                        onProgrammaticChange={(name, val) => setProgrammaticCell(ri, name, val)}
                        disabled={isDisabled || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)}
                        readOnly={!!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)}
                        appName={svc.appName}
                        formValues={svc.values}

                        appVars={svc.appVars}
                        rowData={row}
                        parentDoc={doc}
                        borderless
                        rowIdx={ri}
                      />
                    )}
                  </td>
                  )
                })}
                {!isDisabled && doc.allowDelRow && (
                  <td style={{ padding: '2px 4px', textAlign: 'center' }}>
                    <button
                      className="grid-del-btn"
                      onClick={() => deleteRow(ri)}
                      tabIndex={-1}
                      style={{ background: 'none', border: 'none', cursor: 'pointer',
                        color: '#6b7280', fontSize: 14, lineHeight: 1 }}
                      onMouseEnter={e => (e.currentTarget as HTMLElement).style.color = '#b91c1c'}
                      onMouseLeave={e => (e.currentTarget as HTMLElement).style.color = 'var(--text3)'}>
                      ✕
                    </button>
                  </td>
                )}
              </tr>
              )
            })}
          </tbody>
          {/* Footer totals as tfoot — only when doc.showTotal or any field has displayTotal */}
          {(doc.showTotal || visibleFields.some(f => f.displayTotal)) && rows.length > 0 && (
            <GridFooter fields={visibleFields} rows={rows} showDeleteCol={!isDisabled && !!doc.allowDelRow} />
          )}
        </table>
      </div>
    </div>

    {/* ── FillGrid selection dialog ── */}
    {/* ── Fill confirm dialog ── */}
    {fillConfirm && createPortal(
      <div onKeyDown={e => e.stopPropagation()}
        style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#fff', borderRadius: 10, width: 380, maxWidth: '92vw',
          boxShadow: '0 24px 64px rgba(0,0,0,.28)', overflow: 'hidden' }}>
          {/* Header */}
          <div style={{ padding: '14px 18px', background: primary }}>
            <span style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>Confirm Fill</span>
          </div>
          {/* Body */}
          <div style={{ padding: '20px 18px' }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#fff3cd',
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#d97706" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
              </div>
              <div>
                {fillConfirm!.fill.fillAction === 'append' ? (<>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#111', marginBottom: 6 }}>
                    Grid already has data
                  </div>
                  <div style={{ fontSize: 13, color: '#6b7280', lineHeight: 1.5 }}>
                    The grid already has <strong>{(svc.values[doc.tableName] ?? []).length} row(s)</strong>.
                    How would you like to proceed?
                  </div>
                  <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 12, color: '#374151', background: '#f8fafc', borderRadius: 6, padding: '8px 12px', border: '1px solid #e5e7eb' }}>
                      <b>Append</b> — Clear existing rows and add new fill data
                    </div>
                    <div style={{ fontSize: 12, color: '#374151', background: '#f8fafc', borderRadius: 6, padding: '8px 12px', border: '1px solid #e5e7eb' }}>
                      <b>No</b> — Keep existing rows and append new fill data
                    </div>
                  </div>
                </>) : (<>
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#111', marginBottom: 6 }}>
                    Clear existing data and fill?
                  </div>
                  <div style={{ fontSize: 13, color: '#6b7280', lineHeight: 1.5 }}>
                    The grid already has <strong>{(svc.values[doc.tableName] ?? []).length} row(s)</strong>.
                    Proceeding will clear all existing rows and replace them with the fill data.
                  </div>
                </>)}
              </div>
            </div>
          </div>
          {/* Footer */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8,
            padding: '12px 18px', borderTop: '1px solid #f1f5f9', background: '#f8fafc' }}>
            {fillConfirm!.fill.fillAction === 'append' ? (<>
              {/* Cancel */}
              <button onClick={() => setFillConfirm(null)}
                style={{ padding: '7px 16px', borderRadius: 6, border: '1px solid #d1d5db',
                  background: '#fff', color: '#6b7280', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                onMouseLeave={e => e.currentTarget.style.background = '#fff'}
              >Cancel</button>
              {/* No — keep existing + append. Excludes already-filled rows from popup. */}
              <button onClick={async () => {
                  const fill = fillConfirm!.fill; setFillConfirm(null)
                  const existing: any[] = [...(svc.values[doc.tableName] ?? [])]
                  // Exclude already-filled rows using fill.uniqueKey (designer-specified unique column)
                  // e.g. uniqueKey='arappostrid' → find its tarField mapping → collect existing tarField values
                  // → filter fill rows where row[uniqueKey] is already in the grid
                  const excludeExisting = (rows: any[]) => {
                    const uk = fill.uniqueKey?.trim()
                    if (!uk) return rows
                    const mapping = (fill.dataMap || []).find((m: any) =>
                      m.srcField?.toLowerCase() === uk.toLowerCase()
                    )
                    const tarField = mapping?.tarField ?? uk
                    // Collect used values from existing grid rows
                    // The grid may store FK ids — also check fieldOptions labels for Select fields
                    const usedVals = new Set<string>()
                    const tarFieldOptions: any[] = svc.fieldOptions[tarField] ?? []
                    for (const row of existing) {
                      const rawVal = row[tarField] ?? row[(tarField ?? '').toUpperCase()]
                      if (rawVal === null || rawVal === undefined || rawVal === '') continue
                      // If rawVal is an object (option), use label
                      if (typeof rawVal === 'object' && rawVal !== null) {
                        if (rawVal.label) usedVals.add(String(rawVal.label).trim().toLowerCase())
                        if (rawVal.value) usedVals.add(String(rawVal.value).trim().toLowerCase())
                        continue
                      }
                      const strVal = String(rawVal).trim()
                      usedVals.add(strVal.toLowerCase())
                      // If this looks like a FK id, also add the label from fieldOptions
                      if (/^\d{6,}$/.test(strVal) && tarFieldOptions.length) {
                        const opt = tarFieldOptions.find((o: any) => String(o.value) === strVal)
                        if (opt?.label) usedVals.add(String(opt.label).trim().toLowerCase())
                      }
                    }
                    if (!usedVals.size) return rows
                    return rows.filter((r: any) => {
                      const sv = String(r[uk] ?? r[uk.toUpperCase()] ?? '').trim().toLowerCase()
                      return !sv || !usedVals.has(sv)
                    })
                  }
                  if (!fill.mSelect) {
                    try {
                      const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill))
                      await applyFillRows(excludeExisting(res.data?.rows ?? []), { ...fill, fillAction: 'append' }, existing)
                    } catch {}
                  } else {
                    setFillDialog({ fill: { ...fill, fillAction: 'append' } }); setFillSelected(new Set()); setFillRows([]); setFillLoading(true)
                    try {
                      const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill))
                      setFillRows(excludeExisting(res.data?.rows ?? []))
                    } catch { setFillRows([]) } finally { setFillLoading(false) }
                  }
                }}
                style={{ padding: '7px 16px', borderRadius: 6, border: `1px solid ${primary}`,
                  background: '#fff', color: primary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                onMouseEnter={e => { e.currentTarget.style.background = primary + '12' }}
                onMouseLeave={e => { e.currentTarget.style.background = '#fff' }}
              >No</button>
              {/* Append — clear + add */}
              <button onClick={async () => {
                  const fill = fillConfirm!.fill; setFillConfirm(null)
                  if (!fill.mSelect) {
                    try { const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill)); await applyFillRows(res.data?.rows ?? [], { ...fill, fillAction: 'refill' }, []) } catch {}
                  } else {
                    setFillDialog({ fill: { ...fill, fillAction: 'refill' } }); setFillSelected(new Set()); setFillRows([]); setFillLoading(true)
                    try { const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill)); setFillRows(res.data?.rows ?? []) } catch { setFillRows([]) } finally { setFillLoading(false) }
                  }
                }}
                style={{ padding: '7px 20px', borderRadius: 6, border: 'none',
                  background: primary, color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.opacity = '0.88'}
                onMouseLeave={e => e.currentTarget.style.opacity = '1'}
              >Append</button>
            </>) : (<>
              {/* refill: original No / Yes Continue */}
              <button onClick={() => setFillConfirm(null)}
                style={{ padding: '7px 18px', borderRadius: 6, border: '1px solid #d1d5db',
                  background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                onMouseLeave={e => e.currentTarget.style.background = '#fff'}
              >No</button>
              <button onClick={async () => {
                  const fill = fillConfirm!.fill; setFillConfirm(null)
                  const existing: any[] = [...(svc.values[doc.tableName] ?? [])]
                  if (!fill.mSelect) {
                    try { const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill)); await applyFillRows(res.data?.rows ?? [], fill, existing) } catch {}
                  } else {
                    setFillDialog({ fill }); setFillSelected(new Set()); setFillRows([]); setFillLoading(true)
                    try { const res = await queryData(svc.appName, fill.sql.sql, resolveFillParams(fill)); setFillRows(res.data?.rows ?? []) } catch { setFillRows([]) } finally { setFillLoading(false) }
                  }
                }}
                style={{ padding: '7px 22px', borderRadius: 6, border: 'none',
                  background: primary, color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.opacity = '0.88'}
                onMouseLeave={e => e.currentTarget.style.opacity = '1'}
              >Yes, Continue</button>
            </>)}
          </div>
        </div>
      </div>,
      document.body
    )}

    {fillDialog && createPortal((() => {
      const fill = fillDialog!.fill
      // Exclude dataMap entries with hidden:true from the popup columns
      // (they are still applied to the grid rows after fill, just not shown)
      const cols: any[] = (fill.dataMap || []).filter((m: any) => !m.hidden)

      // Resolve {variable} templates in captions using app variables
      const resolveCaption = (caption: string): string => {
        if (!caption || !caption.includes('{')) return caption
        const appVars: Record<string, any> = (svc as any).appVars ?? {}
        return caption.replace(/[{]([^}]+)[}]/g, (_: string, key: string) => {
          const val = appVars[key.trim()] ?? appVars[key.trim().toLowerCase()] ?? `{${key}}`
          return String(val)
        })
      }

      // ── Footer expression evaluator — used in toolbar and tfoot ──────────────
      const computeFillFooter = (targetRows: any[]): string | null => {
        if (!fill.footerExpr?.trim()) return null
        try {
          const csr: Record<string, number> = {}
          for (const m of cols) {
            const sk = (m.srcField ?? '').toLowerCase()
            const tk = (m.tarField ?? '').toLowerCase()
            const nums = targetRows.map((r: any) => {
              const raw = r[m.srcField] ?? r[(m.srcField ?? '').toUpperCase()] ??
                (Object.entries(r as Record<string,any>).find(([k]) => k.toLowerCase() === sk) ?? [])[1]
              return parseFloat(String(raw ?? ''))
            }).filter((n: number) => !isNaN(n))
            const s = nums.reduce((a: number, b: number) => a + b, 0)
            if (sk) { csr[sk] = s; csr['sum' + sk] = s }
            if (tk && tk !== sk) { csr[tk] = s; csr['sum' + tk] = s }
          }
          const exprCount = targetRows.length
          const fv: Record<string, any> = {}
          for (const [k, v] of Object.entries(svc.values as Record<string,any>)) {
            fv[k.toLowerCase()] = (v && typeof v === 'object' && 'value' in v) ? (v as any).value : v
          }
          const scope: Record<string, any> = { ...fv, ...csr, count: exprCount,
            rows: targetRows, selected: targetRows, Math, Number, String, parseFloat, parseInt }
          const evalE = (expr: string): string => {
            const ks = Object.keys(scope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
            const vs = ks.map(k => scope[k])
            // eslint-disable-next-line no-new-func
            const res = new Function(...ks, '"use strict"; try { return (' + expr + ') } catch(e) { return "" }')(...vs)
            if (res === null || res === undefined || res === '') return ''
            const n = Number(res)
            return isNaN(n) ? String(res) : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          }
          const exprStr: string = fill.footerExpr
          if (exprStr.includes('{')) {
            return exprStr.replace(/[{]([^}]+)[}]/g, (_: string, e: string) => evalE(e.trim()))
          }
          return evalE(exprStr) || null
        } catch { return null }
      }
      const selectedForExpr = Array.from(fillSelected).map((i: any) => fillRows[i])
      const toolbarFooterVal = fill.footerExpr?.trim() ? computeFillFooter(selectedForExpr) : null

      // Filter
      const q = fillSearch.trim().toLowerCase()
      const filtered = q
        ? fillRows.filter((row: any) => cols.some((m: any) =>
            String(row[m.srcField] ?? row[m.srcField?.toUpperCase()] ?? '').toLowerCase().includes(q)))
        : fillRows
      // Per-column filters
      const hasMultiFilter = Object.entries(fillColFilters).some(([,s]) => s.size > 0)
      const hasRangeFilter = Object.values(fillRangeFilters).some(r => r.from || r.to)
      const colFiltered = (hasMultiFilter || hasRangeFilter)
        ? filtered.filter((row: any) => {
            // Multi-select filters
            for (const [srcField, vals] of Object.entries(fillColFilters)) {
              if (!vals.size) continue
              const cellVal = String(row[srcField] ?? row[srcField?.toUpperCase()] ?? '')
              if (!vals.has(cellVal)) return false
            }
            // Range filters (date / numeric)
            for (const [srcField, range] of Object.entries(fillRangeFilters)) {
              const raw = row[srcField] ?? row[srcField?.toUpperCase()] ?? ''
              if (raw === '' || raw === null || raw === undefined) continue
              const cellStr = String(raw)
              if (range.from) {
                // For dates: ISO string compare; for numbers: numeric compare
                if (isNaN(Number(raw))) {
                  if (cellStr < range.from) return false  // date ISO compare
                } else {
                  if (Number(raw) < Number(range.from)) return false
                }
              }
              if (range.to) {
                if (isNaN(Number(raw))) {
                  if (cellStr > range.to) return false
                } else {
                  if (Number(raw) > Number(range.to)) return false
                }
              }
            }
            return true
          })
        : filtered
      // Sort
      const sorted = fillSort
        ? [...colFiltered].sort((a: any, b: any) => {
            const col = fillSort!.col
            const av = String(a[col] ?? '').toLowerCase()
            const bv = String(b[col] ?? '').toLowerCase()
            return fillSort!.dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
          })
        : colFiltered
      // Pagination
      const totalPages = Math.max(1, Math.ceil(sorted.length / FILL_PAGE_SIZE))
      const safePage   = Math.min(fillPage, totalPages - 1)
      const paged      = sorted.slice(safePage * FILL_PAGE_SIZE, (safePage + 1) * FILL_PAGE_SIZE)
      // Map paged index → original fillRows index for selection
      const pagedIndices = paged.map((row: any) => fillRows.indexOf(row))
      const allPagedSelected = pagedIndices.length > 0 && pagedIndices.every((i: number) => fillSelected.has(i))

      // Dialog drag handler
      const startFillDrag = (e: React.MouseEvent) => {
        if (fillMaximized) return
        e.preventDefault()
        const startX = e.clientX - (fillPos?.x ?? (window.innerWidth/2 - fillSize.w/2))
        const startY = e.clientY - (fillPos?.y ?? (window.innerHeight/2 - fillSize.h/2))
        const onMove = (ev: MouseEvent) => setFillPos({ x: ev.clientX - startX, y: ev.clientY - startY })
        const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
        document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
      }
      // Dialog resize handler
      const startFillResize = (e: React.MouseEvent) => {
        if (fillMaximized) return
        e.preventDefault(); e.stopPropagation()
        const sx = e.clientX, sy = e.clientY, sw = fillSize.w, sh = fillSize.h
        const onMove = (ev: MouseEvent) => setFillSize({ w: Math.max(420, sw + ev.clientX - sx), h: Math.max(320, sh + ev.clientY - sy) })
        const onUp   = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
        document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
      }
      const dlgLeft = fillPos?.x ?? (window.innerWidth/2 - fillSize.w/2)
      const dlgTop  = fillPos?.y ?? (window.innerHeight/2 - fillSize.h/2)

      return (
        <div onKeyDown={e => e.stopPropagation()}
          onClick={() => setFillColDropdown(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,.45)' }}>
          <div style={{
            position: 'absolute',
            ...(fillMaximized
              ? { inset: 0, width: '100vw', height: '100vh', borderRadius: 0 }
              : { left: dlgLeft, top: dlgTop, width: fillSize.w, height: fillSize.h, borderRadius: 8 }),
            background: '#fff', display: 'flex', flexDirection: 'column',
            boxShadow: '0 24px 64px rgba(0,0,0,.28)', overflow: 'hidden', minWidth: 420, minHeight: 320,
          }}>

            {/* Title bar — draggable */}
            <div onMouseDown={startFillDrag}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '10px 16px', background: primary, flexShrink: 0, cursor: fillMaximized ? 'default' : 'move', userSelect: 'none' }}>
              <span style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>{fill.caption}</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {/* Maximize / Restore toggle */}
                <button onClick={() => setFillMaximized(m => !m)}
                  style={{ background: 'rgba(255,255,255,.15)', border: 'none', borderRadius: 4, width: 26, height: 26,
                    cursor: 'pointer', color: '#fff', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  title={fillMaximized ? 'Restore' : 'Maximize'}>
                  {fillMaximized ? '❐' : '⛶'}
                </button>
                {/* Close */}
                <button onClick={() => { setFillDialog(null); setFillSearch(''); setFillColFilters({}) }}
                  style={{ background: '#e53e3e', border: 'none', borderRadius: 4, width: 26, height: 26,
                    cursor: 'pointer', color: '#fff', fontSize: 15, fontWeight: 700,
                    display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#c53030'}
                  onMouseLeave={e => e.currentTarget.style.background = '#e53e3e'}
                >✕</button>
              </div>
            </div>
            {/* Resize handle (bottom-right corner) */}
            {!fillMaximized && (
              <div onMouseDown={startFillResize}
                style={{ position: 'absolute', right: 0, bottom: 0, width: 16, height: 16, cursor: 'se-resize', zIndex: 10,
                  background: 'linear-gradient(135deg, transparent 50%, #d1d5db 50%)', borderBottomRightRadius: 8 }} />
            )}

            {/* Search bar */}
            <div style={{ padding: '8px 12px', borderBottom: '1px solid #e5e7eb', background: '#f8fafc', flexShrink: 0 }}>
              <input value={fillSearch} onChange={e => { setFillSearch(e.target.value); setFillPage(0) }}
                placeholder="Search…"
                style={{ width: '100%', boxSizing: 'border-box', padding: '6px 10px', fontSize: 12,
                  border: '1px solid #d1d5db', borderRadius: 5, outline: 'none',
                  fontFamily: 'Outfit, sans-serif',
                  background: '#fff', color: '#111' }}
                onFocus={e => e.currentTarget.style.borderColor = primary}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
              />
            </div>

            {/* Selection toolbar — handles cross-page selection (the per-page
                header checkbox in the table only toggles the visible 15 rows;
                with 10k+ records that's not enough). */}
            <div style={{
              padding: '6px 12px',
              borderBottom: '1px solid #e5e7eb',
              background: '#fff',
              flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              fontSize: 12, fontFamily: 'Outfit, sans-serif',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: 1, minWidth: 0 }}>
                <span style={{ color: '#6b7280', flexShrink: 0 }}>
                  {fillSelected.size > 0 ? (
                    <>
                      <b style={{ color: primary }}>{fillSelected.size.toLocaleString()}</b>
                      {' '}selected
                      <span style={{ color: '#94a3b8' }}>{' · '}{sorted.length.toLocaleString()} {q ? 'matching' : 'total'}</span>
                    </>
                  ) : (
                    <>{sorted.length.toLocaleString()} {q ? 'matching rows' : 'rows'}</>
                  )}
                </span>
                {toolbarFooterVal && (
                  <span style={{
                    color: primary, fontWeight: 700, fontSize: 12,
                    background: primary + '12', borderRadius: 6,
                    padding: '3px 12px', border: `1px solid ${primary}33`,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    flex: fillMaximized ? 1 : undefined,
                    textAlign: fillMaximized ? 'center' : undefined,
                  }}
                    title={fillSelected.size > 0 ? `Based on ${fillSelected.size} selected rows` : 'No rows selected'}>
                    {toolbarFooterVal}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  disabled={sorted.length === 0}
                  onClick={() => {
                    // Select every row in the current filter+sort across ALL pages.
                    // Build an index Map once (O(n)) instead of indexOf-per-row
                    // (which would be O(n²) — locks up at 15k+ rows).
                    setFillSelected(prev => {
                      const next = new Set(prev)
                      const idxMap = new Map<any, number>()
                      for (let i = 0; i < fillRows.length; i++) idxMap.set(fillRows[i], i)
                      for (const row of sorted) {
                        const idx = idxMap.get(row)
                        if (idx !== undefined) next.add(idx)
                      }
                      return next
                    })
                  }}
                  style={{
                    padding: '4px 10px', borderRadius: 4,
                    border: `1px solid ${sorted.length === 0 ? '#e5e7eb' : primary}`,
                    background: sorted.length === 0 ? '#f8fafc' : '#fff',
                    color: sorted.length === 0 ? '#cbd5e1' : primary,
                    fontSize: 11, fontWeight: 600,
                    cursor: sorted.length === 0 ? 'default' : 'pointer',
                    fontFamily: 'Outfit, sans-serif',
                  }}
                  title={q ? 'Select all rows matching the current search' : 'Select all rows across every page'}
                >
                  Select All{sorted.length > 0 ? ` (${sorted.length.toLocaleString()})` : ''}
                </button>
                <button
                  disabled={fillSelected.size === 0}
                  onClick={() => setFillSelected(new Set())}
                  style={{
                    padding: '4px 10px', borderRadius: 4,
                    border: '1px solid #d1d5db',
                    background: '#fff',
                    color: fillSelected.size === 0 ? '#cbd5e1' : '#374151',
                    fontSize: 11, fontWeight: 600,
                    cursor: fillSelected.size === 0 ? 'default' : 'pointer',
                    fontFamily: 'Outfit, sans-serif',
                  }}
                >
                  Clear
                </button>
              </div>
            </div>

            {/* Table */}
            <div style={{ flex: 1, overflowY: 'auto', overflowX: 'auto' }}>
              {fillLoading ? (
                <div style={{ padding: 24, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>Loading…</div>
              ) : (
                <table style={{ borderCollapse: 'collapse', fontSize: 13, tableLayout: 'fixed',
                  width: cols.reduce((s: number, m: any) => s + (fillColW[m.srcField] ?? 160), 44) }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                    <tr>
                      {/* Checkbox col */}
                      <th style={{ width: 44, padding: '8px 10px', background: '#f1f5f9',
                        borderBottom: '2px solid #e2e8f0', textAlign: 'center', position: 'relative' }}>
                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                          width: 16, height: 16, margin: 'auto', cursor: 'pointer',
                          border: `2px solid ${allPagedSelected ? primary : '#94a3b8'}`,
                          borderRadius: 4, background: allPagedSelected ? primary : '#fff',
                          transition: 'all .15s' }}
                          onClick={() => {
                            setFillSelected(prev => {
                              const next = new Set(prev)
                              if (allPagedSelected) pagedIndices.forEach((i: number) => next.delete(i))
                              else pagedIndices.forEach((i: number) => next.add(i))
                              return next
                            })
                          }}
                        >
                          {allPagedSelected && (
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                              <polyline points="2 6 5 9 10 3" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                            </svg>
                          )}
                        </label>
                      </th>
                      {cols.map((m: any) => {
                        const cw = fillColW[m.srcField] ?? 160
                        const isSort = fillSort?.col === m.srcField
                        return (
                          <th key={m.srcField} style={{ width: cw, padding: '8px 12px', background: '#f1f5f9',
                            borderBottom: '2px solid #e2e8f0', borderRight: '1px solid #e2e8f0',
                            textAlign: 'left', position: 'relative',
                            fontWeight: 800, fontSize: 12, color: isSort ? primary : '#1e293b',
                            textTransform: 'uppercase', letterSpacing: '0.04em',
                            userSelect: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}
                            onClick={() => {
                              setFillSort(prev =>
                                prev?.col === m.srcField
                                  ? { col: m.srcField, dir: prev!.dir === 'asc' ? 'desc' : 'asc' }
                                  : { col: m.srcField, dir: 'asc' }
                              )
                              setFillPage(0)
                            }}
                          >
                            {resolveCaption(m.caption || m.tarField)}
                            {isSort && <span style={{ marginLeft: 4 }}>{fillSort!.dir === 'asc' ? '↑' : '↓'}</span>}
                            {/* Resize handle */}
                            <div onMouseDown={e => {
                              e.stopPropagation(); e.preventDefault()
                              const sx = e.clientX, sw = cw
                              document.body.style.cursor = 'col-resize'
                              const onMove = (ev: MouseEvent) => setFillColW(prev => ({ ...prev, [m.srcField]: Math.max(60, sw + ev.clientX - sx) }))
                              const onUp = () => { document.body.style.cursor = ''; document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
                              document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp)
                            }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 6,
                              cursor: 'col-resize', zIndex: 1 }} />
                          </th>
                        )
                      })}
                    </tr>
                    {/* Per-column filter row — dropdown triggers */}
                    <tr style={{ position: 'sticky', top: 37, zIndex: 1 }}>
                      <th style={{ width: 44, background: '#f8fafc', borderBottom: '1px solid #e2e8f0', padding: '4px 6px' }} />
                      {cols.map((m: any) => {
                        const activeVals   = fillColFilters[m.srcField]
                        const activeRange  = fillRangeFilters[m.srcField]
                        const hasFilter    = (activeVals && activeVals.size > 0) || !!(activeRange?.from || activeRange?.to)
                        const isOpen       = fillColDropdown === m.srcField
                        // Detect field type from the DC's field schema
                        const tarFieldSchema = doc.fields.find((f: any) => f.name === m.tarField)
                        const isDateCol = tarFieldSchema?.fieldType === 'date' || tarFieldSchema?.fieldType === 'datetime'
                        const isNumCol  = tarFieldSchema?.fieldType === 'numeric'

                        // Format a raw cell value for display in the dropdown
                        const fmtVal = (raw: any): string => {
                          if (raw === null || raw === undefined || raw === '') return ''
                          if (isDateCol) {
                            // ISO date → DD-MM-YYYY display
                            const s = String(raw).slice(0, 10)
                            const [y, mo, d] = s.split('-')
                            return y && mo && d ? `${d}-${mo}-${y}` : String(raw)
                          }
                          if (isNumCol) {
                            const n = Number(raw)
                            return isNaN(n) ? String(raw) : n.toLocaleString()
                          }
                          return String(raw)
                        }

                        // Unique display values — store as "display|raw" pairs to keep raw for filtering
                        const rawVals = fillRows.map((r: any) => r[m.srcField] ?? r[m.srcField?.toUpperCase()] ?? '')
                        const uniqueRaw = Array.from(new Set(rawVals.map((v: any) => String(v ?? ''))))
                        // Sort: numeric ascending, date ascending, string alphabetical
                        uniqueRaw.sort((a: string, b: string) => {
                          if (isNumCol) return Number(a) - Number(b)
                          if (isDateCol) return a.localeCompare(b)
                          return a.localeCompare(b)
                        })
                        const allVals = uniqueRaw  // raw values used for filter Set
                        const allValLabels: Record<string, string> = {}
                        uniqueRaw.forEach((raw: string) => { allValLabels[raw] = fmtVal(raw) })

                        const colSrch = (fillColSearch[m.srcField] ?? '').toLowerCase()
                        const visVals = colSrch
                          ? allVals.filter((v: string) => allValLabels[v]?.toLowerCase().includes(colSrch))
                          : allVals
                        return (
                          <th key={m.srcField} style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
                            borderRight: '1px solid #e2e8f0', padding: '3px 6px', fontWeight: 'normal', position: 'relative' }}>
                            {/* Filter trigger button */}
                            <button
                              onClick={e => { e.stopPropagation(); setFillColDropdown(isOpen ? null : m.srcField); setFillColSearch(p => ({...p, [m.srcField]: ''})) }}
                              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                padding: '3px 6px', fontSize: 11, border: `1px solid ${hasFilter ? primary : '#e2e8f0'}`,
                                borderRadius: 3, background: hasFilter ? '#eff6ff' : '#fff',
                                color: hasFilter ? primary : '#6b7280', cursor: 'pointer', fontFamily: 'Outfit, sans-serif',
                                fontWeight: hasFilter ? 600 : 400 }}>
                              <span>
                                {isDateCol && hasFilter
                                  ? `${activeRange?.from ?? ''} → ${activeRange?.to ?? ''}`
                                  : isNumCol && hasFilter
                                    ? `${activeRange?.from ?? ''}–${activeRange?.to ?? ''}`
                                    : hasFilter
                                      ? `${activeVals!.size} selected`
                                      : 'Filter…'}
                              </span>
                              <span style={{ fontSize: 8 }}>▼</span>
                            </button>
                            {/* Dropdown */}
                            {isOpen && (
                              <div onClick={e => e.stopPropagation()}
                                style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100,
                                  background: '#fff', border: '1px solid #d1d5db', borderRadius: 6,
                                  boxShadow: '0 8px 24px rgba(0,0,0,.15)',
                                  minWidth: (isDateCol || isNumCol) ? 220 : 180, maxWidth: 280,
                                  padding: '10px 10px 6px' }}>

                                {/* ── Date range ── */}
                                {isDateCol && (<>
                                  <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Date Range</div>
                                  {(['from','to'] as const).map(side => (
                                    <div key={side} style={{ marginBottom: 8 }}>
                                      <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        {side === 'from' ? 'From' : 'To'}
                                      </div>
                                      <input type="date"
                                        value={fillRangeFilters[m.srcField]?.[side] ?? ''}
                                        onChange={e => {
                                          setFillRangeFilters(prev => ({
                                            ...prev,
                                            [m.srcField]: { ...(prev[m.srcField] ?? {}), [side]: e.target.value }
                                          }))
                                          setFillPage(0)
                                        }}
                                        style={{ width: '100%', boxSizing: 'border-box', padding: '5px 8px',
                                          fontSize: 12, border: '1px solid #d1d5db', borderRadius: 4, outline: 'none',
                                          fontFamily: 'Outfit, sans-serif', color: '#111' }}
                                        onFocus={e => e.currentTarget.style.borderColor = primary}
                                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
                                      />
                                    </div>
                                  ))}
                                  <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                                    <button onClick={() => setFillColDropdown(null)}
                                      style={{ flex: 1, padding: '5px 0', background: primary, color: '#fff',
                                        border: 'none', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                      Apply
                                    </button>
                                    <button onClick={() => {
                                      setFillRangeFilters(prev => { const n = {...prev}; delete n[m.srcField]; return n })
                                      setFillPage(0)
                                    }}
                                      style={{ flex: 1, padding: '5px 0', background: '#fff', color: '#374151',
                                        border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                      Clear
                                    </button>
                                  </div>
                                </>)}

                                {/* ── Number range ── */}
                                {isNumCol && (<>
                                  <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Number Range</div>
                                  {(['from','to'] as const).map(side => (
                                    <div key={side} style={{ marginBottom: 8 }}>
                                      <div style={{ fontSize: 10, color: '#6b7280', marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        {side === 'from' ? 'Min' : 'Max'}
                                      </div>
                                      <input type="number"
                                        value={fillRangeFilters[m.srcField]?.[side] ?? ''}
                                        onChange={e => {
                                          setFillRangeFilters(prev => ({
                                            ...prev,
                                            [m.srcField]: { ...(prev[m.srcField] ?? {}), [side]: e.target.value }
                                          }))
                                          setFillPage(0)
                                        }}
                                        placeholder={side === 'from' ? 'Min value' : 'Max value'}
                                        style={{ width: '100%', boxSizing: 'border-box', padding: '5px 8px',
                                          fontSize: 12, border: '1px solid #d1d5db', borderRadius: 4, outline: 'none',
                                          fontFamily: 'Outfit, sans-serif', color: '#111' }}
                                        onFocus={e => e.currentTarget.style.borderColor = primary}
                                        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
                                      />
                                    </div>
                                  ))}
                                  <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                                    <button onClick={() => setFillColDropdown(null)}
                                      style={{ flex: 1, padding: '5px 0', background: primary, color: '#fff',
                                        border: 'none', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                      Apply
                                    </button>
                                    <button onClick={() => {
                                      setFillRangeFilters(prev => { const n = {...prev}; delete n[m.srcField]; return n })
                                      setFillPage(0)
                                    }}
                                      style={{ flex: 1, padding: '5px 0', background: '#fff', color: '#374151',
                                        border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                      Clear
                                    </button>
                                  </div>
                                </>)}

                                {/* ── Text multi-select (not date/number) ── */}
                                {!isDateCol && !isNumCol && (<>
                                {/* Search within dropdown */}
                                <div style={{ padding: '0 0 6px' }}>
                                  <input autoFocus
                                    value={fillColSearch[m.srcField] ?? ''}
                                    onChange={e => setFillColSearch(p => ({...p, [m.srcField]: e.target.value}))}
                                    placeholder="Search..."
                                    style={{ width: '100%', boxSizing: 'border-box', padding: '5px 8px',
                                      fontSize: 11, border: '1px solid #d1d5db', borderRadius: 4, outline: 'none',
                                      fontFamily: 'Outfit, sans-serif' }}
                                    onFocus={e => e.currentTarget.style.borderColor = primary}
                                    onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
                                  />
                                </div>
                                {/* Select All row */}
                                <div style={{ padding: '4px 8px 6px', borderBottom: '1px solid #f3f4f6' }}>
                                  {(() => {
                                    const allChecked = visVals.length > 0 && visVals.every(v => !!(fillColFilters[m.srcField]?.has(v)))
                                    return (
                                      <div onClick={e => {
                                        e.stopPropagation()
                                        setFillColFilters(prev => {
                                          const cur = new Set<string>(prev[m.srcField] ?? [])
                                          if (!allChecked) visVals.forEach(v => cur.add(v))
                                          else visVals.forEach(v => cur.delete(v))
                                          const next: Record<string, Set<string>> = { ...prev }
                                          if (cur.size) next[m.srcField] = cur
                                          else delete next[m.srcField]
                                          return next
                                        })
                                        setFillPage(0)
                                      }} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: '#374151', userSelect: 'none' }}>
                                        <div style={{
                                          width: 14, height: 14, flexShrink: 0, borderRadius: 3,
                                          border: `2px solid ${allChecked ? primary : '#94a3b8'}`,
                                          background: allChecked ? primary : '#fff',
                                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                                          transition: 'all .15s',
                                        }}>
                                          {allChecked && (
                                            <svg width="9" height="9" viewBox="0 0 12 12" fill="none">
                                              <polyline points="2 6 5 9 10 3" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                                            </svg>
                                          )}
                                        </div>
                                        <span>Select All ({visVals.length})</span>
                                      </div>
                                    )
                                  })()}
                                </div>
                                {/* Value list */}
                                <div style={{ maxHeight: 160, overflowY: 'auto' }}>
                                  {visVals.length === 0 && (
                                    <div style={{ padding: '8px 12px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No results</div>
                                  )}
                                  {visVals.map(val => {
                                    const isChecked = !!(fillColFilters[m.srcField]?.has(val))
                                    const toggleVal = () => {
                                      setFillColFilters(prev => {
                                        const cur = new Set<string>(prev[m.srcField] ?? [])
                                        if (cur.has(val)) cur.delete(val); else cur.add(val)
                                        const next: Record<string, Set<string>> = { ...prev }
                                        if (cur.size) next[m.srcField] = cur
                                        else delete next[m.srcField]
                                        return next
                                      })
                                      setFillPage(0)
                                    }
                                    return (
                                      <div key={val}
                                        onClick={e => { e.stopPropagation(); toggleVal() }}
                                        style={{ display: 'flex', alignItems: 'center', gap: 8,
                                          padding: '5px 10px', cursor: 'pointer', fontSize: 12, color: '#374151',
                                          background: isChecked ? '#eff6ff' : 'transparent', userSelect: 'none' }}
                                        onMouseEnter={e => { if (!isChecked) (e.currentTarget as HTMLElement).style.background = '#f8fafc' }}
                                        onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = isChecked ? '#eff6ff' : 'transparent' }}>
                                        <div style={{
                                          width: 14, height: 14, flexShrink: 0, borderRadius: 3,
                                          border: `2px solid ${isChecked ? primary : '#94a3b8'}`,
                                          background: isChecked ? primary : '#fff',
                                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                                          transition: 'all .15s',
                                        }}>
                                          {isChecked && (
                                            <svg width="9" height="9" viewBox="0 0 12 12" fill="none">
                                              <polyline points="2 6 5 9 10 3" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                                            </svg>
                                          )}
                                        </div>
                                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>
                                          {allValLabels[val] || val || '(blank)'}
                                        </span>
                                      </div>
                                    )
                                  })}
                                </div>
                                {/* Apply / Clear */}
                                <div style={{ display: 'flex', gap: 6, padding: '6px 8px', borderTop: '1px solid #f3f4f6' }}>
                                  <button onClick={() => setFillColDropdown(null)}
                                    style={{ flex: 1, padding: '5px 0', background: primary, color: '#fff',
                                      border: 'none', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                    Apply
                                  </button>
                                  <button onClick={() => {
                                    setFillColFilters(prev => { const n = {...prev}; delete n[m.srcField]; return n })
                                    setFillPage(0)
                                  }}
                                    style={{ flex: 1, padding: '5px 0', background: '#fff', color: '#374151',
                                      border: '1px solid #d1d5db', borderRadius: 4, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                                    Clear
                                  </button>
                                </div>
                                </>)}
                              </div>
                            )}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.length === 0 && (
                      <tr><td colSpan={cols.length + 1}
                        style={{ padding: '24px', textAlign: 'center', color: '#6b7280', fontSize: 13, fontStyle: 'italic' }}>
                        No records matching filters
                      </td></tr>
                    )}
                    {paged.map((row: any, pi: number) => {
                      const ri = pagedIndices[pi]
                      const isSelected = fillSelected.has(ri)
                      return (
                        <tr key={ri} onClick={() => setFillSelected(prev => {
                            const next = new Set(prev)
                            next.has(ri) ? next.delete(ri) : next.add(ri)
                            return next
                          })}
                          style={{ cursor: 'pointer',
                            background: isSelected ? `${primary}12` : pi % 2 === 0 ? '#fff' : '#fafafa',
                            borderLeft: isSelected ? `3px solid ${primary}` : '3px solid transparent',
                            borderBottom: '1px solid #e2e8f0',
                            borderTop: '1px solid #e2e8f0' }}
                          onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = `${primary}08` }}
                          onMouseLeave={e => { e.currentTarget.style.background = isSelected ? `${primary}12` : pi % 2 === 0 ? '#fff' : '#fafafa' }}
                        >
                          <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                              width: 16, height: 16, margin: 'auto', cursor: 'pointer',
                              border: `2px solid ${isSelected ? primary : '#94a3b8'}`,
                              borderRadius: 4, background: isSelected ? primary : '#fff',
                              transition: 'all .15s', pointerEvents: 'none' }}>
                              {isSelected && (
                                <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                                  <polyline points="2 6 5 9 10 3" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                                </svg>
                              )}
                            </label>
                          </td>
                          {cols.map((m: any) => {
                            // Find the matching target field schema for display hints
                            const fSchema = doc.fields.find((f: any) => f.name === m.tarField) as any
                            const rawVal = row[m.srcField] ?? row[m.srcField?.toUpperCase()] ?? ''
                            let displayVal = String(rawVal)
                            let textAlign: 'left' | 'right' = 'left'
                            if (fSchema?.fieldType === 'numeric' && rawVal !== '' && rawVal != null) {
                              textAlign = 'right'
                              const dec = fSchema.fieldDecimal ?? 2
                              displayVal = Number(rawVal).toLocaleString(undefined, {
                                minimumFractionDigits: dec, maximumFractionDigits: dec
                              })
                            } else if ((fSchema?.fieldType === 'date' || fSchema?.fieldType === 'datetime') && rawVal) {
                              // Display as DD/MM/YYYY
                              const s = String(rawVal).trim()
                              const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
                              if (isoMatch) displayVal = `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`
                              else {
                                const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/)
                                if (dmyMatch) displayVal = `${dmyMatch[1].padStart(2,'0')}/${dmyMatch[2].padStart(2,'0')}/${dmyMatch[3]}`
                              }
                            }
                            return (
                              <td key={m.srcField} style={{ padding: '6px 12px', color: '#111',
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                maxWidth: fillColW[m.srcField] ?? 160, textAlign,
                                borderRight: '1px solid #e2e8f0' }}>
                                {displayVal}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>

                  {/* ── Footer totals tfoot ── */}
                  {(() => {
                    const hasFooterCols = cols.some((m: any) => m.footer && m.footer !== 'none') || !!fill.footerExpr?.trim()
                    if (!hasFooterCols) return null
                    // Compute aggregate for a column using direct m.footer check (avoids object-ref bugs)
                    const aggVal = (rows: any[], m: any): number => {
                      const nums = rows
                        .map((r: any) => {
                          const raw = r[m.srcField] ?? r[(m.srcField ?? '').toUpperCase()]
                          const n = parseFloat(String(raw ?? ''))
                          return isNaN(n) ? null : n
                        })
                        .filter((n: any) => n !== null) as number[]
                      if (m.footer === 'sum')   return nums.reduce((a, b) => a + b, 0)
                      if (m.footer === 'avg' || m.footer === 'average')
                                                return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0
                      if (m.footer === 'count') return rows.length
                      return 0
                    }
                    const fmtVal = (val: number, m: any): string => {
                      if (m.footer === 'count') return String(val)
                      const fSchema = doc.fields.find((f: any) => f.name === m.tarField) as any
                      const dec = fSchema?.fieldDecimal ?? 2
                      return val.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })
                    }
                    const selectedRows = Array.from(fillSelected).map((i: any) => fillRows[i])
                    const hasSelected = selectedRows.length > 0
                    const cellSty = (extra: any = {}) => ({
                      padding: '5px 12px', fontWeight: 700, fontSize: 11,
                      borderTop: `2px solid ${primary}33`,
                      background: '#f0f4ff', color: primary,
                      textAlign: 'right' as const, whiteSpace: 'nowrap' as const,
                      ...extra,
                    })
                    return (
                      <tfoot>
                        {/* ── Σ row: totals for all (filtered) rows ── */}
                        <tr>
                          <td style={cellSty({ textAlign: 'center', color: primary, fontWeight: 900, fontSize: 13 })}>Σ</td>
                          {cols.map((m: any) => {
                            const active = m.footer && m.footer !== 'none'
                            if (!active) return <td key={m.srcField} style={cellSty({ color: '#d1d5db' })}>—</td>

                            return (
                              <td key={m.srcField} style={cellSty()}>
                                {fmtVal(aggVal(sorted, m), m)}
                              </td>
                            )
                          })}
                        </tr>

                        {/* ── ☑ row: totals for selected rows (only when any selected) ── */}
                        {hasSelected && (
                          <tr>
                            <td style={cellSty({ textAlign: 'center', color: primary, fontWeight: 900, fontSize: 13, background: `${primary}18`, borderTop: 'none' })}>☑</td>
                            {cols.map((m: any) => {
                              const active = m.footer && m.footer !== 'none'
                              if (!active) return (
                                <td key={m.srcField} style={cellSty({ color: '#d1d5db', background: `${primary}18`, borderTop: 'none' })}>—</td>
                              )

                              return (
                                <td key={m.srcField} style={cellSty({ background: `${primary}18`, borderTop: 'none' })}>
                                  {fmtVal(aggVal(selectedRows, m), m)}
                                </td>
                              )
                            })}
                          </tr>
                        )}
                      </tfoot>
                    )
                  })()}
                </table>
              )}
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '8px 14px', borderTop: '1px solid #e5e7eb', background: '#f8fafc', flexShrink: 0 }}>
              {/* Pagination */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button onClick={() => setFillPage(0)} disabled={safePage === 0}
                  style={{ border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', width: 26, height: 26,
                    cursor: safePage === 0 ? 'default' : 'pointer', color: safePage === 0 ? '#d1d5db' : '#374151',
                    fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>«</button>
                <button onClick={() => setFillPage(p => Math.max(0, p - 1))} disabled={safePage === 0}
                  style={{ border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', width: 26, height: 26,
                    cursor: safePage === 0 ? 'default' : 'pointer', color: safePage === 0 ? '#d1d5db' : '#374151',
                    fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>‹</button>
                <span style={{ fontSize: 12, color: '#6b7280' }}>{safePage + 1} / {totalPages}
                  <span style={{ marginLeft: 8, color: '#94a3b8' }}>({sorted.length} rows)</span>
                </span>
                <button onClick={() => setFillPage(p => Math.min(totalPages - 1, p + 1))} disabled={safePage >= totalPages - 1}
                  style={{ border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', width: 26, height: 26,
                    cursor: safePage >= totalPages - 1 ? 'default' : 'pointer', color: safePage >= totalPages - 1 ? '#d1d5db' : '#374151',
                    fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>›</button>
                <button onClick={() => setFillPage(totalPages - 1)} disabled={safePage >= totalPages - 1}
                  style={{ border: '1px solid #d1d5db', borderRadius: 4, background: '#fff', width: 26, height: 26,
                    cursor: safePage >= totalPages - 1 ? 'default' : 'pointer', color: safePage >= totalPages - 1 ? '#d1d5db' : '#374151',
                    fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>»</button>
              </div>
              {/* Actions */}
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => { setFillDialog(null); setFillSearch('') }}
                  style={{ padding: '6px 16px', borderRadius: 5, border: '1px solid #d1d5db',
                    background: '#fff', color: '#374151', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  Cancel
                </button>
                <button disabled={fillSelected.size === 0}
                  onClick={async () => {
                    const selectedRows = Array.from(fillSelected).map(i => fillRows[i])
                    // Warn before applying very large selections — per-row events
                    // are skipped above BULK_FILL_THRESHOLD (2500). Large grids
                    // also take noticeable time to render even without per-row work.
                    if (selectedRows.length > 2500) {
                      const ok = window.confirm(
                        `Apply ${selectedRows.length.toLocaleString()} rows to the grid?\n\n` +
                        `Per-row scheme actions will be skipped for performance.\n` +
                        `The grid may take several seconds to render.`
                      )
                      if (!ok) return
                    }
                    const existing: any[] = [...(svc.values[doc.tableName] ?? [])]
                    const firstNewRowIdx = fill.fillAction === 'refill' ? 0 : existing.length
                    await applyFillRows(selectedRows, fill, existing)
                    setFillDialog(null); setFillSearch(''); setFillColFilters({}); setFillColDropdown(null); setFillColSearch({})
                    // Wait for React to render new rows then scroll + focus row 0 (first filled row)
                    setTimeout(() => {
                      const el = scrollRef.current
                      if (!el) return
                      // Always focus row 0 — the first row in the grid
                      const targetIdx = fill.fillAction === 'refill' ? 0 : firstNewRowIdx
                      const tr = el.querySelector<HTMLElement>(`tr[data-rowindex="${targetIdx}"]`)
                        ?? el.querySelector<HTMLElement>('tr[data-rowindex]')  // fallback to any row
                      if (tr) {
                        tr.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
                        const firstInput = tr.querySelector<HTMLElement>('input:not([type=checkbox]), select, button')
                        firstInput?.focus()
                      }
                    }, 150)
                  }}
                  style={{ padding: '6px 18px', borderRadius: 5, border: 'none',
                    background: fillSelected.size === 0 ? '#d1d5db' : primary,
                    color: '#fff', fontSize: 12, fontWeight: 700,
                    cursor: fillSelected.size === 0 ? 'default' : 'pointer' }}>
                  Apply ({fillSelected.size})
                </button>
              </div>
            </div>
          </div>
        </div>
      )
    })(),
      document.body
    )}
    </>
  )
}

// ── FillDropdown — toolbar-style dropdown for FillGrid buttons ───────────────
function FillDropdown({ fills, onSelect }: {
  fills: any[]
  onSelect: (fill: any) => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos]   = useState<DOMRect | null>(null)
  const triggerRef      = useRef<HTMLDivElement>(null)
  const dropRef         = useRef<HTMLDivElement>(null)
  const primary = getPrimary()

  const toggle = () => {
    if (!open && triggerRef.current) setPos(triggerRef.current.getBoundingClientRect())
    setOpen(o => !o)
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (!triggerRef.current?.contains(e.target as Node) && !dropRef.current?.contains(e.target as Node))
        setOpen(false)
    }
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }, [open])

  const triggerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 5,
    padding: '4px 12px', borderRadius: 5,
    border: '1px solid #d1d5db', background: open ? `${primary}12` : '#fff',
    color: open ? primary : '#374151', fontSize: 11, fontWeight: 600,
    cursor: 'pointer', whiteSpace: 'nowrap', transition: 'all .12s',
    userSelect: 'none' as const,
  }

  // Single fill — plain button
  if (fills.length === 1) return (
    <button style={triggerStyle}
      onClick={() => onSelect(fills[0])}
      onMouseEnter={e => { e.currentTarget.style.background = `${primary}12`; e.currentTarget.style.borderColor = primary; e.currentTarget.style.color = primary }}
      onMouseLeave={e => { e.currentTarget.style.background = '#fff'; e.currentTarget.style.borderColor = '#d1d5db'; e.currentTarget.style.color = '#374151' }}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={primary} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
        <rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
      </svg>
      {fills[0].caption}
    </button>
  )

  // Multiple fills — dropdown
  return (
    <>
      <div ref={triggerRef} style={{ display: 'inline-block' }}>
        <button style={triggerStyle} onClick={toggle}
          onMouseEnter={e => { e.currentTarget.style.background = `${primary}12`; e.currentTarget.style.borderColor = primary; e.currentTarget.style.color = primary }}
          onMouseLeave={e => { e.currentTarget.style.background = open ? `${primary}12` : '#fff'; e.currentTarget.style.borderColor = open ? primary : '#d1d5db'; e.currentTarget.style.color = open ? primary : '#374151' }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
            <rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
          </svg>
          Fill
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
            style={{ transition: 'transform .15s', transform: open ? 'rotate(180deg)' : 'none' }}>
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        </button>
      </div>
      {open && pos && createPortal(
        <div ref={dropRef} style={{
          position: 'fixed', top: pos.bottom + 4, left: pos.left, zIndex: 99999,
          background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
          boxShadow: '0 8px 24px rgba(0,0,0,.12)', minWidth: 180, padding: '4px 0',
        }}>
          {fills.map((fill: any) => (
            <button key={fill.name}
              onClick={() => { onSelect(fill); setOpen(false) }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                padding: '8px 14px', border: 'none', background: 'transparent',
                cursor: 'pointer', fontSize: 13, color: '#374151', textAlign: 'left', transition: 'background .1s' }}
              onMouseEnter={e => { e.currentTarget.style.background = `${primary}12`; e.currentTarget.style.color = primary }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#374151' }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={primary} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <polyline points="20 6 9 17 4 12"/>
              </svg>
              {fill.caption}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  )
}

function GridFooter({ fields, rows, showDeleteCol }: {
  fields: IField[]; rows: any[]; showDeleteCol?: boolean
}) {
  const primary = getPrimary()
  // Only show totals for fields that have displayTotal: true (or grandTotal: true)
  const hasTotals = fields.some(f => f.displayTotal || f.grandTotal)
  if (!hasTotals) return null

  return (
    <tfoot >
      <tr style={{ background: '#f0f4ff', borderTop: `2px solid ${primary}33` }}>
        {/* # column spacer */}
        <td style={{ width: 48, minWidth: 48, padding: '4px 8px', fontSize: 11,
          fontWeight: 700, color: primary, textAlign: 'center',
          borderTop: `2px solid ${primary}33`, borderRight: '1px solid #e5e7eb' }}>Σ</td>
        {fields.map(f => {
          const showTotal = f.displayTotal || f.grandTotal
          if (!showTotal || f.fieldType !== 'numeric') {
            return (
              <td key={f.name} style={{ width: colWidthPx(f.colWith),
                padding: '4px 8px', borderTop: `2px solid ${primary}33`,
                borderRight: '1px solid #e5e7eb' }} />
            )
          }
          const total = rows.reduce((s, r) => s + (Number(r[f.name]) || 0), 0)
          const decimals = f.fieldDecimal ?? 2
          return (
            <td key={f.name} style={{
              width: colWidthPx(f.colWith), padding: '4px 8px',
              textAlign: 'right', fontSize: 12, fontWeight: 700,
              color: primary, fontFamily: 'var(--mono)',
              borderTop: `2px solid ${primary}33`,
              borderRight: '1px solid #e5e7eb',
            }}>
              {total.toLocaleString(undefined, {
                minimumFractionDigits: decimals,
                maximumFractionDigits: decimals,
              })}
            </td>
          )
        })}
        {showDeleteCol && (
          <td style={{ width: 36, minWidth: 36, borderTop: `2px solid ${primary}33` }} />
        )}
      </tr>
    </tfoot>
  )
}