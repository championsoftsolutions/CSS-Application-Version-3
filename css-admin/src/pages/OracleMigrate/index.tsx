import { useState, useRef, useCallback } from 'react'
import { PageHeader, Card, Btn } from '../../components/ui'

// ── Types ────────────────────────────────────────────────────────────────────
interface ParsedColumn {
  name: string
  oraType: string
  cssType: 'character' | 'numeric' | 'date' | 'datetime' | 'binary'
  length?: number
  decimal?: number
  nullable: boolean
  primaryKey: boolean
}

interface ParsedTable {
  name: string
  columns: ParsedColumn[]
  primaryKeys: string[]
}

interface CSSField {
  name: string
  caption: string
  fieldType: string
  fieldWidth?: number
  fieldDecimal?: number
  allowEmpty: boolean
  modeOfEntry: string
  readonly?: boolean
  hidden?: boolean
}

interface CSSForm {
  name: string
  caption: string
  version: number
  tables: { name: string; fields: CSSField[] }[]
  documents: {
    name: string; caption: string; tableName: string
    fields: CSSField[]; allowNewRow: boolean; allowDelRow: boolean; showTotal: boolean
  }[]
}

// ── Oracle type → CSS type ────────────────────────────────────────────────────
function oraTypeToCss(oraType: string): {
  cssType: 'character' | 'numeric' | 'date' | 'datetime' | 'binary'
  length?: number; decimal?: number
} {
  const t = oraType.toUpperCase().trim()
  if (/^(VARCHAR2|VARCHAR|CHAR|NVARCHAR2|NCHAR)/.test(t)) {
    const m = t.match(/\((\d+)/)
    return { cssType: 'character', length: m ? parseInt(m[1]) : 50 }
  }
  if (/^(CLOB|NCLOB|LONG)/.test(t)) return { cssType: 'character', length: 4000 }
  if (/^(NUMBER|FLOAT|INTEGER|INT|SMALLINT|BINARY_FLOAT|BINARY_DOUBLE)/.test(t)) {
    const m = t.match(/NUMBER\s*\(\s*(\d+)\s*(?:,\s*(\d+))?\s*\)/)
    if (m) return { cssType: 'numeric', length: parseInt(m[1]), decimal: m[2] ? parseInt(m[2]) : 0 }
    if (/^(INTEGER|INT|SMALLINT)/.test(t)) return { cssType: 'numeric', length: 10, decimal: 0 }
    return { cssType: 'numeric', length: 18, decimal: 2 }
  }
  if (t === 'DATE') return { cssType: 'date' }
  if (/^TIMESTAMP/.test(t)) return { cssType: 'datetime' }
  if (t === 'BOOLEAN' || t === 'CHAR(1)') return { cssType: 'binary' }
  return { cssType: 'character', length: 100 }
}

function toCaption(name: string): string {
  return name.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

// ── Oracle DDL Parser ─────────────────────────────────────────────────────────
function parseDDL(sql: string): ParsedTable[] {
  const tables: ParsedTable[] = []
  const clean = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

  const tableRx = /CREATE\s+TABLE\s+(?:"?[\w.]+"?\.)?"?(\w+)"?\s*\(([\s\S]*?)\)\s*(?:;|TABLESPACE|SEGMENT|PCTFREE|STORAGE|NOCOMPRESS|COMPRESS|LOGGING|NOLOGGING|ENABLE|$)/gi
  let m: RegExpExecArray | null
  while ((m = tableRx.exec(clean)) !== null) {
    const tableName = m[1].toUpperCase()
    const body = m[2]
    const columns: ParsedColumn[] = []
    const primaryKeys: string[] = []

    // Split body on commas not inside parens
    const lines: string[] = []
    let depth = 0, cur = ''
    for (const ch of body) {
      if (ch === '(') { depth++; cur += ch }
      else if (ch === ')') { depth--; cur += ch }
      else if (ch === ',' && depth === 0) { lines.push(cur.trim()); cur = '' }
      else cur += ch
    }
    if (cur.trim()) lines.push(cur.trim())

    for (const line of lines) {
      const ln = line.trim()
      if (!ln) continue
      const pkM = ln.match(/^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i)
      if (pkM) { pkM[1].split(',').map(s => s.replace(/"/g, '').trim().toUpperCase()).forEach(k => primaryKeys.push(k)); continue }
      if (/^(CONSTRAINT|UNIQUE|CHECK|FOREIGN|INDEX)/i.test(ln)) continue
      const colM = ln.match(/^"?(\w+)"?\s+(\S+(?:\s*\([^)]*\))?(?:\s+(?:WITH\s+)?TIME\s+ZONE)?)/i)
      if (!colM) continue
      const colName = colM[1].toUpperCase()
      const rawType = colM[2]
      const { cssType, length, decimal } = oraTypeToCss(rawType)
      const isNotNull = /NOT\s+NULL/i.test(ln)
      const isPK = /PRIMARY\s+KEY/i.test(ln)
      if (isPK && !primaryKeys.includes(colName)) primaryKeys.push(colName)
      columns.push({ name: colName, oraType: rawType, cssType, length, decimal, nullable: !isNotNull && !isPK, primaryKey: isPK })
    }
    if (columns.length > 0) tables.push({ name: tableName, columns, primaryKeys })
  }
  return tables
}

// ── Table → CSS Form ──────────────────────────────────────────────────────────
function tableToForm(table: ParsedTable): CSSForm {
  const formName = table.name.toLowerCase()
  const caption = toCaption(table.name)
  const pkField = table.primaryKeys[0]

  const fields: CSSField[] = table.columns.map(col => {
    const isPK = table.primaryKeys.includes(col.name)
    let modeOfEntry = 'Input'
    if (col.cssType === 'binary') modeOfEntry = 'Switch'
    if (col.cssType === 'date') modeOfEntry = 'Input'
    const f: CSSField = {
      name: col.name.toLowerCase(),
      caption: toCaption(col.name),
      fieldType: col.cssType,
      allowEmpty: col.nullable,
      modeOfEntry,
    }
    if (col.length) f.fieldWidth = col.length
    if (col.decimal !== undefined) f.fieldDecimal = col.decimal
    if (isPK) { f.readonly = true; f.allowEmpty = true; f.hidden = true }
    return f
  })

  return {
    name: formName,
    caption,
    version: 1,
    tables: [{ name: table.name, fields }],
    documents: [{
      name: 'dc1', caption, tableName: table.name, fields,
      allowNewRow: true, allowDelRow: true, showTotal: false,
    }],
  }
}

// ── Styles ────────────────────────────────────────────────────────────────────
const CSS_TYPE_COLOR: Record<string, string> = {
  character: '#0747bd', numeric: '#059669', date: '#7c3aed', datetime: '#9333ea', binary: '#d97706',
}

const tag = (color: string): React.CSSProperties => ({
  display: 'inline-block', padding: '1px 7px', borderRadius: 99,
  fontSize: 11, fontWeight: 600, background: `${color}18`, color, border: `1px solid ${color}33`,
})

export default function OracleMigratePage() {
  const [ddl, setDdl] = useState('')
  const [tables, setTables] = useState<ParsedTable[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [forms, setForms] = useState<CSSForm[]>([])
  const [activeForm, setActiveForm] = useState('')
  const [copied, setCopied] = useState(false)
  const [parseErr, setParseErr] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const parse = useCallback(() => {
    setParseErr('')
    if (!ddl.trim()) { setParseErr('Paste Oracle DDL script above.'); return }
    try {
      const parsed = parseDDL(ddl)
      if (!parsed.length) { setParseErr('No CREATE TABLE statements found. Check DDL syntax.'); return }
      setTables(parsed)
      setSelected(new Set(parsed.map(t => t.name)))
      setExpanded(new Set())
      setForms([])
      setActiveForm('')
    } catch (e: any) { setParseErr(`Parse error: ${e.message}`) }
  }, [ddl])

  const convert = useCallback(() => {
    const result = tables.filter(t => selected.has(t.name)).map(tableToForm)
    setForms(result)
    setActiveForm(result[0]?.name ?? '')
  }, [tables, selected])

  const activeJson = forms.find(f => f.name === activeForm)
  const jsonStr = activeJson ? JSON.stringify(activeJson, null, 2) : ''

  const copyJson = () => {
    navigator.clipboard.writeText(jsonStr).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  }

  const downloadJson = (form?: CSSForm) => {
    const f = form ?? activeJson
    if (!f) return
    const blob = new Blob([JSON.stringify(f, null, 2)], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
    a.download = `${f.name}.json`; a.click()
  }

  const onFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return
    const reader = new FileReader()
    reader.onload = ev => setDdl(ev.target?.result as string ?? '')
    reader.readAsText(file); e.target.value = ''
  }

  const selectAll = () => setSelected(new Set(tables.map(t => t.name)))
  const clearAll  = () => setSelected(new Set())

  return (
    <div style={{ padding: 24, maxWidth: 1400, margin: '0 auto' }}>
      <PageHeader
        title="🔶 Oracle → CSS V3 Migration"
        subtitle="Convert Oracle DDL scripts into CSS Platform V3 form schemas"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <input ref={fileRef} type="file" accept=".sql,.txt,.ddl" style={{ display: 'none' }} onChange={onFileUpload} />
            <Btn variant="ghost" onClick={() => fileRef.current?.click()}>📂 Upload .sql</Btn>
            {forms.length > 1 && (
              <Btn variant="ghost" onClick={() => forms.forEach(f => downloadJson(f))}>⬇ All JSON</Btn>
            )}
          </div>
        }
      />

      {/* Step 1 — DDL Input */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <div style={{ width: 22, height: 22, borderRadius: '50%', background: '#0747bd', color: '#fff', fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>1</div>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#374151' }}>Paste Oracle DDL Script</span>
          <span style={{ fontSize: 12, color: '#9ca3af' }}>— or upload a .sql file above</span>
        </div>
        <textarea
          style={{
            width: '100%', minHeight: 220, fontFamily: "'JetBrains Mono','Fira Code',monospace",
            fontSize: 12, padding: 12, border: '1px solid #d1d5db', borderRadius: 8,
            background: '#1e1e2e', color: '#cdd6f4', resize: 'vertical', outline: 'none',
            lineHeight: 1.6, boxSizing: 'border-box',
          }}
          placeholder={`-- Paste CREATE TABLE statements here\nCREATE TABLE CUSTOMERS (\n  CUSTOMERID   NUMBER(18,0)  NOT NULL,\n  CUSTNAME     VARCHAR2(100) NOT NULL,\n  EMAIL        VARCHAR2(200),\n  JOINDATE     DATE,\n  ISACTIVE     CHAR(1) DEFAULT 'Y',\n  CONSTRAINT PK_CUSTOMERS PRIMARY KEY (CUSTOMERID)\n);\n\nCREATE TABLE ORDERS (\n  ORDERID    NUMBER(18,0) NOT NULL,\n  CUSTOMERID NUMBER(18,0) NOT NULL,\n  ORDERDATE  DATE,\n  AMOUNT     NUMBER(14,2),\n  CONSTRAINT PK_ORDERS PRIMARY KEY (ORDERID)\n);`}
          value={ddl}
          onChange={e => setDdl(e.target.value)}
        />
        {parseErr && (
          <div style={{ marginTop: 8, padding: '8px 12px', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 6, fontSize: 12, color: '#dc2626' }}>⚠ {parseErr}</div>
        )}
        <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
          <Btn onClick={parse}>🔍 Parse DDL</Btn>
          {tables.length > 0 && (
            <Btn variant="ghost" onClick={() => { setDdl(''); setTables([]); setForms([]); setSelected(new Set()); setParseErr('') }}>
              ✕ Clear
            </Btn>
          )}
        </div>
      </Card>

      {/* Steps 2 + 3 */}
      {tables.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginTop: 20 }}>

          {/* Left — Table selection */}
          <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden' }}>
            <div style={{ padding: '12px 16px', background: '#f8fafc', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ width: 22, height: 22, borderRadius: '50%', background: '#0747bd', color: '#fff', fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>2</div>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#374151' }}>Select Tables</span>
                <span style={{ ...tag('#6b7280') }}>{selected.size}/{tables.length}</span>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button onClick={selectAll} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', color: '#374151' }}>All</button>
                <button onClick={clearAll} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 5, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', color: '#374151' }}>None</button>
              </div>
            </div>

            <div style={{ maxHeight: 440, overflowY: 'auto', padding: '10px 12px' }}>
              {tables.map(t => (
                <div key={t.name} style={{ border: '1px solid #e5e7eb', borderRadius: 8, marginBottom: 8, overflow: 'hidden' }}>
                  <div
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#f0f9ff', borderBottom: expanded.has(t.name) ? '1px solid #bae6fd' : 'none', cursor: 'pointer' }}
                    onClick={() => setExpanded(prev => { const n = new Set(prev); n.has(t.name) ? n.delete(t.name) : n.add(t.name); return n })}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="checkbox" checked={selected.has(t.name)} style={{ accentColor: '#0747bd' }}
                        onChange={() => setSelected(prev => { const n = new Set(prev); n.has(t.name) ? n.delete(t.name) : n.add(t.name); return n })}
                        onClick={e => e.stopPropagation()} />
                      <span style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 700, color: '#0c4a6e' }}>{t.name}</span>
                      <span style={tag('#6b7280')}>{t.columns.length} cols</span>
                      {t.primaryKeys.length > 0 && <span style={tag('#0747bd')}>🔑 {t.primaryKeys.join(', ')}</span>}
                    </div>
                    <span style={{ fontSize: 11, color: '#9ca3af' }}>{expanded.has(t.name) ? '▲' : '▼'}</span>
                  </div>
                  {expanded.has(t.name) && (
                    <div>
                      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1.2fr 1fr 56px', padding: '5px 12px', background: '#f8fafc', fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', gap: 8 }}>
                        <span>Column</span><span>Oracle</span><span>CSS Type</span><span>Null</span>
                      </div>
                      {t.columns.map(col => (
                        <div key={col.name} style={{ display: 'grid', gridTemplateColumns: '2fr 1.2fr 1fr 56px', padding: '5px 12px', fontSize: 12, borderBottom: '1px solid #f3f4f6', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontFamily: 'monospace', fontWeight: col.primaryKey ? 700 : 400, color: col.primaryKey ? '#0747bd' : '#374151' }}>
                            {col.primaryKey ? '🔑 ' : ''}{col.name}
                          </span>
                          <span style={{ fontFamily: 'monospace', fontSize: 10, color: '#6b7280' }}>{col.oraType}</span>
                          <span style={tag(CSS_TYPE_COLOR[col.cssType] ?? '#374151')}>{col.cssType}</span>
                          <span style={{ fontSize: 10, color: col.nullable ? '#9ca3af' : '#dc2626' }}>{col.nullable ? 'NULL' : 'NN'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div style={{ padding: '12px 16px', borderTop: '1px solid #e5e7eb', display: 'flex', gap: 8 }}>
              <Btn onClick={convert}>⚡ Generate Schema ({selected.size})</Btn>
            </div>
          </div>

          {/* Right — JSON output */}
          <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden' }}>
            <div style={{ padding: '12px 16px', background: '#f8fafc', borderBottom: '1px solid #e5e7eb', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ width: 22, height: 22, borderRadius: '50%', background: '#0747bd', color: '#fff', fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>3</div>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#374151' }}>CSS Form Schema</span>
              </div>
              {forms.length > 0 && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={copyJson} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: copied ? '#dcfce7' : '#fff', cursor: 'pointer', color: copied ? '#15803d' : '#374151' }}>
                    {copied ? '✓ Copied' : '📋 Copy'}
                  </button>
                  <button onClick={() => downloadJson()} style={{ fontSize: 11, padding: '3px 10px', borderRadius: 6, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer', color: '#374151' }}>⬇ JSON</button>
                </div>
              )}
            </div>

            <div style={{ padding: '12px 16px' }}>
              {forms.length > 0 ? (
                <>
                  {/* Form tabs */}
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 10 }}>
                    {forms.map(f => (
                      <button key={f.name} onClick={() => setActiveForm(f.name)} style={{
                        padding: '3px 12px', borderRadius: 6, border: '1px solid', fontSize: 12, cursor: 'pointer', fontFamily: 'monospace',
                        borderColor: activeForm === f.name ? '#0747bd' : '#d1d5db',
                        background: activeForm === f.name ? '#eff6ff' : '#fff',
                        color: activeForm === f.name ? '#0747bd' : '#374151',
                        fontWeight: activeForm === f.name ? 700 : 400,
                      }}>
                        {f.name}
                      </button>
                    ))}
                  </div>

                  {activeJson && (
                    <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                      <span style={tag('#0747bd')}>{activeJson.documents[0]?.fields.length} fields</span>
                      <span style={tag('#059669')}>table: {activeJson.tables[0]?.name}</span>
                      <span style={tag('#7c3aed')}>1 document</span>
                    </div>
                  )}

                  <textarea
                    style={{ width: '100%', minHeight: 340, fontFamily: "'JetBrains Mono','Fira Code',monospace", fontSize: 11, padding: 12, border: '1px solid #d1d5db', borderRadius: 8, background: '#0d1117', color: '#e6edf3', resize: 'vertical', outline: 'none', lineHeight: 1.6, boxSizing: 'border-box' }}
                    value={jsonStr}
                    readOnly
                  />

                  <div style={{ marginTop: 10, padding: '8px 12px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, fontSize: 12, color: '#15803d' }}>
                    ✓ Import this JSON in CSS Admin → Applications → Forms (Import button)
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 380, color: '#9ca3af', gap: 10 }}>
                  <span style={{ fontSize: 40 }}>📋</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#6b7280' }}>Select tables → Generate Schema</span>
                  <span style={{ fontSize: 12 }}>Schema JSON will appear here</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Empty state */}
      {tables.length === 0 && !parseErr && (
        <div style={{ marginTop: 32, textAlign: 'center', padding: '48px 24px', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔶</div>
          <div style={{ fontSize: 17, fontWeight: 700, color: '#374151', marginBottom: 6 }}>Oracle DDL Migration</div>
          <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 4 }}>Paste CREATE TABLE script → Parse → Select tables → Generate CSS Form Schema</div>
          <div style={{ fontSize: 12, color: '#9ca3af' }}>
            Supports: VARCHAR2, NUMBER, DATE, TIMESTAMP, CHAR(1), CLOB, NUMBER(p,s)
          </div>
          <div style={{ marginTop: 20, display: 'flex', justifyContent: 'center', gap: 20 }}>
            {[['🔶','Oracle DDL Input'],['→',''],['🔍','Parse Tables'],['→',''],['📋','CSS JSON Schema'],['→',''],['📥','Import to Admin']].map(([icon, label], i) => (
              label ? (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                  <div style={{ width: 40, height: 40, borderRadius: 10, background: '#f0f9ff', border: '1px solid #bae6fd', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>{icon}</div>
                  <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 600 }}>{label}</span>
                </div>
              ) : (
                <div key={i} style={{ display: 'flex', alignItems: 'center', paddingBottom: 16, color: '#9ca3af', fontSize: 18 }}>{icon}</div>
              )
            ))}
          </div>
        </div>
      )}
    </div>
  )
}