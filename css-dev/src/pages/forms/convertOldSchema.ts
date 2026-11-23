// ── convertOldSchema.ts ────────────────────────────────────────────────────────
// Converts a CSS form schema of any earlier version into the
// current IFormBase v3.1 structure used by css-dev designer + css-app runner.
// Handles: pre-v1.7 (BSS-era), v1.7.0, v3.0 → v3.1
//
// Supports two input shapes:
//  • Single object   → convertOldSchema(raw)   returns { schema, warnings }
//  • Array of forms  → convertOldSchemas(raws)  returns { results, warnings }[]
//
// Export records wrap the real schema in a datafile Buffer alongside a subset of
// top-level fields. resolveRaw() merges both so nothing is lost (e.g. tscId only
// lives inside datafile).
//
// Old schema characteristics:
//  • May use numeric ids/tscId values stored as strings
//  • relations stored flat on each field (srcForm / mapForm / mapField etc.)
//  • action commands use old event integer codes
//  • sql.fields may be a plain string array instead of structured objects
//  • sql uses 'searchField' (singular) instead of 'searchFields'
//  • sql has 'sourceScreen' key (dropped in v1.7)
//  • buttons stored as showNew / show_new / ShowNew (inconsistent casing)
//  • fillData.dataMap may have old fieldName casing
//  • variables may be flat {name, value} with no type/executeOn
//  • documents may lack groups[] — reconstruct from fields
//  • groups[].items embed the full field object as { id, key, name, field:{} }
//    v1.7 items are slim: { id (= field key), type, name }
//  • fields missing: exprMode, events, labelStyles, controlStyles, agNumLength,
//    sourceColumn, seqColumn, autoSelect (field-level)
//  • events stored directly on the form as onUserFormInit etc. rather than events{}
//  • missing required fields need safe defaults

import type {
  IFormBase, IDocumentData, IField, IFormAction, IFillData, IFillMap,
  FormVariable, FieldRelation, IStatementObject, FormButtons,
  ContainerType, ContainerItem,
} from '../../types/form'

// ── uid generator (local, not imported — avoids side-effects) ─────────────────
let _uid = Date.now()
const uid = () => ++_uid

// ── Safe coerce helpers ────────────────────────────────────────────────────────
const str  = (v: any, fallback = ''): string => (v == null ? fallback : String(v))
const num  = (v: any, fallback = 0): number  => { const n = Number(v); return isNaN(n) ? fallback : n }
const bool = (v: any, fallback = false): boolean => v == null ? fallback : Boolean(v)
const arr  = (v: any): any[] => Array.isArray(v) ? v : []

// ── Normalise a key — handle camelCase, snake_case, PascalCase ─────────────────
function pick(obj: any, ...keys: string[]): any {
  if (!obj || typeof obj !== 'object') return undefined
  for (const k of keys) {
    if (obj[k] !== undefined) return obj[k]
    // try camelCase → snake_case → PascalCase lookups
    const snake = k.replace(/[A-Z]/g, m => `_${m.toLowerCase()}`)
    if (obj[snake] !== undefined) return obj[snake]
    const pascal = k.charAt(0).toUpperCase() + k.slice(1)
    if (obj[pascal] !== undefined) return obj[pascal]
  }
  return undefined
}

// ── Resolve raw export record ─────────────────────────────────────────────────
// Export records have a subset of fields at the top level plus a `datafile`
// Buffer that contains the full schema (including tscId).  Merge datafile into
// the top-level object so downstream converters see everything in one place.
// Top-level non-null values take priority (they are the DB columns); datafile
// fills in anything missing.
function resolveRaw(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw
  const df = raw.datafile
  if (!df || typeof df !== 'object') return raw
  // Node Buffer shape: { type: 'Buffer', data: number[] }
  if (df.type === 'Buffer' && Array.isArray(df.data)) {
    try {
      const decoded = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(df.data)))
      if (decoded && typeof decoded === 'object') {
        // datafile is the base; top-level fields overwrite only when non-null and non-empty-string
        const merged: any = { ...decoded }
        for (const [k, v] of Object.entries(raw)) {
          if (k === 'datafile') continue
          if (v !== null && v !== undefined && v !== '') merged[k] = v
        }
        return merged
      }
    } catch {
      // malformed buffer — fall through and use raw as-is
    }
  }
  return raw
}

// ── Default sql statement object ─────────────────────────────────────────────
function defaultSQL(): IStatementObject {
  return {
    sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '',
    popUpheight: 400, popUpwidth: 600, sourceTable: '',
    searchFields: [], displayField: [], fields: [],
    autoSelect: false, params: [], autoref: false, allowNull: true,
  }
}

