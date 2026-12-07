import React, { useState, useCallback, useEffect, useRef } from 'react'
import { executeSQL, saveFormFull, getAppProps, getPartitionStatus, convertPartition } from '../../../api'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import {
  IFormBase, IDocumentData, IField, IFieldValidator, IDbTrigger, ContainerType, ContainerItem,
  FieldType, InputType, FieldRelation, RelationType,
  defaultField, defaultGroup, defaultDocument, defaultFormBase, uid, groupId,
} from '../../../types/form'
import { useAuthStore } from '../../../store/auth'
import ActionPanel from '../ActionPanel'
import FillGridPanel from '../FillGridPanel'
import PostPanel from '../PostPanel'
import MDMapPanel from '../MDMapPanel'
import PrintTab from '../print/PrintTab'
import FormLayoutDesigner from './FormLayoutDesigner'
import VisualDesigner from './VisualDesigner'
import AiNotesFromSample from './AiNotesFromSample'
import MonacoEditor from '@monaco-editor/react'
import { useEditLock, EditLockBanner } from '../../../hooks/useEditLock'

// ── parseExpressionVars ───────────────────────────────────────────────────────
// Extracts variable references from an expression string.
// Handles: fieldname, dc.fieldname, {fieldname}, {dc.fieldname}
// Mirrors Oracle's parseExpression(expr).variables logic.
function parseExpressionVars(expr: string): string[] {
  if (!expr) return []
  const vars = new Set<string>()
  // Match {var} or {dc.var} style
  const braceRe = /\{([a-zA-Z_][a-zA-Z0-9_.]*)\}/g
  let m: RegExpExecArray | null
  while ((m = braceRe.exec(expr)) !== null) vars.add(m[1])
  // Match bare word.word or bare word (not inside quotes, not a number)
  const bareRe = /(?<!['"a-zA-Z0-9_])([a-z_][a-zA-Z0-9_]*(?:\.[a-z_][a-zA-Z0-9_]*)?)(?!['"a-zA-Z0-9_(])/g
  while ((m = bareRe.exec(expr)) !== null) {
    // Skip JS keywords and single-char tokens
    const v = m[1]
    if (!['true', 'false', 'null', 'undefined', 'if', 'else', 'return', 'const', 'let', 'var', 'new', 'this'].includes(v)) {
      vars.add(v)
    }
  }
  return Array.from(vars)
}

// ── syncFieldRelations ────────────────────────────────────────────────────────
// ── Field references — what else uses a field (shown before deleting it) ───────
export interface FieldRef { dc: string; field: string; caption: string; uses: string[]; fixable: boolean }
function findFieldReferences(docs: IDocumentData[], name: string, ownKey?: string): FieldRef[] {
  const n = String(name || '').trim()
  if (!n) return []
  const word = new RegExp(`(^|[^A-Za-z0-9_$.])${n.replace(/[$]/g, '\\$')}(?![A-Za-z0-9_])`, 'i')
  const param = new RegExp(`:${n}(?![A-Za-z0-9_])`, 'i')
  const out: FieldRef[] = []
  for (const d of docs) {
    for (const f of d.fields as any[]) {
      if (f.key === ownKey || f.name === n) continue
      const uses: string[] = []
      let fixable = false
      const rels = ((f.relations ?? []) as any[]).filter(r => String(r.mapField).toLowerCase() === n.toLowerCase())
      if (rels.length) { uses.push(`relation (${[...new Set(rels.map(r => r.type))].join(', ')})`); fixable = true }
      if (f.exprMode === 'expr' && f.expression && word.test(String(f.expression))) uses.push(`expression: ${String(f.expression).slice(0, 60)}`)
      if (f.sql?.sql && param.test(String(f.sql.sql))) uses.push(`SQL parameter :${n}`)
      if (f.modeOfEntry === 'Fill' && String(f.fillSource || '').toLowerCase() === n.toLowerCase()) uses.push('Fill source')
      if (f.modeOfEntry === 'AutoGenerate' && [f.sourceColumn, f.seqColumn].some((c: any) => String(c || '').toLowerCase() === n.toLowerCase())) uses.push('AutoGenerate column')
      if (uses.length) out.push({ dc: d.name, field: f.name, caption: f.caption || f.name, uses, fixable })
    }
    // DC-level conditions
    const dd: any = d
    for (const [k, label] of [['popOpenControl', 'PopUp Open Validation'], ['popOkControl', 'PopUp OK Validation']] as const) {
      if (dd[k] && word.test(String(dd[k]))) out.push({ dc: d.name, field: `(${d.name})`, caption: d.caption || d.name, uses: [`${label}: ${String(dd[k]).slice(0, 60)}`], fixable: false })
    }
  }
  return out
}

// Pure function — mirrors makeReaction + updateRelations from Oracle FieldScope.
// Computes what relations the field should have based on its current config,
// diffs against existing relations, and returns the updated field.
//
// Reaction mapping (same as Oracle):
//   xp  ← exprMode==='expr'  → variables in expression
//   svr ← sql.params          → param field names from sql.params
//   fl  ← Fill                → fillSource
//   fl  ← AutoGenerate        → sourceColumn, seqColumn
function syncFieldRelations(
  field: IField,
  allFields: IField[],   // all fields in the form (across all docs) for svr lookup
  dcName: string,        // parent document name (for srcForm/mapForm)
): IField {

  // ── compute desired relation field-names per type ─────────────────────────
  const desired: Record<string, string[]> = { xp: [], svr: [], fl: [] }

  // xp — expression variables
  if (field.exprMode === 'expr' && field.expression) {
    desired.xp = parseExpressionVars(field.expression)
  }

  // svr — SQL params (Input+Calculation with sql mode, or Select with sql mode)
  // Primary source: extract :paramname directly from sql.sql (most reliable)
  // Fallback: sql.params array (pre-populated by Oracle or by our textarea onChange)
  const isSQLMode = (
    ((field.modeOfEntry === InputType.Input || field.modeOfEntry === InputType.Calculation) && field.exprMode === 'sql') ||
    (field.modeOfEntry === InputType.Select && field.selectMode === 'sql')
  )
  if (isSQLMode) {
    const allFieldNames = allFields.map(f => f.name)
    // Extract :paramname from sql text directly
    const bindRe = /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g
    const fromSQL: string[] = []
    let bm: RegExpExecArray | null
    while ((bm = bindRe.exec(field.sql?.sql || '')) !== null) {
      if (!fromSQL.includes(bm[1])) fromSQL.push(bm[1])
    }
    // Also merge from sql.params (may be populated by Oracle / existing datafile)
    // params can be string[] OR {paramName,paramDataType,...}[] — normalize to string[]
    const rawSqlParams = (field.sql?.params ?? []) as any[]
    const fromParams: string[] = rawSqlParams.map(p =>
      typeof p === 'string' ? p : (p?.paramName ?? '')
    ).filter(Boolean)
    const allParams = [...new Set([...fromSQL, ...fromParams])]
    // Only keep params that match actual field names in the form
    desired.svr = allParams.filter(p => allFieldNames.includes(p))
  }

  // fl — Fill source
  if (field.modeOfEntry === InputType.Fill && field.fillSource && field.fillTarget) {
    desired.fl = [field.fillSource]
  }

  // fl — AutoGenerate (seqColumn + sourceColumn)
  if (field.modeOfEntry === InputType.AutoGenerate && field.seqColumn && field.sourceColumn && field.agNumLength) {
    desired.fl = [field.sourceColumn, field.seqColumn]
  }

  // ── build new relations array from desired map ────────────────────────────
  const buildRelations = (type: RelationType, fieldNames: string[]): FieldRelation[] =>
    fieldNames.map(variable => {
      const parts = variable.split('.')
      const [first, second] = parts
      const mapForm = second ? first : dcName
      const mapField = second ? second : first
      return {
        id: 0,
        srcForm: dcName,
        srcField: field.name,
        srcFieldId: field.id,
        mapField,
        mapForm,
        mapFieldId: '',
        srcDC: '',
        mapDC: '',
        type,
      }
    })

  // Keep relations of OTHER types (rcx, vxp, fsx, etc.) untouched
  const otherRelations = field.relations.filter(
    r => !['xp', 'svr', 'fl'].includes(r.type)
  )

  const newRelations: FieldRelation[] = [
    ...otherRelations,
    ...buildRelations('xp', desired.xp),
    ...buildRelations('svr', desired.svr),
    ...buildRelations('fl', desired.fl),
  ]

  if (JSON.stringify(newRelations) !== JSON.stringify(field.relations)) {
    console.log(`[relations] ${field.name}`, { xp: desired.xp, svr: desired.svr, fl: desired.fl })
  }

  return { ...field, relations: newRelations }
}

// ── Constants ─────────────────────────────────────────────────────────────────
const TOP_TABS_BASE = ['Documents', 'Action', 'Fill', 'Post', 'Map', 'Print', 'DataStore', 'Functions', 'Properties', 'Styles', 'Designer', 'Visual Designer', 'Schema', 'Preview']
const DOC_SUBTABS = ['Fields', 'Properties', 'Styles']
// Top tabs in three groups: building the screen, its logic, and what it outputs
const TAB_GROUPS: { label: string; tabs: string[] }[] = [
  { label: 'Build',  tabs: ['Documents', 'Designer', 'Visual Designer', 'Properties', 'Styles'] },
  { label: 'Logic',  tabs: ['Action', 'Fill', 'Post', 'Map', 'Functions', 'DataStore'] },
  { label: 'Output', tabs: ['Print', 'Schema', 'Preview'] },
]

// Designer topbar icons (16px, stroke = currentColor)
const dIcon = (d: React.ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const DI = {
  back:    dIcon(<path d="M15 18l-6-6 6-6" />, 18),
  chevron: dIcon(<path d="M6 9l6 6 6-6" />, 14),
  save:    dIcon(<><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><path d="M17 21v-8H7v8M7 3v5h8" /></>),
  lock:    dIcon(<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>),
  copy:    dIcon(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>),
  saveAs:  dIcon(<><path d="M12 3v12M7 10l5 5 5-5" /><path d="M5 21h14" /></>),
  eraser:  dIcon(<><path d="M20 20H9l-6-6 10-10 7 7-6 6" /><path d="M6 11l7 7" /></>),
  trash:   dIcon(<><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" /></>),
}

/** One row of the designer's More menu */
function MenuItem({ icon, label, hint, onClick, danger, disabled, autoFocus }: {
  icon: React.ReactNode; label: string; hint?: string; onClick: () => void; danger?: boolean; disabled?: boolean; autoFocus?: boolean
}) {
  const [hover, setHover] = useState(false)
  const color = disabled ? '#9ca3af' : danger ? '#b91c1c' : '#111827'
  return (
    <button role="menuitem" type="button" disabled={disabled} autoFocus={autoFocus} onClick={onClick} title={hint}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%', textAlign: 'left', padding: '8px 10px',
        border: 'none', borderRadius: 7, cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
        background: hover && !disabled ? (danger ? '#fef2f2' : '#f3f4f6') : 'transparent', color, outline: 'none',
      }}>
      <span style={{ marginTop: 1, display: 'flex', color: disabled ? '#9ca3af' : danger ? '#dc2626' : '#6b7280' }}>{icon}</span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
        {hint && <span style={{ fontSize: 11.5, color: '#6b7280', fontWeight: 400 }}>{hint}</span>}
      </span>
    </button>
  )
}

const FIELD_TABS = ['Field Info', 'Appearance', 'Data Source', 'Expression', 'Validation', 'Events', 'Pop Events', 'Styles']
const LAYOUTS: IFormBase['layout'][] = ['default', 'tabbed', 'header-tabbed-footer']
const VIEW_MODES: IFormBase['viewMode'][] = ['page', 'list']

// ── normalizeStylesJson — ensure form/doc styles display as pretty JSON ───────
// Styles for forms and documents are JSON objects (not plain CSS).
// If stored as compact JSON string → pretty-print for the editor.
// If already pretty / empty → return as-is.
function normalizeStylesJson(value: string | undefined | null): string {
  if (!value || typeof value !== 'string') return '{}'
  const trimmed = value.trim()
  if (!trimmed || trimmed === '{}') return '{}'
  try {
    // Re-stringify to normalize formatting
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    // Not valid JSON yet (user is mid-edit) — return raw
    return trimmed
  }
}

interface Props {
  formName: string
  formCaption: string
  initialData?: any | null   // full IFormBase JSON from datafile — null for new form
  /** new form only: 'grid' → also start with a grid document (dc2, table <formName>1) */
  template?: 'grid'
  onClose: () => void
  /** resolves false when the save failed (the designer then keeps showing "Unsaved changes") */
  onSave: (form: IFormBase) => void | boolean | Promise<void | boolean>
  onDelete?: () => void | Promise<void>
  onOpenForm?: (name: string, caption: string, data: any) => void
}

export default function FormDesigner({ formName, formCaption, template, initialData, onClose, onSave, onDelete, onOpenForm }: Props) {
  // Another developer (or another tab) has this form open → read-only, Save disabled
  const editLock = useEditLock('form', initialData ? formName : null)
  const { user, app: appName } = useAuthStore()

  // ── Build initial form matching TransScreen pattern ───────────────────────
  const buildInitialState = (data?: any) => {
    const now = new Date()
    const src = data ?? initialData

    // ── If editing an existing form — restore from datafile ─────────────────
    if (src && src.documents) {
      // ── Normalize an Oracle/old-format field → IField ──────────────────────
      // The old schema is missing several designer-specific properties.
      // Merge with defaultField() so every IField property is always present.
      const normalizeField = (raw: any, tScreen: string, dcname: string): IField => ({
        // Designer defaults first — fill in everything that may be missing
        ...defaultField(tScreen, dcname),
        // Then apply all Oracle values — overrides defaults
        ...raw,
        // Ensure required identifiers are always strings
        key: String(raw.key || raw.id || uid()),
        id: typeof raw.id === 'number' ? raw.id : uid(),
        tScreen: (raw.tScreen || tScreen).trim(),
        dcname: raw.dcname || dcname,
        tableName: raw.tableName || tScreen,
        // Ensure arrays are always arrays
        relations: Array.isArray(raw.relations) ? raw.relations : [],
        relatedFields: Array.isArray(raw.relatedFields) ? raw.relatedFields : [],
        radioGroupList: Array.isArray(raw.radioGroupList) ? raw.radioGroupList : [],
        // Coerce string booleans / missing booleans
        hidden: !!raw.hidden,
        readonly: !!raw.readonly,
        saveControl: raw.saveControl !== false,
        allowEmpty: !!raw.allowEmpty,
        allowDuplicate: raw.allowDuplicate !== false,
        // ── fieldType — normalize to lowercase FieldType enum value ──────────
        fieldType: (() => {
          const ft = (raw.fieldType || 'character').toLowerCase()
          const map: Record<string, FieldType> = {
            character: FieldType.character,
            varchar:   FieldType.character,
            varchar2:  FieldType.character,
            char:      FieldType.character,
            text:      FieldType.character,
            numeric:   FieldType.numeric,
            number:    FieldType.numeric,
            decimal:   FieldType.numeric,
            float:     FieldType.numeric,
            integer:   FieldType.numeric,
            int:       FieldType.numeric,
            date:      FieldType.date,
            datetime:  FieldType.datetime,
            timestamp: FieldType.datetime,
            binary:    FieldType.binary,
            boolean:   FieldType.binary,
          }
          return map[ft] ?? FieldType.character
        })(),
        // ── modeOfEntry — case-insensitive map to InputType enum ─────────────
        modeOfEntry: (() => {
          const raw_mode = (raw.modeOfEntry || 'Input').toLowerCase()
          const map: Record<string, InputType> = {
            input:        InputType.Input,
            select:       InputType.Select,
            autogenerate: InputType.AutoGenerate,
            auto:         InputType.AutoGenerate,
            calculation:  InputType.Calculation,
            calc:         InputType.Calculation,
            fill:         InputType.Fill,
            image:        InputType.Image,
            attachment:   InputType.Attachment,
            multiselect:  InputType.MultiSelect,
            radio:        InputType.Radio,
          }
          return map[raw_mode] ?? InputType.Input
        })(),
        // ── sql object — merge with default, lowercase sql text and params ────
        sql: (() => {
          const base = {
            sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '',
            popUpheight: 400, popUpwidth: 600, sourceTable: '',
            searchFields: [], displayField: [], fields: [],
            autoSelect: false, params: [], autoref: false, allowNull: true,
          }
          const merged = {
            ...base,
            ...(raw.sql && typeof raw.sql === 'object' ? raw.sql : {}),
            sql:
              typeof raw.sql === 'object' && raw.sql !== null
                ? String(raw.sql.sql ?? '').trim()
                : String(raw.sql ?? '').trim(),
          }
          // Lowercase SQL keywords/identifiers but preserve string literals unchanged.
          // Oracle is case-sensitive for literal values: 'F', 'T', '/IDU' must NOT be lowercased.
          merged.sql = (() => {
            const s = typeof merged.sql === 'string' ? merged.sql : ''
            if (!s) return ''
            const out: string[] = []
            let i = 0
            while (i < s.length) {
              if (s[i] === "'") {
                let j = i + 1
                while (j < s.length) {
                  if (s[j] === "'" && (j + 1 >= s.length || s[j + 1] !== "'")) { j++; break }
                  else if (s[j] === "'" && s[j + 1] === "'") j += 2
                  else j++
                }
                out.push(s.slice(i, j)) // literal preserved as-is
                i = j
              } else {
                out.push(s[i].toLowerCase())
                i++
              }
            }
            return out.join('')
          })()
          // map Oracle 'searchField' (singular) → designer 'searchFields'
          merged.searchFields = raw.sql?.searchFields || raw.sql?.searchField || []
          // Lowercase all param names (BSS sends them as UPPERCASE)
          merged.params = Array.isArray(raw.sql?.params)
            ? raw.sql.params
                .map((p: any) => typeof p === 'string' ? p.toLowerCase() : (p?.paramName ?? '').toLowerCase())
                .filter(Boolean)
            : []
          return merged
        })(),
        // exprMode — old schema uses 'none' as string, new uses undefined
        exprMode: raw.exprMode === 'none' ? 'none' : (raw.exprMode || 'none'),
        amountCurrency: raw.amountCurrency || undefined,
        isCalculated: raw.isCalculated !== false,  // default true
        // status — default to 'none' if missing
        status: raw.status || 'none',
        events: raw.events || {},
        popevents: raw.popevents || {},
      })

      // ── Normalize a document ───────────────────────────────────────────────
      const normalizeDocs = (rawDocs: any[]): IDocumentData[] =>
        rawDocs.map((doc: any) => {
          const tScreen = (doc.tScreen || formName).trim()
          const dcname = doc.name || 'dc1'

          // Build field map keyed by field.key for group item lookup
          const normalizedFields: IField[] = (doc.fields || []).map((f: any) =>
            normalizeField(f, tScreen, dcname)
          )
          const fieldByKey = new Map<string, IField>(
            normalizedFields.map(f => [String(f.key), f])
          )
          // Also index by field name for items that use name as id
          const fieldByName = new Map<string, IField>(
            normalizedFields.map(f => [f.name, f])
          )

          // Normalize groups — rebuild ContainerItem.field from fieldByKey
          // A repeated group id (older forms) gets a fresh id so each group is its own.
          const seenGroupIds = new Set<string>()
          const normalizedGroups = (doc.groups || []).map((g: any) => ({
            id: (() => {
              const id = g.id && !seenGroupIds.has(String(g.id)) ? String(g.id) : groupId()
              seenGroupIds.add(id)
              return id
            })(),
            title: g.title || 'Default Group',
            showTitle: g.showTitle !== false,
            collapsible: g.collapsible !== false,  // preserve false; undefined/true → true
            type: 'group',           // normalize "container" → "group"
            cols: g.cols || 2,
            mcols: g.mcols,
            tcols: g.tcols,
            styles: g.styles || '',
            items: (g.items || []).map((item: any) => {
              const fld = fieldByKey.get(String(item.id)) || fieldByName.get(item.name || item.id)
              // Determine ContainerItem type from field definition
              const itemType = fld
                ? (() => {
                  if (fld.modeOfEntry === InputType.Select) return 'select'
                  if (fld.modeOfEntry === InputType.AutoGenerate) return 'autogenerated'
                  if (fld.modeOfEntry === InputType.Image) return 'image'
                  if (fld.modeOfEntry === InputType.Fill) return 'fill'
                  if (fld.fieldType === FieldType.date) return 'date'
                  if (fld.fieldType === FieldType.datetime) return 'time'
                  if (fld.fieldType === FieldType.numeric) return 'number'
                  if (fld.fieldType === FieldType.binary) return 'switch'
                  if (fld.multiLine) return 'textarea'
                  if (fld.isPassword) return 'password'
                  return 'text'
                })()
                : (item.type || 'text')
              return {
                id: String(item.id),
                name: item.name || fld?.name || '',
                type: itemType,
                field: fld,       // ← key fix: embed full field into item
              }
            }).filter((item: any) => !!item.field), // drop items with no matching field
          }))

          // ── Auto-create a default group when schema has fields but no groups ──
          // This happens when a BSS Oracle screen is imported via linkoldapp:
          // the converted scheme carries fields[] but groups[] is always [].
          // Without a group, the designer's left panel shows DCs but no fields.
          // Fix: synthesize one "Default Group" and populate it with every field.
          let finalGroups = normalizedGroups
          if (finalGroups.length === 0 && normalizedFields.length > 0) {
            const autoGrp = defaultGroup()
            autoGrp.title = 'Default Group'
            autoGrp.cols = doc.noofCol || 2
            autoGrp.items = normalizedFields.map(f => ({
              id:   String(f.key),
              name: f.name,
              type: (() => {
                if (f.modeOfEntry === InputType.Select)        return 'select'
                if (f.modeOfEntry === InputType.AutoGenerate)  return 'autogenerated'
                if (f.modeOfEntry === InputType.Image)         return 'image'
                if (f.modeOfEntry === InputType.Fill)          return 'fill'
                if (f.fieldType   === FieldType.date)          return 'date'
                if (f.fieldType   === FieldType.datetime)      return 'time'
                if (f.fieldType   === FieldType.numeric)       return 'number'
                if (f.fieldType   === FieldType.binary)        return 'switch'
                return 'text'
              })(),
              field: f,
            }))
            finalGroups = [autoGrp]
          }

          return {
            ...defaultDocument(tScreen),
            ...doc,
            tScreen,
            name: dcname,
            caption: doc.caption || dcname,
            tableName: doc.tableName || tScreen,
            asGrid: !!doc.asGrid,
            allowChanges: doc.allowChanges !== false,
            allowEmpty: !!doc.allowEmpty,
            allowNewRow: doc.allowNewRow !== false,
            allowDelRow: doc.allowDelRow !== false,
            asPopGrid: !!doc.asPopGrid,
            fields: normalizedFields,
            groups: finalGroups,
            events: doc.events || {},
            // Explicitly carry dbTriggers so they survive normalization round-trip
            dbTriggers: Array.isArray(doc.dbTriggers) ? doc.dbTriggers : [],
          }
        })

      const loadedDocs = normalizeDocs(src.documents)

      const baseForm: IFormBase = {
        ...defaultFormBase(formName, formCaption),
        ...src,
        name: formName,
        caption: formCaption,
        // Preserve top-level relations (svr, xp etc.) from Oracle schema
        relations: Array.isArray(src.relations) ? src.relations : [],
        // Normalize buttons — old schema may have extra buttons like showAttachment
        buttons: {
          showNew: src.buttons?.showNew ?? true,
          showSave: src.buttons?.showSave ?? true,
          showDelete: src.buttons?.showDelete ?? true,
          showSearch: src.buttons?.showSearch ?? true,
          showListView: src.buttons?.showListView ?? true,
          showPrint: src.buttons?.showPrint ?? false,
          showAttachment: src.buttons?.showAttachment ?? false,
          showTask: src.buttons?.showTask ?? false,
          showAiFill: src.buttons?.showAiFill ?? false,   // css-app: 📄 Fill from invoice (AI reads a bill PDF / photo)
        } as any,
        // Normalize events — old schema uses onUserFormXxx keys
        events: src.events || {},
        // Preserve tables[] if present
        tables: Array.isArray(src.tables) ? src.tables : [],
      }

      const firstDoc = loadedDocs[0]
      const firstGroup = firstDoc?.groups?.[0]

      return {
        baseForm,
        dc1: firstDoc || defaultDocument(formName),
        defaultGrp: firstGroup || defaultGroup(),
        allDocs: loadedDocs,
      }
    }

    // Base form — matches TransScreen's FormMeta construction
    const baseForm: IFormBase = {
      ...defaultFormBase(formName, formCaption),
      version: '1.7.0',
      name: formName,
      caption: formCaption,
      id: undefined,
      tscId: undefined,
      createdby: user || 'admin',
      createdon: now,
      updateby: user || 'admin',
      updateon: now,
      mparent: '',
      isSaveAs: false,
      layout: 'default',
      viewMode: 'page',
      buttons: {
        showNew: true,
        showSave: true,
        showDelete: true,
        showSearch: true,
        showListView: true,
        showPrint: false,
        showAttachment: false,
        showTask: false,
      },
    }

    // Default document dc1 — same as TransScreen's addDocument call
    const dc1: IDocumentData = {
      ...defaultDocument(formName),
      name: 'dc1',
      caption: 'Document 1',
      tScreen: formName,
      tableName: formName,   // non-grid → tableName = formName
      dcNo: 1,
      asGrid: false,
      fields: [],
      groups: [],
    }

    // Hidden recid field — matches TransScreen's recid FieldMeta
    const recidKey = `f_${uid()}`
    const recid: IField = {
      key: recidKey,
      id: uid(),
      DocumentTsdocId: undefined,
      tscId: undefined,
      name: 'recid',
      caption: '_recid',
      fieldType: FieldType.numeric,
      fieldWidth: 16,
      fieldDecimal: 0,
      modeOfEntry: InputType.Input,
      defaultValue: undefined,
      hidden: true,
      readonly: true,
      allowEmpty: false,
      allowDuplicate: false,
      allowPos: true,
      expression: undefined,
      validation: '',
      isNew: false,
      multiLine: false,
      wrap: false,
      camera: false,
      cameraFacing: 'back' as 'front' | 'back' | 'both',
      attachPath: undefined,
      imgUpload: false,
      liveDate: false,
      liveSearch: false,
      prefix: undefined,
      radioGroupList: [],
      tableName: formName,
      dcname: 'dc1',
      tScreen: formName,
      saveControl: false,
      selectMode: 'list',
      relations: [],
      relatedFields: [],
      sql: {
        sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '',
        popUpheight: 400, popUpwidth: 600, sourceTable: '',
        searchFields: [], displayField: [], fields: [],
        autoSelect: false, params: [], autoref: false, allowNull: false,
      },
      events: {},
      status: 'none',
    }

    // Default group
    const defaultGrp = defaultGroup()
    defaultGrp.title = 'Default Group'
    defaultGrp.cols = 2

    dc1.fields = [recid]
    dc1.groups = [defaultGrp]

    return { baseForm, dc1, defaultGrp, allDocs: null }
  }

  const { baseForm, dc1, defaultGrp, allDocs } = buildInitialState()

  const [form, setForm] = useState<IFormBase>(baseForm)
  const [docs, setDocs] = useState<IDocumentData[]>(() => {
    if (allDocs) return allDocs
    if (template !== 'grid') return [dc1]
    // New Form → "Header + grid": a grid document for the item rows next to the header
    const grp = defaultGroup()
    grp.title = 'Details'
    const grid: IDocumentData = {
      ...defaultDocument(formName),
      name: 'dc2', caption: 'Details', tScreen: formName, tableName: `${formName}1`,
      dcNo: 2, asGrid: true, fields: [], groups: [grp],
    }
    return [dc1, grid]
  })
  const [activeDoc, setActiveDoc] = useState(0)
  const [activeGroupId, setActiveGroupId] = useState<string | number | null>(
    allDocs ? (allDocs[0]?.groups?.[0]?.id ?? null) : defaultGrp.id
  )
  const [activeField, setActiveField] = useState<IField | null>(null)
  // Delete-field confirmation when other fields depend on it
  const [delAsk, setDelAsk] = useState<{ gid: string | number; key: string; name: string; caption: string; refs: FieldRef[] } | null>(null)
  const isNew = true

  // ── Import Old Version ────────────────────────────────────────────────────
  const importFileRef = React.useRef<HTMLInputElement>(null)
  const handleImportOldVersion = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const raw = JSON.parse(ev.target?.result as string)
        // Support both { data: {...} } wrapper and bare schema
        const json = raw?.data ?? raw
        if (!json?.documents) { alert('Invalid form schema — missing documents array.'); return }
        const { baseForm: newForm, allDocs: newDocs, dc1: newDc1, defaultGrp: newGrp } = buildInitialState(json)
        setForm(newForm)
        setDocs(newDocs || [newDc1])
        setActiveDoc(0)
        setActiveGroupId(newDocs?.[0]?.groups?.[0]?.id ?? newGrp.id)
        setActiveField(null)
      } catch (err) {
        alert('Failed to parse JSON file.')
      }
    }
    reader.readAsText(file)
    // Reset so same file can be re-imported
    e.target.value = ''
  }

  // ── Group edit modal state ────────────────────────────────────────────────
  const [groupEditId, setGroupEditId] = useState<string | number | null>(null)
  const [groupDraft, setGroupDraft] = useState<Partial<import('../../../types/form').ContainerType>>({})

  const [isNewGroup, setIsNewGroup] = useState(false)

  const openGroupEdit = (e: React.MouseEvent, group: import('../../../types/form').ContainerType) => {
    e.stopPropagation()
    setIsNewGroup(false)
    setGroupDraft({
      title: group.title,
      showTitle: group.showTitle ?? false,
      collapsible: group.collapsible !== false,   // preserve saved value; default true
      cols: group.cols ?? 4,
      mcols: group.mcols ?? undefined,
      tcols: group.tcols ?? undefined,
      styles: group.styles ?? '',
    })
    setGroupEditId(group.id)
  }

  // "Add Group" button → opens modal with blank draft, no group created yet
  const openNewGroup = () => {
    const g = defaultGroup()
    setIsNewGroup(true)
    setGroupDraft({
      title: '',
      showTitle: false,
      collapsible: true,
      cols: 4,
      mcols: undefined,
      tcols: undefined,
      styles: '',
    })
    setGroupEditId(g.id)
    // Store temp group so saveGroupEdit can push it
    setDocs(p => p.map((d, i) => i !== activeDoc ? d : {
      ...d, groups: [...d.groups, g],
    }))
    setActiveGroupId(g.id)
  }

  const saveGroupEdit = () => {
    if (!groupEditId) return
    setDocs(p => p.map((d, i) => i !== activeDoc ? d : {
      ...d,
      groups: d.groups.map(g => g.id === groupEditId ? { ...g, ...groupDraft } : g),
    }))
    setGroupEditId(null)
    setIsNewGroup(false)
  }

  const cancelGroupEdit = () => {
    // If it was a new group, remove it on cancel
    if (isNewGroup && groupEditId) {
      setDocs(p => p.map((d, i) => i !== activeDoc ? d : {
        ...d, groups: d.groups.filter(g => g.id !== groupEditId),
      }))
      setActiveGroupId(null)
    }
    setGroupEditId(null)
    setIsNewGroup(false)
  }

  const [topTab, setTopTab] = useState('Documents')
  const [copyToModal, setCopyToModal] = useState(false)
  const [copyToNewName, setCopyToNewName] = useState('')
  const [copyToNewCaption, setCopyToNewCaption] = useState('')
  const [copyToLoading, setCopyToLoading] = useState(false)
  const [copyToError, setCopyToError] = useState('')
  const [isCopyForm, setIsCopyForm] = useState(() => !!(initialData as any)?._isCopy)  // true when opened via Copy To
  const [saveAsModal, setSaveAsModal] = useState(false)
  const [saveAsName, setSaveAsName] = useState('')
  const [saveAsCaption, setSaveAsCaption] = useState('')
  const [saveAsLoading, setSaveAsLoading] = useState(false)
  const [saveAsError, setSaveAsError] = useState('')
  const [docSubTab, setDocSubTab] = useState('Fields')
  const [fieldTab, setFieldTab] = useState('Field Info')

  const TOP_TABS = TOP_TABS_BASE



  const doc = docs[activeDoc]

  // ── Document ops ─────────────────────────────────────────────────────────────
  const addDoc = () => {
    const d = defaultDocument(formName)
    const idx = docs.length
    d.name = `dc${idx + 1}`
    d.caption = `Document ${idx + 1}`
    // First non-grid DC uses formName; subsequent DCs need their own table name
    // Default to dc name so it's visible in Properties and developer can rename
    const hasHeader = docs.some(doc => !doc.asGrid)
    d.tableName = hasHeader ? d.name : formName
    setDocs(p => [...p, d])
    setActiveDoc(docs.length)
    setActiveField(null)
    setActiveGroupId(d.groups[0]?.id ?? null)
  }

  const updateDoc = (patch: Partial<IDocumentData>) =>
    setDocs(p => p.map((d, i) => i === activeDoc ? { ...d, ...patch } : d))

  // ── Group ops ─────────────────────────────────────────────────────────────────
  const addGroup = () => {
    const g = defaultGroup()
    updateDoc({ groups: [...doc.groups, g] })
    setActiveGroupId(g.id)
  }

  const renameGroup = (id: string | number, title: string) =>
    updateDoc({ groups: doc.groups.map(g => g.id === id ? { ...g, title } : g) })

  const deleteGroup = (id: string | number) => {
    updateDoc({ groups: doc.groups.filter(g => g.id !== id) })
    if (activeGroupId === id) { setActiveGroupId(null); setActiveField(null) }
  }

  // ── Field type dropdown state ───────────────────────────────────────────────
  // afterKey: opened by right-clicking a field → the new field goes right below it (else at the end of the group)
  const [fieldDropdown, setFieldDropdown] = useState<{ gid: string | number; x: number; y: number; openUp: boolean; afterKey?: string } | null>(null)
  // Right-click in the field list → the Add Field menu at the mouse
  const openFieldMenuAt = (e: React.MouseEvent, gid: string | number, afterKey?: string) => {
    e.preventDefault(); e.stopPropagation()
    const openUp = window.innerHeight - e.clientY < 340
    setFieldDropdown({ gid, x: Math.min(e.clientX, window.innerWidth - 200), y: e.clientY, openUp, afterKey })
  }

  // ── Field name search (across all docs) ─────────────────────────────────────
  const [fieldSearch, setFieldSearch] = useState('')
  const fieldDropdownRef = useRef<HTMLDivElement | null>(null)

  // Close field-type dropdown on outside click (capture phase)
  useEffect(() => {
    if (!fieldDropdown) return
    const handler = (e: MouseEvent) => {
      if (fieldDropdownRef.current && !fieldDropdownRef.current.contains(e.target as Node)) {
        setFieldDropdown(null)
      }
    }
    document.addEventListener('click', handler, true)
    return () => document.removeEventListener('click', handler, true)
  }, [fieldDropdown])

  // ── Move-to-group dropdown: { fieldKey, fromGid } ────────────────────────────
  const [moveFieldPopup, setMoveFieldPopup] = useState<{ fieldKey: string; fromGid: string | number; x: number; y: number } | null>(null)
  const moveFieldPopupRef = useRef<HTMLDivElement | null>(null)

  // Close move-popup on outside click
  useEffect(() => {
    if (!moveFieldPopup) return
    const handler = (e: MouseEvent) => {
      if (moveFieldPopupRef.current && !moveFieldPopupRef.current.contains(e.target as Node)) {
        setMoveFieldPopup(null)
      }
    }
    // Use capture phase so it fires before stopPropagation on children
    document.addEventListener('click', handler, true)
    return () => document.removeEventListener('click', handler, true)
  }, [moveFieldPopup])

  const moveFieldToGroup = (fieldKey: string, fromGid: string | number, toGid: string | number) => {
    if (fromGid === toGid) { setMoveFieldPopup(null); return }
    const groups = doc.groups.map(g => ({ ...g, items: [...g.items] }))
    let movedItem: ContainerItem | null = null
    const srcGroup = groups.find(g => g.id === fromGid)
    if (srcGroup) {
      const idx = srcGroup.items.findIndex(it => String(it.id) === fieldKey)
      if (idx !== -1) { [movedItem] = srcGroup.items.splice(idx, 1) }
    }
    if (movedItem) {
      const dstGroup = groups.find(g => g.id === toGid)
      if (dstGroup) {
        dstGroup.items.push(movedItem)
        // Auto-expand the destination group
        setActiveGroupId(toGid)
      }
    }
    updateDoc({ groups })
    setMoveFieldPopup(null)
  }

  // ── Drag state: groups ────────────────────────────────────────────────────────
  const [dragGroupId, setDragGroupId] = useState<string | number | null>(null)
  const [overGroupId, setOverGroupId] = useState<string | number | null>(null)
  const [groupDropPos, setGroupDropPos] = useState<'before' | 'after' | null>(null)

  // ── Drag state: doc tabs ──────────────────────────────────────────────────────
  const [dragDocIdx, setDragDocIdx] = useState<number | null>(null)
  const [overDocIdx, setOverDocIdx] = useState<number | null>(null)
  const [docDropPos, setDocDropPos] = useState<'before' | 'after' | null>(null)

  const resetDocDrag = () => { setDragDocIdx(null); setOverDocIdx(null); setDocDropPos(null) }

  const handleDocTabDrop = () => {
    if (dragDocIdx === null || overDocIdx === null || !docDropPos || dragDocIdx === overDocIdx) { resetDocDrag(); return }
    const next = [...docs]
    const [moved] = next.splice(dragDocIdx, 1)
    const insertAt = docDropPos === 'before' ? overDocIdx : overDocIdx + 1
    next.splice(dragDocIdx < overDocIdx ? insertAt - 1 : insertAt, 0, moved)
    setDocs(next)
    // keep active doc pointing to same document
    const newActive = next.findIndex(d => d.id === docs[activeDoc].id)
    setActiveDoc(newActive === -1 ? 0 : newActive)
    resetDocDrag()
  }

  // ── Drag state: fields ────────────────────────────────────────────────────────
  // dragFieldKey: key of field being dragged
  // dragFieldGid: which group the drag started from
  // overFieldKey / overFieldGid: current hover target
  // fieldDropPos: 'before' | 'after'
  const [dragFieldKey, setDragFieldKey] = useState<string | null>(null)
  const [dragFieldGid, setDragFieldGid] = useState<string | number | null>(null)
  const [overFieldKey, setOverFieldKey] = useState<string | null>(null)
  const [overFieldGid, setOverFieldGid] = useState<string | number | null>(null)
  const [fieldDropPos, setFieldDropPos] = useState<'before' | 'after' | null>(null)

  const resetGroupDrag = () => { setDragGroupId(null); setOverGroupId(null); setGroupDropPos(null) }
  const resetFieldDrag = () => { setDragFieldKey(null); setDragFieldGid(null); setOverFieldKey(null); setOverFieldGid(null); setFieldDropPos(null) }

  // Move a group to before/after another group
  const handleGroupDrop = () => {
    if (!dragGroupId || !overGroupId || !groupDropPos || dragGroupId === overGroupId) { resetGroupDrag(); return }
    const groups = [...doc.groups]
    const fromIdx = groups.findIndex(g => g.id === dragGroupId)
    const toIdx = groups.findIndex(g => g.id === overGroupId)
    if (fromIdx === -1 || toIdx === -1) { resetGroupDrag(); return }
    const [moved] = groups.splice(fromIdx, 1)
    const insertAt = groupDropPos === 'before' ? toIdx : toIdx + 1
    groups.splice(fromIdx < toIdx ? insertAt - 1 : insertAt, 0, moved)
    updateDoc({ groups })
    resetGroupDrag()
  }

  // Move a field (across groups or within group)
  const handleFieldDrop = () => {
    if (!dragFieldKey || !overFieldKey || !overFieldGid || !fieldDropPos) { resetFieldDrag(); return }
    if (dragFieldKey === overFieldKey) { resetFieldDrag(); return }

    const groups = doc.groups.map(g => ({ ...g, items: [...g.items] }))

    // Find and remove drag item
    let movedItem: ContainerItem | null = null
    for (const g of groups) {
      const idx = g.items.findIndex(it => String(it.id) === dragFieldKey)
      if (idx !== -1) { [movedItem] = g.items.splice(idx, 1); break }
    }
    if (!movedItem) { resetFieldDrag(); return }

    // Insert near overFieldKey in overFieldGid
    const targetGroup = groups.find(g => g.id === overFieldGid)
    if (!targetGroup) { resetFieldDrag(); return }
    const overIdx = targetGroup.items.findIndex(it => String(it.id) === overFieldKey)
    if (overIdx === -1) {
      targetGroup.items.push(movedItem)
    } else {
      const insertAt = fieldDropPos === 'before' ? overIdx : overIdx + 1
      targetGroup.items.splice(insertAt, 0, movedItem)
    }

    updateDoc({ groups })
    resetFieldDrag()
  }

  const FIELD_TYPES: { label: string; type: ContainerItem['type']; modeOfEntry: InputType; fieldType: FieldType; extra?: Partial<IField> }[] = [
    { label: 'Text', type: 'text', modeOfEntry: InputType.Input, fieldType: FieldType.character, extra: { fieldWidth: 25 } },
    { label: 'Number', type: 'number', modeOfEntry: InputType.Input, fieldType: FieldType.numeric, extra: { fieldWidth: 10, fieldDecimal: 0, defaultValue: 0 } },
    { label: 'Select', type: 'select', modeOfEntry: InputType.Select, fieldType: FieldType.character, extra: { fieldWidth: 25, selectMode: 'list' } },
    { label: 'Switch', type: 'switch', modeOfEntry: InputType.Input, fieldType: FieldType.binary, extra: { fieldWidth: 3, trueCaption: 'Yes', falseCaption: 'No' } },
    { label: 'Date', type: 'date', modeOfEntry: InputType.Input, fieldType: FieldType.date, extra: { dateMode: 'date' } },
    { label: 'Time', type: 'time', modeOfEntry: InputType.Input, fieldType: FieldType.datetime, extra: { dateMode: 'time' } },
    { label: 'Image', type: 'image', modeOfEntry: InputType.Image, fieldType: FieldType.character, extra: { fieldWidth: 255 } },
    { label: 'Button', type: 'button', modeOfEntry: InputType.Input, fieldType: FieldType.character, extra: { fieldWidth: 25, saveControl: false, isActionOnly: true } },
    { label: 'QRCode Reader', type: 'qrcode', modeOfEntry: InputType.Input, fieldType: FieldType.character, extra: { fieldWidth: 25, saveControl: false, isQRReader: true } },
    { label: 'Password', type: 'password', modeOfEntry: InputType.Input, fieldType: FieldType.character, extra: { fieldWidth: 25, isPassword: true } },
    { label: 'TextArea', type: 'textarea', modeOfEntry: InputType.Input, fieldType: FieldType.character, extra: { fieldWidth: 50, multiLine: true } },
    { label: 'Auto Sequence', type: 'autogenerated', modeOfEntry: InputType.AutoGenerate, fieldType: FieldType.character, extra: { fieldWidth: 25, allowDuplicate: false, allowEmpty: false } },
    { label: 'Fill', type: 'fill', modeOfEntry: InputType.Fill, fieldType: FieldType.character, extra: { fieldWidth: 25 } },
  ]

  // ── Field ops ─────────────────────────────────────────────────────────────────
  const addFieldToGroup = (gid: string | number, typeDef: typeof FIELD_TYPES[number], afterKey?: string) => {
    const f = defaultField(formName, doc.name)
    f.fieldType = typeDef.fieldType
    f.modeOfEntry = typeDef.modeOfEntry
    if (typeDef.extra) Object.assign(f, typeDef.extra)
    f.caption = ` ${f.name} Field`
    f.colWith = doc.asGrid ? 10 : 1

    const item: ContainerItem = {
      id: f.key, name: f.name, type: typeDef.type,
      field: f,
    }
    updateDoc({
      fields: [...doc.fields, f],
      groups: doc.groups.map(g => {
        if (g.id !== gid) return g
        const at = afterKey ? g.items.findIndex(it => String(it.id) === afterKey) : -1
        return { ...g, items: at >= 0 ? [...g.items.slice(0, at + 1), item, ...g.items.slice(at + 1)] : [...g.items, item] }
      }),
    })
    setActiveField(f)
    setActiveGroupId(gid)
    setFieldDropdown(null)
  }

  const updateField = useCallback((updated: IField) => {
    // ── Sync relations before writing to state (mirrors MobX makeReaction) ──
    // Collect all fields across all docs for SVR param lookup
    setDocs(prev => {
      const allFields = prev.flatMap(d => d.fields)
      // Find which doc owns this field
      const ownerDoc = prev.find(d => d.fields.some(f => f.key === updated.key))
      const dcName = ownerDoc?.name ?? 'dc1'
      const synced = syncFieldRelations(updated, allFields, dcName)

      // ── AutoGenerate Expression/SQL: auto-create docprefix + docSequence fields ──
      let extraFields: IField[] = []
      let extraItems: ContainerItem[] = []
      if (updated.modeOfEntry === 'AutoGenerate' &&
          (updated.agSourceType === 'Expression' || updated.agSourceType === 'SQL')) {
        const fWidth = updated.fieldWidth || 100
        const pfxName = (updated.name || 'doc') + 'prefix'
        const seqName = (updated.name || 'doc') + 'sequence'
        const existingNames = allFields.map(f => f.name)
        // Create docprefix field if not exists
        if (!existingNames.includes(pfxName)) {
          const pf: IField = {
            ...defaultField(formName, dcName),
            name: pfxName, caption: `${updated.caption || updated.name} Prefix`,
            fieldType: FieldType.character, fieldWidth: fWidth, modeOfEntry: InputType.Input,
            hidden: true, saveControl: true,
          }
          extraFields.push(pf)
          extraItems.push({ id: pf.key, name: pf.name, type: 'text', field: pf })
        }
        // Create docSequence field if not exists
        if (!existingNames.includes(seqName)) {
          const sf: IField = {
            ...defaultField(formName, dcName),
            name: seqName, caption: `${updated.caption || updated.name} Sequence`,
            fieldType: FieldType.character, fieldWidth: fWidth, modeOfEntry: InputType.Input,
            hidden: true, saveControl: true,
          }
          extraFields.push(sf)
          extraItems.push({ id: sf.key, name: sf.name, type: 'text', field: sf })
        }
      }


      // Inject extra fields into ownerDoc if needed
      if (extraFields.length && ownerDoc) {
        return prev.map(d => {
          if (d.name !== ownerDoc.name) return d
          const updatedFields = d.fields.map(f => f.key === synced.key ? synced : f)
          const allNewFields = [...updatedFields, ...extraFields.filter(ef => !updatedFields.find(f => f.name === ef.name))]
          const updatedGroups = d.groups.map((g, gi) => gi === 0
            ? { ...g, items: [...g.items.filter(i => !extraItems.find(ei => ei.name === i.name)), ...extraItems.filter(ei => !d.fields.find(f => f.name === ei.name))] }
            : g)
          return { ...d, fields: allNewFields, groups: updatedGroups }
        })
      }
      // First pass: write the synced field
      const docsWithSynced = prev.map(d => ({
        ...d,
        fields: d.fields.map(f => f.key === synced.key ? synced : f),
        groups: d.groups.map(g => ({
          ...g,
          items: g.items.map(item =>
            item.id === synced.key
              ? { ...item, name: synced.name, field: synced }
              : item
          ),
        })),
      }))

      // Second pass: recompute relatedFields for every field.
      // relatedFields = form.relations.filter(r => r.mapField === this.name)
      // Collect ALL relations across all docs after the first pass
      const allRelations = docsWithSynced.flatMap(d => d.fields.flatMap(f => f.relations))

      return docsWithSynced.map(d => ({
        ...d,
        fields: d.fields.map(f => {
          const relatedFields = allRelations.filter(r => r.mapField === f.name)
          // Only update if actually changed (avoid unnecessary re-renders)
          const changed = JSON.stringify(relatedFields) !== JSON.stringify(f.relatedFields)
          return changed ? { ...f, relatedFields } : f
        }),
        groups: d.groups.map(g => ({
          ...g,
          items: g.items.map(item => {
            const fld = item.field
            if (!fld) return item
            const relatedFields = allRelations.filter(r => r.mapField === fld.name)
            const changed = JSON.stringify(relatedFields) !== JSON.stringify(fld.relatedFields)
            return changed ? { ...item, field: { ...fld, relatedFields } } : item
          }),
        })),
      }))
    })
    // Also update activeField
    setActiveField(prev => {
      if (!prev || prev.key !== updated.key) return prev
      return updated
    })
  }, [activeDoc])

  /** Remove the field and every relation that points to it (all DCs); refresh relatedFields. */
  const doDeleteField = (gid: string | number, fieldKey: string) => {
    const victim = doc.fields.find(f => f.key === fieldKey)
    const vname = String(victim?.name ?? '').toLowerCase()
    setDocs(prev => {
      const cleanRel = (rels: any[] | undefined) => (rels ?? []).filter(r =>
        String(r.mapField ?? '').toLowerCase() !== vname && String(r.srcField ?? '').toLowerCase() !== vname)
      const step1 = prev.map((d, i) => {
        const fields = (i === activeDoc ? d.fields.filter(f => f.key !== fieldKey) : d.fields)
          .map(f => ({ ...f, relations: cleanRel(f.relations) }))
        const groups = d.groups.map(g => ({
          ...g,
          items: (i === activeDoc && g.id === gid ? g.items.filter(item => item.id !== fieldKey) : g.items)
            .map(item => item.field ? { ...item, field: { ...item.field, relations: cleanRel(item.field.relations) } } : item),
        }))
        return { ...d, fields, groups }
      })
      // relatedFields = all relations whose mapField is this field (same rule as updateField)
      const allRel = step1.flatMap(d => d.fields.flatMap(f => f.relations ?? []))
      return step1.map(d => ({
        ...d,
        fields: d.fields.map(f => ({ ...f, relatedFields: allRel.filter(r => r.mapField === f.name) })),
        groups: d.groups.map(g => ({ ...g, items: g.items.map(item => item.field
          ? { ...item, field: { ...item.field, relatedFields: allRel.filter(r => r.mapField === item.field!.name) } } : item) })),
      }))
    })
    if (activeField?.key === fieldKey) setActiveField(null)
  }
  const deleteField = (gid: string | number, fieldKey: string) => {
    const victim = doc.fields.find(f => f.key === fieldKey)
    if (!victim) return
    const refs = findFieldReferences(docs, victim.name, victim.key)
    if (!refs.length) { doDeleteField(gid, fieldKey); return }
    setDelAsk({ gid, key: fieldKey, name: victim.name, caption: victim.caption || victim.name, refs })
  }

  // ── Save — assembles full IFormBase matching TransScreen output ──────────────
  const handleSave = () => {
    if (editLock.readOnly) { toast.error(`${editLock.message} — not saved`); return }
    // If this is a Copy To form, validate that all tableNames have been changed from dcname
    if (isCopyForm) {
      const unchanged = docs.filter(doc => (doc.tableName ?? '').trim() === doc.name)
      if (unchanged.length > 0) {
        const names = unchanged.map(d => `"${d.name}"`).join(', ')
        toast.error(`Please change Table Name for: ${names} — table name cannot be same as DC name`)
        return
      }
    }
    // Pre-compute tableName for each doc index so it's consistent across tables + documents:
    // • first non-grid DC → formName (the main header table)
    // • subsequent non-grid DCs → doc.tableName if set, else doc.name
    // • grid DCs → doc.tableName if set, else `${formName}${index}`
    let firstHeaderSeen = false
    const tableNames: string[] = docs.map((doc, index) => {
      if (doc.tableName) return doc.tableName
      if (!doc.asGrid) {
        if (!firstHeaderSeen) { firstHeaderSeen = true; return formName }
        return doc.name   // 2nd+ header DC must have its own table
      }
      return `${formName}${index}`
    })

    // Build tables array
    const tables = docs.map((doc, index) => ({
      tableName: tableNames[index],
      fields: doc.fields.map(f => ({
        ...f, tScreen: formName, tableName: tableNames[index],
      })),
      isGrid: doc.asGrid,
    }))

    // Strip redundant nested field objects from group items.
    // Each item.field is a full copy of the field already in doc.fields[].
    // Keeping only id/name/type/colspan halves the payload size.
    const stripGroupItems = (groups: any[]) => groups.map(g => ({
      ...g,
      items: (g.items || []).map((item: any) => ({
        id:      item.id,
        name:    item.name,
        type:    item.type,
        colspan: item.colspan,
      })),
    }))

    const now = new Date()
    const out: IFormBase = {
      ...form,
      version: '1.7.0',
      documents: docs.map((doc, index) => ({
        ...doc,
        tScreen: formName,
        tableName: tableNames[index],
        groups: stripGroupItems(doc.groups || []),
        fields: doc.fields.map(f => ({
          ...f, tScreen: formName, tableName: tableNames[index],
        })),
      })),
      tables,
      updateby: user || 'admin',
      updateon: now,
    }

    console.group(`📋 Form Save Output — "${out.caption}" [${out.name}]`)
    console.log('version :', out.version)
    console.log('layout  :', out.layout, '| viewMode:', out.viewMode)
    console.log('buttons :', out.buttons)
    console.log('documents:')
    out.documents.forEach((doc, i) => {
      console.group(`  dc[${i}] ${doc.name} — table: "${doc.tableName}" | asGrid: ${doc.asGrid}`)
      console.log('  fields:', doc.fields.map(f => ({
        name: f.name, caption: f.caption,
        type: f.fieldType, mode: f.modeOfEntry,
        width: f.fieldWidth, db: f.saveControl,
        table: f.tableName,
        validation: f.validation,
      })))
      console.log('  groups:', doc.groups.map(g => ({
        id: g.id, title: g.title, cols: g.cols, items: g.items.length,
      })))
      console.groupEnd()
    })
    console.log('tables  :', out.tables)
    console.log('full obj:', out)
    console.groupEnd()

    setIsCopyForm(false)
    const snap = snapRef.current
    setSaving(true)
    Promise.resolve(onSave(out))
      .then((ok: unknown) => { if (ok !== false) { setSavedSnap(snap); setSavedOnce(true) } })
      .finally(() => setSaving(false))
  }

  // Helper used by Copy To — builds the same output as handleSave without saving
  const getFormData = (): any => {
    let result: any = null
    const origOnSave = onSave
    // Temporarily intercept onSave to capture the built form
    try {
      // Re-use handleSave logic by building the output directly
      let firstHeaderSeen = false
      const tableNames: string[] = docs.map((doc, index) => {
        if (doc.tableName) return doc.tableName
        if (!doc.asGrid) {
          if (!firstHeaderSeen) { firstHeaderSeen = true; return formName }
          return doc.name
        }
        return `${formName}${index}`
      })
      const tables = docs.map((doc, index) => ({
        tableName: tableNames[index],
        fields: doc.fields.map(f => ({ ...f, tScreen: formName, tableName: tableNames[index] })),
        isGrid: doc.asGrid,
      }))
      const docsOut = docs.map((doc, index) => ({
        ...doc,
        tScreen: formName,
        tableName: tableNames[index],
        fields: doc.fields.map(f => ({ ...f, tScreen: formName, tableName: tableNames[index] })),
        groups: doc.groups.map(g => ({
          ...g,
          items: g.items.map(item => ({ ...item, field: { ...item.field, tScreen: formName, tableName: tableNames[index] } })),
        })),
      }))
      result = { ...form, name: formName, documents: docsOut, tables }
    } catch (e) { console.error('getFormData error', e) }
    return result
  }


  // ── Unsaved changes · Ctrl+S · More menu ─────────────────────────────────────
  // The designer edits `form` + `docs`. Their JSON is compared with the copy taken once the designer has
  // settled after opening (its first effects adjust the loaded schema) and again after each successful save.
  const snapshot = React.useMemo(() => { try { return JSON.stringify({ form, docs }) } catch { return '' } }, [form, docs])
  const snapRef = useRef(snapshot)
  snapRef.current = snapshot
  const [savedSnap, setSavedSnap] = useState<string | null>(null)
  const [savedOnce, setSavedOnce] = useState(false)
  const [saving, setSaving] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => { const t = setTimeout(() => setSavedSnap(snapRef.current), 800); return () => clearTimeout(t) }, [])
  const dirty = savedSnap !== null && snapshot !== savedSnap
  // browser tab close / reload with unsaved changes → the browser's own "Leave site?" prompt
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])
  const closeDesigner = () => {
    if (dirty && !window.confirm('This form has unsaved changes. Leave without saving?')) return
    onClose()
  }
  // Ctrl+S / ⌘S anywhere in the designer saves (the browser's "Save page" is suppressed)
  const saveRef = useRef<() => void>(() => {})
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveRef.current()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  // ── Clear All Events ──────────────────────────────────────────────────────
  // Clears events on: all fields in every DC, all DC-level events,
  // and the top-level form events object. popevents are intentionally left intact.
  const [clearEventsConfirm, setClearEventsConfirm] = React.useState(false)

  const handleClearAllEvents = () => {
    const clearEvtObj = (evts: Record<string, string>) =>
      Object.fromEntries(Object.keys(evts).map(k => [k, '']))

    setDocs(prev => prev.map(doc => ({
      ...doc,
      events: doc.events ? clearEvtObj(doc.events as Record<string, string>) : {},
      fields: doc.fields.map((f: any) => ({
        ...f,
        events: f.events ? clearEvtObj(f.events as Record<string, string>) : {},
      })),
    })))
    setForm(prev => ({
      ...prev,
      events: prev.events ? clearEvtObj(prev.events as Record<string, string>) : {},
    }))
    setClearEventsConfirm(false)
  }


  saveRef.current = () => { if (!saving) handleSave() }

  // ── Shared styles ─────────────────────────────────────────────────────────────
  const tabStyle = (active: boolean): React.CSSProperties => ({
    padding: '7px 14px', cursor: 'pointer', fontSize: 13,
    fontWeight: active ? 600 : 400,
    color: active ? '#111' : '#6b7280',
    border: 'none', background: 'none',
    borderBottom: active ? '2px solid #111' : '2px solid transparent',
    fontFamily: "'Outfit', sans-serif", whiteSpace: 'nowrap',
  })
  const subTabStyle = (active: boolean): React.CSSProperties => ({
    padding: '5px 14px', cursor: 'pointer', fontSize: 13,
    fontWeight: active ? 600 : 400,
    color: active ? '#111' : '#6b7280',
    border: `1px solid ${active ? '#d1d5db' : 'transparent'}`,
    background: active ? '#fff' : 'none', borderRadius: 6,
    fontFamily: "'Outfit', sans-serif",
  })
  const fTabStyle = (active: boolean): React.CSSProperties => ({
    padding: '6px 14px', cursor: 'pointer', fontSize: 12,
    fontWeight: active ? 600 : 400,
    color: active ? '#111' : '#6b7280',
    border: 'none', background: 'none',
    borderBottom: active ? '2px solid #0747bd' : '2px solid transparent',
    fontFamily: "'Outfit', sans-serif",
  })

  return (
    <div style={{
      position: 'fixed', inset: 0, background: '#fff', zIndex: 500,
      display: 'flex', flexDirection: 'column', fontFamily: "'Outfit', sans-serif",
    }}>

      {/* Phones: one pane at a time in the Fields view, a lighter topbar */}
      <style>{`
        .des-mobile-only { display: none !important; }
        @media (max-width: 767px) {
          .des-mobile-only { display: inline-flex !important; }
          .des-kbd, .des-namebadge, .des-more-label, .des-tabgroup-label { display: none !important; }
          .des-split .des-left { width: 100% !important; border-right: none !important; }
          .des-split[data-hasfield="1"] .des-left { display: none !important; }
          .des-split[data-hasfield="0"] .des-right { display: none !important; }
          .des-right-body { padding: 14px 12px !important; }
        }
      `}</style>
      {/* ── Topbar: back · caption + name + save state │ More ▾ · Save ── */}
      <div style={{
        height: 54, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
        padding: '0 16px', borderBottom: '1px solid #e5e7eb', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <button onClick={closeDesigner} title="Back to the form list" aria-label="Back to the form list" style={{
            width: 32, height: 32, borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer',
            color: '#374151', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}>{DI.back}</button>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontWeight: 700, fontSize: 15, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {formCaption || formName}
              </span>
              <span title="Form name" className="des-namebadge" style={{
                fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: '#475569', background: '#f1f5f9',
                border: '1px solid #e2e8f0', borderRadius: 5, padding: '1px 6px', flexShrink: 0,
              }}>{formName}</span>
              {!initialData && (
                <span style={{ fontSize: 10.5, fontWeight: 700, color: '#1d4ed8', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 5, padding: '1px 6px', flexShrink: 0 }}>NEW</span>
              )}
            </div>
            <div aria-live="polite" style={{ fontSize: 11.5, marginTop: 2, color: dirty ? '#b45309' : '#6b7280', display: 'flex', alignItems: 'center', gap: 5, minHeight: 15 }}>
              {saving ? 'Saving…'
                : dirty ? <><span style={{ width: 7, height: 7, borderRadius: '50%', background: '#f59e0b' }} />Unsaved changes</>
                : savedOnce ? 'All changes saved' : ''}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Clear all events — confirm inline (opened from the More menu) */}
          {clearEventsConfirm && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px 4px 10px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca' }}>
              <span style={{ fontSize: 12, color: '#b91c1c', fontWeight: 600, whiteSpace: 'nowrap' }}>Clear every event handler in this form?</span>
              <button onClick={handleClearAllEvents}
                style={{ padding: '5px 12px', borderRadius: 6, border: 'none', background: '#dc2626', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Clear events</button>
              <button onClick={() => setClearEventsConfirm(false)} autoFocus
                style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Keep</button>
            </div>
          )}

          {/* More ▾ — the less used and the destructive actions, away from Save */}
          <div style={{ position: 'relative' }}>
            <button onClick={() => setMoreOpen(o => !o)} aria-haspopup="menu" aria-expanded={moreOpen} title="More actions"
              style={{
                padding: '7px 12px', borderRadius: 8, border: '1px solid #d1d5db', background: moreOpen ? '#f3f4f6' : '#fff',
                color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'inherit',
              }}><span className="des-more-label">More</span> {DI.chevron}</button>
            {moreOpen && (
              <>
                <div onMouseDown={() => setMoreOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 998 }} />
                <div role="menu" onKeyDown={e => { if (e.key === 'Escape') setMoreOpen(false) }} style={{
                  position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 999, background: '#fff',
                  border: '1px solid #e5e7eb', borderRadius: 10, boxShadow: '0 12px 32px rgba(15,23,42,.14)', padding: 6, minWidth: 240,
                }}>
                  <MenuItem icon={DI.copy} label="Copy To…" hint="Copy this form to a new form name" autoFocus onClick={() => {
                    setMoreOpen(false)
                    setCopyToNewName(''); setCopyToNewCaption(''); setCopyToError(''); setCopyToModal(true)
                  }} />
                  <MenuItem icon={DI.saveAs} label="Save As…" hint="Save a copy under a new name" onClick={() => {
                    setMoreOpen(false)
                    setSaveAsName(''); setSaveAsCaption(''); setSaveAsError(''); setSaveAsModal(true)
                  }} />
                  <div style={{ height: 1, background: '#f1f5f9', margin: '6px 4px' }} />
                  <MenuItem icon={DI.eraser} label="Clear all events" hint="Empty every event handler in fields, DCs and form" danger onClick={() => {
                    setMoreOpen(false); setClearEventsConfirm(true)
                  }} />
                  {onDelete && initialData && (
                    <MenuItem icon={DI.trash} label="Delete form" hint={editLock.readOnly ? editLock.message : 'Delete this form — cannot be undone'} danger
                      disabled={editLock.readOnly} onClick={async () => {
                        setMoreOpen(false)
                        if (!window.confirm(`Delete form "${formCaption || formName}"?\n\nIts data tables are DROPPED (all records) and its CSS records removed. This cannot be undone.\nIf a table cannot be dropped (another table or view depends on it) nothing is deleted.`)) return
                        await onDelete()
                      }} />
                  )}
                </div>
              </>
            )}
          </div>

          <button onClick={handleSave} disabled={editLock.readOnly || saving} title={editLock.readOnly ? editLock.message : 'Save (Ctrl+S)'} style={{
            padding: '7px 16px', borderRadius: 8, border: 'none',
            background: editLock.readOnly ? '#9ca3af' : '#0747bd', color: '#fff', fontSize: 13, fontWeight: 600,
            cursor: editLock.readOnly ? 'not-allowed' : saving ? 'wait' : 'pointer', fontFamily: 'inherit',
            display: 'flex', alignItems: 'center', gap: 7, boxShadow: editLock.readOnly ? 'none' : '0 1px 2px rgba(7,71,189,.3)',
          }}>
            {editLock.readOnly ? DI.lock : DI.save}
            {saving ? 'Saving…' : 'Save'}
            {!editLock.readOnly && <span className="des-kbd" style={{ fontSize: 10.5, fontWeight: 500, opacity: .75, border: '1px solid rgba(255,255,255,.35)', borderRadius: 4, padding: '0 4px' }}>Ctrl S</span>}
          </button>
        </div>
      </div>
      <EditLockBanner lock={editLock} />
      {delAsk && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) setDelAsk(null) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 4000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="dialog" style={{ background: '#fff', borderRadius: 10, width: 'min(620px, 94vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column',
            boxShadow: '0 18px 50px rgba(0,0,0,.3)', fontFamily: 'inherit' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid #e5e7eb' }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#b91c1c' }}>⚠ Delete field "{delAsk.caption}" ({delAsk.name})?</div>
              <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>
                {delAsk.refs.length} other {delAsk.refs.length === 1 ? 'place uses' : 'places use'} this field:
              </div>
            </div>
            <div style={{ overflow: 'auto', padding: '8px 18px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: '#111827' }}>
                <thead><tr style={{ textAlign: 'left', color: '#6b7280' }}>
                  <th style={{ padding: '6px 4px', borderBottom: '1px solid #e5e7eb' }}>DC</th>
                  <th style={{ padding: '6px 4px', borderBottom: '1px solid #e5e7eb' }}>Field</th>
                  <th style={{ padding: '6px 4px', borderBottom: '1px solid #e5e7eb' }}>Uses it in</th>
                </tr></thead>
                <tbody>{delAsk.refs.map((r, i) => (
                  <tr key={i}>
                    <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', fontFamily: 'monospace' }}>{r.dc}</td>
                    <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6' }}><b>{r.caption}</b> <span style={{ color: '#9ca3af', fontFamily: 'monospace' }}>{r.field}</span></td>
                    <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6' }}>
                      {r.uses.map((u, k) => <div key={k} style={{ color: u.startsWith('relation') ? '#374151' : '#b45309' }}>{u.startsWith('relation') ? '🔗 ' : '✎ '}{u}</div>)}
                    </td>
                  </tr>))}
                </tbody>
              </table>
              <div style={{ fontSize: 12, color: '#374151', lineHeight: 1.6, marginTop: 10, background: '#f9fafb', borderRadius: 6, padding: '8px 10px' }}>
                🔗 <b>Relations</b> to "{delAsk.name}" are removed automatically.<br />
                ✎ <b>Expressions, SQL, Fill / AutoGenerate and popup validations</b> still mention "{delAsk.name}" — change them after deleting,
                or they will fail at run time.
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid #e5e7eb' }}>
              <button onClick={() => setDelAsk(null)} autoFocus
                style={{ padding: '7px 16px', borderRadius: 7, border: '1px solid #d1d5db', background: '#fff', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
              <button onClick={() => { const a = delAsk; setDelAsk(null); doDeleteField(a.gid, a.key); toast.success(`Deleted "${a.name}" and its relations`) }}
                style={{ padding: '7px 16px', borderRadius: 7, border: 'none', background: '#dc2626', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Delete field
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Main tabs ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '0 16px', borderBottom: '1px solid #e5e7eb', flexShrink: 0, overflowX: 'auto' }}>
        {TAB_GROUPS.map((g, gi) => (
          <React.Fragment key={g.label}>
            {gi > 0 && <span aria-hidden="true" style={{ width: 1, height: 18, background: '#e5e7eb', margin: '0 8px', flexShrink: 0 }} />}
            <span className="des-tabgroup-label" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: '#9ca3af', padding: '0 4px 0 2px', flexShrink: 0 }}>{g.label}</span>
            {g.tabs.filter(t => TOP_TABS.includes(t)).map(t => <button key={t} style={tabStyle(topTab === t)} onClick={() => setTopTab(t)}>{t}</button>)}
          </React.Fragment>
        ))}
      </div>

      {/* ── Body ── */}
      {topTab === 'Documents' ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

          {/* Doc tabs — draggable to reorder */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 12px', borderBottom: '1px solid #e5e7eb', background: '#fafafa', flexShrink: 0, overflowX: 'auto' }}>
            {docs.map((d, i) => {
              const isActive = activeDoc === i
              const isDragging = dragDocIdx === i
              const isOver = overDocIdx === i
              const dropBefore = isOver && docDropPos === 'before'
              const dropAfter = isOver && docDropPos === 'after'
              return (
                <div
                  key={d.id}
                  draggable
                  onDragStart={e => { e.stopPropagation(); setDragDocIdx(i) }}
                  onDragOver={e => {
                    e.preventDefault(); e.stopPropagation()
                    const rect = e.currentTarget.getBoundingClientRect()
                    setOverDocIdx(i)
                    setDocDropPos((e.clientX - rect.left) < rect.width / 2 ? 'before' : 'after')
                  }}
                  onDrop={e => { e.preventDefault(); e.stopPropagation(); handleDocTabDrop() }}
                  onDragEnd={resetDocDrag}
                  style={{
                    position: 'relative',
                    borderLeft: dropBefore ? '2px solid #0747bd' : '2px solid transparent',
                    borderRight: dropAfter ? '2px solid #0747bd' : '2px solid transparent',
                    borderRadius: 6,
                    opacity: isDragging ? 0.4 : 1,
                    transition: 'opacity .15s',
                    cursor: 'grab',
                    flexShrink: 0,
                  }}
                >
                  <button
                    onClick={() => { setActiveDoc(i); setActiveField(null); setActiveGroupId(docs[i].groups[0]?.id ?? null) }}
                    style={{
                      padding: '4px 14px', borderRadius: 6, cursor: 'pointer', fontSize: 13,
                      border: `1px solid ${isActive ? '#d1d5db' : 'transparent'}`,
                      background: isActive ? '#fff' : 'none',
                      color: isActive ? '#111' : '#6b7280',
                      fontFamily: "'Outfit', sans-serif",
                      fontWeight: isActive ? 600 : 400,
                      userSelect: 'none',
                    }}
                  >
                    {d.name}
                  </button>
                </div>
              )
            })}
            <button onClick={addDoc} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 13, border: '1px dashed #d1d5db', background: 'none', color: '#6b7280', fontFamily: "'Outfit', sans-serif", flexShrink: 0 }}>
              <span style={{ fontSize: 15 }}>⊕</span> Add Document
            </button>
          </div>

          {/* Doc subtabs */}
          <div style={{ display: 'flex', gap: 4, padding: '8px 16px', borderBottom: '1px solid #e5e7eb', background: '#fff', flexShrink: 0 }}>
            {DOC_SUBTABS.map(t => <button key={t} style={subTabStyle(docSubTab === t)} onClick={() => setDocSubTab(t)}>{t}</button>)}
          </div>

          {/* Split */}
          {docSubTab === 'Fields' ? (
            <div className="des-split" data-hasfield={activeField ? '1' : '0'} style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

              {/* Left: groups */}
              <div className="des-left" style={{ width: 520, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

                {/* Search bar */}
                <div style={{ padding: '8px 10px 6px', borderBottom: '1px solid #f3f4f6', flexShrink: 0, background: '#fff' }}>
                  <div style={{ position: 'relative' }}>
                    <svg style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                      width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                    </svg>
                    <input
                      value={fieldSearch}
                      onChange={e => setFieldSearch(e.target.value)}
                      placeholder="Search fields across all documents…"
                      style={{
                        width: '100%', boxSizing: 'border-box',
                        padding: '6px 28px 6px 28px',
                        border: '1px solid #e5e7eb', borderRadius: 7,
                        fontSize: 12, color: '#374151', background: '#f9fafb',
                        outline: 'none', fontFamily: "'Outfit', sans-serif",
                      }}
                      onFocus={e => { e.currentTarget.style.borderColor = '#0747bd'; e.currentTarget.style.background = '#fff' }}
                      onBlur={e => { e.currentTarget.style.borderColor = '#e5e7eb'; e.currentTarget.style.background = '#f9fafb' }}
                    />
                    {fieldSearch && (
                      <button onClick={() => setFieldSearch('')} style={{
                        position: 'absolute', right: 7, top: '50%', transform: 'translateY(-50%)',
                        background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af',
                        padding: 2, display: 'flex', alignItems: 'center', fontSize: 14, lineHeight: 1,
                      }}>✕</button>
                    )}
                  </div>
                </div>

                {/* Search results panel */}
                {fieldSearch.trim() ? (() => {
                  const q = fieldSearch.trim().toLowerCase()
                  type Hit = { docIdx: number; docName: string; groupTitle: string; gid: string | number; field: IField }
                  const hits: Hit[] = []
                  docs.forEach((d, di) => {
                    d.groups.forEach(g => {
                      g.items.forEach(item => {
                        const fld = d.fields.find(f => f.key === String(item.id) || f.name === String(item.id))
                        if (!fld) return
                        if (fld.name.toLowerCase().includes(q) || fld.caption.toLowerCase().includes(q)) {
                          hits.push({ docIdx: di, docName: d.name, groupTitle: g.title, gid: g.id, field: fld })
                        }
                      })
                    })
                  })
                  return (
                    <div style={{ flex: 1, overflowY: 'auto', padding: '6px 8px' }}>
                      {hits.length === 0 ? (
                        <div style={{ padding: '24px 0', textAlign: 'center', color: '#9ca3af', fontSize: 12, fontFamily: "'Outfit', sans-serif" }}>
                          No fields match "{fieldSearch}"
                        </div>
                      ) : (
                        <>
                          <div style={{ fontSize: 10, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace", fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', padding: '2px 4px 6px' }}>
                            {hits.length} result{hits.length !== 1 ? 's' : ''}
                          </div>
                          {hits.map((hit, idx) => (
                            <div
                              key={idx}
                              onClick={() => {
                                setActiveDoc(hit.docIdx)
                                setActiveGroupId(hit.gid)
                                setActiveField(hit.field)
                                setFieldSearch('')
                              }}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 8,
                                padding: '7px 10px', borderRadius: 7, cursor: 'pointer',
                                marginBottom: 2, border: '1px solid transparent',
                              }}
                              onMouseEnter={e => { e.currentTarget.style.background = '#eff6ff'; e.currentTarget.style.borderColor = '#dbeafe' }}
                              onMouseLeave={e => { e.currentTarget.style.background = 'none'; e.currentTarget.style.borderColor = 'transparent' }}
                            >
                              {/* DC badge */}
                              <span style={{
                                flexShrink: 0, fontSize: 10, fontWeight: 700, color: '#0747bd',
                                background: 'rgba(7,71,189,.08)', borderRadius: 4,
                                padding: '2px 5px', fontFamily: "'JetBrains Mono', monospace",
                              }}>{hit.docName}</span>
                              {/* Field info */}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, fontFamily: "'JetBrains Mono', monospace", color: '#111', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {hit.field.name}
                                  <span style={{ color: '#9ca3af', marginLeft: 4 }}>· {hit.field.caption}</span>
                                </div>
                                <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 1, fontFamily: "'Outfit', sans-serif", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {hit.groupTitle}
                                </div>
                              </div>
                              {/* Mode badge */}
                              <span style={{ flexShrink: 0, fontSize: 10, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{hit.field.modeOfEntry}</span>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )
                })() : (
                <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
                  {doc?.groups.map(group => {
                    const isGroupOver = overGroupId === group.id
                    const groupBorderTop = isGroupOver && groupDropPos === 'before' ? '2px solid #0747bd' : '2px solid transparent'
                    const groupBorderBottom = isGroupOver && groupDropPos === 'after' ? '2px solid #0747bd' : '2px solid transparent'

                    return (
                      <div key={group.id} style={{ marginBottom: 4 }}>
                        {/* Group row */}
                        <div
                          draggable
                          onDragStart={e => { e.stopPropagation(); setDragGroupId(group.id); setOverGroupId(null) }}
                          onDragOver={e => {
                            e.preventDefault(); e.stopPropagation()
                            const rect = e.currentTarget.getBoundingClientRect()
                            const pos = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                            setOverGroupId(group.id); setGroupDropPos(pos)
                          }}
                          onDrop={e => { e.preventDefault(); e.stopPropagation(); handleGroupDrop() }}
                          onDragEnd={resetGroupDrag}
                          onClick={() => setActiveGroupId(activeGroupId === group.id ? null : group.id)}
                          onContextMenu={e => openFieldMenuAt(e, group.id)}
                          style={{
                            display: 'flex', alignItems: 'center', padding: '7px 10px',
                            background: dragGroupId === group.id ? 'rgba(0,0,0,.04)' : '#f9fafb',
                            borderRadius: activeGroupId === group.id ? '6px 6px 0 0' : 6,
                            border: '1px solid #e5e7eb',
                            borderTop: groupBorderTop,
                            borderBottom: groupBorderBottom,
                            cursor: 'grab',
                            opacity: dragGroupId === group.id ? 0.45 : 1,
                            userSelect: 'none',
                            boxSizing: 'border-box',
                          }}
                        >
                          <span style={{ color: '#c0c5ce', fontSize: 14, marginRight: 4, cursor: 'grab' }}>⠿</span>
                          <span style={{ color: '#9ca3af', fontSize: 11, marginRight: 6 }}>{activeGroupId === group.id ? '▾' : '▸'}</span>
                          <span style={{ fontWeight: 500, fontSize: 13, flex: 1, color: 'black' }}>{group.title}</span>
                          <span style={{ fontSize: 11, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace", marginRight: 8 }}>{group.items.length}</span>

                          {/* Add field — dropdown (portal) */}
                          <div style={{ position: 'relative' }} onMouseDown={e => e.stopPropagation()}>
                            <button
                              onClick={e => {
                                e.stopPropagation()
                                const rect = e.currentTarget.getBoundingClientRect()
                                const spaceBelow = window.innerHeight - rect.bottom
                                const openUp = spaceBelow < 320
                                setFieldDropdown(prev => prev?.gid === group.id ? null : { gid: group.id, x: rect.left, y: openUp ? rect.top : rect.bottom + 4, openUp })
                              }}
                              title="Add field"
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: 17, padding: '0 5px', lineHeight: 1 }}
                            >+</button>
                          </div>

                          {/* Edit group */}
                          <button onClick={e => openGroupEdit(e, group)} title="Edit group"
                            onMouseDown={e => e.stopPropagation()}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', padding: '0 5px', display: 'flex', alignItems: 'center' }}>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                            </svg>
                          </button>

                          {/* Delete group */}
                          <button onClick={e => { e.stopPropagation(); deleteGroup(group.id) }} title="Delete"
                            onMouseDown={e => e.stopPropagation()}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', padding: '0 5px', display: 'flex', alignItems: 'center' }}
                            onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                            onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                              <path d="M10 11v6" /><path d="M14 11v6" /><path d="M9 6V4h6v2" />
                            </svg>
                          </button>
                        </div>

                        {/* Fields in group */}
                        {activeGroupId === group.id && (
                          <div
                            style={{ border: '1px solid #e5e7eb', borderTop: 'none', borderRadius: '0 0 6px 6px', overflow: 'hidden', minHeight: 40 }}
                            onContextMenu={e => openFieldMenuAt(e, group.id)}
                            onDragOver={e => {
                              // Allow drop on empty group area
                              if (group.items.length === 0) { e.preventDefault(); setOverFieldGid(group.id); setOverFieldKey('__empty__') }
                            }}
                            onDrop={e => {
                              if (group.items.length === 0 && dragFieldKey) {
                                e.preventDefault()
                                // Drop into empty group — append
                                const groups = doc.groups.map(g => ({ ...g, items: [...g.items] }))
                                let movedItem: ContainerItem | null = null
                                for (const g of groups) {
                                  const idx = g.items.findIndex(it => String(it.id) === dragFieldKey)
                                  if (idx !== -1) { [movedItem] = g.items.splice(idx, 1); break }
                                }
                                if (movedItem) {
                                  const tg = groups.find(g => g.id === group.id)
                                  tg?.items.push(movedItem)
                                  updateDoc({ groups })
                                }
                                resetFieldDrag()
                              }
                            }}
                          >
                            {group.items.length === 0 ? (
                              <div style={{
                                padding: '12px 16px', fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic',
                                background: overFieldGid === group.id ? 'rgba(7,71,189,.05)' : 'transparent',
                                border: overFieldGid === group.id ? '2px dashed #0747bd' : '2px dashed transparent',
                                borderRadius: '0 0 6px 6px',
                              }}>
                                No fields — click + or right-click to add, or drag here
                              </div>
                            ) : group.items.map(item => {
                              const fld = doc.fields.find(f => f.key === item.id)
                              if (!fld) return null
                              const isFieldOver = overFieldKey === String(item.id) && overFieldGid === group.id
                              const fieldBorderTop = isFieldOver && fieldDropPos === 'before' ? '2px solid #0747bd' : '2px solid transparent'
                              const fieldBorderBottom = isFieldOver && fieldDropPos === 'after' ? '2px solid #0747bd' : '2px solid transparent'

                              return (
                                <div key={item.id}
                                  draggable
                                  onDragStart={e => {
                                    e.stopPropagation()
                                    setDragFieldKey(String(item.id))
                                    setDragFieldGid(group.id)
                                    setOverFieldKey(null); setOverFieldGid(null)
                                  }}
                                  onDragOver={e => {
                                    e.preventDefault(); e.stopPropagation()
                                    const rect = e.currentTarget.getBoundingClientRect()
                                    const pos = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after'
                                    setOverFieldKey(String(item.id))
                                    setOverFieldGid(group.id)
                                    setFieldDropPos(pos)
                                  }}
                                  onDrop={e => { e.preventDefault(); e.stopPropagation(); handleFieldDrop() }}
                                  onDragEnd={resetFieldDrag}
                                  onClick={() => setActiveField(fld)}
                                  onContextMenu={e => openFieldMenuAt(e, group.id, String(item.id))}
                                  style={{
                                    display: 'flex', alignItems: 'center', gap: 10,
                                    padding: '8px 12px', cursor: 'grab', fontSize: 13,
                                    background: dragFieldKey === String(item.id)
                                      ? 'rgba(0,0,0,.03)'
                                      : activeField?.key === item.id ? 'rgba(7,71,189,.06)' : '#fff',
                                    borderTop: fieldBorderTop,
                                    borderBottom: fieldBorderBottom,
                                    borderLeft: activeField?.key === item.id ? '3px solid #0747bd' : '3px solid transparent',
                                    opacity: dragFieldKey === String(item.id) ? 0.4 : 1,
                                    userSelect: 'none',
                                    boxSizing: 'border-box',
                                    transition: 'background .08s',
                                  }}
                                >
                                  <span style={{ color: '#c0c5ce', fontSize: 11, cursor: 'grab', flexShrink: 0 }}>⠿</span>
                                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: '#374151', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fld.name}-{fld.caption}</span>
                                  <span style={{ fontSize: 10, color: '#374151', fontFamily: "'JetBrains Mono', monospace", flexShrink: 0 }}>{fld.modeOfEntry}</span>

                                  {/* Move to Group button */}
                                  {doc.groups.length > 1 && (
                                    <div
                                      ref={moveFieldPopup?.fieldKey === String(item.id) ? moveFieldPopupRef : undefined}
                                      style={{ position: 'relative', flexShrink: 0 }}
                                    >
                                      <button
                                        title="Move to group"
                                        onMouseDown={e => e.stopPropagation()}
                                        onClick={e => {
                                          e.stopPropagation()
                                          const key = String(item.id)
                                          if (moveFieldPopup?.fieldKey === key) {
                                            setMoveFieldPopup(null)
                                          } else {
                                            const rect = e.currentTarget.getBoundingClientRect()
                                            setMoveFieldPopup({ fieldKey: key, fromGid: group.id, x: rect.right, y: rect.bottom + 4 })
                                          }
                                        }}
                                        style={{
                                          background: moveFieldPopup?.fieldKey === String(item.id) ? 'rgba(7,71,189,.08)' : 'none',
                                          border: moveFieldPopup?.fieldKey === String(item.id) ? '1px solid rgba(7,71,189,.3)' : '1px solid transparent',
                                          borderRadius: 4,
                                          cursor: 'pointer',
                                          color: moveFieldPopup?.fieldKey === String(item.id) ? '#0747bd' : '#9ca3af',
                                          padding: '2px 5px', fontSize: 13, display: 'flex', alignItems: 'center',
                                        }}
                                        onMouseEnter={e => {
                                          if (moveFieldPopup?.fieldKey !== String(item.id)) {
                                            e.currentTarget.style.color = '#0747bd'
                                            e.currentTarget.style.background = 'rgba(7,71,189,.06)'
                                            e.currentTarget.style.borderColor = 'rgba(7,71,189,.2)'
                                          }
                                        }}
                                        onMouseLeave={e => {
                                          if (moveFieldPopup?.fieldKey !== String(item.id)) {
                                            e.currentTarget.style.color = '#9ca3af'
                                            e.currentTarget.style.background = 'none'
                                            e.currentTarget.style.borderColor = 'transparent'
                                          }
                                        }}
                                      >
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                          <path d="M5 9l-3 3 3 3"/><path d="M19 9l3 3-3 3"/><path d="M2 12h20"/>
                                        </svg>
                                      </button>
                                    </div>
                                  )}

                                  <button
                                    onClick={e => { e.stopPropagation(); deleteField(group.id, String(item.id)) }}
                                    onMouseDown={e => e.stopPropagation()}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'black', fontSize: 13, padding: '0 2px', flexShrink: 0 }}
                                    onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
                                    onMouseLeave={e => e.currentTarget.style.color = 'black'}
                                  >✕</button>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                )}

                {/* Add Group */}
                <div style={{ padding: 12, borderTop: '1px solid #e5e7eb', flexShrink: 0 }}>
                  <button onClick={openNewGroup} style={{ width: '100%', padding: 10, borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif", background: '#374151', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                    <span style={{ fontSize: 16 }}>≡</span> Add Group
                  </button>
                </div>
              </div>

              {/* Right: Field inspector */}
              <div className="des-right" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                {activeField ? (
                  <>
                    <div style={{ padding: '12px 20px', borderBottom: '1px solid #e5e7eb', fontWeight: 700, fontSize: 16, color: '#111', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      {/* phones: back to the field list */}
                      <button className="des-mobile-only" onClick={() => setActiveField(null)} aria-label="Back to the field list" style={{
                        alignItems: 'center', gap: 4, padding: '4px 8px', borderRadius: 7, border: '1px solid #e5e7eb', background: '#fff',
                        color: '#374151', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
                      }}>{DI.back} Fields</button>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeField.caption} ({activeField.name})</span>
                    </div>
                    <div style={{ display: 'flex', gap: 2, padding: '0 16px', borderBottom: '1px solid #e5e7eb', flexShrink: 0, overflowX: 'auto' }}>
                      {FIELD_TABS.filter(t => {
                        if (t === 'Data Source') return activeField.modeOfEntry === InputType.Select
                        if (t === 'Events') return !!form.advancedMode
                        if (t === 'Pop Events') return !!activeField.allowSubButton
                        return true
                      }).map(t => <button key={t} style={fTabStyle(fieldTab === t)} onClick={() => setFieldTab(t)}>{t}</button>)}
                    </div>
                    <div className="des-right-body" style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
                      {fieldTab === 'Field Info' && <FieldInfoPanel field={activeField} onChange={updateField} docs={docs} fieldKey={activeField.key} traceOn={!!(form as any).trace} />}
                      {fieldTab === 'Appearance' && <AppearancePanel field={activeField} onChange={updateField} docs={docs} />}
                      {fieldTab === 'Data Source' && <DataSourcePanel field={activeField} onChange={updateField} docs={docs} />}
                      {fieldTab === 'Expression' && <ExpressionPanel field={activeField} onChange={updateField} docs={docs} />}
                      {fieldTab === 'Validation' && <ValidationPanel field={activeField} onChange={updateField} />}
                      {fieldTab === 'Events' && <EventsPanel field={activeField} onChange={updateField} />}
                      {fieldTab === 'Pop Events' && <PopEventsPanel field={activeField} onChange={updateField} />}
                      {fieldTab === 'Styles' && <FieldStylesPanel field={activeField} onChange={updateField} />}
                    </div>
                  </>
                ) : (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d1d5db', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 36 }}>◈</div>
                    <div style={{ fontSize: 13 }}>Select a field to inspect</div>
                  </div>
                )}
              </div>
            </div>
          ) : docSubTab === 'Properties' ? (
            <DCPropertiesPanel doc={doc} docs={docs} setDocs={setDocs} activeDoc={activeDoc} advancedMode={!!form.advancedMode} />
          ) : (
            /* ── Document Styles — JSON editor ── */
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '16px 20px', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Document Styles — <span style={{ fontFamily: "'JetBrains Mono', monospace", color: '#6b7280', textTransform: 'none', fontWeight: 400 }}>{doc?.name}</span>
                </div>
                <div style={{ fontSize: 11, color: '#9ca3af' }}>JSON object · e.g. <code style={{ fontFamily: "'JetBrains Mono', monospace" }}>{`{ "gridTemplateColumns": "30% 1fr" }`}</code></div>
              </div>
              <div style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', minHeight: 0 }}>
                <MonacoEditor
                  height="100%"
                  language="json"
                  theme="vs"
                  value={normalizeStylesJson(doc?.styles)}
                  onChange={v => setDocs(p => p.map((d, i) => i === activeDoc ? { ...d, styles: v ?? '' } : d))}
                  options={{
                    fontSize: 13,
                    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                    fontLigatures: true,
                    lineNumbers: 'on',
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    wordWrap: 'on',
                    tabSize: 2,
                    automaticLayout: true,
                    padding: { top: 12, bottom: 12 },
                    renderLineHighlight: 'line',
                    scrollbar: { verticalScrollbarSize: 6 },
                    fixedOverflowWidgets: true,
                    formatOnPaste: true,
                  }}
                />
              </div>
            </div>
          )}
        </div>
      ) : topTab === 'Properties' ? (
        <PropertiesPanel form={form} onChange={setForm} layouts={LAYOUTS} viewModes={VIEW_MODES} docs={docs} />
      ) : topTab === 'Schema' ? (
        <SchemaPanel form={form} docs={docs} formName={formName} />
      ) : topTab === 'Action' ? (
        <ActionPanel form={form} onFormChange={setForm} docs={docs} />
      ) : topTab === 'Fill' ? (
        <FillGridPanel form={form} onFormChange={setForm} docs={docs} />
      ) : topTab === 'Post' ? (
        <PostPanel form={form} onFormChange={setForm} docs={docs} />
      ) : topTab === 'Map' ? (
        <MDMapPanel form={form} onFormChange={setForm} docs={docs} />
      ) : topTab === 'Print' ? (
        <PrintTab form={form} onFormChange={setForm} docs={docs} />
      ) : topTab === 'Functions' ? (
        <FunctionsPanel form={form} onFormChange={setForm} />
      ) : topTab === 'Styles' ? (
        <FormStylesPanel form={form} onFormChange={setForm} docs={docs} setDocs={setDocs} />
      ) : topTab === 'Designer' ? (
        <FormLayoutDesigner docs={docs} setDocs={setDocs} form={form} onFormChange={setForm} />
      ) : topTab === 'Visual Designer' ? (
        <VisualDesigner docs={docs} setDocs={setDocs} form={form} onFormChange={setForm} />
      ) : topTab === 'Preview' ? (
        <PreviewPanel form={form} docs={docs} formName={formName} />
      ) : topTab === 'DataStore' ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 32 }}>⊙</div>
          <div style={{ fontSize: 13 }}>DataStore — coming soon</div>
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 32 }}>⊙</div>
          <div style={{ fontSize: 14 }}>{topTab}</div>
        </div>
      )}

      {/* ── Group Edit Modal ────────────────────────────────────────────────── */}
      {groupEditId && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 600,
          background: 'rgba(0,0,0,.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center',
        }} onClick={e => e.target === e.currentTarget && setGroupEditId(null)}>
          <div style={{
            background: '#fff', borderRadius: 12, width: 500,
            boxShadow: '0 24px 64px rgba(0,0,0,.2)', overflow: 'hidden',
            animation: 'grpIn .15s ease',
          }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #e5e7eb' }}>
              <span style={{ fontWeight: 700, fontSize: 16, color: '#111' }}>Add Group</span>
              <button onClick={cancelGroupEdit} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 18, lineHeight: 1 }}>✕</button>
            </div>

            {/* Body */}
            <div style={{ padding: '20px 20px 8px' }}>

              {/* Title */}
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 6 }}>Title</label>
                <input
                  autoFocus
                  value={groupDraft.title ?? ''}
                  onChange={e => setGroupDraft(d => ({ ...d, title: e.target.value }))}
                  style={{ width: '100%', padding: '9px 12px', border: '1px solid #111', borderRadius: 6, fontSize: 13, outline: 'none', boxSizing: 'border-box' as const, fontFamily: "'Outfit', sans-serif", background: '#fff', color: '#111' }}
                />
              </div>

              {/* Show Title + Collapsible toggles — side by side */}
              <div style={{ marginBottom: 18, display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                {/* Show Title */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
                  onClick={() => setGroupDraft(d => ({ ...d, showTitle: !d.showTitle }))}>
                  <div style={{
                    width: 44, height: 24, borderRadius: 12,
                    background: groupDraft.showTitle ? '#111' : '#e5e7eb',
                    position: 'relative', transition: 'background .2s', flexShrink: 0,
                    border: `1px solid ${groupDraft.showTitle ? '#111' : '#d1d5db'}`,
                  }}>
                    <div style={{
                      position: 'absolute', top: 2,
                      left: groupDraft.showTitle ? 21 : 2,
                      width: 18, height: 18, borderRadius: '50%',
                      background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)',
                      transition: 'left .2s',
                    }} />
                  </div>
                  <span style={{ fontSize: 13, color: '#374151', userSelect: 'none' }}>Show Title</span>
                </div>

                {/* Collapsible — default true */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
                  onClick={() => setGroupDraft(d => ({ ...d, collapsible: !(d.collapsible !== false) }))}>
                  <div style={{
                    width: 44, height: 24, borderRadius: 12,
                    background: groupDraft.collapsible !== false ? '#111' : '#e5e7eb',
                    position: 'relative', transition: 'background .2s', flexShrink: 0,
                    border: `1px solid ${groupDraft.collapsible !== false ? '#111' : '#d1d5db'}`,
                  }}>
                    <div style={{
                      position: 'absolute', top: 2,
                      left: groupDraft.collapsible !== false ? 21 : 2,
                      width: 18, height: 18, borderRadius: '50%',
                      background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)',
                      transition: 'left .2s',
                    }} />
                  </div>
                  <span style={{ fontSize: 13, color: '#374151', userSelect: 'none' }}>Collapsible</span>
                </div>
              </div>

              {/* Columns row — Desktop up to 24, Mobile/Tablet up to 12 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14, marginBottom: 18 }}>
                {([
                  { label: 'Columns Desktop', key: 'cols', opts: [1, 2, 3, 4, 6, 8, 10, 12, 16, 24] },
                  { label: 'Columns Mobile', key: 'mcols', opts: [1, 2, 3, 4, 6, 8, 12] },
                  { label: 'Columns Tablet', key: 'tcols', opts: [1, 2, 3, 4, 6, 8, 12] },
                ] as const).map(col => (

                  <div key={col.key}>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#111', marginBottom: 6 }}>{col.label}</label>
                    <div style={{ position: 'relative' }}>
                      <select
                        value={String((groupDraft as any)[col.key] ?? '')}
                        onChange={e => {
                          const v = e.target.value
                          const n = parseInt(v)

                          setGroupDraft(d => ({ ...d, [col.key]: v === '' ? undefined : n }))
                        }}
                        style={{ width: '100%', padding: '8px 28px 8px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 13, appearance: 'none' as const, background: '#fff', cursor: 'pointer', outline: 'none', fontFamily: "'Outfit', sans-serif", color: '#111' }}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                      >
                        <option value="">Select</option>
                        {col.opts.map(n => (
                          <option key={n} value={String(n)}>{n} Column{n > 1 ? 's' : ''}</option>
                        ))}
                      </select>
                      <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 9, color: '#9ca3af' }}>▼</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Styles */}
              <div style={{ marginBottom: 20 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 6 }}>Styles</label>
                <textarea
                  value={groupDraft.styles ?? ''}
                  onChange={e => setGroupDraft(d => ({ ...d, styles: e.target.value }))}
                  rows={5}
                  placeholder="e.g. background: #f9f9f9; padding: 8px;"
                  style={{ width: '100%', padding: '9px 12px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12, fontFamily: "'JetBrains Mono', monospace", resize: 'vertical' as const, outline: 'none', boxSizing: 'border-box' as const, lineHeight: 1.6 }}
                  onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                  onBlur={e => {
                    e.currentTarget.style.borderColor = '#e5e7eb'
                    // Clean newlines embedded inside JSON string values (e.g. "\n#color" → "#color")
                    // This happens when JSON is pasted with line breaks inside string values
                    const raw = e.currentTarget.value
                    try {
                      JSON.parse(raw) // valid JSON — clean it
                      const cleaned = raw.replace(/:\s*"\s*\n\s*/g, ': "').replace(/\n\s*(#)/g, '$1')
                      if (cleaned !== raw) setGroupDraft(d => ({ ...d, styles: cleaned }))
                    } catch { /* not JSON, leave as-is */ }
                  }}
                />
              </div>
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', padding: '12px 20px', borderTop: '1px solid #e5e7eb' }}>
              {/* Move to DC — only show when other DCs exist */}
              {docs.length > 1 && (() => {
                const currentDocIdx = docs.findIndex(d => d.groups.some(g => g.id === groupEditId))
                const otherDocs = docs.filter((_, i) => i !== currentDocIdx)
                return (
                  <div style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: '#6b7280', fontWeight: 500 }}>Move to DC:</span>
                    {otherDocs.map(targetDoc => (
                      <button key={targetDoc.name} onClick={() => {
                        // Find source doc and group
                        const srcDoc = docs[currentDocIdx]
                        const grp = srcDoc.groups.find(g => g.id === groupEditId)
                        if (!grp) return
                        // Find all fields that belong to this group
                        const groupFieldKeys = new Set(grp.items.map(it => String(it.id)))
                        const fieldsToMove = srcDoc.fields.filter(f => groupFieldKeys.has(f.key))
                        // Build updated docs — remove from source, add to target
                        const newDocs = docs.map(d => {
                          if (d.name === srcDoc.name) {
                            return {
                              ...d,
                              groups: d.groups.filter(g => g.id !== groupEditId),
                              fields: d.fields.filter(f => !groupFieldKeys.has(f.key)),
                            }
                          }
                          if (d.name === targetDoc.name) {
                            return {
                              ...d,
                              groups: [...d.groups, { ...grp }],
                              fields: [...d.fields, ...fieldsToMove.map(f => ({ ...f, dcname: targetDoc.name, tableName: targetDoc.tableName }))],
                            }
                          }
                          return d
                        })
                        setDocs(newDocs)
                        setGroupEditId(null)
                      }}
                        style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid #0747bd', background: 'rgba(7,71,189,.06)', color: '#0747bd', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                        onMouseEnter={e => e.currentTarget.style.background = 'rgba(7,71,189,.12)'}
                        onMouseLeave={e => e.currentTarget.style.background = 'rgba(7,71,189,.06)'}
                        title={`Move group "${groupDraft.title}" and all its fields to ${targetDoc.name}`}
                      >
                        → {targetDoc.name}
                      </button>
                    ))}
                  </div>
                )
              })()}
              <button onClick={cancelGroupEdit} style={{ padding: '9px 24px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                onMouseEnter={e => e.currentTarget.style.background = '#f9fafb'}
                onMouseLeave={e => e.currentTarget.style.background = '#fff'}
              >
                Close
              </button>
              <button onClick={saveGroupEdit} style={{ padding: '9px 24px', borderRadius: 8, border: 'none', background: '#111', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                onMouseEnter={e => e.currentTarget.style.background = '#374151'}
                onMouseLeave={e => e.currentTarget.style.background = '#111'}
              >
                Save changes
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes grpIn { from { opacity:0; transform:scale(.96) translateY(-6px) } to { opacity:1; transform:scale(1) translateY(0) } }
        select option { background:#fff; color:#111; }
      `}</style>

      {/* ── Add-Field type portal popup ── */}
      {saveAsModal && createPortal(
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#fff', borderRadius: 12, padding: 28, minWidth: 380, boxShadow: '0 8px 32px rgba(0,0,0,.18)' }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Save As New Form</div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20 }}>Same table names · new screen name &amp; caption</div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 4 }}>New Screen Name <span style={{color:'#dc2626'}}>*</span></div>
              <input value={saveAsName} onChange={e => { setSaveAsName(e.target.value.toLowerCase().replace(/\s/g,'')); setSaveAsError('') }}
                placeholder="e.g. stma2"
                style={{ width: '100%', padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${saveAsError ? '#dc2626' : '#d1d5db'}`, fontSize: 14, boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 4 }}>New Screen Caption <span style={{color:'#dc2626'}}>*</span></div>
              <input value={saveAsCaption} onChange={e => { setSaveAsCaption(e.target.value); setSaveAsError('') }}
                placeholder="e.g. State Master 2"
                style={{ width: '100%', padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${saveAsError ? '#dc2626' : '#d1d5db'}`, fontSize: 14, boxSizing: 'border-box' }} />
            </div>
            {saveAsError && <div style={{ color: '#dc2626', fontSize: 12, marginBottom: 12 }}>{saveAsError}</div>}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setSaveAsModal(false)}
                style={{ padding: '8px 18px', borderRadius: 7, border: '1.5px solid #d1d5db', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button disabled={saveAsLoading} onClick={async () => {
                  const newName = saveAsName.trim()
                  const newCap  = saveAsCaption.trim()
                  if (!newName) { setSaveAsError('Screen Name is required'); return }
                  if (!newCap)  { setSaveAsError('Caption is required'); return }
                  setSaveAsLoading(true)
                  try {
                    // Deep clone — keep original table names, only change name/caption/tScreen
                    const fd = JSON.parse(JSON.stringify(getFormData()))
                    delete fd.tscId
                    fd.name    = newName
                    fd.caption = newCap
                    // Only update tScreen references — keep all tableNames as-is
                    fd.documents = (fd.documents ?? []).map((doc: any) => ({
                      ...doc,
                      id: undefined,
                      tScreen: newName,
                      fields: (doc.fields ?? []).map((f: any) => ({
                        ...f,
                        id: undefined,
                        tScreen: newName,
                        status: f.name === 'recid' ? 'none' : 'new',
                        isNew: f.name !== 'recid',
                      })),
                      groups: (doc.groups ?? []).map((g: any) => ({
                        ...g,
                        items: (g.items ?? []).map((item: any) => ({
                          ...item,
                          field: item.field ? {
                            ...item.field,
                            id: undefined,
                            tScreen: newName,
                            status: item.field.name === 'recid' ? 'none' : 'new',
                            isNew: item.field.name !== 'recid',
                          } : item.field,
                        })),
                      })),
                    }))
                    fd.tables = (fd.tables ?? []).map((t: any) => ({
                      ...t,
                      fields: (t.fields ?? []).map((f: any) => ({
                        ...f,
                        id: undefined,
                        tScreen: newName,
                        status: f.name === 'recid' ? 'none' : 'new',
                        isNew: f.name !== 'recid',
                      })),
                    }))
                    await saveFormFull(appName ?? '', fd)
                    setSaveAsModal(false)
                    toast.success(`Form saved as "${newName}" successfully!`)
                  } catch (e: any) {
                    setSaveAsError((e as any)?.response?.data?.message || 'Save As failed')
                  } finally { setSaveAsLoading(false) }
                }}
                style={{ padding: '8px 18px', borderRadius: 7, border: 'none', background: '#111', color: '#fff', fontSize: 13, fontWeight: 600, cursor: saveAsLoading ? 'wait' : 'pointer', opacity: saveAsLoading ? .7 : 1 }}>
                {saveAsLoading ? 'Saving…' : '💾 Save As'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {copyToModal && createPortal(
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#fff', borderRadius: 12, padding: 28, minWidth: 380, boxShadow: '0 8px 32px rgba(0,0,0,.18)' }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Copy To New Form</div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 20 }}>Copying from: <b>{form.name?.trim()} — {form.caption?.trim()}</b></div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 4 }}>New Screen Name <span style={{color:'#dc2626'}}>*</span></div>
              <input value={copyToNewName} onChange={e => { setCopyToNewName(e.target.value.toLowerCase().replace(/\s/g,'')); setCopyToError('') }}
                placeholder="e.g. ledop2"
                style={{ width: '100%', padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${copyToError ? '#dc2626' : '#d1d5db'}`, fontSize: 14, boxSizing: 'border-box' }} />
            </div>
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 4 }}>New Screen Caption <span style={{color:'#dc2626'}}>*</span></div>
              <input value={copyToNewCaption} onChange={e => { setCopyToNewCaption(e.target.value); setCopyToError('') }}
                placeholder="e.g. Ledger Opening 2"
                style={{ width: '100%', padding: '8px 10px', borderRadius: 7, border: `1.5px solid ${copyToError ? '#dc2626' : '#d1d5db'}`, fontSize: 14, boxSizing: 'border-box' }} />
            </div>
            {copyToError && <div style={{ color: '#dc2626', fontSize: 12, marginBottom: 12 }}>{copyToError}</div>}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setCopyToModal(false)}
                style={{ padding: '8px 18px', borderRadius: 7, border: '1.5px solid #d1d5db', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button disabled={copyToLoading} onClick={async () => {
                  const newName = copyToNewName.trim()
                  const newCap  = copyToNewCaption.trim()
                  if (!newName) { setCopyToError('Screen Name is required'); return }
                  if (!newCap)  { setCopyToError('Caption is required'); return }
                  setCopyToLoading(true)
                  try {
                    // Deep clone to avoid mutating live form state
                    const fd = JSON.parse(JSON.stringify(getFormData()))
                    const oldTrimmed = (form.name ?? '').trim()
                    // Set new name/caption and REMOVE tscId so saveFormFull does POST (create new)
                    // instead of PUT (which would overwrite the original form)
                    fd.name    = newName
                    fd.caption = newCap
                    delete fd.tscId
                    // tableName per DC = dcname (set below)
                    // tableName = dcname (dc1, dc2, dc3...)
                    // This ensures each DC gets its own unique table name
                    fd.documents = (fd.documents ?? []).map((doc: any) => {
                      const tbl = doc.name  // dcname e.g. dc1, dc2, dc3
                      return {
                        ...doc,
                        id: undefined,
                        tScreen: newName,
                        tableName: tbl,
                        fields: (doc.fields ?? []).map((f: any) => ({
                          ...f,
                          id: undefined,
                          tScreen: newName,
                          tableName: tbl,
                          status: f.name === 'recid' ? 'none' : 'new',
                          isNew: f.name !== 'recid',
                        })),
                        groups: (doc.groups ?? []).map((g: any) => ({
                          ...g,
                          items: (g.items ?? []).map((item: any) => ({
                            ...item,
                            field: item.field ? {
                              ...item.field,
                              id: undefined,
                              tScreen: newName,
                              tableName: tbl,
                              status: item.field.name === 'recid' ? 'none' : 'new',
                              isNew: item.field.name !== 'recid',
                            } : item.field,
                          })),
                        })),
                      }
                    })
                    fd.tables = (fd.tables ?? []).map((t: any, i: number) => {
                      const tbl = fd.documents[i]?.tableName ?? t.tableName
                      return {
                        ...t,
                        tableName: tbl,
                        fields: (t.fields ?? []).map((f: any) => ({
                          ...f,
                          id: undefined,
                          tScreen: newName,
                          tableName: tbl,
                          status: f.name === 'recid' ? 'none' : 'new',
                          isNew: f.name !== 'recid',
                        })),
                      }
                    })
                    // Don't save yet — open designer with this data.
                    // User can edit table names / add fields, then click Save to create the form.
                    fd._isCopy = true   // signal to new FormDesigner instance to validate tableName
                    setCopyToModal(false)
                    if (onOpenForm) {
                      onOpenForm(newName, newCap, fd)
                    }
                  } catch (e: any) {
                    setCopyToError((e as any)?.response?.data?.message || 'Copy failed')
                  } finally { setCopyToLoading(false) }
                }}
                style={{ padding: '8px 18px', borderRadius: 7, border: 'none', background: '#111', color: '#fff', fontSize: 13, fontWeight: 600, cursor: copyToLoading ? 'wait' : 'pointer', opacity: copyToLoading ? .7 : 1 }}>
                {copyToLoading ? 'Copying…' : '✓ OK'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {fieldDropdown && createPortal(
        <div
          ref={fieldDropdownRef}
          style={{
            position: 'fixed',
            ...(fieldDropdown.openUp
              ? { bottom: window.innerHeight - fieldDropdown.y + 4, top: 'auto' }
              : { top: fieldDropdown.y }
            ),
            left: fieldDropdown.x,
            zIndex: 9999,
            background: '#fff',
            border: '1px solid #e5e7eb',
            borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,.18)',
            minWidth: 180,
            maxHeight: Math.min(window.innerHeight * 0.6, 340),
            display: 'flex',
            flexDirection: 'column',
            fontFamily: "'Outfit', sans-serif",
            animation: 'grpIn .12s ease',
          }}
        >
          {/* Sticky header */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 7,
            padding: '9px 14px 8px',
            borderBottom: '1px solid #f3f4f6',
            background: '#fafafa',
            borderRadius: '10px 10px 0 0',
            flexShrink: 0,
          }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#0747bd" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#374151', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
              {fieldDropdown.afterKey ? 'Add field below' : 'Add Field'}
            </span>
          </div>
          {/* Scrollable list */}
          <div style={{ overflowY: 'auto', flex: 1, padding: '4px 0' }}>
            {FIELD_TYPES.map(ft => (
              <button
                key={ft.label}
                onMouseDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  addFieldToGroup(fieldDropdown.gid, ft, fieldDropdown.afterKey)
                  setFieldDropdown(null)
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 9,
                  width: '100%', textAlign: 'left',
                  padding: '8px 14px', background: 'none', border: 'none',
                  fontSize: 13, color: '#374151', cursor: 'pointer',
                  fontFamily: "'Outfit', sans-serif",
                }}
                onMouseEnter={e => { e.currentTarget.style.background = '#eff6ff'; e.currentTarget.style.color = '#0747bd' }}
                onMouseLeave={e => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = '#374151' }}
              >
                {ft.label}
              </button>
            ))}
          </div>
        </div>,
        document.body
      )}

      {/* ── Move-to-Group portal popup — rendered at document.body to escape overflow:hidden ── */}
      {moveFieldPopup && createPortal(
        <div
          ref={moveFieldPopupRef}
          style={{
            position: 'fixed',
            top: moveFieldPopup.y,
            left: moveFieldPopup.x - 180,
            zIndex: 9999,
            background: '#fff',
            border: '1px solid #e5e7eb',
            borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,.18)',
            minWidth: 180,
            overflow: 'hidden',
            fontFamily: "'Outfit', sans-serif",
          }}
        >
          <div style={{
            display: 'flex', alignItems: 'center', gap: 7,
            padding: '9px 14px 8px',
            borderBottom: '1px solid #f3f4f6',
            background: '#fafafa',
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#0747bd" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 9l-3 3 3 3"/><path d="M19 9l3 3-3 3"/><path d="M2 12h20"/>
            </svg>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#374151', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
              Move to group
            </span>
          </div>
          {doc.groups.filter(g => g.id !== moveFieldPopup.fromGid).map(g => (
            <button
              key={String(g.id)}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation()
                moveFieldToGroup(moveFieldPopup.fieldKey, moveFieldPopup.fromGid, g.id)
              }}
              style={{
                display: 'flex', alignItems: 'center', gap: 9,
                width: '100%', textAlign: 'left',
                padding: '9px 14px', background: 'none', border: 'none',
                fontSize: 13, color: '#374151', cursor: 'pointer',
                fontFamily: "'Outfit', sans-serif",
                borderBottom: '1px solid #f9fafb',
              }}
              onMouseEnter={e => { e.currentTarget.style.background = '#eff6ff'; e.currentTarget.style.color = '#0747bd' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = '#374151' }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.45 }}>
                <rect x="3" y="3" width="18" height="18" rx="3"/><line x1="3" y1="9" x2="21" y2="9"/>
              </svg>
              {g.title}
            </button>
          ))}
        </div>,
        document.body
      )}

    </div>
  )
}

// ── DC Properties Panel ────────────────────────────────────────────────────────
// ── DCPropertiesPanel sub-components — defined at MODULE LEVEL so their
//    reference never changes between renders (avoids unmount/remount on every
//    parent state update, which would steal focus from the active input).
const DCFieldRow = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 12 }}>
    <span style={{ fontSize: 13, color: '#374151', minWidth: 150, flexShrink: 0, paddingTop: 8 }}>{label}</span>
    <div style={{ flex: 1 }}>{children}</div>
  </div>
)

const DCTog = ({ value, onChange, disabled }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <div onClick={() => !disabled && onChange(!value)} style={{
    width: 40, height: 22, borderRadius: 11, cursor: disabled ? 'not-allowed' : 'pointer',
    background: value ? '#2563eb' : '#d1d5db', position: 'relative', transition: 'background .2s',
    opacity: disabled ? 0.5 : 1, flexShrink: 0,
  }}>
    <div style={{ position: 'absolute', top: 2, left: value ? 19 : 2, width: 18, height: 18, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .2s' }} />
  </div>
)

// ── DCExprField — inline expression textarea, no popup ────────────────────────
function DCCodeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = React.useState(false)
  return (
    <DCFieldRow label={label}>
      <textarea
        value={value || ''}
        onChange={e => onChange(e.target.value)}
        rows={2}
        placeholder="Enter expression…"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          width: '100%', padding: '7px 10px',
          border: `1px solid ${focused ? '#0747bd' : '#e5e7eb'}`,
          borderRadius: 6, fontSize: 12, resize: 'vertical' as const,
          fontFamily: "'JetBrains Mono', monospace",
          color: '#111', background: '#fff', outline: 'none',
          boxSizing: 'border-box' as const, lineHeight: 1.6,
          transition: 'border-color .15s',
        }}
      />
    </DCFieldRow>
  )
}

function DCPropertiesPanel({ doc, docs, setDocs, activeDoc, advancedMode }: {
  doc: import('../../../types/form').IDocumentData
  docs: import('../../../types/form').IDocumentData[]
  setDocs: React.Dispatch<React.SetStateAction<import('../../../types/form').IDocumentData[]>>
  activeDoc: number
  advancedMode?: boolean
}) {
  if (!doc) return null

  const isFirstDoc = activeDoc === 0

  const patch = (p: Partial<import('../../../types/form').IDocumentData>) =>
    setDocs(prev => prev.map((d, i) => i === activeDoc ? { ...d, ...p } : d))

  // ── Local state for text inputs — commit to docs state only on blur
  const [localCaption, setLocalCaption] = useState(doc.caption)
  const [localTableName, setLocalTableName] = useState(doc.tableName)

  useEffect(() => { setLocalCaption(doc.caption) }, [doc.caption, activeDoc])
  useEffect(() => { setLocalTableName(doc.tableName) }, [doc.tableName, activeDoc])

  const pinp: React.CSSProperties = {
    width: '100%', padding: '7px 10px', border: '1px solid #e5e7eb',
    borderRadius: 6, fontSize: 13, fontFamily: "'Outfit', sans-serif",
    color: '#111', background: '#fff', outline: 'none', boxSizing: 'border-box' as const,
  }

  // DC event rows — full document event lifecycle (mirrors ActionEventEnum)
  const DC_EVENT_ROWS = [
    // ── Value change ──────────────────────────────────────────────────────
    { key: 'onDocumentValueChange', label: 'onValueChange' },
    { key: 'onDocumentUserValueChange', label: 'onUserValueChange' },
    { key: 'onDocumentParameterChange', label: 'onParameterChange' },
    // ── Row events (grid documents only) ─────────────────────────────────
    { key: 'onRowAdd', label: 'onRowAdd', hidden: !doc.asGrid },
    { key: 'onRowChange', label: 'onRowChange', hidden: !doc.asGrid },
    { key: 'onRowEnter', label: 'onRowEnter', hidden: !doc.asGrid },
    { key: 'onRowExit', label: 'onRowExit', hidden: !doc.asGrid },
    { key: 'onRowDelete', label: 'onRowDelete', hidden: !doc.asGrid },
    { key: 'onRowFocus', label: 'onRowFocus', hidden: !doc.asGrid },
    { key: 'onRowMouseEnter', label: 'onRowMouseEnter', hidden: !doc.asGrid },
    { key: 'onRowMouseExit', label: 'onRowMouseExit', hidden: !doc.asGrid },
  ]

  const [confirmDelete, setConfirmDelete] = useState(false)

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: (advancedMode && doc.asGrid) ? '1fr 1fr' : '1fr', gap: 32, alignItems: 'flex-start' }}>

        {/* ── Left column — document settings ── */}
        <div>
          <DCFieldRow label="Name">
            <input value={doc.name} readOnly style={{ ...pinp, background: '#f9fafb', color: '#6b7280', cursor: 'default' }} />
          </DCFieldRow>

          <DCFieldRow label="Title">
            <input
              value={localCaption}
              onChange={e => setLocalCaption(e.target.value)}
              onBlur={e => { patch({ caption: localCaption }); e.currentTarget.style.borderColor = '#e5e7eb' }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              style={pinp}
            />
          </DCFieldRow>

          <DCFieldRow label="Is Grid">
            <DCTog value={doc.asGrid} disabled={isFirstDoc} onChange={v => patch({ asGrid: v })} />
          </DCFieldRow>

          <DCFieldRow label="Table Name">
            <input
              value={localTableName}
              onChange={e => setLocalTableName(e.target.value.toLowerCase())}
              onBlur={e => { patch({ tableName: localTableName.toLowerCase() }); e.currentTarget.style.borderColor = '#e5e7eb' }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              style={pinp}
            />
          </DCFieldRow>

          {doc.asGrid && (
            <>
              <DCCodeField
                label="Row Validation"
                value={doc.rowControl || ''}
                onChange={v => patch({ rowControl: v })}
              />
              <DCCodeField
                label="Row Delete Validation"
                value={doc.deleteControl || ''}
                onChange={v => patch({ deleteControl: v })}
              />
              <DCFieldRow label="Unique Fields">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <textarea
                    rows={3}
                    value={(doc.uniqueFields ?? []).join('\n')}
                    onChange={e => {
                      const fields = e.target.value.split('\n').map(s => s.trim()).filter(Boolean)
                      patch({ uniqueFields: fields.length ? fields : undefined })
                    }}
                    placeholder={'iono\nstylenumid'}
                    style={{ ...pinp, resize: 'vertical', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.6 }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                  />
                  <span style={{ fontSize: 10, color: '#9ca3af' }}>
                    One field name per line — duplicate combinations blocked on Save
                  </span>
                </div>
              </DCFieldRow>

              {/* Pop Up */}
              <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '14px 16px', marginBottom: 12, background: '#fafafa' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 12 }}>Pop Up</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                  <DCTog value={doc.asPopGrid ?? false} onChange={v => patch({ asPopGrid: v })} />
                  <span style={{ fontSize: 13, color: '#374151' }}>Pop Grid</span>
                </div>
                {doc.asPopGrid && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <DCFieldRow label="Pop Source DC">
                      <input value={doc.popSRCDC} onChange={e => patch({ popSRCDC: e.target.value })} style={pinp}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </DCFieldRow>
                    <DCCodeField label="PopUp Open Validation" value={doc.popOpenControl || ''} onChange={v => patch({ popOpenControl: v })} />
                    <DCCodeField label="PopUp OK Validation" value={doc.popOkControl || ''} onChange={v => patch({ popOkControl: v })} />
                    <DCFieldRow label="PopUp Footer">
                      <input value={doc.popFooter} onChange={e => patch({ popFooter: e.target.value })} style={pinp}
                        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                        onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                    </DCFieldRow>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 4 }}>
                      <DCTog value={doc.asAutoOpen ?? false} onChange={v => patch({ asAutoOpen: v })} />
                      <span style={{ fontSize: 13, color: '#374151' }}>Auto Open</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Row Entry — add / edit a grid row in a form popup (non-grid layout) */}
              {doc.asGrid && (
                <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '14px 16px', marginBottom: 12, background: '#fafafa' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 4 }}>Row Entry</div>
                  <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 10 }}>
                    Popup: + Add Row and Edit (double-click a row, ✎, or right-click → Edit Row) open the row's fields as a form.
                    Mobile view always uses the popup (tap a row to edit).
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Mode</span>
                      <select value={(doc as any).rowEntry || 'grid'} onChange={e => patch({ rowEntry: e.target.value === 'grid' ? undefined : e.target.value } as any)}
                        style={{ ...pinp, width: 250 }}>
                        <option value="grid">Grid — edit in the row (default)</option>
                        <option value="popup">Popup — add / edit in a form popup</option>
                        <option value="both">Both — edit in the row, or in the popup</option>
                      </select>
                    </div>
                    {/* mobile view (< 768px) always adds / edits rows in the popup, whatever the Mode */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                      title="Mobile view (< 768px) always uses the Row Entry popup — its fields are laid out in this many columns">
                      <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Mobile Columns</span>
                      <select value={(doc as any).mobileCols || 1} onChange={e => { const n = parseInt(e.target.value) || 1; patch({ mobileCols: n === 1 ? undefined : n } as any) }} style={{ ...pinp, width: 70 }}>
                        {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    {(doc as any).rowEntry && (doc as any).rowEntry !== 'grid' && (<>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Columns</span>
                        <select value={(doc as any).rowEntryCols || 2} onChange={e => patch({ rowEntryCols: parseInt(e.target.value) || 2 } as any)} style={{ ...pinp, width: 70 }}>
                          {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n}</option>)}
                        </select>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Width (px)</span>
                        <input type="number" min={360} max={1400} value={(doc as any).rowEntryWidth || 720}
                          onChange={e => patch({ rowEntryWidth: Math.min(1400, Math.max(360, parseInt(e.target.value) || 720)) } as any)}
                          style={{ ...pinp, width: 90 }}
                          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                          onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                      </div>
                    </>)}
                  </div>
                </div>
              )}

              {/* Grid toggles */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 16px', marginBottom: 12 }}>
                {([
                  { label: 'Show Title', key: 'showTitle' },
                  { label: 'Allow New Row', key: 'allowNewRow' },
                  { label: 'Allow Changes', key: 'allowChanges' },
                  { label: 'Allow Del Row', key: 'allowDelRow' },
                  { label: 'Allow Empty', key: 'allowEmpty' },
                  ...(doc.asGrid ? [
                    { label: '⤓ Allow Export (Excel)', key: 'allowExport' },
                    { label: '⤒ Allow Import (Excel / CSV)', key: 'allowImport' },
                  ] as const : []),
                ] as const).map(f => (
                  <div key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <DCTog value={!!(doc as any)[f.key]} onChange={v => patch({ [f.key]: v } as any)} />
                    <span style={{ fontSize: 12, color: '#374151' }}>{f.label}</span>
                  </div>
                ))}
                {/* Group totals: consecutive rows with the same key value get a Total row (display only) */}
                {doc.asGrid && (() => {
                  const flds = (doc.fields ?? []).filter((f: any) => f?.name)
                  const nums = flds.filter((f: any) => f.fieldType === 'numeric')
                  const sel: string[] = String((doc as any).groupTotalFields ?? '').split(',').map((x: string) => x.trim()).filter(Boolean)
                  return (
                    <div style={{ gridColumn: '1 / -1', border: '1px dashed #cbd5e1', borderRadius: 8, padding: '8px 10px', display: 'grid', gap: 8 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Group totals <span style={{ fontWeight: 400, color: '#6b7280' }}>— a Total row after each group of rows (display only, not saved)</span></div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: '#374151', width: 130, flexShrink: 0 }}>Group Key Column</span>
                        <select value={(doc as any).groupKeyField || ''} onChange={e => patch({ groupKeyField: e.target.value } as any)} style={{ ...pinp, width: 260 }}>
                          <option value="">— none (no group totals) —</option>
                          {flds.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                        </select>
                      </div>
                      {(doc as any).groupKeyField && (<>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          <span style={{ fontSize: 12, color: '#374151', width: 130, flexShrink: 0, paddingTop: 2 }}>Group Total Columns</span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
                            {nums.length === 0 && <span style={{ fontSize: 12, color: '#9ca3af' }}>no numeric fields</span>}
                            {nums.map((f: any) => (
                              <label key={f.name} style={{ fontSize: 12, color: '#374151', display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                                <input type="checkbox" checked={sel.includes(f.name)}
                                  onChange={e => patch({ groupTotalFields: (e.target.checked ? [...sel, f.name] : sel.filter(x => x !== f.name)).join(',') } as any)} />
                                {f.caption || f.name}
                              </label>
                            ))}
                            <span style={{ fontSize: 11, color: '#9ca3af', width: '100%' }}>none ticked → the fields marked Display Total</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 12, color: '#374151', width: 130, flexShrink: 0 }}>Total Label Column</span>
                          <select value={(doc as any).groupLabelField || ''} onChange={e => patch({ groupLabelField: e.target.value } as any)} style={{ ...pinp, width: 260 }}>
                            <option value="">— the column after the key column —</option>
                            {flds.map((f: any) => <option key={f.name} value={f.name}>{f.caption || f.name} ({f.name})</option>)}
                          </select>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 12, color: '#374151', width: 130, flexShrink: 0 }}>Total Label</span>
                          <input value={(doc as any).groupTotalLabel ?? ''} placeholder="Total" onChange={e => patch({ groupTotalLabel: e.target.value } as any)} style={{ ...pinp, width: 160 }} />
                        </div>
                      </>)}
                    </div>
                  )
                })()}
                {doc.asGrid && (doc as any).allowImport && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, gridColumn: '1 / -1' }}>
                    <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Import mode</span>
                    <select value={(doc as any).importMode || 'append'} onChange={e => patch({ importMode: e.target.value } as any)}
                      style={{ ...pinp, width: 260 }}>
                      <option value="append">Append — add the file's rows after the existing rows</option>
                      <option value="replace">Replace — remove existing rows first (asks to confirm)</option>
                    </select>
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Height</span>
                  <input type="number" value={doc.height} onChange={e => patch({ height: parseInt(e.target.value) || 0 })}
                    style={{ ...pinp, width: 80 }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: '#374151', flexShrink: 0 }}>Table Width %</span>
                  <input type="number" min={10} max={100}
                    value={doc.tableWidth ?? 100}
                    onChange={e => patch({ tableWidth: Math.min(100, Math.max(10, parseInt(e.target.value) || 100)) })}
                    style={{ ...pinp, width: 80 }}
                    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                    onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'} />
                </div>
              </div>
            </>
          )}

          {/* ── DB Triggers ── */}
          <div style={{ marginTop: 16, marginBottom: 8 }}>
            <DbTriggersPanel
              tableName={doc.tableName || doc.name || ''}
              triggers={doc.dbTriggers || []}
              onChange={v => patch({ dbTriggers: v } as any)}
            />
          </div>

          {/* Delete document */}
          <div style={{ marginTop: 8, padding: '12px 14px', borderRadius: 8, border: '1px solid #fee2e2', background: '#fff5f5' }}>
            <p style={{ fontSize: 12, color: isFirstDoc ? '#6b7280' : '#b91c1c', marginBottom: isFirstDoc ? 0 : 10 }}>
              <strong style={{ color: isFirstDoc ? '#374151' : '#b91c1c' }}>{isFirstDoc ? 'Note: ' : 'Warning: '}</strong>
              {isFirstDoc ? 'You cannot delete the first document.' : 'Deleting this document will remove all its fields and data. This cannot be undone.'}
            </p>
            {!isFirstDoc && !confirmDelete && (
              <button onClick={() => setConfirmDelete(true)} style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: '#dc2626', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Delete Document
              </button>
            )}
            {!isFirstDoc && confirmDelete && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => setConfirmDelete(false)} style={{ padding: '7px 16px', borderRadius: 6, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
                <button onClick={() => { setDocs(p => p.filter((_, i) => i !== activeDoc)); setConfirmDelete(false) }}
                  style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: '#dc2626', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  Yes, Delete
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── Right column — Document Events (only in Advanced Mode) ── */}
        {advancedMode && doc.asGrid && (
        <div style={{ borderLeft: '1px solid #f0f0f0', paddingLeft: 28 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 12 }}>Document Events</div>
          <FieldEventEditor
            events={(doc.events as Record<string, string>) || {}}
            rows={DC_EVENT_ROWS}
            onChange={events => patch({ events } as any)}
          />
        </div>
        )}

      </div>

    </div>
  )
}

