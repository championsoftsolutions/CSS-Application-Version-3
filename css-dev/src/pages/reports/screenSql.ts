// ── screenSql.ts ─────────────────────────────────────────────────────────────
// Build a report SELECT from a screen (form) definition, the same way the
// app's List View does: reference fields are resolved through a LEFT JOIN so
// the report shows the label, not the raw FK bigint.
//
// Conventions copied from css-app:
//   form/layout/ListViewMode.tsx  — reference joins, master table / pk naming
//   form/layout/SearchDialog.tsx  — grid DC joins (t1."<master>id" = g."<master>id")

export interface ScreenSqlOptions {
  /** Only fields with Allow Empty = false (the screen's mandatory fields). */
  mandatoryOnly?: boolean
  /** Also pull columns from grid DCs, joined to the master. */
  includeGrids?: boolean
  /**
   * Which grid DCs to join, by DC name. Undefined / null = every grid DC.
   * An empty array joins none. The master DC is always included.
   */
  includeDocs?: string[] | null
  /** Append createdby / createdon / updateby / updateon. */
  includeAudit?: boolean
  /**
   * false = take only the master key from the header DC, not its other fields.
   * Used for a Sub Report query, where the header columns already sit in the
   * main report and only the link column is needed.
   */
  headerFields?: boolean
}

/**
 * A grid field with Allow Sub Button on — in the form it opens a sub-grid
 * popup, and a report turns it into the column that opens that sub report.
 */
export interface SubButtonField { field: string; caption: string; opensDc: string; inDc: string }

/** Every Allow Sub Button field of the screen, with the DC each one opens. */
export function subButtons(form: any): SubButtonField[] {
  const docs: any[] = (Array.isArray(form?.documents) && form.documents.length)
    ? form.documents
    : (Array.isArray(form?.tables) ? form.tables : [])
  const out: SubButtonField[] = []
  for (const d of docs) {
    for (const f of (d?.fields ?? [])) {
      const opens = String(f?.popDCName ?? '').trim()
      if (!f?.allowSubButton || !opens) continue
      out.push({
        field: String(f.name ?? '').trim(),
        caption: String(f.caption ?? '').trim() || String(f.name ?? ''),
        opensDc: opens,
        inDc: String(d?.name ?? '').trim(),
      })
    }
  }
  return out.filter(x => x.field)
}

/** One data container of a screen, for the DC picker. */
export interface ScreenDoc {
  name: string
  caption: string
  table: string
  isGrid: boolean
  /** Opened from another DC (sub-grid / pop grid). */
  isPop: boolean
  /** The DC a sub-grid hangs off, when it names one. */
  parent: string
  fieldCount: number
}

/** One column pair of a Sub Report link. */
export interface SubLinkPair { master: string; sub: string }

/**
 * How a Sub Report's rows find their master row.
 *
 * The master key is ALWAYS part of it: a sub-grid's row link (subkey<parent> /
 * subno<sub>) restarts at 1 in every voucher, so matching on that alone would
 * pull in rows belonging to other vouchers. When the parent DC is part of the
 * main report the pair is added on top, pinning each detail row to one line.
 */
export function subLink(form: any, subDc: string, mainDcs: string[]): SubLinkPair[] {
  const docs: any[] = (Array.isArray(form?.documents) && form.documents.length)
    ? form.documents
    : (Array.isArray(form?.tables) ? form.tables : [])
  const master = docs.find(d => !isGridDoc(d))
  const pk = `${String(master?.tableName ?? '').toLowerCase()}id`
  const out: SubLinkPair[] = [{ master: pk, sub: pk }]
  const doc = docs.find(d => String(d?.name ?? '').toLowerCase() === String(subDc).toLowerCase())
  const parent = doc ? parentDcOf(doc, docs) : ''
  const inMain = mainDcs.some(n => n.toLowerCase() === parent.toLowerCase())
  if (parent && inMain && safeId(`subkey${parent}`) && safeId(`subno${subDc}`))
    out.push({ master: `subkey${parent}`.toLowerCase(), sub: `subno${subDc}`.toLowerCase() })
  return out
}

