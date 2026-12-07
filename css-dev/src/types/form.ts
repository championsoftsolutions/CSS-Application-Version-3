// ── Enums ──────────────────────────────────────────────────────────────────────

export enum FieldType {
  character = 'character',
  numeric   = 'numeric',
  date      = 'date',
  datetime  = 'datetime',
  binary    = 'binary',
}

export enum InputType {
  Input         = 'Input',
  AutoGenerate  = 'AutoGenerate',
  Calculation   = 'Calculation',
  Select        = 'Select',
  MultiSelect   = 'MutiSelect',
  Radio         = 'Radio',
  Fill          = 'Fill',
  Image         = 'Image',
  Attachment    = 'Attachment',
}

export enum ActionEventEnum {
  FORM_INIT         = 0,
  FORM_NEW          = 1,
  FORM_LOAD_BEFORE  = 2,
  FORM_LOAD_AFTER   = 3,
  FORM_DELETE_BEFORE = 4,
  FORM_DELETE_AFTER = 5,
  FORM_SAVE_BEFORE  = 6,
  FORM_SAVE_AFTER   = 7,
  FORM_CLOSE        = 8,
  FIELD_ENTER       = 9,
  FIELD_CHANGE      = 10,
  FIELD_EXIT        = 11,
  TASK_CLICK        = 12,
  PARAMETER_CHANGE  = 13,
  ROW_ENTER         = 14,
  ROW_EXIT          = 15,
  ROW_DELETE        = 16,
  ROW_CHANGE        = 17,
  ROW_ADD           = 18,
  ROW_MOUSE_ENTER   = 19,
  ROW_MOUSE_LEAVE   = 20,
  FIELD_ACTION      = 21,
  OPTION_AFTER_LOAD = 25,  // fired after a Select field's options finish loading
}

export type RelationType = 'seq' | 'fxp' | 'rcx' | 'xp' | 'vxp' | 'fl' | 'fsx' | 'fdx' | 'dsx' | 'ddx' | 'svr'

export enum SQLStatementType { SELECT = 1 }

// ── SQL / Statement types ──────────────────────────────────────────────────────

export interface SQLStatementColumn {
  name: string; fetchType: number; dbType: number; dbTypeName: string
  nullable: boolean; byteSize: number; precision: number; scale: number
}

export interface IStatementObject {
  sql: string; sourceField: string; sourceFieldTSID: string
  dispalyCaption: string; popUpheight: number; popUpwidth: number
  sourceTable: string; searchFields: string[]; displayField: string[]
  fields: string[]; autoSelect: boolean; params: any[]; autoref: boolean; allowNull: boolean
}

// ── Field Relation ─────────────────────────────────────────────────────────────

export interface FieldRelation {
  id: number; srcForm: string; mapForm: string; mapField: string; srcField: string
  srcFieldId: string | number; mapFieldId: string | number
  srcDC: string; mapDC: string; type: RelationType
}

// ── IFieldValidator — a single rule in a field's multi-validator list ──────────
export interface IFieldValidator {
  id: string | number
  name: string             // Validator Name
  triggerType?: string     // when to validate (onSave / onChange / onBlur)
  minimum?: string         // min value (numeric) or min length
  maximum?: string         // max value (numeric) or max length
  whiteSpace?: boolean     // disallow leading/trailing whitespace when true
  pattern?: string         // regex the value must match
  expression?: string      // if(cond,'msg',true) or  cond ? 'msg' : true
  message?: string         // error message (overrides expression's string result)
}