// ── Convert old sql object to new IStatementObject ───────────────────────────
function convertSQL(old: any): IStatementObject {
  if (!old || typeof old !== 'object') return defaultSQL()
  const fields = arr(pick(old, 'fields'))
  return {
    sql:              str(pick(old, 'sql')),
    sourceField:      str(pick(old, 'sourceField', 'source_field', 'keyField', 'key_field')),
    sourceFieldTSID:  str(pick(old, 'sourceFieldTSID', 'sourceTSID', 'keyTSID')),
    dispalyCaption:   str(pick(old, 'dispalyCaption', 'displayCaption', 'caption')),
    popUpheight:      num(pick(old, 'popUpheight', 'popupHeight', 'popHeight'), 400),
    popUpwidth:       num(pick(old, 'popUpwidth',  'popupWidth',  'popWidth'),  600),
    sourceTable:      str(pick(old, 'sourceTable', 'source_table', 'refTable')),
    searchFields:     arr(pick(old, 'searchFields', 'searchField', 'search_fields')).map(String),
    displayField:     arr(pick(old, 'displayField', 'display_field', 'displayFields')).map(String),
    // fields may be string[] or {name}[]
    fields:           fields.map((f: any) => typeof f === 'string' ? f : str(f?.name || f?.field)),
    autoSelect:       bool(pick(old, 'autoSelect', 'auto_select')),
    params:           arr(pick(old, 'params')),
    autoref:          bool(pick(old, 'autoref', 'autoRef')),
    allowNull:        bool(pick(old, 'allowNull', 'allow_null'), true),
  }
}

// ── Convert old FieldRelation ─────────────────────────────────────────────────
function convertRelation(old: any): FieldRelation {
  return {
    id:           num(pick(old, 'id'), uid()),
    srcForm:      str(pick(old, 'srcForm', 'src_form', 'sourceForm')),
    mapForm:      str(pick(old, 'mapForm', 'map_form', 'targetForm')),
    mapField:     str(pick(old, 'mapField', 'map_field', 'targetField')),
    srcField:     str(pick(old, 'srcField', 'src_field', 'sourceField')),
    srcFieldId:   pick(old, 'srcFieldId', 'src_field_id', 'sourceFieldId') ?? '',
    mapFieldId:   pick(old, 'mapFieldId', 'map_field_id', 'targetFieldId') ?? '',
    srcDC:        str(pick(old, 'srcDC',   'src_dc',   'sourceDC',   'srcDcName')),
    mapDC:        str(pick(old, 'mapDC',   'map_dc',   'targetDC',   'mapDcName')),
    type:         str(pick(old, 'type'), 'seq') as FieldRelation['type'],
  }
}

// ── Old event integer → ActionEventEnum ──────────────────────────────────────
// Old schemas may use numeric event codes or string names
const OLD_EVENT_MAP: Record<string | number, number> = {
  0: 0, 'FORM_INIT': 0,     'onFormInit': 0,
  1: 1, 'FORM_NEW': 1,      'onFormNew': 1,
  2: 2, 'FORM_LOAD_BEFORE': 2, 'onFormLoadBefore': 2,
  3: 3, 'FORM_LOAD_AFTER': 3,  'onFormLoadAfter': 3,   'onFormLoad': 3,
  4: 4, 'FORM_DELETE_BEFORE': 4,
  5: 5, 'FORM_DELETE_AFTER': 5,
  6: 6, 'FORM_SAVE_BEFORE': 6,
  7: 7, 'FORM_SAVE_AFTER': 7,
  8: 8, 'FORM_CLOSE': 8,
  9: 9, 'FIELD_ENTER': 9,
  10:10, 'FIELD_CHANGE': 10,
  11:11, 'FIELD_EXIT': 11,
  12:12, 'TASK_CLICK': 12,
  13:13, 'PARAMETER_CHANGE': 13,
  14:14, 'ROW_ENTER': 14,
  15:15, 'ROW_EXIT': 15,
  16:16, 'ROW_DELETE': 16,
  17:17, 'ROW_CHANGE': 17,
  18:18, 'ROW_ADD': 18,
  19:19, 'ROW_MOUSE_ENTER': 19,
  20:20, 'ROW_MOUSE_LEAVE': 20,
  21:21, 'FIELD_ACTION': 21,
}

function normaliseEventCode(ev: any): number {
  if (ev == null) return 0
  const k = String(ev).trim()
  if (k in OLD_EVENT_MAP) return OLD_EVENT_MAP[k]
  const n = Number(k)
  if (!isNaN(n) && n >= 0 && n <= 21) return n
  return 0
}

// ── Convert old action commands ───────────────────────────────────────────────
function convertCommand(cmd: any): any {
  if (!cmd || typeof cmd !== 'object') return cmd
  // Normalise common command key casing differences
  return {
    ...cmd,
    type:      str(pick(cmd, 'type')),
    fieldname: str(pick(cmd, 'fieldname', 'fieldName', 'field_name')),
    value:     pick(cmd, 'value'),
    expression: pick(cmd, 'expression', 'expr'),
    sql:       pick(cmd, 'sql'),
  }
}

// ── Convert a single IFormAction ─────────────────────────────────────────────
function convertAction(old: any): IFormAction {
  return {
    key:         str(pick(old, 'key')) || `act_${uid()}`,
    name:        str(pick(old, 'name')) || null,
    caption:     str(pick(old, 'caption')) || null,
    type:        (str(pick(old, 'type')) || 'none') as IFormAction['type'],
    event:       normaliseEventCode(pick(old, 'event')),
    targetField: str(pick(old, 'targetField', 'target_field')) || null,
    commands:    arr(pick(old, 'commands')).map(convertCommand),
  }
}