// ── Shared input components ────────────────────────────────────────────────────

// Prop row — label left, control right (matches reference PropertyGrid layout)
const Row = ({ label, children, hidden }: { label: string; children: React.ReactNode; hidden?: boolean }) => {
  if (hidden) return null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
      <span style={{ fontSize: 13, color: '#374151', minWidth: 140, flexShrink: 0 }}>{label}</span>
      <div style={{ flex: 1 }}>{children}</div>

    </div>
  )
}

// Base input style — clean border, focus highlight
const inp: React.CSSProperties = {
  width: '100%', padding: '7px 10px', border: '1px solid #d1d5db',
  borderRadius: 6, fontSize: 13, fontFamily: "'Outfit', sans-serif",
  outline: 'none', color: '#111', background: '#fff', boxSizing: 'border-box' as const,
}
const sel: React.CSSProperties = {
  ...inp, appearance: 'none' as const, cursor: 'pointer', paddingRight: 28,
}

const Inp = ({ value, onChange, mono, readOnly, ...rest }: {
  value: string | number; onChange?: (v: string) => void
  mono?: boolean; readOnly?: boolean;[k: string]: any
}) => (
  <input
    value={value}
    readOnly={readOnly}
    onChange={e => !readOnly && onChange?.(e.target.value)}
    style={{
      ...inp,
      ...(mono ? { fontFamily: "'JetBrains Mono', monospace", fontSize: 12 } : {}),
      ...(readOnly ? { background: '#f9fafb', color: '#6b7280', cursor: 'default' } : {}),
      ...rest?.style,
    }}
    onFocus={e => { if (!readOnly) e.currentTarget.style.borderColor = '#0747bd' }}
    onBlur={e => { e.currentTarget.style.borderColor = '#d1d5db' }}
    {...rest}
  />
)