// ── IDbTrigger — a PostgreSQL database-level trigger attached to a form table ──
// The designer stores one or more of these on each IDocumentData.
// When the form is saved (POST/PUT /api/v3/app/form), the server generates
// a PL/pgSQL FUNCTION + TRIGGER and executes it on the app schema.
//
// triggerEvent : BEFORE or AFTER
// triggerOps   : comma-separated INSERT / UPDATE / DELETE
// timing       : FOR EACH ROW or FOR EACH STATEMENT
// body         : PL/pgSQL block body (between BEGIN … END).
//                Use NEW.colname / OLD.colname exactly like Oracle :NEW/:OLD.
//                RAISE EXCEPTION 'msg' replaces Oracle RAISE_APPLICATION_ERROR.
// enabled      : false → trigger is dropped if it already exists (acts as DROP)
export interface IDbTrigger {
  id: string | number
  name: string             // trigger name — used as both function name and trigger name
  triggerEvent: 'BEFORE' | 'AFTER'
  triggerOps: string       // 'INSERT' | 'UPDATE' | 'DELETE' | 'INSERT OR UPDATE' etc.
  timing: 'ROW' | 'STATEMENT'
  body: string             // PL/pgSQL body between BEGIN…END
  enabled: boolean
}

// ── IField ─────────────────────────────────────────────────────────────────────

export interface IField {
  rowSpan?: number
  layout?: { orientation?: 'horizontal' | 'vertical' }
  events: {
    onFieldInit?: string; onFieldInputValueChange?: string; onFieldValueChange?: string
    onFieldInitialValueChange?: string; onFieldMount?: string; onFieldUnmount?: string
    onFieldValidateStart?: string; onFieldValidateSuccess?: string
    onFieldValidateFailed?: string; onFieldValidateEnd?: string
  }
  autoRefresh?: boolean
  key: string
  id: number
  DocumentTsdocId: string | number | undefined
  tscId: string | number | undefined
  name: string
  caption: string
  captionIcon?: string
  fieldType: FieldType
  fieldWidth: number
  fieldDecimal: number
  modeOfEntry: InputType
  defaultValue: any
  hidden: boolean
  readonly: boolean
  allowEmpty: boolean
  allowDuplicate: boolean
  isPII?: boolean   // Personal Identifiable Information — triggers DPDP audit logging
  cindex?: boolean  // Create a database index on this column when the form is saved
  allowPos: boolean
  expression: string | undefined
  validation: string | IFieldValidator[]
  isNew: boolean
  multiLine: boolean
  /** Text-case transform for Input + character (Text) fields. */
  textCase?: 'upper' | 'lower' | 'title'
  wrap: boolean
  camera: boolean
  cameraFacing?: 'front' | 'back' | 'both'
  attachPath: string | undefined
  dateFormat?: string
  allowClear?: boolean
  allowSearch?: boolean
  allowSubButton?: boolean
  grandTotal?: boolean
  displayTotal?: boolean
  noLabel?: boolean
  popDCName?: string
 
  isReference?: boolean
  layoutOrientation?: 'vertical' | 'horizantol'
  falseCaption?: string
  imgUpload: boolean
  /**
   * Grid image fields only: show this photo in the screen's List View as one
   * column holding every row's image.
   */
  showInListView?: boolean
  imageMode?: 'register' | 'verify' | null
  liveDate: boolean
  liveSearch: boolean
  agNumLength?: number
  prefix: string | undefined
  radioGroupList: string[]
  sourceColumn?: string          // Field mode: field name
  seqColumn?: string             // Field mode: field name
  agSourceType?: 'Field' | 'Expression' | 'SQL'   // Single type for both source and sequence
  agSourceExpr?: string
  agSeqExpr?:    string
  agSeparator?:  string
  agSourceSQL?:  string
  agSeqSQL?:     string
  trueCaption?: string
  tableName: string
  dcname: string
  tScreen: string
  fieldchange?: boolean
  fieldCName?: string
  mapfield?: boolean        // true → this field appears in Map tab Target Field list
  saveControl: boolean
  autoSelect?: boolean
  listValue?: string
  apiDataSource?: string
  apiResponeName?: string
  apiColumnName?: string
  fillSource?: string
  fillTarget?: string
  setCarry?: boolean
  colWith?: number
  mColWith?: number   // mobile column span override
  tColWith?: number   // tablet column span override
  group?: string
  groupOrderIndex?: number
  colspan?: number
  colOffset?: number
  row?: number
  rowOffset?: number
  color?: string
  isPassword?: boolean
  applyComma?: boolean   // numeric fields: format with thousand-separator commas (default true)
  isQRReader?: boolean
  qrAlwaysOn?: boolean
  prettyStyle?: boolean
  freeze?: boolean
  isActionOnly?: boolean
  exprMode?: 'none' | 'expr' | 'sql' | 'amountinwords'
  amountCurrency?: string
  isCalculated?: boolean  // true (default): field is readonly, value = expr output. false: expr is default only, user can override
  recalcOnLoad?: boolean  // true: always recalculate expression on record open, ignore stored DB value
  status?: 'new' | 'drop' | 'alter' | 'none' | 'modify'
  dateMode?: 'date' | 'time' | 'datetime' | 'none'
  timeFormat?: 'HH:MM' | 'HH:MM:SS'   // Date Mode = Time: show / enter seconds too (default HH:MM)
  inputType?: 'text' | 'time' | 'week' | 'month'
  selectMode: 'list' | 'sql' | 'api' | 'variable'
  relations: FieldRelation[]
  relatedFields: FieldRelation[]
  sql: IStatementObject
  listConfig?: {
    displayMember: string; valueMember: string
    type: 'list' | 'sql' | 'api' | 'variable'
    listValue: string[]; sql: IStatementObject; variable: string; filterExpression: string
  },
  popevents?: Record<string, string>
}