// ── Convert a single IField ────────────────────────────────────────────────── 
function convertField(old: any, tScreen: string, dcname: string): IField {
  const name      = str(pick(old, 'name')).toLowerCase() || 'field'
  const fieldType = str(pick(old, 'fieldType', 'field_type', 'dataType', 'type'), 'character') as IField['fieldType']
  const inputMode = str(pick(old, 'modeOfEntry', 'mode_of_entry', 'inputType', 'input_type', 'entryMode'), 'Input')
  // Normalise modeOfEntry — old schemas used different string values
  const MODE_MAP: Record<string, string> = {
    'input': 'Input', 'text': 'Input', 'autogenerate': 'AutoGenerate', 'auto': 'AutoGenerate',
    'autogen': 'AutoGenerate', 'calculation': 'Calculation', 'calc': 'Calculation',
    'select': 'Select', 'dropdown': 'Select', 'lookup': 'Select',
    'multiselect': 'MutiSelect', 'multi': 'MutiSelect', 'radio': 'Radio',
    'fill': 'Fill', 'image': 'Image', 'attachment': 'Attachment',
  }
  const normMode = MODE_MAP[inputMode.toLowerCase()] ?? 'Input'

  // selectMode
  const rawSelectMode = str(pick(old, 'selectMode', 'select_mode', 'listMode'), 'list')
  const SELECT_MODE_MAP: Record<string, string> = {
    'list': 'list', 'sql': 'sql', 'query': 'sql', 'api': 'api', 'variable': 'variable', 'var': 'variable',
  }
  const normSelectMode = SELECT_MODE_MAP[rawSelectMode.toLowerCase()] ?? 'list'
  // listConfig
  const listConfig = pick(old, 'listConfig', 'list_config')
  const normListConfig = listConfig ? {
    displayMember:    str(pick(listConfig, 'displayMember', 'display_member', 'label')),
    valueMember:      str(pick(listConfig, 'valueMember', 'value_member', 'value')),
    type:             (str(pick(listConfig, 'type'), 'list') as any),
    listValue:        arr(pick(listConfig, 'listValue', 'list_value', 'items')).map(String),
    sql:              convertSQL(pick(listConfig, 'sql')),
    variable:         str(pick(listConfig, 'variable')),
    filterExpression: str(pick(listConfig, 'filterExpression', 'filter')),
  } : undefined

  // events — old schemas stored events flat on the field
  const oldEvents = pick(old, 'events') ?? {}
  const normEvents: IField['events'] = {
    onFieldInit:                str(pick(oldEvents, 'onFieldInit',               'onInit',      'fieldInit')),
    onFieldInputValueChange:    str(pick(oldEvents, 'onFieldInputValueChange',   'onInput',     'onChange', 'onchange', 'inputChange')),
    onFieldValueChange:         str(pick(oldEvents, 'onFieldValueChange',        'onValueChange','valueChange')),
    onFieldInitialValueChange:  str(pick(oldEvents, 'onFieldInitialValueChange', 'onInitialChange')),
    onFieldMount:               str(pick(oldEvents, 'onFieldMount',              'onMount')),
    onFieldUnmount:             str(pick(oldEvents, 'onFieldUnmount',            'onUnmount')),
    onFieldValidateStart:       str(pick(oldEvents, 'onFieldValidateStart',      'onValidateStart')),
    onFieldValidateSuccess:     str(pick(oldEvents, 'onFieldValidateSuccess',    'onValidateSuccess')),
    onFieldValidateFailed:      str(pick(oldEvents, 'onFieldValidateFailed',     'onValidateFailed')),
    onFieldValidateEnd:         str(pick(oldEvents, 'onFieldValidateEnd',        'onValidateEnd')),
  }

  // Old schemas may have onFieldChange directly on the field (not in events{})
  const legacyChange = str(pick(old, 'onFieldChange', 'onChange', 'fieldChange'))
  if (legacyChange && !normEvents.onFieldValueChange) normEvents.onFieldValueChange = legacyChange

  const popevents = pick(old, 'popevents', 'popEvents') ?? {}

  const convertedSQL = convertSQL(pick(old, 'sql'))

  return {
    key:              str(pick(old, 'key')) || `f_${uid()}`,
    id:               num(pick(old, 'id'), uid()),
    DocumentTsdocId:  pick(old, 'DocumentTsdocId', 'documentTsdocId', 'docId'),
    tscId:            pick(old, 'tscId', 'tscid'),
    name,
    caption:          str(pick(old, 'caption', 'label', 'title'), name),
    fieldType:        fieldType as IField['fieldType'],
    fieldWidth:       num(pick(old, 'fieldWidth', 'field_width', 'width'), 20),
    fieldDecimal:     num(pick(old, 'fieldDecimal', 'field_decimal', 'decimal', 'decimals'), 0),
    modeOfEntry:      normMode as IField['modeOfEntry'],
    defaultValue:     pick(old, 'defaultValue', 'default_value', 'default') ?? '',
    hidden:           bool(pick(old, 'hidden')),
    readonly:         bool(pick(old, 'readonly', 'readOnly', 'read_only')),
    allowEmpty:       bool(pick(old, 'allowEmpty', 'allow_empty', 'nullable'), true),
    allowDuplicate:   bool(pick(old, 'allowDuplicate', 'allow_duplicate'), true),
    allowPos:         bool(pick(old, 'allowPos', 'allow_pos')),
    expression:       pick(old, 'expression', 'expr') || undefined,
    validation:       (() => { const v = pick(old, 'validation', 'validate'); return Array.isArray(v) ? v : str(v) })(),
    isNew:            bool(pick(old, 'isNew', 'is_new')),
    multiLine:        bool(pick(old, 'multiLine', 'multi_line', 'multiline', 'textarea')),
    wrap:             bool(pick(old, 'wrap')),
    camera:           bool(pick(old, 'camera')),
    attachPath:       pick(old, 'attachPath', 'attach_path') || undefined,
    imgUpload:        bool(pick(old, 'imgUpload', 'img_upload', 'imageUpload')),
    showInListView:   bool(pick(old, 'showInListView', 'show_in_list_view')) || undefined,
    liveDate:         bool(pick(old, 'liveDate', 'live_date')),
    liveSearch:       bool(pick(old, 'liveSearch', 'live_search')),
    prefix:           pick(old, 'prefix') || undefined,
    radioGroupList:   arr(pick(old, 'radioGroupList', 'radio_group_list', 'radioList')).map(String),
    tableName:        str(pick(old, 'tableName', 'table_name')) || tScreen,
    dcname:           str(pick(old, 'dcname', 'dcName', 'dc_name')) || dcname,
    tScreen:          str(pick(old, 'tScreen', 't_screen', 'screen')) || tScreen,
    saveControl:      bool(pick(old, 'saveControl', 'save_control'), true),
    selectMode:       normSelectMode as IField['selectMode'],
    relations:        arr(pick(old, 'relations')).map(convertRelation),
    relatedFields:    arr(pick(old, 'relatedFields', 'related_fields')).map(convertRelation),
    sql:              convertedSQL,
    events:           normEvents,
    popevents,
    // Optional / styling fields
    autoRefresh:      bool(pick(old, 'autoRefresh', 'auto_refresh')),
    rowSpan:          pick(old, 'rowSpan', 'row_span'),
    isReference:      !!convertedSQL.sourceField,
    layoutOrientation: 'vertical',
    falseCaption:     pick(old, 'falseCaption', 'false_caption'),
    trueCaption:      pick(old, 'trueCaption', 'true_caption'),
    agNumLength:      pick(old, 'agNumLength', 'ag_num_length'),
    sourceColumn:     pick(old, 'sourceColumn', 'source_column'),
    seqColumn:        pick(old, 'seqColumn', 'seq_column'),
    fieldchange:      pick(old, 'fieldchange', 'fieldChange'),
    fieldCName:       pick(old, 'fieldCName', 'fieldcname'),
    autoSelect:       pick(old, 'autoSelect', 'auto_select'),
    listValue:        pick(old, 'listValue', 'list_value'),
    colWith:          pick(old, 'colWith', 'colWidth', 'col_width'),
    group:            pick(old, 'group'),
    groupOrderIndex:  pick(old, 'groupOrderIndex', 'group_order_index'),
    colspan:          pick(old, 'colspan', 'colSpan'),
    colOffset:        pick(old, 'colOffset', 'col_offset'),
    row:              pick(old, 'row'),
    rowOffset:        pick(old, 'rowOffset', 'row_offset'),
    color:            pick(old, 'color', 'colour'),
    isPassword:       pick(old, 'isPassword', 'is_password'),
    isQRReader:       pick(old, 'isQRReader', 'is_qr_reader'),
    isActionOnly:     pick(old, 'isActionOnly', 'is_action_only'),
    exprMode:         pick(old, 'exprMode', 'expr_mode') ?? 'none',
    status:           str(pick(old, 'status'), 'none') as IField['status'],
    dateMode:         pick(old, 'dateMode', 'date_mode'),
    inputType:        pick(old, 'inputType', 'input_type'),
    allowClear:       pick(old, 'allowClear', 'allow_clear'),
    allowSearch:      pick(old, 'allowSearch', 'allow_search'),
    allowSubButton:   pick(old, 'allowSubButton', 'allow_sub_button'),
    grandTotal:       pick(old, 'grandTotal', 'grand_total'),
    displayTotal:     pick(old, 'displayTotal', 'display_total'),
    noLabel:          pick(old, 'noLabel', 'no_label'),
    popDCName:        pick(old, 'popDCName', 'pop_dc_name'),
    apiDataSource:    pick(old, 'apiDataSource', 'api_data_source'),
    apiResponeName:   pick(old, 'apiResponeName', 'api_response_name'),
    apiColumnName:    pick(old, 'apiColumnName', 'api_column_name'),
    fillSource:       pick(old, 'fillSource', 'fill_source'),
    fillTarget:       pick(old, 'fillTarget', 'fill_target'),
    setCarry:         pick(old, 'setCarry', 'set_carry'),
    dateFormat:       pick(old, 'dateFormat', 'date_format'),
    listConfig:       normListConfig,
    layout:           pick(old, 'layout'),
    labelStyles:      pick(old, 'labelStyles', 'label_styles') ?? {},
    controlStyles:    pick(old, 'controlStyles', 'control_styles') ?? {},
  } as IField
}

