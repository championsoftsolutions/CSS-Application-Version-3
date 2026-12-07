/**
 * Visual print design — stored in the form schema as `printDesigns: IPrintDesign[]`.
 * All positions and sizes are in millimetres. Font sizes are in points.
 *
 * NOTE: this file is duplicated in css-dev/src/pages/forms/print/printTypes.ts.
 *       Keep both copies identical.
 */

export type PageSize    = 'A4' | 'A5' | 'A3' | 'Letter' | 'Legal' | 'Custom'   // Custom = page.width × page.height
export type Orientation = 'portrait' | 'landscape'
export type Align       = 'left' | 'center' | 'right'
export type VAlign      = 'top' | 'middle' | 'bottom'
export type ValueFormat = 'text' | 'number0' | 'number2' | 'number3' | 'amount' | 'date' | 'words' | 'image'   // image = value is a picture path/URL

export interface IPrintStyle {
  fontSize?:   number        // pt
  bold?:       boolean
  italic?:     boolean
  underline?:  boolean
  align?:      Align
  vAlign?:     VAlign
  color?:      string
  background?: string
  border?:     boolean       // box border around the element
  borderColor?: string
  borderWidth?: number       // px
  padding?:    number        // mm
}

interface IElBase {
  id:    string
  x:     number              // mm, relative to band
  y:     number
  w:     number
  h:     number
  style: IPrintStyle
}
export interface ITextElement  extends IElBase { type: 'text';  text: string }
export interface IFieldElement extends IElBase {
  type: 'field'
  field: string              // header field name (non-grid DC)
  expr?: string              // set → calculated value instead of a field: netamt * 18 / 100, sum(qty * rate)
  label: string
  showLabel: boolean
  labelWidth: number         // mm
  format: ValueFormat
  labelStyle?: ILabelStyle   // the label's own look; unset parts follow the element style
  hideColon?: boolean        // no ":" between label and value
  shape?:  'rect' | 'rounded' | 'circle'   // format 'image': same as an image element
  radius?: number
  fit?:    'contain' | 'cover'
}
/** Style of a field's label (the value keeps the element's style). */
export interface ILabelStyle {
  fontSize?: number; bold?: boolean; italic?: boolean; underline?: boolean; color?: string; align?: Align
}
export interface IImageElement extends IElBase {
  type: 'image'
  src: string          // uploaded picture (data: URL)
  srcField?: string    // OR take the picture path/URL from a field: garimage, dc1.logo, q1.imgpath …
  shape?:   'rect' | 'rounded' | 'circle'   // unset = rect; circle = round (oval when the box is not square)
  radius?:  number     // mm — corner radius of 'rounded' (default 3)
  fit?:     'contain' | 'cover'             // unset = contain (whole picture); cover = fill the shape, edges cropped
}
/** Corner radius of an image element: '50%' (circle), mm (rounded) or 0. */
export const imageRadius = (el: { shape?: string; radius?: number }): number | '50%' =>
  el.shape === 'circle' ? '50%' : el.shape === 'rounded' ? Math.max(0, el.radius ?? 3) : 0
/** QR code — value may contain {{field}} placeholders (e.g. {{docid}} or a URL). */
export interface IQrElement extends IElBase { type: 'qrcode'; value: string; level?: 'L' | 'M' | 'Q' | 'H' }
/** Code 128 barcode — value may contain {{field}} placeholders. */
export interface IBarcodeElement extends IElBase { type: 'barcode'; value: string; showText?: boolean }
export interface ILineElement  extends IElBase {
  type: 'line'
  orientation?: 'h' | 'v'                    // unset (old designs): horizontal when w >= h
  lineStyle?: 'solid' | 'dashed' | 'dotted'
}
/** Is this line vertical? (explicit orientation, else by shape) */
/** Make cells / headers / widths match cols × rows (keeps what is already there). */
export function fitGrid(g: IGridElement): IGridElement {
  const cols = Math.max(1, Math.min(30, Math.round(g.cols || 1))), rows = Math.max(1, Math.min(60, Math.round(g.rows || 1)))
  const cw = Array.from({ length: cols }, (_, i) => g.colWidths?.[i] || 20)
  const headers = Array.from({ length: cols }, (_, i) => g.headers?.[i] ?? `Column ${i + 1}`)
  const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const x = g.cells?.[r]?.[c] ?? { text: '' }
    return x.colSpan && c + x.colSpan > cols ? { ...x, colSpan: cols - c } : x
  }))
  return { ...g, cols, rows, colWidths: cw, headers, cells }
}
export const isVerticalLine = (el: { orientation?: 'h' | 'v'; w: number; h: number }) =>
  el.orientation ? el.orientation === 'v' : el.h > el.w