const Num = ({ value, onChange, min, max }: { value: number | undefined; onChange: (v: number) => void; min?: number; max?: number }) => (
  <input
    type="number" value={value ?? ''} min={min} max={max}
    onChange={e => onChange(parseInt(e.target.value) || 0)}
    style={{ ...inp, maxWidth: 120 }}
    onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
    onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
  />
)

const Sel = ({ value, onChange, options, disabled }: {
  value: string; onChange: (v: string) => void
  options: (string | { label: string; value: string })[]
  disabled?: boolean
}) => (
  <div style={{ position: 'relative', flex: 1 }}>
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      disabled={disabled}
      style={{ ...sel, opacity: disabled ? 0.6 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}
      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
      onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
    >
      {options.map(o => typeof o === 'string'
        ? <option key={o} value={o}>{o}</option>
        : <option key={o.value} value={o.value}>{o.label}</option>
      )}
    </select>
    <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: '#9ca3af', fontSize: 9 }}>▼</span>
  </div>
)

const Toggle = ({ value, onChange, disabled }: {
  value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string
}) => (
  <div onClick={() => !disabled && onChange(!value)} style={{
    width: 44, height: 24, borderRadius: 12,
    cursor: disabled ? 'not-allowed' : 'pointer',
    background: value ? '#2563eb' : '#d1d5db',
    position: 'relative', transition: 'background .2s',
    opacity: disabled ? 0.5 : 1, flexShrink: 0,
  }}>
    <div style={{ position: 'absolute', top: 2, left: value ? 22 : 2, width: 20, height: 20, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .2s' }} />
  </div>
)

// ── Field Info Panel — matches reference "basic" tab ───────────────────────────
function FieldInfoPanel({
  field, onChange, docs, fieldKey, traceOn,
}: {
  field: IField
  onChange: (f: IField) => void
  docs: IDocumentData[]
  fieldKey: string
  traceOn?: boolean
}) {
  const set = <K extends keyof IField>(k: K, v: IField[K]) => onChange({ ...field, [k]: v })
  const isNumeric = field.fieldType === FieldType.numeric
  const isChar = field.fieldType === FieldType.character
  const isDate = field.fieldType === FieldType.date || field.fieldType === FieldType.datetime

  // ── Local name state — validate on every keystroke, commit on blur ──────────
  const [localName, setLocalName] = useState(field.name)
  const [nameError, setNameError] = useState('')

  // Sync when the active field switches
  useEffect(() => { setLocalName(field.name); setNameError('') }, [field.key])

  // Collect all field names in the form excluding this field (for duplicate check)
  const allNames = new Set(
    docs.flatMap(d => d.fields.map(f => f.name))
      .filter(n => n !== field.name) // exclude current saved name
  )

  const validateName = (v: string): string => {
    if (!v.trim()) return 'Name is required'
    if (/\s/.test(v)) return 'No spaces allowed'
    if (v !== v.toLowerCase()) return 'Lowercase only'
    if (!/^[a-z_][a-z0-9_]*$/.test(v)) return 'Only a–z, 0–9 and _ allowed'
    if (allNames.has(v)) return `"${v}" already exists in this form`
    return ''
  }

  const handleNameChange = (v: string) => {
    // Auto-correct: lowercase + strip invalid chars on the fly
    const cleaned = v.toLowerCase().replace(/[^a-z0-9_]/g, '')
    setLocalName(cleaned)
    setNameError(validateName(cleaned))
  }

  const handleNameBlur = () => {
    const err = validateName(localName)
    setNameError(err)
    if (!err) set('name', localName)   // only commit if valid
  }

  return (
    <div style={{ padding: '16px 0' }}>
      <Row label="Name">
        <div>
          <div style={{ position: 'relative' }}>
            <input
              value={localName}
              onChange={e => handleNameChange(e.target.value)}
              onBlur={handleNameBlur}
              style={{
                ...inp,
                fontFamily: "'JetBrains Mono', monospace", fontSize: 12,
                borderColor: nameError ? '#dc2626' : '#d1d5db',
                paddingRight: nameError ? 28 : undefined,
              }}
              onFocus={e => e.currentTarget.style.borderColor = nameError ? '#dc2626' : '#0747bd'}
            />
            {nameError && (
              <span style={{
                position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                color: '#dc2626', fontSize: 14, pointerEvents: 'none',
              }}>!</span>
            )}
          </div>
          {nameError && (
            <div style={{ fontSize: 11, color: '#dc2626', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>⚠</span> {nameError}
            </div>
          )}
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 3 }}>
            lowercase · a–z 0–9 _ only · no spaces
          </div>
        </div>
      </Row>
      <Row label="Caption">
        <Inp value={field.caption} onChange={v => set('caption', v)} />
      </Row>
      <Row label="Field Type">
        <Sel value={field.fieldType} onChange={v => {
          const ft = v as FieldType
          set('fieldType', ft)
          if (ft === FieldType.date && !field.dateMode) onChange({ ...field, fieldType: ft, dateMode: 'date' })
          if (ft === FieldType.binary) onChange({ ...field, fieldType: ft, trueCaption: field.trueCaption || 'Yes', falseCaption: field.falseCaption || 'No' })
        }} options={[
          { label: 'Text', value: FieldType.character },
          { label: 'Number', value: FieldType.numeric },
          { label: 'Date', value: FieldType.date },
          // a Time / DateTime field is fieldType 'datetime' — without this option it showed as "Text"
          { label: 'Date & Time', value: FieldType.datetime },
          { label: 'Boolean', value: FieldType.binary },
        ]} disabled={field.modeOfEntry !== InputType.Fill} />
        {field.modeOfEntry !== InputType.Fill && (
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 3 }}>Field Type can be changed only when Mode Of Entry is Fill</div>
        )}
      </Row>
      <Row label="Mode Of Entry">
        <Sel value={field.modeOfEntry} onChange={v => set('modeOfEntry', v as InputType)}
          disabled
          options={[
            { label: 'Input', value: InputType.Input },
            { label: 'Select', value: InputType.Select },
            { label: 'Auto Generate', value: InputType.AutoGenerate },
            { label: 'Calculation', value: InputType.Calculation },
            { label: 'Fill', value: InputType.Fill },
            { label: 'Image', value: InputType.Image },
            { label: 'Attachment', value: InputType.Attachment },
          ]} />
      </Row>
      <Row label="Field Width">
        <Num value={field.fieldWidth} onChange={v => set('fieldWidth', v)} />
      </Row>
      <Row label="Decimal" hidden={!isNumeric}>
        <Num value={field.fieldDecimal} onChange={v => set('fieldDecimal', v)} />
      </Row>
      <Row label="Is Database Field">
        <Toggle value={field.saveControl} onChange={v => set('saveControl', v)} />
      </Row>
      <Row label="Allow Duplicate" hidden={!field.saveControl}>
        <Toggle value={field.allowDuplicate} onChange={v => {
          // Select + isReference + allowDuplicate=false → auto-enable cindex
          const isSelectRef = field.modeOfEntry === InputType.Select && field.isReference
          const autoIdx = !v && isSelectRef
          onChange({ ...field, allowDuplicate: v, allowEmpty: v ? field.allowEmpty : false, cindex: autoIdx || !!field.cindex })
        }} />
      </Row>
      <Row label="Allow Empty" hidden={!field.saveControl}>
        <Toggle value={field.allowEmpty} disabled={!field.allowDuplicate} onChange={v => set('allowEmpty', v)} />
      </Row>
      <Row label="Create Index" hidden={!field.saveControl}>
        <Toggle value={!!field.cindex} onChange={v => set('cindex' as any, v)} />
      </Row>
      <Row label="🔒 PII (Personal Data)" hidden={false}>
        <Toggle value={!!(field as any).isPII} onChange={v => set('isPII' as any, v)} />
      </Row>
      <Row label="🔗 Trace" hidden={!traceOn}>
        <Toggle value={!!(field as any).trace} onChange={v => set('trace' as any, v)} />
      </Row>
      <Row label="Trace Category" hidden={!traceOn || !(field as any).trace}>
        <Sel value={(field as any).traceCategory ?? ''} onChange={v => onChange({ ...field, traceCategory: v, ...(v !== 'Card' ? { traceAlias: '' } : {}) } as any)}
          options={[{ label: '— Select —', value: '' }, { label: 'Number', value: 'Number' }, { label: 'Date', value: 'Date' }, { label: 'Param', value: 'Param' }, { label: 'Card', value: 'Card' }] as any} />
      </Row>
      <Row label="Alias Name" hidden={!traceOn || !(field as any).trace || (field as any).traceCategory !== 'Card'}>
        <Inp value={(field as any).traceAlias ?? ''} onChange={v => onChange({ ...field, traceAlias: v } as any)} />
      </Row>
      <Row label="Table Name" hidden={true}>
        <Inp value={field.tableName} onChange={v => set('tableName', v)} mono />
      </Row>
      <Row label="Default Value" hidden={field.modeOfEntry === InputType.AutoGenerate || field.modeOfEntry === InputType.Calculation || field.modeOfEntry === InputType.Fill}>
        <Inp value={field.defaultValue ?? ''} onChange={v => set('defaultValue', v)} />
      </Row>
      <Row label="Select Mode" hidden={true}>
        <Sel value={field.selectMode} onChange={v => set('selectMode', v as IField['selectMode'])}
          options={['list', 'sql', 'api', 'variable']} />
      </Row>
      {/* ── Auto Generate fields ── */}
      <Row label="Status" hidden={field.isNew !== false && field.status === 'new'}>
        <Sel value={field.status || 'new'} onChange={v => set('status', v as IField['status'])}
          options={['new', 'none', 'alter', 'drop', 'modify']} />
      </Row>

    </div>
  )
}