// ── Map fieldType + modeOfEntry → ContainerItem type ─────────────────────────
function fieldTypeToItemType(fieldType: string, modeOfEntry: string): ContainerItem['type'] {
  if (fieldType === 'numeric')         return 'number'
  if (fieldType === 'date')            return 'date'
  if (modeOfEntry === 'Select')        return 'select'
  if (modeOfEntry === 'Image')         return 'image'
  return 'text'
}

// ── Rebuild groups from fields (when groups[] is missing) ─────────────────────
function rebuildGroups(fields: IField[], dcname: string): ContainerType[] {
  // Group fields by their group property (or put all in one default group)
  const groupMap = new Map<string, IField[]>()
  for (const f of fields) {
    if (f.name === 'recid' || f.hidden) continue
    const g = f.group || 'Default Group'
    if (!groupMap.has(g)) groupMap.set(g, [])
    groupMap.get(g)!.push(f)
  }
  if (groupMap.size === 0) return [{
    id: `g_${uid()}`, title: 'Default Group', showTitle: true, items: [], type: 'group', cols: 2,
  }]
  return Array.from(groupMap.entries()).map(([title, grpFields]) => ({
    id:        `g_${uid()}`,
    title,
    showTitle: true,
    type:      'group',
    cols:      2,
    items:     grpFields.map(f => ({
      id:   f.key || `ci_${uid()}`,
      name: f.name,
      type: fieldTypeToItemType(f.fieldType, f.modeOfEntry),
    } as ContainerItem)),
  }))
}