// ── Container / Group types ────────────────────────────────────────────────────

export type UniqueIdentifier = number | string

export type ContainerItem = {
  id: UniqueIdentifier; name: string
  type: 'text' | 'number' | 'date' | 'select' | 'autogenerated' | 'time' | 'image' | 'qrcode'
      | 'switch' | 'textarea' | 'password' | 'button' | 'fill'
  disabled?: boolean; description?: string; key?: string; field?: IField
}

export type ContainerType = {
  id: UniqueIdentifier; title: string; showTitle?: boolean; collapsible?: boolean
  items: ContainerItem[]; type: string
  cols?: number; mcols?: number; tcols?: number; styles?: string
}

// ── Document ───────────────────────────────────────────────────────────────────

export interface IDocumentData {
  rowControl: string; deleteControl: string; popOpenControl: string
  popOkControl: string; popFooter: string
  id: number | string
  FormTscId: number | undefined
  tsdocId: number | undefined
  allowChanges: boolean; allowDelRow: boolean; allowEmpty: boolean
  allowNewRow: boolean; asGrid: boolean; asPopGrid: boolean; asAutoOpen: boolean
  popSRCDC: string; caption: string; captionIcon?: string; dcNo: number | string; tScreen: string
  tableName: string; name: string; fields: IField[]
  noofCol: number; readonly: boolean; hidden: boolean
  events?: Record<string, string | undefined>
  dbTriggers?: IDbTrigger[]   // PostgreSQL triggers attached to this document's table
  height: number; showTitle: boolean; showTotal: boolean
  tableWidth?: number   // grid table width in % (default 100)
  /** Grid row entry: 'grid' (inline, default) · 'popup' (Add / Edit in a form popup, grid is display only)
   *  · 'both' (inline editing, and Add / Edit can use the popup) */
  rowEntry?: 'grid' | 'popup' | 'both'
  rowEntryCols?: number    // popup form columns (1-4, default 2)
  rowEntryWidth?: number   // popup width in px (default 720)
  mobileCols?: number      // mobile view (< 768px): Row Entry popup columns (1-4, default 1)
  groups: ContainerType[]
  styles?: string
  uniqueFields?: string[]  // field names whose combination must be unique across grid rows
}

// ── Fill Data ──────────────────────────────────────────────────────────────────

export interface IFillMap {
  tScreen: string; fdName: string; srcField: string; tarField: string
  caption: string; footer: 'sum' | 'count' | 'average' | 'none'
  hidden?: boolean
  dataFor?: 'label' | 'value'
  fieldType?: 'character' | 'numeric' | 'date' | ''
  defaultValue?: string
}