/** The screen's data containers, master first — what the DC picker lists. */
export function listDocs(form: any): ScreenDoc[] {
  const docs: any[] = (Array.isArray(form?.documents) && form.documents.length)
    ? form.documents
    : (Array.isArray(form?.tables) ? form.tables : [])
  const out = docs.map(d => ({
    name: String(d?.name ?? d?.tableName ?? '').trim(),
    caption: String(d?.caption ?? '').trim(),
    table: String(d?.tableName ?? '').trim(),
    isGrid: isGridDoc(d),
    isPop: d?.asPopGrid === true || d?.asPopGrid === 'true',
    parent: String(d?.popSRCDC ?? '').trim(),
    fieldCount: Array.isArray(d?.fields) ? d.fields.length : 0,
  })).filter(d => d.name || d.table)
  // master (non-grid) first, then grids in designer order
  return [...out.filter(d => !d.isGrid), ...out.filter(d => d.isGrid)]
}

/** What the screen knows about a generated column — used to seed the report's Column tab. */
export interface ScreenColMeta {
  caption: string
  /** Field's Decimal, for numeric fields only. */
  decimal?: number
  /** The screen says this field is numeric (fieldType === 'numeric'). */
  isNumeric: boolean
  /**
   * The field is hidden on the form. The column is still selected — reports
   * use hidden columns in expressions, filters and Group By — but it starts
   * with Hidden ticked so it does not show in the grid.
   */
  hidden: boolean
}

export interface ScreenSqlResult {
  sql: string
  /** Generated column name → what the screen's field says about it. */
  meta: Record<string, ScreenColMeta>
  /** Human-readable notes: skipped DCs, renamed duplicates, … */
  notes: string[]
}

const q = (id: string) => `"${id}"`
/** Cross-schema tables (accountsweb.master) must stay unquoted. */
const tbl = (name: string) => (name.includes('.') ? name.toLowerCase() : q(name.toLowerCase()))

const isGridDoc = (d: any) => d?.asGrid === true || d?.asGrid === 'true' || d?.isGrid === true || d?.isGrid === 'true'

/** The column a reference field should display (not the FK it stores). */
function refDisplayCol(f: any, refPk: string): string {
  const fields: string[] = Array.isArray(f?.sql?.fields) ? f.sql.fields : []
  const disp: string[] = Array.isArray(f?.sql?.displayField) ? f.sql.displayField : []
  // ListViewMode: fields[1] is the label when the statement selects id + label
  if (fields.length > 1) return String(fields[1]).toLowerCase()
  if (disp.length) return String(disp[0]).toLowerCase()
  if (fields.length) return String(fields[0]).toLowerCase()
  return refPk
}

const isReferenceField = (f: any) =>
  !!(f?.isReference && f?.sql?.sourceTable && f?.sql?.sourceField)

const safeId = (s: any) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(s ?? ''))

/** subkey<dc> / subno<dc> are the platform's internal row-link keys. */
const isLinkKey = (name: string) => /^(subno|subkey)/i.test(name)

/**
 * The DC a sub-grid hangs off. The screen records it as `popSRCDC`; older
 * screens only have the parent's field pointing back with `popDCName`.
 */
function parentDcOf(doc: any, allDocs: any[]): string {
  const direct = String(doc?.popSRCDC ?? '').trim()
  if (direct) return direct
  const owner = allDocs.find(p =>
    p !== doc && (p?.fields ?? []).some((f: any) => String(f?.popDCName ?? '').trim() === String(doc?.name ?? '').trim()))
  return owner ? String(owner.name ?? '').trim() : ''
}