// ── Convert a single IDocumentData ───────────────────────────────────────────
function convertDocument(old: any, tScreen: string, dcIdx: number): IDocumentData {
  const name    = str(pick(old, 'name'))    || `dc${dcIdx}`
  const dcname  = name
  const rawFields = arr(pick(old, 'fields'))
  const fields  = rawFields.map((f: any) => convertField(f, tScreen, dcname))

  // groups — rebuild if missing or empty
  const rawGroups = arr(pick(old, 'groups'))
  const groups    = rawGroups.length > 0
    ? rawGroups.map((g: any) => ({
        id:        str(pick(g, 'id'))   || `g_${uid()}`,
        title:     str(pick(g, 'title', 'caption', 'name')) || 'Group',
        showTitle: bool(pick(g, 'showTitle', 'show_title'), true),
        type:      str(pick(g, 'type')) || 'group',
        cols:      num(pick(g, 'cols'),  2),
        mcols:     pick(g, 'mcols'),
        tcols:     pick(g, 'tcols'),
        styles:    pick(g, 'styles'),
        items:     arr(pick(g, 'items')).map((item: any) => {
          // Old schema: item has { id, key, name, field:{...} }
          // New schema: item has { id (= field key), type, name }
          const embeddedField = pick(item, 'field')
          const itemKey   = str(pick(item, 'key')) || str(pick(item, 'id'))
          const itemName  = embeddedField
            ? str(pick(embeddedField, 'name'))
            : str(pick(item, 'name', 'caption', 'label'))
          const itemType  = embeddedField
            ? fieldTypeToItemType(str(pick(embeddedField, 'fieldType')), str(pick(embeddedField, 'modeOfEntry')))
            : (str(pick(item, 'type')) as ContainerItem['type'])
          return {
            id:   itemKey || `ci_${uid()}`,
            name: itemName,
            type: itemType,
          } as ContainerItem
        }),
      }))
    : rebuildGroups(fields, dcname)

  // events
  const oldEvents = pick(old, 'events') ?? {}
  const normEvents: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(oldEvents)) normEvents[k] = str(v as any)

  // Promote legacy flat event keys on the document itself
  for (const evKey of ['onRowEnter', 'onRowExit', 'onRowAdd', 'onRowDelete', 'onRowChange']) {
    const legacy = str(pick(old, evKey))
    if (legacy && !normEvents[evKey]) normEvents[evKey] = legacy
  }

  return {
    id:              pick(old, 'id')        ?? uid(),
    FormTscId:       pick(old, 'FormTscId', 'formTscId', 'form_tsc_id'),
    tsdocId:         pick(old, 'tsdocId',   'tscDocId',  'tsc_doc_id'),
    name,
    caption:         str(pick(old, 'caption', 'title', 'label')) || `Document ${dcIdx}`,
    tScreen:         str(pick(old, 'tScreen', 't_screen')) || tScreen,
    tableName:       str(pick(old, 'tableName', 'table_name')) || tScreen,
    dcNo:            pick(old, 'dcNo', 'dc_no', 'dcno') ?? dcIdx,
    asGrid:          bool(pick(old, 'asGrid', 'as_grid', 'isGrid', 'grid')),
    asPopGrid:       bool(pick(old, 'asPopGrid', 'as_pop_grid')),
    asAutoOpen:      bool(pick(old, 'asAutoOpen', 'as_auto_open')),
    popSRCDC:        str(pick(old, 'popSRCDC', 'popSrcDC', 'pop_src_dc')),
    allowChanges:    bool(pick(old, 'allowChanges', 'allow_changes'), true),
    allowDelRow:     bool(pick(old, 'allowDelRow', 'allow_del_row', 'allowDeleteRow'), true),
    allowEmpty:      bool(pick(old, 'allowEmpty', 'allow_empty')),
    allowNewRow:     bool(pick(old, 'allowNewRow', 'allow_new_row'), true),
    rowControl:      str(pick(old, 'rowControl', 'row_control')),
    deleteControl:   str(pick(old, 'deleteControl', 'delete_control')),
    popOpenControl:  str(pick(old, 'popOpenControl', 'pop_open_control')),
    popOkControl:    str(pick(old, 'popOkControl', 'pop_ok_control')),
    popFooter:       str(pick(old, 'popFooter', 'pop_footer')),
    noofCol:         num(pick(old, 'noofCol', 'noOfCol', 'noof_col', 'numCols'), 2),
    readonly:        bool(pick(old, 'readonly', 'readOnly')),
    hidden:          bool(pick(old, 'hidden')),
    height:          num(pick(old, 'height'), 400),
    showTitle:       bool(pick(old, 'showTitle', 'show_title'), true),
    showTotal:       bool(pick(old, 'showTotal', 'show_total')),
    styles:          pick(old, 'styles'),
    fields,
    groups,
    events:          normEvents,
  }
}

