import React, { useState, useEffect, useCallback, useRef } from 'react'
import { IDocumentData, IFormAction, IFormBase, uid } from '../../types/form'
import { getPlugins, frxList } from '../../api'
import { useAuthStore } from '../../store/auth'
import MonacoEditor from '@monaco-editor/react'

/** Keys for actions / commands. The shared uid() counter restarts at 1 on every page load, so its
 *  keys could repeat ones already saved in the form (two actions sharing a key are selected, edited
 *  and deleted together). Time + random keys never collide. */
const freshKey = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
 
// ── Types ─────────────────────────────────────────────────────────────────────

export type CommandType =
  | 'expression' | 'if' | 'elseif' | 'else'
  | 'field' | 'form' | 'value' | 'sql'
  | 'message' | 'var' | 'api' | 'post' | 'plugin' | 'none' | 'import' | 'closePopup' | 'print'

export interface ActionCommand {
  key: string
  type: CommandType
  title: string
  name: string | null
  // expression / if / elseif / else / script
  expression?: string
  // sql
  sql?: string
  // message
  message?: string
  messageType?: 'info' | 'success' | 'warning' | 'error' | 'confirm'
  messagePosition?: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  actionText?: string
  // value (set field value)
  dcname?: string
  fieldname?: string
  fieldrow?: string
  value?: string
  // field visibility
  fields?: FieldActionItem[]
  // form doc state
  readonly?: boolean
  documents?: FormDocItem[]
  // var
  varName?: string
  valueType?: 'value' | 'sql' | 'expression'
  varValue?: string
  // import
  importFileType?: 'excel' | 'csv'
  importSkipHeader?: boolean
  importGroupField?: string
  importFields?: ImportFieldMap[]
  /** Replay each imported grid cell's field events (OnFieldValueChange …). */
  importGridEvents?: boolean
  // api (HTTP call — mirrors the Report API command)
  apiUrl?: string
  apiMethod?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  apiBody?: string
  apiResultVar?: string
  // post (report-style: post a source array → target screen save endpoint)
  postScreen?: string                 // target form name
  postSourceVar?: string              // variable holding the rows array (e.g. an api result)
  postMapFields?: PostMapField[]      // target field ← source column / literal
  postResultVar?: string
  postErrorVar?: string
  postBatchSize?: number
  // plugin (call a server plugin: /api/plugins/{app}/{id}/execute)
  pluginId?: string          // plugin id, e.g. com.webtel.eway
  pluginAction?: string      // action string, e.g. EINVOICE.GENIRN
  pluginParam?: string       // JSON template ({field}/${expr} resolved)
  pluginResultVar?: string   // variable to store the result in
  pluginApp?: string         // optional target app (defaults to current)
  // print (Visual Designer design or FastReport .frx)
  printType?: 'auto' | 'design' | 'report'   // auto: a design with that name, else a .frx
  printName?: string                         // design name / caption, or .frx name; {field} allowed
  printMode?: 'preview' | 'tab' | 'silent'   // preview window · new browser tab · straight to the print dialog
  // nested commands (for if/elseif/else/each)
  commands: ActionCommand[]
}

interface ImportFieldMap {
  id: string | number
  fieldname: string   // DC field name
}

interface PostMapField {
  id: string | number
  lpname: string   // target field name
  lcol: string     // source column (key in source row)
  lvalue: string   // literal / {token} template (used when lcol is empty)
}

interface FieldActionItem {
  dcname: string; fieldname: string
  readonly: boolean; hidden: boolean; color: string; caption: string
}
interface FormDocItem { dcname: string; dcstate: 'none' | 'readonly' | 'hidden' }

const ACTION_EVENTS = [
  // ── Form lifecycle ───────────────────────────────────────────────────────
  { label: 'OnFormInit',              value: 0  },
  { label: 'OnFormOpen',              value: 1  },
  { label: 'OnBeforeDataLoad',        value: 2  },
  { label: 'OnDataLoad',              value: 3  },
  { label: 'OnBeforeSave',            value: 6  },
  { label: 'OnAfterSave',             value: 7  },
  { label: 'OnBeforeDelete',          value: 4  },
  { label: 'OnAfterDelete',           value: 5  },
  { label: 'OnBeforeCancel',          value: 26 },
  { label: 'OnAfterCancel',           value: 27 },
  { label: 'OnFormClose',             value: 8  },
  { label: 'OnParameterChange',       value: 13 },
  // ── Field events ────────────────────────────────────────────────────────
  { label: 'OnFieldInit',             value: 22 },
  { label: 'OnFieldEnter',            value: 9  },
  { label: 'OnFieldUserValueChange',  value: 23 },
  { label: 'OnQRScan',                value: 24 },
  { label: 'OnFieldValueChange',      value: 10 },
  { label: 'OnFieldExit',             value: 11 },
  { label: 'OnFieldAction',           value: 21 },
  { label: 'OnClick',                 value: 12 },
  { label: 'OnOptionAfterLoad',       value: 25 },
  // ── Row events (grid documents) ─────────────────────────────────────────
  { label: 'OnRowAdd',                value: 18 },
  { label: 'OnRowChange',             value: 17 },
  { label: 'OnRowEnter',              value: 14 },
  { label: 'OnRowExit',               value: 15 },
  { label: 'OnRowDelete',             value: 16 },
  { label: 'OnRowMouseEnter',         value: 19 },
  { label: 'OnRowMouseLeave',         value: 20 },
]

const COMMAND_MENU: { label: string; type: CommandType }[] = [
  { label: 'If',        type: 'if'         },
  { label: 'Else If',   type: 'elseif'     },
  { label: 'Else',      type: 'else'       },
  { label: 'Script',    type: 'expression' },
  { label: 'SQL',       type: 'sql'        },
  { label: 'API',       type: 'api'        },
  { label: 'Post',      type: 'post'       },
  { label: 'Plugin',    type: 'plugin'     },
  { label: 'Set Value', type: 'value'      },
  { label: 'Field',     type: 'field'      },
  { label: 'Form',      type: 'form'       },
  { label: 'Message',   type: 'message'    },
  { label: 'Close Popup', type: 'closePopup' },
  { label: 'Print',     type: 'print'      },
  { label: 'Variable',  type: 'var'        },
  { label: 'Import',    type: 'import'     },
]

const BRANCH_TYPES: CommandType[] = ['if', 'elseif', 'else']
const commandColor = (type: CommandType): string => {
  if (type === 'if' || type === 'elseif' || type === 'else') return '#6366f1'
  if (type === 'sql')        return '#0369a1'
  if (type === 'api')        return '#4f46e5'
  if (type === 'post')       return '#9333ea'
  if (type === 'plugin')     return '#0891b2'
  if (type === 'expression') return '#b45309'
  if (type === 'message')    return '#0f766e'
  if (type === 'field')      return '#7c3aed'
  if (type === 'form')       return '#0747bd'
  if (type === 'value')      return '#16a34a'
  if (type === 'var')        return '#ca0c45'
  if (type === 'closePopup') return '#6b7280'
  if (type === 'print')      return '#be185d'
  if (type === 'import')     return '#0e7490'
  return '#6b7280'
}

function makeCommand(type: CommandType): ActionCommand {
  return {
    key: freshKey('cmd'),
    type,
    title: type.toUpperCase(),
    name: type,
    commands: [],
    ...(type === 'message' ? { messageType: 'info', actionText: 'OK' } : {}),
    ...(type === 'var'     ? { valueType: 'value' } : {}),
    ...(type === 'import'  ? { importFileType: 'excel', importSkipHeader: true, importDcname: '', importGroupField: '', importFields: [], importGridEvents: false } : {}),
    ...(type === 'api'     ? { apiMethod: 'GET' as const, apiUrl: '', apiBody: '', apiResultVar: '' } : {}),
    ...(type === 'post'    ? { postScreen: '', postSourceVar: '', postMapFields: [], postResultVar: '', postErrorVar: '', postBatchSize: 10 } : {}),
    ...(type === 'plugin'  ? { pluginId: '', pluginAction: '', pluginParam: '', pluginResultVar: '', pluginApp: '' } : {}),
  }
}

// ── Shared sub-styles ──────────────────────────────────────────────────────────
const inp: React.CSSProperties = {
  width: '100%', padding: '6px 10px', border: '1px solid #d1d5db',
  borderRadius: 6, fontSize: 13, fontFamily: "'Outfit', sans-serif",
  outline: 'none', color: '#111', background: '#fff', boxSizing: 'border-box',
}
const sel: React.CSSProperties = { ...inp, appearance: 'none', cursor: 'pointer', paddingRight: 28 }
const Lbl = ({ children }: { children: React.ReactNode }) => (
  <div style={{ fontSize: 11, fontWeight: 600, color: '#374151', marginBottom: 4,
    textTransform: 'uppercase', letterSpacing: '0.05em' }}>{children}</div>
)

// Small inline toggle used in command editors (avoids dark-mode checkbox override)
const SmallToggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <div onClick={() => onChange(!value)} style={{
    width: 36, height: 20, borderRadius: 10, cursor: 'pointer', position: 'relative',
    transition: 'background .2s', flexShrink: 0,
    background: value ? '#2563eb' : '#d1d5db',
  }}>
    <div style={{
      position: 'absolute', top: 2, left: value ? 17 : 2,
      width: 16, height: 16, borderRadius: '50%',
      background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.25)',
      transition: 'left .2s',
    }} />
  </div>
)