export interface IFillData {
  asGrid: any; name: string; autoShow: boolean; hidden: boolean; caption: string
  sql: { sql: string; params: any[]; fields: any[] }
  tScreen: string; tarDCName: string; tarDCNo: number | string
  mSelect: boolean; autoFill: boolean; exeOnSave: boolean
  loadOption: 'click' | 'dblclick'; fillAction: 'append' | 'refill'
  dataMap: IFillMap[]; footer: string
  footerExpr?: string  // expression shown in footer row of fill popup (e.g. sum * 1.18)
  popupWidth?: string  // fill popup width  — px ("760"), % of window ("80%") or vw; empty = 680
  popupHeight?: string // fill popup height — px ("520"), % of window ("70%") or vh; empty = 560
  uniqueKey?: string   // srcField that uniquely identifies a record — used to exclude already-filled rows when fillAction='append'
}

// ── Post / Map types ───────────────────────────────────────────────────────────

export interface PostMapObject {
  sourcedc: string; targetdc: string; sourceField: string; targetField: string
}
export interface PostMapGridObject { dcname: string; rowControl: string; fields: PostMapObject[] }
export interface PostObject {
  postName: string; appName: string; sourcePage: string; basedOn: string
  targetPage: string; postControl?: string; maps: PostMapObject[] | PostMapGridObject[]
}
export interface MDMapField {
  type: 'add' | 'less' | 'increment' | 'decrement' | 'replace'
  sourceField: string; targetField: string
}
export interface MDMapModel {
  name: string; caption: string; sourcePage: string; sourceDcName: string
  sourceMapField: string; appName: string | null; targetPage: string
  targetDcName: string; targetTableName: string; targetMapField: string
  mapControl: string; fields: MDMapField[]
}

// ── Table ──────────────────────────────────────────────────────────────────────

export interface ITable { tableName: string; fields: IField[]; isGrid: boolean }

// ── Form Buttons ───────────────────────────────────────────────────────────────

export interface FormButtons {
  showNew: boolean; showSave: boolean; showPrint: boolean; showDelete: boolean
  showAttachment: boolean; showTask: boolean; showSearch: boolean; showListView: boolean
  showAudit?: boolean
}

// ── Form Variable ──────────────────────────────────────────────────────────────

export interface FormVariable {
  name: string
  value: string | { sql: string; params: any[]; columns: SQLStatementColumn[]; statementType: SQLStatementType }
  type: 'sql' | 'value'
  executeOn: number
}

// ── Form Action ────────────────────────────────────────────────────────────────

export interface IFormAction {
  key: string | null; name: string | null; caption: string | null
  type: 'report' | 'form' | 'field' | 'none'
  event: ActionEventEnum; targetField: string | null; commands: any[]
  /** css-app shows a "please wait" overlay while this action runs */
  showLoading?: boolean
  /** overlay message (default: "<caption>…") */
  loadingText?: string
}

// ── IFormBase ──────────────────────────────────────────────────────────────────

export interface IFormBase {
  /** Visual print designs (css-dev → Print tab). See pages/forms/print/printTypes.ts */
  printDesigns?: any[]
  functions?: { exports: string[]; code: string }
  saveCtrl: string | undefined
  delCtrl: string | undefined
  relations: FieldRelation[]
  tscId?: number
  version: string
  name: string
  caption: string
  captionIcon?: string
  id: number | undefined
  documents: IDocumentData[]
  createdby?: string
  createdon?: Date
  layout: 'default' | 'tabbed' | 'header-tabbed-footer' | 'header-tabbed'  // header-tabbed = legacy alias for tabbed
  mobileLayout?: 'default' | 'headrer' | 'header-tabbed' | 'header-tabbed-footer'
  tabletLayout?: 'default' | 'headrer' | 'header-tabbed' | 'header-tabbed-footer'
  updateby?: string
  updateon?: Date
  mparent: string
  isSaveAs: boolean
  readonlyCtrl: string | undefined
  /** Expression → the text stamped diagonally across the form; empty result = no watermark.
   *  May also return { text, color, opacity, angle, size, border } to set its look per record. */
  watermarkCtrl?: string
  /** Default watermark look as JSON: { color, opacity, angle, size, border } */
  watermarkStyle?: string
  filterData: string
  viewMode: 'page' | 'list'
  action: IFormAction[]
  advancedMode?: boolean
  tables: ITable[]
  sdPost: PostObject[]
  sdMap: MDMapModel[]
  fillData: IFillData[]
  dcfillData:IFillData[]
  buttons: FormButtons
  variables: FormVariable[]
  prints: string[]
  events: Record<string, string>
  auditLog?: boolean  // enable audit trail logging for this form
}