// ── Appearance Panel — matches reference appearance tab ────────────────────────
function AppearancePanel({ field, onChange, docs }: { field: IField; onChange: (f: IField) => void; docs: IDocumentData[] }) {
  const set = <K extends keyof IField>(k: K, v: IField[K]) => onChange({ ...field, [k]: v })
  const isChar = field.fieldType === FieldType.character
  const isNumeric = field.fieldType === FieldType.numeric
  const isBinary = field.fieldType === FieldType.binary
  const isDateDT = field.fieldType === FieldType.datetime
  const isInput = field.modeOfEntry === InputType.Input
  const isSelect = field.modeOfEntry === InputType.Select
  const isImage = field.modeOfEntry === InputType.Image

  // Determine if the field belongs to a grid document
  const ownerDoc = docs.find(d => d.fields.some(f => f.key === field.key))
  const isGrid = ownerDoc?.asGrid ?? false
  const colWithDefault = isGrid ? 10 : 1

  return (
    <div style={{ padding: '16px 0' }}>
       <Row label="No Label">
        <Toggle value={!!field.noLabel} onChange={v => set('noLabel', v)} />
      </Row>
      <Row label="Orientation">
        <Sel value={field.layoutOrientation || 'vertical'} onChange={v => set('layoutOrientation', v as IField['layoutOrientation'])}
          options={[
            { label: 'Horizontal', value: 'horizantol' },
            { label: 'Vertical', value: 'vertical' },
          ]} />
      </Row>
      {/* Size / Size Mobile / Size Tablet — single row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <span style={{ fontSize: 13, color: '#374151', minWidth: 140, flexShrink: 0 }}>Size</span>
        <div style={{ flex: 1, display: 'flex', gap: 6 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 2 }}>Desktop</div>
            <Num value={field.colWith ?? colWithDefault} onChange={v => set('colWith', v)} />
          </div>
          {!isGrid && <>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 2 }}>Tablet</div>
              <Num value={field.tColWith ?? 1} onChange={v => set('tColWith', v || undefined as any)} min={0} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 10, color: '#9ca3af', marginBottom: 2 }}>Mobile</div>
              <Num value={field.mColWith ?? 1} onChange={v => set('mColWith', v || undefined as any)} min={0} />
            </div>
          </>}
        </div>
      </div>
      <Row label="Hidden">
        <Toggle value={field.hidden} onChange={v => set('hidden', v)} />
      </Row>
      <Row label="Readonly">
        <Toggle value={field.readonly} disabled={field.hidden} onChange={v => set('readonly', v)} />
      </Row>
      {/* an Auto Generate field is read-only by nature — Pretty Style applies to it without Readonly */}
      <Row label="Pretty Style" hidden={!field.readonly && field.modeOfEntry !== 'AutoGenerate'}>
        <Toggle value={!!field.prettyStyle} onChange={v => set('prettyStyle', v)} />
      </Row>
      <Row label="Freeze Column" hidden={!isGrid}>
        <Toggle value={!!field.freeze} onChange={v => set('freeze', v)} />
      </Row>
      <Row label="Multiline" hidden={!(isChar && isInput)}>
        <Toggle value={field.multiLine} disabled={field.readonly || field.hidden} onChange={v => set('multiLine', v)} />
      </Row>
      <Row label="Text Case" hidden={!(isChar && isInput)}>
        <Sel
          value={field.textCase || ''}
          disabled={field.readonly || field.hidden}
          onChange={v => set('textCase', (v || undefined) as IField['textCase'])}
          options={[
            { label: 'None',       value: '' },
            { label: 'UPPERCASE',  value: 'upper' },
            { label: 'lowercase',  value: 'lower' },
            { label: 'Title Case', value: 'title' },
          ]}
        />
      </Row>
      <Row label="Wrap" hidden={!(isChar && isInput)}>
        <Toggle value={field.wrap} disabled={!field.multiLine || field.readonly || field.hidden} onChange={v => set('wrap', v)} />
      </Row>
      <Row label="Password" hidden={!(isChar && isInput)}>
        <Toggle value={!!field.isPassword} disabled={field.readonly || field.hidden} onChange={v => set('isPassword', v)} />
      </Row>
      <Row label="QR Reader" hidden={!(isChar && isInput)}>
        <Toggle value={!!field.isQRReader} disabled={field.readonly || field.hidden} onChange={v => {
          onChange({ ...field, isQRReader: v, readonly: v ? false : field.readonly })
        }} />
      </Row>
      <Row label="QR Always On" hidden={!(isChar && isInput && !!field.isQRReader)}>
        <Toggle value={!!field.qrAlwaysOn} disabled={field.readonly || field.hidden} onChange={v => set('qrAlwaysOn', v)} />
      </Row>
      <Row label="Is Button" hidden={!(isChar && isInput)}>
        <Toggle value={!!field.isActionOnly} disabled={field.readonly || field.hidden} onChange={v => set('isActionOnly', v)} />
      </Row>
     
      <Row label="Apply Comma" hidden={!isNumeric}>
        <Toggle value={field.applyComma !== false} onChange={v => set('applyComma', v)} />
      </Row>
      <Row label="Allow Clear" hidden={!isSelect}>
        <Toggle value={!!field.allowClear} disabled={field.readonly || field.hidden} onChange={v => set('allowClear', v)} />
      </Row>
      <Row label="Allow Sub Button" hidden={!isSelect}>
        <Toggle value={!!field.allowSubButton} onChange={v => onChange({ ...field, allowSubButton: v, popDCName: v ? field.popDCName : '' })} />
      </Row>
      <Row label="Pop DC Name" hidden={!isSelect || !field.allowSubButton}>
        <Sel
          value={field.popDCName || ''}
          onChange={v => set('popDCName', v)}
          options={[
            { label: '— none —', value: '' },
            ...docs
              .filter(d => d.asGrid && d.asPopGrid)
              .map(d => ({ label: `${d.name}  (${d.caption})`, value: d.name })),
          ]}
        />
      </Row>
      <Row label="Positive Numbers" hidden={!(isNumeric )}>
        <Toggle value={field.allowPos} onChange={v => set('allowPos', v)} />
      </Row>
      <Row label="Grand Total" hidden={!isNumeric}>
        <Toggle value={!!field.displayTotal} disabled={field.hidden} onChange={v => set('displayTotal', v)} />
      </Row>
      <Row label="Date Mode" hidden={!isDateDT}>
        <Sel value={field.dateMode || 'none'} onChange={v => set('dateMode', v as IField['dateMode'])}
          options={[
            { label: 'Date', value: 'date' },
            { label: 'Time', value: 'time' },
            { label: 'DateTime', value: 'datetime' },
          ]} />
      </Row>
      <Row label="Time Format" hidden={!(isDateDT && field.dateMode === 'time')}>
        <Sel value={field.timeFormat || 'HH:MM'} onChange={v => set('timeFormat', v as IField['timeFormat'])}
          options={[
            { label: 'HH:MM', value: 'HH:MM' },
            { label: 'HH:MM:SS', value: 'HH:MM:SS' },
          ]} />
      </Row>
      <Row label="Date Format" hidden={!(isDateDT || field.fieldType === FieldType.date)}>
        <Inp value={field.dateFormat || ''} onChange={v => set('dateFormat', v)} />
      </Row>
      <Row label="True (Value)" hidden={!isBinary}>
        <Inp value={field.trueCaption || ''} onChange={v => set('trueCaption', v)} />
      </Row>
      <Row label="False (Value)" hidden={!isBinary}>
        <Inp value={field.falseCaption || ''} onChange={v => set('falseCaption', v)} />
      </Row>
      <Row label="Camera" hidden={!(isChar && isImage)}>
        <Toggle value={field.camera} disabled={field.readonly || field.hidden} onChange={v => set('camera', v)} />
      </Row>
      <Row label="Camera Facing" hidden={!(isChar && isImage && field.camera)}>
        <div style={{ position: 'relative', flex: 1 }}>
          <select
            value={(field as any).cameraFacing ?? 'back'}
            onChange={e => set('cameraFacing', e.target.value as 'front' | 'back' | 'both')}
            style={{ ...sel }}
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
          >
            <option value="back">Back Camera</option>
            <option value="front">Front Camera</option>
            <option value="both">Both (User can switch)</option>
          </select>
          <span style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)',
            pointerEvents: 'none', fontSize: 10, color: '#6b7280' }}>▼</span>
        </div>
      </Row>
      <Row label="Upload" hidden={!(isChar && isImage)}>
        <Toggle value={field.imgUpload} disabled={field.readonly || field.hidden} onChange={v => set('imgUpload', v)} />
      </Row>
      <Row label="Image Mode" hidden={!(isChar && isImage)}>
        <div style={{ position: 'relative', flex: 1 }}>
          <select
            value={field.imageMode ?? ''}
            onChange={e => set('imageMode', (e.target.value || null) as 'register' | 'verify' | null)}
            style={{ ...sel }}
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
          >
            <option value="">— None —</option>
            <option value="register">Register Image</option>
            <option value="verify">Verification Image</option>
          </select>
          <span style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)',
            pointerEvents: 'none', fontSize: 10, color: '#6b7280' }}>▼</span>
        </div>
      </Row>
      <Row label="Live Search" hidden={field.modeOfEntry !== InputType.Select}>
        <Toggle value={field.liveSearch} onChange={v => set('liveSearch', v)} />
      </Row>
      <Row label="Allow Search" hidden={field.modeOfEntry !== InputType.Select}>
        <Toggle value={field.allowSearch !== false} onChange={v => set('allowSearch', v)} />
      </Row>
      <Row label="Live Date" hidden={field.fieldType !== FieldType.date && field.fieldType !== FieldType.datetime}>
        <Toggle value={field.liveDate} onChange={v => set('liveDate', v)} />
      </Row>
      <Row label="Map Field">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Toggle value={!!field.mapfield} onChange={v => set('mapfield', v)} />
          {field.mapfield && (
            <span style={{ fontSize: 11, color: '#0747bd', fontFamily: "'Outfit', sans-serif", fontWeight: 600 }}>
              Visible in Map tab → Target Field list
            </span>
          )}
        </div>
      </Row>
      <Row label="Color" hidden={true}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="color" value={field.color || '#000000'}
            onChange={e => set('color', e.target.value)}
            style={{ width: 36, height: 30, padding: 2, border: '1px solid #d1d5db', borderRadius: 6, cursor: 'pointer', background: 'none' }} />
          <Inp value={field.color || ''} onChange={v => set('color', v)} placeholder="#000000 or color name" />
        </div>
      </Row>
      <Row label="Colspan" hidden={true}>
        <Num value={field.colspan} onChange={v => set('colspan', v)} min={1} max={12} />
      </Row>
      <Row label="Focus Hint">
        <div style={{ width: '100%' }}>
          <textarea value={(field as any).focusHint ?? ''} onChange={e => set('focusHint' as any, e.target.value as any)} rows={5}
            placeholder={'-----------------------------\nGRN Qty        = :grnqty\nCancel Qty     = :canqty\nReturn GRN Qty = :cretqty\n-----------------------------'}
            style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 6,
              fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical', lineHeight: 1.45 }} />
          <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3, lineHeight: 1.45 }}>
            Shown next to the field in css-app while the cursor is in it. <code>:fieldname</code> is replaced by that field's
            current value (in a grid: the same row's value first, then the header). Lines and spaces are kept as typed.
          </div>
        </div>
      </Row>

    </div>
  )
}