// ── ImportEditor ──────────────────────────────────────────────────────────────
function ImportEditor({ cmd, docs, onChange }: {
  cmd: ActionCommand
  docs: IDocumentData[]
  onChange: (c: ActionCommand) => void
}) {
  const patch = (p: Partial<ActionCommand>) => onChange({ ...cmd, ...p })

  // All fields from ALL documents (header + grid DCs)
  // Hidden fields are offered too: a column can legitimately feed one (a code
  // the sheet carries but the form never shows), so they are listed in their
  // own group rather than left out.
  const withDc = (d: any) => (d.fields ?? []).map((f: any) => ({ ...f, _dc: d.name }))
  const pickable = (f: any) => f.name !== 'recid'

  const availableFields = docs.flatMap(withDc).filter(pickable)

  // Group field: only from header DC (asGrid:false) — groups records
  const headerFields = docs.filter(d => !d.asGrid).flatMap(withDc).filter(pickable)

  /** Options split into Visible / Hidden, each labelled "Caption (name)". */
  const fieldOptions = (list: any[]) => {
    const opt = (f: any) => (
      <option key={`${f._dc}.${f.name}`} value={f.name} style={{ background: '#fff', color: '#111827' }}>
        {(f.caption || f.name)} ({f.name})
      </option>
    )
    const shown  = list.filter(f => !f.hidden)
    const hidden = list.filter(f => f.hidden)
    return (
      <>
        {shown.length > 0 && <optgroup label="Fields" style={{ background: '#fff', color: '#111827' }}>{shown.map(opt)}</optgroup>}
        {hidden.length > 0 && <optgroup label="Hidden fields" style={{ background: '#fff', color: '#111827' }}>{hidden.map(opt)}</optgroup>}
      </>
    )
  }

  const importFields: ImportFieldMap[] = cmd.importFields ?? []

  const updField = (i: number, p: Partial<ImportFieldMap>) => {
    const next = [...importFields]
    next[i] = { ...next[i], ...p }
    patch({ importFields: next })
  }
  /** Insert an empty row at `i` — the list IS the file's column order, so a
   *  column missed in the middle must not mean redoing the ones after it. */
  const insField = (i: number) => {
    const next = [...importFields]
    next.splice(i, 0, { id: uid(), fieldname: '' })
    patch({ importFields: next })
  }
  const moveField = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= importFields.length) return
    const next = [...importFields]
    ;[next[i], next[j]] = [next[j], next[i]]
    patch({ importFields: next })
  }

  const color = '#0e7490'
  const rowStyle: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: '28px 1fr auto',
    alignItems: 'center', gap: 8, padding: '5px 10px',
    borderBottom: '1px solid #f3f4f6',
  }

  return (
    <div>
      {/* File Type + Skip Header + Group Field */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 12 }}>
        <div>
          <Lbl>File Type</Lbl>
          <div style={{ position: 'relative' }}>
            <select value={cmd.importFileType ?? 'excel'} onChange={e => patch({ importFileType: e.target.value as 'excel' | 'csv' })}
              style={{ ...sel }}>
              <option value="excel">Excel</option>
              <option value="csv">CSV</option>
            </select>
            <span style={{ position:'absolute', right:10, top:'50%', transform:'translateY(-50%)', pointerEvents:'none', fontSize:11, color:'#6b7280' }}>▾</span>
          </div>
        </div>
        <div>
          <Lbl>Group Field</Lbl>
          <div style={{ position: 'relative' }}>
            <select value={cmd.importGroupField ?? ''} onChange={e => patch({ importGroupField: e.target.value })}
              style={{ ...sel }}>
              <option value="">-- none --</option>
              {fieldOptions(headerFields)}
            </select>
            <span style={{ position:'absolute', right:10, top:'50%', transform:'translateY(-50%)', pointerEvents:'none', fontSize:11, color:'#6b7280' }}>▾</span>
          </div>
        </div>
      </div>

      {/* Skip Header checkbox — full width row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16,
        padding: '8px 12px', background: '#f0f9ff', borderRadius: 8, border: '1px solid #bae6fd' }}>
        <input
          type="checkbox"
          id="importSkipHeader"
          checked={cmd.importSkipHeader !== false}
          onChange={e => patch({ importSkipHeader: e.target.checked })}
          style={{ width: 14, height: 14, cursor: 'pointer', accentColor: color, flexShrink: 0,
            appearance: 'checkbox', WebkitAppearance: 'checkbox' }}
        />
        <label htmlFor="importSkipHeader" style={{ fontSize: 12, color: '#0c4a6e', cursor: 'pointer',
          fontFamily: "'Outfit',sans-serif", fontWeight: 500 }}>
          First row is header (skip it)
        </label>
        <span style={{ fontSize: 11, color: '#64748b', marginLeft: 4 }}>
          — Uncheck if your Excel has no header row (data starts from row 1)
        </span>
      </div>

      {/* Grid field events — off by default */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 16,
        padding: '8px 12px', background: '#fffbeb', borderRadius: 8, border: '1px solid #fde68a' }}>
        <input
          type="checkbox"
          id="importGridEvents"
          checked={!!cmd.importGridEvents}
          onChange={e => patch({ importGridEvents: e.target.checked })}
          style={{ width: 14, height: 14, cursor: 'pointer', accentColor: color, flexShrink: 0, marginTop: 2,
            appearance: 'checkbox', WebkitAppearance: 'checkbox' }}
        />
        <div>
          <label htmlFor="importGridEvents" style={{ fontSize: 12, color: '#92400e', cursor: 'pointer',
            fontFamily: "'Outfit',sans-serif", fontWeight: 500 }}>
            Run grid field events
          </label>
          <div style={{ fontSize: 11, color: '#a16207', marginTop: 3, lineHeight: 1.6 }}>
            Rows are filled in one go, so no cell fires <b>OnFieldValueChange</b> the way typing does.
            Tick this to replay those events for every imported cell — needed when a grid script
            fills other cells. It runs one pass per cell, so a long sheet takes noticeably longer,
            and a script that adds to a cell rather than setting it may now run twice.
            Header fields fire their events either way.
          </div>
        </div>
      </div>

      {/* Fields — column order in file */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <Lbl>Fields <span style={{ fontSize: 10, fontWeight: 400, color: '#9ca3af', textTransform: 'none' }}>(column order in file)</span></Lbl>
        <button onClick={() => patch({ importFields: [...importFields, { id: uid(), fieldname: '' }] })}
          style={{ padding: '4px 14px', borderRadius: 6, border: `1px dashed ${color}`, background: `${color}10`, color, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit',sans-serif" }}>
          + Add Field
        </button>
      </div>

      {importFields.length === 0
        ? <div style={{ padding: '12px 16px', border: '1px dashed #e5e7eb', borderRadius: 8, color: '#9ca3af', fontSize: 12, textAlign: 'center' }}>
            No fields mapped. Click + Add Field to begin.
          </div>
        : <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
            <div style={{ ...rowStyle, background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#374151' }}>#</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Field</span>
              <span style={{ fontSize: 10, color: '#9ca3af', whiteSpace: 'nowrap', paddingRight: 2 }}>▲▼ move · + insert</span>
            </div>
            {importFields.map((mf, i) => (
              <div key={mf.id} style={{ ...rowStyle, background: i % 2 === 0 ? '#fff' : '#fafafa' }}>
                <span style={{ fontSize: 11, color: '#9ca3af', textAlign: 'center' }}>{i + 1}</span>
                <div style={{ position: 'relative' }}>
                  <select value={mf.fieldname} onChange={e => updField(i, { fieldname: e.target.value })}
                    style={{ ...sel, fontSize: 12, padding: '5px 28px 5px 8px' }}>
                    <option value="">-- field --</option>
                    {fieldOptions(availableFields)}
                  </select>
                  <span style={{ position:'absolute', right:8, top:'50%', transform:'translateY(-50%)', pointerEvents:'none', fontSize:10, color:'#6b7280' }}>▾</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {(() => {
                    const ico: React.CSSProperties = {
                      width: 22, height: 22, borderRadius: 5, border: '1px solid #e5e7eb', background: '#fff',
                      color: '#6b7280', fontSize: 11, lineHeight: 1, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, flexShrink: 0,
                    }
                    const dim = (on: boolean): React.CSSProperties =>
                      on ? ico : { ...ico, color: '#d1d5db', cursor: 'not-allowed' }
                    return (
                      <>
                        <button onClick={() => moveField(i, -1)} disabled={i === 0} title="Move up" style={dim(i > 0)}>▲</button>
                        <button onClick={() => moveField(i, 1)} disabled={i === importFields.length - 1}
                          title="Move down" style={dim(i < importFields.length - 1)}>▼</button>
                        <button onClick={() => insField(i)} title="Insert a column above this one"
                          style={{ ...ico, color, borderColor: `${color}66` }}
                          onMouseEnter={e => { e.currentTarget.style.background = `${color}12` }}
                          onMouseLeave={e => { e.currentTarget.style.background = '#fff' }}>+</button>
                      </>
                    )
                  })()}
                  <button onClick={() => patch({ importFields: importFields.filter((_, fi) => fi !== i) })}
                    title="Remove this column"
                    style={{ width: 22, height: 22, borderRadius: '50%', border: 'none', background: '#ca0c45', color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, flexShrink: 0 }}
                    onMouseEnter={e => e.currentTarget.style.background = '#a00835'}
                    onMouseLeave={e => e.currentTarget.style.background = '#ca0c45'}>−</button>
                </div>
              </div>
            ))}
          </div>
      }
    </div>
  )
}

// ── Command editors ────────────────────────────────────────────────────────────

// ── buildActionTypeDefs ───────────────────────────────────────────────────────
// Generates TypeScript declarations injected into Monaco so the user gets
// full IntelliSense matching the actual FormService runtime scope.
function buildActionTypeDefs(docs: IDocumentData[], form: IFormBase): string {
  const allFields = docs.flatMap(d => d.fields).filter(f => f.name && f.name !== 'recid')
  const uniqueFields = Array.from(new Map(allFields.map(f => [f.name, f])).values())

  const fieldInterface = `
interface CSSFieldStyle {
  color?: string; background?: string; fontWeight?: string
  fontStyle?: string; fontSize?: string; textDecoration?: string
  [key: string]: string | undefined
}
interface CSSOption { value: any; label: string; [key: string]: any }

/** Field proxy — every field name in scope is a CSSField */
interface CSSField {
  /** Current value. For Select/FK fields returns the full option object. */
  value: any
  /** Whether the field is hidden */
  hidden: boolean
  /** Whether the field is read-only */
  readonly: boolean
  /** Alias for readonly (Oracle compat) */
  readOnly: boolean
  /** Row index when accessed inside a grid event */
  rowIndex: number
  /** Field name */
  name: string
  /** Field caption */
  caption: string
  /** Set field value (triggers reactivity) */
  setValue(v: any): void
  /** Get field value */
  getValue(): any
  /** Set available options (Select / lookup fields) */
  setOption(options: CSSOption[]): void
  /** Oracle compat alias for setOption */
  setDataSource(options: CSSOption[]): void
  /** Get current options */
  getOption(): CSSOption[]
  /** Show / hide the field */
  setHidden(hidden: boolean): void
  /** Set read-only state */
  setReadonly(readonly: boolean): void
  /** Change the field label */
  setCaption(caption: string): void
  /** Set a hex/named color on the field label */
  setColor(color: string): void
  /** Apply inline styles */
  setStyle(style: CSSFieldStyle): void
  /** Focus the field */
  focus(): void
  /** Trigger a re-render */
  refresh(): void
  /**
   * Attach arbitrary metadata to the field (not stored in DB).
   * Two overloads:
   *   field.setData({ TDS_Value: rows })
   *   field.setData('TDS_Value', rows)
   */
  setData(keyOrObj: string | Record<string, any>, value?: any): void
  /**
   * Retrieve stored metadata.
   *   field.getData()          → full object
   *   field.getData('TDS_Value') → specific key
   */
  getData(key?: string): any
}`

  const rowInterface = `
interface CSSRow {
  /** Zero-based index of this row */
  index: number
  /** Whether the row is read-only */
  readonly: boolean
  /** Row-level inline styles */
  style: CSSFieldStyle
  getRowValue(fieldName: string): any
  setRowValue(fieldName: string, value: any): void
  setReadonly(readonly: boolean): void
  setStyle(style: CSSFieldStyle): void
  /** Raw data object of this row */
  value: Record<string, any>
  /** The row's own columns are readable by name — dc2.rows[0].amount */
  [fieldName: string]: any
}`

  const dcInterface = `
/** DC proxy — dc1, dc2, dc3 etc. are all CSSDC */
interface CSSDC {
  name: string
  hidden: boolean
  readonly: boolean
  /** Number of rows (grid DCs only) */
  count: number
  /** Raw row data array (grid DCs only) */
  values: Record<string, any>[]
  /** Row proxies array (grid DCs only) */
  rows: CSSRow[]
  /** Get a field proxy by name */
  getField(name: string): CSSField
  /** Get a specific row proxy by zero-based index (grid only) — dc2.getRow(0).setReadonly(true) */
  getRow(index: number): CSSRow
  /** Iterate rows (grid only) */
  eachRow(cb: (row: Record<string, any>, index: number) => void): void
  setHidden(hidden: boolean): void
  setReadonly(readonly: boolean): void
  /**
   * Add a row to a grid DC. Optionally seed with initial values.
   * Returns a Promise — use await when you need the row to be committed.
   *   await dc3.addRow({ partycat: 'Service', tdsper: 20 })
   */
  addRow(row?: Record<string, any>): Promise<void>
  /** Delete a row by index */
  deleteRow(rowIndex: number): void
  /** Remove all rows */
  clear(): void
  /**
   * Set a single cell value (grid only).
   *   dc2.setValue(rowIndex, 'amount', 5000)
   */
  setValue(rowIndex: number, fieldName: string, value: any): void
  /** Set many cells with ONE grid update (each setValue re-renders the grid).
   *   dc2.setValues([[0, 'rate', 1.5], [1, 'rate', 2]])
   *   dc2.setValues([{ rowIndex: 0, field: 'rate', value: 1.5 }]) */
  setValues(list: Array<[number, string, any] | { rowIndex: number; field: string; value: any }>): void
  /** Run many updates and re-render once at the end. */
  batch<T>(fn: () => T): T
  /**
   * Sum a field across all rows.
   *   dc2.sumBy('amount')
   */
  sumBy(fieldName: string): number
  /**
   * Sum a field for rows where another field matches a value.
   *   dc2.sumWhere('typeofsup', 'Service', 'etdsassval')
   */
  sumWhere(matchField: string, matchValue: any, sumField: string): number
  /**
   * Sum with a row predicate.
   *   dc2.sumWhereBy(row => row.linecat === 'Expenses', 'dramount')
   *   dc2.sumWhereBy(row => row.taxper > 0, row => row.amount * row.taxper / 100)
   */
  sumWhereBy(
    match: (row: Record<string, any>, index: number) => boolean,
    valueKey: string | ((row: Record<string, any>, index: number) => number),
  ): number
  /**
   * Sum up to a threshold.
   *   dc2.sumWhereTill(valueKey, whereField, tillValue, maxCount?, maxSum?, reverse?)
   */
  sumWhereTill(valueKey: string, whereField: string, tillValue: any, maxCount?: number, maxSum?: number, reverse?: boolean): number
  /**
   * Advanced multi-filter field extraction.
   * Returns an array of row-scoped field proxies.
   *   dc2.get_Fields('taxdesc', f => f.value === 'GST', 'vaildtax', f => f.value > 0, 'amount')
   */
  get_Fields(baseField: string, ...filterAndMap: any[]): CSSField[]
  /**
   * Simple field extraction with optional filter.
   *   dc2.getFields('amount', row => row.linecat === 'Expenses', 'dramount')
   */
  getFields(fieldName: string, filterFn?: (row: Record<string, any>, idx: number) => boolean, mapField?: string): CSSField[]
  /**
   * Trigger a named dcFillData fill programmatically.
   *   dc2.fillData('fill1')                            // with confirm dialog on refill
   *   dc2.fillData('fill1', false)                     // skip confirm
   *   dc2.fillData('fill1', false, { erpsourceid: 100 }) // skip confirm + extra SQL params
   */
  fillData(fillName: string, confirm?: boolean, params?: Record<string, any>): void
  /**
   * Make this DC the visible tab (tabbed layouts).
   *   dc5.activate()
   */
  activate(): void
  /**
   * Put the cursor in one of this DC's fields.
   *   dc2.focus('barcode')                    // active row
   *   dc2.focus('barcode', 0)                 // first row
   *   dc1.focus('partyledger')                // header DC — rowIndex ignored
   */
  focus(fieldName: string, rowIndex?: number): void
  /** Row data: the row array for a grid DC, the field values for a header DC */
  value: any
  /** Index of the row with the largest value of a field */
  GetMaxIndex(fieldName: string): number
  /** Index of the row with the smallest value of a field */
  GetMinIndex(fieldName: string): number
  /** Largest value of a field across the rows */
  GetMax(fieldName: string): number
  /** Smallest value of a field across the rows */
  GetMin(fieldName: string): number
  /** One row's field value — type 'label' | 'value' | 'raw' for reference fields */
  GetIndexValue(index: number, fieldName: string, type?: 'label' | 'value' | 'raw'): any
  /** Sum of a field across the rows (same as sumBy) */
  GetFieldSum(fieldName: string): number
  /** How many rows have a value in this field */
  GetFieldCount(fieldName: string): number
  /** First row index where the field equals the value, or -1 */
  FindRowIndex(fieldName: string, matchValue: any): number
  /** All the rows' values of a field joined into one string — dc2.GetDelimiter('ledger', 'label', ', ') */
  GetDelimiter(fieldName: string, type?: 'label' | 'value' | 'raw', separator?: string): string
  /** Access a field's values across all rows as an array — dc2.dramount → number[] */
  [fieldName: string]: any
}`

  const formInterface = `
type CSSStatusColor = 'info' | 'success' | 'warning' | 'danger'
interface CSSFormStatus { name: string; caption: string; color?: CSSStatusColor }

interface CSSForm {
  name: string
  caption: string
  readonly: boolean
  /** All current form values */
  values: Record<string, any>
  /** App-level variables (login_company, username, etc.) */
  variables: Record<string, any>
  getField(name: string): CSSField
  getDC(name: ${docs.map(d => `"${d.name}"`).join(' | ') || 'string'}): CSSDC
  setReadonly(v: boolean): void
  setStatus(status: CSSFormStatus): void
  removeStatus(name: string): void
  getValue(name: string): any
  setValue(name: string, value: any): void
  setVariable(name: string, value: any): void
  getVariable(name: string): any
  save(): void
  refresh(): void
  alert(message: string): void
  confirm(message: string): boolean
  navigate(page: string, params?: Record<string, any>): void
  /** Open a report as a new tab (or popup if popUp=true). @example form.openReport('SalesRegister', { fromdate, todate }, true) */
  openReport(name: string, params?: Record<string, any>, popUp?: boolean): void
  /** Open a screen/form as a new tab (or popup if popUp=true). @example form.openScreen('customer', { custid }, true) */
  openScreen(name: string, params?: Record<string, any>, popUp?: boolean): void
}`

  // Per-field declarations
  const fieldDecls = uniqueFields
    .map(f => {
      const gridTag = f.dcname ? ` [${f.dcname}]` : ''
      return `/** ${f.caption || f.name}${gridTag} (${f.fieldType}) */
declare const ${f.name}: CSSField
/** $ prefix alias for ${f.name} */
declare const $${f.name}: CSSField`
    })
    .join('\n')

  // Per-DC declarations
  const dcDecls = docs.map(d =>
    `/** Document: ${d.caption || d.name}${d.asGrid ? ' (grid)' : ' (header)'} */\ndeclare const ${d.name}: CSSDC`
  ).join('\n')

  const gridContextDecls = `
/** Current row data — available in OnRowChange, OnRowAdd, OnRowDelete events */
declare const currentRow: Record<string, any>
/** Current row index — available in grid row events */
declare const rowIndex: number
/** Deleted row data — available in OnRowDelete event */
declare const deletedRow: Record<string, any>`

  const builtins = `
// ── Global utilities (always in scope) ──────────────────────────────────────

/** Run an async SQL query. Returns Promise<any[]>.
 *  @example await runQuery("select * from t where id=:id", { id: myfield.value }) */
declare function runQuery(sql: string, params?: Record<string, any>): Promise<any[]>

/** Show the full-screen "please wait" overlay (call hideLoading() when done).
 *  @example showLoading('Loading rates…') */
declare function showLoading(message?: string): void
/** Hide the overlay shown by showLoading(). */
declare function hideLoading(): void
/** Show the overlay while fn runs, then hide it (even on error).
 *  @example await withLoading('Saving…', async () => { await runQuery(...) }) */
declare function withLoading<T>(message: string | undefined, fn: () => Promise<T> | T): Promise<T>
/** Change the overlay message while it is showing. */
declare function setLoadingText(message: string): void
/** Show a progress bar in the overlay. @example setLoadingProgress(10, 73, 'Rates…') */
declare function setLoadingProgress(done: number, total: number, message?: string): void

/** Open a report as a new tab, or as a popup when popUp=true. Params become the report's load/link params.
 *  @example openReport('SalesRegister', { fromdate: $fromdate.value, todate: $todate.value })
 *  @example openReport('SalesRegister', { fromdate, todate }, true)  // popup */
declare function openReport(name: string, params?: Record<string, any>, popUp?: boolean): void
/** Open a screen/form as a new tab, or as a popup when popUp=true.
 *  @example openScreen('customer', { custid: $custid.value })
 *  @example openScreen('customer', { _recid: id }, true)  // popup, loads that record */
declare function openScreen(name: string, params?: Record<string, any>, popUp?: boolean): void
/** Open a screen as a new tab (alias of openScreen). */
declare function navigate(name: string, params?: Record<string, any>): void

/** HTTP helpers (auth token auto-attached). Relative "/api/..." hits this app's
 *  server; absolute URLs work too. Each returns the parsed body or null on error. */
declare const api: {
  get(url: string, config?: any): Promise<any>
  post(url: string, body?: any, config?: any): Promise<any>
  put(url: string, body?: any, config?: any): Promise<any>
  patch(url: string, body?: any, config?: any): Promise<any>
  del(url: string, config?: any): Promise<any>
  /** Full axios response ({ data, status, headers }); throws on HTTP error. */
  raw(method: string, url: string, body?: any, config?: any): Promise<any>
}
/** One-shot API call → parsed body or null. @example await callApi('POST', '/api/...', { k: v }) */
declare function callApi(method: string, url: string, body?: any): Promise<any>

/** Call a server plugin → parsed result { status, data, message }. The plugin must be
 *  installed (Admin → Plugins). The app argument defaults to the current application.
 *  @example const r = await plugin('com.webtel.eway', 'EINVOICE.GENIRN', { id: recid, gstin, header: 'einv_hdr', details: 'einv_dtl' }) */
declare function plugin(id: string, action: string, param?: any, app?: string): Promise<any>

/** Sum an array of values (use with dc2.fieldName shorthand).
 *  @example total(dc2.dramount) */
declare function total(values: any[] | number): number

/** Generate a random alphanumeric string. @example randomNo(20) */
declare function randomNo(length?: number): string

/** Pad a number/string to given length.  @example padStart(seq, 4, '0') → '0001' */
declare function padStart(num: number | string, length?: number, pad?: string): string

/** Current date as YYYY-MM-DD */
declare function today(): string
/** Current datetime as ISO string */
declare function now(): string
/** Current year */
declare function year(): number
/** Current month (1–12) */
declare function month(): number
/** Uppercase */
declare function upper(s: string): string
/** Lowercase */
declare function lower(s: string): string

/** Add N months to a date → YYYY-MM-DD */
declare function addToMonth(date: string | null | undefined, months: number): string | null
/** Add N days to a date → YYYY-MM-DD */
declare function addToDate(date: string | null | undefined, days: number): string | null
/** Add N years to a date → YYYY-MM-DD */
declare function addToYear(date: string | null | undefined, years: number): string | null
/** Day of month (1–31) */
declare function dayOf(date: string | null | undefined): number | null
/** Month (1–12) */
declare function monthOf(date: string | null | undefined): number | null
/** Full year */
declare function yearOf(date: string | null | undefined): number | null
/** Format date with pattern (YYYY, MM, DD, YYYY-MM-DD …) */
declare function formatDate(date: string | null | undefined, pattern?: string): string | null
/** Days between two dates (date2 − date1) */
declare function dateDiff(date1: string | null | undefined, date2: string | null | undefined): number | null

/** Close the currently open SubGridDialog popup. */
declare function closePopup(): void
/**
 * Print a Visual Designer design (by name or caption) or a FastReport .frx of this form.
 * A design with that name wins; otherwise the .frx. Mode: 'preview' (default) | 'tab' | 'silent'.
 * Old form: print(name, true) = silent.
 */
declare function print(name: string, modeOrSilent?: 'preview' | 'tab' | 'silent' | boolean): void
/** Print a Visual Designer design of this form. */
declare function printDesign(name: string, mode?: 'preview' | 'tab' | 'silent'): void
/** Print a FastReport .frx of this form (bare name, 'App/form/name' or full path). */
declare function printReport(name: string, mode?: 'preview' | 'tab' | 'silent'): void
/** Set form status bar */
declare function setStatus(message: string): void
/** Set form title */
declare function setTitle(title: string): void

/** Whether this is a new (unsaved) record */
declare const isNew: boolean

/** Make a DC the visible tab — same as dc5.activate() */
declare function activateTab(dcName: string): void

/** The application's live theme colours, for row / field styling */
declare const theme: {
  /** The app's main colour — follows the theme picker */
  primary: string
  /** The app's second colour */
  secondary: string
  /** A see-through shade: theme.tint(12) → 12% of the primary */
  tint(pct?: number, color?: string): string
  /** Black or white — whichever stays readable on this background */
  contrast(bg?: string): string
  danger: string
  success: string
  warning: string
  info: string
  muted: string
}

// ── App-level variables ──────────────────────────────────────────────────────
/** Logged-in username */
declare const username: string
/** Company the user is logged into */
declare const login_company: any
/** Branch the user is logged into */
declare const login_branch: any`

  const fieldNameType = uniqueFields.length
    ? `type FieldName = ${uniqueFields.map(f => `"${f.name}"`).join(' | ')}`
    : `type FieldName = string`

  return [
    fieldInterface,
    rowInterface,
    dcInterface,
    formInterface,
    fieldNameType,
    fieldDecls,
    dcDecls,
    gridContextDecls,
    builtins,
    `declare const form: CSSForm`,
    `declare const field: CSSField`,
  ].join('\n\n')
}

// ── API Helpers panel (snippets for the action Script editor) ─────────────────
const actSnippetBtn = (color: string): React.CSSProperties => ({
  padding: '2px 7px', borderRadius: 4, border: `1px solid ${color}40`,
  background: color + '10', color, cursor: 'pointer', fontSize: 10,
  fontWeight: 700, flexShrink: 0, fontFamily: "'Outfit', sans-serif",
})

function ActHelperSection({ title, color, children, defaultOpen = true }: { title: string; color: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div style={{ borderBottom: '1px solid #e5e7eb' }}>
      <div onClick={() => setOpen(v => !v)}
        style={{ padding: '6px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', background: color + '08', userSelect: 'none' }}>
        <span style={{ fontSize: 11, fontWeight: 700, color, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{title}</span>
        <span style={{ fontSize: 9, color, transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', display: 'inline-block', transition: 'transform .15s' }}>▼</span>
      </div>
      {open && <div style={{ paddingBottom: 4 }}>{children}</div>}
    </div>
  )
}

function ActHelperSnippet({ label, code, onInsert }: { label: string; code: string; onInsert: (s: string) => void }) {
  return (
    <div style={{ padding: '5px 10px' }}>
      <button type="button" onClick={() => onInsert(code)}
        style={{ width: '100%', padding: '5px 8px', borderRadius: 5, border: '1px solid #e5e7eb', background: '#fff', cursor: 'pointer', fontSize: 11, color: '#374151', textAlign: 'left', fontFamily: "'JetBrains Mono', monospace" }}
        onMouseEnter={e => { e.currentTarget.style.background = '#f0f4ff'; e.currentTarget.style.borderColor = '#0747bd' }}
        onMouseLeave={e => { e.currentTarget.style.background = '#fff'; e.currentTarget.style.borderColor = '#e5e7eb' }}>
        ▸ {label}
      </button>
    </div>
  )
}

// Row with a name + small action buttons (used for field / grid lists)
function ActNameRow({ name, color, buttons }: { name: string; color: string; buttons: { label: string; code: string; onInsert: (s: string) => void }[] }) {
  return (
    <div style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ flex: 1, fontSize: 11, color: '#374151', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
      {buttons.map(b => (
        <button key={b.label} type="button" onClick={() => b.onInsert(b.code)} style={actSnippetBtn(color)}>{b.label}</button>
      ))}
    </div>
  )
}

function ActionHelperSidebar({ docs, onInsert }: { docs: IDocumentData[]; onInsert: (s: string) => void }) {
  const [open, setOpen] = useState(true)
  const [plugins, setPlugins] = useState<{ id: string; name: string; title?: string; installed?: boolean; actions?: { action: string; label?: string; param?: any }[] }[]>([])

  useEffect(() => {
    getPlugins()
      .then(({ data }: any) => setPlugins((data?.data ?? []).filter((p: any) => p.installed)))
      .catch(() => {})
  }, [])

  const headerFields = Array.from(
    new Map(
      docs.filter(d => !(d as any).asGrid)
        .flatMap(d => d.fields ?? [])
        .filter(f => f.name && f.name !== 'recid')
        .map(f => [f.name, f])
    ).values()
  )
  const gridDocs = docs.filter(d => (d as any).asGrid)
  const dcRef = gridDocs[0]?.name ?? docs[0]?.name ?? 'dc'

  if (!open) return (
    <div style={{ width: 24, flexShrink: 0, borderLeft: '1px solid #e5e7eb', background: '#f3f4f6', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 8 }}>
      <button type="button" onClick={() => setOpen(true)} title="Open API Helpers"
        style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 10, color: '#6b7280', writingMode: 'vertical-rl', textOrientation: 'mixed', transform: 'rotate(180deg)', padding: '4px 2px', fontWeight: 700, letterSpacing: '0.05em' }}>
        ◀ API HELPERS
      </button>
    </div>
  )

  return (
    <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid #e5e7eb', background: '#fafafa', overflowY: 'auto', maxHeight: 320 }}>
      <div style={{ padding: '8px 12px', background: '#f3f4f6', borderBottom: '1px solid #e5e7eb', fontSize: 11, fontWeight: 700, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'sticky', top: 0 }}>
        API Helpers
        <button type="button" onClick={() => setOpen(false)} title="Close helpers"
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, color: '#6b7280', padding: '0 2px', lineHeight: 1 }}>✕</button>
      </div>

      <ActHelperSection title="Data / SQL / API" color="#4f46e5">
        <ActHelperSnippet label="Run Query" code={`const rows = await runQuery(\n  "SELECT col FROM tbl WHERE id=:id",\n  { id: recid }\n)`} onInsert={onInsert} />
        <ActHelperSnippet label="withLoading" code={`await withLoading('Loading…', async () => {\n  const rows = await runQuery("SELECT col FROM tbl WHERE id=:id", { id: recid })\n})`} onInsert={onInsert} />
        <ActHelperSnippet label="show/hideLoading" code={`showLoading('Please wait…')\ntry {\n  // ...\n} finally {\n  hideLoading()\n}`} onInsert={onInsert} />
        <ActHelperSnippet label="dc.setValues (bulk)" code={`dc2.setValues([\n  [0, 'fieldname', value],\n  // [rowIndex, 'field', value], ...\n])`} onInsert={onInsert} />
        <ActHelperSnippet label="Run DDL" code={`await runDDL(\n  \`update tbl set col=:v where id=:id\`,\n  { v: value, id: recid }\n)`} onInsert={onInsert} />
        <ActHelperSnippet label="api.get" code={`const data = await api.get(\`/api/app-users/\${appname}/reports\`)`} onInsert={onInsert} />
        <ActHelperSnippet label="api.post" code={`const res = await api.post('/api/app-users/' + appname + '/query', {\n  sql: 'SELECT col FROM tbl WHERE id=:id',\n  params: { id: recid }\n})`} onInsert={onInsert} />
        <ActHelperSnippet label="api.put / del" code={`await api.put('/api/...', { key: value })\n// await api.del('/api/...')`} onInsert={onInsert} />
        <ActHelperSnippet label="callApi" code={`const out = await callApi('POST', '/api/...', { key: value })`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Plugins" color="#0891b2">
        {plugins.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No installed plugins</div>
          : plugins.map(p => {
            const acts = (p.actions && p.actions.length) ? p.actions : [{ action: 'ACTION', param: {} }]
            return (
              <div key={p.id} style={{ marginBottom: 4 }}>
                <div style={{ padding: '4px 10px 2px', fontSize: 10.5, fontWeight: 700, color: '#0891b2', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {p.title || p.name || p.id}
                </div>
                {acts.map(a => (
                  <ActHelperSnippet key={a.action} label={a.label || a.action}
                    code={`const r = await plugin('${p.id}', '${a.action}', ${JSON.stringify(a.param ?? {}, null, 2)})\nif (!r.status) alert(r.message)`}
                    onInsert={onInsert} />
                ))}
              </div>
            )
          })
        }
      </ActHelperSection>

      <ActHelperSection title="Form / UI" color="#b45309">
        <ActHelperSnippet label="alert" code={`alert('message')`} onInsert={onInsert} />
        <ActHelperSnippet label="confirm" code={`if (confirm('Are you sure?')) {\n  \n}`} onInsert={onInsert} />
        <ActHelperSnippet label="navigate" code={`navigate('pagename')`} onInsert={onInsert} />
        <ActHelperSnippet label="openReport" code={`openReport('ReportName', { fromdate: getValue('fromdate'), todate: getValue('todate') })`} onInsert={onInsert} />
        <ActHelperSnippet label="openReport (popup)" code={`openReport('ReportName', { fromdate: getValue('fromdate'), todate: getValue('todate') }, true)`} onInsert={onInsert} />
        <ActHelperSnippet label="openScreen" code={`openScreen('ScreenName', { id: recid })`} onInsert={onInsert} />
        <ActHelperSnippet label="openScreen (popup)" code={`openScreen('ScreenName', { _recid: recid }, true)`} onInsert={onInsert} />
        <ActHelperSnippet label="getValue" code={`const v = getValue('fieldname')`} onInsert={onInsert} />
        <ActHelperSnippet label="setValue" code={`setValue('fieldname', value)`} onInsert={onInsert} />
        <ActHelperSnippet label="getDC" code={`const dc = getDC('${dcRef}')`} onInsert={onInsert} />
        <ActHelperSnippet label="setStatus" code={`setStatus({ name: 'st1', caption: 'Approved', color: 'success' })`} onInsert={onInsert} />
        <ActHelperSnippet label="removeStatus" code={`removeStatus('st1')`} onInsert={onInsert} />
        <ActHelperSnippet label="save" code={`save()`} onInsert={onInsert} />
        <ActHelperSnippet label="refresh" code={`refresh()`} onInsert={onInsert} />
        <ActHelperSnippet label="setReadonly" code={`setReadonly(true)`} onInsert={onInsert} />
        <ActHelperSnippet label="closePopup" code={`closePopup()`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Print" color="#be185d">
        <ActHelperSnippet label="print (design or .frx)" code={`print('print1')`} onInsert={onInsert} />
        <ActHelperSnippet label="printDesign (preview)" code={`printDesign('Order Entry', 'preview')`} onInsert={onInsert} />
        <ActHelperSnippet label="printDesign (new tab)" code={`printDesign('Order Entry', 'tab')`} onInsert={onInsert} />
        <ActHelperSnippet label="printReport (direct)" code={`printReport('Test_FReport', 'silent')`} onInsert={onInsert} />
        <ActHelperSnippet label="print after save" code={`if (!isNew) {\n  printDesign('Order Entry')\n}`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Variables" color="#0747bd">
        <ActHelperSnippet label="setVariable" code={`setVariable('varname', value)`} onInsert={onInsert} />
        <ActHelperSnippet label="getVariable" code={`const v = getVariable('varname')`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="String / Number" color="#059669">
        <ActHelperSnippet label="upper" code={`upper(s)`} onInsert={onInsert} />
        <ActHelperSnippet label="lower" code={`lower(s)`} onInsert={onInsert} />
        <ActHelperSnippet label="concat" code={`concat(prefix, padStart(seq, 4))`} onInsert={onInsert} />
        <ActHelperSnippet label="padStart" code={`padStart(seq, 4, '0')`} onInsert={onInsert} />
        <ActHelperSnippet label="randomNo" code={`randomNo(15)`} onInsert={onInsert} />
        <ActHelperSnippet label="roundTo" code={`roundTo(value, 2)`} onInsert={onInsert} />
        <ActHelperSnippet label="toNum" code={`toNum(value)`} onInsert={onInsert} />
        <ActHelperSnippet label="total" code={`total(${dcRef}.amount)`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Date" color="#0e7490" defaultOpen={false}>
        <ActHelperSnippet label="today" code={`today()`} onInsert={onInsert} />
        <ActHelperSnippet label="now" code={`now()`} onInsert={onInsert} />
        <ActHelperSnippet label="year" code={`year()`} onInsert={onInsert} />
        <ActHelperSnippet label="month" code={`month()`} onInsert={onInsert} />
        <ActHelperSnippet label="formatDate" code={`formatDate(today(), 'DD/MM/YYYY')`} onInsert={onInsert} />
        <ActHelperSnippet label="addToDate" code={`addToDate(today(), 1)`} onInsert={onInsert} />
        <ActHelperSnippet label="addToMonth" code={`addToMonth(today(), 1)`} onInsert={onInsert} />
        <ActHelperSnippet label="addToYear" code={`addToYear(today(), 1)`} onInsert={onInsert} />
        <ActHelperSnippet label="dayOf" code={`dayOf(today())`} onInsert={onInsert} />
        <ActHelperSnippet label="monthOf" code={`monthOf(today())`} onInsert={onInsert} />
        <ActHelperSnippet label="yearOf" code={`yearOf(today())`} onInsert={onInsert} />
        <ActHelperSnippet label="dateDiff" code={`dateDiff(date1, date2)`} onInsert={onInsert} />
        <ActHelperSnippet label="mmYY" code={`mmYY(today())`} onInsert={onInsert} />
        <ActHelperSnippet label="yyMM" code={`yyMM(today())`} onInsert={onInsert} />
        <ActHelperSnippet label="mmYYYY" code={`mmYYYY(today())`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Field Methods" color="#7c3aed" defaultOpen={false}>
        <ActHelperSnippet label="getValue" code={`field.getValue()`} onInsert={onInsert} />
        <ActHelperSnippet label="setValue" code={`field.setValue(value)`} onInsert={onInsert} />
        <ActHelperSnippet label="getOption" code={`field.getOption()`} onInsert={onInsert} />
        <ActHelperSnippet label="setOption" code={`field.setOption(options)`} onInsert={onInsert} />
        <ActHelperSnippet label="setDataSource" code={`field.setDataSource(options)`} onInsert={onInsert} />
        <ActHelperSnippet label="setHidden" code={`field.setHidden(true)`} onInsert={onInsert} />
        <ActHelperSnippet label="setReadonly" code={`field.setReadonly(true)`} onInsert={onInsert} />
        <ActHelperSnippet label="setCaption" code={`field.setCaption('Label')`} onInsert={onInsert} />
        <ActHelperSnippet label="setColor" code={`field.setColor('#d32f2f')`} onInsert={onInsert} />
        <ActHelperSnippet label="setStyle" code={`field.setStyle({ color: '#d32f2f', fontWeight: 'bold' })`} onInsert={onInsert} />
        <ActHelperSnippet label="focus" code={`field.focus()`} onInsert={onInsert} />
        <ActHelperSnippet label="refresh" code={`field.refresh()`} onInsert={onInsert} />
        <ActHelperSnippet label="setData" code={`field.setData('key', value)`} onInsert={onInsert} />
        <ActHelperSnippet label="getData" code={`field.getData('key')`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="DC Methods" color="#0e7490" defaultOpen={false}>
        <ActHelperSnippet label="getField" code={`${dcRef}.getField('fieldname')`} onInsert={onInsert} />
        <ActHelperSnippet label="getRow" code={`${dcRef}.getRow(0)`} onInsert={onInsert} />
        <ActHelperSnippet label="eachRow" code={`${dcRef}.eachRow((row, i) => {\n  \n})`} onInsert={onInsert} />
        <ActHelperSnippet label="addRow" code={`await ${dcRef}.addRow({  })`} onInsert={onInsert} />
        <ActHelperSnippet label="deleteRow" code={`${dcRef}.deleteRow(0)`} onInsert={onInsert} />
        <ActHelperSnippet label="clear" code={`${dcRef}.clear()`} onInsert={onInsert} />
        <ActHelperSnippet label="setValue" code={`${dcRef}.setValue(0, 'fieldname', value)`} onInsert={onInsert} />
        <ActHelperSnippet label="sumBy" code={`${dcRef}.sumBy('amount')`} onInsert={onInsert} />
        <ActHelperSnippet label="sumWhere" code={`${dcRef}.sumWhere('type', 'Service', 'amount')`} onInsert={onInsert} />
        <ActHelperSnippet label="sumWhereBy" code={`${dcRef}.sumWhereBy('type', v => v > 0, 'amount')`} onInsert={onInsert} />
        <ActHelperSnippet label="sumWhereTill" code={`${dcRef}.sumWhereTill('amount', 'type', tillValue)`} onInsert={onInsert} />
        <ActHelperSnippet label="get_Fields" code={`${dcRef}.get_Fields('taxdesc', f => f.value === 'GST', 'amount')`} onInsert={onInsert} />
        <ActHelperSnippet label="getFields" code={`${dcRef}.getFields('amount', (row, i) => row.linecat === 'Expenses', 'dramount')`} onInsert={onInsert} />
        <ActHelperSnippet label="fillData" code={`${dcRef}.fillData('fill1', false)`} onInsert={onInsert} />
        <ActHelperSnippet label="count" code={`${dcRef}.count`} onInsert={onInsert} />
        <ActHelperSnippet label="values" code={`${dcRef}.values`} onInsert={onInsert} />
        <ActHelperSnippet label="field array" code={`${dcRef}.amount`} onInsert={onInsert} />
      </ActHelperSection>

      <ActHelperSection title="Fields" color="#7c3aed">
        {headerFields.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No header fields</div>
          : headerFields.map(f => (
            <ActNameRow key={f.name} name={f.name} color="#7c3aed" buttons={[
              { label: 'set', code: `${f.name}.setValue(value)`, onInsert },
              { label: 'get', code: `${f.name}.getValue()`,      onInsert },
            ]} />
          ))
        }
      </ActHelperSection>

      <ActHelperSection title="Grid (DC)" color="#0e7490">
        {gridDocs.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No grid documents</div>
          : gridDocs.map(d => (
            <ActNameRow key={d.name} name={d.name} color="#0e7490" buttons={[
              { label: 'addRow',  code: `await ${d.name}.addRow({  })`, onInsert },
              { label: 'eachRow', code: `${d.name}.eachRow((row, i) => {\n  \n})`, onInsert },
            ]} />
          ))
        }
      </ActHelperSection>
    </div>
  )
}

// ── Inline Monaco editor for Script / If / ElseIf / SQL commands ──────────────
function ScriptMonacoEditor({
  cmd, onChange, docs, form,
}: {
  cmd: ActionCommand
  onChange: (c: ActionCommand) => void
  docs: IDocumentData[]
  form: IFormBase
}) {
  const isSQL  = cmd.type === 'sql'
  const label  = cmd.type === 'if' ? 'If Condition'
               : cmd.type === 'elseif' ? 'Else If Condition'
               : isSQL ? 'SQL Statement'
               : 'Script'
  const lang   = isSQL ? 'sql' : 'javascript'
  const value  = isSQL ? (cmd.sql || '') : (cmd.expression || '')

  const editorRef = useRef<any>(null)
  const insertSnippet = useCallback((text: string) => {
    const ed = editorRef.current
    if (ed) {
      const sel = ed.getSelection()
      ed.executeEdits('css-helper-insert', [{
        range: sel, text, forceMoveMarkers: true,
      }])
      ed.focus()
    } else {
      // Fallback — append to the script
      const cur = cmd.expression || ''
      onChange({ ...cmd, expression: cur ? `${cur}\n${text}` : text })
    }
  }, [cmd, onChange])

  // Build type defs once per docs+form combination
  const typeDefs = React.useMemo(
    () => buildActionTypeDefs(docs, form),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docs.map(d => d.name + d.fields.map(f => f.name).join()).join(), form.name]
  )

  return (
    <div>
      <Lbl>{label}</Lbl>
      <div style={{ display: 'flex', border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
        <MonacoEditor
          height="320px"
          language={lang}
          theme="vs"
          value={value}
          onChange={v => {
            if (isSQL) onChange({ ...cmd, sql: v ?? '' })
            else       onChange({ ...cmd, expression: v ?? '' })
          }}
          onMount={(editor, monaco) => {
            editorRef.current = editor
            if (!isSQL) {
              // Register rich CSS action type definitions
              monaco.languages.typescript.javascriptDefaults.addExtraLib(
                typeDefs,
                'css-action-types.d.ts'
              )
              monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
                noLib: false,
                allowNonTsExtensions: true,
                target: monaco.languages.typescript.ScriptTarget.ES2020,
                checkJs: true,
                strict: false,
              })
            }
            editor.focus()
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
            suggestOnTriggerCharacters: true,
            quickSuggestions: { other: true, comments: false, strings: false },
            parameterHints: { enabled: true },
            acceptSuggestionOnEnter: 'on',
          }}
        />
        </div>
        {!isSQL && <ActionHelperSidebar docs={docs} onInsert={insertSnippet} />}
      </div>
    </div>
  )
}

const ExpressionEditor = ({ cmd, onChange, docs, form }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void; docs: IDocumentData[]; form: IFormBase }) => (
  <ScriptMonacoEditor cmd={cmd} onChange={onChange} docs={docs} form={form} />
)
const SQLEditor = ({ cmd, onChange, docs, form }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void; docs: IDocumentData[]; form: IFormBase }) => (
  <ScriptMonacoEditor cmd={cmd} onChange={onChange} docs={docs} form={form} />
)

const MessageEditor = ({ cmd, onChange }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div>
      <Lbl>Message</Lbl>
      <input style={inp} value={cmd.message || ''} placeholder="Message text..."
        onChange={e => onChange({ ...cmd, message: e.target.value })}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
      <div>
        <Lbl>Type</Lbl>
        <div style={{ position: 'relative' }}>
          <select style={sel} value={cmd.messageType || 'info'} onChange={e => onChange({ ...cmd, messageType: e.target.value as any })}>
            {['info','success','warning','error','confirm'].map(t => <option key={t} value={t}>{t}</option>)}
          </select>
          <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
        </div>
      </div>
      <div>
        <Lbl>Position</Lbl>
        <div style={{ position: 'relative' }}>
          <select style={sel} value={cmd.messagePosition || 'top-right'} onChange={e => onChange({ ...cmd, messagePosition: e.target.value as any })}>
            {['top-left','top-center','top-right','bottom-left','bottom-center','bottom-right'].map(p => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
        </div>
      </div>
      <div>
        <Lbl>Button Caption</Lbl>
        <input style={inp} value={cmd.actionText || ''} placeholder="OK"
          onChange={e => onChange({ ...cmd, actionText: e.target.value })}
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
      </div>
    </div>
  </div>
)

const VariableEditor = ({ cmd, onChange }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <div>
        <Lbl>Variable Name</Lbl>
        <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
          value={cmd.varName || cmd.name || ''}
          onChange={e => onChange({ ...cmd, varName: e.target.value, name: e.target.value })}
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
      </div>
      <div>
        <Lbl>Value Type</Lbl>
        <div style={{ position: 'relative' }}>
          <select style={sel} value={cmd.valueType || 'value'} onChange={e => onChange({ ...cmd, valueType: e.target.value as any })}>
            <option value="value">Value</option>
            <option value="sql">SQL</option>
            <option value="expression">Expression</option>
          </select>
          <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
        </div>
      </div>
    </div>
    <div>
      <Lbl>Value / Expression</Lbl>
      <textarea value={cmd.varValue || ''} onChange={e => onChange({ ...cmd, varValue: e.target.value })}
        rows={8}
        style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical', lineHeight: 1.6 }}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
    </div>
  </div>
)

// ── APIEditor — HTTP call command (mirrors the Report API command) ────────────
const APIEditor = ({ cmd, onChange }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
      <div>
        <Lbl>Method</Lbl>
        <div style={{ position: 'relative' }}>
          <select style={sel} value={cmd.apiMethod ?? 'GET'}
            onChange={e => onChange({ ...cmd, apiMethod: e.target.value as any })}>
            {['GET', 'POST', 'PUT', 'DELETE'].map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
        </div>
      </div>
      <div>
        <Lbl>URL</Lbl>
        <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
          value={cmd.apiUrl ?? ''}
          onChange={e => onChange({ ...cmd, apiUrl: e.target.value })}
          placeholder="https://...  or  /api/..."
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
      </div>
    </div>
    <div>
      <Lbl>Body / Params (JSON) — supports {'{field}'} and {'${expr}'} templates</Lbl>
      <textarea value={cmd.apiBody ?? ''} onChange={e => onChange({ ...cmd, apiBody: e.target.value })}
        rows={6}
        style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical', lineHeight: 1.6 }}
        placeholder={'{ "key": value }'}
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
    </div>
    <div>
      <Lbl>Result Variable</Lbl>
      <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
        value={cmd.apiResultVar ?? ''}
        onChange={e => onChange({ ...cmd, apiResultVar: e.target.value })}
        placeholder="apiResult"
        onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
        onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
    </div>
  </div>
)

// ── PluginEditor — call a server plugin (/api/plugins/{app}/{id}/execute) ─────
const PluginEditor = ({ cmd, onChange }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void }) => {
  const mono = "'JetBrains Mono', monospace"
  const focus = (e: any) => e.currentTarget.style.borderColor = '#0747bd'
  const blur  = (e: any) => e.currentTarget.style.borderColor = '#d1d5db'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <Lbl>Plugin ID</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.pluginId ?? ''}
            onChange={e => onChange({ ...cmd, pluginId: e.target.value })}
            placeholder="com.webtel.eway" onFocus={focus} onBlur={blur} />
        </div>
        <div>
          <Lbl>Action</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.pluginAction ?? ''}
            onChange={e => onChange({ ...cmd, pluginAction: e.target.value })}
            placeholder="EINVOICE.GENIRN" onFocus={focus} onBlur={blur} />
        </div>
      </div>
      <div>
        <Lbl>Param (JSON) — supports {'{field}'} and {'${expr}'} templates</Lbl>
        <textarea value={cmd.pluginParam ?? ''} onChange={e => onChange({ ...cmd, pluginParam: e.target.value })}
          rows={6}
          style={{ ...inp, fontFamily: mono, fontSize: 12, resize: 'vertical', lineHeight: 1.6 }}
          placeholder={'{ "id": {recid}, "gstin": "{gstin}", "header": "einv_hdr", "details": "einv_dtl" }'}
          onFocus={focus} onBlur={blur} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <Lbl>Result Variable</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.pluginResultVar ?? ''}
            onChange={e => onChange({ ...cmd, pluginResultVar: e.target.value })}
            placeholder="irnResult" onFocus={focus} onBlur={blur} />
        </div>
        <div>
          <Lbl>App (optional — defaults to current)</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.pluginApp ?? ''}
            onChange={e => onChange({ ...cmd, pluginApp: e.target.value })}
            placeholder="(current app)" onFocus={focus} onBlur={blur} />
        </div>
      </div>
    </div>
  )
}

// ── PostCommandEditor — report-style post: source array → target screen save ──
const PostCommandEditor = ({ cmd, onChange }: { cmd: ActionCommand; onChange: (c: ActionCommand) => void }) => {
  const mapFields: PostMapField[] = cmd.postMapFields ?? []
  const patch = (p: Partial<ActionCommand>) => onChange({ ...cmd, ...p })
  const setRow = (id: string | number, p: Partial<PostMapField>) =>
    patch({ postMapFields: mapFields.map(m => m.id === id ? { ...m, ...p } : m) })
  const mono = "'JetBrains Mono', monospace"
  const sm = { ...inp, fontSize: 12 } as React.CSSProperties
  const xBtn: React.CSSProperties = {
    border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', borderRadius: 6,
    cursor: 'pointer', fontSize: 14, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <Lbl>Target Screen</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.postScreen ?? ''}
            onChange={e => patch({ postScreen: e.target.value })} placeholder="form name (e.g. customer)" />
        </div>
        <div>
          <Lbl>Source Variable (rows array)</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.postSourceVar ?? ''}
            onChange={e => patch({ postSourceVar: e.target.value })} placeholder="apiResult  (empty = current form)" />
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <Lbl>Field Mapping (Target Field ← Source Column / Value)</Lbl>
          <button type="button" onClick={() => patch({ postMapFields: [...mapFields, { id: uid(), lpname: '', lcol: '', lvalue: '' }] })}
            style={{ border: '1px solid #d1d5db', background: '#fff', color: '#0747bd', borderRadius: 6, padding: '3px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
            + Map
          </button>
        </div>
        {mapFields.length === 0
          ? <div style={{ padding: '6px 10px', fontSize: 11, color: '#9ca3af', fontStyle: 'italic' }}>No mappings yet</div>
          : mapFields.map(m => (
            <div key={m.id} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 30px', gap: 8, marginBottom: 6 }}>
              <input style={{ ...sm, fontFamily: mono }} value={m.lpname} onChange={e => setRow(m.id, { lpname: e.target.value })} placeholder="target field" />
              <input style={{ ...sm, fontFamily: mono }} value={m.lcol}   onChange={e => setRow(m.id, { lcol: e.target.value })}   placeholder="source column" />
              <input style={{ ...sm, fontFamily: mono }} value={m.lvalue} onChange={e => setRow(m.id, { lvalue: e.target.value })} placeholder="value / {token}" />
              <button type="button" onClick={() => patch({ postMapFields: mapFields.filter(x => x.id !== m.id) })} style={xBtn}>×</button>
            </div>
          ))
        }
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
        <div>
          <Lbl>Result Variable</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.postResultVar ?? ''} onChange={e => patch({ postResultVar: e.target.value })} placeholder="postResult" />
        </div>
        <div>
          <Lbl>Error Variable</Lbl>
          <input style={{ ...inp, fontFamily: mono, fontSize: 12 }} value={cmd.postErrorVar ?? ''} onChange={e => patch({ postErrorVar: e.target.value })} placeholder="postError" />
        </div>
        <div>
          <Lbl>Batch Size</Lbl>
          <input type="number" min={1} style={inp} value={cmd.postBatchSize ?? 10} onChange={e => patch({ postBatchSize: Number(e.target.value) || 10 })} />
        </div>
      </div>
    </div>
  )
}

const ValueEditor = ({ cmd, docs, onChange }: {
  cmd: ActionCommand; docs: IDocumentData[]; onChange: (c: ActionCommand) => void
}) => {
  const dc = docs.find(d => d.name === cmd.dcname)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
        <div>
          <Lbl>Document</Lbl>
          <div style={{ position: 'relative' }}>
            <select style={sel} value={cmd.dcname || ''} onChange={e => onChange({ ...cmd, dcname: e.target.value, fieldname: '' })}>
              <option value="">— Select —</option>
              {docs.map(d => <option key={d.name} value={d.name}>{d.caption || d.name}</option>)}
            </select>
            <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
          </div>
        </div>
        <div>
          <Lbl>Field</Lbl>
          <div style={{ position: 'relative' }}>
            <select style={sel} value={cmd.fieldname || ''} onChange={e => onChange({ ...cmd, fieldname: e.target.value })}>
              <option value="">— Select —</option>
              {(dc?.fields || []).filter(f => f.name !== 'recid').map(f => (
                <option key={f.name} value={f.name}>{f.caption || f.name}</option>
              ))}
            </select>
            <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
          </div>
        </div>
        <div>
          <Lbl>Row (grid only)</Lbl>
          <input style={inp} value={cmd.fieldrow || ''}
            placeholder="row index / expression"
            onChange={e => onChange({ ...cmd, fieldrow: e.target.value })}
            disabled={!dc?.asGrid}
            onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
            onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
        </div>
      </div>
      <div>
        <Lbl>Value Expression</Lbl>
        <textarea value={cmd.value || ''} onChange={e => onChange({ ...cmd, value: e.target.value })}
          rows={8}
          style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12, resize: 'vertical', lineHeight: 1.6 }}
          onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
          onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
      </div>
    </div>
  )
}

const FieldEditor = ({ cmd, docs, onChange }: {
  cmd: ActionCommand; docs: IDocumentData[]; onChange: (c: ActionCommand) => void
}) => {
  const items: FieldActionItem[] = cmd.fields || []
  const setItems = (fields: FieldActionItem[]) => onChange({ ...cmd, fields })
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <button onClick={() => setItems([...items, { dcname: '', fieldname: '', readonly: false, hidden: false, color: '', caption: '' }])}
          style={{ padding: '5px 14px', borderRadius: 6, border: 'none', background: '#374151', color: '#fff', fontSize: 12, cursor: 'pointer' }}>
          + Add Field
        </button>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
            {['Document','Field','Caption','R','H','Color',''].map(h => (
              <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => {
            const dc = docs.find(d => d.name === item.dcname)
            return (
              <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
                <td style={{ padding: '4px 6px' }}>
                  <div style={{ position: 'relative' }}>
                    <select style={{ ...sel, fontSize: 12 }} value={item.dcname}
                      onChange={e => { const n = [...items]; n[i] = { ...n[i], dcname: e.target.value, fieldname: '' }; setItems(n) }}>
                      <option value="">—</option>
                      {docs.map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
                    </select>
                    <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                  </div>
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <div style={{ position: 'relative' }}>
                    <select style={{ ...sel, fontSize: 12 }} value={item.fieldname}
                      onChange={e => {
                        const fld = dc?.fields.find(f => f.name === e.target.value)
                        const n = [...items]; n[i] = { ...n[i], fieldname: e.target.value, caption: fld?.caption || '', readonly: fld?.readonly || false, hidden: fld?.hidden || false }
                        setItems(n)
                      }}>
                      <option value="">—</option>
                      {(dc?.fields || []).filter(f => f.name !== 'recid').map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                    </select>
                    <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                  </div>
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <input style={{ ...inp, fontSize: 12 }} value={item.caption}
                    onChange={e => { const n = [...items]; n[i] = { ...n[i], caption: e.target.value }; setItems(n) }} />
                </td>
                <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                  <SmallToggle value={item.readonly}
                    onChange={v => { const n = [...items]; n[i] = { ...n[i], readonly: v }; setItems(n) }} />
                </td>
                <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                  <SmallToggle value={item.hidden}
                    onChange={v => { const n = [...items]; n[i] = { ...n[i], hidden: v }; setItems(n) }} />
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <input type="color" value={item.color || '#000000'}
                    onChange={e => { const n = [...items]; n[i] = { ...n[i], color: e.target.value }; setItems(n) }}
                    style={{ width: 36, height: 28, border: '1px solid #e5e7eb', borderRadius: 4, padding: 2, cursor: 'pointer' }} />
                </td>
                <td style={{ padding: '4px 6px' }}>
                  <button onClick={() => setItems(items.filter((_, j) => j !== i))}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontSize: 14 }}>✕</button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const FormDocEditor = ({ cmd, docs, onChange }: {
  cmd: ActionCommand; docs: IDocumentData[]; onChange: (c: ActionCommand) => void
}) => {
  const items: FormDocItem[] = cmd.documents || []
  const setItems = (documents: FormDocItem[]) => onChange({ ...cmd, documents })
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SmallToggle value={!!cmd.readonly} onChange={v => onChange({ ...cmd, readonly: v })} />
          <span style={{ fontSize: 13, color: '#374151' }}>Read Only Form</span>
        </div>
        <button onClick={() => setItems([...items, { dcname: '', dcstate: 'none' }])}
          style={{ padding: '5px 14px', borderRadius: 6, border: 'none', background: '#374151', color: '#fff', fontSize: 12, cursor: 'pointer', marginLeft: 'auto' }}>
          + Add Document
        </button>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ background: '#f3f4f6', borderBottom: '1px solid #e5e7eb' }}>
            {['Document','State',''].map(h => <th key={h} style={{ padding: '6px 10px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
              <td style={{ padding: '4px 8px' }}>
                <div style={{ position: 'relative' }}>
                  <select style={{ ...sel, fontSize: 12 }} value={item.dcname}
                    onChange={e => { const n = [...items]; n[i] = { ...n[i], dcname: e.target.value }; setItems(n) }}>
                    <option value="">— Select —</option>
                    {docs.map(d => <option key={d.name} value={d.name}>{d.caption || d.name}</option>)}
                  </select>
                  <span style={{ position:'absolute',right:4,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:8,color:'#9ca3af' }}>▼</span>
                </div>
              </td>
              <td style={{ padding: '4px 8px' }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  {(['none','readonly','hidden'] as const).map(s => {
                    const active = item.dcstate === s
                    return (
                      <button key={s}
                        onClick={() => { const n = [...items]; n[i] = { ...n[i], dcstate: s }; setItems(n) }}
                        style={{
                          padding: '4px 10px', borderRadius: 5, fontSize: 11, fontWeight: active ? 600 : 400,
                          cursor: 'pointer', border: `1px solid ${active ? '#0747bd' : '#d1d5db'}`,
                          background: active ? '#eff6ff' : '#fff',
                          color: active ? '#0747bd' : '#6b7280',
                          fontFamily: "'Outfit', sans-serif",
                        }}>
                        {s === 'none' ? 'Normal' : s === 'readonly' ? 'Read Only' : 'Hidden'}
                      </button>
                    )
                  })}
                </div>
              </td>
              <td style={{ padding: '4px 8px' }}>
                <button onClick={() => setItems(items.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontSize: 14 }}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Command Tree ───────────────────────────────────────────────────────────────

function CommandNode({ cmd, depth, selectedKey, onSelect, onDelete, onAddChild }: {
  cmd: ActionCommand; depth: number; selectedKey: string | null
  onSelect: (c: ActionCommand) => void
  onDelete: (key: string) => void
  onAddChild: (parentKey: string, type: CommandType) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const isBranch = BRANCH_TYPES.includes(cmd.type)
  const isSelected = selectedKey === cmd.key
  return (
    <div>
      <div
        onClick={() => onSelect(cmd)}
        style={{
          display: 'flex', alignItems: 'center', gap: 6,
          paddingLeft: depth * 16 + 8, paddingRight: 8, paddingTop: 6, paddingBottom: 6,
          cursor: 'pointer',
          background: isSelected ? 'rgba(7,71,189,.08)' : 'transparent',
          borderLeft: isSelected ? '3px solid #0747bd' : '3px solid transparent',
          borderBottom: '1px solid #f3f4f6',
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: commandColor(cmd.type), flexShrink: 0 }} />
        <span style={{ fontSize: 11, fontWeight: 600, color: commandColor(cmd.type), minWidth: 50,
          fontFamily: "'JetBrains Mono', monospace", textTransform: 'uppercase' }}>{cmd.type}</span>
        <span style={{ fontSize: 12, color: '#374151', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {cmd.name || cmd.title}
        </span>
        {isBranch && (
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button
              onClick={e => { e.stopPropagation(); setMenuOpen(o => !o) }}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: 14, padding: '0 2px' }}>
              +
            </button>
            {menuOpen && (
              <div onClick={e => e.stopPropagation()}
                style={{ position: 'absolute', right: 0, top: '100%', zIndex: 300, background: '#fff',
                  border: '1px solid #e5e7eb', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)',
                  minWidth: 130, padding: '4px 0', animation: 'grpIn .12s ease' }}>
                {COMMAND_MENU.map(m => (
                  <button key={m.type} onClick={() => { onAddChild(cmd.key, m.type); setMenuOpen(false) }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 14px',
                      background: 'none', border: 'none', fontSize: 12, color: commandColor(m.type),
                      cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
                    onMouseLeave={e => e.currentTarget.style.background = 'none'}>
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          onClick={e => { e.stopPropagation(); onDelete(cmd.key) }}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#d1d5db', fontSize: 12, padding: '0 2px', flexShrink: 0 }}
          onMouseEnter={e => e.currentTarget.style.color = '#ca0c45'}
          onMouseLeave={e => e.currentTarget.style.color = '#d1d5db'}>
          ✕
        </button>
      </div>
      {isBranch && cmd.commands.map(child => (
        <CommandNode key={child.key} cmd={child} depth={depth + 1}
          selectedKey={selectedKey} onSelect={onSelect} onDelete={onDelete} onAddChild={onAddChild} />
      ))}
    </div>
  )
}

// ── Command editor dispatcher ──────────────────────────────────────────────────

function CommandEditor({ cmd, docs, form, onChange }: {
  cmd: ActionCommand | null; docs: IDocumentData[]; form: IFormBase; onChange: (c: ActionCommand) => void
}) {
  if (!cmd) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#d1d5db' }}>
        <div style={{ fontSize: 28 }}>◈</div>
        <div style={{ fontSize: 13 }}>Select a command to edit</div>
      </div>
    )
  }
  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 20 }}>
      <div style={{ fontWeight: 700, fontSize: 14, color: commandColor(cmd.type),
        marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: commandColor(cmd.type), display: 'inline-block' }} />
        {cmd.type.toUpperCase()} command
      </div>
      {(cmd.type === 'if' || cmd.type === 'elseif' || cmd.type === 'expression') && (
        <ExpressionEditor cmd={cmd} onChange={onChange} docs={docs} form={form} />
      )}
      {cmd.type === 'sql'     && <SQLEditor     cmd={cmd} onChange={onChange} docs={docs} form={form} />}
      {cmd.type === 'api'     && <APIEditor     cmd={cmd} onChange={onChange} />}
      {cmd.type === 'post'    && <PostCommandEditor cmd={cmd} onChange={onChange} />}
      {cmd.type === 'plugin'  && <PluginEditor   cmd={cmd} onChange={onChange} />}
      {cmd.type === 'message' && <MessageEditor cmd={cmd} onChange={onChange} />}
      {cmd.type === 'var'     && <VariableEditor cmd={cmd} onChange={onChange} />}
      {cmd.type === 'value'   && <ValueEditor   cmd={cmd} docs={docs} onChange={onChange} />}
      {cmd.type === 'field'   && <FieldEditor   cmd={cmd} docs={docs} onChange={onChange} />}
      {cmd.type === 'print'   && <PrintCommandEditor cmd={cmd} form={form} onChange={onChange} />}
      {cmd.type === 'closePopup' && (
        <div style={{ padding: '8px 12px', fontSize: 12, color: '#6b7280', background: '#f9fafb', borderRadius: 6, border: '1px solid #e5e7eb' }}>
          Closes the currently open popup dialog. No configuration required.
        </div>
      )}
      {cmd.type === 'form'    && <FormDocEditor cmd={cmd} docs={docs} onChange={onChange} />}
      {cmd.type === 'import'  && <ImportEditor  cmd={cmd} docs={docs} onChange={onChange} />}
      {(cmd.type === 'else') && (
        <div style={{ fontSize: 13, color: '#6b7280', fontStyle: 'italic' }}>
          ELSE — no configuration required. Add child commands using the + button in the tree.
        </div>
      )}
    </div>
  )
}

// ── Main ActionPanel ───────────────────────────────────────────────────────────

interface Props {
  form: IFormBase
  onFormChange: (f: IFormBase) => void
  docs: IDocumentData[]
}

export default function ActionPanel({ form, onFormChange, docs }: Props) {
  const actions: IFormAction[] = (form.action || []) as IFormAction[]
  const setActions = (next: IFormAction[]) => onFormChange({ ...form, action: next as any })

  // Drag-and-drop reordering of the actions list (persists order in form.action).
  const reorderActions = (fromKey: string | null | undefined, toKey: string | null | undefined) => {
    if (!fromKey || !toKey || fromKey === toKey) return
    const from = actions.findIndex(a => a.key === fromKey)
    const to   = actions.findIndex(a => a.key === toKey)
    if (from < 0 || to < 0) return
    const next = [...actions]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setActions(next)
  }

  const [selectedActionKey, setSelectedActionKey] = useState<string | null>(null)
  const [selectedCmdKey,    setSelectedCmdKey]    = useState<string | null>(null)
  const [dragKey,           setDragKey]           = useState<string | null>(null)

  const selectedAction = actions.find(a => a.key === selectedActionKey) ?? null
  const cmds: ActionCommand[] = (selectedAction?.commands as ActionCommand[]) || []

  // ── helpers ────────────────────────────────────────────────────────────────
  const patchAction = (patch: Partial<IFormAction>) => {
    if (!selectedAction) return
    setActions(actions.map(a => a.key === selectedActionKey ? { ...a, ...patch } as IFormAction : a))
  }

  const setCmds = (next: ActionCommand[]) => patchAction({ commands: next as any })

  /** Duplicate an action with all its commands — nested ones too (If / ElseIf / Else / Each) — giving
   *  every command a fresh key; unique name (…_copy, …_copy2), caption "(Copy)"; inserted below the
   *  original and selected. */
  const copyAction = (src: IFormAction) => {
    const clone: IFormAction = JSON.parse(JSON.stringify(src))
    const rekey = (list: any[]): any[] => (list ?? []).map(c => ({ ...c, key: freshKey('cmd'), commands: rekey(c.commands ?? []) }))
    const taken = new Set(actions.map(a => String(a.name ?? '').toLowerCase()))
    const base = src.name || 'action'
    let name = `${base}_copy`
    for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base}_copy${k}`
    clone.key = freshKey('act')
    clone.name = name
    clone.caption = src.caption ? `${src.caption} (Copy)` : name
    clone.commands = rekey(clone.commands as any[])
    const i = actions.findIndex(a => a.key === src.key)
    setActions([...actions.slice(0, i + 1), clone, ...actions.slice(i + 1)])
    setSelectedActionKey(clone.key); setSelectedCmdKey(null)
  }

  // find + replace a command anywhere in the tree
  const replaceCmd = useCallback((key: string, next: ActionCommand, list: ActionCommand[]): ActionCommand[] =>
    list.map(c => c.key === key ? next : { ...c, commands: replaceCmd(key, next, c.commands) })
  , [])

  const deleteCmd = useCallback((key: string, list: ActionCommand[]): ActionCommand[] =>
    list.filter(c => c.key !== key).map(c => ({ ...c, commands: deleteCmd(key, c.commands) }))
  , [])

  const addChildCmd = useCallback((parentKey: string, type: CommandType, list: ActionCommand[]): ActionCommand[] =>
    list.map(c => c.key === parentKey
      ? { ...c, commands: [...c.commands, makeCommand(type)] }
      : { ...c, commands: addChildCmd(parentKey, type, c.commands) })
  , [])

  const selectedCmd: ActionCommand | null = (() => {
    const find = (key: string, list: ActionCommand[]): ActionCommand | null => {
      for (const c of list) {
        if (c.key === key) return c
        const r = find(key, c.commands)
        if (r) return r
      }
      return null
    }
    return selectedCmdKey ? find(selectedCmdKey, cmds) : null
  })()

  const isFieldEvent = (ev: number) => [9, 10, 11, 21, 22, 23, 24, 25].includes(ev) // 25 = OnOptionAfterLoad
  const isRowEvent   = (ev: number) => [14, 15, 16, 17, 18, 19, 20].includes(ev)
  const isQREvent    = (ev: number) => ev === 24

  return (
    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

      {/* ── Action list sidebar ── */}
      <div style={{ width: 220, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '10px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f9fafb' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Actions</span>
          <button
            onClick={() => {
              const a: IFormAction = { key: freshKey('act'), name: 'newAction', caption: 'New Action', type: 'none', event: 0, targetField: null, commands: [] }
              setActions([...actions, a])
              setSelectedActionKey(a.key)
              setSelectedCmdKey(null)
            }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1 }}>+</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {actions.length === 0 && (
            <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic' }}>
              No actions — click + to add
            </div>
          )}
          {actions.map(a => (
            <div key={a.key}
              draggable
              onDragStart={e => { setDragKey(a.key); e.dataTransfer.effectAllowed = 'move' }}
              onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
              onDrop={e => { e.preventDefault(); if (dragKey && dragKey !== a.key) reorderActions(dragKey, a.key); setDragKey(null) }}
              onDragEnd={() => setDragKey(null)}
              onClick={() => { setSelectedActionKey(a.key); setSelectedCmdKey(null) }}
              style={{
                padding: '8px 12px', cursor: 'grab', fontSize: 13,
                background: selectedActionKey === a.key ? 'rgba(7,71,189,.06)' : '#fff',
                borderLeft: selectedActionKey === a.key ? '3px solid #0747bd' : '3px solid transparent',
                borderBottom: '1px solid #f3f4f6',
                opacity: dragKey === a.key ? 0.4 : 1,
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              }}
            >
              <div style={{ overflow: 'hidden', flex: 1, minWidth: 0 }}>
                {/* name · caption */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2, minWidth: 0 }}>
                  <span title={a.name ?? ''} style={{ fontWeight: 700, fontSize: 11, color: '#0747bd',
                    fontFamily: "'JetBrains Mono', monospace", flexShrink: 1, minWidth: 0,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                  {a.caption && a.caption !== a.name && <>
                    <span style={{ fontSize: 10, color: '#d1d5db' }}>·</span>
                    <span title={a.caption} style={{ fontSize: 11, color: '#374151', minWidth: 0, flexShrink: 2,
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.caption}</span>
                  </>}
                </div>
                {/* event name */}
                <div style={{ fontSize: 10, color: '#0f766e', fontFamily: "'JetBrains Mono', monospace",
                  fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {ACTION_EVENTS.find(e => e.value === a.event)?.label ?? `event(${a.event})`}
                  {a.targetField ? (
                    <span style={{ color: '#9ca3af', fontWeight: 400 }}> · {a.targetField}</span>
                  ) : null}
                </div>
              </div>
              {/* copy / delete — a fixed group that never shrinks or overlaps the text */}
              <span style={{ display: 'flex', gap: 2, flexShrink: 0, marginLeft: 6 }}>
                {([['⧉', 'Copy action', '#0747bd', 'rgba(7,71,189,.08)', () => copyAction(a)],
                   ['✕', 'Delete action', '#ca0c45', 'rgba(202,12,69,.08)', () => { setActions(actions.filter(x => x.key !== a.key)); if (selectedActionKey === a.key) { setSelectedActionKey(null); setSelectedCmdKey(null) } }]] as const).map(([icon, title, hc, hb, fn]) => (
                  <button key={title} title={title} aria-label={title} onClick={e => { e.stopPropagation(); fn() }}
                    style={{ width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                      background: 'none', border: 'none', borderRadius: 5, cursor: 'pointer', color: '#c4c9d1', fontSize: 13, lineHeight: 1 }}
                    onMouseEnter={e => { e.currentTarget.style.color = hc; e.currentTarget.style.background = hb }}
                    onMouseLeave={e => { e.currentTarget.style.color = '#c4c9d1'; e.currentTarget.style.background = 'none' }}>{icon}</button>
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Action header + body ── */}
      {!selectedAction ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8, color: '#d1d5db' }}>
          <div style={{ fontSize: 28 }}>⊙</div>
          <div style={{ fontSize: 13 }}>Select or create an action</div>
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

          {/* Action header row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 12, padding: '12px 16px', borderBottom: '1px solid #e5e7eb', background: '#fafafa', flexShrink: 0 }}>
            <div>
              <Lbl>Name</Lbl>
              <input style={{ ...inp, fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}
                value={selectedAction.name || ''}
                onChange={e => patchAction({ name: e.target.value })}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </div>
            <div>
              <Lbl>Caption</Lbl>
              <input style={inp} value={selectedAction.caption || ''}
                onChange={e => patchAction({ caption: e.target.value })}
                onFocus={e => e.currentTarget.style.borderColor = '#0747bd'}
                onBlur={e => e.currentTarget.style.borderColor = '#d1d5db'} />
            </div>
            <div>
              <Lbl>Event</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={sel} value={selectedAction.event ?? 0}
                  onChange={e => patchAction({ event: parseInt(e.target.value) as any, targetField: null })}>
                  {ACTION_EVENTS.map(ev => <option key={ev.value} value={ev.value}>{ev.label}</option>)}
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
            </div>
            <div>
              <Lbl>{isRowEvent(selectedAction.event as number) ? 'Document (Grid)' : 'Target Field'}</Lbl>
              <div style={{ position: 'relative' }}>
                <select style={{ ...sel, opacity: (isFieldEvent(selectedAction.event as number) || isRowEvent(selectedAction.event as number)) ? 1 : 0.4 }}
                  value={selectedAction.targetField || ''}
                  disabled={!isFieldEvent(selectedAction.event as number) && !isRowEvent(selectedAction.event as number)}
                  onChange={e => patchAction({ targetField: e.target.value })}>
                  <option value="">— Any —</option>
                  {isRowEvent(selectedAction.event as number)
                    ? docs.filter(d => d.asGrid).map(d => <option key={d.name} value={d.name}>{d.name}</option>)
                    : isQREvent(selectedAction.event as number)
                      ? docs.flatMap(d => d.fields).filter(f => f.isQRReader).map(f => <option key={f.name} value={f.name}>{f.name} {f.caption ? `(${f.caption})` : ''}</option>)
                      : selectedAction.event === 25
                        ? docs.flatMap(d => d.fields).filter(f => f.modeOfEntry === 'Select' || f.modeOfEntry === 'MutiSelect').map(f => <option key={f.name} value={f.name}>{f.name} {f.caption ? `(${f.caption})` : ''}</option>)
                        : docs.flatMap(d => d.fields).map(f => <option key={f.name} value={f.name}>{f.name} {f.caption ? `(${f.caption})` : ''}</option>)
                  }
                </select>
                <span style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',pointerEvents:'none',fontSize:9,color:'#9ca3af' }}>▼</span>
              </div>
            </div>
          </div>

          {/* Loading overlay option — css-app shows "please wait" while this action runs */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', borderBottom: '1px solid #e5e7eb', background: '#fafafa', flexShrink: 0 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#374151', cursor: 'pointer', whiteSpace: 'nowrap' }}
              title="css-app shows a full-screen 'please wait' overlay while this action runs (useful for slow queries / fills)">
              <input type="checkbox" checked={!!selectedAction.showLoading}
                onChange={e => patchAction({ showLoading: e.target.checked })} />
              Show loading while running
            </label>
            <input style={{ ...inp, flex: 1, maxWidth: 420, opacity: selectedAction.showLoading ? 1 : 0.5 }}
              disabled={!selectedAction.showLoading}
              placeholder={`Loading message (default: ${selectedAction.caption || selectedAction.name || 'Please wait'}…)`}
              value={selectedAction.loadingText || ''}
              onChange={e => patchAction({ loadingText: e.target.value })} />
            <span style={{ fontSize: 11, color: '#9ca3af' }}>
              In scripts: showLoading('…') · hideLoading() · await withLoading('…', async () =&gt; …) · setLoadingProgress(done, total)
            </span>
          </div>

          {/* Command area: tree left + editor right */}
          <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

            {/* Command tree */}
            <div style={{ width: 260, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div style={{ padding: '8px 12px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f9fafb' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: '#374151' }}>Commands</span>
                {/* add root command dropdown */}
                <AddCommandDropdown onAdd={type => {
                  setCmds([...cmds, makeCommand(type)])
                  setSelectedCmdKey(null)
                }} />
              </div>
              <div style={{ flex: 1, overflowY: 'auto' }}>
                {cmds.length === 0 && (
                  <div style={{ padding: 16, fontSize: 12, color: '#9ca3af', textAlign: 'center', fontStyle: 'italic' }}>
                    No commands — click + to add
                  </div>
                )}
                {cmds.map(c => (
                  <CommandNode key={c.key} cmd={c} depth={0}
                    selectedKey={selectedCmdKey}
                    onSelect={c => setSelectedCmdKey(c.key)}
                    onDelete={key => { setCmds(deleteCmd(key, cmds)); if (selectedCmdKey === key) setSelectedCmdKey(null) }}
                    onAddChild={(parentKey, type) => setCmds(addChildCmd(parentKey, type, cmds))}
                  />
                ))}
              </div>
            </div>

            {/* Command editor */}
            <CommandEditor
              cmd={selectedCmd}
              docs={docs}
              form={form}
              onChange={updated => {
                if (!selectedCmdKey) return
                setCmds(replaceCmd(selectedCmdKey, updated, cmds))
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

// ── Add root command dropdown ──────────────────────────────────────────────────
function AddCommandDropdown({ onAdd }: { onAdd: (t: CommandType) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0747bd', fontSize: 18, lineHeight: 1 }}>+</button>
      {open && (
        <div onClick={e => e.stopPropagation()}
          style={{ position: 'absolute', right: 0, top: '100%', zIndex: 300, background: '#fff',
            border: '1px solid #e5e7eb', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)',
            minWidth: 130, padding: '4px 0' }}>
          {COMMAND_MENU.map(m => (
            <button key={m.type} onClick={() => { onAdd(m.type); setOpen(false) }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 14px',
                background: 'none', border: 'none', fontSize: 12, color: commandColor(m.type),
                cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
              onMouseEnter={e => e.currentTarget.style.background = '#f3f4f6'}
              onMouseLeave={e => e.currentTarget.style.background = 'none'}>
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Print command editor ────────────────────────────────────────────────────
function PrintCommandEditor({ cmd, form, onChange }: { cmd: ActionCommand; form: IFormBase; onChange: (c: ActionCommand) => void }) {
  const app = useAuthStore(st => st.app) || ''
  const formName = String((form as any)?.name ?? '').trim()
  const designs: any[] = ((form as any)?.printDesigns ?? []) as any[]
  const [reports, setReports] = useState<string[]>([])
  const [loadErr, setLoadErr] = useState('')
  const type = cmd.printType ?? 'auto'
  const mode = cmd.printMode ?? 'preview'
  const set = (p: Partial<ActionCommand>) => onChange({ ...cmd, ...p, title: p.printName !== undefined || p.printType !== undefined ? `PRINT ${p.printName ?? cmd.printName ?? ''}`.trim() : cmd.title })
  useEffect(() => {
    if (!app || !formName) return
    frxList(app, formName)
      .then(({ data }) => setReports((data?.files ?? []).map((f: any) => String(f.name ?? f).replace(/\.frx$/i, ''))))
      .catch(() => setLoadErr('Could not list FastReport files'))
  }, [app, formName])
  const lbl: React.CSSProperties = { fontSize: 11, color: '#6b7280', fontWeight: 600, marginBottom: 4, display: 'block' }
  const input: React.CSSProperties = { width: '100%', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }
  const opt = (on: boolean): React.CSSProperties => ({ padding: '5px 10px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
    border: `1px solid ${on ? '#be185d' : '#d1d5db'}`, background: on ? '#fdf2f8' : '#fff', color: on ? '#be185d' : '#374151', fontWeight: on ? 600 : 400 })
  const listId = `print-names-${cmd.key}`
  const names = type === 'design' ? designs.map(d => d.caption || d.name)
    : type === 'report' ? reports
    : [...designs.map(d => d.caption || d.name), ...reports]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <span style={lbl}>What to print</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button style={opt(type === 'auto')} onClick={() => set({ printType: 'auto' })}>Auto</button>
          <button style={opt(type === 'design')} onClick={() => set({ printType: 'design' })}>Visual Designer</button>
          <button style={opt(type === 'report')} onClick={() => set({ printType: 'report' })}>FastReport (.frx)</button>
        </div>
        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>Auto: a Visual design with this name or caption; otherwise the .frx of that name.</div>
      </div>
      <div>
        <span style={lbl}>Name</span>
        <input list={listId} value={cmd.printName ?? ''} onChange={e => set({ printName: e.target.value })} style={input}
          placeholder={type === 'report' ? 'e.g. Test_FReport' : 'e.g. Order Entry'} />
        <datalist id={listId}>{names.map(n => <option key={n} value={n} />)}</datalist>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          {type !== 'report' && designs.map(d => (
            <button key={'d' + d.id} style={{ ...opt(cmd.printName === (d.caption || d.name)), fontSize: 11 }} title={`Visual design ${d.name}`}
              onClick={() => set({ printName: d.caption || d.name })}>🎨 {d.caption || d.name}</button>
          ))}
          {type !== 'design' && reports.map(r => (
            <button key={'r' + r} style={{ ...opt(cmd.printName === r), fontSize: 11 }} title={`FastReport ${r}.frx`}
              onClick={() => set({ printName: r })}>📄 {r}</button>
          ))}
        </div>
        {!designs.length && type !== 'report' && <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>No Visual designs yet (Print tab → Visual Designer).</div>}
        {loadErr && type !== 'design' && <div style={{ fontSize: 11, color: '#b45309', marginTop: 4 }}>{loadErr} — type the name.</div>}
        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>{'{field}'} is replaced by that field's value, e.g. {'{printname}'}.</div>
      </div>
      <div>
        <span style={lbl}>How</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button style={opt(mode === 'preview')} onClick={() => set({ printMode: 'preview' })}>Preview</button>
          <button style={opt(mode === 'tab')} onClick={() => set({ printMode: 'tab' })}>New tab</button>
          <button style={opt(mode === 'silent')} onClick={() => set({ printMode: 'silent' })}>Direct print</button>
        </div>
        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
          Direct print opens the browser's print dialog at once. FastReport prints need a saved record.
        </div>
      </div>
    </div>
  )
}