// ── SQL helpers for the SQL Editor ───────────────────────────────────────────
// Statement splitting, classification and small formatting utilities.

export interface Stmt { sql: string; start: number; end: number }

/**
 * Split a script into statements on `;`, ignoring semicolons that sit inside
 * string literals, quoted identifiers, line / block comments or PostgreSQL
 * dollar-quoted bodies ($$ … $$ / $tag$ … $tag$).
 * `start` / `end` are offsets into the original text so the caller can
 * highlight the statement it ran.
 */
export function splitStatements(text: string): Stmt[] {
  const out: Stmt[] = []
  const n = text.length
  let i = 0, stmtStart = 0

  const push = (end: number) => {
    const raw = text.slice(stmtStart, end)
    if (raw.trim()) out.push({ sql: raw.trim(), start: stmtStart, end })
  }

  while (i < n) {
    const ch = text[i], next = text[i + 1]

    // -- line comment
    if (ch === '-' && next === '-') { while (i < n && text[i] !== '\n') i++; continue }
    // /* block comment */ (not nested — good enough for every dialect we target)
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    // 'string literal'  ('' escapes a quote)
    if (ch === "'") {
      i++
      while (i < n) {
        if (text[i] === "'") { if (text[i + 1] === "'") { i += 2; continue } i++; break }
        i++
      }
      continue
    }
    // "quoted identifier"
    if (ch === '"') {
      i++
      while (i < n) {
        if (text[i] === '"') { if (text[i + 1] === '"') { i += 2; continue } i++; break }
        i++
      }
      continue
    }
    // $$ … $$  /  $tag$ … $tag$   (PostgreSQL function bodies)
    if (ch === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i))
      if (m) {
        const tag = m[0]
        const close = text.indexOf(tag, i + tag.length)
        i = close === -1 ? n : close + tag.length
        continue
      }
    }
    if (ch === ';') { push(i); i++; stmtStart = i; continue }
    i++
  }
  push(n)
  return out
}

/** The statement containing `offset` (falls back to the last one before it). */
export function statementAt(text: string, offset: number): Stmt | null {
  const list = splitStatements(text)
  if (!list.length) return null
  for (const s of list) if (offset >= s.start && offset <= s.end) return s
  // cursor sits after the final `;` → use the last statement
  return list[list.length - 1]
}

/** Strip leading comments / blank lines so the first keyword can be read. */
function firstKeyword(sql: string): string {
  let s = sql.trim()
  // drop leading comments
  for (;;) {
    if (s.startsWith('--')) { const nl = s.indexOf('\n'); if (nl === -1) return ''; s = s.slice(nl + 1).trim(); continue }
    if (s.startsWith('/*')) { const e = s.indexOf('*/'); if (e === -1) return ''; s = s.slice(e + 2).trim(); continue }
    break
  }
  const m = /^[A-Za-z_]+/.exec(s)
  return m ? m[0].toLowerCase() : ''
}

/** true when the statement returns rows (goes to /selectparam). */
export function isSelect(sql: string): boolean {
  const kw = firstKeyword(sql)
  if (kw === 'select' || kw === 'with' || kw === 'table' || kw === 'values') return true
  // "explain select …" also returns rows
  if (kw === 'explain' || kw === 'show' || kw === 'describe' || kw === 'desc') return true
  return false
}

/** Label for the message log: SELECT · INSERT · CREATE TABLE … */
export function stmtLabel(sql: string): string {
  const s = sql.trim().replace(/\s+/g, ' ')
  const m = /^((?:create|drop|alter|truncate)\s+\w+|[A-Za-z_]+)/i.exec(s)
  return (m ? m[1] : s.slice(0, 20)).toUpperCase()
}

/**
 * Named parameters used by a statement — `:name`, skipping PostgreSQL `::casts`.
 * Mirrors the server's own token scan so the list matches what it will bind.
 */
export function paramNames(sql: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  // remove comments + literals first so :values inside text are not picked up
  const clean = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, " '' ")
  clean.replace(/(?<!:):([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name: string) => {
    if (!seen.has(name)) { seen.add(name); out.push(name) }
    return ''
  })
  return out
}

// ── Value display ────────────────────────────────────────────────────────────
// Dates arrive as ISO strings because the API is JSON: node-pg turns a
// timestamp into a JS Date in the SERVER's timezone, and res.json() then
// serialises it as UTC. A date of 31-03-2025 stored in IST therefore reaches
// the browser as "2025-03-30T18:30:00.000Z" — a day earlier than it is.
// Parsing it back and formatting in LOCAL time undoes that shift, which is what
// every database client does.

