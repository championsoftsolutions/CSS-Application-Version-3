import { timeText, timeHasSeconds } from '../fields/timeFormat'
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
/** :param* in a SQL = optional param (empty allowed) — the lower-case names */
function optionalSqlParams(sql?: string): Set<string> {
  return new Set([...String(sql ?? '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*/g)].map(m => m[1].toLowerCase()))
}

function resolveBindParam(paramName: string, raw: any, docFields: any[] = []): any {
  if (raw === null || raw === undefined) return raw
  // Array of select options (multiselect / dc2 combo field) — resolve each and join with comma
  if (Array.isArray(raw)) {
    const fieldSchema = docFields.find((ff: any) => ff.name?.toLowerCase() === paramName.toLowerCase())
    const fieldType = fieldSchema?.fieldType ?? 'character'
    const resolved = raw.map((item: any) => {
      if (item && typeof item === 'object' && 'value' in item) {
        if (fieldType === 'character' && item.label !== undefined) return item.label
        return item.value
      }
      return item
    }).filter((v: any) => v !== null && v !== undefined && v !== '')
    return resolved.length > 0 ? resolved.join(',') : null
  }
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
import { resolveThemeStyles, readableThemeText, textOnTheme } from './themeTokens'
import { createPortal } from 'react-dom'
import { useFormState, FormServiceContext } from '../service/FormContext'
import { IDocument, IField, EXPR_BUILTINS as FS_EXPR_BUILTINS, evalExpr as fsEvalExpr, optLabelCol, localYmd } from '../service/FormService'
import { SmartField, FieldHint } from '../fields/FieldComponents'
import { RowEntryPopup, closeInlineDropdowns, isEmptyRowValue, useIsMobileView, rowEntryColsOf } from './RowEntryPopup'
import { exportGridToExcel, readGridFile, ImportIssue } from './gridExcel'
import { isPasteDownKey, gridCellOf, pasteTargets, copyCellValue, applyFillFields } from './gridPaste'
import { queryData, fieldSqlRef } from '../../api'

function getPrimary() {
  const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
  if (cssVar) return cssVar
  return (window as any).__cssAppPrimary || appService?.profile?.theme?.light?.primary || '#0d5eaa'
}

// ── resolveStyleTokens — {theme.primary}, {theme.tint(12)} … in doc.styles ──
// Shared with the header / layout so one style syntax works everywhere.
function resolveStyleTokens(styles: Record<string, any> | undefined, _primary?: string): Record<string, any> {
  return resolveThemeStyles(styles)
}

// ── selectParamValue ──────────────────────────────────────────────────────────
// SQL bind value for a header field, same rule as FormService.resolveParamValue:
// option object → column named like the param, else its *name column, else the label.
function selectParamValue(paramName: string, v: any): any {
  if (v === null || v === undefined) return v
  if (typeof v !== 'object' || Array.isArray(v) || !('value' in v)) return v
  const key = paramName.toLowerCase()
  const keys = Object.keys(v)
  const exact = keys.find(k => k.toLowerCase() === key)
  if (exact) return v[exact]
  const nameKey = keys.find(k => k !== 'value' && k !== 'label' && k.toLowerCase().startsWith(key) && k.toLowerCase().endsWith('name'))
  if (nameKey) return v[nameKey]
  return v.label ?? v.value
}

// ── sqlWantsId / sqlBindValue ─────────────────────────────────────────────────
// The SQL itself tells which part of a Select value a :param needs —
// `c.companyid = :ename` wants the FK id, `c.companyname = :ename` the name (label).
/** the column a :param is compared with in the SQL (`g.partyid = :cparty` → partyid), lower-case */
function sqlCompareCol(sql: string | undefined, paramName: string): string {
  const s = String(sql ?? '')
  const p = paramName.replace(/\W/g, '')
  const before = s.match(new RegExp(`([\\w."]+)\\s*(?:=|<>|!=|\\bin\\s*\\()\\s*:${p}\\b`, 'i'))?.[1]
  const after = s.match(new RegExp(`:${p}\\b\\s*(?:=|<>|!=)\\s*([\\w."]+)`, 'i'))?.[1]
  return String(before ?? after ?? '').replace(/"/g, '').split('.').pop()!.toLowerCase()
}
function sqlWantsId(sql: string | undefined, paramName: string): boolean {
  const col = sqlCompareCol(sql, paramName)
  return col.length > 2 && col.endsWith('id')
}
function sqlBindValue(sql: string | undefined, paramName: string, raw: any, fallback: (raw: any) => any): any {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in raw) {
    // The option row carries the Select SQL's columns: when one is named like the column
    // the SQL compares with, that is the value it wants — `g.partyid = :cparty` gets the
    // option's partyid (the party name, a text column), not partymasid, although the
    // name ends in "id" (sending the id failed: "character varying = numeric").
    const col = sqlCompareCol(sql, paramName)
    const k = col && col !== 'value' && col !== 'label' ? Object.keys(raw).find(x => x.toLowerCase() === col) : undefined
    if (k && raw[k] !== undefined && raw[k] !== null && typeof raw[k] !== 'object') return raw[k]
    if (sqlWantsId(sql, paramName)) return raw.value
  }
  return fallback(raw)
}

// Highlighted (clicked) grid row: the row is tinted, so an editable input — transparent in the grid —
// would take the tint and look read-only. Editable inputs stay white; read-only / disabled ones keep
// their grey, with a matching border, so the two never look alike.
if (typeof document !== 'undefined' && !document.getElementById('css-grid-hirow-style')) {
  const st = document.createElement('style')
  st.id = 'css-grid-hirow-style'
  st.textContent = `
    tr.css-grid-hirow > td input:not([disabled]):not([readonly]):not([type="checkbox"]):not([type="radio"]),
    tr.css-grid-hirow > td textarea:not([disabled]):not([readonly]) { background-color: #fff !important; }
    tr.css-grid-hirow > td input[readonly]:not([type="checkbox"]), tr.css-grid-hirow > td input[disabled]:not([type="checkbox"]),
    tr.css-grid-hirow > td textarea[readonly], tr.css-grid-hirow > td textarea[disabled] {
      background-color: var(--pf-ro-bg, #f1f5f9) !important; color: var(--pf-ro-fg, #64748b); box-shadow: inset 0 0 0 1px #e2e8f0; border-radius: 4px; cursor: not-allowed;
    }`
  document.head.appendChild(st)
}

// Fields whose COMPLETE no-param option list has been loaded, per FormService instance → its size.
// Opening a record / New resets fieldOptions and seeds it with only the values its rows use, so
// "loaded once" is not enough: the cache counts as full only while it still holds that many options
// (Order Registration: the Size pop grid kept just S/M/L/XL, and after the template was changed to
// 36 - 48 the Sizes dropdown had none of the new sizes).
const _fullOptions = new WeakMap<object, Map<string, number>>()
function fullOptionsLoaded(svc: object): Map<string, number> {
  let s = _fullOptions.get(svc)
  if (!s) { s = new Map(); _fullOptions.set(svc, s) }
  return s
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
      const params = (f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
      if (params.length === 0) noParam.push(f)
      else withParam.push(f)
    }
    return { noParamFields: noParam, paramFields: withParam }
  }, [doc.fields])

  // Load no-param fields once (cached)
  useEffect(() => {
    if (!ctx || !noParamFields.length) return
    // "Has options" is not "has the full list": opening a saved record seeds
    // fieldOptions with only the values used in its rows (e.g. Process = just
    // ACC PURCHASE), and a later Fill then rejected other valid values
    // ("Invalid selection … ACC DYEING"). Track full loads per field instead.
    const loaded = fullOptionsLoaded(ctx)
    const toLoad = noParamFields.filter(f => {
      const full = loaded.get(f.name)
      return !(full && (ctx.fieldOptions[f.name] ?? []).length >= full)
    })
    if (!toLoad.length) return

    toLoad.forEach(async f => {
      try {
        const res = await queryData(appName, f.sql!.sql, {}, undefined, fieldSqlRef(ctx?.schema?.name, f))
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        if (!rows.length) return
        const cols = Object.keys(rows[0])
        const srcField = (f.sql!.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0]
        const labelCol = optLabelCol(f, cols, valueCol)
        const opts = rows.map((row: any) => {
          const opt: any = { value: row[valueCol], label: String(row[labelCol] ?? row[valueCol] ?? '') }
          for (const c of cols) opt[c] = row[c]
          return opt
        })
        // keep any already-resolved option objects the full list doesn't contain
        const extra = (ctx.fieldOptions[f.name] ?? []).filter((e: any) => !opts.some((o: any) => String(o.value) === String(e?.value)))
        ctx.fieldOptions = { ...ctx.fieldOptions, [f.name]: [...opts, ...extra] }
        loaded.set(f.name, opts.length)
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
      const sqlParams = [...f.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
      return sqlParams.every(p => !gridFieldNames.has(p))
    })
    // Mixed fields: some params from header, some from the current grid row
    // e.g. appqty(:reqno, :itemname) — reqno=header, itemname=grid
    // These must re-run per-row when the header param (reqno) changes
    const mixedParamFields = paramFields.filter(f => {
      const sqlParams = [...f.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
      const hasHeaderParam = sqlParams.some(p => !gridFieldNames.has(p))
      const hasGridParam   = sqlParams.some(p => gridFieldNames.has(p))
      return hasHeaderParam && hasGridParam
    })
    if (!headerParamFields.length && !mixedParamFields.length) return

    // Collect the header field names that are used as SQL params (pure + mixed)
    const watchedParamNames = new Set<string>()
    for (const f of [...headerParamFields, ...mixedParamFields]) {
      for (const m of f.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
        const pName = m[1].toLowerCase()
        if (!gridFieldNames.has(pName)) watchedParamNames.add(pName)
      }
    }

    const handleHeaderParamChange = async (changedFieldName: string, newValue: any, ...prev: any[]) => {
      // Re-evaluate grid expressions that reference header fields
      const exprFields = doc.fields.filter((f: any) => f.exprMode === 'expr' && f.expression)
      const exprRefsHeader = exprFields.some((f: any) =>
        f.expression?.includes(changedFieldName) || f.expression?.toLowerCase().includes(changedFieldName.toLowerCase())
      )
      if (exprRefsHeader) {
        const currentRows: any[] = ctx.values[doc.tableName] ?? []
        if (currentRows.length > 0) {
          const reEvaled = currentRows.map((row: any, ri: number) =>
            applyRowExpressions(row, doc.fields, { ...ctx.values, ...newValue !== undefined ? { [changedFieldName]: newValue } : {}, ...(ctx as any).rowPositionVars?.(doc.name, row, ri) }, false, _getDCProxies(ctx, row), new Set([changedFieldName]), ri, currentRows)
          )
          ctx.setGridRows(doc.tableName, reEvaled)
        }
      }

      if (!watchedParamNames.has(changedFieldName.toLowerCase())) return

      // ── Guard: skip reload if the effective param value hasn't changed ────
      // When partyledger fills company via svr relation, it sets company = FK bigint.
      // But company was already resolved to the same company's option object.
      // Reloading accountname options in this case is wasteful and sends wrong params.
      // Compare the effective (primitive) value — if unchanged, skip entirely.
      // Use the value from BEFORE the change (passed by FormService). ctx.values already
      // holds the new value here, so reading it made every second change look "unchanged"
      // and the options were never reloaded (e.g. Group No 004 → 003, then Style Fill).
      const _oldVal = prev.length
        ? prev[0]
        : (ctx.values[changedFieldName] ?? ctx.values[changedFieldName.toLowerCase()])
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
              const rfParams = [...rf.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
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
          for (const m of f.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
            const pName = m[1]
            const v = pName.toLowerCase() === changedFieldName.toLowerCase()
              ? newValue
              : (ctx.values[pName.toLowerCase()] ?? ctx.values[pName] ?? null)
            // Same rule as FormService for Select values: matching column, else display text
            // (sending the FK id / the whole option object matched nothing, e.g. :groupno, :ename)
            bindParams[pName] = selectParamValue(pName, v)
          }
          const res = await queryData(appName, f.sql!.sql, bindParams, undefined, fieldSqlRef(ctx?.schema?.name, f))
          const rows: any[] = res.data?.rows ?? res.data?.data ?? []
          const cols = rows.length > 0 ? Object.keys(rows[0]) : []
          const srcField = (f.sql!.sourceField ?? '').toLowerCase()
          const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0] ?? ''
          const labelCol = optLabelCol(f, cols, valueCol)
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
              const sqlParamsMx = [...sf.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1])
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
                const resMx = await queryData(appName, sf.sql!.sql, bindMx, undefined, fieldSqlRef(ctx?.schema?.name, sf))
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
        for (const m of f.sql!.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
          const pName = m[1]
          const v = ctx.values[pName.toLowerCase()] ?? ctx.values[pName]
          bindParams[pName] = selectParamValue(pName, v ?? null)
        }
        if (Object.values(bindParams).every(v => v === null || v === undefined)) return
        const res = await queryData(appName, f.sql!.sql, bindParams, undefined, fieldSqlRef(ctx?.schema?.name, f))
        const rows: any[] = res.data?.rows ?? res.data?.data ?? []
        const cols = rows.length > 0 ? Object.keys(rows[0]) : []
        const srcField = (f.sql!.sourceField ?? '').toLowerCase()
        const valueCol = cols.find(c => c.toLowerCase() === srcField) ?? cols[0] ?? ''
        const labelCol = optLabelCol(f, cols, valueCol)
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
  // All FormService builtins (toNum, …) — local definitions below keep precedence.
  ...FS_EXPR_BUILTINS,
  randomNo(length: number = 15): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
  },
  now():   string { return new Date().toISOString() },
  today(): string { return localYmd() },
  year():  number { return new Date().getFullYear() },
  upper(s: string): string { return String(s ?? '').toUpperCase() },
  lower(s: string): string { return String(s ?? '').toLowerCase() },
  concat(...args: any[]): string {
    return args.map((a: any) => {
      if (a === null || a === undefined) return ''
      if (typeof a === 'object' && !Array.isArray(a) && 'label' in a) return String((a as any).label ?? (a as any).value ?? '')
      return String(a)
    }).join('')
  },
  roundTo(value: any, decimals = 2): number {
    const n = Number(value)
    if (isNaN(n)) return 0
    const factor = Math.pow(10, decimals)
    return Math.round((n + Number.EPSILON) * factor) / factor
  },
  padStart(val: any, len: number, pad = '0'): string { return String(val ?? '').padStart(len, pad) },
}

function evalRowExpr(expression: string, row: Record<string, any>, allRows?: any[], textNames?: Set<string>): any {
  if (!expression) return null
  try {
    // Numeric fields → coerce to number; other fields → pass as-is.
    // A TEXT (character) field is never coerced: empty stays '' (concat(first,' ',middle,' ',last)
    // gave "John 0 Smith") and "00123" stays "00123". A string with a leading zero is never
    // turned into a number for any field either (codes, HSN, pincodes).
    const rowValues: Record<string, any> = {}
    for (const k of Object.keys(row)) {
      const v = row[k]
      if (textNames?.has(k) && (v === null || v === undefined || typeof v !== 'object')) {
        rowValues[k] = v ?? ''
      } else if (v === null || v === undefined || v === '') {
        rowValues[k] = 0
      } else if (typeof v === 'string' && /^-?0\d/.test(v.trim())) {
        rowValues[k] = v
      } else if (typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v) && typeof (v as any).sumWhere !== 'function' && !(v as any).__isDCProxy) {
        // Select field stored as {value, label} — unwrap to label for text expressions
        // Skip DC proxy objects (they have 'value' getter but are not Select options)
        // Also inject _fieldname = raw numeric value (for FK id access)
        const label = (v as any).label ?? (v as any).value ?? ''
        const numVal = Number((v as any).value)
        rowValues[k] = isNaN(numVal) ? label : label   // label for fieldname
        rowValues['_' + k] = isNaN(numVal) ? (v as any).value : numVal  // value for _fieldname
      } else {
        rowValues[k] = isNaN(Number(v)) ? v : Number(v)
      }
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
    if (expression?.includes('sumWhere')) {
      const dcKeys = Object.keys(merged).filter(k => /^dc\d+$/.test(k))
      console.log('[evalRowExpr] sumWhere expr:', expression, 'dc keys in merged:', dcKeys, dcKeys.map(k => typeof merged[k]?.sumWhere))
    }
    // Header fields with empty default (e.g. ogtaxcode2 when not selected) are absent
    // from formValues on a NEW form → "X is not defined". Retry with X = null (max 20).
    for (let attempt = 0; attempt < 20; attempt++) {
      const keys = Object.keys(merged).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
      const vals = keys.map(k => merged[k])
      try {
        // eslint-disable-next-line no-new-func
        return new Function(...keys, `"use strict"; return (${expression})`)(...vals)
      } catch (err: any) {
        const mm = err instanceof ReferenceError ? /^(\S+) is not defined/.exec(err.message) : null
        if (!mm || mm[1] in merged) throw err
        merged[mm[1]] = null
      }
    }
    return null
  } catch(e: any) {
    if (expression?.includes('sumWhere')) {
      console.warn('[evalRowExpr] sumWhere expr failed:', expression, e?.message)
    }
    return null
  }
}

// ── Cross-DC param lookup ─────────────────────────────────────────────────────
// When a SQL param is not found in the current row or header values,
// look it up from another DC's rows (e.g. fcombo lives in dc2, used in dc4 SQL).
// Returns comma-joined label string for IN (:param) queries.
function resolveCrossDCParam(paramName: string, svc: any): string | null {
  const docs: any[] = svc.schema?.documents ?? []
  for (const d of docs) {
    const field = (d.fields ?? []).find((f: any) => f.name?.toLowerCase() === paramName.toLowerCase())
    if (!field) continue
    const dcRows: any[] = (svc.values[d.tableName] ?? []) as any[]
    if (!dcRows.length) continue
    const vals = dcRows
      .map((r: any) => {
        const v = r[field.name] ?? r[field.name?.toUpperCase()]
        if (!v && v !== 0) return null
        if (typeof v === 'object' && 'label' in v) return v.label
        if (typeof v === 'object' && 'value' in v) return String(v.value)
        return String(v)
      })
      .filter((v: any) => v !== null && v !== '' && v !== undefined)
    if (vals.length > 0) return vals.join(',')
  }
  return null
}

// ── Re-compute all expr fields in a row after any cell change ─────────────────
// "once" expressions (containing randomNo / now / today) are only evaluated
// when the field has no value yet — they must not regenerate on every keystroke.
const ONCE_EXPR_PATTERN = /\b(randomNo|uuid|now|today)\s*\(/

// Helper: build DC proxy map for cross-DC expressions (dc2.sumWhere etc.)
function _getDCProxies(svc: any, currentRow?: Record<string, any>): Record<string, any> {
  const proxies: Record<string, any> = {}
  try {
    const buildProxy = svc.buildDCProxy?.bind(svc)
    if (typeof buildProxy === 'function') {
      for (const d of (svc.schema?.documents ?? [])) {
        // Check if this DC is a popgrid (has a parent DC with allowSubButton field pointing to it)
        const isPopGrid = (svc.schema?.documents ?? []).some((pd: any) =>
          pd.fields?.some((f: any) => f.popDCName === d.name)
        )
        if (isPopGrid && currentRow) {
          // Find the subNoField linking popgrid rows to this parent row
          const subNoField = `subno${d.name}`
          const subKeyField = `subkey${(svc.schema?.documents ?? []).find((pd: any) =>
            pd.fields?.some((f: any) => f.popDCName === d.name)
          )?.name ?? ''}`
          const subKeyValue = currentRow[subKeyField]
          const allPopRows: any[] = svc.values[d.tableName] ?? []
          // Filter to only this parent's rows
          const filteredRows = subKeyValue != null && subKeyValue !== ''
            ? allPopRows.filter((r: any) => r[subNoField] === subKeyValue)
            : allPopRows

          // Build a filtered proxy that uses filteredRows instead of svc.values[tbl]
          const baseProxy = buildProxy(d.name)
          const unwrapRow = (r: any) => {
            const out: any = {}
            for (const k of Object.keys(r)) {
              const v = r[k]
              out[k] = (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
                ? (v.label ?? v.value ?? v) : v
            }
            return out
          }
          proxies[d.name] = new Proxy(baseProxy, {
            get(target, prop) {
              if (prop === 'sumWhere') {
                return (matchKey: string, matchValue: any, valueKey: string) => {
                  let sum = 0
                  for (const r of filteredRows) {
                    const flat = unwrapRow(r)
                    const cellVal = flat[matchKey]
                    const mvStr = String(matchValue ?? '').toLowerCase()
                    const matched = String(cellVal ?? '').toLowerCase() === mvStr
                    if (matched) {
                      const v = r[valueKey]
                      const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
                      const num = Number(raw)
                      if (!isNaN(num)) sum += num
                    }
                  }
                  return sum
                }
              }
              if (prop === 'sumWhereTill') {
                return (
                  valueKey: string,
                  where: (row: any, i: number) => boolean,
                  till: (row: any, i: number) => boolean,
                  maxCount = Infinity, maxSum = Infinity, reverse = false,
                ) => {
                  const rows2 = reverse ? [...filteredRows].reverse() : filteredRows
                  let sum = 0, count = 0
                  for (let i = 0; i < rows2.length; i++) {
                    const flat = unwrapRow(rows2[i])
                    if (till(flat, i) || sum >= maxSum || count >= maxCount) break
                    if (where(flat, i)) {
                      const v = rows2[i][valueKey]
                      const raw = (v && typeof v === 'object' && 'value' in v) ? v.value : v
                      const num = Number(raw)
                      if (!isNaN(num)) { sum += num; count++ }
                    }
                  }
                  return sum
                }
              }
              if (prop === 'count') return filteredRows.length
              if (prop === 'getRow') return (i: number) => unwrapRow(filteredRows[i] ?? {})
              return (target as any)[prop]
            }
          })
        } else {
          const p = buildProxy(d.name)
          console.log('[dcProxy]', d.name, 'sumWhere:', typeof p?.sumWhere, 'keys:', Object.keys(p ?? {}))
          proxies[d.name] = p
        }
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
  // text fields of this grid — passed through to expressions without number coercion
  const textNames = new Set(fields.filter(f => f.fieldType === 'character' && !f.isReference).map(f => f.name))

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
      // Exception: sumWhere/sumWhereTill aggregates must always recalc (stale saved values)
      const isSumExpr = /sumWhere/i.test(f.expression!)
      if (f.isCalculated === false && !isSumExpr) {
        if (userModifiedKeys.has(f.name)) continue
        // On new row: always apply as default.
        // On setCell: only apply if value is empty/zero (not yet set).
        if (!isNewRow) {
          const cur = updated[f.name]
          const hasVal = cur !== null && cur !== undefined && cur !== '' && cur !== 0
          if (hasVal) continue
        }
      } else if (f.isCalculated !== false) {
        // isCalculated=true (default): always recalculate UNLESS it's a once-expr.
        // (falls through to eval below)
      }

      // Unwrap header Select field values {value,label} → label string for expressions
      // Also inject _fieldname = raw value for FK id access (e.g. _buyer = buymasid)
      const _unwrappedFV: Record<string, any> = {}
      for (const [k, v] of Object.entries(formValues)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
          _unwrappedFV[k]       = (v as any).label ?? (v as any).value ?? v
          _unwrappedFV[`_${k}`] = (v as any).value ?? v
        } else {
          _unwrappedFV[k] = v
        }
      }
      // Also unwrap updated row values
      const _unwrappedUpd: Record<string, any> = {}
      for (const [k, v] of Object.entries(updated)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && ('label' in v || 'value' in v)) {
          _unwrappedUpd[k]       = (v as any).label ?? (v as any).value ?? v
          _unwrappedUpd[`_${k}`] = (v as any).value ?? v
        } else {
          _unwrappedUpd[k] = v
        }
      }
      let result = evalRowExpr(f.expression!, { ..._unwrappedFV, ..._unwrappedUpd, ...dcProxies, $rowIndex: rowIdx }, allRows, textNames)
      // a division by an empty / 0 cell (qty/cutpcs before Cut Pcs is entered) shows 0, not NaN
      if (f.fieldType === 'numeric' && typeof result === 'number' && !Number.isFinite(result)) result = 0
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
/**
 * Group totals (grid DC props groupKeyField / groupTotalFields / groupLabelField / groupTotalLabel):
 * consecutive rows with the same key value form a group; a Total row (display only) follows each.
 * `ends` maps the index of a group's last row → the index of its first row.
 */
function buildGroupTotals(doc: any, visibleFields: any[], rows: any[]):
  { ends: Map<number, number>; fields: string[]; labelField: string; label: string } | null {
  const key = String(doc?.groupKeyField ?? '').trim()
  if (!key || !rows?.length) return null
  const picked = String(doc.groupTotalFields ?? '').split(',').map((x: string) => x.trim()).filter(Boolean)
  const fields = picked.length ? picked : visibleFields.filter((f: any) => f.displayTotal || f.grandTotal).map((f: any) => f.name)
  const ki = visibleFields.findIndex((f: any) => f.name === key)
  const labelField = String(doc.groupLabelField || '') || visibleFields[ki + 1]?.name || visibleFields[0]?.name || ''
  const keyOf = (r: any) => { const v = r?.[key]; return v && typeof v === 'object' && 'value' in v ? String(v.value ?? '') : String(v ?? '') }
  const ends = new Map<number, number>()
  let start = 0
  rows.forEach((r, i) => {
    if (i === rows.length - 1 || keyOf(rows[i + 1]) !== keyOf(r)) { ends.set(i, start); start = i + 1 }
  })
  return { ends, fields, labelField, label: String(doc.groupTotalLabel || 'Total') }
}

/** One canvas reused to measure text for the Fill Grid picker's auto column widths */
let _fillMeasureCanvas: HTMLCanvasElement | null = null

const colWidthPx = (colWith?: number) => {
  if (!colWith) return 150
  // colWith <= 150: size units (10=150px, 50=550px)
  // colWith > 150: direct pixel width
  if (colWith > 150) return Math.min(800, Math.max(60, colWith))
  return Math.min(800, Math.max(60, colWith * 10 + 50))
}

// th is built as a function so it picks up the current primary at render time
// Professional table header: light slate band with dark text, not a solid brand-colour bar.
const makeTh = (_primary: string): React.CSSProperties => ({
  padding: '8px 10px', textAlign: 'center', fontSize: 11, fontWeight: 600,
  color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em',
  borderBottom: '1px solid #e2e8f0',
  borderRight: '1px solid #e2e8f0',
  background: '#f1f5f9',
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
        // idle: the divider line (the theme header hides it — its column border draws the
        // line); hover / drag: a strong line in the header's own text tone
        background: active ? 'var(--pf-grid-head-line-strong, rgba(51,65,85,0.6))' : 'var(--pf-grid-head-handle, rgba(148,163,184,0.45))',
        transition: 'background-color 0.1s, width 0.1s',
      }} />
    </div>
  )
}

interface Props { doc: IDocument; style?: React.CSSProperties; autoFocus?: boolean }

export default function GridDocumentView({ doc, style, autoFocus: enableAutoFocus = false }: Props) {
  const svc = useFormState()
  const ctx = useContext(FormServiceContext)
  const primary = getPrimary()
  const _ctRaw = (appService as any).variables?.customTheme ?? (appService.profile as any)?.customTheme
  const customTheme = _ctRaw === true || _ctRaw === 'true' || _ctRaw === 1 || _ctRaw === '1'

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

  // Auto-focus first editable cell on form open/load (only for designated first grid DC)
  useEffect(() => {
    if (!enableAutoFocus) return
    if ((svc as any).noAutoFocus) return   // screen beside a report on a composite page
    if (!rows.length) return
    const t = setTimeout(() => {
      const container = scrollRef.current
      if (!container) return
      // Find first row
      const firstTr = container.querySelector<HTMLElement>('tr[data-rowindex="0"]')
      if (!firstTr) return
      const firstInput = firstTr.querySelector<HTMLElement>(
        'input:not([disabled]):not([readonly]), select:not([disabled]), [tabindex="0"]:not(.grid-del-btn)'
      )
      firstInput?.focus()
    }, 80)
    return () => clearTimeout(t)
  }, [enableAutoFocus, svc.recid, svc.isNew])
  const [fillDialog, setFillDialog] = useState<{ fill: any } | null>(null)
  const [fillRows, setFillRows]     = useState<any[]>([])
  const [fillLoading, setFillLoading] = useState(false)
  // FillGrid running (query + filling the rows) → a "Loading…" overlay over the screen
  const [fillBusy, setFillBusy] = useState<string | null>(null)
  const [fillSelected, setFillSelected] = useState<Set<number>>(new Set())
  const [fillSearch,   setFillSearch]   = useState('')
  const [fillSignal, setFillSignal] = useState(0)  // increments after fill → triggers scroll reset

  // After fill completes → reset scroll to top-left (after React paint)
  useEffect(() => {
    if (fillSignal === 0) return
    const raf = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollLeft = 0
          scrollRef.current.scrollTop = 0
        }
        setActiveRow(0)
        svc.setActiveRowIndex(doc.name, 0)
      })
    })
    return () => cancelAnimationFrame(raf)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillSignal])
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

  // ── Fill popup size from the Fill Data designer props ──────────────────────
  // popupWidth / popupHeight accept px ("760", "760px"), % of the window ("80%")
  // or any vw/vh value. Empty → default 680 × 560. The user can still drag-resize.
  const fillDim = (v: any, axis: number, def: number): number => {
    if (v === undefined || v === null || String(v).trim() === '') return def
    const raw = String(v).trim()
    const n = parseFloat(raw)
    if (!isFinite(n) || n <= 0) return def
    if (raw.endsWith('%') || raw.endsWith('vw') || raw.endsWith('vh')) return Math.round(axis * n / 100)
    return Math.round(n)
  }
  // Opening a fill popup → start at the designed size, centred
  useEffect(() => {
    const f: any = fillDialog?.fill
    if (!f) return
    setFillSize({
      w: Math.min(fillDim(f.popupWidth,  window.innerWidth,  680), window.innerWidth  - 20),
      h: Math.min(fillDim(f.popupHeight, window.innerHeight, 560), window.innerHeight - 20),
    })
    setFillPos(null)
    setFillMaximized(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillDialog?.fill?.name])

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
  // group Total rows (grid DC: Group Key Column …) — display only
  const _grp = buildGroupTotals(doc, visibleFields, rows)

  // ── Column freeze ─────────────────────────────────────────────────────────
  // Designer default: field.freeze. The user can override it from the column header's
  // right-click menu — "Freeze up to this column" (spreadsheet style: every visible column
  // from the left up to and including it) or "Unfreeze all". The choice is per user, per
  // form grid, kept in this browser:
  //   undefined → designer default · null → nothing frozen · '<field>' → frozen up to it
  const freezeStoreKey = `css_grid_freeze_${svc.appName}_${(svc.schema?.name ?? '').trim()}_${doc.name}`
  const [userFreeze, setUserFreezeState] = useState<string | null | undefined>(() => {
    try { const v = localStorage.getItem(freezeStoreKey); return v === null ? undefined : (v === '' ? null : v) }
    catch { return undefined }
  })
  const setUserFreeze = (v: string | null | undefined) => {
    setUserFreezeState(v)
    try {
      if (v === undefined) localStorage.removeItem(freezeStoreKey)
      else localStorage.setItem(freezeStoreKey, v ?? '')
    } catch { /* private mode — the choice just isn't remembered */ }
  }
  const userFreezeIdx = typeof userFreeze === 'string' ? visibleFields.findIndex(vf => vf.name === userFreeze) : -1
  const isFieldFrozen = (f: IField): boolean => {
    if (userFreeze === undefined || (typeof userFreeze === 'string' && userFreezeIdx < 0)) return !!(f as any).freeze
    if (userFreeze === null) return false
    const i = visibleFields.findIndex(vf => vf.name === f.name)
    return i >= 0 && i <= userFreezeIdx
  }
  const designHasFreeze = visibleFields.some((f: any) => f.freeze)
  const [colMenu, setColMenu] = useState<{ x: number; y: number; field: string | null } | null>(null)
  // Row Entry (css-dev DC property): 'popup' — Add / Edit open the row's fields as a form popup and
  // the grid only displays; 'both' — inline editing stays and Add / Edit use the popup too.
  // Mobile view (< 768px): always 'popup' — tap a row to edit it, no inline cell editing.
  const mobileView = useIsMobileView()
  const rowEntry = mobileView ? 'popup' : String((doc as any).rowEntry || 'grid')
  const usePopup = rowEntry === 'popup' || rowEntry === 'both'
  const popupOnly = rowEntry === 'popup'
  // the row being edited in the popup; snap = the row before editing (Cancel puts it back), null for a new row
  // view = the row may not be edited (form / DC / row read-only, Row Control false) → read-only popup
  const [rowForm, setRowForm] = useState<{ ri: number; isNew: boolean; snap: any | null; view: boolean } | null>(null)
  const [rowFormErr, setRowFormErr] = useState<Record<string, string>>({})
  // the row last clicked — highlighted, also on a read-only row (which never becomes the active row)
  const [hiRow, setHiRow] = useState<number | null>(null)
  const hiBg = `color-mix(in srgb, ${primary} 12%, #fff)`   // opaque, so sticky S No / frozen cells match
  // Row right-click → Insert Row Above / Below, Delete Row (same rules as + Add Row / ✕)
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; ri: number; ro: boolean } | null>(null)
  useEffect(() => {
    if (!rowMenu) return
    const close = () => setRowMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', onKey) }
  }, [rowMenu])
  useEffect(() => {
    if (!colMenu) return
    const close = () => setColMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('mousedown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('scroll', close, true); window.removeEventListener('keydown', onKey) }
  }, [colMenu])

  // Compute sticky left offsets for frozen columns — depends on visibleFields
  const hasFrozenCols = visibleFields.some(f => isFieldFrozen(f))
  const getFreezeLeft = (f: IField): number | undefined => {
    if (!isFieldFrozen(f)) return undefined
    let left = 48 // S No column width
    for (const vf of visibleFields) {
      if (vf.name === f.name) return left
      if (isFieldFrozen(vf)) left += getColWidth(vf)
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
    headerValues: Record<string, any>,
    // Only re-run fields whose SQL uses one of these (lower-case) fields — or a field this
    // chain refreshes. Given by setCell after a user edit: without it every other SQL field
    // of the row ran again (cprec: changing C.Party re-ran C.Bud Rate, which has no :cparty).
    // Omitted (new / filled rows) = resolve every field.
    changedFields?: Set<string>
  ): Promise<Record<string, any>> => {
    const allResolved: Record<string, any> = {}   // accumulates across all passes
    const pending = new Set(sqlExprFieldsList.map((f: any) => f.name))
    const trigger = changedFields ? new Set(changedFields) : null
    // Build set of all grid field names so we never pull grid params from headerValues.
    // e.g. appqty(:reqno, :itemname) — itemname IS a grid field, must only come from
    // the current row (resolvedSoFar / allResolved), NOT from stale svc.values.
    const gridFieldNameSet = new Set(doc.fields.map((f: any) => f.name.toLowerCase()))

    // Max 10 passes — prevents infinite loops in circular deps
    for (let pass = 0; pass < 10 && pending.size > 0; pass++) {
      const passResolved: Record<string, any> = {}

      for (const sf of sqlExprFieldsList) {
        if (!pending.has(sf.name)) continue  // already resolved
        const sqlParams = (sf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
          .map((p: string) => p.slice(1).toLowerCase())
        if (trigger && !sqlParams.some((p: string) => trigger.has(p))) continue   // none of its params changed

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
          if (raw === null || raw === undefined || raw === '') {
            if (optionalSqlParams(sf.sql.sql).has(p)) { bindParams[p] = null; continue }   // :param* — empty allowed
            hasMissing = true; break
          }
          // For header Select fields: use .label (display text like docid) when the sql
          // field schema is 'character' — e.g. reqno stores {value: purindmasid, label: 'CSS/IND/26-27/00001'}
          // but appqty SQL needs a.docid=:reqno (the text label, not the FK id)
          // Use resolveBindParam for consistent label/value resolution
          // (character fields → label/display text, numeric fields → FK value)
          bindParams[p] = sqlBindValue(sf.sql.sql, p, raw, raw => isGridParam
            ? resolveBindParam(p, raw, doc.fields)
            : (() => {
                // For header Select fields: use label for character type. The field lives in
                // the header / another DC, so look it up across ALL documents (it is not in
                // doc.fields — searching only there sent the FK id, e.g. :ename → company id
                // for `c.companyname = :ename`, and AWGRM1 went blank on every row change).
                const fieldSchema2 = doc?.fields?.find((ff: any) => ff.name?.toLowerCase() === p)
                  ?? (svc.schema?.documents ?? []).flatMap((d: any) => d.fields ?? []).find((ff: any) => ff.name?.toLowerCase() === p)
                const useLabel2 = fieldSchema2?.fieldType === 'character' &&
                  raw && typeof raw === 'object' && 'label' in raw &&
                  typeof (raw as any).label === 'string'
                return useLabel2 ? (raw as any).label
                  : (raw && typeof raw === 'object' && 'value' in raw ? (raw as any).value : raw)
              })())
        }
        if (hasMissing) continue  // params not ready yet — try next pass

        try {
          const res = await queryData(svc.appName, sf.sql.sql, bindParams, undefined, fieldSqlRef(svc.schema?.name, sf))
          const rows2: any[] = res.data?.rows ?? []
          const val = rows2.length > 0 ? (Object.values(rows2[0])[0] ?? null) : null
          passResolved[sf.name] = val
          pending.delete(sf.name)
        } catch { /* skip this field */ }
      }

      if (Object.keys(passResolved).length === 0) break  // nothing new resolved — stop
      Object.assign(allResolved, passResolved)
      if (trigger) for (const k of Object.keys(passResolved)) trigger.add(k.toLowerCase())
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
    console.log('[setCell] field:', fieldName, 'rowIdx:', rowIdx, 'hasSumWhere:', hasSumWhere, 'exprFields:', doc.fields.filter(f => f.exprMode === 'expr' && f.expression).map(f => f.name + '=' + f.expression))

    const next = rows.map((r, i) => {
      if (i !== rowIdx && !hasSumWhere) return r

      // Only set [fieldName]: val for the edited row; other rows recalculate expressions only
      let updated = i === rowIdx ? { ...r, [fieldName]: val } : { ...r }

      // ── Apply fill logic for grid rows ───────────────────────────────────
      // When a Select field (fill-source) changes and its value is an option
      // object, copy the mapped column into the Fill target field(s).
      // e.g. vchname.fillTarget='VOUCHERCODE' → copies into vchcode
      // (only the EDITED row — with sumWhere every row passes through this map, and the
      //  edited row's fill / clear must not be copied into the other rows)
      if (i === rowIdx && val && typeof val === 'object' && !Array.isArray(val)) {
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
      } else if (i === rowIdx && (val === null || val === undefined)) {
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
      for (const depField of (i === rowIdx ? doc.fields : [])) {
        if (depField.name === fieldName) continue
        if (depField.modeOfEntry !== 'Select' && depField.selectMode !== 'sql') continue
        if (!depField.sql?.sql?.trim()) continue
        const sqlParams = [...depField.sql.sql.matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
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
      const rowPrefix = `${doc.tableName}.${i}.`   // THIS row's overrides (was the edited row's for every row)
      const modifiedInRow = new Set<string>(
        [...((svc as any).userModifiedFields ?? new Set<string>())]
          .filter((k: string) => k.startsWith(rowPrefix))
          .map((k: string) => k.slice(rowPrefix.length))
      )
      return applyRowExpressions(updated, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, r, i) }, false, _getDCProxies(svc, updated), modifiedInRow, rowIdx, rows)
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
          const sqlParams = (sf.sql!.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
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
              let v = changedRow[p] ?? changedRow[p.toUpperCase()] ?? (svc.values as any)[p] ?? (svc.values as any)[p.toLowerCase()]
              // Cross-DC lookup: param may live in another DC (e.g. :fcombo in dc2)
              if (v === null || v === undefined || v === '') {
                v = resolveCrossDCParam(p, svc)
              }
              bindParams[p] = sqlBindValue(sf.sql!.sql, p, v, raw => resolveBindParam(p, raw, doc.fields))
            }
            // :param* = optional — an empty value is allowed (sent as null), it does not block the SQL
            const optP = optionalSqlParams(sf.sql!.sql)
            for (const k of Object.keys(bindParams)) if (optP.has(k) && (bindParams[k] === undefined || bindParams[k] === '')) bindParams[k] = null
            const hasMissing = Object.entries(bindParams).some(([k, v]) => !optP.has(k) && (v === null || v === undefined || v === ''))
            if (hasMissing) { rowUpdates[sf.name] = null; continue }
            const res = await queryData(svc.appName, sf.sql!.sql, bindParams, undefined, fieldSqlRef(svc.schema?.name, sf))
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
            const changedSet = new Set<string>([changedFieldLower, ...allChangedFields, ...fillTargetNames,
              ...(changedSrcField ? [changedSrcField] : []), ...Object.keys(rowUpdates).map(k => k.toLowerCase())])
            const chained = await resolveChainedSqlFields(remaining, currentRow, svc.values as any, changedSet)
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

    // Fire exit event for the changed field so onBlur validators (e.g. cparty vs partyid check)
    // run immediately after the cell value is committed, not only when focus physically leaves.
    svc.fireFieldEvent(fieldName, 'exit', rowIdx)

    // Scheme action: OnRowChange — target is dc name
    svc.runSchemeActions(17, doc.name)
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')

    // ── Cross-DC SVR: notify header/other-DC Select fields that depend on this grid field ──
    // e.g. dc3.ypono has SVR relation: mapField='ponos' mapForm='dc6' — when dc6.ponos changes,
    // collect all ponos values from dc6 rows → comma-join → trigger ypono datasource reload
    const changedFieldLower2 = fieldName.toLowerCase()
    const allSchemaFields2 = svc.schema?.documents?.flatMap((d: any) => d.fields ?? []) ?? []
    const crossDCSvrFields = allSchemaFields2.filter((f: any) => {
      if (f.modeOfEntry !== 'Select' || !f.sql?.sql?.trim()) return false
      // not the field that just changed (its own options do not depend on its value) and only fields whose
      // SQL really uses the changed value (:iono / :_iono) — otherwise the reload returns the same options
      if (String(f.name ?? '').toLowerCase() === changedFieldLower2) return false
      const usesIt = new RegExp(`:_?${changedFieldLower2}\\b`, 'i').test(String(f.sql.sql))
      if (!usesIt) return false
      // Has SVR relation where mapField = changed field
      return (f.relations ?? []).some((r: any) => r.type === 'svr' && r.mapField?.toLowerCase() === changedFieldLower2)
        || (f.relatedFields ?? []).some((r: any) => r.type === 'svr' && r.mapField?.toLowerCase() === changedFieldLower2)
    })
    if (crossDCSvrFields.length > 0) {
      // Collect all grid rows' values for the changed field (comma-joined for IN params)
      const allRows2 = (svc.values[doc.tableName] as any[]) ?? []
      const colVals = allRows2.map((r: any) => {
        const rv = r[fieldName]
        return (rv && typeof rv === 'object' && 'label' in rv) ? rv.label : (rv ?? null)
      }).filter((v: any) => v !== null && v !== undefined && v !== '').map(String)
      // Also include the current just-set value
      if (val && typeof val === 'object' && 'label' in val) colVals.push(String(val.label))
      else if (val !== null && val !== undefined && val !== '') colVals.push(String(val))
      const commaJoined = [...new Set(colVals)].join(',')

      if (commaJoined) {
        // Trigger datasource reload for each dependent field
        setTimeout(() => {
          ;(svc as any)._onGridCrossDCSvr?.(changedFieldLower2, commaJoined, crossDCSvrFields)
        }, 50)
      }
    }
  }, [rows, svc, doc.tableName, doc.fields, doc.name])

  // setProgrammaticCell — same as setCell but skips OnRowChange.
  // Used by SmartField's onProgrammaticChange (autoSelect, raw-primitive resolve)
  // so that async scheme-action side-effects don't fire spurious OnRowChange events.
  const setProgrammaticCell = useCallback((rowIdx: number, fieldName: string, val: any) => {
    // Check if any expr field uses sumWhere — needs full sequential re-eval of all rows
    const hasSumWhere = doc.fields.some(f =>
      f.exprMode === 'expr' && f.expression && /sumWhere/i.test(f.expression)
    )

    // Always start from the CURRENT rows — this callback may be invoked from an effect
    // that was set up in an earlier render (see SmartField), when `rows` held other data.
    const rowsNow: any[] = (svc.values[doc.tableName] as any[]) ?? rows
    const next = rowsNow.map((r, i) => {
      if (i !== rowIdx && !hasSumWhere) return r
      // only the target row gets the value; with sumWhere the others just recalculate
      const updated = i === rowIdx ? { ...r, [fieldName]: val } : { ...r }
      // Build per-row modified keys from svc.userModifiedFields (e.g. 'fabgrndet.0.grnqty' → 'grnqty')
      const rowPrefix = `${doc.tableName}.${i}.`   // THIS row's overrides (was the edited row's for every row)
      const modifiedInRow = new Set<string>(
        [...((svc as any).userModifiedFields ?? new Set<string>())]
          .filter((k: string) => k.startsWith(rowPrefix))
          .map((k: string) => k.slice(rowPrefix.length))
      )
      return applyRowExpressions(updated, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, r, i) }, false, _getDCProxies(svc, updated), modifiedInRow, rowIdx, rowsNow)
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
          const sqlParams = (sf.sql!.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
          const isTriggered = sqlParams.some((p: string) => p === changedFieldLowerP)
          if (!isTriggered) continue
          try {
            const bindParams: Record<string, any> = {}
            for (const p of sqlParams) {
              const v = changedRow[p] ?? changedRow[p.toUpperCase()] ?? (svc.values as any)[p]
              bindParams[p] = sqlBindValue(sf.sql!.sql, p, v, raw => resolveBindParam(p, raw, doc.fields))
            }
            // :param* = optional — an empty value is allowed (sent as null), it does not block the SQL
            const optP = optionalSqlParams(sf.sql!.sql)
            for (const k of Object.keys(bindParams)) if (optP.has(k) && (bindParams[k] === undefined || bindParams[k] === '')) bindParams[k] = null
            const hasMissing = Object.entries(bindParams).some(([k, v]) => !optP.has(k) && (v === null || v === undefined || v === ''))
            if (hasMissing) { rowUpdates[sf.name] = null; continue }
            const res = await queryData(svc.appName, sf.sql!.sql, bindParams, undefined, fieldSqlRef(svc.schema?.name, sf))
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
            const chainedP = await resolveChainedSqlFields(remainingP, currentRowP, svc.values as any,
              new Set<string>([changedFieldLowerP, ...Object.keys(rowUpdates).map(k => k.toLowerCase())]))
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

  // ── Alt+P: paste the focused cell's value into the same column of the other rows ──────────
  // (only the rows of the same Group Key value when the DC has groupKeyField; read-only rows skipped)
  const pasteColumn = useCallback((srcIdx: number, fieldName: string) => {
    const rowsNow: any[] = (svc.values[doc.tableName] as any[]) ?? rows
    const src = rowsNow[srcIdx]
    if (!src) return
    const groupKey = String((doc as any).groupKeyField ?? '').trim()
    const targets = pasteTargets(rowsNow, srcIdx, groupKey, i => isDisabled || !!svc.rowOverrides?.[doc.name]?.[i]?.readonly)
    if (!targets.length) { toast(groupKey ? 'No other rows in this group' : 'No other rows', { icon: 'ℹ️' }); return }
    const val = src[fieldName]
    const tset = new Set(targets)
    if (!(svc as any)._isOpenForm) targets.forEach(i => (svc as any).userModifiedFields?.add(`${doc.tableName}.${i}.${fieldName}`))
    // 1. the value (and its Fill fields) into every target row
    const partial = rowsNow.map((r, i) => tset.has(i) ? applyFillFields({ ...r, [fieldName]: copyCellValue(val) }, doc.fields as any[], fieldName, val) : r)
    // 2. row expressions of the target rows (same as typing the value there)
    const next = partial.map((r, i) => {
      if (!tset.has(i)) return r
      const pre = `${doc.tableName}.${i}.`
      const mod = new Set<string>([...((svc as any).userModifiedFields ?? new Set<string>())].filter((k: string) => k.startsWith(pre)).map((k: string) => k.slice(pre.length)))
      return applyRowExpressions(r, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, r, i) }, false, _getDCProxies(svc, r), mod, i, partial)
    })
    svc.setGridRows(doc.tableName, next, fieldName, srcIdx)
    // 3. SQL-calculated fields that take this field as a :param — per target row
    if ((doc.fields as any[]).some(f => f.exprMode === 'sql' && f.sql?.sql?.trim() && new RegExp(`:${fieldName}\\b`, 'i').test(f.sql.sql)))
      targets.forEach(i => setProgrammaticCell(i, fieldName, copyCellValue(val)))
    svc.runSchemeActions(17, doc.name)                       // OnRowChange
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowChange')
    const fl = (doc.fields as any[]).find(f => f.name === fieldName)
    toast.success(`${fl?.caption || fieldName}: pasted to ${targets.length} row${targets.length === 1 ? '' : 's'}${groupKey ? ' of this group' : ''}`)
  }, [rows, svc, doc, isDisabled, setProgrammaticCell])
  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (!isPasteDownKey(e)) return
    const cell = gridCellOf(e.target as Element)
    // only cells of THIS grid (a sub-grid dialog opened from it bubbles its keys through here too)
    if (!cell || (e.target as Element).closest?.('.css-grid-scroll') !== scrollRef.current) return
    // a sub-grid dialog opened from this grid sits inside it in the DOM — its own Alt+P handles it
    const dlg = (e.target as Element).closest?.('[data-subgrid-dialog]')
    if (dlg) return
    e.preventDefault(); e.stopPropagation()
    ;(document.activeElement as HTMLElement | null)?.blur()     // commit what was typed in the cell
    setTimeout(() => {
      pasteColumn(cell.ri, cell.field)
      requestAnimationFrame(() => {
        const td = scrollRef.current?.querySelector<HTMLElement>(`tr[data-rowindex="${cell.ri}"] td[data-field="${cell.field}"]`)
        td?.querySelector<HTMLElement>('input, select, [tabindex="0"]')?.focus()
      })
    }, 60)
  }

  // ── Excel export / import (DC props: allowExport / allowImport / importMode) ──
  const importInputRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importReport, setImportReport] = useState<{ added: number; issues: ImportIssue[]; ignored: string[] } | null>(null)
  const exportRows = () => {
    if (!rows.length) { toast('No rows to export', { icon: 'ℹ️' }); return }
    // same columns, same order as the grid shows (designer group order + runtime hide/show)
    const n = exportGridToExcel(doc, rows, `${(svc.schema as any)?.name ?? 'form'}_${doc.caption || doc.name}`, visibleFields)
    toast.success(`Exported ${n} row${n === 1 ? '' : 's'}`)
  }
  /** A new row with the DC's defaults (same as + Add Row, before expressions). */
  const defaultRow = (): any => {
    const newRow: any = { [`${doc.tableName}id`]: 0 }
    for (const f of doc.fields) {
      const dv = f.defaultValue ?? null
      if (dv && (f as any).modeOfEntry === 'Select' && (f as any).listType === 'list' && typeof dv === 'string') {
        const listItems = ((f as any).paramList ?? '').split(',').map((x: string) => x.trim()).filter(Boolean)
        const match = listItems.find((item: string) => { const [val] = item.includes(':') ? item.split(':') : [item, item]; return val === dv || item === dv })
        if (match) { const [val, lbl] = match.includes(':') ? match.split(':') : [match, match]; newRow[f.name] = { value: val.trim(), label: (lbl ?? val).trim() } }
        else newRow[f.name] = dv
      } else newRow[f.name] = dv
    }
    return newRow
  }
  const importFile = async (file: File) => {
    const replace = (doc as any).importMode === 'replace'
    if (replace && rows.length && !window.confirm(`Import will REPLACE the ${rows.length} existing row(s) of "${doc.caption || doc.name}". Continue?`)) return
    setImporting(true)
    try {
      const res = await readGridFile(file, doc, svc)
      if (!res.matched.length) {
        toast.error(`No column of the file matches "${doc.caption || doc.name}" — use the column captions (Export gives a ready template).`, { duration: 6000 })
        return
      }
      const base: any[] = replace ? [] : rows
      const built: any[] = []
      for (const imp of res.rows) {
        const vals: any = { ...imp }; delete vals.__line
        const newRow = { ...defaultRow(), ...vals }
        const all = [...base, ...built, newRow]
        // expressions (keys, calculated fields, row numbers) exactly like a new row; imported values win
        const init = applyRowExpressions(newRow, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, newRow, all.length - 1, all) }, true, _getDCProxies(svc))
        built.push({ ...init, ...vals })
      }
      const finalRows = [...base, ...built]
      svc.setGridRows(doc.tableName, finalRows)
      // SQL-calculated fields (exprMode: sql) for the imported rows — same params rule as the grid
      const sqlFields = doc.fields.filter((f: any) => f.exprMode === 'sql' && f.sql?.sql?.trim() && f.isCalculated !== false)
      if (sqlFields.length && built.length) {
        const first = base.length
        const patched = [...((svc.values[doc.tableName] as any[]) ?? finalRows)]
        for (let ri = first; ri < patched.length; ri++) {
          const row: any = { ...patched[ri] }
          for (const sf of sqlFields as any[]) {
            try {
              const names = [...new Set((sf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((x: string) => x.slice(1)))] as string[]
              const params: Record<string, any> = {}
              for (const n of names) {
                const key = Object.keys(row).find(k => k.toLowerCase() === n.toLowerCase())
                let v: any = resolveBindParam(n.toLowerCase(), key ? row[key] : undefined, doc.fields)
                if (v === null || v === undefined || v === '') {
                  const hv = (svc.values as any)[n] ?? (svc.values as any)[n.toLowerCase()]
                  v = hv && typeof hv === 'object' && 'value' in hv ? (hv.label ?? hv.value) : hv
                }
                params[n] = v === '' ? null : (v ?? null)
              }
              const r0 = (await queryData(svc.appName, sf.sql.sql, params, undefined, fieldSqlRef(svc.schema?.name, sf)))?.data?.rows?.[0]
              if (r0) row[sf.name] = Object.values(r0)[0]
            } catch { /* leave empty — same as the grid when a SQL fails */ }
          }
          patched[ri] = row
        }
        svc.setGridRows(doc.tableName, patched)
      }
      if (res.issues.length || res.ignored.length) setImportReport({ added: built.length, issues: res.issues, ignored: res.ignored })
      else toast.success(`Imported ${built.length} row${built.length === 1 ? '' : 's'}`)
    } catch (e: any) {
      toast.error(`Import failed: ${e?.message ?? e}`)
    } finally {
      setImporting(false)
      if (importInputRef.current) importInputRef.current.value = ''
    }
  }

  // at: insert at that row position (row right-click → Insert Row Above / Below); omitted = append.
  // (also called as an onClick handler, so anything that is not a number means append)
  // popup: open the new row in the Row Entry popup (default: the DC's Row Entry mode; Tab out of the
  // last cell passes false — that keeps typing in the grid)
  const addRow = (at?: unknown, popup?: boolean) => {
    const insertAt = typeof at === 'number' && at >= 0 && at < rows.length ? at : -1
    const openPopup = popup ?? usePopup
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
    const initialised = applyRowExpressions(newRow, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, newRow) }, true, _getDCProxies(svc))
    // Apply autoSelect for grid fields that have exactly 1 option loaded
    for (const f of doc.fields) {
      if (!f.autoSelect) continue
      if (initialised[f.name] !== null && initialised[f.name] !== undefined && initialised[f.name] !== '') continue
      const opts: any[] = (svc as any).fieldOptions?.[f.name] ?? []
      if (opts.length === 1) initialised[f.name] = opts[0]
    }
    const newRowIdx = insertAt >= 0 ? insertAt : rows.length
    if (insertAt >= 0) {
      // rows below move down — their per-row readonly / user-modified state moves with them
      svc._shiftRowStateOnInsert(doc.name, doc.tableName, insertAt)
      svc.setGridRows(doc.tableName, [...rows.slice(0, insertAt), initialised, ...rows.slice(insertAt)])
    } else {
      svc.setGridRows(doc.tableName, [...rows, initialised])
    }
    setActiveRow(newRowIdx)   // auto-activate the new row
    setHiRow(newRowIdx)
    svc.setActiveRowIndex(doc.name, newRowIdx)
    ;(svc as any).triggerAutoOpen?.(doc.name, newRowIdx)
    // Scheme action: OnRowAdd — target is dc name
    svc.runSchemeActions(18, doc.name)
    // DC event: onRowAdd (advancedMode only — fireDCEvent checks internally)
    ;(svc as any).fireDCEvent?.(doc.name, 'onRowAdd')
    // Scheme action: OnRowChange — fires after add so actions can initialise the new row
    svc.runSchemeActions(17, doc.name, newRowIdx)
    // Apply Fill fields for the new row (modeOfEntry=Fill → fillSource→fillTarget column)
    // setGridRows above may have set expr fields (e.g. combo) — apply Fill now so
    // chkfild/test1 get their values without waiting for a user interaction.
    void (svc as any)._applyRowFillFields?.(doc.name, doc.tableName, newRowIdx)
    if (openPopup) { closeInlineDropdowns(); setRowFormErr({}); setRowForm({ ri: newRowIdx, isNew: true, snap: null, view: false }); return }
    // Scroll to bottom (new row visible) AND back to the left edge (first column,
    // e.g. LEDGER NAME) — without this, tabbing out of the last column of a wide
    // grid leaves the view scrolled right, so the new row appears to start at
    // whatever column was last visible instead of the first one. Also focus the
    // first focusable cell in the new row so the user can keep typing immediately.
    setTimeout(() => {
      const el = scrollRef.current
      const newTr = el?.querySelector<HTMLElement>(`tr[data-rowindex="${newRowIdx}"]`)
      if (el) {
        if (insertAt >= 0) newTr?.scrollIntoView({ block: 'nearest' })
        else el.scrollTop = el.scrollHeight
        el.scrollLeft = 0
      }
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
    const paramNames: string[] = (sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((m: string) => m.slice(1))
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
        console.log(`[resolveFillParams] key=${key} gDoc=${gDoc.name} tbl=${gDoc.tableName} rows=${gridRows.length}`, gridRows.map((r:any)=>r[key]))
        if (!gridRows.length) {
          // Grid exists but has no rows — param stays unresolved, fall through to header/appVars
          resolvedFromGrid = false
          break
        }
        // Extract each row's value for this field (unwrap option objects)
        const vals = gridRows.map((row: any) => {
          const v = row[key]
          if (v == null) return null
          const sf = gField?.sql?.sourceField?.toLowerCase() ?? ''
          const needsLabel = sf && sf !== key.toLowerCase()
          if (typeof v === 'object' && 'value' in v) {
            return needsLabel ? (v.label ?? v.value) : (v.value ?? v.label)
          }
          // Raw numeric FK — resolve label via fieldOptions when needed
          if (needsLabel && (typeof v === 'number' || (typeof v === 'string' && /^\d{8,}$/.test(String(v))))) {
            const opts: any[] = (svc as any).fieldOptions?.[key] ?? []
            const match = opts.find((o: any) => String(o.value) === String(v))
            if (match) return match.label ?? match.value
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
        const srcField = allFields.find((f: any) => f.name === key)
        // If field's sourceField differs from param key → SQL expects label (text), not FK id
        // e.g. locid field sourceField=LOCMASID, param :locid → label='HO - FABRIC GODOWN'
        // e.g. locmasid field sourceField=LOCMASID, param :locmasid → value=numeric FK
        const sfName = srcField?.sql?.sourceField?.toLowerCase() ?? ''
        params[key] = (sfName && sfName !== key.toLowerCase()) ? (raw.label ?? raw.value) : raw.value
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
    const _fills = [
      ...((svc.schema as any).fillData    ?? []),
      ...((svc.schema as any).dcFillData  ?? []),
      ...((svc.schema as any).dcfillData  ?? []),
    ] as any[]
    // Deduplicate by name
    const _seenH = new Set<string>()
    const fills = _fills.filter((f: any) => { if (_seenH.has(f.name)) return false; _seenH.add(f.name); return true })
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
      console.log('[fillHandler called]', doc.name, fillName, {confirm, hasExtras: !!extraParams})
      const fill = dcFills.find((f: any) => f.name === fillName)
      if (!fill) { console.warn('[fillData] fill not found:', fillName, 'available:', dcFills.map((f:any)=>f.name)); return }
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
      // Unwrap option objects from extraParams (dc row values may be {value, label} objects)
      const unwrapExtras = (ep: Record<string,any>) => Object.fromEntries(
        Object.entries(ep).map(([k,v]) => [k, (v && typeof v === 'object' && 'value' in v) ? (v.label ?? v.value) : v])
      )
      // If extraParams contains parent row data (from autoFill context), use it as parentRow
      const params = { ...resolveFillParams(fill, extraParams && Object.keys(extraParams).length ? extraParams : undefined), ...(extraParams ? unwrapExtras(extraParams) : {}) }
      const res = await fillQuery(fill.sql.sql, params)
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
            const sqlParams = (fSchema.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
            if (sqlParams.length > 0) continue  // skip param-dependent fields
            try {
              const res = await queryData(svc.appName, fSchema.sql.sql, {}, undefined, fieldSqlRef(svc.schema?.name, fSchema))
              const rows: any[] = res.data?.rows ?? []
              if (!rows.length) continue
              const cols = Object.keys(rows[0])
              const srcField = (fSchema.sql.sourceField ?? '').toLowerCase()
              const valueCol = cols.find((c: string) => c.toLowerCase() === srcField) ?? cols[0]
              const labelCol = optLabelCol(fSchema, cols, valueCol)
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
    // Unwrap option objects from _extraParams (dc row values may be {value,label} objects)
    const unwrapExtras = (ep: Record<string,any>) => Object.fromEntries(
      Object.entries(ep).map(([k,v]) => [k, (v && typeof v === 'object' && 'value' in v) ? (v.label ?? v.value) : v])
    )
    const rawExtras = fill._extraParams ?? {}
    const cleanExtras = Object.keys(rawExtras).length ? unwrapExtras(rawExtras) : {}
    const params = { ...resolveFillParams(fill), ...cleanExtras }
    console.log('[FillParams useEffect]', fill.name ?? fill.caption, params)
    queryData(svc.appName, fill.sql.sql, params)
      .then(res => {
        const rows = res.data?.rows ?? []
        // For 'append' mode, exclude rows already in the grid (by uniqueKey)
        if (fill.fillAction === 'append' && fill.uniqueKey) {
          const existing = (svc.values[doc.tableName] as any[]) ?? []
          const uk = fill.uniqueKey.trim()
          // Find tarField via dataMap (uk may map to a different grid field)
          const ukMapping = (fill.dataMap || []).find((m: any) => m.srcField?.toLowerCase() === uk.toLowerCase())
          const tarField = ukMapping?.tarField ?? uk
          // Collect existing grid values from tarField
          const usedKeys = new Set<string>()
          for (const r of existing) {
            const v = r[tarField] ?? r[tarField?.toUpperCase()]
            if (v === null || v === undefined || v === '') continue
            if (typeof v === 'object' && v !== null) {
              if (v.value !== undefined) usedKeys.add(String(v.value).toLowerCase())
              if (v.label !== undefined) usedKeys.add(String(v.label).toLowerCase())
            } else {
              usedKeys.add(String(v).toLowerCase())
            }
          }
          const filtered = rows.filter((r: any) => {
            const sv = String(r[uk] ?? r[uk.toUpperCase()] ?? '').trim().toLowerCase()
            return !sv || !usedKeys.has(sv)
          })
          setFillRows(filtered)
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
          const rfParamNames = (rfSql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1))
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
  const applyFillRowsInner = async (srcRows: any[], fill: any, existingRows: any[]) => {
    // A Select field's :param inside a fill: the new row → the fill source row (also via the
    // fill's column map, so a param filled LATER in the map is found too) → the form values
    const fillParamVal = (pName: string, newRow: any, srcRow: any, fl: any) => {
      const pLow = pName.toLowerCase()
      const isSet = (v: any) => !!v      // same as the old a || b || c chain: '' / 0 / null fall through
      for (const v of [newRow[pLow], newRow[pName]]) if (isSet(v)) return v
      const m = (fl?.dataMap ?? []).find((x: any) => String(x.tarField ?? '').toLowerCase() === pLow)
      if (m?.srcField) { const v = srcRow[m.srcField] ?? srcRow[String(m.srcField).toLowerCase()] ?? srcRow[String(m.srcField).toUpperCase()]; if (isSet(v)) return v }
      for (const v of [srcRow[pLow], srcRow[pName], srcRow[pName.toUpperCase()], (svc.values as any)[pLow], (svc.values as any)[pName]]) if (isSet(v)) return v
      return undefined
    }
    const fieldMap = Object.fromEntries(doc.fields.map((f: any) => [f.name, f]))
    const newRows = await Promise.all(srcRows.map(async (srcRow: any) => {
      // Start with default values + evaluated expressions (same as addRow)
      const newRow: any = { [`${doc.tableName}id`]: 0 }
      for (const f of doc.fields) newRow[f.name] = f.defaultValue ?? null
      // Apply row expressions for defaults (e.g. expr fields, computed defaults)
      const initialised = applyRowExpressions(newRow, doc.fields, { ...svc.values, ...svc.rowPositionVars(doc.name, newRow) }, true, _getDCProxies(svc), new Set(), rows.length)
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

        // Use defaultValue from dataMap when source is missing/empty
        const effectiveRaw = (rawSrc === undefined || rawSrc === null || rawSrc === '')
          ? (m.defaultValue?.trim() ? m.defaultValue : undefined)
          : rawSrc

        if (effectiveRaw === undefined) {
          continue
        }
        const fSchema = fieldMap[m.tarField]
        // fieldType from dataMap overrides field schema (allows type coercion)
        const resolvedFieldType = (m.fieldType && m.fieldType !== '') ? m.fieldType : fSchema?.fieldType

        // For plain Input/character fields (not isReference), unwrap any option object
        // that may have been created by resolveChainedSqlFields, storing just the primitive.
        const isPlainField = !fSchema?.isReference && fSchema?.modeOfEntry !== 'Select'
        const raw = (isPlainField && effectiveRaw && typeof effectiveRaw === 'object' && 'value' in effectiveRaw && !Array.isArray(effectiveRaw))
          ? (effectiveRaw as any).value ?? (effectiveRaw as any).label ?? effectiveRaw
          : effectiveRaw

        if (resolvedFieldType === 'numeric') {
          // Coerce to number, respect fieldDecimal
          const num = Number(raw)
          newRow[m.tarField] = isNaN(num) ? null : num
        } else if (resolvedFieldType === 'date' || resolvedFieldType === 'datetime') {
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
            const tarOpts: any[] = (svc as any).fieldOptions?.[m.tarField] ?? []
            const optMatch = tarOpts.find((o: any) => String(o.value) === String(fkFromSrc))
            if (optMatch) {
              // FK exists in options — use the matched option (correct label from options)
              newRow[m.tarField] = optMatch
            } else if (tarOpts.length > 0) {
              // FK not in options — try matching by label text instead
              const rawStr = String(raw ?? '').toLowerCase().trim()
              const labelMatch = tarOpts.find((o: any) =>
                String(o.label ?? '').toLowerCase() === rawStr
              )
              if (labelMatch) {
                newRow[m.tarField] = labelMatch
              } else {
                // Neither FK nor label found in options — store __invalid__ sentinel
                const rawLabel = String(raw ?? '')
                const tarCaption = fSchema?.caption || m.tarField
                newRow[m.tarField] = { __invalid__: true, value: null, label: rawLabel, _rawFill: rawLabel }
                setTimeout(() => toast.error(`Invalid selection for ${tarCaption}: '${rawLabel}' does not exist in ${tarCaption} list`), 100)
              }
            } else {
              // Options not loaded yet — store with FK id, resolveAndNotify will validate later
              newRow[m.tarField] = { value: fkFromSrc, label: String(raw ?? '') }
            }
          } else {
            const rawNum = Number(raw)
            const isNumericFk = !isNaN(rawNum) && rawNum > 0 &&
              String(raw).trim() !== '' && /^\d+$/.test(String(raw).trim())
            const opts: any[] = (svc as any).fieldOptions?.[m.tarField] ?? []

            const rawStr2 = String(raw ?? '').toLowerCase().trim()
            // dataFor='label' (default): match fill value against option labels
            if ((m.dataFor ?? 'label') === 'label' && rawStr2) {
              const labelMatch = opts.find((o: any) =>
                String(o.label ?? '').toLowerCase().trim() === rawStr2 ||
                Object.values(o).some((v: any) => String(v ?? '').toLowerCase().trim() === rawStr2)
              )
              if (labelMatch) {
                newRow[m.tarField] = labelMatch
              } else {
                // No label match — try on-demand load if field has sql params.
                // Whatever happens, never leave a bare label string in a Select: queue it for
                // the batch FK lookup below (by label, from the field's table). A bare string
                // showed "— Select —" in the active row and left Fill children (ioid) empty —
                // and it happened only sometimes, depending on whether params such as
                // :lotprepno / :lotctrl were already resolved when Fill ran.
                const needsFK = () => (raw === null || raw === undefined || String(raw).trim() === '')
                  ? null
                  : { __needsFK: true, label: String(raw), field: m.tarField, fSchema }
                const sqlParamsL = (fSchema?.sql?.sql ?? '').match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []
                if (sqlParamsL.length > 0 && fSchema?.sql?.sql) {
                  const bindPL: Record<string, any> = {}
                  let canLoadL = true
                  for (const sp of sqlParamsL) {
                    const pName = sp.slice(1)
                    const pLow  = pName.toLowerCase()
                    // Use || (not ??) so empty string "" falls through to srcRow/svc.values
                    // newRow fields have defaultValue="" which must not block srcRow lookup
                    const pVal  = fillParamVal(pName, newRow, srcRow, fill)
                    const pRaw  = resolveBindParam(pLow, pVal, doc.fields)
                    // If param not found, use 0 as fallback for numeric-style optional params
                    // (e.g. :recid in "active=true or recid>0" — 0 means show active-only)
                    // :param* = optional — an empty value is allowed (bound as null), the options still load
                    if ((pRaw === null || pRaw === undefined || pRaw === '') && optionalSqlParams(fSchema?.sql?.sql).has(pLow)) { bindPL[pName] = null; continue }
                    if (pRaw === null || pRaw === undefined || pRaw === '') {
                      const fldSchema = doc.fields.find((ff: any) => ff.name?.toLowerCase() === pLow)
                      const isNumericParam = !fldSchema || fldSchema.fieldType === 'numeric'
                      if (isNumericParam) { bindPL[pName] = 0; }
                      else { canLoadL = false; break }
                    } else {
                      bindPL[pName] = pRaw
                    }
                  }
                  if (canLoadL) {
                    try {
                      const optResL = await queryData(svc.appName, fSchema.sql.sql, bindPL, undefined, fieldSqlRef(svc.schema?.name, fSchema))
                      const optRowsL: any[] = optResL.data?.rows ?? []
                      const srcFL = fSchema.sql.sourceField
                      const lblColsL = (fSchema.sql.fields ?? []).filter((c: string) => c !== srcFL)
                      const loadedOptsL = optRowsL.map((r: any) => {
                        const getCol = (c: string) => r[c] ?? r[c?.toLowerCase()] ?? r[c?.toUpperCase()]
                        return {
                          value: getCol(srcFL),
                          label: lblColsL.length ? String(getCol(lblColsL[0]) ?? '') : String(getCol(srcFL) ?? ''),
                          ...Object.fromEntries(optRowsL.length > 0 ? Object.keys(optRowsL[0]).map(k => [k, getCol(k)]) : [])
                        }
                      })
                      const labelMatchL = loadedOptsL.find((o: any) =>
                        String(o.label ?? '').toLowerCase().trim() === rawStr2 ||
                        Object.values(o).some((v: any) => String(v ?? '').toLowerCase().trim() === rawStr2)
                      )
                      // Cache loaded options so SmartField active-row dropdown finds them
                      ;(svc as any).fieldOptions = { ...(svc as any).fieldOptions, [m.tarField]: loadedOptsL }
                      newRow[m.tarField] = labelMatchL ?? needsFK()
                    } catch (e) { newRow[m.tarField] = needsFK() }
                  } else { newRow[m.tarField] = needsFK() }
                } else { newRow[m.tarField] = needsFK() }
              }
            } else if (isNumericFk && (m.dataFor ?? 'label') === 'value') {
              // Strategy 2a: dataFor='value' — raw IS the FK id — look up label from cached options
              const matched = opts.find((o: any) => String(o.value) === String(rawNum))
              if (matched) {
                newRow[m.tarField] = matched
              } else {
                // Options not cached (param-dependent field like uom requires itemname).
                // Try to load options on-demand using already-resolved row params.
                const sqlParams = (fSchema?.sql?.sql ?? '').match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []
                const bindP: Record<string, any> = {}
                let canLoad = sqlParams.length > 0
                for (const sp of sqlParams) {
                  const pName = sp.slice(1)
                  const pLow  = pName.toLowerCase()
                  // Use || (not ??) so empty string "" falls through to srcRow/svc.values
                  const pVal  = fillParamVal(pName, newRow, srcRow, fill)
                  const pRaw  = resolveBindParam(pLow, pVal, doc.fields)
                  // :param* = optional — an empty value is allowed (bound as null), the options still load
                  if ((pRaw === null || pRaw === undefined || pRaw === '') && optionalSqlParams(fSchema?.sql?.sql).has(pLow)) { bindP[pName] = null; continue }
                  if (pRaw === null || pRaw === undefined || pRaw === '') {
                    const fldSchema = doc.fields.find((ff: any) => ff.name?.toLowerCase() === pLow)
                    const isNumericParam = !fldSchema || fldSchema.fieldType === 'numeric'
                    if (isNumericParam) { bindP[pName] = 0 }
                    else { canLoad = false; break }
                  } else {
                    bindP[pName] = pRaw
                  }
                }
                if (canLoad && fSchema?.sql?.sql) {
                  try {
                    const optRes = await queryData(svc.appName, fSchema.sql.sql, bindP, undefined, fieldSqlRef(svc.schema?.name, fSchema))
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
                  } catch (e) {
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
                const rawLabel = String(raw ?? '')
                newRow[m.tarField] = { __invalid__: true, value: null, label: rawLabel, _rawFill: rawLabel }
                const tarFieldSchema = fSchema
                const tarCaption = tarFieldSchema?.caption || m.tarField
                setTimeout(() => toast.error(`Invalid selection for ${tarCaption}: '${rawLabel}' does not exist in ${tarCaption} list`), 100)
              } else if (fSchema?.sql?.sql && opts.length === 0) {
                // Options cache empty (param-dependent field) — load on-demand by label
                // e.g. uom stores text "NOS" in purinddet, needs {value: UOMMASID, label: "NOS"}
                const sqlParams3 = (fSchema.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? [])
                const bindP3: Record<string, any> = {}
                let canLoad3 = true
                for (const sp of sqlParams3) {
                  const pName = sp.slice(1)
                  const pLow  = pName.toLowerCase()
                  // Use || (not ??) so empty string "" falls through to srcRow/svc.values
                  const pVal  = fillParamVal(pName, newRow, srcRow, fill)
                  // Use resolveBindParam: character fields get .label (display text like docid),
                  // numeric FK fields get .value. This fixes :iono → docid text for styleno SQL.
                  const pRaw  = resolveBindParam(pLow, pVal, doc.fields)
                  // :param* = optional — an empty value is allowed (bound as null), the options still load
                  if ((pRaw === null || pRaw === undefined || pRaw === '') && optionalSqlParams(fSchema?.sql?.sql).has(pLow)) { bindP3[pName] = null; continue }
                  if (pRaw === null || pRaw === undefined || pRaw === '') {
                    const fldSchema = doc.fields.find((ff: any) => ff.name?.toLowerCase() === pLow)
                    const isNumericParam = !fldSchema || fldSchema.fieldType === 'numeric'
                    if (isNumericParam) { bindP3[pName] = 0; }
                    else { canLoad3 = false; break }
                  } else {
                    bindP3[pName] = pRaw
                  }
                }
                if (canLoad3) {
                  try {
                    const optRes3 = await queryData(svc.appName, fSchema.sql.sql, bindP3, undefined, fieldSqlRef(svc.schema?.name, fSchema))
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
                  } catch (e) {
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

      // ── autoSelect Select fields NOT in the fill map, whose SQL depends on this row ──
      // (e.g. Stock Color ← :proname/:iono/:fabname/:colour/:reqno*): run the SQL with this
      // row's values; exactly one option → pick it. The active-row dropdown only did this
      // for the one row it shows (and the field may be read-only, so nobody can pick it).
      for (const f of doc.fields as any[]) {
        if (!f.autoSelect || f.modeOfEntry !== 'Select' || !f.sql?.sql?.trim()) continue
        const cur = newRow[f.name]
        if (cur !== null && cur !== undefined && cur !== '') continue
        const names = [...new Set<string>((f.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((x: string) => x.slice(1)))]
        if (!names.length) continue
        const opt = optionalSqlParams(f.sql.sql)
        const bind: Record<string, any> = {}
        let ok = true
        for (const pName of names) {
          const pLow = pName.toLowerCase()
          const pRaw = resolveBindParam(pLow, fillParamVal(pName, newRow, srcRow, fill), doc.fields)
          if (pRaw === null || pRaw === undefined || pRaw === '') {
            if (opt.has(pLow)) { bind[pName] = null; continue }
            const fs2 = doc.fields.find((ff: any) => ff.name?.toLowerCase() === pLow)
            if (!fs2 || fs2.fieldType === 'numeric') { bind[pName] = 0; continue }
            ok = false; break
          }
          bind[pName] = pRaw
        }
        if (!ok) continue
        try {
          const oRows: any[] = (await queryData(svc.appName, f.sql.sql, bind, undefined, fieldSqlRef(svc.schema?.name, f)))?.data?.rows ?? []
          if (oRows.length !== 1) continue
          const r0 = oRows[0]
          const getCol = (c: string) => r0[c] ?? r0[c?.toLowerCase()] ?? r0[c?.toUpperCase()]
          const srcF = f.sql.sourceField || Object.keys(r0)[0]
          const lbl = (f.sql.fields ?? []).filter((c: string) => String(c).toLowerCase() !== String(srcF).toLowerCase())
          newRow[f.name] = { value: getCol(srcF), label: String(getCol(lbl[0] ?? Object.keys(r0)[1] ?? srcF) ?? ''), ...Object.fromEntries(Object.keys(r0).map(k => [k, r0[k]])) }
        } catch { /* leave it empty */ }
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
        // Table: field-level sourceTable, else sql.sourceTable (where the designer stores it),
        // else the first table after FROM in the field's SQL. (fprmd iono / fabname have only
        // sql.sourceTable → before, refTable was '' → no lookup → the row kept a plain label,
        // the active-row select showed "— Select —" and Fill children (ioid, fabid) stayed empty.)
        const fromTbl  = /\bfrom\s+([\w.]+)/i.exec(rfs.sql?.sql ?? '')?.[1] ?? ''
        const refTable = rfs.sourceTable || rfs.sql?.sourceTable || fromTbl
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

    // ── Fill children again, now that every Select has its FK ─────────────────
    // (inside the per-row pass above, a Select still waiting for batch FK resolution
    //  had no value yet, so e.g. fabid / ioid were never filled.)
    const fillKids = (doc.fields as any[]).filter(f => f.modeOfEntry === 'Fill' && f.fillSource && f.fillTarget)
    const mappedTargets = new Set((fill.dataMap ?? []).map((m: any) => m.tarField))
    if (fillKids.length) {
      for (const row of resolvedRows) {
        for (const fc of fillKids) {
          if (mappedTargets.has(fc.name)) continue                 // explicit fill value wins
          const cur = row[fc.name]
          if (cur !== null && cur !== undefined && cur !== '' && cur !== 0 && cur !== '0') continue
          const srcVal = row[fc.fillSource]
          if (!srcVal || typeof srcVal !== 'object' || !('value' in srcVal)) continue
          const tgt = String(fc.fillTarget)
          const ci = (o: any) => o && (o[tgt] ?? o[tgt.toUpperCase()] ?? o[tgt.toLowerCase()] ??
            Object.entries(o).find(([k]) => k.toUpperCase() === tgt.toUpperCase())?.[1])
          let v = ci(srcVal)
          if (v === undefined || v === null) {
            const srcSchema = fieldMap[fc.fillSource]
            const srcKey = String(srcSchema?.sql?.sourceField ?? '').toUpperCase()
            if (srcKey && srcKey === tgt.toUpperCase()) v = srcVal.value     // fabid = fabname's FABRICMASTERID
          }
          if (v === undefined || v === null) {
            const opt = ((svc as any).fieldOptions?.[fc.fillSource] ?? []).find((o: any) => String(o?.value) === String(srcVal.value))
            v = ci(opt)
          }
          if (v !== undefined && v !== null) row[fc.name] = v
        }
      }
    }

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
        // Row = what setGridRows produced (expression fields such as cproname = proname are
        // evaluated there, AFTER the fill values were applied) + the fill rows for anything
        // still empty. Using `merged` alone sent the pre-fill expression results (0) as
        // params — e.g. ftran poqty got :cproname = 0, :cfabname = 0 … and returned nothing.
        const settled: any[] = (svc.values[doc.tableName] as any[]) ?? []
        const isEmptyV = (v: any) => v === null || v === undefined || v === ''
        for (let ri = 0; ri < merged.length; ri++) {
          const latestRow = settled[ri] ?? {}
          const row: any = { ...merged[ri] }
          for (const [k, v] of Object.entries(latestRow)) if (!isEmptyV(v)) row[k] = v
          for (const sf of sqlExprFieldsFill) {
            try {
              const sqlParams = (sf.sql.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) ?? []).map((p: string) => p.slice(1).toLowerCase())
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
                // Fall back to cross-DC lookup (e.g. :fcombo lives in dc2, used in dc4 SQL)
                if (v === null || v === undefined || v === '') {
                  v = resolveCrossDCParam(p, svc)
                }
                let bound = resolveBindParam(p, v, doc.fields)
                const pSchema = doc.fields.find((ff: any) => ff.name?.toLowerCase() === p)
                if (bound === 0 && pSchema && (pSchema.fieldType ?? 'character') === 'character') bound = null
                bindParams[p] = bound
              }
              const optP = optionalSqlParams(sf.sql.sql)   // :param* — empty allowed (null)
              for (const k of Object.keys(bindParams)) if (optP.has(k) && (bindParams[k] === undefined || bindParams[k] === '')) bindParams[k] = null
              const hasMissing = Object.entries(bindParams).some(([k, v]) => !optP.has(k) && (v === null || v === undefined || v === ''))
              if (hasMissing) { continue }
              const res = await queryData(svc.appName, sf.sql.sql, bindParams, undefined, fieldSqlRef(svc.schema?.name, sf))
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
            const latestR = (svc.values[doc.tableName] as any[] ?? [])[ri] ?? {}
            const rowBase = { ...row, ...Object.fromEntries(Object.entries(latestR).filter(([, v]) => v !== null && v !== undefined && v !== '')), ...(patchAll[ri] ?? {}) }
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
          ;(svc as any)._trackFieldEvent?.(svc.runSchemeActions(18, doc.name, rowIdx))  // OnRowAdd (per row) — tracked so the Fill overlay waits for it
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
          ;(svc as any)._trackFieldEvent?.(svc.runSchemeActions(17, doc.name, rowIdx))  // OnRowChange (per row) — tracked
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

    // Signal that fill is complete — useEffect will reset scroll to start
    setFillSignal(s => s + 1)
  }
  // Fill with the "Loading…" overlay: shown first (one paint), then the rows are built
  const applyFillRows = async (srcRows: any[], fill: any, existingRows: any[]) => {
    setFillBusy(srcRows.length ? `Filling ${srcRows.length} row${srcRows.length === 1 ? '' : 's'}…` : 'Loading…')
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))
    try {
      const res = await applyFillRowsInner(srcRows, fill, existingRows)
      // Per-row OnRowAdd / OnRowChange / field events keep running after the rows are
      // in (rate lookups etc.); keep the overlay until they settle (max 2 min).
      if ((svc as any).flushFieldEvents) {
        setFillBusy('Updating rows…')
        await Promise.race([(svc as any).flushFieldEvents(10), new Promise(r => setTimeout(r, 120_000))])
      }
      return res
    }
    finally { setFillBusy(null) }
  }
  // The fill's SQL with the overlay on (applyFillRows takes it over; cleared on an error)
  const fillQuery = async (sql: string, params: any) => {
    setFillBusy('Loading…')
    try { return await queryData(svc.appName, sql, params) }
    catch (e) { setFillBusy(null); throw e }
  }

  // ── Scope for a per-row expression (Row Delete Validation, rowControl) ─────
  // These expressions are written about the row the user is pointing at, so the
  // row's OWN columns have to be readable under their bare names — "appr", not
  // "row.appr" — and they shadow a header field that happens to share a name.
  //
  // Values are unwrapped the same way grid event scopes unwrap them:
  //   • a reference field {value, label} reads as its label ("_name" keeps the id)
  //   • a boolean stored the Oracle way ('T' / 'F' / 'Y' / 'N') reads as a real
  //     JS boolean, so "appr == false" behaves the way the designer wrote it.
  //     Without this an unapproved row holds the string 'F', and 'F' == false
  //     is false in JS, so the test silently never fires.
  const exprValue = (v: any): any => {
    if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
      return (v as any).label ?? (v as any).value ?? v
    if (v === 'T' || v === 't' || v === 'Y' || v === 'y' || v === 'true')  return true
    if (v === 'F' || v === 'f' || v === 'N' || v === 'n' || v === 'false') return false
    return v
  }
  const buildRowExprScope = (rowData: any, rowIdx?: number): Record<string, any> => {
    const scope: Record<string, any> = { ...FS_EXPR_BUILTINS, ...svc.values }
    for (const [k, v] of Object.entries(rowData ?? {})) {
      scope[k] = exprValue(v)
      // The row's keys arrive in whatever case the server sent. The designer
      // writes the field name as the schema spells it, so expose a lower-case
      // alias too rather than let a stray capital make the name unresolvable.
      const lc = k.toLowerCase()
      if (!(lc in scope)) scope[lc] = scope[k]
      if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v)
        scope[`_${k}`] = (v as any).value
    }
    // Platform row variables (rowNo, rowCount, …) are applied last so a column
    // cannot accidentally shadow them — this matches every other grid scope.
    Object.assign(scope, svc.rowPositionVars(doc.name, rowData))
    scope.row = rowData
    // Position of the row, for expressions written about the row number itself
    // (rowno 1-based as the S NO column shows it, rowindex 0-based), plus the
    // row count, e.g. "rowno == 1 or rowno == rowcount ? false : true".
    if (rowIdx !== undefined && rowIdx !== null) {
      scope.rowno = rowIdx + 1
      scope.rowindex = rowIdx
    }
    scope.rowcount = rows.length
    return scope
  }

  const deleteRow = (idx: number) => {
    // ── Row Delete Validation (deleteControl) ─────────────────────────────────
    if (doc.deleteControl && String(doc.deleteControl).trim()) {
      const expr = String(doc.deleteControl)
      const rowData = rows[idx] ?? {}
      const scope = buildRowExprScope(rowData, idx)

      // Every name the expression mentions, with what it resolved to. evalExpr
      // swallows its own errors and returns undefined, so without this a typo
      // or a missing column looks exactly like "this row cannot be deleted".
      const used = Array.from(new Set(expr.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []))
        .filter(k => !['true', 'false', 'null', 'undefined', 'typeof', 'in'].includes(k))
      const missing = used.filter(k => !(k in scope))
      const seen = Object.fromEntries(used.map(k => [k, k in scope ? scope[k] : '<not in scope>']))

      const allow = fsEvalExpr(expr, scope)
      console.info(`[deleteControl] ${doc.name} row ${idx + 1}: "${expr}" → ${JSON.stringify(allow)}`, seen)

      if (missing.length) {
        // A name the expression cannot see would block every row for ever, which
        // reads as a broken delete button rather than as a validation. Say which
        // name it is and let the delete through.
        console.warn(
          `[deleteControl] ${doc.name}: ${missing.map(m => `"${m}"`).join(', ')} ` +
          `not found — available row columns: ${Object.keys(rowData).join(', ') || '(none)'}`,
        )
      } else if (!allow) {
        toast.error('This row cannot be deleted.')
        return
      }
    }
    // Capture the deleted row data BEFORE removing it
    const deletedRow = rows[idx] ? { ...rows[idx] } : undefined

    // Remove the row first so dc2.values shows the correct post-delete count
    // inside OnRowDelete scripts — previously runSchemeActions fired before
    // setGridRows, so scripts always saw the pre-delete row count.
    const newRows = rows.filter((_, i) => i !== idx)
    svc._shiftRowStateOnDelete(doc.name, doc.tableName, idx)   // per-row readonly / user-modified follow the rows
    svc.setGridRows(doc.tableName, newRows)
    setActiveRow(prev => prev === idx ? null : prev !== null && prev > idx ? prev - 1 : prev)
    setHiRow(prev => prev === idx ? null : prev !== null && prev > idx ? prev - 1 : prev)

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

  // ── Row Entry popup ────────────────────────────────────────────────────────
  // The popup shows the same SmartField editors the active grid row uses, bound to the same
  // setCell / setProgrammaticCell — so expressions, Fill, dependent options, SQL fields and
  // field / row actions behave exactly as in the grid.
  const openRowForm = (ri: number) => {
    if (!rows[ri]) return
    closeInlineDropdowns()
    const view = rowLocked(ri)
    // a read-only row never becomes the active row (same as clicking it) — it is only highlighted
    if (!view) { setActiveRow(ri); svc.setActiveRowIndex(doc.name, ri) }
    setHiRow(ri)
    setRowFormErr({})
    setRowForm({ ri, isNew: false, snap: view ? null : { ...rows[ri] }, view })
  }
  /** Required fields of the popup row (Allow Empty off) — returns the errors, empty = OK */
  const rowFormErrors = (ri: number): Record<string, string> => {
    const row = (svc.values[doc.tableName] as any[] ?? [])[ri] ?? {}
    const errs: Record<string, string> = {}
    for (const f of visibleFields) {
      if ((f as any).allowEmpty === false && isEmptyRowValue(row[f.name])) errs[f.name] = `${String(f.caption || f.name).replace(/~/g, ' ')} is required`
    }
    return errs
  }
  /** Cancel on a NEW row: it never existed — removed without Delete Control or OnRowDelete */
  const discardRow = (ri: number) => {
    const cur: any[] = svc.values[doc.tableName] ?? []
    const gone = cur[ri]
    svc._shiftRowStateOnDelete(doc.name, doc.tableName, ri)
    svc.setGridRows(doc.tableName, cur.filter((_, i) => i !== ri))
    setActiveRow(prev => prev === ri ? null : prev !== null && prev > ri ? prev - 1 : prev)
    setHiRow(prev => prev === ri ? null : prev !== null && prev > ri ? prev - 1 : prev)
    // pop-grid rows the user may have added for it
    if (gone) for (const pf of doc.fields.filter((f: any) => f.popDCName)) {
      const popDoc = svc.schema?.documents?.find((d: any) => d.name === (pf as any).popDCName)
      const key = gone[`subkey${doc.name}`]
      if (!popDoc || key == null) continue
      const pr: any[] = svc.values[(popDoc as any).tableName] ?? []
      const kept = pr.filter((r: any) => r[`subno${(popDoc as any).name}`] !== key)
      if (kept.length !== pr.length) svc.setGridRows((popDoc as any).tableName, kept)
    }
  }
  const cancelRowForm = () => {
    if (!rowForm) return
    const { ri, isNew, snap } = rowForm
    setRowForm(null); setRowFormErr({})
    if (isNew) { discardRow(ri); return }
    if (snap) {
      // put the row back as it was before the popup opened
      const cur: any[] = svc.values[doc.tableName] ?? []
      if (cur[ri]) svc.setGridRows(doc.tableName, cur.map((r, i) => i === ri ? snap : r))
    }
  }
  const okRowForm = (thenAdd = false) => {
    if (!rowForm) return
    ;(document.activeElement as HTMLElement | null)?.blur()   // a cell's pending commit goes in first
    setTimeout(() => {
      const errs = rowFormErrors(rowForm.ri)
      if (Object.keys(errs).length) { setRowFormErr(errs); toast.error(Object.values(errs)[0]); return }
      setRowForm(null); setRowFormErr({})
      svc.runSchemeActions(17, doc.name, rowForm.ri)      // OnRowChange — the row is complete
      if (thenAdd) setTimeout(() => addRow(undefined, true), 0)
    }, 120)
  }
  /** a row the popup may not edit: grid disabled, row.readonly from a script, Row Control false */
  const rowLocked = (ri: number): boolean => {
    const row = rows[ri]
    if (!row) return true
    if (isDisabled || svc.rowOverrides?.[doc.name]?.[ri]?.readonly) return true
    if (!doc.rowControl || !String(doc.rowControl).trim()) return false
    try { return !fsEvalExpr(doc.rowControl, buildRowExprScope(row, ri)) } catch { return false }
  }
  /** the row up (-1) / down (+1) from the popup's row, or null — a read-only row opens read-only */
  const rowFormStep = (dir: 1 | -1): number | null => {
    if (!rowForm) return null
    const i = rowForm.ri + dir
    return i >= 0 && i < rows.length ? i : null
  }
  /** Previous / Next: the current row is checked and completed like OK, then the other row opens.
   *  Next on the last row adds a new row when the grid allows new rows. */
  const goRowForm = (dir: 1 | -1) => {
    if (!rowForm) return
    const cur = rowForm.ri
    const target = rowFormStep(dir)
    // a read-only row was only viewed: nothing to check or complete
    if (rowForm.view) { if (target !== null) openRowForm(target); return }
    ;(document.activeElement as HTMLElement | null)?.blur()   // a cell's pending commit goes in first
    setTimeout(() => {
      const errs = rowFormErrors(cur)
      if (Object.keys(errs).length) { setRowFormErr(errs); toast.error(Object.values(errs)[0]); return }
      svc.runSchemeActions(17, doc.name, cur)              // OnRowChange — the row is complete
      if (target !== null) openRowForm(target)
      else if (dir === 1 && doc.allowNewRow && !isDisabled) { setRowForm(null); setRowFormErr({}); setTimeout(() => addRow(undefined, true), 0) }
    }, 120)
  }

  // height = used as maxHeight on scroll area (caps table body scroll)
  // If designer set a height > 50, use it; else use 240 as fallback cap
 

  return (
    <>
    {/* flex:1 + minHeight:0 → fills whatever height DataContainerLayout wrapper gives us.
        Without flex:1 the wrapper shrinks to content and scroll area never activates.
        Without minHeight:0 flex children won't shrink below their content size. */}
    <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden',
      flex: 1, minHeight: 0,
      // professional card, same as the header panels (spacing comes from the page gap)
      border: '1px solid var(--pf-card-border, #e2e8f0)', background: '#fff',
      borderRadius: 8, margin: 0, boxShadow: '0 1px 2px rgba(15, 23, 42, .04)',
      // Note: doc.styles (width, minHeight etc.) are applied by DataContainerLayout wrapper.
      // Only apply non-layout styles here to avoid double-applying width/height.
      ...Object.fromEntries(Object.entries(resolveStyleTokens(doc.styles, primary)).filter(([k]) =>
        !['width','height','minWidth','minHeight','maxWidth','maxHeight','flex','flexBasis','margin','padding'].includes(k)
      )),
      ...style }}>

      {/* Grid header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '9px 14px',
        // customTheme: same light theme shade as the header panels; rows stay white
        background: customTheme && /^#[0-9a-f]{6}$/i.test(primary) ? `${primary}0d` : '#fff',
        borderBottom: '1px solid #e2e8f0',
      }}>
        <span style={{ fontSize: 12, fontWeight: 600,
          color: '#1e293b',
          textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          {doc.showTitle && (doc as any).captionIcon && (
            <span style={{ color: primary, marginRight: 6, textTransform: 'none' }}>{(doc as any).captionIcon}</span>
          )}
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
          <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 400,
            color: customTheme ? readableThemeText(primary) : '#6b7280',   // readable on any theme
            fontFamily: 'var(--mono)' }}>{rows.length} rows</span>
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {/* FillGrid dropdown — fillData / dcFillData entries targeting this DC */}
          {/* Hidden when readonly (isDisabled) — data-load fills are not user actions */}
          {!isDisabled && (() => {
            const _allFills = [
              ...((svc.schema as any).fillData    ?? []),
              ...((svc.schema as any).dcFillData  ?? []),
              ...((svc.schema as any).dcfillData  ?? []),
            ].filter((f: any) => f.tarDCName === doc.name && !f.hidden)
            // Deduplicate by name
            const _seen = new Set<string>()
            const fills = _allFills.filter((f: any) => { if (_seen.has(f.name)) return false; _seen.add(f.name); return true })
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
                      const _fillParams = resolveFillParams(fill)
                      console.log('[FillParams]', fill.name ?? fill.caption, _fillParams)
                      const res = await fillQuery(fill.sql.sql, _fillParams)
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
                      const _fillParams2 = resolveFillParams(fill)
                      console.log('[FillParams mSelect]', fill.name ?? fill.caption, _fillParams2)
                      const res = await queryData(svc.appName, fill.sql.sql, _fillParams2)
                      setFillRows(res.data?.rows ?? [])
                    } catch { setFillRows([]) }
                    finally { setFillLoading(false) }
                  }
                }}
              />
            )
          })()}
          {(doc as any).allowExport && (
            <button onClick={exportRows} title="Export these rows to Excel"
              style={{ padding: '4px 10px', borderRadius: 5, border: `1px solid ${primary}`, background: '#fff', color: primary,
                fontSize: 11, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>
              ⤓ Export
            </button>
          )}
          {(doc as any).allowImport && !isDisabled && (
            <>
              <input ref={importInputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }}
                onChange={e => { const f = e.target.files?.[0]; if (f) void importFile(f) }} />
              <button onClick={() => importInputRef.current?.click()} disabled={importing}
                title={`Import rows from Excel / CSV (${(doc as any).importMode === 'replace' ? 'replaces the existing rows' : 'added after the existing rows'}) — first row = column captions`}
                style={{ padding: '4px 10px', borderRadius: 5, border: `1px solid ${primary}`, background: '#fff', color: primary,
                  fontSize: 11, fontWeight: 700, cursor: importing ? 'wait' : 'pointer', fontFamily: 'var(--font)', opacity: importing ? 0.6 : 1 }}>
                {importing ? 'Importing…' : '⤒ Import'}
              </button>
            </>
          )}
          {importReport && (
            <div onMouseDown={e => { if (e.target === e.currentTarget) setImportReport(null) }}
              style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div role="dialog" style={{ background: '#fff', borderRadius: 10, width: 'min(560px, 94vw)', maxHeight: '75vh', display: 'flex', flexDirection: 'column', boxShadow: '0 18px 50px rgba(0,0,0,.3)', color: '#111827', fontFamily: 'var(--font)' }}>
                <div style={{ padding: '12px 16px', borderBottom: '1px solid #e5e7eb', fontWeight: 700 }}>
                  ✓ Imported {importReport.added} row{importReport.added === 1 ? '' : 's'} into {doc.caption || doc.name}
                </div>
                <div style={{ padding: '10px 16px', overflow: 'auto', fontSize: 12, lineHeight: 1.6 }}>
                  {importReport.ignored.length > 0 && (
                    <div style={{ marginBottom: 8 }}><b>Columns not imported</b>: {importReport.ignored.join(', ')}</div>
                  )}
                  {importReport.issues.length > 0 && (<>
                    <div style={{ fontWeight: 700, color: '#b45309' }}>{importReport.issues.length} value{importReport.issues.length === 1 ? '' : 's'} left empty — please check:</div>
                    {importReport.issues.slice(0, 100).map((it, i) => (
                      <div key={i}>Row {it.row} · <b>{it.column}</b>: {it.message}</div>
                    ))}
                    {importReport.issues.length > 100 && <div>… and {importReport.issues.length - 100} more</div>}
                  </>)}
                </div>
                <div style={{ padding: '10px 16px', borderTop: '1px solid #e5e7eb', textAlign: 'right' }}>
                  <button onClick={() => setImportReport(null)} autoFocus
                    style={{ padding: '6px 16px', borderRadius: 6, border: 'none', background: primary, color: '#fff', fontWeight: 600, cursor: 'pointer' }}>OK</button>
                </div>
              </div>
            </div>
          )}
          {!isDisabled && doc.allowNewRow && (
            <button
              onClick={addRow}
              style={{ padding: '4px 12px', borderRadius: 5, fontSize: 11, fontWeight: 700,
                cursor: 'pointer', fontFamily: 'var(--font)',
                background: primary,
                color: textOnTheme(primary),   // dark on light themes, white on deep ones
                border: 'none',
              }}>
              + Add Row
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      {/* When doc.height is set by designer → maxHeight caps scroll to that height.
          When no height set → maxHeight:undefined → flex:1 fills the parent container.
          Either way flex:1 + minHeight:0 allows the div to shrink/grow correctly. */}
      <div ref={scrollRef} className="css-grid-scroll" onKeyDownCapture={onGridKeyDown} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto', maxHeight: doc.height && doc.height > 50 ? doc.height : undefined }}>
        <table style={{
          width: hasFrozenCols ? 'max-content' : `${doc.tableWidth ?? 100}%`,
          // border-collapse:separate is required for position:sticky on td to work
          // Also needed for customTheme th border-radius to render
          borderCollapse: (hasFrozenCols || customTheme) ? 'separate' : 'collapse',
          borderSpacing: (hasFrozenCols || customTheme) ? 0 : undefined,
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
          <thead>
            <tr style={{ borderBottom: '2px solid rgba(255,255,255,0.5)' }}>
              <th onContextMenu={e => { e.preventDefault(); setColMenu({ x: e.clientX, y: e.clientY, field: null }) }}
                title="Right-click: freeze columns"
                style={{ ...makeTh(primary), width: 48, minWidth: 48, textAlign: 'center',
                position: 'sticky', top: 0, left: 0, zIndex: 3,
                ...(customTheme ? { borderTopLeftRadius: 7 } : {}),
              }}>S No</th>
              {visibleFields.map((f, fi) => {
                const w = getColWidth(f)
                const freezeLeft = getFreezeLeft(f)
                const isFrozen = freezeLeft !== undefined
                // Last visible column (when no del-row col) gets top-right radius
                const isLast = fi === visibleFields.length - 1 && (isDisabled || !doc.allowDelRow)
                return (
                  <th key={f.name}
                    onContextMenu={e => { e.preventDefault(); setColMenu({ x: e.clientX, y: e.clientY, field: f.name }) }}
                    style={{
                    ...makeTh(primary),
                    width: w,
                    minWidth: w,
                    maxWidth: hasFrozenCols ? w : undefined,
                    textAlign: 'center',
                    position: 'sticky',
                    top: 0,
                    zIndex: isFrozen ? 3 : 2,
                    boxShadow: isFrozen ? '2px 0 4px rgba(0,0,0,0.2)' : undefined,
                    borderRight: 'none',
                    ...(isFrozen ? { left: freezeLeft } : {}),
                    ...(customTheme && isLast ? { borderTopRightRadius: 7 } : {}),
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                      userSelect: 'none' }}>
                      <span style={{ whiteSpace: 'pre-line', textAlign: 'center' }}>
                        {resolveGridCaption((ctx?.fieldOverrides?.[f.name]?.caption ?? f.caption ?? f.name) || '').replace(/~/g, '\n')}
                      </span>
                      {!f.allowEmpty && <span style={{ color: '#fde68a', marginLeft: 2 }}>*</span>}
                    </div>
                    {/* Resize handle */}
                    <ResizeHandle onResizeStart={(clientX) => onResizeStart(f.name, clientX, w)} />
                  </th>
                )
              })}
              {!isDisabled && doc.allowDelRow && (
                <th style={{ ...makeTh(primary), width: 36, minWidth: 36, textAlign: 'center',
                  position: 'sticky', top: 0, zIndex: 2,
                  ...(customTheme ? { borderTopRightRadius: 7 } : {}),
                }} />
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
              // A background set by a script (row.setStyle / row.style) is on the <tr>, but the
              // sticky S NO cell and the frozen columns paint their own background on top of it —
              // give those cells the same colour so the whole row changes, not just the middle.
              const rowBg: string | undefined = (rowStyle as any).background ?? (rowStyle as any).backgroundColor
              const isHi = hiRow === ri   // the clicked row — highlighted (a row colour rule still wins)
              // ── rowControl: per-row readonly via JS expression ────────────────
              const rowCtrlReadonly = (() => {
                if (!doc.rowControl || !String(doc.rowControl).trim()) return false
                try {
                  // same scope as Row Delete Validation — the row's own columns
                  // are readable by name, booleans as real booleans
                  return !fsEvalExpr(doc.rowControl, buildRowExprScope(row, ri))
                } catch { return false }
              })()
              const rowReadonly = isDisabled || (rowOverride?.readonly ?? false) || rowCtrlReadonly

              // Check if any field in this row has a duplicate-validation error
              const tblNameForErr = doc.tableName || doc.name
              const hasDupError = (svc as any).fieldValidationErrors &&
                Object.keys((svc as any).fieldValidationErrors).some(k =>
                  k.startsWith(`${tblNameForErr}:${ri}:`) &&
                  ((svc as any).fieldValidationErrors[k] as string)?.includes('Duplicate')
                )

              return (
              <React.Fragment key={ri}>
              <tr
                data-rowindex={ri}
                className={isHi ? 'css-grid-hirow' : undefined}
                onClick={e => {
                  setHiRow(ri); if (!rowReadonly) { if (aRow !== ri) (svc as any).triggerAutoOpen?.(doc.name, ri); setActiveRow(ri); svc.setActiveRowIndex(doc.name, ri) }
                  // mobile view: a tap opens the row in the Row Entry popup (read-only row → read-only view)
                  if (mobileView && !(e.target as HTMLElement).closest?.('button, a, input, select, textarea')) openRowForm(ri)
                }}
                onDoubleClick={() => { if (usePopup) openRowForm(ri) }}   // a read-only row opens read-only
                onContextMenu={e => {
                  // nothing this grid allows → keep the browser's own menu (copy / paste in a cell)
                  // (a read-only grid with Row Entry popup still gets the menu, for View Row)
                  if ((isDisabled && !usePopup) || (!doc.allowNewRow && !doc.allowDelRow && !usePopup)) return
                  e.preventDefault()
                  setColMenu(null)
                  setRowMenu({ x: e.clientX, y: e.clientY, ri, ro: rowReadonly })
                }}
                onKeyDownCapture={e => {
                  // ── Arrow keys in the active row (like Excel) ──
                  // ←/→ previous / next cell (in a text box only from its first / last character; a date box
                  // keeps them for its day / month / year parts); ↑/↓ the same column in the row above / below.
                  // An open dropdown list keeps its arrows. Capture phase: runs before a closed dropdown opens on ↓.
                  const k = e.key
                  if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'ArrowUp' && k !== 'ArrowDown') return
                  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || rowReadonly || aRow !== ri) return
                  const tr = e.currentTarget as HTMLElement
                  const t = e.target as HTMLElement
                  const td = t.closest?.('td[data-field]') as HTMLElement | null
                  if (!td || td.parentElement !== tr) return          // a dropdown list / popup rendered elsewhere
                  if (t.tagName === 'TEXTAREA' || t.getAttribute('aria-expanded') === 'true' || t.closest('[role="listbox"]')) return
                  const horiz = k === 'ArrowLeft' || k === 'ArrowRight'
                  if (t.tagName === 'INPUT') {
                    const inp = t as HTMLInputElement
                    if (horiz && inp.type === 'date') return
                    if (horiz && ['text', 'search', 'email', 'tel', 'url', 'password', ''].includes(inp.type)) {
                      const len = inp.value.length, s = inp.selectionStart ?? 0, en = inp.selectionEnd ?? 0
                      if (k === 'ArrowLeft' && (s !== 0 || en !== 0)) return
                      if (k === 'ArrowRight' && (s !== len || en !== len)) return
                    }
                  }
                  const SEL = 'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.grid-del-btn)'
                  if (horiz) {
                    const cells = Array.from(tr.querySelectorAll<HTMLElement>(SEL))
                    const i = cells.findIndex(c => c === t || c.contains(t))
                    const to = cells[k === 'ArrowLeft' ? i - 1 : i + 1]
                    e.preventDefault(); e.stopPropagation()
                    if (i >= 0 && to) { to.focus(); requestAnimationFrame(() => to.closest('td')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })) }
                    return
                  }
                  const ni = k === 'ArrowUp' ? ri - 1 : ri + 1
                  e.preventDefault(); e.stopPropagation()
                  if (ni < 0 || ni >= rows.length) return
                  const fieldName = td.getAttribute('data-field')
                  setActiveRow(ni)
                  svc.setActiveRowIndex(doc.name, ni)
                  // the row renders its editors once it is active → focus the same column then
                  requestAnimationFrame(() => requestAnimationFrame(() => {
                    const container = scrollRef.current
                    if (!container) return
                    const nextTr = Array.from(container.querySelectorAll('tr[data-rowindex]'))
                      .find(r => r.getAttribute('data-rowindex') === String(ni)) as HTMLElement | undefined
                    if (!nextTr) return
                    const cell = Array.from(nextTr.querySelectorAll<HTMLElement>('td[data-field]')).find(c => c.getAttribute('data-field') === fieldName)
                    const to = cell?.querySelector<HTMLElement>(SEL) ?? nextTr.querySelector<HTMLElement>(SEL)
                    to?.focus()
                    ;(to?.closest('td') ?? nextTr).scrollIntoView({ block: 'nearest', inline: 'nearest' })
                  }))
                }}
                onKeyDown={e => {
                  // Tab out of the last editable cell of the active row
                  // → move to next row, or add new row if allowNewRow=true
                  if (e.shiftKey || rowReadonly || aRow !== ri) return
                  if (e.key === 'Tab') {
                    // After Tab: scroll the newly focused cell into view inside the grid container
                    const scrollToFocused = () => {
                      const focused = document.activeElement as HTMLElement
                      const container = scrollRef.current
                      if (!focused || !container) return
                      if (!container.contains(focused)) return
                      // Find the parent <td> of the focused input
                      const td = focused.closest('td') as HTMLElement | null
                      const target = td ?? focused
                      const containerRect = container.getBoundingClientRect()
                      const targetRect = target.getBoundingClientRect()
                      // Frozen columns width: all sticky <td> in the same row
                      const tr = target.closest('tr')
                      let frozenWidth = 0
                      if (tr) {
                        tr.querySelectorAll<HTMLElement>('td').forEach(cell => {
                          if (getComputedStyle(cell).position === 'sticky') frozenWidth += cell.offsetWidth
                        })
                      }
                      // Scroll left if behind frozen area
                      if (targetRect.left < containerRect.left + frozenWidth) {
                        container.scrollLeft -= (containerRect.left + frozenWidth - targetRect.left + 8)
                      }
                      // Scroll right if past right edge
                      else if (targetRect.right > containerRect.right - 4) {
                        container.scrollLeft += (targetRect.right - containerRect.right + 12)
                      }
                    }
                    // Double rAF: wait for browser focus + paint to settle
                    requestAnimationFrame(() => requestAnimationFrame(scrollToFocused))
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
                      if (doc.allowNewRow) addRow(undefined, false)
                      // else: do nothing — no more rows to navigate to
                    } else {
                      // Move to next existing row regardless of allowNewRow
                      setActiveRow(ri + 1)
                      svc.setActiveRowIndex(doc.name, ri + 1)
                      // Focus the first editable cell of the next row + reset scroll to start. Same selector as
                      // `focusable` above, so a dropdown (a tabindex=0 DIV) first in the row gets the focus, not
                      // the first <input> after it. Double rAF: the row renders its editors once it is active.
                      requestAnimationFrame(() => requestAnimationFrame(() => {
                        const container = scrollRef.current
                        if (!container) return
                        container.scrollLeft = 0
                        const rows2 = container.querySelectorAll('tr[data-rowindex]')
                        const nextTr = Array.from(rows2).find(r => r.getAttribute('data-rowindex') === String(ri + 1)) as HTMLElement
                        if (nextTr) {
                          const firstCell = nextTr.querySelector<HTMLElement>(
                            'input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]:not(.grid-del-btn)')
                          firstCell?.focus()
                        }
                      }))
                    }
                  }
                }}
                style={{ background: hasDupError ? '#fff5f5' : isHi ? hiBg : (ri % 2 === 0 ? 'transparent' : 'rgba(255,255,255,.02)'),
                  borderBottom: '1px solid #e5e7eb',
                  borderLeft: hasDupError ? '3px solid #ef4444' : isHi ? `3px solid ${primary}` : '3px solid transparent',
                  cursor: rowReadonly ? 'default' : 'pointer',
                  outline: aRow === ri ? `2px solid ${primary}20` : 'none',
                  outlineOffset: -1,
                  ...rowStyle }}>
                <td style={{ padding: '2px 8px', textAlign: 'center', fontSize: 11,
                  color: '#6b7280', fontFamily: 'var(--mono)',
                  borderRight: '1px solid #e5e7eb', width: 48, minWidth: 48,
                  position: 'sticky', left: 0, background: rowBg ?? (isHi ? hiBg : (ri % 2 === 0 ? '#fff' : '#fafafa')),
                  fontWeight: isHi ? 700 : undefined,
                  zIndex: 1 }}>
                  {usePopup
                    ? <button type="button" title={rowReadonly ? 'View row — read only (double-click the row)' : 'Edit row (double-click the row)'}
                        aria-label={rowReadonly ? `View row ${ri + 1} (read only)` : `Edit row ${ri + 1}`}
                        onClick={e => { e.stopPropagation(); openRowForm(ri) }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 3, border: 'none', background: 'transparent', cursor: 'pointer',
                          padding: 0, font: 'inherit', color: 'inherit' }}>
                        {ri + 1}<span style={{ color: primary, fontSize: 11 }}>✎</span>
                      </button>
                    : ri + 1}
                </td>
                {visibleFields.map(f => {
                  const freezeLeft = getFreezeLeft(f)
                  const isFrozen = freezeLeft !== undefined
                  const bgColor = rowBg ?? (isHi ? hiBg : (ri % 2 === 0 ? '#fff' : '#fafafa'))
                  return (
                <td key={f.name} data-field={f.name} style={{
                  padding: '2px 4px', borderRight: '1px solid #e5e7eb',
                  width: getColWidth(f),
                  minWidth: getColWidth(f),
                  maxWidth: getColWidth(f),
                  position: isFrozen ? 'sticky' : undefined,
                  left: isFrozen ? freezeLeft : undefined,
                  background: isFrozen ? bgColor : undefined,
                  boxShadow: isFrozen ? '2px 0 4px rgba(0,0,0,0.08)' : undefined,
                  zIndex: isFrozen ? 1 : undefined,
                  overflow: (f as any).allowSubButton ? 'visible' : 'hidden',
                }}>
                    {!(f as any).allowSubButton && (rowReadonly || aRow !== ri || popupOnly) ? <FieldHint field={f} rowData={row} formValues={svc.values} appVars={(svc as any).appVars}>{(() => {
                      const raw = row[f.name]
                      let displayVal: string
                      if (f.fieldType === 'numeric' && raw != null && typeof raw !== 'object') {  // numeric Select {value,label} → label branch
                        displayVal = Number(raw).toLocaleString(undefined, { minimumFractionDigits: f.fieldDecimal ?? 2, maximumFractionDigits: f.fieldDecimal ?? 2 })
                      } else if ((f.fieldType === 'date' || f.fieldType === 'datetime') && raw != null && raw !== '') {
                        // Match the active-row DateInput rendering: DD-MM-YYYY (or with HH:MM for datetime, HH:MM for time-only)
                        let formatted = ''
                        try {
                          const d = new Date(raw)
                          if (f.dateMode === 'time') {
                            formatted = timeText(raw, timeHasSeconds(f))
                          } else if (!isNaN(d.getTime())) {
                            {
                              const dd = String(d.getDate()).padStart(2, '0')
                              const mm = String(d.getMonth() + 1).padStart(2, '0')
                              const yyyy = d.getFullYear()
                              if (f.dateMode === 'datetime') {
                                const hh = String(d.getHours()).padStart(2, '0')
                                const mi = String(d.getMinutes()).padStart(2, '0')
                                formatted = `${dd}/${mm}/${yyyy} ${hh}:${mi}`
                              } else {
                                formatted = `${dd}/${mm}/${yyyy}`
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
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            // read-only column: the Read-only Field colour from the user menu (none by default)
                            ...((f.readonly || rowOverride?.fieldOverrides?.[f.name]?.readonly || (f.exprMode === 'expr' && f.isCalculated !== false))
                              ? { background: 'var(--pf-ro-bg-grid, transparent)', color: 'var(--pf-ro-fg, #111)', borderRadius: 3 } : {}) }}>
                          {displayVal}
                        </span>
                      )
                    })()}</FieldHint> : (
                      <SmartField
                        field={f}
                        value={
                          f.fieldType === 'numeric' && row[f.name] != null && typeof row[f.name] !== 'object'
                            ? parseFloat(Number(row[f.name]).toFixed(f.fieldDecimal ?? 2))
                            : row[f.name]
                        }
                        onChange={(name, val) => { if (!(f as any).allowSubButton || !isDisabled) setCell(ri, name, val) }}
                        onProgrammaticChange={(name, val) => setProgrammaticCell(ri, name, val)}
                        disabled={!(f as any).allowSubButton && (isDisabled || !!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false))}
                        readOnly={(f as any).allowSubButton ? false : (!!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false))}
                        // the button stays clickable on a locked row, but what it
                        // opens must be read-only — disabled/readOnly cannot say so
                        subReadonly={rowReadonly}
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
                {!isDisabled && doc.allowDelRow && !rowCtrlReadonly && (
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
              {_grp && _grp.ends.has(ri) && (
                <tr data-group-total="1" style={{ background: '#f5f8ff' }}>
                  <td style={{ padding: '4px 8px', borderRight: '1px solid #e5e7eb', borderBottom: '1px solid #e2e8f0' }} />
                  {visibleFields.map(f => {
                    const sum = _grp!.fields.includes(f.name) && f.fieldType === 'numeric'
                    const isLabel = f.name === _grp!.labelField
                    let content: React.ReactNode = null
                    if (isLabel) content = _grp!.label
                    else if (sum) {
                      const start = _grp!.ends.get(ri)!
                      const tot = rows.slice(start, ri + 1).reduce((t, r: any) => t + (Number(r?.[f.name]) || 0), 0)
                      const dec = f.fieldDecimal ?? 2
                      content = tot.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })
                    }
                    return (
                      <td key={f.name} style={{ padding: '4px 8px', fontSize: 12.5, fontWeight: 700, color: primary,
                        textAlign: sum ? 'right' : 'left', fontFamily: sum ? 'var(--mono)' : undefined,
                        borderRight: '1px solid #e5e7eb', borderBottom: '1px solid #e2e8f0' }}>{content}</td>
                    )
                  })}
                  {!isDisabled && doc.allowDelRow && <td style={{ borderBottom: '1px solid #e2e8f0' }} />}
                </tr>
              )}
              </React.Fragment>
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

    {/* ── Column header right-click menu: Freeze / Unfreeze ── */}
    {rowForm && rows[rowForm.ri] && (() => {
      const ri = rowForm.ri
      const row = rows[ri]
      const rowOverride = svc.rowOverrides?.[doc.name]?.[ri]
      return (
        <RowEntryPopup
          title={`${String(resolveGridCaption(doc.caption || doc.name) || doc.name)} — ${rowForm.isNew ? 'New Row' : `Row ${ri + 1}`}`}
          fields={visibleFields as any}
          captionOf={(f: any) => String(resolveGridCaption((ctx?.fieldOverrides?.[f.name]?.caption ?? f.caption ?? f.name) || '')).replace(/~/g, ' ')}
          cols={rowEntryColsOf(doc, mobileView)}
          width={Math.max(360, Number((doc as any).rowEntryWidth) || 720)}
          storeKey={`css-rowform:${svc.schema?.name ?? ''}:${doc.name}`}
          primary={primary}
          errors={rowFormErr}
          isNew={rowForm.isNew}
          canAddMore={!!doc.allowNewRow}
          focusKey={`${ri}:${rowForm.isNew}`}
          nav={(() => {
            const prev = rowFormStep(-1), next = rowFormStep(1)
            const canNew = !!doc.allowNewRow && !isDisabled && !rowForm.view
            return { pos: ri + 1, total: rows.length, canPrev: prev !== null, canNext: next !== null || canNew,
              nextIsNew: next === null && canNew, onPrev: () => goRowForm(-1), onNext: () => goRowForm(1) }
          })()}
          readOnly={rowForm.view}
          onCancel={cancelRowForm}
          onOk={okRowForm}
          renderField={(fld: any) => {
            const f = fld as IField
            const locked = rowForm.view || !!f.readonly || !!(rowOverride?.fieldOverrides?.[f.name]?.readonly) || (f.exprMode === 'expr' && f.isCalculated !== false)
            return (
              <SmartField
                field={f}
                value={f.fieldType === 'numeric' && row[f.name] != null && typeof row[f.name] !== 'object'
                  ? parseFloat(Number(row[f.name]).toFixed(f.fieldDecimal ?? 2)) : row[f.name]}
                onChange={(name, val) => {
                  setCell(ri, name, val)
                  if (rowFormErr[name]) setRowFormErr(p => { const { [name]: _x, ...rest } = p; return rest })
                }}
                onProgrammaticChange={(name, val) => setProgrammaticCell(ri, name, val)}
                disabled={!(f as any).allowSubButton && locked}
                readOnly={(f as any).allowSubButton ? false : locked}
                // read-only popup: the sub button still opens its pop grid, read-only
                subReadonly={rowForm.view}
                appName={svc.appName}
                formValues={svc.values}
                appVars={svc.appVars}
                rowData={row}
                parentDoc={doc}
                rowIdx={ri}
              />
            )
          }}
        />
      )
    })()}

    {rowMenu && createPortal((() => {
      const items: { label: string; icon: string; on: () => void; enabled: boolean; danger?: boolean }[] = [
        ...(usePopup ? [{ label: rowMenu.ro ? 'View Row' : 'Edit Row', icon: '✎', enabled: true, on: () => openRowForm(rowMenu.ri) }] : []),
        { label: 'Insert Row Above', icon: '↥', enabled: !!doc.allowNewRow && !isDisabled, on: () => addRow(rowMenu.ri) },
        { label: 'Insert Row Below', icon: '↧', enabled: !!doc.allowNewRow && !isDisabled, on: () => addRow(rowMenu.ri + 1 < rows.length ? rowMenu.ri + 1 : undefined) },
        { label: `Delete Row ${rowMenu.ri + 1}`, icon: '✕', enabled: !!doc.allowDelRow && !rowMenu.ro && !isDisabled, danger: true, on: () => deleteRow(rowMenu.ri) },
      ]
      const W = 200
      const left = Math.max(8, Math.min(rowMenu.x, window.innerWidth - W - 8))
      const top = Math.max(8, Math.min(rowMenu.y, window.innerHeight - (items.length * 34 + 16)))
      return (
        <div role="menu" aria-label={`Row ${rowMenu.ri + 1}`} onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}
          style={{ position: 'fixed', left, top, width: W, zIndex: 10000,   /* above an open cell dropdown (9999) */ background: '#fff', border: '1px solid #e2e8f0',
            borderRadius: 8, boxShadow: '0 10px 28px rgba(15,23,42,.16)', padding: 4, fontFamily: 'var(--pf-font)' }}>
          {items.map(it => (
            <button key={it.label} role="menuitem" disabled={!it.enabled}
              onClick={() => { if (!it.enabled) return; setRowMenu(null); it.on() }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none',
                background: 'transparent', borderRadius: 6, cursor: it.enabled ? 'pointer' : 'not-allowed', fontSize: 13,
                color: !it.enabled ? '#cbd5e1' : it.danger ? '#dc2626' : '#0f172a' }}
              onMouseEnter={e => { if (it.enabled) e.currentTarget.style.background = it.danger ? '#fef2f2' : '#f1f5f9' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
              <span style={{ width: 14, textAlign: 'center' }}>{it.icon}</span>{it.label}
            </button>
          ))}
        </div>
      )
    })(), document.body)}

    {colMenu && createPortal((() => {
      const fld = colMenu.field ? visibleFields.find(vf => vf.name === colMenu.field) : undefined
      const cap = fld ? String(resolveGridCaption((ctx?.fieldOverrides?.[fld.name]?.caption ?? fld.caption ?? fld.name) || '')).replace(/~/g, ' ') : ''
      const frozenUpTo = fld && isFieldFrozen(fld) && (visibleFields.indexOf(fld) === visibleFields.length - 1 || !isFieldFrozen(visibleFields[visibleFields.indexOf(fld) + 1]))
      const items: { label: string; hint?: string; on: () => void; show: boolean }[] = [
        { label: `Freeze up to "${cap}"`, hint: 'Columns from the left to this one stay in place while you scroll', show: !!fld && !frozenUpTo, on: () => setUserFreeze(fld!.name) },
        { label: 'Unfreeze all columns', show: hasFrozenCols, on: () => setUserFreeze(null) },
        { label: 'Reset to screen default', hint: 'The columns the designer froze', show: userFreeze !== undefined && (designHasFreeze || userFreeze !== null), on: () => setUserFreeze(undefined) },
      ].filter(i => i.show)
      const W = 260
      const left = Math.max(8, Math.min(colMenu.x, window.innerWidth - W - 8))
      const top = Math.max(8, Math.min(colMenu.y, window.innerHeight - (items.length * 44 + 20)))
      return (
        <div onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}
          style={{ position: 'fixed', left, top, width: W, zIndex: 4000, background: '#fff', border: '1px solid #e2e8f0',
            borderRadius: 8, boxShadow: '0 10px 28px rgba(15,23,42,.16)', padding: 4, fontFamily: 'var(--pf-font)' }}>
          {items.length === 0
            ? <div style={{ padding: '8px 10px', fontSize: 12, color: '#64748b' }}>Nothing to change</div>
            : items.map(it => (
              <button key={it.label} onClick={() => { it.on(); setColMenu(null) }}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', background: 'transparent',
                  borderRadius: 6, cursor: 'pointer', fontSize: 13, color: '#0f172a' }}
                onMouseEnter={e => { e.currentTarget.style.background = '#f1f5f9' }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
                {it.label}
                {it.hint && <div style={{ fontSize: 11, color: '#64748b', marginTop: 1 }}>{it.hint}</div>}
              </button>
            ))}
        </div>
      )
    })(), document.body)}

    {/* ── FillGrid running: Loading… overlay ── */}
    {fillBusy && createPortal(
      // zIndex above popups/modals (a fill inside a popup screen hid the overlay behind it)
      <div style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(15,23,42,.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'progress' }}>
        <style>{`@keyframes cssFillSpin{to{transform:rotate(360deg)}}`}</style>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 22px', background: '#fff', borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,.18)', fontSize: 14, fontWeight: 600, color: '#111827' }}>
          <span style={{ width: 20, height: 20, borderRadius: '50%', border: `3px solid ${primary}33`, borderTopColor: primary, animation: 'cssFillSpin .8s linear infinite' }} />
          <span>{doc.caption || doc.name}: {fillBusy}</span>
        </div>
      </div>, document.body)}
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
                      // Check both target field AND source field directly (for cases where tarField=uk)
                      const rawVal = row[tarField] ?? row[(tarField ?? '').toUpperCase()] ?? row[uk] ?? row[uk.toUpperCase()]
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
                      const res = await fillQuery(fill.sql.sql, resolveFillParams(fill))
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
                    try { const res = await fillQuery(fill.sql.sql, resolveFillParams(fill)); await applyFillRows(res.data?.rows ?? [], { ...fill, fillAction: 'refill' }, []) } catch {}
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
                    try { const res = await fillQuery(fill.sql.sql, resolveFillParams(fill)); await applyFillRows(res.data?.rows ?? [], fill, existing) } catch {}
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

      // Column caption → lines. "~" in the Field Mapping caption is a line break,
      // e.g. "Voucher~Number" shows as two lines.
      const capLines = (caption: string): string[] =>
        String(resolveCaption(caption) ?? '').split('~').map(s2 => s2.trim())
      // Header row height — grows with the tallest caption (16px per line + padding/border)
      const fillHdrLines = Math.max(1, ...cols.map((m: any) => capLines(m.caption || m.tarField).length))
      const fillHdrH     = 21 + fillHdrLines * 16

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
          // ── Aggregate helpers: sum(balance), sum('balance'), avg(…), min(…), max(…) ──
          // A bare column name is already its own column total, so sum(total) returns it unchanged;
          // a quoted name, or rows, is aggregated over the rows the footer is computed for.
          const colNums = (name: any): number[] => {
            const k = String(name ?? '').toLowerCase()
            const col = cols.find((m: any) => (m.srcField ?? '').toLowerCase() === k || (m.tarField ?? '').toLowerCase() === k)
            const key = ((col?.srcField ?? name) as string).toLowerCase()
            return targetRows.map((r: any) => {
              const raw = (Object.entries(r as Record<string, any>).find(([kk]) => kk.toLowerCase() === key) ?? [])[1]
              return parseFloat(String(raw ?? ''))
            }).filter((n: number) => !isNaN(n))
          }
          const toNums = (x: any): number[] =>
            typeof x === 'string'  ? colNums(x)
            : Array.isArray(x)     ? x.map((v: any) => parseFloat(String(v))).filter((n: number) => !isNaN(n))
            : isNaN(parseFloat(String(x))) ? [] : [parseFloat(String(x))]
          const fnSum = (x: any) => toNums(x).reduce((a: number, b: number) => a + b, 0)
          const fnAvg = (x: any) => { const a = toNums(x); return a.length ? fnSum(a) / a.length : 0 }
          const fnMin = (x: any) => { const a = toNums(x); return a.length ? Math.min(...a) : 0 }
          const fnMax = (x: any) => { const a = toNums(x); return a.length ? Math.max(...a) : 0 }
          // Namespaces — a column and a header field may share a name, so these are never ambiguous:
          //   hdr.amount  = header / form field      col.balance = that column's total of these rows
          const hdrNS: Record<string, any> = { ...fv }
          const colNS: Record<string, any> = { ...csr }
          // vars() — put it in the Footer Expression to list the names that can be used here
          const fnVars = () => {
            const hNames = Object.keys(fv).sort()
            const cNames = cols.map((m: any) => String(m.srcField ?? '') +
              (m.tarField && m.tarField !== m.srcField ? ' → ' + m.tarField : ''))
            console.log('[fill footer] columns (sql → target):', cNames)
            console.log('[fill footer] header fields:', hNames)
            const out = 'col: ' + cNames.join(', ') + '  |  hdr: ' + hNames.join(', ')
            return out.length > 300 ? out.slice(0, 300) + '…' : out
          }
          const scope: Record<string, any> = { ...fv, ...csr, count: exprCount,
            rows: targetRows, selected: targetRows, Math, Number, String, parseFloat, parseInt,
            sum: fnSum, avg: fnAvg, min: fnMin, max: fnMax,
            hdr: hdrNS, col: colNS, vars: fnVars }
          const evalE = (expr: string): string => {
            const ks = Object.keys(scope).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
            const vs = ks.map(k => scope[k])
            let res: any
            try {
              // eslint-disable-next-line no-new-func
              res = new Function(...ks, '"use strict"; return (' + expr + ')')(...vs)
            } catch (err: any) {
              // Show the reason instead of a silent blank — a wrong field name is the usual cause
              return '\u26a0 ' + String(err?.message ?? 'expression error')
            }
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

      // Cell text exactly as shown (numbers formatted, dates DD/MM/YYYY) — used for display AND width
      const fillCellText = (m: any, row: any): { text: string; align: 'left' | 'right' } => {
        const fSchema = doc.fields.find((f: any) => f.name === m.tarField) as any
        const rawVal = row[m.srcField] ?? row[m.srcField?.toUpperCase()] ?? ''
        const cellType = (m.fieldType && m.fieldType !== '') ? m.fieldType : fSchema?.fieldType
        if (cellType === 'numeric' && rawVal !== '' && rawVal != null) {
          const dec = fSchema?.fieldDecimal ?? 2
          return { text: Number(rawVal).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec }), align: 'right' }
        }
        if ((cellType === 'date' || cellType === 'datetime') && rawVal) {
          const s = String(rawVal).trim()
          const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
          if (iso) return { text: `${iso[3]}/${iso[2]}/${iso[1]}`, align: 'left' }
          const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/)
          if (dmy) return { text: `${dmy[1].padStart(2, '0')}/${dmy[2].padStart(2, '0')}/${dmy[3]}`, align: 'left' }
        }
        return { text: String(rawVal), align: 'left' }
      }
      // Auto column width: widest of the caption and the cell values (all rows, up to 500),
      // between 70 and 420 px. A width the user drags wins.
      const fillAutoW: Record<string, number> = (() => {
        const out: Record<string, number> = {}
        const cv = _fillMeasureCanvas ?? (_fillMeasureCanvas = document.createElement('canvas'))
        const ctx2 = cv.getContext('2d')
        if (!ctx2) return out
        const family = getComputedStyle(document.body).fontFamily || 'sans-serif'
        const sample = fillRows.slice(0, 500)
        for (const m of cols) {
          ctx2.font = `800 12px ${family}`
          const capL = capLines(m.caption || m.tarField).map((l: string) => l.toUpperCase())
          const cap = capL.reduce((a2: string, b2: string) => (ctx2.measureText(b2).width > ctx2.measureText(a2).width ? b2 : a2), '')
          let w = ctx2.measureText(cap).width + cap.length * 12 * 0.04 + 24 + 22   // padding + sort arrow / resize grip
          ctx2.font = `400 13px ${family}`
          for (const r of sample) w = Math.max(w, ctx2.measureText(fillCellText(m, r).text).width + 24 + 8)
          out[m.srcField] = Math.min(420, Math.max(70, Math.ceil(w)))
        }
        return out
      })()
      const fillW = (m: any) => fillColW[m.srcField] ?? fillAutoW[m.srcField] ?? 160

      // ── Multi Select extras (css-dev → Fill → Row Disable Expression / On Row Select) ──
      const fillMulti = !!fill.mSelect
      const fillAppVars: Record<string, any> = (svc as any).appVars ?? {}
      // Row Disable Expression (e.g. outstanding < 0): true → the row cannot be selected
      const fillRowDisabled = (row: any): boolean => {
        const ex = String(fill.rowDisableExpr ?? '').trim()
        if (!fillMulti || !ex) return false
        try { return !!fsEvalExpr(ex, { ...fillAppVars, ...row }) } catch { return false }
      }
      // On Row Select script: return false or 'message' to refuse the row; anything else accepts it.
      // Available: row, api (axios), appname, username, vars (app variables)
      const fillCheckSelect = async (row: any): Promise<string | null> => {
        const code = String(fill.onRowSelect ?? '').trim()
        if (!fillMulti || !code) return null
        try {
          const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as any
          const r = await new AsyncFn('row', 'api', 'appname', 'username', 'vars', code)(row, apiInstance, svc.appName, fillAppVars.username, fillAppVars)
          if (r === false) return 'This row cannot be selected.'
          if (typeof r === 'string' && r.trim()) return r
          return null
        } catch (e: any) { return 'On Row Select: ' + (e?.message ?? e) }
      }
      // select many (Select All / page checkbox): skip disabled rows, ask On Row Select for each
      const fillSelectMany = async (rowsIdx: Array<[any, number]>) => {
        // a row is named by the picker's first column (e.g. the voucher number)
        const rowLabel = (row: any) => (cols[0] ? fillCellText(cols[0], row).text : '') || `Row ${fillRows.indexOf(row) + 1}`
        const take: number[] = []; const refused: { label: string; msg: string }[] = []; const disabled: string[] = []
        for (const [row, idx] of rowsIdx) {
          if (fillSelected.has(idx)) continue
          if (fillRowDisabled(row)) { disabled.push(rowLabel(row)); continue }
          const msg = await fillCheckSelect(row)
          if (msg) { refused.push({ label: rowLabel(row), msg }); continue }
          take.push(idx)
        }
        if (take.length) setFillSelected(prev => { const n = new Set(prev); take.forEach(i => n.add(i)); return n })
        if (!refused.length && !disabled.length) return
        const MAX = 4
        toast(
          <div style={{ fontSize: 12.5, lineHeight: 1.45 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{take.length} selected · {refused.length + disabled.length} not selected</div>
            {refused.slice(0, MAX).map((r, i) => (
              <div key={'r' + i}><b>{r.label}</b> — {r.msg}</div>
            ))}
            {refused.length > MAX && <div>+{refused.length - MAX} more not selected</div>}
            {disabled.length > 0 && (
              <div style={{ color: '#6b7280', marginTop: refused.length ? 3 : 0 }}>
                Disabled: {disabled.slice(0, MAX).join(', ')}{disabled.length > MAX ? ` +${disabled.length - MAX} more` : ''}
              </div>
            )}
          </div>,
          { icon: refused.length ? '⚠️' : 'ℹ️', duration: 7000 })
      }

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
                    const idxMap = new Map<any, number>()
                    for (let i = 0; i < fillRows.length; i++) idxMap.set(fillRows[i], i)
                    if (fillMulti && (String(fill.rowDisableExpr ?? '').trim() || String(fill.onRowSelect ?? '').trim())) {
                      void fillSelectMany(sorted.map((row: any) => [row, idxMap.get(row)!] as [any, number]).filter(([, i]) => i !== undefined))
                      return
                    }
                    setFillSelected(prev => {
                      const next = new Set(prev)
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
                  width: cols.reduce((s: number, m: any) => s + fillW(m), 44) }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                    <tr>
                      {/* Checkbox col */}
                      <th style={{ width: 44, padding: '8px 10px', background: '#f1f5f9', height: fillHdrH,
                        borderBottom: '2px solid #e2e8f0', textAlign: 'center', position: 'relative' }}>
                        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                          width: 16, height: 16, margin: 'auto', cursor: 'pointer',
                          border: `2px solid ${allPagedSelected ? primary : '#94a3b8'}`,
                          borderRadius: 4, background: allPagedSelected ? primary : '#fff',
                          transition: 'all .15s' }}
                          onClick={() => {
                            if (!allPagedSelected && fillMulti && (String(fill.rowDisableExpr ?? '').trim() || String(fill.onRowSelect ?? '').trim())) {
                              void fillSelectMany(paged.map((row: any, pi: number) => [row, pagedIndices[pi]] as [any, number]))
                              return
                            }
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
                        const cw = fillW(m)
                        const isSort = fillSort?.col === m.srcField
                        return (
                          <th key={m.srcField} style={{ width: cw, padding: '8px 12px', background: '#f1f5f9',
                            borderBottom: '2px solid #e2e8f0', borderRight: '1px solid #e2e8f0',
                            textAlign: 'left', position: 'relative', height: fillHdrH,
                            verticalAlign: 'bottom', lineHeight: '16px',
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
                            {capLines(m.caption || m.tarField).map((ln: string, li: number) =>
                              li === 0 ? ln : [<br key={'br' + li} />, ln])}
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
                    <tr style={{ position: 'sticky', top: fillHdrH, zIndex: 1 }}>
                      <th className="css-filter-th" style={{ width: 44, background: '#f8fafc', borderBottom: '1px solid #e2e8f0', padding: '4px 6px' }} />
                      {cols.map((m: any) => {
                        const activeVals   = fillColFilters[m.srcField]
                        const activeRange  = fillRangeFilters[m.srcField]
                        const hasFilter    = (activeVals && activeVals.size > 0) || !!(activeRange?.from || activeRange?.to)
                        const isOpen       = fillColDropdown === m.srcField
                        // Detect field type from the DC's field schema
                        const tarFieldSchema = doc.fields.find((f: any) => f.name === m.tarField)
                        // dataMap fieldType overrides field schema for popup column display
                        const colFieldType = (m.fieldType && m.fieldType !== '') ? m.fieldType : tarFieldSchema?.fieldType
                        const isDateCol = colFieldType === 'date' || colFieldType === 'datetime'
                        const isNumCol  = colFieldType === 'numeric'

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
                          <th key={m.srcField} className="css-filter-th" style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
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
                      const rowOff = !isSelected && fillRowDisabled(row)
                      return (
                        <tr key={ri} title={rowOff ? 'This row cannot be selected (Row Disable Expression)' : undefined}
                          onClick={async () => {
                            if (rowOff) return
                            if (fillSelected.has(ri)) { setFillSelected(prev => { const n = new Set(prev); n.delete(ri); return n }); return }
                            const msg = await fillCheckSelect(row)          // On Row Select
                            if (msg) { toast.error(msg); return }
                            setFillSelected(prev => { const n = new Set(prev); n.add(ri); return n })
                          }}
                          style={{ cursor: rowOff ? 'not-allowed' : 'pointer', opacity: rowOff ? 0.45 : 1,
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
                            const { text: displayVal, align: textAlign } = fillCellText(m, row)
                            return (
                              <td key={m.srcField} style={{ padding: '6px 12px', color: '#111',
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                maxWidth: fillW(m), textAlign,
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