// ── Helpers: default constructors ─────────────────────────────────────────────

let _uid = 1
export const uid = () => _uid++

export const defaultStatementObject = (): IStatementObject => ({
  sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '',
  popUpheight: 400, popUpwidth: 600, sourceTable: '',
  searchFields: [], displayField: [], fields: [],
  autoSelect: false, params: [], autoref: false, allowNull: true,
})

export const defaultField = (tScreen: string, dcname: string): IField => ({
  key: `f_${uid()}`, id: uid(),
  DocumentTsdocId: undefined, tscId: undefined,
  name: 'newfield', caption: 'New Field',
  fieldType: FieldType.character,
  fieldWidth: 20, fieldDecimal: 0,
  modeOfEntry: InputType.Input,
  defaultValue: '', hidden: false, readonly: false,
  allowEmpty: true, allowDuplicate: true, allowPos: false,
  expression: undefined, validation: '', isNew: true,
  multiLine: false, wrap: false, camera: false,
  attachPath: undefined, imgUpload: false,
  liveDate: false, liveSearch: false,
  prefix: undefined, radioGroupList: [],
  tableName: '', dcname, tScreen,
  saveControl: true, selectMode: 'list',
  relations: [], relatedFields: [],
  sql: defaultStatementObject(),
  events: {},
  popevents: {},
  status: 'new',
})

// Group id unique across designer sessions — uid() restarts at 1 on every page
// load, so a group added later could get the id of an existing group (two
// groups sharing one id are drawn mixed up in the designer).
export const groupId = () => `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export const defaultGroup = (): ContainerType => ({
  id: groupId(), title: 'Default Group',
  showTitle: true, collapsible: true, items: [], type: 'group',
  cols: 2,
})

export const defaultDocument = (tScreen: string): IDocumentData => ({
  id: uid(), FormTscId: undefined, tsdocId: undefined,
  rowControl: '', deleteControl: '', popOpenControl: '',
  popOkControl: '', popFooter: '',
  name: `dc${_uid}`, caption: 'Document 1',
  tScreen, tableName: '', dcNo: 1,
  allowChanges: true, allowDelRow: true, allowEmpty: false,
  allowNewRow: true, asGrid: false, asPopGrid: false,
  asAutoOpen: false, popSRCDC: '',
  fields: [], noofCol: 2,
  readonly: false, hidden: false,
  height: 400, showTitle: true, showTotal: false,
  groups: [defaultGroup()],
  dbTriggers: [],
})

export const defaultFormBase = (name: string, caption: string): IFormBase => ({
  name, caption, version: '1.0',
  id: undefined, tscId: undefined,
  layout: 'default', viewMode: 'page',
  saveCtrl: undefined, delCtrl: undefined,
  readonlyCtrl: undefined, filterData: '',
  mparent: '', isSaveAs: false,
  advancedMode: false,
  documents: [], relations: [], action: [],
  tables: [], sdPost: [], sdMap: [], fillData: [],
  buttons: {
    showNew: true, showSave: true, showPrint: false,
    showDelete: true, showAttachment: false,
    showTask: false, showSearch: true, showListView: false,
  },
  variables: [], prints: [], events: {},
  dcfillData: []
})