// ── cssexpr language — scoped autocomplete for the Expression window ──────────
// Guard flag — cannot use monaco.__cssexprReady because ES module objects are
// read-only. Use a module-level variable instead.
let _cssexprReady = false
// A dedicated Monaco language so suggestions come ONLY from the form's fields and
// EXPR_BUILTINS (no JS/DOM globals like sessionStorage). The provider reads the
// current field/function list from this module-level holder, refreshed per field.
let __exprData: { fields: { name: string; caption?: string }[]; funcs: { label: string; code: string }[] } = { fields: [], funcs: [] }

function setupCssExprLanguage(monaco: any) {
  const LANG = 'cssexpr'
  if (_cssexprReady) return
  _cssexprReady = true

  monaco.languages.register({ id: LANG })
  // Light syntax highlighting: strings, numbers, function calls, operators
  monaco.languages.setMonarchTokensProvider(LANG, {
    tokenizer: {
      root: [
        [/'[^']*'/, 'string'],
        [/"[^"]*"/, 'string'],
        [/\b\d+(?:\.\d+)?\b/, 'number'],
        [/[a-zA-Z_]\w*(?=\s*\()/, 'type.identifier'],
        [/[a-zA-Z_]\w*/, 'identifier'],
        [/[+\-*/%<>=!&|?:.,()[\]]/, 'operator'],
      ],
    },
  })

  monaco.languages.registerCompletionItemProvider(LANG, {
    provideCompletionItems(model: any, position: any) {
      const word = model.getWordUntilPosition(position)
      const range = {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn,
      }
      const K = monaco.languages.CompletionItemKind
      const snippetRule = monaco.languages.CompletionItemInsertTextRule?.InsertAsSnippet
      const suggestions = [
        ...__exprData.fields.map(f => ({
          label: f.name,
          kind: K.Field,
          detail: f.caption ? `field · ${f.caption}` : 'field',
          insertText: f.name,
          range,
        })),
        ...__exprData.funcs.map(fn => ({
          label: fn.label,
          kind: K.Function,
          detail: (fn as any).hint || 'EXPR_BUILTINS',
          insertText: fn.code,
          insertTextRules: snippetRule,
          range,
        })),
      ]
      return { suggestions }
    },
  })
}

// ── ExprHelperBar — field list + EXPR_BUILTINS chips for the Expression window ─
function ExprHelperBar({ fields, funcs, onInsert }: {
  fields: { name: string; caption?: string }[]
  funcs: { label: string; code: string }[]
  onInsert: (t: string) => void
}) {
  const [tab, setTab] = React.useState<'fields' | 'funcs'>('fields')
  const chip: React.CSSProperties = {
    padding: '3px 9px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff',
    color: '#374151', fontSize: 11, fontFamily: "'JetBrains Mono', monospace", cursor: 'pointer',
  }
  const items = tab === 'fields'
    ? fields.map(f => ({ key: f.name, label: f.name, code: f.name }))
    : funcs.map(f => ({ key: f.label, label: f.label, code: f.code, hint: (f as any).hint as string | undefined }))
  return (
    <div style={{ marginTop: 8, border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
      <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb' }}>
        {(['fields', 'funcs'] as const).map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            flex: 1, padding: '6px 0', fontSize: 11, fontWeight: 700, cursor: 'pointer', border: 'none',
            background: tab === t ? '#f3f4f6' : '#fff',
            color: tab === t ? '#0747bd' : '#9ca3af',
            textTransform: 'uppercase', letterSpacing: '0.05em',
          }}>
            {t === 'fields' ? `Fields (${fields.length})` : `Functions (${funcs.length})`}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: 10, maxHeight: 150, overflowY: 'auto' }}>
        {items.length === 0
          ? <span style={{ fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>none</span>
          : items.map(it => (
            <button key={it.key} title={(it as any).hint ? `${(it as any).hint}\n\n${it.code}` : it.code} style={chip}
              onClick={() => onInsert(it.code)}
              onMouseEnter={e => { e.currentTarget.style.borderColor = '#0747bd'; e.currentTarget.style.color = '#0747bd' }}
              onMouseLeave={e => { e.currentTarget.style.borderColor = '#d1d5db'; e.currentTarget.style.color = '#374151' }}>
              {it.label}
            </button>
          ))
        }
      </div>

    </div>
  )
}

// ── Expression Panel — Monaco editor for SQL/expr modes ──────────────────────
// "Params detected" chips: each :param with the DC(s) that have a field of that name; none → red ⚠
// (that param will be empty / null at run time). ":name*" (optional) is matched without the "*".
// Application variables: built-in (login) ones + Settings → Application Parameters (loaded once per app)
const BUILTIN_APP_VARS = ['username', 'userrole', 'usergroup', 'appname', 'permissions']
const _appVarCache: Record<string, Promise<string[]>> = {}
function useAppVarNames(): Set<string> {
  const app = useAuthStore(s => s.app)
  const [names, setNames] = useState<string[]>([])
  useEffect(() => {
    if (!app) return
    _appVarCache[app] = _appVarCache[app] ?? getAppProps(app)
      .then(r => ((r.data?.appprops?.parameters ?? r.data?.parameters ?? []) as any[]).filter(p => p?.name).map(p => String(p.name)))
      .catch(() => [] as string[])
    let live = true
    _appVarCache[app].then(n => { if (live) setNames(n) })
    return () => { live = false }
  }, [app])
  return new Set([...BUILTIN_APP_VARS, ...names].map(n => n.toLowerCase()))
}

function ParamChips({ names, docs }: { names: string[]; docs?: IDocumentData[] }) {
  const appVars = useAppVarNames()
  if (!names.length) return null
  const where = new Map<string, string[]>()
  ;(docs ?? []).forEach(d => (d.fields ?? []).forEach(f => {
    const k = String(f.name ?? '').toLowerCase(); if (!k) return
    const dc = String((d as any).name || (d as any).dcName || d.caption || '')
    const arr = where.get(k) ?? []; if (dc && !arr.includes(dc)) arr.push(dc); where.set(k, arr)
  }))
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ fontSize: 11, color: '#6b7280' }}>Params detected:</span>
      {names.map((n, i) => {
        const bare = n.replace(/\*$/, '')
        const dcs = where.get(bare.toLowerCase())
        const isApp = appVars.has(bare.toLowerCase())
        const missing = !dcs && !isApp
        return (
          <span key={`${n}_${i}`} title={missing ? `No field "${bare}" in this form and no application variable` : [dcs ? `${bare} — ${dcs.join(', ')}` : '', isApp ? 'application variable' : ''].filter(Boolean).join(' · ')} style={{
            display: 'inline-flex', alignItems: 'center', gap: 5,
            fontSize: 11, padding: '2px 8px', borderRadius: 4,
            background: missing ? '#fee2e2' : '#fef3c7', color: missing ? '#b91c1c' : '#92400e',
            border: missing ? '1px solid #fca5a5' : '1px solid transparent',
            fontFamily: "'JetBrains Mono', monospace", fontWeight: 600,
          }}>
            :{n}
            {missing && <span>⚠ no field</span>}
            {dcs && <span style={{ fontWeight: 500, fontSize: 10, padding: '0 5px', borderRadius: 3, background: 'rgba(146,64,14,.12)' }}>{dcs.join(', ')}</span>}
            {!dcs && isApp && <span style={{ fontWeight: 600, fontSize: 10, padding: '0 5px', borderRadius: 3, background: '#dbeafe', color: '#1d4ed8' }}>app</span>}
          </span>
        )
      })}
    </div>
  )
}

function ExpressionPanel({ field, onChange, docs }: { field: IField; onChange: (f: IField) => void; docs: IDocumentData[] }) {
  const set = <K extends keyof IField>(k: K, v: IField[K]) => onChange({ ...field, [k]: v })
  const isFill = field.modeOfEntry === InputType.Fill
  const isAutoGen = field.modeOfEntry === InputType.AutoGenerate
  const isSQLMode = field.exprMode === 'sql'
  const isExprMode = field.exprMode === 'expr'

  // Field names from the DC that owns this field (for sourceColumn / seqColumn selects)
  const ownerDoc = docs.find(d => d.fields.some(f => f.key === field.key))
  const dcFieldOptions = [
    { label: '— none —', value: '' },
    ...(ownerDoc?.fields ?? [])
      .filter(f => f.key !== field.key && !!f.name)
      .map(f => ({ label: `${f.name}  (${f.caption})`, value: f.name })),
  ]

  const { app } = useAuthStore()
  const [running, setRunning] = React.useState(false)
  const [runResult, setRunResult] = React.useState<{
    status: boolean
    metaData?: { name: string; dbTypeName: string; nullable: boolean; byteSize?: number }[]
    errMessage?: string
  } | null>(null)

  // Reset run result when switching modes or fields
  React.useEffect(() => { setRunResult(null) }, [field.key, field.exprMode])

  // ── Expression helper: insert field names / builtins at the cursor ──────────
  const exprEditorRef = React.useRef<any>(null)
  const insertExpr = (text: string) => {
    const ed = exprEditorRef.current
    if (ed) {
      const sel = ed.getSelection()
      ed.executeEdits('expr-helper', [{ range: sel, text, forceMoveMarkers: true }])
      ed.focus()
    } else {
      const cur = field.expression || ''
      set('expression', cur ? `${cur} ${text}` : text)
    }
  }
  // Unique field names across all docs (excluding this field)
  const allExprFields = Array.from(new Map(
    docs.flatMap(d => d.fields)
      .filter(f => !!f.name && f.key !== field.key)
      .map(f => [f.name, { name: f.name, caption: f.caption }])
  ).values())
  // All EXPR_BUILTINS
  // Everything the css-app expression engine understands (EXPR_BUILTINS + row helpers).
  // hint = chip tooltip / autocomplete detail.
  const firstGrid = (((docs ?? []) as any[]).find(d => d.asGrid || d.asPopGrid)?.name) || 'dc2'
  const EXPR_FUNCS: { label: string; code: string; hint?: string }[] = [
    // ── Dates ──
    { label: 'today',      code: 'today()',                          hint: "Today's date" },
    { label: 'now',        code: 'now()',                            hint: 'Current date and time' },
    { label: 'year',       code: 'year()',                           hint: 'Current year (2026)' },
    { label: 'month',      code: 'month()',                          hint: 'Current month (1–12)' },
    { label: 'formatDate', code: "formatDate(today(), 'DD/MM/YYYY')", hint: 'Date → text in a format' },
    { label: 'addToDate',  code: 'addToDate(today(), 1)',            hint: 'Add / subtract days' },
    { label: 'addToMonth', code: 'addToMonth(today(), 1)',           hint: 'Add / subtract months' },
    { label: 'addToYear',  code: 'addToYear(today(), 1)',            hint: 'Add / subtract years' },
    { label: 'dayOf',      code: 'dayOf(today())',                   hint: 'Day of a date (1–31)' },
    { label: 'monthOf',    code: 'monthOf(today())',                 hint: 'Month of a date (1–12)' },
    { label: 'yearOf',     code: 'yearOf(today())',                  hint: 'Year of a date' },
    { label: 'dateDiff',   code: 'dateDiff(date1, date2)',           hint: 'Days between two dates' },
    { label: 'toDate',     code: 'toDate(v)',                        hint: 'Date → number for comparing: toDate(shipdate) < toDate(podate)' },
    { label: 'mmYY',       code: 'mmYY(today())',                    hint: 'MMYY text (0926) — doc-number prefixes' },
    { label: 'yyMM',       code: 'yyMM(today())',                    hint: 'YYMM text (2609)' },
    { label: 'mmYYYY',     code: 'mmYYYY(today())',                  hint: 'MMYYYY text (092026)' },
    // ── Text ──
    { label: 'upper',      code: 'upper(s)',                         hint: 'UPPER CASE' },
    { label: 'lower',      code: 'lower(s)',                         hint: 'lower case' },
    { label: 'concat',     code: 'concat(a, b)',                     hint: 'Join values (any number of arguments)' },
    { label: 'padStart',   code: "padStart(n, 4, '0')",              hint: 'Left-pad: 7 → 0007' },
    { label: 'randomNo',   code: 'randomNo(15)',                     hint: 'Random key (set once for a new row)' },
    // ── Numbers ──
    { label: 'roundTo',    code: 'roundTo(v, 2)',                    hint: 'Round to N decimals' },
    { label: 'toNum',      code: 'toNum(v)',                         hint: 'Text / empty → number (0)' },
    { label: 'total',      code: 'total(values)',                    hint: 'Sum of a list of values' },
    { label: 'amountInWords', code: 'amountInWords(v)',              hint: "Amount in words (Lakh/Crore); amountInWords(v, 'USD')" },
    { label: 'express',    code: 'express(formula)',                 hint: 'Evaluate a formula stored in a field' },
    // ── Grid rows ──
    { label: 'getRowValue', code: "getRowValue('field', $rowIndex - 1)", hint: 'Value of another row of this grid (previous row: $rowIndex - 1)' },
    { label: '$rowIndex',  code: '$rowIndex',                        hint: 'Index of this row (0-based) — for getRowValue' },
    { label: 'sumWhere',   code: `${firstGrid}.sumWhere('matchField', value, 'qtyField')`, hint: 'Sum qtyField of a grid where matchField = value' },
    { label: 'sumWhereTill', code: `${firstGrid}.sumWhereTill('qtyField', (r) => r.field == value, (r) => false)`, hint: 'Running sum with where / till conditions' },
    // Row position (grid / sub-grid rows): in a pop-up sub-grid, rowNo counts within its parent
    { label: 'rowNo',          code: 'rowNo',          hint: "This row's number (sub-grid: within its parent)" },
    { label: 'rowIndex',       code: 'rowIndex',       hint: 'Same as rowNo, 0-based' },
    { label: 'runningRowNo',   code: 'runningRowNo',   hint: 'Number continuing across parents: 1,2,3 then 4,5,6,7' },
    { label: 'parentRowNo',    code: 'parentRowNo',    hint: "Parent grid row's number (sub-grid rows)" },
    { label: 'parentRowIndex', code: 'parentRowIndex', hint: "Parent grid row's number, 0-based" },
    ...((docs ?? []) as any[]).filter(d => d.asGrid || d.asPopGrid).map(d => ({ label: `row${d.name}`, code: `row${d.name}`, hint: `Row number at level ${d.name} (${d.caption || d.name})` })),
  ]
  // Keep the completion provider's data current for this field/form
  React.useEffect(() => { __exprData = { fields: allExprFields, funcs: EXPR_FUNCS } })

  const handleRunSQL = async () => {
    const sql = field.sql?.sql?.trim()
    if (!sql || !app) return
    setRunning(true); setRunResult(null)
    try {
      // executeSQL imported statically at top
      const { data: res } = await executeSQL(app, sql)
      if (res.status) {
        setRunResult({ status: true, metaData: res.data?.metaData || [] })
      } else {
        setRunResult({ status: false, errMessage: res.error?.errMessage || 'Query failed' })
      }
    } catch (e: any) {
      setRunResult({ status: false, errMessage: e?.response?.data?.error?.errMessage || e.message || 'Failed' })
    } finally { setRunning(false) }
  }

  const dbTypeColor = (t: string) => {
    if (['NUMBER', 'FLOAT'].includes(t)) return { c: '#1d4ed8', bg: '#dbeafe' }
    if (['DATE', 'TIMESTAMP'].includes(t)) return { c: '#6d28d9', bg: '#ede9fe' }
    if (['BOOLEAN'].includes(t)) return { c: '#0f766e', bg: '#ccfbf1' }
    return { c: '#374151', bg: '#f3f4f6' }
  }

  return (
    <div style={{ padding: '16px 0' }}>

      {/* Mode selector */}
      <Row label="Mode" hidden={isFill || isAutoGen}>
        <Sel value={field.exprMode || 'none'} onChange={v => {
          set('exprMode', v as IField['exprMode'])
          setRunResult(null)
        }} options={[
          { label: 'None', value: 'none' },
          { label: 'Expression', value: 'expr' },
          { label: 'SQL', value: 'sql' },
        ]} />
      </Row>
      {/* ── SQL mode — Monaco editor + Run button ── */}
      {isSQLMode && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              SQL Query
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{
                fontSize: 11, fontFamily: "'JetBrains Mono', monospace",
                color: runResult === null ? '#9ca3af' : runResult.status ? '#16a34a' : '#dc2626'
              }}>
                {runResult === null
                  ? (app ? `app: ${app}` : 'no app selected')
                  : runResult.status
                    ? `✓ ${runResult.metaData?.length ?? 0} column${runResult.metaData?.length !== 1 ? 's' : ''}`
                    : `✗ ${runResult.errMessage}`}
              </span>
              <button
                onClick={handleRunSQL}
                disabled={running || !field.sql?.sql?.trim() || !app}
                style={{
                  display: 'flex', alignItems: 'center', gap: 5,
                  padding: '5px 14px', borderRadius: 6, cursor: (running || !field.sql?.sql?.trim() || !app) ? 'not-allowed' : 'pointer',
                  fontSize: 12, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
                  border: 'none', background: running ? '#6b9fef' : '#0747bd', color: '#fff',
                  opacity: (!field.sql?.sql?.trim() || !app) ? 0.5 : 1, transition: 'background .15s',
                }}
              >
                {running
                  ? <><span style={{ display: 'inline-block', width: 10, height: 10, border: '2px solid rgba(255,255,255,.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin .6s linear infinite' }} /> Running</>
                  : <><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg> Run</>
                }
              </button>
            </div>
          </div>

          {/* Monaco SQL editor */}
          <div style={{ border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>
            <MonacoEditor
              height="200px"
              language="sql"
              theme="vs"
              value={field.sql?.sql || ''}
              onChange={v => {
                const sqlText = (v ?? '')
                // Auto-extract :paramname bind variables
                const bindRe = /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g
                const params: string[] = []
                let bm: RegExpExecArray | null
                while ((bm = bindRe.exec(sqlText)) !== null) {
                  if (!params.includes(bm[1])) params.push(bm[1])
                }
                onChange({ ...field, sql: { ...field.sql, sql: sqlText, params } })
                setRunResult(null)
              }}
              options={{
                fontSize: 13,
                fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                fontLigatures: true,
                lineNumbers: 'on',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                tabSize: 2,
                automaticLayout: true,
                padding: { top: 10, bottom: 10 },
                renderLineHighlight: 'line',
                scrollbar: { verticalScrollbarSize: 6 },
                fixedOverflowWidgets: true,
                suggest: { showKeywords: true },
              }}
            />
          </div>

          {/* Params detected */}
          {(field.sql?.params ?? []).length > 0 && (
            <div style={{ marginTop: 6 }}>
              <ParamChips docs={docs} names={(field.sql.params as any[]).map((p, pi) => typeof p === 'string' ? p : (p?.paramName ?? String(pi)))} />
            </div>
          )}

          {/* Metadata result table */}
          {runResult?.status && runResult.metaData && runResult.metaData.length > 0 && (
            <div style={{ border: '1px solid #e5e7eb', borderRadius: 6, overflow: 'hidden', marginTop: 8 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px 80px', background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
                {['Column', 'DB Type', 'Nullable'].map(h => (
                  <div key={h} style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</div>
                ))}
              </div>
              {runResult.metaData.map((col, i) => {
                const tc = dbTypeColor(col.dbTypeName)
                return (
                  <div key={col.name} style={{ display: 'grid', gridTemplateColumns: '1fr 120px 80px', background: i % 2 === 0 ? '#fff' : '#fafafa', borderBottom: i < runResult.metaData!.length - 1 ? '1px solid #f3f4f6' : 'none' }}>
                    <div style={{ padding: '7px 10px', fontSize: 12, fontFamily: "'JetBrains Mono', monospace", color: '#111', fontWeight: 600 }}>{col.name}</div>
                    <div style={{ padding: '7px 10px' }}>
                      <span style={{ display: 'inline-block', padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, fontFamily: "'JetBrains Mono', monospace", color: tc.c, background: tc.bg }}>{col.dbTypeName}</span>
                    </div>
                    <div style={{ padding: '7px 10px', fontSize: 12, color: col.nullable ? '#9ca3af' : '#16a34a' }}>{col.nullable ? 'NULL' : 'NOT NULL'}</div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Expression mode — Monaco JS editor ── */}
      {isExprMode && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom: 6 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Expression
            </div>
            <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:12, color:'#374151', cursor:'pointer', userSelect:'none' }}>
              <DCTog
                value={field.isCalculated !== false}
                onChange={v => set('isCalculated', v)}
              />
              <span style={{ fontWeight: 600 }}>
                {field.isCalculated !== false ? 'Calculated (readonly)' : 'Default value only (user can override)'}
              </span>
            </label>
            <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:12, color:'#374151', cursor:'pointer', userSelect:'none', marginTop:6 }}>
              <DCTog
                value={!!field.recalcOnLoad}
                onChange={v => set('recalcOnLoad', v || undefined)}
              />
              <span style={{ fontWeight: 600, color: !!field.recalcOnLoad ? '#0747bd' : '#6b7280' }}>
                Recalc On Load — always recalculate when opening record (ignore DB value)
              </span>
            </label>
          </div>
          <div style={{ border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>
            <MonacoEditor
              height="160px"
              language="cssexpr"
              theme="vs"
              value={field.expression || ''}
              onChange={v => set('expression', v ?? '')}
              onMount={(ed: any, monaco: any) => { setupCssExprLanguage(monaco); exprEditorRef.current = ed }}
              options={{
                fontSize: 13,
                fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                fontLigatures: true,
                lineNumbers: 'off',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                tabSize: 2,
                automaticLayout: true,
                padding: { top: 10, bottom: 10 },
                renderLineHighlight: 'none',
                scrollbar: { verticalScrollbarSize: 6 },
                fixedOverflowWidgets: true,
                // Curated autocomplete: only form fields + EXPR_BUILTINS (cssexpr lang)
                quickSuggestions: true,
                suggestOnTriggerCharacters: true,
                suggest: { showWords: false },
                hover: { enabled: false },
                parameterHints: { enabled: false },
              }}
            />
          </div>
          <ExprHelperBar fields={allExprFields} funcs={EXPR_FUNCS} onInsert={insertExpr} />
        </div>
      )}

      {/* Fill fields */}
      {isFill && (() => {
        // All Select-mode fields in the form (across all docs), excluding this field
        const selectFields = docs
          .flatMap(d => d.fields)
          .filter(f => f.modeOfEntry === InputType.Select && f.key !== field.key)

        // SQL columns from the chosen source field
        const sourceField = selectFields.find(f => f.name === field.fillSource)
        const sqlColumns: string[] = sourceField?.sql?.fields ?? []

        return (
          <>
            <Row label="Fill Source">
              <Sel
                value={field.fillSource || ''}
                onChange={v => set('fillSource', v as any)}
                options={[
                  { label: '— select field —', value: '' },
                  ...selectFields.map(f => ({ label: `${f.name}  (${f.caption})`, value: f.name })),
                ]}
              />
            </Row>
            <Row label="Fill Target">
              <Sel
                value={field.fillTarget || ''}
                onChange={v => set('fillTarget', v as any)}
                options={[
                  { label: sqlColumns.length === 0 ? '— run SQL on source first —' : '— select column —', value: '' },
                  ...sqlColumns.map(c => ({ label: c, value: c })),
                ]}
              />
            </Row>
          </>
        )
      })()}

      {/* ── Auto Generate fields ── */}
      {isAutoGen && (() => {
        const agType = (field.agSourceType || 'Field') as 'Field'|'Expression'|'SQL'
        const sep    = field.agSeparator ?? '/'
        const numLen = field.agNumLength || 3
        const typeOpts = [
          { label: 'Field',      value: 'Field'      },
          { label: 'Expression', value: 'Expression' },
          { label: 'SQL',        value: 'SQL'        },
        ]
        // Preview string
        const srcPart = agType === 'Field' ? (field.sourceColumn || 'source')
          : agType === 'Expression'
            ? (field.agSourceExpr || '').split(',').map((p:string) => p.trim()).filter(Boolean)
                .map((p:string) => p.startsWith("'") && p.endsWith("'") ? p.slice(1,-1) : p).join(sep)
            : '(SQL)'
        const seqPart = agType === 'Field' ? (field.seqColumn || 'seq')
          : agType === 'Expression'
            ? (field.agSeqExpr || '').split(',').map((p:string) => p.trim()).filter(Boolean)
                .map((p:string) => p.startsWith("'") && p.endsWith("'") ? p.slice(1,-1) : p).join(sep)
            : '(SQL)'
        const numStr  = '0'.repeat(numLen)
        // Preview: srcPart + sep + numStr (seqPart is WHERE column, not shown in final value)
        const preview = `${srcPart}${sep}${numStr}`
        return (<>
          {/* Single Type selector */}
          <Row label="Type">
            <Sel value={agType} onChange={v => set('agSourceType', v as any)} options={typeOpts} />
          </Row>

          {/* Field mode */}
          {agType === 'Field' && (<>
            <Row label="Source Column">
              <Sel value={field.sourceColumn || ''} onChange={v => set('sourceColumn', v)} options={dcFieldOptions} />
            </Row>
            <Row label="Sequence Column">
              <Sel value={field.seqColumn || ''} onChange={v => set('seqColumn', v)} options={dcFieldOptions} />
            </Row>
          </>)}

          {/* Expression mode */}
          {agType === 'Expression' && (<>
            <Row label="Source Parts">
              <input value={field.agSourceExpr || ''} onChange={e => set('agSourceExpr', e.target.value)}
                placeholder="compcode,finyear,'AP'"
                style={{ width:'100%', padding:'6px 10px', borderRadius:6, border:'1px solid #d1d5db', fontSize:12, fontFamily:'monospace', background:'#fff', color:'#111827' }} />
              <div style={{ fontSize:10, color:'#6b7280', marginTop:3 }}>Comma-separated: field names or 'quoted strings'</div>
            </Row>
            <Row label="Sequence Column">
              <input value={field.agSeqExpr || ''} onChange={e => set('agSeqExpr', e.target.value)}
                placeholder="dprefix"
                style={{ width:'100%', padding:'6px 10px', borderRadius:6, border:'1px solid #d1d5db', fontSize:12, fontFamily:'monospace', background:'#fff', color:'#111827' }} />
              <div style={{ fontSize:10, color:'#6b7280', marginTop:3 }}>Single DB column that stores prefix (WHERE column). Leave empty → LIKE scan on docid</div>
            </Row>
          </>)}

          {/* SQL mode */}
          {agType === 'SQL' && (<>
            <Row label="Source SQL">
              <textarea value={field.agSourceSQL || ''} onChange={e => set('agSourceSQL', e.target.value)}
                rows={2} placeholder="SELECT prefix FROM doctypes WHERE name=:doctype"
                style={{ width:'100%', padding:'6px 10px', borderRadius:6, border:'1px solid #d1d5db', fontSize:11, fontFamily:'monospace', resize:'vertical' as const, background:'#fff', color:'#111827' }} />
            </Row>
            <Row label="Sequence SQL">
              <textarea value={field.agSeqSQL || ''} onChange={e => set('agSeqSQL', e.target.value)}
                rows={2} placeholder="SELECT NVL(MAX(seqno),0)+1 FROM invoices WHERE prefix=:prefix"
                style={{ width:'100%', padding:'6px 10px', borderRadius:6, border:'1px solid #d1d5db', fontSize:11, fontFamily:'monospace', resize:'vertical' as const, background:'#fff', color:'#111827' }} />
            </Row>
          </>)}

          {/* Number Length + Separator — one row */}
          <Row label="Number Length">
            <div style={{ display:'flex', alignItems:'center', gap:12 }}>
              <Num value={field.agNumLength} onChange={v => set('agNumLength', v)} min={1} max={20} />
              <span style={{ fontSize:12, color:'#6b7280' }}>Separator</span>
              <input value={sep} onChange={e => set('agSeparator', e.target.value)}
                style={{ width:50, padding:'4px 8px', borderRadius:6, border:'1px solid #d1d5db', fontSize:13, textAlign:'center', background:'#fff', color:'#111827' }} />
            </div>
          </Row>

          {/* Preview */}
          <Row label="Preview">
            <div style={{ fontSize:12, fontFamily:'monospace', color:'#374151', background:'#f9fafb', padding:'6px 10px', borderRadius:6, border:'1px solid #e5e7eb' }}>
              {preview}
            </div>
          </Row>
        </>)
      })()}

      <Row label="Auto Refresh" hidden={true}>
         {/* hidden={!isExprMode && !isSQLMode} */}
        <Toggle value={!!field.autoRefresh} onChange={v => set('autoRefresh', v)} />
      </Row>

    </div>
  )
}


// ── DbTriggersPanel ────────────────────────────────────────────────────────────
// Shown in the Document (DC) properties panel.
// Lets designers define PostgreSQL BEFORE/AFTER triggers on the document's table.
// Each trigger generates a PL/pgSQL FUNCTION + TRIGGER DDL that the server
// executes when the form schema is saved (POST/PUT /api/app-users/:app/form).
//
// Equivalent Oracle pattern:
//   CREATE OR REPLACE TRIGGER GARMENT.ACCGRNQTYUPVAL
//     BEFORE UPDATE ON "ACCGRNDET" FOR EACH ROW
//   BEGIN
//     IF (NEW.QTY - OLD.BILLQTY) < 0 THEN
//       RAISE EXCEPTION 'GRN Qty Cannot Less Than Billed Qty';
//     END IF;
//   END;
//
// PostgreSQL equivalent generated by this panel:
//   CREATE OR REPLACE FUNCTION garment_accgrnqtyupval_fn()
//   RETURNS TRIGGER LANGUAGE plpgsql AS $$
//   BEGIN
//     IF (NEW.QTY - OLD.BILLQTY) < 0 AND NEW.QTY != OLD.BILLQTY THEN
//       RAISE EXCEPTION 'GRN Qty Cannot Less Than Billed Qty';
//     END IF;
//     RETURN NEW;
//   END;
//   $$;
//   CREATE OR REPLACE TRIGGER garment_accgrnqtyupval
//     BEFORE UPDATE ON "ACCGRNDET"
//     FOR EACH ROW EXECUTE FUNCTION garment_accgrnqtyupval_fn();

const DB_TRIGGER_PLACEHOLDER = `  -- Use NEW.column_name and OLD.column_name (like Oracle :NEW/:OLD)
  -- Raise an error with: RAISE EXCEPTION 'Your error message here';
  -- Return NEW for BEFORE row triggers (required). In DELETE triggers NEW is NULL:
  -- use RETURN OLD (on save, RETURN NEW becomes RETURN COALESCE(NEW, OLD) automatically).
  -- Example:
  IF (NEW.qty - OLD.billqty) < 0 AND NEW.qty != OLD.billqty THEN
    RAISE EXCEPTION 'GRN Qty Cannot Less Than Billed Qty';
  ELSIF (NEW.qty - NEW.billqty) < 0 AND NEW.billqty > 0 THEN
    RAISE EXCEPTION 'Bill Qty Cannot Greater Than GRN Qty';
  END IF;
  RETURN NEW;`

function DbTriggersPanel({
  tableName, triggers, onChange,
}: {
  tableName: string
  triggers: IDbTrigger[]
  onChange: (t: IDbTrigger[]) => void
}) {
  const [sel, setSel] = React.useState(0)
  const idx = Math.min(sel, Math.max(0, triggers.length - 1))
  const cur = triggers[idx] as IDbTrigger | undefined

  const addTrigger = () => {
    const next: IDbTrigger[] = [
      ...triggers,
      {
        id: uid(),
        name: `trg_${(tableName || 'tbl').toLowerCase()}_${triggers.length + 1}`,
        triggerEvent: 'BEFORE',
        triggerOps: 'UPDATE',
        timing: 'ROW',
        body: DB_TRIGGER_PLACEHOLDER,
        enabled: true,
      },
    ]
    onChange(next); setSel(next.length - 1)
  }

  const removeTrigger = () => {
    if (!triggers.length) return
    onChange(triggers.filter((_, i) => i !== idx)); setSel(0)
  }

  const patch = (p: Partial<IDbTrigger>) =>
    onChange(triggers.map((t, i) => i === idx ? { ...t, ...p } : t))

  // ── Build preview DDL ──────────────────────────────────────────────────────
  const previewDDL = (t: IDbTrigger, tbl: string): string => {
    if (!t || !tbl) return ''
    const fnName  = `${t.name.toLowerCase()}_fn`
    const trgName = t.name.toLowerCase()
    const rowStmt = t.timing === 'ROW' ? 'FOR EACH ROW' : 'FOR EACH STATEMENT'
    const returnLine = t.timing === 'ROW' && t.triggerEvent === 'BEFORE'
      ? ''  // user must put RETURN NEW in the body
      : ''
    return (
`-- Function
CREATE OR REPLACE FUNCTION ${fnName}()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
${/DELETE/i.test(String(t.triggerOps || '')) ? String(t.body || '  -- (empty body)').replace(/RETURN\s+NEW\s*;/gi, 'RETURN COALESCE(NEW, OLD);') : (t.body || '  -- (empty body)')}
END;
$$;

-- Trigger
CREATE OR REPLACE TRIGGER ${trgName}
  ${t.triggerEvent} ${t.triggerOps}
  ON "${tbl}"
  ${rowStmt}
  EXECUTE FUNCTION ${fnName}();${returnLine}`
    )
  }

  const sqBtn = (color: string, border: string): React.CSSProperties => ({
    width: 34, height: 34, borderRadius: 6, border: `1px solid ${border}`, background: '#fff',
    color, cursor: 'pointer', fontSize: 18, lineHeight: 1, flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  })

  const OpsBtn = ({ op }: { op: string }) => {
    const current = (cur?.triggerOps || '').split(' OR ').map(s => s.trim()).filter(Boolean)
    const active = current.includes(op)
    return (
      <button type="button"
        onClick={() => {
          const next = active
            ? current.filter(x => x !== op)
            : [...current, op]
          patch({ triggerOps: next.join(' OR ') })
        }}
        style={{
          padding: '3px 12px', borderRadius: 5, fontSize: 12, cursor: 'pointer',
          fontFamily: "'Outfit', sans-serif", fontWeight: active ? 700 : 400,
          border: `2px solid ${active ? '#0747bd' : '#d1d5db'}`,
          background: active ? '#eff6ff' : '#fff',
          color: active ? '#0747bd' : '#6b7280',
          transition: 'all .12s',
        }}>
        {op}
      </button>
    )
  }

  return (
    <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '9px 14px', background: '#1e3a5f', color: '#fff',
      }}>
        <span style={{ fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif", letterSpacing: '0.02em' }}>
          🗄️ DB Triggers
          {tableName && (
            <span style={{ marginLeft: 8, fontSize: 11, opacity: 0.7, fontWeight: 400, fontFamily: "'JetBrains Mono', monospace" }}>
              {tableName}
            </span>
          )}
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select
            value={idx}
            onChange={e => setSel(Number(e.target.value))}
            disabled={!triggers.length}
            style={{
              padding: '3px 8px', borderRadius: 5, border: '1px solid rgba(255,255,255,0.3)',
              background: 'rgba(255,255,255,0.12)', color: '#fff', fontSize: 12,
              fontFamily: "'Outfit', sans-serif", cursor: triggers.length ? 'pointer' : 'default',
              minWidth: 140,
            }}>
            {triggers.length === 0 && <option style={{ color: '#111' }}>— no triggers —</option>}
            {triggers.map((t, i) => (
              <option key={t.id} value={i} style={{ color: '#111', background: '#fff' }}>
                {t.name || `trigger_${i + 1}`}
                {!t.enabled ? ' (disabled)' : ''}
              </option>
            ))}
          </select>
          <button type="button" onClick={addTrigger} title="Add trigger"
            style={{ ...sqBtn('#fff', 'rgba(255,255,255,0.35)'), background: 'rgba(255,255,255,0.15)', fontSize: 20 }}>
            +
          </button>
          {triggers.length > 0 && (
            <button type="button" onClick={removeTrigger} title="Remove trigger"
              style={{ ...sqBtn('#fca5a5', 'rgba(255,100,100,0.4)'), background: 'rgba(255,80,80,0.15)' }}>
              ×
            </button>
          )}
        </div>
      </div>

      {cur && (
        <div style={{ padding: '14px 16px', background: '#fff' }}>
          {/* Trigger Name */}
          <Row label="Trigger Name">
            <Inp
              value={cur.name}
              onChange={v => patch({ name: v.toLowerCase().replace(/[^a-z0-9_]/g, '_') })}
              mono
              placeholder="trg_tablename_action"
            />
          </Row>

          {/* Enabled toggle */}
          <Row label="Enabled">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Toggle value={cur.enabled} onChange={v => patch({ enabled: v })} />
              {!cur.enabled && (
                <span style={{ fontSize: 11, color: '#dc2626', fontFamily: "'Outfit', sans-serif" }}>
                  Trigger will be DROPPED from DB when form is saved
                </span>
              )}
            </div>
          </Row>

          {/* Event: BEFORE / AFTER */}
          <Row label="Trigger Event">
            <div style={{ display: 'flex', gap: 8 }}>
              {(['BEFORE', 'AFTER'] as const).map(ev => (
                <button key={ev} type="button"
                  onClick={() => patch({ triggerEvent: ev })}
                  style={{
                    padding: '4px 18px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
                    fontFamily: "'Outfit', sans-serif", fontWeight: cur.triggerEvent === ev ? 700 : 400,
                    border: `2px solid ${cur.triggerEvent === ev ? '#0747bd' : '#d1d5db'}`,
                    background: cur.triggerEvent === ev ? '#eff6ff' : '#fff',
                    color: cur.triggerEvent === ev ? '#0747bd' : '#6b7280',
                  }}>
                  {ev}
                </button>
              ))}
            </div>
          </Row>

          {/* Operations: INSERT / UPDATE / DELETE */}
          <Row label="Operations">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <OpsBtn op="INSERT" />
                <OpsBtn op="UPDATE" />
                <OpsBtn op="DELETE" />
              </div>
              <div style={{ fontSize: 10, color: '#9ca3af', fontFamily: "'Outfit', sans-serif" }}>
                Selected ops joined as <code>INSERT OR UPDATE</code> in the DDL
              </div>
            </div>
          </Row>

          {/* Timing: ROW / STATEMENT */}
          <Row label="For Each">
            <div style={{ display: 'flex', gap: 8 }}>
              {([['ROW', 'FOR EACH ROW'], ['STATEMENT', 'FOR EACH STATEMENT']] as const).map(([val, label]) => (
                <button key={val} type="button"
                  onClick={() => patch({ timing: val })}
                  style={{
                    padding: '4px 14px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
                    fontFamily: "'Outfit', sans-serif", fontWeight: cur.timing === val ? 700 : 400,
                    border: `2px solid ${cur.timing === val ? '#0747bd' : '#d1d5db'}`,
                    background: cur.timing === val ? '#eff6ff' : '#fff',
                    color: cur.timing === val ? '#0747bd' : '#6b7280',
                  }}>
                  {label}
                </button>
              ))}
            </div>
          </Row>

          {/* Body — PL/pgSQL between BEGIN...END */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 13, color: '#374151', fontWeight: 500 }}>Trigger Body</span>
              <span style={{ fontSize: 10, color: '#9ca3af', fontFamily: "'Outfit', sans-serif" }}>
                PL/pgSQL between BEGIN … END  ·  Use <code>NEW.col</code> / <code>OLD.col</code>  ·  <code>RAISE EXCEPTION 'msg'</code> to block
              </span>
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: '#6b7280', marginBottom: 4, userSelect: 'none' }}>
              BEGIN
            </div>
            <MonacoEditor
              height={180}
              language="sql"
              value={cur.body}
              onChange={v => patch({ body: v ?? '' })}
              options={{
                minimap: { enabled: false },
                fontSize: 12,
                lineNumbers: 'off',
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                theme: 'vs',
                renderLineHighlight: 'none',
                folding: false,
                padding: { top: 8, bottom: 8 },
              }}
            />
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: '#6b7280', marginTop: 4, userSelect: 'none' }}>
              END;
            </div>
          </div>

          {/* Generated DDL preview */}
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
              Generated DDL Preview
              <span style={{ fontSize: 10, fontWeight: 400, color: '#9ca3af' }}>(executed on DB when form is saved)</span>
            </div>
            <pre style={{
              margin: 0, padding: '10px 12px',
              background: '#0f172a', color: '#94a3b8',
              borderRadius: 6, fontSize: 11,
              fontFamily: "'JetBrains Mono', monospace",
              overflowX: 'auto', lineHeight: 1.6,
              maxHeight: 220, overflowY: 'auto',
              whiteSpace: 'pre-wrap',
            }}>
              {previewDDL(cur, tableName)}
            </pre>
          </div>
        </div>
      )}

      {!triggers.length && (
        <div style={{ padding: '18px 16px', textAlign: 'center', color: '#9ca3af', fontSize: 12, fontFamily: "'Outfit', sans-serif", background: '#fafafa' }}>
          No DB triggers defined. Click <strong>+</strong> to add one.
        </div>
      )}

    </div>
  )
}

// ── Validation Panel ───────────────────────────────────────────────────────────
// Common regex presets offered as a hint/quick-fill for the Pattern validator.
const PATTERN_PRESETS: { label: string; pattern: string; message: string }[] = [
  { label: 'Mobile (10 digits)',  pattern: '^[6-9]\\d{9}$',                          message: 'Enter a valid 10-digit mobile' },
  { label: 'Digits only',         pattern: '^\\d+$',                                  message: 'Numbers only' },
  { label: 'Letters only',        pattern: '^[A-Za-z ]+$',                            message: 'Letters only' },
  { label: 'Alphanumeric',        pattern: '^[A-Za-z0-9]+$',                          message: 'No special characters' },
  { label: 'Email',               pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$',          message: 'Enter a valid email' },
  { label: 'PIN code (6 digits)', pattern: '^\\d{6}$',                                message: 'Enter a 6-digit PIN' },
  { label: 'PAN',                 pattern: '^[A-Z]{5}\\d{4}[A-Z]$',                   message: 'Invalid PAN' },
  { label: 'GSTIN',               pattern: '^\\d{2}[A-Z]{5}\\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$', message: 'Invalid GSTIN' },
  { label: 'HSN (4/6/8 digits)',  pattern: '^(\\d{4}|\\d{6}|\\d{8})$',                message: 'Invalid HSN' },
  { label: 'Barcode (13 digits)', pattern: '^\\d{13}$',                               message: 'Invalid barcode' },
  { label: 'IFSC',                pattern: '^[A-Z]{4}0[A-Z0-9]{6}$',                  message: 'Invalid IFSC' },
]

function ValidationPanel({ field, onChange }: { field: IField; onChange: (f: IField) => void }) {
  const set = <K extends keyof IField>(k: K, v: IField[K]) => onChange({ ...field, [k]: v })
  const isBinary = field.fieldType === FieldType.binary
  const isNumeric = field.fieldType === FieldType.numeric

  // Normalize field.validation → IFieldValidator[]  (legacy string → one validator)
  const validators: IFieldValidator[] = Array.isArray(field.validation)
    ? field.validation
    : (typeof field.validation === 'string' && field.validation.trim()
        ? [{ id: uid(), name: 'validation', expression: field.validation, message: '' }]
        : [])

  const [sel, setSel] = React.useState(0)
  const idx = Math.min(sel, Math.max(0, validators.length - 1))
  const cur = validators[idx]

  const commit = (next: IFieldValidator[]) => set('validation', next)
  const patchCur = (p: Partial<IFieldValidator>) =>
    commit(validators.map((v, i) => i === idx ? { ...v, ...p } : v))
  const addValidator = () => {
    const next = [...validators, { id: uid(), name: `validation${validators.length + 1}`, expression: '', message: '' }]
    commit(next); setSel(next.length - 1)
  }
  const removeValidator = () => {
    if (!validators.length) return
    commit(validators.filter((_, i) => i !== idx)); setSel(0)
  }

  const sqBtn = (color: string, border: string): React.CSSProperties => ({
    width: 34, height: 34, borderRadius: 6, border: `1px solid ${border}`, background: '#fff',
    color, cursor: 'pointer', fontSize: 18, lineHeight: 1, flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  })

  return (
    <div style={{ padding: '16px 0' }}>
      <Row label="Validators">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={idx} onChange={e => setSel(Number(e.target.value))} disabled={!validators.length}
            style={{ ...inp, flex: 1 }}>
            {validators.length === 0 && <option>— none —</option>}
            {validators.map((v, i) => <option key={v.id} value={i}>{v.name || `validation${i + 1}`}</option>)}
          </select>
          <button type="button" onClick={addValidator} title="Add validator" style={sqBtn('#0747bd', '#d1d5db')}>+</button>
          {validators.length > 0 &&
            <button type="button" onClick={removeValidator} title="Remove validator" style={sqBtn('#dc2626', '#fca5a5')}>×</button>}
        </div>
      </Row>

      {cur && (
        <>
          <Row label="Validator Name"><Inp value={cur.name || ''} onChange={v => patchCur({ name: v })} /></Row>
          <Row label="Trigger Type">
            <Sel value={cur.triggerType || ''} onChange={v => patchCur({ triggerType: v })}
              options={[
                { label: '— Select —', value: '' },
                { label: 'On Save', value: 'onSave' },
                { label: 'On Change', value: 'onChange' },
                { label: 'On Blur', value: 'onBlur' },
              ]} />
          </Row>
          <Row label="Minimum"><Inp value={cur.minimum || ''} onChange={v => patchCur({ minimum: v })} /></Row>
          <Row label="Maximum"><Inp value={cur.maximum || ''} onChange={v => patchCur({ maximum: v })} /></Row>
          <Row label="White Space"><Toggle value={!!cur.whiteSpace} onChange={v => patchCur({ whiteSpace: v })} /></Row>
          <Row label="Pattern Preset">
            <Sel value=""
              onChange={v => {
                if (v === '') return
                const p = PATTERN_PRESETS[Number(v)]
                if (p) patchCur({ pattern: p.pattern, message: (cur.message || '').trim() ? cur.message : p.message })
              }}
              options={[
                { label: '— pick to fill —', value: '' },
                ...PATTERN_PRESETS.map((p, i) => ({ label: p.label, value: String(i) })),
              ]} />
          </Row>
          <Row label="Pattern">
            <div style={{ flex: 1 }}>
              <Inp value={cur.pattern || ''} onChange={v => patchCur({ pattern: v })} />
              <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 4, lineHeight: 1.5, fontFamily: "'Outfit', sans-serif" }}>
                Regex without slashes. Anchor with <code>^…$</code> for a full match. Empty values aren't checked — set Allow Empty = false to make it required.
              </div>
            </div>
          </Row>
          <Row label="Expression">
            <textarea value={cur.expression || ''} onChange={e => patchCur({ expression: e.target.value })}
              rows={4} placeholder="if(balrec>0,'message',true)   or   balrec>0 ? 'message' : true"
              style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical' as const, lineHeight: 1.6 }}
              onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
              onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
          </Row>
          <Row label="Message"><Inp value={cur.message || ''} onChange={v => patchCur({ message: v })} /></Row>
        </>
      )}

      <Row label="Allow Pos" hidden={!isNumeric}>
        <Toggle value={field.allowPos} onChange={v => set('allowPos', v)} />
      </Row>
      <Row label="True Caption" hidden={!isBinary}>
        <Inp value={field.trueCaption || ''} onChange={v => set('trueCaption', v)} />
      </Row>
      <Row label="False Caption" hidden={!isBinary}>
        <Inp value={field.falseCaption || ''} onChange={v => set('falseCaption', v)} />
      </Row>

    </div>
  )
}