export interface IBoxElement   extends IElBase { type: 'box' }
/** One cell of a layout table: plain text and/or {{field}} placeholders, with its own look. */
export interface IGridCell {
  text:      string
  align?:    Align
  vAlign?:   VAlign
  bold?:     boolean
  italic?:   boolean
  fontSize?: number          // pt; unset = table font size
  color?:    string
  bg?:       string
  colSpan?:  number          // merge with the cells on the right (they are hidden)
}
/** Layout table: a fixed rows × columns grid (not data rows) — each cell holds text / header fields. */
export interface IGridElement extends IElBase {
  type:        'grid'
  cols:        number
  rows:        number
  colWidths:   number[]      // mm per column (scaled to the element width)
  showHeader:  boolean       // first row = column names
  headers:     string[]      // column names ({{field}} allowed)
  headerBg?:   string
  headerColor?: string
  headerBold?: boolean       // default true
  headerAlign?: Align        // default center
  cells:       IGridCell[][] // [row][col]
  borders:     'all' | 'outer' | 'rows' | 'none'
  borderColor?: string
  rowHeight?:  number        // header / footer table: mm per row (minimum; grows with the text); unset = rows fill the box
}

export type IPrintElement = ITextElement | IFieldElement | IImageElement | IQrElement | IBarcodeElement | ILineElement | IBoxElement | IGridElement
export type ElementType   = IPrintElement['type']

export interface IPrintBand {
  height:   number           // mm
  repeat:   boolean          // header: every page / footer: every page (else only once)
  elements: IPrintElement[]
}

export interface IPrintColumn {
  field:   string
  caption: string
  width:   number            // mm
  align:   Align
  headerAlign?: Align | 'value'   // column caption alignment; empty = center, 'value' = same as the column's align
  stackFields?: string[]    // more values shown under the main value in the same cell (like report Stacked values)
  stackSep?: string         // split the main value on this text (e.g. ~) → each part on its own line
  expr?: string             // calculated column: e.g. qty * rate, round(amount * 5 / 100, 2) — field is then just its key
  format:  ValueFormat
  total:   boolean
  /** Same value on consecutive rows: unset = print on every row; 'merge' = one cell spanning those rows;
   *  'noRepeat' = print on the first row only. A run also ends where such a column on its left changes. */
  sameValue?: 'merge' | 'noRepeat'
}

/** Cross-tab (matrix): rows = rowFields, columns = distinct values of colField, cells = values. */
export type CrossAgg = 'sum' | 'count' | 'avg' | 'min' | 'max'
export interface ICrossValue { field: string; caption: string; agg: CrossAgg; format: ValueFormat }
export interface ICrossTab {
  rowFields:  { field: string; caption: string; width: number }[]
  colField:   string
  colCaption?: string                         // caption above the column values (e.g. SIZES)
  colOrder:   'data' | 'asc' | 'desc' | 'field'
  colOrderField?: string                      // colOrder 'field': sort columns by this (e.g. size sequence)
  rowOrder?:  'data' | 'asc'                  // rows as they come, or sorted A→Z
  values:     ICrossValue[]                   // several → stacked in each row (Order Qty / Prod Qty)
  cellWidth:  number                          // mm per column value
  captionWidth: number                        // mm of the value-caption column (when values > 1)
  totalWidth: number                          // mm of the row-total column
  rowTotals:  boolean                         // Total column at the right
  colTotals:  boolean                         // Grand Total rows at the bottom
  totalCaption: string
  grandCaption: string
}