// ── Convert buttons — old schemas use inconsistent key casing ─────────────────
function convertButtons(old: any): FormButtons {
  const b = old || {}
  const g = (k1: string, k2: string, k3: string, def: boolean) =>
    pick(b, k1, k2, k3) != null ? bool(pick(b, k1, k2, k3)) : def
  return {
    showNew:        g('showNew',        'show_new',        'ShowNew',        true),
    showSave:       g('showSave',       'show_save',       'ShowSave',       true),
    showPrint:      g('showPrint',      'show_print',      'ShowPrint',      false),
    showDelete:     g('showDelete',     'show_delete',     'ShowDelete',     true),
    showAttachment: g('showAttachment', 'show_attachment', 'ShowAttachment', false),
    showTask:       g('showTask',       'show_task',       'ShowTask',       false),
    showSearch:     g('showSearch',     'show_search',     'ShowSearch',     true),
    showListView:   g('showListView',   'show_list_view',  'ShowListView',   false),
  }
}

// ── Convert fillData entries ───────────────────────────────────────────────────
function convertFillData(old: any): IFillData {
  const dataMap: IFillMap[] = arr(pick(old, 'dataMap', 'data_map', 'maps')).map((m: any) => ({
    tScreen:   str(pick(m, 'tScreen', 't_screen')),
    fdName:    str(pick(m, 'fdName', 'fd_name', 'name')),
    srcField:  str(pick(m, 'srcField', 'src_field', 'sourceField')),
    tarField:  str(pick(m, 'tarField', 'tar_field', 'targetField')),
    caption:   str(pick(m, 'caption')),
    footer:    (str(pick(m, 'footer'), 'none') as IFillMap['footer']),
  }))
  return {
    name:       str(pick(old, 'name')),
    caption:    str(pick(old, 'caption')),
    hidden:     bool(pick(old, 'hidden')),
    autoShow:   bool(pick(old, 'autoShow', 'auto_show')),
    tScreen:    str(pick(old, 'tScreen', 't_screen')),
    tarDCName:  str(pick(old, 'tarDCName', 'tar_dc_name', 'targetDCName')),
    tarDCNo:    pick(old, 'tarDCNo', 'tar_dc_no', 'targetDCNo') ?? 1,
    mSelect:    bool(pick(old, 'mSelect', 'm_select', 'multiSelect')),
    autoFill:   bool(pick(old, 'autoFill', 'auto_fill')),
    exeOnSave:  bool(pick(old, 'exeOnSave', 'exe_on_save')),
    loadOption: (str(pick(old, 'loadOption', 'load_option'), 'click') as IFillData['loadOption']),
    fillAction: (str(pick(old, 'fillAction', 'fill_action'), 'refill') as IFillData['fillAction']),
    sql:        convertSQL(pick(old, 'sql')),
    dataMap,
    footer:     str(pick(old, 'footer')),
    asGrid:     pick(old, 'asGrid', 'as_grid'),
  }
}

// ── Convert variables ─────────────────────────────────────────────────────────
function convertVariable(old: any): FormVariable {
  const rawType = str(pick(old, 'type'), 'value').toLowerCase()
  const type = (rawType === 'sql' || rawType === 'query') ? 'sql' : 'value'
  return {
    name:      str(pick(old, 'name')),
    value:     pick(old, 'value') ?? '',
    type,
    executeOn: num(pick(old, 'executeOn', 'execute_on', 'executeEvent'), 0),
  }
}

// ── Convert form-level events ─────────────────────────────────────────────────
// Old schemas may store events flat on the form root instead of in events{}
function extractFormEvents(old: any): Record<string, string> {
  const EVENT_KEYS = [
    'onUserFormInit', 'onUserFormNewRecord', 'onUserFormLoadBefore', 'onUserFormLoadAfter',
    'onUserFormDeleteBefore', 'onUserFormDeleteAfter',
    'onUserFormSaveBefore', 'onUserFormSaveAfter', 'onUserFormClose',
    // Legacy names
    'onFormInit', 'onFormNew', 'onFormLoad', 'onFormSave', 'onFormDelete', 'onFormClose',
  ]
  const LEGACY_MAP: Record<string, string> = {
    'onFormInit':   'onUserFormInit',
    'onFormNew':    'onUserFormNewRecord',
    'onFormLoad':   'onUserFormLoadAfter',
    'onFormSave':   'onUserFormSaveBefore',
    'onFormDelete': 'onUserFormDeleteBefore',
    'onFormClose':  'onUserFormClose',
  }

  const existing = pick(old, 'events') ?? {}
  const result: Record<string, string> = {}

  // Copy from events{} block
  for (const [k, v] of Object.entries(existing)) {
    result[LEGACY_MAP[k] || k] = str(v as any)
  }

  // Promote flat keys on the root
  for (const evKey of EVENT_KEYS) {
    const val = str(pick(old, evKey))
    if (val) result[LEGACY_MAP[evKey] || evKey] = val
  }

  return result
}