const ISO_DT   = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const p2 = (n: number) => String(n).padStart(2, '0')

/** true when this string is an ISO timestamp / date the grid should reformat. */
export function isDateLike(v: any): boolean {
  return v instanceof Date || (typeof v === 'string' && (ISO_DT.test(v) || ISO_DATE.test(v)))
}

function fmtDate(d: Date): string {
  const ymd = `${p2(d.getDate())}-${p2(d.getMonth() + 1)}-${d.getFullYear()}`
  const hasTime = d.getHours() || d.getMinutes() || d.getSeconds() || d.getMilliseconds()
  return hasTime ? `${ymd} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` : ymd
}

/**
 * What the grid, the clipboard and the CSV all show for a value.
 * Timestamps become DD-MM-YYYY (plus HH:MM:SS when the time is not midnight),
 * everything else is passed through unchanged.
 */
export function displayValue(v: any): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : fmtDate(v)
  if (typeof v === 'string') {
    if (ISO_DT.test(v)) { const d = new Date(v); if (!isNaN(d.getTime())) return fmtDate(d) }
    if (ISO_DATE.test(v)) { const [y, m, dd] = v.split('-'); return `${dd}-${m}-${y}` }  // plain date — no timezone to undo
    return v
  }
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** The untouched value, for the viewer's "raw" line. */
export function rawValue(v: any): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** Quote a value for CSV. */
export function csvCell(v: any): string {
  const t = displayValue(v)
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}

export function rowsToCsv(cols: string[], rows: any[]): string {
  const head = cols.map(c => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')
  const lines = [head]
  for (const r of rows) lines.push(cols.map(c => csvCell(r[c])).join(','))
  return lines.join('\r\n')
}

/** Tab-separated — what spreadsheets expect from the clipboard. */
export function rowsToTsv(cols: string[], rows: any[], withHeader = true): string {
  const cell = (v: any) => displayValue(v).replace(/[\t\r\n]/g, ' ')
  const lines: string[] = []
  if (withHeader) lines.push(cols.join('\t'))
  for (const r of rows) lines.push(cols.map(c => cell(r[c])).join('\t'))
  return lines.join('\n')
}

/** Readable elapsed time. */
export function ms(n: number): string {
  if (n < 1000) return `${Math.round(n)} ms`
  if (n < 60_000) return `${(n / 1000).toFixed(2)} s`
  return `${Math.floor(n / 60_000)}m ${Math.round((n % 60_000) / 1000)}s`
}

/** Light-touch indent / keyword casing — enough to tidy a pasted query. */
export function prettySql(sql: string): string {
  const KW = [
    'select', 'from', 'where', 'group by', 'order by', 'having', 'limit', 'offset',
    'inner join', 'left join', 'right join', 'full join', 'cross join', 'join',
    'union all', 'union', 'insert into', 'update', 'delete from', 'values', 'set',
    'and', 'or', 'on', 'as', 'case', 'when', 'then', 'else', 'end', 'with',
  ]
  // split off literals so keywords inside strings are left alone
  const parts = sql.split(/('(?:[^']|'')*')/g)
  const BREAK = /^(select|from|where|group by|order by|having|limit|offset|union all|union|inner join|left join|right join|full join|cross join|join|insert into|update|delete from|values|set|with)$/
  return parts.map((p, i) => {
    if (i % 2 === 1) return p                       // inside a literal
    let s = p
    for (const kw of KW) {
      const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'gi')
      s = s.replace(re, m => m.toUpperCase().replace(/\s+/g, ' '))
    }
    // newline before the major clauses
    s = s.replace(/\s+(SELECT|FROM|WHERE|GROUP BY|ORDER BY|HAVING|LIMIT|OFFSET|UNION ALL|UNION|INNER JOIN|LEFT JOIN|RIGHT JOIN|FULL JOIN|CROSS JOIN|JOIN|INSERT INTO|UPDATE|DELETE FROM|VALUES|SET|WITH)\b/g,
      (_m, k: string) => `\n${BREAK.test(k.toLowerCase()) ? '' : '  '}${k}`)
    s = s.replace(/\s+(AND|OR)\b/g, '\n  $1')
    return s
  }).join('').replace(/\n{3,}/g, '\n\n').trim()
}