export interface IPrintTable {
  id?:         string
  dc:          string        // grid / pop-grid DC name (e.g. dc2)
  kind?:       'list' | 'crosstab' | 'layout'   // default list; layout = fixed rows × columns (text / header fields), no data rows
  layout?:     IGridElement  // kind 'layout': the grid (x / y unused; rowHeight = minimum row height)
  placement?:  'body' | 'footerAbove' | 'footerBelow' | 'footerSide' | 'footerAt'   // body (default) or in the footer: above / below / beside its fields / at X,Y
  footerX?:    number        // mm — placement 'footerAt': position inside the footer band
  footerY?:    number
  crosstab?:   ICrossTab
  title?:      string        // optional caption printed above the table ({{…}} allowed)
  titleBold?:  boolean
  titleFontSize?: number     // pt
  titleItalic?:    boolean
  titleUnderline?: boolean
  titleAlign?:     Align                                   // default left
  titleBorder?:    'none' | 'all' | 'bottom' | 'topBottom' // line around / under the title (default none)
  titleBorderColor?: string
  titleBg?:        string
  titleColor?:     string
  gapBefore?:  number        // mm of space above the table
  width?:      number        // mm; default = full content width
  x?:          number        // mm from the left margin — the first table of a row (a table beside another uses gapLeft)
  sameRow?:    boolean       // print BESIDE the previous table (side by side) instead of below it
  gapLeft?:    number        // mm between this table and the one on its left (sameRow)
  hideWhenEmpty?: boolean    // no rows → print nothing (no title, no header). Default true
  pageBreakBefore?: boolean  // body table: start a NEW PAGE before it (ignored for the first table)
  autoFit?:       boolean    // column widths from the printed data (text gets room, short columns narrow); off = the Width (mm) of each column
  rowsPerPage?:   number     // 0/undefined = as many as fit; N = page break after every N rows
  fillBlankRows?: boolean    // with rowsPerPage: pad the last page with empty rows up to N
  blankRowLines?: 'columns' | 'all' | 'none'   // lines in those blank rows (default: column lines only)
  pageTotals?:    boolean    // with rowsPerPage + totals: a total row at the end of every page
  pageTotalLabel?: string    // label of that row (default "Page Total")
  columns:     IPrintColumn[]
  /** Group by a column (like the form grid DC's group totals): consecutive rows with the same value
   *  form a group — a header row with the value before it, a total row "<label> : <value>" after it
   *  (Σ columns summed). Rows should come sorted by that column. */
  groupKey?:        string     // field; empty = no grouping
  groupHeader?:     boolean    // header row with the group value (default true)
  groupFooter?:     boolean    // total row after each group (default true)
  groupTotalLabel?: string     // default "Total"
  // group header row look
  groupHeaderAlign?:    Align                                      // default left
  groupHeaderBorder?:   'table' | 'all' | 'bottom' | 'none'        // default 'table' = like the table's borders
  groupHeaderBg?:       string                                     // default #f3f4f6
  groupHeaderColor?:    string                                     // default #000
  groupHeaderStyle?:    'normal' | 'bold' | 'italic' | 'bold italic'   // default bold
  groupHeaderFontSize?: number                                     // pt; default = table font size
  showSerial:  boolean
  serialCaption: string
  showTotals:  boolean
  totalLabel:  string
  borders:     'all' | 'rows' | 'none'
  fontSize:    number        // pt
  headerBg:    string
  headerColor: string
  headerBold:  boolean
  rowHeight:   number        // mm (minimum)
  skipEmptyRows: boolean
}