// ── MultiColumnSelect — tag-style multi-select from a list of column names ────
// Shows selected columns as removable tags. Unselected columns appear in a
// dropdown. Columns list comes from sql.fields (populated after Run).
function MultiColumnSelect({ columns, selected, onChange, placeholder }: {
  columns: string[]
  selected: string[]
  onChange: (v: string[]) => void
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const available = columns.filter(c => !selected.includes(c))

  const add = (col: string) => { onChange([...selected, col]); setOpen(false) }
  const remove = (col: string) => onChange(selected.filter(c => c !== col))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* Tag row */}
      <div style={{
        display: 'flex', flexWrap: 'wrap', gap: 5, minHeight: 34,
        padding: '4px 8px', border: '1px solid #d1d5db', borderRadius: 6,
        background: '#fff', cursor: 'text', boxSizing: 'border-box',
      }} onClick={() => columns.length > 0 && setOpen(o => !o)}>
        {selected.length === 0 && (
          <span style={{ fontSize: 12, color: '#9ca3af', lineHeight: '26px' }}>
            {columns.length === 0 ? 'Run query first to populate columns' : placeholder}
          </span>
        )}
        {selected.map(col => (
          <span key={col} style={{
            display: 'inline-flex', alignItems: 'center', gap: 5,
            padding: '2px 8px', borderRadius: 4,
            background: '#eff6ff', border: '1px solid #bfdbfe',
            fontSize: 12, color: '#1d4ed8',
            fontFamily: "'JetBrains Mono', monospace", fontWeight: 600,
          }}>
            {col}
            <span
              onClick={e => { e.stopPropagation(); remove(col) }}
              style={{ cursor: 'pointer', color: '#93c5fd', fontSize: 14, lineHeight: 1, fontWeight: 400 }}
              onMouseEnter={e => e.currentTarget.style.color = '#1d4ed8'}
              onMouseLeave={e => e.currentTarget.style.color = '#93c5fd'}
            >×</span>
          </span>
        ))}
        {selected.length > 0 && available.length > 0 && (
          <span style={{
            display: 'inline-flex', alignItems: 'center',
            padding: '2px 8px', borderRadius: 4, cursor: 'pointer',
            background: 'none', border: '1px dashed #d1d5db',
            fontSize: 11, color: '#9ca3af',
          }} onClick={e => { e.stopPropagation(); setOpen(o => !o) }}>
            + add
          </span>
        )}
      </div>

      {/* Dropdown */}
      {open && available.length > 0 && (
        <div style={{
          border: '1px solid #e5e7eb', borderRadius: 7,
          background: '#fff', boxShadow: '0 6px 20px rgba(0,0,0,.1)',
          overflow: 'hidden', animation: 'grpIn .1s ease',
        }}>
          {available.map(col => (
            <div
              key={col}
              onClick={() => add(col)}
              style={{
                padding: '8px 14px', fontSize: 12, cursor: 'pointer',
                fontFamily: "'JetBrains Mono', monospace", color: '#374151',
                borderBottom: '1px solid #f3f4f6',
              }}
              onMouseEnter={e => { e.currentTarget.style.background = '#eff6ff'; e.currentTarget.style.color = '#1d4ed8' }}
              onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#374151' }}
            >
              {col}
            </div>
          ))}
        </div>
      )}

      {/* "All" / "Clear" shortcut row */}
      {columns.length > 0 && (
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => { onChange([...columns]); setOpen(false) }}
            style={{
              padding: '3px 10px', borderRadius: 5, border: '1px solid #d1d5db',
              background: '#f9fafb', fontSize: 11, cursor: 'pointer', color: '#374151',
              fontFamily: "'Outfit', sans-serif",
            }}
            onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
            onMouseLeave={e => e.currentTarget.style.background = '#f9fafb'}
          >All</button>
          <button
            onClick={() => { onChange([]); setOpen(false) }}
            style={{
              padding: '3px 10px', borderRadius: 5, border: '1px solid #d1d5db',
              background: '#f9fafb', fontSize: 11, cursor: 'pointer', color: '#6b7280',
              fontFamily: "'Outfit', sans-serif",
            }}
            onMouseEnter={e => { e.currentTarget.style.background = '#f3f4f6'; e.currentTarget.style.color = '#374151' }}
            onMouseLeave={e => { e.currentTarget.style.background = '#f9fafb'; e.currentTarget.style.color = '#6b7280' }}
          >Clear</button>
        </div>
      )}

    </div>
  )
}