// ── Batch conversion entry point (array of forms) ────────────────────────────
// Accepts either a JSON array of export records or a single record object.
// Returns one result entry per form, each with its own warnings list.
export function convertOldSchemas(input: any): Array<{
  schema: IFormBase
  warnings: string[]
}> {
  const items: any[] = Array.isArray(input) ? input : [input]
  return items.map((raw, idx) => {
    try {
      return _convertSingle(raw)
    } catch (err: any) {
      const name = raw?.name ?? `form[${idx}]`
      return {
        schema: raw as IFormBase,
        warnings: [`Fatal error converting "${name}": ${err?.message ?? String(err)}`],
      }
    }
  })
}

// ── Main conversion entry point (single form) ─────────────────────────────────
// Overloads: pass a single record → { schema, warnings }
//            pass an array        → Array<{ schema, warnings }> (batch)
export function convertOldSchema(raw: any[]): Array<{ schema: IFormBase; warnings: string[] }>
export function convertOldSchema(raw: any): { schema: IFormBase; warnings: string[] }
export function convertOldSchema(raw: any): any {
  // Array input — delegate to batch converter so all forms are processed
  if (Array.isArray(raw)) return convertOldSchemas(raw)
  return _convertSingle(raw)
}

// ── Internal single-form implementation ───────────────────────────────────────
function _convertSingle(raw: any): {
  schema: IFormBase
  warnings: string[]
} {
  const warnings: string[] = []

  // Merge datafile buffer into top-level so tscId and other datafile-only
  // fields are available to all downstream picks
  raw = resolveRaw(raw)

  if (!raw || typeof raw !== 'object') {
    warnings.push('Input is not a valid object — cannot convert')
    return { schema: raw, warnings }
  }

  const name    = str(pick(raw, 'name')).toLowerCase() || 'form'
  const caption = str(pick(raw, 'caption', 'title', 'label')) || name
  const version = str(pick(raw, 'version'), '0')

  // Already v3.1 — return as-is, no conversion needed
  if (version === '3.1' || version.startsWith('3.1.')) {
    return { schema: raw as IFormBase, warnings: [] }
  }
  // v1.7 or v3.0 — still needs meta upgrade to v3.1 (fall through)

  // ── Documents ──────────────────────────────────────────────────────────────
  const rawDocs = arr(pick(raw, 'documents', 'docs'))
  const documents: IDocumentData[] = rawDocs.length > 0
    ? rawDocs.map((d: any, i: number) => convertDocument(d, name, i + 1))
    : []

  // If no documents but we have top-level fields — wrap in a dc1
  const topFields = arr(pick(raw, 'fields'))
  if (documents.length === 0 && topFields.length > 0) {
    warnings.push('No documents[] found — wrapping top-level fields into dc1')
    const fields = topFields.map((f: any) => convertField(f, name, 'dc1'))
    documents.push({
      id: uid(), FormTscId: undefined, tsdocId: undefined,
      name: 'dc1', caption: 'Document 1', tScreen: name, tableName: name,
      dcNo: 1, asGrid: false, asPopGrid: false, asAutoOpen: false, popSRCDC: '',
      allowChanges: true, allowDelRow: true, allowEmpty: false, allowNewRow: true,
      rowControl: '', deleteControl: '', popOpenControl: '', popOkControl: '', popFooter: '',
      noofCol: 2, readonly: false, hidden: false, height: 400,
      showTitle: true, showTotal: false,
      fields, groups: rebuildGroups(fields, 'dc1'),
    })
  }

  if (documents.length === 0) {
    warnings.push('No documents or fields found — creating empty dc1')
    documents.push({
      id: uid(), FormTscId: undefined, tsdocId: undefined,
      name: 'dc1', caption: 'Document 1', tScreen: name, tableName: name,
      dcNo: 1, asGrid: false, asPopGrid: false, asAutoOpen: false, popSRCDC: '',
      allowChanges: true, allowDelRow: true, allowEmpty: false, allowNewRow: true,
      rowControl: '', deleteControl: '', popOpenControl: '', popOkControl: '', popFooter: '',
      noofCol: 2, readonly: false, hidden: false, height: 400,
      showTitle: true, showTotal: false, fields: [], groups: [],
    })
  }

  // ── Tables — rebuild from documents if missing ────────────────────────────
  const rawTables = arr(pick(raw, 'tables'))
  const tables = rawTables.length > 0
    ? rawTables.map((t: any) => ({
        tableName: str(pick(t, 'tableName', 'table_name')),
        isGrid:    bool(pick(t, 'isGrid', 'is_grid', 'asGrid', 'grid')),
        fields:    arr(pick(t, 'fields')).map((f: any) => convertField(f, name, '')),
      }))
    : documents.map(d => ({
        tableName: d.tableName || name,
        isGrid:    d.asGrid,
        fields:    d.fields,
      }))

  // ── Relations ──────────────────────────────────────────────────────────────
  const rawRelations = arr(pick(raw, 'relations'))
  const relations: FieldRelation[] = rawRelations.map(convertRelation)

  // Collect field-level relations too (if not duplicates)
  const relSet = new Set(relations.map(r => `${r.srcForm}|${r.srcField}|${r.mapForm}|${r.mapField}`))
  for (const doc of documents) {
    for (const f of doc.fields) {
      for (const rel of [...f.relations, ...f.relatedFields]) {
        const key = `${rel.srcForm}|${rel.srcField}|${rel.mapForm}|${rel.mapField}`
        if (!relSet.has(key)) { relations.push(rel); relSet.add(key) }
      }
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────
  const rawActions = arr(pick(raw, 'action', 'actions'))
  const action: IFormAction[] = rawActions.map(convertAction)

  // Warn about unrecognised event codes
  for (const act of action) {
    if (act.event > 21) warnings.push(`Action "${act.name}" has unknown event code ${act.event}`)
  }

  // ── Fill data ──────────────────────────────────────────────────────────────
  const fillData: IFillData[] = arr(pick(raw, 'fillData', 'fill_data', 'fills')).map(convertFillData)

  // ── Variables ──────────────────────────────────────────────────────────────
  const variables: FormVariable[] = arr(pick(raw, 'variables', 'vars')).map(convertVariable)

  // ── SDPost / SDMap ────────────────────────────────────────────────────────
  const sdPost = arr(pick(raw, 'sdPost', 'sd_post', 'posts'))
  const sdMap  = arr(pick(raw, 'sdMap',  'sd_map',  'maps'))

  // ── Form-level events ─────────────────────────────────────────────────────
  const events = extractFormEvents(raw)

  // ── Functions ─────────────────────────────────────────────────────────────
  const rawFns = pick(raw, 'functions')
  const functions = rawFns ? {
    exports: arr(pick(rawFns, 'exports')).map(String),
    code:    str(pick(rawFns, 'code')),
  } : undefined

  // ── Layout ────────────────────────────────────────────────────────────────
  const rawLayout = str(pick(raw, 'layout'), 'default')
  const LAYOUT_MAP: Record<string, IFormBase['layout']> = {
    'single': 'default', 'default': 'default',
    'grid': 'default', 'tab': 'header-tabbed',
    'header': 'header-tabbed', 'headrer': 'header-tabbed',
    'header-tabbed': 'header-tabbed', 'master-detail': 'header-tabbed',
    'header-tabbed-footer': 'header-tabbed-footer',
  }
  const layout = LAYOUT_MAP[rawLayout.toLowerCase()] || 'default'

  // ── Ctrl expressions ──────────────────────────────────────────────────────
  const saveCtrl     = str(pick(raw, 'saveCtrl', 'save_ctrl', 'saveControl'))     || undefined
  const delCtrl      = str(pick(raw, 'delCtrl',  'del_ctrl',  'deleteControl'))   || undefined
  const readonlyCtrl = str(pick(raw, 'readonlyCtrl', 'readonly_ctrl'))            || undefined
  const filterData   = str(pick(raw, 'filterData', 'filter_data', 'filter'))

  // ── Assemble ──────────────────────────────────────────────────────────────
  const schema: IFormBase = {
    version: '3.1',
    name,
    caption,
    id: pick(raw, 'id'),
    tscId: pick(raw, 'tscId', 'tscid'),
    layout,
    viewMode: (str(pick(raw, 'viewMode', 'view_mode'), 'page') as IFormBase['viewMode']),
    mparent: '',
    isSaveAs: false, // always false on import
    advancedMode: bool(pick(raw, 'advancedMode', 'advanced_mode')),
    saveCtrl,
    delCtrl,
    readonlyCtrl,
    filterData,
    documents,
    tables,
    relations,
    action,
    fillData,
    variables,
    sdPost,
    sdMap,
    events,
    buttons: convertButtons(pick(raw, 'buttons')),
    prints: arr(pick(raw, 'prints')).map(String),
    functions,
    // Strip audit fields — server will re-set them on save
    createdby: undefined,
    createdon: undefined,
    updateby: undefined,
    updateon: undefined,
    dcfillData: []
  }

  // ── Post-conversion checks ─────────────────────────────────────────────────
  if (!schema.documents.some(d => !d.asGrid)) {
    warnings.push('No non-grid (header) document found — form may not render correctly')
  }

  const fieldNames = new Set<string>()
  for (const doc of schema.documents) {
    for (const f of doc.fields) {
      if (!f.name) { warnings.push(`Field with id=${f.id} in ${doc.name} has no name`); continue }
      const key = `${doc.name}.${f.name}`
      if (fieldNames.has(key)) warnings.push(`Duplicate field name: ${key}`)
      fieldNames.add(key)
      if (!f.key) warnings.push(`Field ${key} is missing key — a new key has been assigned`)
      if (f.modeOfEntry === 'Select' && !f.sql?.sourceTable && !f.listConfig && !f.listValue) {
        warnings.push(`Select field ${key} has no sql/listConfig/listValue — may not load options`)
      }
      if (f.expression && !f.exprMode) {
        warnings.push(`Field ${key} has expression but no exprMode — defaulting to 'expr'`)
        ;(f as any).exprMode = 'expr'
      }
    }
  }

  for (const rel of schema.relations) {
    if (!rel.srcForm || !rel.mapForm) warnings.push(`Relation id=${rel.id} is missing srcForm or mapForm`)
  }

  return { schema, warnings }
}