/**
 * SQL used by a print design (SELECT only). Parameters: :recordid, or any header field
 * of the form (:docid, :ename → the selected option's id). Results:
 *   {{name.column}}         → column of the FIRST row (text / field elements)
 *   table source "sql:name" → all rows as a detail table
 */
export interface IPrintQuery {
  id:      string
  name:    string                       // identifier, e.g. q1, company, sizes
  sql:     string
  sample?: Record<string, string>       // designer-only test values for the parameters
}

/** :param names used in a SQL text (ignores strings, ::casts and :=). */
export function sqlParamNames(sql: string): string[] {
  const out = new Set<string>()
  const noStr = String(sql ?? '').replace(/'(?:[^']|'')*'/g, "''")
  const re = /(^|[^:\w]):([A-Za-z_]\w*)(?!\s*=)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(noStr))) out.add(m[2])
  return [...out]
}

/**
 * Labels mode: one label per row of a data source (grid DC, pop-up grid or SQL),
 * laid out `cols` across, as many rows as fit on the page. The label's content is
 * `design.label` (a band: free-positioned elements). In a label, {{field}} and field
 * elements read the ROW first, then the form header — e.g. {{bundleno}}, {{iono}}.
 */
export interface ILabelSheet {
  source:  string            // dc name, or 'sql:<query name>'
  width:   number            // mm (height = design.label.height)
  cols:    number            // labels across
  gapX:    number            // mm between labels (horizontal)
  gapY:    number            // mm between labels (vertical)
  border:  'none' | 'dashed' | 'solid'   // cut lines
  copies?: number            // labels per row (default 1)
  copiesField?: string       // OR number of copies from a row field (e.g. noofbundles)
}

/**
 * Line printed in the page margin of EVERY page (browser page-margin boxes).
 * Texts may use {{page}}, {{pages}}, {{printedBy}}, {{printedAt}}, {{today}} and any {{field}}.
 */
export interface IPageStamp {
  enabled:   boolean
  position:  'bottom' | 'top'
  left:      string
  center:    string
  right:     string
  fontSize?: number        // pt
  color?:    string
}

/** Watermark on every printed page: text ({{field}} allowed) or an uploaded image. */
export interface IWatermark {
  enabled:  boolean
  kind:     'text' | 'image'
  text?:    string            // e.g. DRAFT, COPY, {{status}}
  image?:   string            // data: URL
  fontSize?: number           // pt (text)
  size?:    number            // % of page width (image)
  color?:   string
  opacity?: number            // 0.02 – 1
  angle?:   number            // degrees, e.g. -35
}

export interface IPrintDesign {
  id:          string
  name:        string
  caption:     string
  page: {
    size:        PageSize
    width?:      number        // mm — only for size 'Custom' (as printed; orientation not applied)
    height?:     number        // mm — only for size 'Custom'
    orientation: Orientation
    margin:      { top: number; right: number; bottom: number; left: number }
  }
  fontFamily:  string
  fontSize:    number        // pt default
  header:      IPrintBand
  tables:      IPrintTable[] // printed one after another between header and footer
  queries?:    IPrintQuery[] // extra SQL data (see IPrintQuery)
  watermark?:  IWatermark    // printed across every page
  pageStamp?:  IPageStamp    // page no. / printed at / printed by on every page
  mode?:       'report' | 'labels'   // labels = one label per data row (see ILabelSheet)
  label:       IPrintBand           // the label layout (labels mode; normalizeDesign fills it for old designs)
  labelSheet?: ILabelSheet
  /** @deprecated single table of older designs — normalizeDesign() moves it into `tables` */
  table?:      IPrintTable | null
  footer:      IPrintBand
  /** BUNDLE: when an array, this entry has no layout of its own — it prints the designs whose ids
   *  are listed (in this order) one after another as ONE document (e.g. a Personal File). */
  bundle?:     string[]
  updatedAt?:  string
}