/**
 * Table Partition, as the server reports it in `partitionActive` — only set
 * when the tables really are partitioned.
 *   { field: 'finyear', cols: { purord: 'finyear', purorddtl: 'finyeardc2' } }
 * Each grid carries its own copy of the header's partition value, so matching
 * it in the join lets PostgreSQL read one partition instead of them all.
 */
function partitionInfo(form: any): { field: string; colOf: (table: string) => string | null } | null {
  const pa = form?.partitionActive
  if (!pa?.field || !safeId(pa.field)) return null
  const cols: Record<string, string> = pa.cols ?? {}
  const lower: Record<string, string> = {}
  for (const [k, v] of Object.entries(cols)) lower[String(k).toLowerCase()] = String(v)
  return {
    field: String(pa.field),
    colOf: (table: string) => {
      const c = lower[String(table).toLowerCase()]
      return c && safeId(c) ? c : null
    },
  }
}

export function buildScreenSql(form: any, opts: ScreenSqlOptions = {}): ScreenSqlResult {
  const { mandatoryOnly = true, includeGrids = true, includeAudit = false, includeDocs, headerFields = true } = opts
  const notes: string[] = []
  const meta: Record<string, ScreenColMeta> = {}

  // The server returns IFormBase.documents; some older payloads use .tables
  const docs: any[] = (Array.isArray(form?.documents) && form.documents.length)
    ? form.documents
    : (Array.isArray(form?.tables) ? form.tables : [])
  if (!docs.length) return { sql: '', meta, notes: ['This screen has no data containers.'] }

  const headerDocs = docs.filter(d => !isGridDoc(d))
  const gridDocs   = docs.filter(isGridDoc)
  const master     = headerDocs[0]
  if (!master?.tableName) return { sql: '', meta, notes: ['No master (non-grid) data container found.'] }

  const masterTbl = String(master.tableName).toLowerCase()
  const pk = `${masterTbl}id`

  // The master key is selected so links / drill-downs have a row id, but it is
  // never report content — start it hidden.
  const selectParts: string[] = [`t1.${q(pk)} AS ${q(pk)}`]
  const joinParts: string[] = []
  const used = new Set<string>([pk])
  meta[pk] = { caption: pk, isNumeric: false, hidden: true }
  let refIdx = 1, gridIdx = 1, partMatched = 0
  const part = partitionInfo(form)

  /** Pick the fields of one DC that belong in the report. */
  const pickFields = (doc: any): any[] => {
    const out: any[] = []
    for (const f of (doc?.fields ?? [])) {
      const name = String(f?.name ?? '').trim()
      if (!name || name.toLowerCase() === 'recid') continue
      if (f.saveControl === false) continue                       // not stored in the table
      if (f.imgUpload || f.modeOfEntry === 'Image') continue      // images are not report columns
      if (mandatoryOnly && f.allowEmpty !== false) continue        // Allow Empty = false only
      out.push(f)
    }
    return out
  }

  /**
   * Alias a column uniquely — two DCs may both have `remarks` — and record what
   * the screen knows about it. A reference field shows the looked-up label, so
   * it is never numeric however the FK column is typed.
   */
  const alias = (f: any, isRef: boolean, forceHidden = false) => {
    const name = String(f.name)
    let a = name.toLowerCase()
    if (used.has(a)) {
      let n = 2
      while (used.has(`${a}_${n}`)) n++
      notes.push(`"${name}" appears in more than one DC — the later one is aliased as "${a}_${n}".`)
      a = `${a}_${n}`
    }
    used.add(a)
    const numeric = !isRef && String(f.fieldType ?? '').toLowerCase() === 'numeric'
    meta[a] = {
      caption: String(f.caption ?? '').trim() || name,
      isNumeric: numeric,
      hidden: forceHidden || f.hidden === true || f.hidden === 'true',
      ...(numeric && Number.isFinite(Number(f.fieldDecimal)) ? { decimal: Number(f.fieldDecimal) } : {}),
    }
    return a
  }

  // Every <tablename>id on this form — the master key, each grid's own key and
  // the FK a grid carries back to the master. All plumbing, none of it report
  // content, so they are selected but start hidden.
  const keyCols = new Set<string>(
    docs.map(d => `${String(d?.tableName ?? '').toLowerCase()}id`).filter(k => k !== 'id')
  )

  /** Emit SELECT + JOIN for every field of a DC under the given table alias. */
  const emit = (doc: any, tAlias: string) => {
    for (const f of pickFields(doc)) {
      const name = String(f.name)
      const isRef = isReferenceField(f)
      // key columns and the subkey/subno row-link keys are plumbing, not content
      const col = alias(f, isRef, keyCols.has(name.toLowerCase()) || isLinkKey(name))
      if (isRef) {
        const refTable = String(f.sql.sourceTable)
        const refPk = String(f.sql.sourceField).toLowerCase()
        const disp = refDisplayCol(f, refPk)
        const rA = `r${refIdx++}`
        joinParts.push(`LEFT JOIN ${tbl(refTable)} ${rA} ON ${tAlias}.${q(name)} = ${rA}.${q(refPk)}`)
        selectParts.push(`${rA}.${q(disp)} AS ${q(col)}`)
      } else {
        selectParts.push(`${tAlias}.${q(name)} AS ${q(col)}`)
      }
    }
  }

  // Master DC, then any other header DCs (they share the master table).
  // A Sub Report query skips them — it only needs the key to link back.
  if (headerFields) {
    emit(master, 't1')
    for (const d of headerDocs.slice(1)) {
      if (String(d.tableName ?? '').toLowerCase() === masterTbl) emit(d, 't1')
      else notes.push(`Header DC "${d.name ?? d.tableName}" uses a different table and was skipped.`)
    }
  }

  // Grid DCs join back on the master's pk column, which they carry as an FK
  if (includeGrids) {
    // DC picker: undefined = every grid, otherwise only the named ones
    const wanted = Array.isArray(includeDocs)
      ? new Set(includeDocs.map(n => String(n).toLowerCase()))
      : null
    const chosen = wanted
      ? gridDocs.filter(g => wanted.has(String(g.name ?? '').toLowerCase()) || wanted.has(String(g.tableName ?? '').toLowerCase()))
      : gridDocs
    // A sub-grid must be joined after the DC it hangs off, so its parent's
    // alias exists. Order the picks parent-first; anything whose parent was not
    // picked falls back to the master key.
    const chosenNames = new Set(chosen.map(g => String(g.name ?? '').toLowerCase()))
    const ordered: any[] = []
    const queued = [...chosen]
    while (queued.length) {
      const before = queued.length
      for (let i = 0; i < queued.length; i++) {
        const g = queued[i]
        const par = parentDcOf(g, docs).toLowerCase()
        const waiting = par && chosenNames.has(par) && !ordered.some(o => String(o.name ?? '').toLowerCase() === par)
        if (!waiting) { ordered.push(...queued.splice(i, 1)); i-- }
      }
      if (queued.length === before) { ordered.push(...queued.splice(0)) }   // cycle — give up gracefully
    }

    // two grids of the same voucher multiply each other — say so before it surprises anyone
    const siblings = ordered.filter(g => {
      const par = parentDcOf(g, docs).toLowerCase()
      return !par || !chosenNames.has(par)
    })
    if (siblings.length > 1)
      notes.push(`${siblings.length} grid DCs are joined side by side, so their rows multiply (3 items × 2 charges = 6 rows). Pick one unless you really want every combination.`)

    const aliasOfDc = new Map<string, string>()   // DC name (lower) → table alias
    for (const g of ordered) {
      const gTbl = String(g.tableName ?? '').toLowerCase()
      if (!gTbl) continue
      const fields = pickFields(g)
      if (!fields.length) continue
      const gA = `g${gridIdx++}`
      const gName = String(g.name ?? '').trim()

      // Every grid row belongs to a voucher, so the master key is always part
      // of the join. A sub-grid adds the platform's row link on top:
      //   sub."subno<subDc>" = parent."subkey<parentDc>"
      // (GridDocumentView.tsx uses the same pair). The row link alone is not
      // enough — subkey values restart per voucher, so without the master key
      // a sub row would also match rows of other vouchers.
      const parName = parentDcOf(g, docs)
      const parAlias = parName ? aliasOfDc.get(parName.toLowerCase()) : undefined
      let on = `t1.${q(pk)} = ${gA}.${q(pk)}`
      if (parName && parAlias && safeId(`subno${gName}`) && safeId(`subkey${parName}`)) {
        on += ` AND ${parAlias}.${q(`subkey${parName}`.toLowerCase())} = ${gA}.${q(`subno${gName}`.toLowerCase())}`
      } else if (parName) {
        notes.push(`"${g.caption || gName}" is a sub-grid of "${parName}", which is not selected — it is joined on the voucher key alone, so its rows are not tied to one ${parName} line.`)
      }
      // partitioned form: also match the grid's copy of the header's partition
      // value (finyeardc2 = t1.finyear) — true for every real row, and it lets
      // PostgreSQL read just that partition
      const pcol = part?.colOf(gTbl)
      const pJoin = pcol ? ` AND ${gA}.${q(pcol)} = t1.${q(part!.field)}` : ''
      joinParts.push(`LEFT JOIN ${q(gTbl)} ${gA} ON ${on}${pJoin}`)
      if (pcol) partMatched++
      aliasOfDc.set(gName.toLowerCase(), gA)
      emit(g, gA)
    }
    if (gridIdx > 1)
      notes.push('A grid DC is joined, so every header value repeats once per detail row — that is what a detail report wants, but use Group By on the header columns for a summary.')
  }

  if (includeAudit) {
    for (const c of ['createdby', 'createdon', 'updateby', 'updateon']) {
      if (used.has(c)) continue
      used.add(c)
      selectParts.push(`t1.${q(c)} AS ${q(c)}`)
    }
  }

  if (selectParts.length === 1 && headerFields) {
    notes.push(mandatoryOnly
      ? 'No field on this screen has Allow Empty = false. Switch to "All fields".'
      : 'This screen has no stored fields.')
  }

  // tsid is set server-side to the form name — the same filter List View uses
  const formName = String(form?.name ?? '').trim()
  const where: string[] = []
  if (formName) where.push(`t1."tsid" = '${formName.replace(/'/g, "''")}'`)

  // The form's "ListView / Search filter" names a parameter holding the current
  // partition value. Carrying it into the report as :param keeps the read on one
  // partition; define it in the Parameter tab (default e.g. {login_finyear}).
  const filterVar = String(form?.partition?.filterVar ?? '').trim()
  if (part && filterVar && safeId(filterVar)) {
    where.push(`t1.${q(part.field)} = :${filterVar}`)
    notes.push(`Partitioned by "${part.field}" — added the filter t1."${part.field}" = :${filterVar}. Define ${filterVar} in the Parameter tab (the screen uses it as the ListView filter).`)
  } else if (part) {
    notes.push(`Partitioned by "${part.field}" — add a WHERE on t1."${part.field}" so the report reads one partition instead of all of them.`)
  }
  if (partMatched)
    notes.push(`${partMatched} grid join also matches the partition column, so PostgreSQL can skip the other partitions.`)

  const sql = [
    'SELECT ' + selectParts.join(',\n       '),
    `FROM ${q(masterTbl)} t1`,
    ...joinParts,
    ...(where.length ? [`WHERE ${where.join('\n  AND ')}`] : []),
    `ORDER BY t1.${q(pk)} DESC`,
  ].join('\n')

  return { sql, meta, notes }
}