// ── Data Source Panel — shown only when modeOfEntry === Select ────────────────
function DataSourcePanel({ field, onChange, docs }: { field: IField; onChange: (f: IField) => void; docs?: IDocumentData[] }) {
  const set = <K extends keyof IField>(k: K, v: IField[K]) => onChange({ ...field, [k]: v })
  const setSQL = (k: keyof IField['sql'], v: any) => onChange({ ...field, sql: { ...field.sql, [k]: v } })
  const isSQL = field.selectMode === 'sql'
  const isList = field.selectMode === 'list'
  const hasRef = isSQL && field.isReference
  const hasTbl = hasRef && !!field.sql.sourceTable
  const hasTSID = hasTbl && !!field.sql.sourceFieldTSID

  // Run SQL state
  const { app } = useAuthStore()
  const [running, setRunning] = React.useState(false)
  const [runResult, setRunResult] = React.useState<{
    status: boolean
    metaData?: { name: string; fetchType: number; dbTypeName: string; nullable: boolean; byteSize?: number }[]
    errMessage?: string
  } | null>(null)

  const handleRun = async () => {
    if (!field.sql.sql?.trim() || !app) return
    setRunning(true)
    setRunResult(null)
    try {
      // executeSQL imported statically at top
      // Build paramTypes map from field.sql.params so function overloads resolve
      // Params can be string[] or {paramName, paramDataType}[] (Oracle format)
      const paramTypes: Record<string, string> = {}
      ;(field.sql.params ?? []).forEach((p: any) => {
        if (typeof p === 'string') {
          // Heuristic from name only
          const lp = p.toLowerCase()
          if (lp.includes('date') || lp.endsWith('_dt')) paramTypes[p] = 'date'
        } else if (p?.paramName) {
          paramTypes[p.paramName] = p.paramDataType ?? 'character'
        }
      })
      const { data: res } = await executeSQL(app, field.sql.sql, paramTypes)
      if (res.status) {
        const meta = res.data?.metaData || []
        setRunResult({ status: true, metaData: meta })
        // Auto-populate sql.fields from returned column names
        const colNames = meta.map((m: any) => m.name)
        onChange({ ...field, sql: { ...field.sql, fields: colNames } })
      } else {
        setRunResult({ status: false, errMessage: res.error?.errMessage || 'Query failed' })
      }
    } catch (e: any) {
      setRunResult({ status: false, errMessage: e?.response?.data?.error?.errMessage || e.message || 'Request failed' })
    } finally {
      setRunning(false)
    }
  }

  const dbTypeColor = (typeName: string) => {
    if (['NUMBER', 'FLOAT'].includes(typeName)) return { c: '#1d4ed8', bg: '#dbeafe' }
    if (['DATE', 'TIMESTAMP'].includes(typeName)) return { c: '#6d28d9', bg: '#ede9fe' }
    if (['BOOLEAN'].includes(typeName)) return { c: '#0f766e', bg: '#ccfbf1' }
    return { c: '#374151', bg: '#f3f4f6' }
  }

  return (
    <div style={{ padding: '16px 0' }}>
      <Row label="Data Source">
        <Sel value={field.selectMode} onChange={v => {
          set('selectMode', v as IField['selectMode'])
          setRunResult(null)
        }} options={[
          { label: 'SQL', value: 'sql' },
          { label: 'List', value: 'list' },
          { label: 'Variable', value: 'variable' },
        ]} />
      </Row>

      {/* List mode */}
      <Row label="List Values" hidden={!isList}>
        <Inp value={(field as any).listValue || ''} onChange={v => set('listValue' as any, v)} />
      </Row>

      {/* SQL mode */}
      {isSQL && (
        <Row label="Query">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {/* Monaco SQL editor */}
            <div style={{ border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>
              <MonacoEditor
                height="200px"
                language="sql"
                theme="vs"
                value={field.sql.sql || ''}
                onChange={v => {
                  const sqlText = (v ?? '')
                  const bindRe = /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g
                  const params: string[] = []
                  let bm: RegExpExecArray | null
                  while ((bm = bindRe.exec(sqlText)) !== null) {
                    if (!params.includes(bm[1])) params.push(bm[1])
                  }
                  onChange({ ...field, sql: { ...field.sql, sql: sqlText, params } })
                  setRunResult(null)
                }}
                options={{
                  fontSize: 13,
                  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                  fontLigatures: true,
                  lineNumbers: 'on',
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  wordWrap: 'on',
                  tabSize: 2,
                  automaticLayout: true,
                  padding: { top: 10, bottom: 10 },
                  renderLineHighlight: 'line',
                  scrollbar: { verticalScrollbarSize: 6 },
                  fixedOverflowWidgets: true,
                  suggest: { showKeywords: true },
                }}
              />
            </div>

            {/* Params detected — with the DC of each field; red when the form has no field of that name */}
            <ParamChips docs={docs} names={Array.from(new Set(Array.from(String(field.sql?.sql ?? '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)\*?/g)).map(m => m[1])))} />

            {/* Run bar */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: '#f9fafb', borderRadius: 6, border: '1px solid #e5e7eb' }}>
              <span style={{ fontSize: 12, fontFamily: "'JetBrains Mono', monospace", color: runResult === null ? '#9ca3af' : runResult.status ? '#16a34a' : '#dc2626' }}>
                {runResult === null
                  ? (app ? `app: ${app}` : 'no app selected')
                  : runResult.status
                    ? `✓ Executed successfully — ${runResult.metaData?.length ?? 0} column${runResult.metaData?.length !== 1 ? 's' : ''}`
                    : `✗ ${runResult.errMessage}`
                }
              </span>
              <button
                onClick={handleRun}
                disabled={running || !field.sql.sql?.trim() || !app}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '5px 14px', borderRadius: 6, cursor: (running || !field.sql.sql?.trim() || !app) ? 'not-allowed' : 'pointer',
                  fontSize: 12, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
                  border: 'none', background: running ? '#6b9fef' : '#0747bd',
                  color: '#fff', opacity: (!field.sql.sql?.trim() || !app) ? 0.5 : 1,
                  transition: 'background .15s',
                }}
              >
                {running
                  ? <><span style={{ display: 'inline-block', width: 10, height: 10, border: '2px solid rgba(255,255,255,.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin .6s linear infinite' }} /> Running</>
                  : <><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg> Run</>
                }
              </button>
            </div>

            {/* Metadata result table */}
            {runResult?.status && runResult.metaData && runResult.metaData.length > 0 && (
              <div style={{ border: '1px solid #e5e7eb', borderRadius: 6, overflow: 'hidden', marginTop: 4 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px 70px 70px', background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
                  {['Column', 'DB Type', 'Nullable', 'Size'].map(h => (
                    <div key={h} style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</div>
                  ))}
                </div>
                {runResult.metaData.map((col, i) => {
                  const tc = dbTypeColor(col.dbTypeName)
                  return (
                    <div key={col.name} style={{ display: 'grid', gridTemplateColumns: '1fr 110px 70px 70px', background: i % 2 === 0 ? '#fff' : '#fafafa', borderBottom: i < runResult.metaData!.length - 1 ? '1px solid #f3f4f6' : 'none' }}>
                      <div style={{ padding: '7px 10px', fontSize: 12, fontFamily: "'JetBrains Mono', monospace", color: '#111', fontWeight: 600 }}>{col.name}</div>
                      <div style={{ padding: '7px 10px' }}>
                        <span style={{ display: 'inline-block', padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, fontFamily: "'JetBrains Mono', monospace", color: tc.c, background: tc.bg }}>{col.dbTypeName}</span>
                      </div>
                      <div style={{ padding: '7px 10px', fontSize: 12, color: col.nullable ? '#9ca3af' : '#16a34a' }}>{col.nullable ? 'NULL' : 'NOT NULL'}</div>
                      <div style={{ padding: '7px 10px', fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{col.byteSize ?? '—'}</div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </Row>
      )}

      <Row label="Is Reference" hidden={!isSQL}>
        <Toggle value={!!field.isReference} onChange={v => {
          // isReference=true + allowDuplicate=false → auto-enable cindex
          const autoIdx = v && field.allowDuplicate === false
          onChange({ ...field, isReference: v, cindex: autoIdx || !!field.cindex, sql: { ...field.sql, sourceField: '', sourceTable: '' } })
        }} />
      </Row>
      <Row label="Reference Table" hidden={!hasRef}>
        <Inp value={field.sql.sourceTable || ''} onChange={v => setSQL('sourceTable', v)} mono />
      </Row>
      <Row label="Reference Field" hidden={!hasTbl}>
        <Sel value={field.sql.sourceField || ''} onChange={v => setSQL('sourceField', v)}
          options={field.sql.fields.map(f => ({ label: f, value: f }))} />
      </Row>



      {/* searchFields — multi-select from sql.fields columns */}
      <Row label="Search Fields" hidden={!isSQL}>
        <MultiColumnSelect
          columns={field.sql.fields}
          selected={Array.isArray(field.sql.searchFields) ? field.sql.searchFields : []}
          onChange={v => setSQL('searchFields', v)}
          placeholder="Pick search columns…"
        />
      </Row>

      {/* displayField — multi-select from sql.fields columns */}
      <Row label="Display Fields" hidden={!isSQL}>
        <MultiColumnSelect
          columns={field.sql.fields}
          selected={Array.isArray(field.sql.displayField) ? field.sql.displayField : []}
          onChange={v => setSQL('displayField', v)}
          placeholder="Pick display columns…"
        />
      </Row>

      <Row label="Display Name" hidden={!isSQL}>
        <Inp value={field.sql.dispalyCaption || ''} onChange={v => setSQL('dispalyCaption', v)} />
      </Row>

      <Row label="Auto Select" hidden={!isSQL}>
        <Toggle value={!!field.autoSelect} onChange={v => set('autoSelect', v)} />
      </Row>

      <Row label="Reference Screen ID" hidden={!hasTbl}>
        <Inp value={field.sql.sourceFieldTSID || ''} onChange={v => setSQL('sourceFieldTSID', v)} mono />
      </Row>
      <Row label="Pop Up Height" hidden={!hasTSID}>
        <Num value={field.sql.popUpheight} onChange={v => setSQL('popUpheight', v)} />
      </Row>
      <Row label="Pop Up Width" hidden={!hasTSID}>
        <Num value={field.sql.popUpwidth} onChange={v => setSQL('popUpwidth', v)} />
      </Row>

    </div>
  )
}

// ── Shared field-event Monaco dialog ─────────────────────────────────────────
// Renders rows of: label | preview input | {} button
// {} opens full Monaco editor with function signature header + field/form autocomplete

// CSS-field object type definition for Monaco intellisense
const FIELD_TYPE_DEF = `
interface CSSField {
  name: string;
  caption: string;
  value: any;
  initialValue: any;
  visible: boolean;
  readonly: boolean;
  disabled: boolean;
  required: boolean;
  valid: boolean;
  errorMessage: string;
  focus(): void;
  blur(): void;
  reset(): void;
  refresh(): void;
  setValue(v: any): void;
  getValue(): any;
  setVisible(v: boolean): void;
  setReadonly(v: boolean): void;
  setDisabled(v: boolean): void;
  setCaption(c: string): void;
  setColor(c: string): void;
  setBackground(c: string): void;
  validate(): boolean;
  onChange(cb: (v: any) => void): void;
}
interface CSSForm {
  name: string;
  caption: string;
  variables: Record<string, any>;
  getField(name: string): CSSField;
  getDocument(name: string): any;
  save(): void;
  cancel(): void;
  close(): void;
  refresh(): void;
  alert(msg: string): void;
  confirm(msg: string): boolean;
  navigate(page: string): void;
  setReadonly(v: boolean): void;
  setVariable(name: string, value: any): void;
  getVariable(name: string): any;
}
declare const field: CSSField;
declare const form: CSSForm;

// ── Date helper builtins ─────────────────────────────────────────────────────
declare function addToMonth(date: string | null | undefined, months: number): string | null;
declare function addToDate(date: string | null | undefined, days: number): string | null;
declare function addToYear(date: string | null | undefined, years: number): string | null;
declare function dayOf(date: string | null | undefined): number | null;
declare function monthOf(date: string | null | undefined): number | null;
declare function yearOf(date: string | null | undefined): number | null;
declare function formatDate(date: string | null | undefined, pattern?: string): string | null;
declare function dateDiff(date1: string | null | undefined, date2: string | null | undefined): number | null;
declare function today(): string;
declare function now(): string;
declare function year(): number;
declare function month(): number;
declare function padStart(num: number | string, length?: number, pad?: string): string;
declare function randomNo(length?: number): string;
declare function upper(s: string): string;
declare function lower(s: string): string;
`

function FieldEventEditor({
  events,
  rows,
  onChange,
}: {
  events: Record<string, string>
  rows: { key: string; label: string; hidden?: boolean }[]
  onChange: (events: Record<string, string>) => void
}) {
  const [openKey, setOpenKey] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState('')

  const activeRow = rows.find(r => r.key === openKey)

  const openDialog = (key: string) => {
    setDraft(events[key] || '')
    setOpenKey(key)
  }
  const saveDialog = () => {
    if (!openKey) return
    onChange({ ...events, [openKey]: draft })
    setOpenKey(null)
  }
  const cancelDialog = () => setOpenKey(null)

  const handleMonacoMount = (editor: any, monaco: any) => {
    // Inject field/form type definitions for IntelliSense
    monaco.languages.typescript.javascriptDefaults.addExtraLib(
      FIELD_TYPE_DEF, 'css-field-types.d.ts'
    )
    monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
      noLib: false,
      allowNonTsExtensions: true,
      target: monaco.languages.typescript.ScriptTarget.ES2020,
    })
    editor.focus()
  }

  const rowStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 10,
    marginBottom: 8, minHeight: 36,
  }
  const labelStyle: React.CSSProperties = {
    fontSize: 13, color: '#374151', minWidth: 152, flexShrink: 0,
    fontFamily: "'Outfit', sans-serif",
  }
  const previewInputStyle = (hasVal: boolean): React.CSSProperties => ({
    flex: 1, padding: '7px 44px 7px 10px',
    border: '1px solid #e5e7eb', borderRadius: 7,
    fontSize: hasVal ? 12 : 13,
    fontFamily: hasVal ? "'JetBrains Mono', monospace" : "'Outfit', sans-serif",
    color: hasVal ? '#374151' : '#9ca3af',
    background: hasVal ? '#f9fafb' : '#fff',
    outline: 'none', cursor: 'pointer',
    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    boxSizing: 'border-box' as const,
  })
  const codeBtn = (hasVal: boolean): React.CSSProperties => ({
    position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
    background: hasVal ? '#374151' : '#e5e7eb',
    border: 'none', borderRadius: 5, cursor: 'pointer',
    padding: '3px 8px', fontSize: 11, fontWeight: 700,
    color: hasVal ? '#fff' : '#6b7280',
    fontFamily: "'JetBrains Mono', monospace",
    lineHeight: '18px', letterSpacing: '0.02em',
  })

  return (
    <>
      <div style={{ padding: '12px 0' }}>
        {rows.filter(r => !r.hidden).map(ev => {
          const val = events[ev.key] || ''
          const preview = val.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
          return (
            <div key={ev.key} style={rowStyle}>
              <span style={labelStyle}>{ev.label}</span>
              <div style={{ flex: 1, position: 'relative' }}>
                <div
                  style={previewInputStyle(!!val)}
                  onClick={() => openDialog(ev.key)}
                >
                  {val ? preview : '— not set —'}
                </div>
                <button style={codeBtn(!!val)} onClick={() => openDialog(ev.key)} title="Edit code">
                  {'{}'}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {/* ── Monaco dialog ── */}
      {openKey && (
        <div
          onClick={e => e.target === e.currentTarget && cancelDialog()}
          style={{
            position: 'fixed', inset: 0, zIndex: 1000,
            background: 'rgba(15,15,25,.55)', backdropFilter: 'blur(3px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div style={{
            background: '#fff', borderRadius: 14,
            width: '65vw', maxWidth: 900, minWidth: 560,
            boxShadow: '0 32px 80px rgba(0,0,0,.3)',
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            animation: 'grpIn .15s ease',
          }}>

            {/* Header — function signature */}
            <div style={{
              padding: '14px 20px',
              borderBottom: '1px solid #e5e7eb',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              background: '#fafafa',
            }}>
              <code style={{
                fontSize: 14, fontWeight: 700, color: '#0747bd',
                fontFamily: "'JetBrains Mono', monospace",
              }}>
                function {activeRow?.label}
                <span style={{ color: '#6b7280', fontWeight: 400 }}> (field, form) </span>
                <span style={{ color: '#111' }}>{'{'}</span>
              </code>
              <button
                onClick={cancelDialog}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 20, lineHeight: 1, padding: '0 4px' }}
                onMouseEnter={e => e.currentTarget.style.color = '#374151'}
                onMouseLeave={e => e.currentTarget.style.color = '#9ca3af'}
              >×</button>
            </div>

            {/* Monaco editor */}
            <div style={{ height: 400 }}>
              <MonacoEditor
                height="400px"
                language="javascript"
                theme="vs"
                value={draft}
                onChange={v => setDraft(v ?? '')}
                onMount={handleMonacoMount}
                options={{
                  fontSize: 13,
                  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                  fontLigatures: true,
                  lineNumbers: 'on',
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  wordWrap: 'on',
                  tabSize: 2,
                  automaticLayout: true,
                  padding: { top: 14, bottom: 14 },
                  renderLineHighlight: 'line',
                  scrollbar: { verticalScrollbarSize: 6 },
                  fixedOverflowWidgets: true,
                  suggestOnTriggerCharacters: true,
                  quickSuggestions: { other: true, comments: false, strings: false },
                  parameterHints: { enabled: true },
                  acceptSuggestionOnEnter: 'on',
                }}
              />
            </div>

            {/* Footer */}
            <div style={{
              padding: '12px 20px',
              borderTop: '1px solid #e5e7eb',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              background: '#fafafa',
            }}>
              <code style={{ fontSize: 12, color: '#9ca3af', fontFamily: "'JetBrains Mono', monospace" }}>{'}'}</code>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  onClick={cancelDialog}
                  style={{
                    padding: '8px 24px', borderRadius: 8,
                    border: '1.5px solid #e2e8f0', background: '#fff',
                    color: '#374151', fontSize: 13, fontWeight: 500,
                    cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                  onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                >
                  Cancel
                </button>
                <button
                  onClick={saveDialog}
                  style={{
                    padding: '8px 28px', borderRadius: 8, border: 'none',
                    background: '#0747bd', color: '#fff',
                    fontSize: 13, fontWeight: 700,
                    cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
                    boxShadow: '0 2px 8px rgba(7,71,189,.25)',
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = '#0636a0'}
                  onMouseLeave={e => e.currentTarget.style.background = '#0747bd'}
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ── Events Panel — shown when form.advancedMode is on ─────────────────────────
function EventsPanel({ field, onChange }: { field: IField; onChange: (f: IField) => void }) {
  const isSelect = field.modeOfEntry === InputType.Select
  const isAction = field.modeOfEntry === InputType.Input && !!field.isActionOnly

  const rows = [
    { key: 'onFieldInit', label: 'Init' },
    { key: 'onFieldValueChange', label: 'ValueChange' },
    { key: 'onFieldInitialValueChange', label: 'InitialValueChange' },
    { key: 'onFieldInputValueChange', label: 'UserChangeValue' },
    { key: 'onFieldValidateFailed', label: 'ValidateFailed' },
    { key: 'onFieldValidateSuccess', label: 'ValidateSuccess' },
    { key: 'onClick', label: isAction ? 'OnClick' : 'Refresh', hidden: !isAction && !isSelect },
    { key: 'onFocus', label: 'onFocus', hidden: field.readonly || field.hidden },
    { key: 'onExit', label: 'onExit', hidden: field.readonly || field.hidden },
  ]

  return (
    <FieldEventEditor
      events={(field.events as Record<string, string>) || {}}
      rows={rows}
      onChange={events => onChange({ ...field, events })}
    />
  )
}

// ── Pop Events Panel — shown when field.allowSubButton is true ────────────────
function PopEventsPanel({ field, onChange }: { field: IField; onChange: (f: IField) => void }) {
  const isSelect = field.modeOfEntry === InputType.Select
  const isAction = field.modeOfEntry === InputType.Input && !!field.isActionOnly

  const rows = [
    { key: 'autoFill', label: 'Auto Fill' },
    { key: 'onClick', label: 'Click', hidden: !isAction && !isSelect },
    { key: 'onRefresh', label: 'Refresh', hidden: field.readonly || field.hidden },
  ]

  return (
    <FieldEventEditor
      events={((field as any).popevents as Record<string, string>) || {}}
      rows={rows}
      onChange={popevents => onChange({ ...field, popevents } as any)}
    />
  )
}

// ── Field Styles Panel ─────────────────────────────────────────────────────────
function FieldStylesPanel({ field, onChange }: { field: IField; onChange: (f: IField) => void }) {
  const styles = (field as any).styles || { label: {}, control: {} }
  const setLabel = (k: string, v: any) => onChange({ ...field, styles: { ...styles, label: { ...styles.label, [k]: v } } } as any)
  const setControl = (k: string, v: any) => onChange({ ...field, styles: { ...styles, control: { ...styles.control, [k]: v } } } as any)

  const normalizeStyles = (s: any) => {
    if (!s || typeof s !== 'object') return { label: {}, control: {} }
    const hasLabelOrControl = 'label' in s || 'control' in s
    if (!hasLabelOrControl) return { label: s, control: s }
    return { label: s.label || {}, control: s.control || {} }
  }

  const [styTab, setStyTab] = useState<'Label' | 'Control' | 'Advanced'>('Label')

  // Advanced tab — keep a draft string so the editor stays live while typing JSON
  const [jsonDraft, setJsonDraft] = useState(() => JSON.stringify(normalizeStyles((field as any).styles), null, 2))
  const [jsonError, setJsonError] = useState('')

  // Sync jsonDraft when the field changes externally (e.g. switching active field)
  const prevFieldKey = React.useRef(field.key)
  React.useEffect(() => {
    if (prevFieldKey.current !== field.key) {
      prevFieldKey.current = field.key
      setJsonDraft(JSON.stringify(normalizeStyles((field as any).styles), null, 2))
      setJsonError('')
    }
  }, [field.key])

  // Also keep draft in sync when visual controls change (label/control tab edits)
  // Only update if Advanced is NOT the active tab (to avoid overwriting user typing)
  React.useEffect(() => {
    if (styTab !== 'Advanced') {
      setJsonDraft(JSON.stringify(normalizeStyles(styles), null, 2))
      setJsonError('')
    }
  }, [JSON.stringify(styles)])

  const handleJsonChange = (v: string | undefined) => {
    const text = v ?? ''
    setJsonDraft(text)
    if (!text.trim()) {
      setJsonError('')
      onChange({ ...field, styles: { label: {}, control: {} } } as any)
      return
    }
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
        setJsonError('Must be a JSON object { ... }')
        return
      }
      setJsonError('')
      // Auto-normalize: flat { fontWeight: ... } → apply to both label + control
      const hasLabelOrControl = 'label' in parsed || 'control' in parsed
      let normalized: any
      if (!hasLabelOrControl) {
        normalized = { label: parsed, control: parsed }
      } else {
        normalized = { label: parsed.label || {}, control: parsed.control || {} }
      }
      onChange({ ...field, styles: normalized } as any)
    } catch {
      setJsonError('Invalid JSON')
    }
  }

  const handleMonacoMount = (_editor: any, monaco: any) => {
    // No strict schema — allow any CSS property keys freely
    monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
      validate: true,
      allowComments: false,
      schemas: [],   // clear any previous schema
    })
  }

  const subTabStyle = (active: boolean): React.CSSProperties => ({
    padding: '5px 16px', cursor: 'pointer', fontSize: 13,
    fontWeight: active ? 600 : 400,
    color: active ? '#111' : '#6b7280',
    border: `1.5px solid ${active ? '#d1d5db' : 'transparent'}`,
    background: active ? '#fff' : 'none',
    borderRadius: 7,
    fontFamily: "'Outfit', sans-serif",
    transition: 'all .12s',
  })

  // Shared style section for both Label and Control tabs
  const StyleSection = ({ target }: { target: 'label' | 'control' }) => {
    const s = styles[target] || {}
    const set = target === 'label' ? setLabel : setControl
    return (
      <>
        {/* Text Size */}
        <Row label="Text Size">
          <Inp
            value={s.fontSize || ''}
            onChange={v => set('fontSize', v || undefined)}
            placeholder="e.g. 13px, 1rem"
          />
        </Row>

        {/* Text Color */}
        <Row label="Text Color">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="color"
              value={s.color || '#000000'}
              onChange={e => set('color', e.target.value)}
              style={{ width: 36, height: 32, border: '1px solid #e5e7eb', borderRadius: 6, cursor: 'pointer', padding: 2, flexShrink: 0 }}
            />
            <Inp value={s.color || ''} onChange={v => set('color', v || undefined)} placeholder="#000000" />
          </div>
        </Row>

        {/* Bold */}
        <Row label="Bold Text">
          <Toggle
            value={s.fontWeight === 'bold'}
            onChange={v => set('fontWeight', v ? 'bold' : undefined)}
          />
        </Row>

        {/* Italic */}
        <Row label="Italic Text">
          <Toggle
            value={s.fontStyle === 'italic'}
            onChange={v => set('fontStyle', v ? 'italic' : undefined)}
          />
        </Row>

        {/* Underline */}
        <Row label="Underline Text">
          <Toggle
            value={s.textDecoration === 'underline'}
            onChange={v => set('textDecoration', v ? 'underline' : undefined)}
          />
        </Row>

        {/* Background */}
        <Row label="Background">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="color"
              value={s.background || '#ffffff'}
              onChange={e => set('background', e.target.value)}
              style={{ width: 36, height: 32, border: '1px solid #e5e7eb', borderRadius: 6, cursor: 'pointer', padding: 2, flexShrink: 0 }}
            />
            <Inp value={s.background || ''} onChange={v => set('background', v || undefined)} placeholder="#ffffff" />
          </div>
        </Row>
      </>
    )
  }

  return (
    <div style={{ padding: '16px 0' }}>
      {/* Sub-tabs: Label | Control | Advanced */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 18, padding: '4px', background: '#f3f4f6', borderRadius: 9, width: 'fit-content' }}>
        {(['Label', 'Control', 'Advanced'] as const).map(t => (
          <button key={t} style={subTabStyle(styTab === t)} onClick={() => setStyTab(t)}>
            {t}
          </button>
        ))}
      </div>

      {/* Label tab */}
      {styTab === 'Label' && <StyleSection target="label" />}

      {/* Control tab */}
      {styTab === 'Control' && <StyleSection target="control" />}

      {/* Advanced tab — Monaco JSON editor */}
      {styTab === 'Advanced' && (
        <div>
          {/* Structure hint */}
          <div style={{
            marginBottom: 8, padding: '8px 12px', borderRadius: 7,
            background: '#f8faff', border: '1px solid #e0e7ff',
            fontSize: 11, color: '#4338ca', fontFamily: "'JetBrains Mono', monospace",
            lineHeight: 1.7,
          }}>
            <div><span style={{ fontWeight: 700, color: '#374151' }}>Flat</span> — applies to both label &amp; control:</div>
            <div style={{ color: '#6366f1' }}>{`  { "fontWeight": "bold", "color": "#111" }`}</div>
            <div style={{ marginTop: 4 }}><span style={{ fontWeight: 700, color: '#374151' }}>Scoped</span> — separate label &amp; control:</div>
            <div style={{ color: '#6366f1' }}>{`  { "label": { "fontWeight": "bold" }, "control": { "color": "red" } }`}</div>
          </div>

          {/* Error banner */}
          {jsonError && (
            <div style={{
              marginBottom: 8, padding: '7px 12px', borderRadius: 7,
              background: '#fef2f2', border: '1px solid #fecaca',
              fontSize: 12, color: '#dc2626', display: 'flex', alignItems: 'center', gap: 6,
            }}>
              <span>⚠</span> {jsonError}
            </div>
          )}

          <div style={{
            border: `1.5px solid ${jsonError ? '#fca5a5' : '#d1d5db'}`,
            borderRadius: 8, overflow: 'hidden',
            transition: 'border-color .15s',
          }}>
            <MonacoEditor
              height="300px"
              language="json"
              theme="vs"
              value={jsonDraft}
              onChange={handleJsonChange}
              onMount={handleMonacoMount}
              options={{
                fontSize: 13,
                fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                fontLigatures: true,
                lineNumbers: 'on',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'off',
                tabSize: 2,
                automaticLayout: true,
                padding: { top: 12, bottom: 12 },
                renderLineHighlight: 'line',
                scrollbar: { verticalScrollbarSize: 6 },
                fixedOverflowWidgets: true,
                formatOnType: true,
                formatOnPaste: true,
                suggest: { showProperties: true },
                quickSuggestions: { strings: true, other: true, comments: false },
              }}
            />
          </div>

          <div style={{ marginTop: 6, fontSize: 11, color: '#9ca3af' }}>
            If you type a flat object like <code style={{ fontFamily: "'JetBrains Mono', monospace", background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>{`{"fontWeight":"bold"}`}</code> it will be auto-applied to both label and control.
          </div>
        </div>
      )}

    </div>
  )
}

// ── PreviewPanel — live read-only form preview inside the designer ────────────
function PreviewPanel({ form, docs, formName }: {
  form: IFormBase
  docs: IDocumentData[]
  formName: string
}) {
  const [values, setValues] = React.useState<Record<string, any>>({})
  const [errors, setErrors] = React.useState<Record<string, string>>({})
  const [activeTab, setActiveTab] = React.useState(0)

  const setVal = (name: string, val: any) =>
    setValues(prev => ({ ...prev, [name]: val }))

  // Build tables from docs to know which doc is header vs grid (same logic as handleSave)
  const headerDocs = docs.filter(d => !d.asGrid)
  const gridDocs = docs.filter(d => d.asGrid)

  const layout = form.layout || 'default'

  const fieldError = (f: IField) => {
    if (f.allowEmpty === false && !f.hidden && (values[f.name] === undefined || values[f.name] === '' || values[f.name] === null)) {
      return `${f.caption} is required`
    }
    return ''
  }

  return (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: '#f5f6fa', fontFamily: "'Outfit', sans-serif",
    }}>
      {/* Preview topbar */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '8px 20px', background: '#fff', borderBottom: '1px solid #e5e7eb',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Preview</span>
          <span style={{ fontSize: 12, color: '#6b7280', fontFamily: "'JetBrains Mono', monospace" }}>{formName}</span>
          <span style={{
            padding: '2px 8px', borderRadius: 4, background: '#fef3c7',
            color: '#92400e', fontSize: 11, fontWeight: 600,
          }}>Read-only</span>
        </div>
        <button
          onClick={() => setValues({})}
          style={{
            padding: '5px 14px', borderRadius: 6, border: '1px solid #e5e7eb',
            background: '#fff', color: '#374151', fontSize: 12, cursor: 'pointer',
            fontFamily: "'Outfit', sans-serif",
          }}
        >↺ Reset</button>
      </div>

      {/* Toolbar mockup */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '8px 16px', background: '#fff', borderBottom: '1px solid #e5e7eb',
        flexShrink: 0,
      }}>
        {[
          { key: 'showNew', label: 'New', icon: '📄' },
          { key: 'showSave', label: 'Save', icon: '💾' },
          { key: 'showSearch', label: 'Search', icon: '🔍' },
          { key: 'showDelete', label: 'Delete', icon: '🗑' },
          { key: 'showAttachment', label: 'Attachment', icon: '📎' },
          { key: 'showListView', label: 'ListView', icon: '☰' },
        ].filter(b => (form.buttons as any)[b.key]).map(b => (
          <button key={b.key} style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '5px 12px', borderRadius: 6, border: '1px solid #e5e7eb',
            background: '#fff', color: '#374151', fontSize: 12, cursor: 'default',
            fontFamily: "'Outfit', sans-serif",
          }}>
            <span style={{ fontSize: 13 }}>{b.icon}</span> {b.label}
          </button>
        ))}
      </div>

      {/* Form content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
        <h2 style={{ fontWeight: 700, fontSize: 18, color: '#111', marginBottom: 16, marginTop: 0 }}>
          {form.caption || formName}
        </h2>

        {/* Header documents */}
        {docs.filter(d => !d.asGrid).map(doc => (
          <PreviewHeaderDoc
            key={doc.name}
            doc={doc}
            values={values}
            onChange={setVal}
          />
        ))}

        {/* Grid documents — tabbed if multiple */}
        {docs.filter(d => d.asGrid).length > 0 && (
          <PreviewGridSection
            docs={docs.filter(d => d.asGrid)}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
          />
        )}
      </div>

    </div>
  )
}

// ── Preview: header document — renders each group with its own cols ───────────
function PreviewHeaderDoc({ doc, values, onChange }: {
  doc: IDocumentData
  values: Record<string, any>
  onChange: (name: string, val: any) => void
}) {
  if (doc.hidden) return null

  // Build a fast field lookup by key
  const fieldByKey = new Map(doc.fields.map(f => [String(f.key), f]))

  // If no groups defined, fall back to flat layout with doc.noofCol
  const hasGroups = doc.groups && doc.groups.length > 0
  const fallbackCols = doc.noofCol || 2

  return (
    <div style={{ marginBottom: 12 }}>
      {hasGroups ? (
        doc.groups.map((group: ContainerType) => {
          if (!group.items || group.items.length === 0) return null
          const groupCols = group.cols || fallbackCols
          // Resolve fields in group item order, skip hidden
          const groupFields = group.items
            .map((item: ContainerItem) => fieldByKey.get(String(item.id)))
            .filter((f): f is IField => !!f && !f.hidden)
          if (groupFields.length === 0) return null

          return (
            <div key={String(group.id)} style={{ marginBottom: 8 }}>
              {/* Group title bar */}
              {group.showTitle !== false && group.title && (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '7px 14px', marginBottom: 8,
                  background: 'rgba(7,71,189,.07)',
                  borderLeft: '3px solid #0747bd',
                  borderRadius: '0 6px 6px 0',
                }}>
                  <span style={{ fontWeight: 600, fontSize: 13, color: '#0d1a3a' }}>
                    {group.title}
                  </span>
                  <span style={{ fontSize: 11, color: '#0747bd' }}>−</span>
                </div>
              )}
              {/* Fields grid using group.cols */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${groupCols}, 1fr)`,
                gap: '10px 20px',
                padding: '0 0 4px 0',
              }}>
                {groupFields.map(f => (
                  <PreviewField
                    key={f.key}
                    field={f}
                    value={values[f.name]}
                    onChange={onChange}
                    span={Math.min(f.colspan || 1, groupCols)}
                  />
                ))}
              </div>
            </div>
          )
        })
      ) : (
        /* Fallback: no groups — flat layout */
        <div style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${fallbackCols}, 1fr)`,
          gap: '10px 20px', padding: '4px 0',
        }}>
          {doc.fields.filter(f => !f.hidden).map(f => (
            <PreviewField
              key={f.key}
              field={f}
              value={values[f.name]}
              onChange={onChange}
              span={Math.min(f.colspan || 1, fallbackCols)}
            />
          ))}
        </div>
      )}

    </div>
  )
}

// ── Preview: grid section ─────────────────────────────────────────────────────
function PreviewGridSection({ docs, activeTab, setActiveTab }: {
  docs: IDocumentData[]
  activeTab: number
  setActiveTab: (i: number) => void
}) {
  const doc = docs[activeTab] || docs[0]
  if (!doc) return null

  const visibleFields = doc.fields.filter(f => !f.hidden)

  return (
    <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden', marginTop: 8 }}>
      {/* Tabs */}
      {docs.length > 1 && (
        <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', background: '#f9fafb' }}>
          {docs.map((d, i) => (
            <button key={d.name} onClick={() => setActiveTab(i)} style={{
              padding: '8px 16px', border: 'none', cursor: 'pointer', fontSize: 13,
              fontFamily: "'Outfit', sans-serif",
              background: activeTab === i ? '#fff' : 'transparent',
              borderBottom: activeTab === i ? '2px solid #0747bd' : '2px solid transparent',
              color: activeTab === i ? '#0747bd' : '#6b7280',
              fontWeight: activeTab === i ? 600 : 400,
            }}>
              {d.caption || d.name}
            </button>
          ))}
        </div>
      )}

      {/* Grid header */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: `40px ${visibleFields.map(() => '1fr').join(' ')} 40px`,
        background: '#f3f4f6', borderBottom: '1px solid #e5e7eb',
      }}>
        <div style={{ padding: '8px 10px', fontSize: 11, color: '#9ca3af' }}>#</div>
        {visibleFields.map(f => (
          <div key={f.key} style={{ padding: '8px 10px', fontSize: 12, fontWeight: 600, color: '#374151' }}>
            {f.caption}{f.allowEmpty === false && <span style={{ color: '#ca0c45' }}> *</span>}
          </div>
        ))}
        <div style={{ padding: '8px 10px' }} />
      </div>

      {/* Empty grid row placeholder */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: `40px ${visibleFields.map(() => '1fr').join(' ')} 40px`,
        borderBottom: '1px solid #f3f4f6',
      }}>
        <div style={{ padding: '8px 10px', fontSize: 12, color: '#9ca3af' }}>1</div>
        {visibleFields.map(f => (
          <div key={f.key} style={{ padding: '4px 6px' }}>
            <PreviewFieldInput field={f} value={undefined} onChange={() => { }} compact />
          </div>
        ))}
        <div style={{ padding: '8px 10px', fontSize: 11, color: '#d1d5db' }}>✕</div>
      </div>

      {/* Add row */}
      <div style={{ padding: '8px 16px', background: '#fafafa' }}>
        <button style={{
          padding: '4px 12px', borderRadius: 6, border: '1px dashed #d1d5db',
          background: 'none', color: '#6b7280', fontSize: 12, cursor: 'default',
        }}>+ Add Row</button>
      </div>

    </div>
  )
}

// ── Preview: single field with label ─────────────────────────────────────────
function PreviewField({ field, value, onChange, span = 1 }: {
  field: IField; value: any; onChange: (n: string, v: any) => void; span?: number
}) {
  const required = field.allowEmpty === false
  const err = required && (value === undefined || value === '' || value === null)
    ? `${field.caption} is required` : ''

  return (
    <div style={{ gridColumn: span > 1 ? `span ${span}` : undefined }}>
      <label style={{
        display: 'block', fontSize: 12, fontWeight: 600,
        color: '#374151', marginBottom: 4,
      }}>
        {field.caption}
        {required && <span style={{ color: '#ca0c45', marginLeft: 2 }}>*</span>}
      </label>
      <PreviewFieldInput field={field} value={value} onChange={onChange} />
      {err && (
        <div style={{ fontSize: 11, color: '#ca0c45', marginTop: 3, display: 'flex', alignItems: 'center', gap: 3 }}>
          <span>⊗</span> {err}
        </div>
      )}

    </div>
  )
}

// ── Preview: field input control ─────────────────────────────────────────────
function PreviewFieldInput({ field, value, onChange, compact }: {
  field: IField; value: any; onChange: (n: string, v: any) => void; compact?: boolean
}) {
  const base: React.CSSProperties = {
    width: '100%', padding: compact ? '4px 8px' : '7px 10px',
    border: '1px solid #d1d5db', borderRadius: 6,
    fontSize: 13, fontFamily: "'Outfit', sans-serif",
    background: field.readonly ? '#f9fafb' : '#fff',
    color: '#111', outline: 'none', boxSizing: 'border-box' as const,
  }

  if (field.hidden) return null

  // Boolean / Switch
  if (field.fieldType === FieldType.binary) {
    const checked = value === true || value === 1 || value === 'T'
    return (
      <div
        onClick={() => !field.readonly && onChange(field.name, !checked)}
        style={{
          width: 40, height: 22, borderRadius: 11,
          cursor: field.readonly ? 'default' : 'pointer',
          background: checked ? '#0747bd' : '#d1d5db',
          position: 'relative', transition: 'background .2s', flexShrink: 0,
        }}
      >
        <div style={{
          position: 'absolute', top: 2, left: checked ? 19 : 2,
          width: 18, height: 18, borderRadius: '50%', background: '#fff',
          boxShadow: '0 1px 3px rgba(0,0,0,.2)', transition: 'left .2s',
        }} />
      </div>
    )
  }

  // Select
  if (field.modeOfEntry === InputType.Select) {
    const opts: string[] = field.listConfig?.listValue || field.radioGroupList || []
    return (
      <div style={{ position: 'relative' }}>
        <select
          value={value ?? ''}
          disabled={field.readonly}
          onChange={e => onChange(field.name, e.target.value || null)}
          style={{ ...base, appearance: 'none' as const, paddingRight: 28, cursor: 'pointer' }}
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
        >
          <option value="">{field.caption}</option>
          {opts.map((o: string) => <option key={o} value={o}>{o}</option>)}
        </select>
        <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 10, color: '#9ca3af' }}>▼</span>
      </div>
    )
  }

  // Date / Time
  if (field.fieldType === FieldType.date || field.fieldType === FieldType.datetime) {
    const type = field.dateMode === 'time' ? 'time' : field.dateMode === 'datetime' ? 'datetime-local' : 'date'
    return (
      <input type={type} value={value ?? ''} readOnly={field.readonly}
        style={base}
        onChange={e => onChange(field.name, e.target.value || null)}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
      />
    )
  }

  // Number
  if (field.fieldType === FieldType.numeric) {
    return (
      <input type="number" value={value ?? ''} readOnly={field.readonly}
        style={{ ...base, textAlign: 'right' as const }}
        onChange={e => onChange(field.name, e.target.value === '' ? null : Number(e.target.value))}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
      />
    )
  }

  // Multiline
  if (field.multiLine) {
    return (
      <textarea value={value ?? ''} readOnly={field.readonly} rows={compact ? 1 : 3}
        style={{ ...base, resize: 'vertical' as const, lineHeight: 1.5 }}
        onChange={e => onChange(field.name, e.target.value)}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
      />
    )
  }

  // Default: text
  return (
    <input
      type={field.isPassword ? 'password' : 'text'}
      value={value ?? ''}
      readOnly={field.readonly}
      placeholder={field.caption}
      style={base}
      onChange={e => onChange(field.name, e.target.value)}
      onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
      onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
    />
  )
}

// ── FormStylesPanel — form-level + per-document CSS styles ───────────────────
function FormStylesPanel({ form, onFormChange, docs, setDocs }: {
  form: IFormBase
  onFormChange: (f: IFormBase) => void
  docs: IDocumentData[]
  setDocs: React.Dispatch<React.SetStateAction<IDocumentData[]>>
}) {
  // Active tab: 'form' or doc index as string
  const [activeTab, setActiveTab] = useState<string>('form')

  const currentDoc = docs.find((_, i) => String(i) === activeTab)

  const tabBtnStyle = (active: boolean): React.CSSProperties => ({
    padding: '5px 14px', cursor: 'pointer', fontSize: 13,
    fontWeight: active ? 600 : 400,
    color: active ? '#111' : '#6b7280',
    border: 'none', background: 'none',
    borderBottom: active ? '2px solid #0747bd' : '2px solid transparent',
    fontFamily: "'Outfit', sans-serif", whiteSpace: 'nowrap',
    transition: 'all .12s',
  })

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

      {/* Tab bar */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 0,
        padding: '0 16px', borderBottom: '1px solid #e5e7eb',
        flexShrink: 0, overflowX: 'auto',
      }}>
        <button style={tabBtnStyle(activeTab === 'form')} onClick={() => setActiveTab('form')}>
          Form
        </button>
        {docs.map((d, i) => (
          <button key={d.name} style={tabBtnStyle(activeTab === String(i))} onClick={() => setActiveTab(String(i))}>
            {d.name}
          </button>
        ))}
      </div>

      {/* Editor area */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '14px 20px', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {activeTab === 'form'
              ? <>Form Styles — <span style={{ fontFamily: "'JetBrains Mono', monospace", color: '#6b7280', textTransform: 'none', fontWeight: 400 }}>{form.name}</span></>
              : <>Document Styles — <span style={{ fontFamily: "'JetBrains Mono', monospace", color: '#6b7280', textTransform: 'none', fontWeight: 400 }}>{currentDoc?.name}</span></>
            }
          </div>
          <div style={{ fontSize: 11, color: '#9ca3af' }}>JSON object · e.g. <code style={{ fontFamily: "'JetBrains Mono', monospace" }}>{`{ "gridTemplateColumns": "30% 1fr" }`}</code></div>
        </div>

        <div style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', minHeight: 0 }}>
          <MonacoEditor
            key={activeTab}
            height="100%"
            language="json"
            theme="vs"
            value={normalizeStylesJson(activeTab === 'form' ? (form as any).styles : currentDoc?.styles)}
            onChange={v => {
              if (activeTab === 'form') {
                onFormChange({ ...form, styles: v ?? '' } as any)
              } else {
                const idx = parseInt(activeTab)
                setDocs(prev => prev.map((d, i) => i === idx ? { ...d, styles: v ?? '' } : d))
              }
            }}
            options={{
              fontSize: 13,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              fontLigatures: true,
              lineNumbers: 'on',
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              tabSize: 2,
              automaticLayout: true,
              padding: { top: 12, bottom: 12 },
              renderLineHighlight: 'line',
              scrollbar: { verticalScrollbarSize: 6 },
              fixedOverflowWidgets: true,
              formatOnPaste: true,
              formatOnType: false,
            }}
          />
        </div>
      </div>

    </div>
  )
}

// ── EventRowsEditor ──────────────────────────────────────────────────────────
// Renders a row per form event: label | truncated preview | {} open button.
// Clicking {} opens a Monaco dialog with the full event code.
// The function wrapper (signature line + closing brace) is shown but not editable
// in the stored value — only the body is stored, matching the old Oracle pattern.

function EventRowsEditor({ events, rows, onChange }: {
  events: Record<string, string>
  rows: { key: string; label: string }[]
  onChange: (e: Record<string, string>) => void
}) {
  const [openKey, setOpenKey] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState<string>('')

  const openDialog = (key: string) => {
    setDraft(events[key] || '')
    setOpenKey(key)
  }
  const saveDialog = () => {
    if (!openKey) return
    onChange({ ...events, [openKey]: draft })
    setOpenKey(null)
  }
  const cancelDialog = () => setOpenKey(null)

  const activeRow = rows.find(r => r.key === openKey)

  const pinp2: React.CSSProperties = {
    width: '100%', padding: '7px 10px', border: '1px solid #cfd2d8', borderRadius: 6,
    fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
    background: '#fff', outline: 'none', boxSizing: 'border-box' as const,
  }

  return (
    <>
      <div>
        {rows.map(ev => {
          const val = events[ev.key] || ''
          const preview = val.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 52)
          return (
            <div key={ev.key} style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
              <span style={{ fontSize: 13, color: '#374151', minWidth: 130, flexShrink: 0 }}>{ev.label}</span>
              <div style={{ flex: 1, position: 'relative' }}>
                <input
                  readOnly
                  value={preview}
                  placeholder="— not set —"
                  style={{
                    ...pinp2, paddingRight: 40, cursor: 'pointer',
                    color: val ? '#111' : '#9ca3af',
                    fontFamily: val ? "'JetBrains Mono', monospace" : "'Outfit', sans-serif",
                    fontSize: val ? 12 : 13,
                    background: val ? '#f9fafb' : '#fff',
                  }}
                  onClick={() => openDialog(ev.key)}
                />
                <button
                  onClick={() => openDialog(ev.key)}
                  title="Edit"
                  style={{
                    position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                    background: val ? '#374151' : '#e5e7eb',
                    border: 'none', borderRadius: 4, cursor: 'pointer',
                    padding: '2px 7px', fontSize: 11, fontWeight: 700,
                    color: val ? '#fff' : '#6b7280',
                    fontFamily: "'JetBrains Mono', monospace",
                    lineHeight: '18px',
                  }}
                >{'{}'}</button>
              </div>
            </div>
          )
        })}
      </div>

      {/* ── Monaco dialog ── */}
      {openKey && (
        <div
          onClick={e => e.target === e.currentTarget && cancelDialog()}
          style={{
            position: 'fixed', inset: 0, zIndex: 900,
            background: 'rgba(0,0,0,.45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div style={{
            background: '#fff', borderRadius: 12, width: '60vw', maxWidth: 860,
            boxShadow: '0 24px 64px rgba(0,0,0,.25)', overflow: 'hidden',
            display: 'flex', flexDirection: 'column',
          }}>
            {/* Header */}
            <div style={{
              padding: '14px 20px', borderBottom: '1px solid #e5e7eb',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <code style={{
                fontSize: 14, fontWeight: 700, color: '#0747bd',
                fontFamily: "'JetBrains Mono', monospace"
              }}>
                function {activeRow?.label}(field, form) {'{'}
              </code>
              <button onClick={cancelDialog}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 18 }}>✕</button>
            </div>

            {/* Monaco */}
            <div style={{ height: 380 }}>
              <MonacoEditor
                height="380px"
                language="javascript"
                theme="vs"
                value={draft}
                onChange={v => setDraft(v ?? '')}
                options={{
                  fontSize: 13,
                  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
                  fontLigatures: true,
                  lineNumbers: 'on',
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  wordWrap: 'on',
                  tabSize: 2,
                  automaticLayout: true,
                  padding: { top: 12, bottom: 12 },
                  renderLineHighlight: 'line',
                  scrollbar: { verticalScrollbarSize: 6 },
                  fixedOverflowWidgets: true,
                }}
              />
            </div>

            {/* Footer */}
            <div style={{
              padding: '14px 20px', borderTop: '1px solid #e5e7eb',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            }}>
              <code style={{
                fontSize: 12, color: '#9ca3af',
                fontFamily: "'JetBrains Mono', monospace"
              }}>{'}'}</code>
              <div style={{ display: 'flex', gap: 10 }}>
                <button onClick={cancelDialog}
                  style={{
                    padding: '8px 22px', borderRadius: 8, border: '1px solid #e5e7eb',
                    background: '#fff', color: '#374151', fontSize: 13, fontWeight: 500, cursor: 'pointer'
                  }}>
                  Cancel
                </button>
                <button onClick={saveDialog}
                  style={{
                    padding: '8px 22px', borderRadius: 8, border: 'none',
                    background: '#0747bd', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer'
                  }}>
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ── Properties Panel (form-level) — two-column layout ────────────────────────
/** Table Partition → convert tables that already exist (created before the option was switched on). */
function PartitionConvert({ formName }: { formName: string }) {
  const app = useAuthStore(s => s.app)
  const [st, setSt] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<null | 'drop' | 'rename'>(null)
  const [result, setResult] = useState<any>(null)
  const load = async () => {
    if (!app || !formName) return
    setBusy(true); setResult(null)
    try { const r = await getPartitionStatus(app, formName); setSt(r.data) }
    catch (e: any) { setSt({ status: false, message: e?.response?.data?.message || e?.message }) }
    finally { setBusy(false) }
  }
  const run = async (mode: 'drop' | 'rename') => {
    setAsk(null); setBusy(true)
    try { const r = await convertPartition(app!, formName, mode); setResult(r.data); toast.success('Tables converted to partitioned tables'); const s2 = await getPartitionStatus(app!, formName); setSt(s2.data) }
    catch (e: any) { setResult({ status: false, message: e?.response?.data?.message || e?.message }); toast.error('Conversion failed — nothing was changed') }
    finally { setBusy(false) }
  }
  const b = (primary: string | null, disabled: boolean): React.CSSProperties => ({ padding: '6px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600,
    cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1, border: primary ? 'none' : '1px solid #d1d5db', background: primary || '#fff', color: primary ? '#fff' : '#374151' })
  const tables: any[] = st?.tables ?? []
  const done = tables[0]?.partitioned
  return (
    <div style={{ gridColumn: '1 / -1', border: '1px dashed #cbd5e1', borderRadius: 8, padding: 12, fontSize: 12, color: '#374151' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <b style={{ color: '#111827' }}>Existing tables</b>
        <span style={{ color: '#6b7280' }}>Save the form first, then convert tables created before Table Partition was switched on.</span>
        <span style={{ flex: 1 }} />
        <button style={b(null, busy)} disabled={busy} onClick={load}>{busy ? 'Working…' : st ? '↻ Check again' : 'Check tables'}</button>
      </div>
      {st && st.status === false && <div style={{ color: '#b91c1c', marginTop: 8 }}>{st.message}</div>}
      {st && st.status !== false && (<>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10 }}>
          <thead><tr style={{ textAlign: 'left', color: '#6b7280' }}>{['Table', 'DC', 'Partition column', 'Rows', 'State', 'Notes'].map(h => <th key={h} style={{ padding: '4px 6px', borderBottom: '1px solid #e5e7eb' }}>{h}</th>)}</tr></thead>
          <tbody>{tables.map(t => (
            <tr key={t.table}>
              <td style={{ padding: '4px 6px', fontFamily: 'monospace' }}>{t.table}</td><td style={{ padding: '4px 6px' }}>{t.dc}</td>
              <td style={{ padding: '4px 6px', fontFamily: 'monospace' }}>{t.pcol}</td><td style={{ padding: '4px 6px' }}>{t.rows}</td>
              <td style={{ padding: '4px 6px', color: t.partitioned ? '#15803d' : t.exists ? '#b45309' : '#6b7280' }}>{t.partitioned ? '✓ partitioned' : t.exists ? 'not partitioned' : 'not created'}</td>
              <td style={{ padding: '4px 6px', color: '#6b7280' }}>
                {[t.orphanRows ? `${t.orphanRows} row(s) without a header — not copied` : '',
                  t.externalFks?.length ? `FK from ${t.externalFks.map((f: any) => f.from_table).join(', ')} will be removed` : '',
                  t.views?.length ? `used by view ${t.views.join(', ')}` : ''].filter(Boolean).join(' · ')}
              </td>
            </tr>))}</tbody>
        </table>
        {st.blockers?.length > 0 && <div style={{ color: '#b91c1c', marginTop: 8 }}>{st.blockers.map((x: string, i: number) => <div key={i}>✗ {x}</div>)}</div>}
        {!done && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
            <button style={b('#b91c1c', busy || !st.canDrop)} disabled={busy || !st.canDrop} onClick={() => setAsk('drop')}
              title={st.canDrop ? '' : 'Only when every form table is empty'}>① Drop &amp; recreate (empty tables only)</button>
            <button style={b('#1d4ed8', busy || !st.canRename)} disabled={busy || !st.canRename} onClick={() => setAsk('rename')}>② Rename &amp; copy records</button>
            {!st.canDrop && st.canRename && <span style={{ color: '#6b7280' }}>Drop needs empty tables — the form holds {st.totalRows} row(s).</span>}
          </div>
        )}
      </>)}
      {result && (
        <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: result.status === false ? '#fef2f2' : '#f0fdf4', color: result.status === false ? '#991b1b' : '#166534', lineHeight: 1.6 }}>
          {result.status === false ? result.message : (<>
            <div>✓ Converted ({result.mode === 'drop' ? 'drop & recreate' : 'rename & copy'}). Partitions: {(result.partitions || []).join(', ') || 'DEFAULT only (created per value on save)'}</div>
            {Object.entries(result.copied || {}).map(([t, c]: any) => <div key={t}>{t}: {c.copied} of {c.original} row(s) copied{c.skippedOrphans ? ` — ${c.skippedOrphans} row(s) without a header kept only in the backup` : ''}</div>)}
            {Object.keys(result.backups || {}).length > 0 && <div>Backups (drop them when no longer needed): {Object.values(result.backups).join(', ')}</div>}
            {(result.removedFks || []).length > 0 && <div>Removed FK(s): {result.removedFks.join(', ')}</div>}
            {(result.notes || []).map((n: string, i: number) => <div key={i}>Note: {n}</div>)}
          </>)}
        </div>
      )}
      {ask && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) setAsk(null) }} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 4000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div role="dialog" style={{ background: '#fff', borderRadius: 10, width: 'min(560px, 94vw)', padding: 18, color: '#111827', fontSize: 13, lineHeight: 1.6, boxShadow: '0 18px 50px rgba(0,0,0,.3)' }}>
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>{ask === 'drop' ? 'Drop & recreate the form tables?' : 'Rename & copy the form tables?'}</div>
            {ask === 'drop'
              ? <div>The (empty) tables {tables.map(t => t.table).join(', ')} are dropped and created again as partitioned tables.</div>
              : <div>The tables {tables.map(t => t.table).join(', ')} are renamed to <code>…_bak_&lt;date&gt;</code> (kept as a backup), new partitioned tables are created and all {st?.totalRows} row(s) copied.</div>}
            <div style={{ color: '#6b7280', marginTop: 6 }}>Runs in one transaction — if anything fails, nothing is changed. Nobody should be entering data in this form while it runs.</div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button style={b(null, false)} onClick={() => setAsk(null)} autoFocus>Cancel</button>
              <button style={b(ask === 'drop' ? '#b91c1c' : '#1d4ed8', false)} onClick={() => run(ask)}>{ask === 'drop' ? 'Drop & recreate' : 'Rename & copy'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Loads the application's parameter / variable names (Settings → Application Parameters) once. */
function PartitionParamNames({ onLoad }: { onLoad: (names: { name: string; kind: string }[]) => void }) {
  const app = useAuthStore(s => s.app)
  useEffect(() => {
    if (!app) return
    getAppProps(app).then(r => {
      const ps: any[] = r.data?.appprops?.parameters ?? r.data?.parameters ?? []
      onLoad(ps.filter(p => p?.name).map(p => ({ name: String(p.name), kind: p.type === 'variable' ? 'variable' : 'parameter' })))
    }).catch(() => {})
  }, [app])  // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

function PropertiesPanel({ form, onChange, layouts, viewModes, docs = [] }: {
  form: IFormBase; onChange: (f: IFormBase) => void
  layouts: IFormBase['layout'][]; viewModes: IFormBase['viewMode'][]
  docs?: IDocumentData[]
}) {
  const [appParamNames, setAppParamNames] = useState<{ name: string; kind: string }[]>([])
  const set = <K extends keyof IFormBase>(k: K, v: IFormBase[K]) => onChange({ ...form, [k]: v })

  // Shared input style for this panel
  const pinp: React.CSSProperties = {
    padding: '8px 12px', border: '1px solid #cfd2d8', borderRadius: 6,
    fontSize: 13, fontFamily: "'Outfit', sans-serif", color: '#111',
    background: '#fff', outline: 'none', width: '100%', boxSizing: 'border-box' as const,
  }
  const psel: React.CSSProperties = {
    ...pinp, appearance: 'none' as const, cursor: 'pointer', paddingRight: 32,
  }
  const ta: React.CSSProperties = {
    ...pinp, resize: 'vertical' as const, minHeight: 70, lineHeight: 1.5,
  }

  // Event rows — shown only when Advanced Mode is on
  const EVENT_ROWS = [
    { key: 'onUserFormInit', label: 'onFormInit' },
    { key: 'onUserFormNewRecord', label: 'onNewForm' },
    { key: 'onUserFormLoadRecord', label: 'onLoadForm' },
    { key: 'onUserFormBeforeSaveRecord', label: 'onBeforeSave' },
    { key: 'onUserFormSaveRecord', label: 'onSave' },
    { key: 'onUserFormBeforeDeleteRecord', label: 'onBeforeDelete' },
    { key: 'onUserFormDeleteRecord', label: 'onDelete' },
  ]

  // Button grid config — 3 per row
  const BTN_GRID = [
    [
      { key: 'showNew', label: 'New' },
      { key: 'showSave', label: 'Save' },
      { key: 'showDelete', label: 'Delete' },
    ],
    [
      { key: 'showAttachment', label: 'Attachment' },
      { key: 'showListView', label: 'List View' },
      { key: 'showPrint', label: 'Print' },
    ],
    [
      { key: 'showSearch', label: 'Search' },
      { key: 'showTask', label: 'Task' },
      { key: 'allowCancel', label: 'Cancel' },   // form-level: opened records get a Cancel button
    ],
    [
      { key: 'showAiFill', label: 'Fill from invoice (AI)' },   // css-app new entries: the AI reads a bill PDF / photo and fills the fields
    ],
  ] as const

  const ToggleBlue = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
    <div onClick={() => onChange(!value)} style={{
      width: 44, height: 24, borderRadius: 12, cursor: 'pointer', flexShrink: 0,
      background: value ? '#2563eb' : '#d1d5db',
      position: 'relative', transition: 'background .2s',
    }}>
      <div style={{
        position: 'absolute', top: 2, left: value ? 22 : 2,
        width: 20, height: 20, borderRadius: '50%',
        background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.25)',
        transition: 'left .2s',
      }} />
    </div>
  )

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '24px 28px', fontFamily: "'Outfit', sans-serif" }}>
      <h3 style={{ fontWeight: 700, fontSize: 16, color: '#111', marginBottom: 24 }}>Form Properties</h3>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 64px', alignItems: 'start' }}>

        {/* ── LEFT COLUMN ─────────────────────────────────────────────────── */}
        <div>
          {/* Name (readonly) */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 110, flexShrink: 0 }}>Name</span>
            <div style={{ flex: 1, position: 'relative' }}>
              <input value={form.name} readOnly style={{ ...pinp, background: '#f9fafb', color: '#6b7280', cursor: 'default' }} />
            </div>
          </div>

          {/* Caption */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 110, flexShrink: 0 }}>Title</span>
            <div style={{ flex: 1 }}>
              <input value={form.caption} onChange={e => set('caption', e.target.value as any)} style={pinp}
                onFocus={e => e.currentTarget.style.borderColor = '#2563eb'}
                onBlur={e => e.currentTarget.style.borderColor = '#cfd2d8'} />
            </div>
          </div>

          {/* Trace (stock traceability / genealogy) + Trace Type on one row */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 110, flexShrink: 0 }}>Trace</span>
            <ToggleBlue value={!!(form as any).trace} onChange={v => onChange({ ...form, trace: v } as any)} />
            {!!(form as any).trace && (<>
              <span style={{ fontSize: 13, color: '#374151', margin: '0 12px 0 28px', flexShrink: 0 }}>Trace Type</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                {['Trace 1', 'Trace 2', 'Trace 3', 'Trace 4', 'Trace 5'].map(t => {
                  const cur: string[] = Array.isArray((form as any).traceType) ? (form as any).traceType : [((form as any).traceType ?? 'Trace 1')]
                  const on = cur.includes(t)
                  return (
                    <button key={t} type="button" onClick={() => { const next = on ? cur.filter(x => x !== t) : [...cur, t]; onChange({ ...form, traceType: next.length ? next : [t] } as any) }}
                      style={{ padding: '5px 12px', borderRadius: 14, fontSize: 12, cursor: 'pointer', border: `1px solid ${on ? '#0747bd' : '#d1d5db'}`, background: on ? '#e0e7ff' : '#fff', color: on ? '#0747bd' : '#374151', fontWeight: on ? 700 : 500 }}>{t}</button>
                  )
                })}
              </div>
            </>)}
          </div>

          {/* Layout — Desktop / Tablet / Mobile on one row */}
          <div style={{ display: 'flex', alignItems: 'flex-start', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 110, flexShrink: 0, paddingTop: 8 }}>Layout</span>
            <div style={{ flex: 1, display: 'flex', gap: 8 }}>
              {([
                { key: 'layout',       label: 'Desktop', color: '#2563eb' },
                { key: 'tabletLayout', label: 'Tablet',  color: '#7c3aed' },
                { key: 'mobileLayout', label: 'Mobile',  color: '#db2777' },
              ] as { key: 'layout' | 'mobileLayout' | 'tabletLayout'; label: string; color: string }[]).map(({ key, label, color }) => (
                <div key={key} style={{ flex: 1 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
                  <div style={{ position: 'relative' }}>
                    <select
                      value={(form as any)[key] ?? 'default'}
                      onChange={e => set(key, e.target.value as any)}
                      style={{ ...psel, fontSize: 12 }}
                      onFocus={e => e.currentTarget.style.borderColor = color}
                      onBlur={e => e.currentTarget.style.borderColor = '#cfd2d8'}>
                      {layouts.map(l => {
                        const LAYOUT_LABELS: Record<string, string> = {
                          'default': 'Default',
                          'tabbed': 'Tabbed',
                          'header-tabbed-footer': 'Header-Tabbed-Footer',
                        }
                        return <option key={l} value={l}>{LAYOUT_LABELS[l] ?? l}</option>
                      })}
                    </select>
                    <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 10, color: '#9ca3af' }}>▼</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* View Mode */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 20 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 110, flexShrink: 0 }}>View Mode</span>
            <div style={{ flex: 1, position: 'relative' }}>
              <select value={form.viewMode} onChange={e => set('viewMode', e.target.value as any)} style={psel}
                onFocus={e => e.currentTarget.style.borderColor = '#2563eb'}
                onBlur={e => e.currentTarget.style.borderColor = '#cfd2d8'}>
                {viewModes.map(v => <option key={v} value={v}>{v.charAt(0).toUpperCase() + v.slice(1)}</option>)}
              </select>
              <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: 10, color: '#9ca3af' }}>▼</span>
            </div>
          </div>

          {/* Form Buttons */}
          <div style={{
            border: '1px solid #e5e7eb', borderRadius: 8, padding: '14px 16px', marginBottom: 20,
            background: '#f9fafb',
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 14 }}>Form Buttons</div>
            {BTN_GRID.map((row, ri) => (
              <div key={ri} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px 24px', marginBottom: ri < BTN_GRID.length - 1 ? 10 : 0 }}>
                {row.map(btn => btn.key ? (
                  <div key={btn.key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {btn.key === 'allowCancel'
                      // Cancel is a form property (the server checks it), not a toolbar button flag
                      ? <ToggleBlue value={!!(form as any).allowCancel} onChange={v => onChange({ ...form, allowCancel: v } as any)} />
                      : <ToggleBlue
                          value={(form.buttons as any)[btn.key]}
                          onChange={v => set('buttons', { ...form.buttons, [btn.key!]: v })}
                        />}
                    <span style={{ fontSize: 13, color: '#374151' }} title={btn.key === 'allowCancel' ? 'Opened records get a Cancel button: the record (and what it posted) is marked cancel = T and becomes read-only' : undefined}>{btn.label}</span>
                  </div>
                ) : <div key="empty" />)}
              </div>
            ))}
          </div>

          {/* Expressions — 2×2 grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px 20px', marginBottom: 8 }}>
            {[
              { label: 'Save Expression', key: 'saveCtrl' },
              { label: 'Delete Expression', key: 'delCtrl' },
              { label: 'ReadOnly Expression', key: 'readonlyCtrl' },
              { label: 'Search Filter', key: 'filterData' },
              { label: 'Cancel Expression — empty or true: Cancel allowed (needs the Cancel button on)', key: 'cancelCtrl' },
            ].map(f => (
              <div key={f.key}>
                <div style={{ fontSize: 13, color: '#374151', marginBottom: 6 }}>{f.label}</div>
                <textarea
                  value={(form as any)[f.key] || ''}
                  onChange={e => set(f.key as any, e.target.value)}
                  style={ta}
                  onFocus={e => e.currentTarget.style.borderColor = '#2563eb'}
                  onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
                />
              </div>
            ))}
          </div>

          {/* css-app 📄 Fill from invoice: what this screen's fields mean, for the AI that reads the bill */}
          {(form.buttons as any).showAiFill && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: 13, color: '#374151', marginBottom: 6 }}>
                Fill from invoice — notes for the AI <span style={{ fontSize: 12, color: '#9ca3af' }}>(optional, e.g. "Amount = grand total. Bill Type YARN BILL for yarn bills.")</span>
              </div>
              <textarea
                value={(form as any).aiFillHint || ''}
                onChange={e => onChange({ ...form, aiFillHint: e.target.value } as any)}
                style={ta}
                onFocus={e => e.currentTarget.style.borderColor = '#2563eb'}
                onBlur={e => e.currentTarget.style.borderColor = '#e5e7eb'}
              />
              <AiNotesFromSample caption={String((form as any).caption || form.name || '')} docs={docs}
                notes={(form as any).aiFillHint || ''} onApply={n => onChange({ ...form, aiFillHint: n } as any)} />
            </div>
          )}
        </div>

        {/* ── RIGHT COLUMN ────────────────────────────────────────────────── */}
        <div>
          {/* Advanced Mode toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 20 }}>
            <span style={{ fontSize: 13, color: '#374151', minWidth: 130 }}>Advanced Mode</span>
            <ToggleBlue value={!!form.advancedMode} onChange={v => set('advancedMode', v)} />
          </div>

          {/* Audit Log toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 20, padding: '10px 14px', borderRadius: 8, background: form.auditLog ? '#eff6ff' : '#f9fafb', border: `1px solid ${form.auditLog ? '#bfdbfe' : '#e5e7eb'}` }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>Audit Log</div>
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Track field changes with old/new value, user &amp; timestamp</div>
            </div>
            <ToggleBlue value={!!form.auditLog} onChange={v => {
              // Single call — set both auditLog and showAudit together
              onChange({ ...form, auditLog: v, buttons: { ...form.buttons, showAudit: v } })
            }} />
          </div>

          {/* DPDP Audit toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 20, padding: '10px 14px', borderRadius: 8, background: (form as any).dpdpAudit ? '#fdf4ff' : '#f9fafb', border: `1px solid ${(form as any).dpdpAudit ? '#e9d5ff' : '#e5e7eb'}` }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>🛡️ DPDP Audit</div>
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Enable Digital Personal Data Protection audit panel — logs VIEW, EDIT, DELETE, EXPORT events for PII fields</div>
            </div>
            <ToggleBlue value={!!(form as any).dpdpAudit} onChange={v => {
              onChange({ ...form, dpdpAudit: v } as any)
            }} />
          </div>

          {/* Debug Panel toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 20, padding: '10px 14px', borderRadius: 8, background: (form as any).debug ? '#fefce8' : '#f9fafb', border: `1px solid ${(form as any).debug ? '#fde047' : '#e5e7eb'}` }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#374151' }}>🔍 Debug Panel</div>
              <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>Allow users with Debug access to open the runtime diagnostic panel (AppVars, field values, options, errors)</div>
            </div>
            <ToggleBlue value={!!(form as any).debug} onChange={v => {
              onChange({ ...form, debug: v } as any)
            }} />
          </div>

          {/* ── Responsive Layout editors ─────────────────────────────────── */}
          {(() => {
            // Parse current styles into { desktop, tablet, mobile } branches
            const parseResponsive = () => {
              try {
                const raw = (form as any).styles
                if (!raw) return { desktop: '{}', tablet: '{}', mobile: '{}' }
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
                if ('desktop' in parsed || 'tablet' in parsed || 'mobile' in parsed) {
                  return {
                    desktop: JSON.stringify(parsed.desktop ?? {}, null, 2),
                    tablet:  JSON.stringify(parsed.tablet  ?? {}, null, 2),
                    mobile:  JSON.stringify(parsed.mobile  ?? {}, null, 2),
                  }
                }
                // flat styles — treat as desktop
                return { desktop: JSON.stringify(parsed, null, 2), tablet: '{}', mobile: '{}' }
              } catch {
                return { desktop: '{}', tablet: '{}', mobile: '{}' }
              }
            }

            const mergeBranch = (branch: 'desktop' | 'tablet' | 'mobile', val: string) => {
              try {
                const raw = (form as any).styles
                const existing = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : {}
                const base = ('desktop' in existing || 'tablet' in existing || 'mobile' in existing)
                  ? existing
                  : { desktop: existing, tablet: {}, mobile: {} }
                const updated = { ...base, [branch]: JSON.parse(val || '{}') }
                set('styles' as any, JSON.stringify(updated, null, 2))
              } catch { /* ignore invalid JSON while typing */ }
            }

            const branches = parseResponsive()
            const editors: { key: 'desktop' | 'tablet' | 'mobile'; label: string; color: string }[] = [
              { key: 'desktop', label: 'Desktop',  color: '#2563eb' },
              { key: 'tablet',  label: 'Tablet',   color: '#7c3aed' },
              { key: 'mobile',  label: 'Mobile',   color: '#db2777' },
            ]

            return (
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 12 }}>Layout</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                  {editors.map(({ key, label, color }) => (
                    <div key={key}>
                      <div style={{
                        fontSize: 11, fontWeight: 700, color, marginBottom: 4,
                        textTransform: 'uppercase', letterSpacing: '0.05em',
                      }}>{label}</div>
                      <div style={{ border: '1px solid #d1d5db', borderRadius: 6, overflow: 'hidden' }}>
                        <MonacoEditor
                          height="220px"
                          language="json"
                          theme="vs"
                          value={branches[key]}
                          onChange={v => mergeBranch(key, v ?? '{}')}
                          options={{
                            fontSize: 11,
                            fontFamily: "'JetBrains Mono', monospace",
                            lineNumbers: 'off',
                            minimap: { enabled: false },
                            scrollBeyondLastLine: false,
                            wordWrap: 'on',
                            tabSize: 2,
                            automaticLayout: true,
                            padding: { top: 8, bottom: 8 },
                            renderLineHighlight: 'none',
                            scrollbar: { verticalScrollbarSize: 4 },
                            fixedOverflowWidgets: true,
                            formatOnPaste: true,
                            folding: false,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
                  CSS grid/flex JSON per breakpoint · Desktop &gt;1200px · Tablet 901–1200px · Mobile ≤900px
                </div>
              </div>
            )
          })()}

          {/* Event handlers — only when Advanced Mode is ON */}
          {form.advancedMode && (
            <EventRowsEditor
              events={form.events || {}}
              rows={EVENT_ROWS}
              onChange={events => set('events', events)}
            />
          )}
        </div>
      </div>


      {/* ── Table Partition (PostgreSQL) ─────────────────────────────────────── */}
      <PartitionParamNames onLoad={setAppParamNames} />
      {(() => {
        const part: any = (form as any).partition ?? {}
        const setPart = (patch: Record<string, any>) => onChange({ ...form, partition: { ...part, ...patch } } as any)
        const master = docs.find(d => !(d as any).asGrid && !(d as any).asPopGrid) ?? docs[0]
        const fields = (master?.fields ?? []).filter((f: any) => f.saveControl !== false && f.name !== 'recid')
        const pf: any = fields.find((f: any) => f.name === part.field)
        const grids = docs.filter(d => d !== master)
        const isRange = part.method === 'range'
        const rangeTypeOk = !pf || !isRange || ['date', 'datetime'].includes(String(pf.fieldType))
        return (
          <div style={{ marginTop: 16, border: '1px solid #e5e7eb', borderRadius: 10, padding: 16, background: '#fff' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <b style={{ fontSize: 14, color: '#111827' }}>Table Partition</b>
              <ToggleBlue value={!!part.enabled} onChange={v => setPart({ enabled: v, method: part.method || 'list' })} />
              <span style={{ fontSize: 12, color: '#6b7280' }}>PostgreSQL only · applied when the tables are first created</span>
            </div>
            {part.enabled && (
              <div style={{ display: 'grid', gridTemplateColumns: isRange ? '1fr 1fr 1fr' : '1fr 1fr', gap: 12, marginTop: 14 }}>
                <label style={{ fontSize: 12, color: '#374151' }}>Partition Method
                  <select style={{ ...psel, marginTop: 4 }} value={part.method || 'list'} onChange={e => setPart({ method: e.target.value })}>
                    <option value="list">List — one partition per value (e.g. finyear)</option>
                    <option value="range">Range — by date (monthly / yearly)</option>
                  </select>
                </label>
                <label style={{ fontSize: 12, color: '#374151' }}>Partition Field ({master?.name ?? 'dc1'})
                  <select style={{ ...psel, marginTop: 4 }} value={part.field || ''} onChange={e => setPart({ field: e.target.value })}>
                    <option value="">— Select field —</option>
                    {fields.map((f: any) => <option key={f.name} value={f.name}>{f.name} — {f.caption || f.name} ({f.fieldType})</option>)}
                  </select>
                </label>
                {isRange && (
                  <label style={{ fontSize: 12, color: '#374151' }}>Range Interval
                    <select style={{ ...psel, marginTop: 4 }} value={part.interval || 'month'} onChange={e => setPart({ interval: e.target.value })}>
                      <option value="month">Monthly</option>
                      <option value="year">Yearly</option>
                    </select>
                  </label>
                )}
                <label style={{ gridColumn: '1 / -1', fontSize: 12, color: '#374151' }}>ListView / Search filter — application parameter or variable
                  <input style={{ ...pinp, marginTop: 4, fontFamily: "'JetBrains Mono', monospace" }} list="css-part-filter-vars"
                    value={part.filterVar || ''} placeholder="e.g. login_finyear — empty = all partitions"
                    onChange={e => setPart({ filterVar: e.target.value.trim() })} />
                  <datalist id="css-part-filter-vars">
                    {appParamNames.map(p => <option key={p.name} value={p.name}>{p.kind}</option>)}
                  </datalist>
                  <span style={{ display: 'block', marginTop: 4, color: '#6b7280' }}>
                    {part.filterVar
                      ? <>ListView and Search show only rows where <b>{part.field || 'the partition field'}</b> = the value of <code>{part.filterVar}</code> (e.g. 2025-26) — PostgreSQL then reads only that partition.
                        {appParamNames.length > 0 && !appParamNames.some(p => p.name === part.filterVar) && <span style={{ color: '#b45309' }}> "{part.filterVar}" is not an application parameter / variable.</span>}</>
                      : 'Empty: ListView and Search cover every partition.'}
                  </span>
                </label>
                <div style={{ gridColumn: '1 / -1', fontSize: 12, color: '#4b5563', lineHeight: 1.6, background: '#f9fafb', borderRadius: 8, padding: '10px 12px' }}>
                  {!part.field ? <span style={{ color: '#b45309' }}>Select the partition field.</span> : !rangeTypeOk
                    ? <span style={{ color: '#b91c1c' }}>Range needs a date field — "{pf.name}" is {pf.fieldType}.</span>
                    : <>
                      <div>• <b>{master?.name}</b> table: partitioned by <b>{part.field}</b> ({isRange ? (part.interval === 'year' ? 'yearly' : 'monthly') + ' ranges' : 'one partition per value'}); key becomes <code>(id, {part.field})</code>; <b>{part.field}</b> becomes required.</div>
                      {grids.map(g => <div key={g.name}>• <b>{g.name}</b> table: gets <code>{part.field}{g.name}</code> (copied from the header on save), partitioned the same way, linked to the header by <code>(id, {part.field})</code>.</div>)}
                      <div>• "No duplicates" fields become unique within each {part.field} value.</div>
                      <div>• A partition for a new value is created automatically on save; a DEFAULT partition catches anything else.</div>
                      <div style={{ color: '#b45309' }}>• Tables that already exist are not converted by a save — use "Existing tables" below.</div>
                    </>}
                </div>
                <PartitionConvert formName={String((form as any).name || '').trim()} />
              </div>
            )}
          </div>
        )
      })()}
    </div>
  )
}

// ── Schema Panel ──────────────────────────────────────────────────────────────
// Shows the live IFormBase output — DB table schema + full JSON viewer.
function SchemaPanel({
  form,
  docs,
  formName,
}: {
  form: IFormBase
  docs: IDocumentData[]
  formName: string
}) {
  const [view, setView] = React.useState<'tables' | 'json'>('tables')
  const [copied, setCopied] = React.useState(false)
  const [expandedTables, setExpandedTables] = React.useState<Set<string>>(new Set())

  // ── Build tables (same logic as handleSave) ──────────────────────────────
  let _firstHeader = false
  const tableNames: string[] = docs.map((doc, index) => {
    if (doc.tableName) return doc.tableName
    if (!doc.asGrid) {
      if (!_firstHeader) { _firstHeader = true; return formName }
      return doc.name
    }
    return `${formName}${index}`
  })

  const tables = docs.map((doc, index) => {
    const tableName = tableNames[index]
    const fields = doc.fields
      .filter(f => f.saveControl && f.name !== 'recid')
      .map(f => ({
        name: f.name,
        caption: f.caption,
        fieldType: f.fieldType,
        width: f.fieldWidth,
        decimal: f.fieldDecimal,
        nullable: f.allowEmpty,
        unique: !f.allowDuplicate,
        status: f.status || 'none',
        pgType: pgColType(f),
        modeOfEntry: f.modeOfEntry,
      }))
    return { tableName, isGrid: doc.asGrid, docName: doc.name, docCaption: doc.caption, fields }
  })

  // ── Build full IFormBase output ──────────────────────────────────────────
  const fullOutput: IFormBase = {
    ...form,
    version: '1.7.0',
    documents: docs.map((doc, index) => ({
      ...doc,
      tScreen: formName,
      tableName: tableNames[index],
      fields: doc.fields.map(f => ({
        ...f,
        tScreen: formName,
        tableName: tableNames[index],
      })),
    })),
    tables: tables.map(t => ({
      tableName: t.tableName,
      isGrid: t.isGrid,
      fields: docs.find(d => d.name === t.docName)?.fields.map(f => ({
        ...f, tScreen: formName, tableName: t.tableName,
      })) || [],
    })),
  }

  const jsonStr = JSON.stringify(fullOutput, null, 2)

  const handleDownload = () => {
    const blob = new Blob([jsonStr], { type: 'application/json' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href     = url
    a.download = `${formName}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleCopy = () => {
    navigator.clipboard.writeText(jsonStr).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  const toggleTable = (name: string) =>
    setExpandedTables(prev => {
      const next = new Set(prev)
      next.has(name) ? next.delete(name) : next.add(name)
      return next
    })

  // ── Shared mini styles ───────────────────────────────────────────────────
  const pill = (color: string, bg: string): React.CSSProperties => ({
    display: 'inline-block', padding: '2px 7px', borderRadius: 4,
    fontSize: 11, fontWeight: 600, fontFamily: "'JetBrains Mono', monospace",
    color, background: bg, lineHeight: '18px',
  })

  const statusPill = (status: string) => {
    const map: Record<string, [string, string]> = {
      new: ['#1d4ed8', '#dbeafe'],
      alter: ['#92400e', '#fef3c7'],
      drop: ['#991b1b', '#fee2e2'],
      modify: ['#6d28d9', '#ede9fe'],
      none: ['#6b7280', '#f3f4f6'],
    }
    const [c, bg] = map[status] || map.none
    return <span style={pill(c, bg)}>{status}</span>
  }

  const typePill = (pgType: string) => (
    <span style={pill('#0f766e', '#ccfbf1')}>{pgType}</span>
  )

  const tabBtn = (t: 'tables' | 'json'): React.CSSProperties => ({
    padding: '7px 20px', cursor: 'pointer', fontSize: 13,
    fontFamily: "'Outfit', sans-serif",
    fontWeight: view === t ? 600 : 400,
    color: view === t ? '#111' : '#6b7280',
    border: 'none', background: 'none',
    borderBottom: view === t ? '2px solid #111' : '2px solid transparent',
  })

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: "'Outfit', sans-serif" }}>

      {/* ── Sub-tab bar + copy button ── */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0 20px', borderBottom: '1px solid #e5e7eb', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', gap: 0 }}>
          <button style={tabBtn('tables')} onClick={() => setView('tables')}>DB Tables</button>
          <button style={tabBtn('json')} onClick={() => setView('json')}>JSON Output</button>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={handleDownload}
            style={{
              padding: '6px 16px', borderRadius: 6, cursor: 'pointer',
              fontSize: 12, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
              border: '1px solid #d1d5db',
              background: '#fff', color: '#374151',
              transition: 'all .15s',
            }}
            title={`Download ${formName}.json`}
          >
            ⬇ Download JSON
          </button>
          <button
            onClick={handleCopy}
            style={{
              padding: '6px 16px', borderRadius: 6, cursor: 'pointer',
              fontSize: 12, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
              border: '1px solid #d1d5db',
              background: copied ? '#d1fae5' : '#fff',
              color: copied ? '#065f46' : '#374151',
              transition: 'all .15s',
            }}
          >
            {copied ? '✓ Copied' : '⎘ Copy JSON'}
          </button>
        </div>
      </div>

      {/* ── Tables view ── */}
      {view === 'tables' && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>

          {/* Summary row */}
          <div style={{
            display: 'flex', gap: 16, marginBottom: 24, flexWrap: 'wrap',
          }}>
            {[
              { label: 'tscId', value: form.tscId ?? '—', highlight: !!form.tscId },
              { label: 'Form', value: formName },
              { label: 'Tables', value: tables.length },
              { label: 'Documents', value: docs.length },
              { label: 'Total Fields', value: tables.reduce((a, t) => a + t.fields.length, 0) },
            ].map(s => (
              <div key={s.label} style={{
                padding: '10px 18px', borderRadius: 8, minWidth: 100,
                background: (s as any).highlight ? '#eff6ff' : '#f9fafb',
                border: `1px solid ${(s as any).highlight ? '#bfdbfe' : '#e5e7eb'}`,
              }}>
                <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: (s as any).highlight ? '#1d4ed8' : '#9ca3af' }}>{s.label}</div>
                <div style={{ fontSize: 20, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace", marginTop: 2, color: (s as any).highlight ? '#1e40af' : '#111' }}>{s.value}</div>
              </div>
            ))}
          </div>

          {tables.length === 0 && (
            <div style={{ color: '#9ca3af', fontSize: 13, textAlign: 'center', marginTop: 60 }}>
              No fields added yet. Add fields in the Documents tab.
            </div>
          )}

          {tables.map(tbl => {
            const expanded = expandedTables.has(tbl.tableName)
            const hasFields = tbl.fields.length > 0
            return (
              <div key={tbl.tableName} style={{
                marginBottom: 16, border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden',
              }}>
                {/* Table header */}
                <div
                  onClick={() => toggleTable(tbl.tableName)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 12,
                    padding: '12px 16px', background: '#f9fafb',
                    cursor: 'pointer', userSelect: 'none',
                    borderBottom: expanded ? '1px solid #e5e7eb' : 'none',
                  }}
                >
                  <span style={{ color: '#9ca3af', fontSize: 12 }}>{expanded ? '▾' : '▸'}</span>
                  <span style={{
                    fontFamily: "'JetBrains Mono', monospace", fontSize: 14,
                    fontWeight: 700, color: '#111',
                  }}>
                    {tbl.tableName}
                  </span>
                  {tbl.isGrid && (
                    <span style={pill('#7c3aed', '#ede9fe')}>grid</span>
                  )}
                  <span style={{ fontSize: 12, color: '#6b7280', marginLeft: 4 }}>
                    from <strong>{tbl.docCaption}</strong> ({tbl.docName})
                  </span>
                  <span style={{ marginLeft: 'auto', fontSize: 12, color: '#9ca3af' }}>
                    {tbl.fields.length} col{tbl.fields.length !== 1 ? 's' : ''}
                  </span>
                </div>

                {/* Columns table */}
                {expanded && (
                  <div style={{ overflowX: 'auto' }}>
                    {/* Implicit recid / serial PK row */}
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: '200px 160px 60px 60px 80px 80px 60px',
                      gap: 0,
                    }}>
                      {/* Header */}
                      {['Column', 'PG Type', 'Width', 'Dec', 'Nullable', 'Unique', 'Status'].map(h => (
                        <div key={h} style={{
                          padding: '8px 14px', background: '#f3f4f6',
                          fontSize: 11, fontWeight: 700, color: '#6b7280',
                          textTransform: 'uppercase', letterSpacing: '0.05em',
                          borderBottom: '1px solid #e5e7eb',
                        }}>{h}</div>
                      ))}

                      {/* Implicit PK row */}
                      {[
                        <span key="pk-name" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: '#374151' }}>
                          {tbl.tableName}id
                          <span style={{ ...pill('#d97706', '#fef3c7'), marginLeft: 6 }}>PK</span>
                        </span>,
                        typePill('BIGSERIAL'),
                        <span key="pk-w" style={{ fontSize: 12, color: '#9ca3af' }}>—</span>,
                        <span key="pk-d" style={{ fontSize: 12, color: '#9ca3af' }}>—</span>,
                        <span key="pk-n" style={{ fontSize: 12, color: '#16a34a' }}>NOT NULL</span>,
                        <span key="pk-u" style={{ fontSize: 12, color: '#16a34a' }}>✓</span>,
                        statusPill('none'),
                      ].map((cell, ci) => (
                        <div key={ci} style={{
                          padding: '9px 14px', background: '#fffbeb',
                          borderBottom: '1px solid #f3f4f6',
                          fontSize: 12, display: 'flex', alignItems: 'center',
                        }}>{cell}</div>
                      ))}

                      {/* Field rows */}
                      {!hasFields ? (
                        <div style={{ gridColumn: '1 / -1', padding: '14px 16px', fontSize: 12, color: '#9ca3af', fontStyle: 'italic' }}>
                          No database fields in this document.
                        </div>
                      ) : tbl.fields.map((f, fi) => (
                        <React.Fragment key={f.name}>
                          {[
                            <span key="name" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: '#374151' }}>
                              {f.name}
                              {f.caption && f.caption !== f.name && (
                                <span style={{ fontSize: 11, color: '#9ca3af', marginLeft: 6 }}>{f.caption}</span>
                              )}
                            </span>,
                            typePill(f.pgType),
                            <span key="w" style={{ fontSize: 12, color: '#374151' }}>{f.width || '—'}</span>,
                            <span key="d" style={{ fontSize: 12, color: f.decimal ? '#374151' : '#d1d5db' }}>{f.decimal || '0'}</span>,
                            <span key="n" style={{ fontSize: 12, color: f.nullable ? '#6b7280' : '#16a34a' }}>
                              {f.nullable ? 'NULL' : 'NOT NULL'}
                            </span>,
                            <span key="u" style={{ fontSize: 12, color: f.unique ? '#16a34a' : '#d1d5db' }}>
                              {f.unique ? '✓' : '—'}
                            </span>,
                            statusPill(f.status),
                          ].map((cell, ci) => (
                            <div key={ci} style={{
                              padding: '9px 14px',
                              background: fi % 2 === 0 ? '#fff' : '#fafafa',
                              borderBottom: fi < tbl.fields.length - 1 ? '1px solid #f3f4f6' : 'none',
                              fontSize: 12, display: 'flex', alignItems: 'center',
                            }}>{cell}</div>
                          ))}
                        </React.Fragment>
                      ))}

                      {/* Audit columns */}
                      {hasFields && ['createdby VARCHAR(60)', 'createdon TIMESTAMP', 'updateby VARCHAR(60)', 'updateon TIMESTAMP'].map(col => {
                        const [name, type] = col.split(' ')
                        return (
                          <React.Fragment key={name}>
                            {[
                              <span key="name" style={{ fontFamily: "'JetBrains Mono', monospace', fontSize: 12, color: '#9ca3af" }}>{name}</span>,
                              <span key="type" style={pill('#9ca3af', '#f3f4f6')}>{type}</span>,
                              <span key="w" style={{ fontSize: 12, color: '#d1d5db' }}>—</span>,
                              <span key="d" style={{ fontSize: 12, color: '#d1d5db' }}>—</span>,
                              <span key="n" style={{ fontSize: 12, color: '#9ca3af' }}>NULL</span>,
                              <span key="u" style={{ fontSize: 12, color: '#d1d5db' }}>—</span>,
                              <span key="s" style={{ fontSize: 11, color: '#d1d5db', fontStyle: 'italic' }}>audit</span>,
                            ].map((cell, ci) => (
                              <div key={ci} style={{
                                padding: '7px 14px', background: '#fafafa',
                                fontSize: 12, display: 'flex', alignItems: 'center',
                                opacity: 0.7,
                              }}>{cell}</div>
                            ))}
                          </React.Fragment>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ── JSON Output view ── */}
      {view === 'json' && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
          <pre style={{
            margin: 0, padding: '16px 20px',
            background: '#0d1117', color: '#e6edf3',
            borderRadius: 10, fontSize: 12,
            fontFamily: "'JetBrains Mono', monospace",
            lineHeight: 1.7, overflowX: 'auto',
            border: '1px solid #30363d',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          }}>
            {syntaxHighlight(jsonStr)}
          </pre>
        </div>
      )}

    </div>
  )
}

// ── Helpers used by SchemaPanel ───────────────────────────────────────────────

function pgColType(f: IField): string {
  if (f.fieldType === FieldType.numeric) return `NUMERIC(${f.fieldWidth || 18},${f.fieldDecimal || 0})`
  if (f.fieldType === FieldType.date) return 'DATE'
  if (f.fieldType === FieldType.datetime) return 'TIMESTAMP'
  if (f.fieldType === FieldType.binary) return 'BOOLEAN'
  return `VARCHAR(${f.fieldWidth || 50})`
}

function syntaxHighlight(json: string): React.ReactNode {
  const tokens: React.ReactNode[] = []
  const regex = /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  const colors: Record<string, string> = {
    key: '#79c0ff',  // blue  - object keys
    string: '#a5d6ff',  // light blue - string values
    number: '#ffa657',  // orange - numbers
    boolean: '#ff7b72',  // red   - booleans
    null: '#8b949e',  // gray  - null
  }

  while ((match = regex.exec(json)) !== null) {
    // text before this match
    if (match.index > lastIndex) {
      tokens.push(json.slice(lastIndex, match.index))
    }
    const val = match[0]
    let type: string
    if (/^"/.test(val)) {
      type = match[3] ? 'key' : 'string'  // has trailing ':' → key
    } else if (/true|false/.test(val)) {
      type = 'boolean'
    } else if (/null/.test(val)) {
      type = 'null'
    } else {
      type = 'number'
    }
    tokens.push(<span key={match.index} style={{ color: colors[type] }}>{val}</span>)
    lastIndex = match.index + val.length
  }
  if (lastIndex < json.length) tokens.push(json.slice(lastIndex))
  return <>{tokens}</>
}
// ── FunctionsPanel ────────────────────────────────────────────────────────────
// Uses @monaco-editor/react for JS syntax highlighting.
// form.functions = { exports: string[], code: string }

function FunctionsPanel({ form, onFormChange }: {
  form: IFormBase
  onFormChange: (f: IFormBase) => void
}) {
  const fns = form.functions ?? { exports: [], code: '' }

  const setFns = (patch: Partial<{ exports: string[]; code: string }>) =>
    onFormChange({ ...form, functions: { ...fns, ...patch } })

  const inp2: React.CSSProperties = {
    width: '100%', padding: '7px 10px', border: '1px solid #d1d5db',
    borderRadius: 6, fontSize: 13, fontFamily: "'Outfit', sans-serif",
    outline: 'none', color: '#111', background: '#fff', boxSizing: 'border-box',
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: '16px 20px', gap: 14 }}>

      {/* Exports */}
      <div>
        <div style={{
          fontSize: 11, fontWeight: 600, color: '#374151', marginBottom: 6,
          textTransform: 'uppercase', letterSpacing: '0.05em'
        }}>
          Exported Functions
        </div>
        <input
          style={inp2}
          value={(fns.exports || []).join(', ')}
          placeholder="e.g.  calcTotal, formatDate, validateRow"
          onChange={e => {
            const exports = e.target.value.split(',').map(s => s.trim()).filter(Boolean)
            setFns({ exports })
          }}
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'}
        />
        <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
          Comma-separated names exposed to the form runtime.
        </div>
      </div>

      {/* Monaco editor */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{
          fontSize: 11, fontWeight: 600, color: '#374151', marginBottom: 6,
          textTransform: 'uppercase', letterSpacing: '0.05em'
        }}>
          Code
        </div>
        <div style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', minHeight: 0 }}>
          <MonacoEditor
            height="100%"
            language="javascript"
            theme="vs"
            value={fns.code || ''}
            onChange={v => setFns({ code: v ?? '' })}
            options={{
              fontSize: 13,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              fontLigatures: true,
              lineNumbers: 'on',
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              tabSize: 2,
              automaticLayout: true,
              padding: { top: 12, bottom: 12 },
              renderLineHighlight: 'line',
              scrollbar: { verticalScrollbarSize: 6, horizontalScrollbarSize: 6 },
              fixedOverflowWidgets: true,
            }}
          />
        </div>
      </div>

    </div>
  )
}