export const PAGE_MM: Record<Exclude<PageSize, 'Custom'>, { w: number; h: number }> = {
  A4:     { w: 210,   h: 297 },
  A5:     { w: 148,   h: 210 },
  A3:     { w: 297,   h: 420 },
  Letter: { w: 215.9, h: 279.4 },
  Legal:  { w: 215.9, h: 355.6 },
}

/** Custom page limits (mm) */
export const CUSTOM_MIN = 30, CUSTOM_MAX = 1200

export function pageDims(d: IPrintDesign) {
  let w: number, h: number
  if (d.page.size === 'Custom') {
    const c = (v: any, def: number) => Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, Number(v) || def))
    w = c(d.page.width, 210); h = c(d.page.height, 297)
  } else {
    const p = PAGE_MM[d.page.size as Exclude<PageSize, 'Custom'>] ?? PAGE_MM.A4
    const land = d.page.orientation === 'landscape'
    w = land ? p.h : p.w
    h = land ? p.w : p.h
  }
  const m = d.page.margin
  return { pageW: w, pageH: h, contentW: +(w - m.left - m.right).toFixed(2), contentH: +(h - m.top - m.bottom).toFixed(2) }
}

export const uidP = () => Math.random().toString(36).slice(2, 10)

export function newDesign(name = 'print1'): IPrintDesign {
  return {
    id: uidP(), name, caption: 'Print',
    page: { size: 'A4', orientation: 'portrait', margin: { top: 10, right: 10, bottom: 10, left: 10 } },
    fontFamily: 'Arial, Helvetica, sans-serif', fontSize: 10,
    header: { height: 60, repeat: true,  elements: [] },
    tables: [], queries: [],
    mode: 'report', label: { height: 40, repeat: false, elements: [] },
    labelSheet: { source: '', width: 62, cols: 3, gapX: 3, gapY: 3, border: 'dashed', copies: 1 },
    footer: { height: 40, repeat: false, elements: [] },
  }
}

/** Older designs had one `table`; current ones have `tables[]`. Safe to call repeatedly. */
export function normalizeDesign(d: IPrintDesign): IPrintDesign {
  if (!d) return d
  const tables = Array.isArray(d.tables) ? d.tables : (d.table ? [d.table] : [])
  return {
    ...d,
    mode:       d.mode ?? 'report',
    label:      d.label ?? { height: 40, repeat: false, elements: [] },
    labelSheet: { source: '', width: 62, cols: 3, gapX: 3, gapY: 3, border: 'dashed', copies: 1, ...(d.labelSheet ?? {}) },
    tables:  tables.map(t => ({ ...t, id: t.id || uidP() })),
    queries: (Array.isArray(d.queries) ? d.queries : []).map(q => ({ ...q, id: q.id || uidP() })),
    table:   null,
  }
}

/** Tables grouped into rows: a table with sameRow joins the row of the table before it — only when both
 *  print in the same place (body / footer …). A row takes its first table's placement, so a body table
 *  beside a footer table never printed, and a footer table beside a body table printed twice. */
export function tableRows(tables: IPrintTable[]): { t: IPrintTable; i: number }[][] {
  const rows: { t: IPrintTable; i: number }[][] = []
  const place = (t: IPrintTable) => t.placement ?? 'body'
  tables.forEach((t, i) => {
    const prev = rows[rows.length - 1]
    if (t.sameRow && prev && place(prev[prev.length - 1].t) === place(t)) prev.push({ t, i })
    else rows.push([{ t, i }])
  })
  return rows
}

/** Label grid for a page: how many fit across / down (always at least 1×1). */
export function labelGrid(d: IPrintDesign) {
  const { contentW, contentH } = pageDims(d)
  const ls = d.labelSheet!, h = d.label?.height ?? 40
  const fitCols = Math.max(1, Math.floor((contentW + ls.gapX) / (ls.width + ls.gapX)))
  const cols = Math.max(1, Math.min(ls.cols || 1, fitCols))
  const rows = Math.max(1, Math.floor((contentH + ls.gapY) / (h + ls.gapY)))
  return { cols, rows, perPage: cols * rows, fitCols }
}