/**
 * Settings → Application Parameters → Startup SQL
 * A script saved with the application settings (<App>_appprops.json → startupSql) and run by
 * css-app after every login, BEFORE the application parameters and variables are resolved
 * (e.g. CREATE OR REPLACE VIEW …, CREATE TABLE IF NOT EXISTS …, INSERT … WHERE NOT EXISTS …).
 * Nothing runs here — this panel edits and checks the script; press Save to store it.
 */
import { useMemo } from 'react'

const SNIPPETS: { label: string; sql: string }[] = [
  { label: 'Create table (if not exists)', sql: 'CREATE TABLE IF NOT EXISTS new_table (\n  new_tableid  BIGINT PRIMARY KEY,\n  name         VARCHAR(100)\n);' },
  { label: 'Create or replace view', sql: 'CREATE OR REPLACE VIEW v_name AS\nSELECT a.id, a.name\nFROM some_table a;' },
  { label: 'Insert if missing', sql: "INSERT INTO some_table (id, name)\nSELECT 1, 'NAME'\nWHERE NOT EXISTS (SELECT 1 FROM some_table WHERE id = 1);" },
  { label: 'Update', sql: "UPDATE some_table SET name = 'NEW' WHERE id = 1;" },
  { label: 'Delete', sql: 'DELETE FROM some_table WHERE id = 1;' },
  { label: 'Per-user row', sql: "DELETE FROM user_temp WHERE username = '{username}';" },
]

// Same splitting / rules as the server (only for this preview)
function split(text: string): string[] {
  const src = text.replace(/\r\n/g, '\n')
  if (/^\s*\/\s*$/m.test(src)) return src.split(/^\s*\/\s*$/m).map(x => x.trim()).filter(Boolean)
  const out: string[] = []; let cur = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '-' && d === '-') { const e = src.indexOf('\n', i); const j = e < 0 ? src.length : e; cur += src.slice(i, j); i = j; continue }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const j = e < 0 ? src.length : e + 2; cur += src.slice(i, j); i = j; continue }
    if (c === "'" || c === '"') { let j = i + 1; while (j < src.length) { if (src[j] === c) { if (src[j + 1] === c) { j += 2; continue } break } j++ } cur += src.slice(i, j + 1); i = j + 1; continue }
    if (c === '$') { const m = src.slice(i).match(/^\$[A-Za-z_]*\$/); if (m) { const e = src.indexOf(m[0], i + m[0].length); const j = e < 0 ? src.length : e + m[0].length; cur += src.slice(i, j); i = j; continue } }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue }
    cur += c; i++
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter(st => st.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim())
}
const clean = (st: string) => st.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim()
const kindOf = (st: string) => (clean(st).match(/^(create or replace \w+|create \w+|alter \w+|drop \w+|truncate|insert|update|delete|merge|select|with|begin|declare)/i)?.[1] ?? clean(st).split(' ')[0] ?? '').toUpperCase()
function refused(st: string): string {
  const t = clean(st)
  if (/^(drop|create|alter)\s+(database|schema|user|role|tablespace|extension|server)\b/i.test(t)) return 'database-level objects are not allowed'
  if (/^alter\s+system\b|^shutdown\b|^(grant|revoke)\b/i.test(t)) return 'privileges / system settings are not allowed'
  if (/\bcopy\b[\s\S]*\bprogram\b/i.test(t)) return 'COPY … PROGRAM is not allowed'
  if (/\b(pg_read_file|pg_read_binary_file|pg_ls_dir|lo_import|lo_export|dblink|utl_file|dbms_scheduler|xp_cmdshell)\b/i.test(t)) return 'server file / command functions are not allowed'
  if (/\bcssusers\b/i.test(t) && !/^(select|with)\b/i.test(t)) return 'users are managed in css-admin'
  return ''
}
function warn(st: string): string {
  const t = clean(st)
  if (/^drop\b/i.test(t)) return 'drops an object on every login'
  if (/^truncate\b/i.test(t)) return 'empties the table on every login'
  if (/^(delete|update)\b/i.test(t) && !/\bwhere\b/i.test(t)) return `${t.split(' ')[0].toUpperCase()} without WHERE — every row, every login`
  if (/^create\s+table\b/i.test(t) && !/\bif\s+not\s+exists\b/i.test(t)) return 'fails from the 2nd login (table exists) — use IF NOT EXISTS'
  if (/^insert\b/i.test(t) && !/\bnot\s+exists\b|\bon\s+conflict\b/i.test(t)) return 'adds the row again on every login'
  return ''
}

export default function StartupSqlPanel({ value, enabled, onChange, onEnabled }: {
  value: string; enabled: boolean; onChange: (v: string) => void; onEnabled: (v: boolean) => void
}) {
  const statements = useMemo(() => split(value || ''), [value])
  const bad = statements.map(refused), warns = statements.map(warn)
  const btn: React.CSSProperties = { padding: '4px 10px', borderRadius: 7, fontSize: 12, cursor: 'pointer', border: '1px solid #d1d5db', background: '#fff', color: '#374151' }

  return (
    <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', boxSizing: 'border-box', overflow: 'auto' }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <b style={{ fontSize: 15 }}>Startup SQL</b>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#374151' }}>
            <input type="checkbox" checked={enabled} onChange={e => onEnabled(e.target.checked)} /> Run after every login
          </label>
        </div>
        <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4, lineHeight: 1.5 }}>
          css-app runs this script after each user's login, <b>before</b> the application parameters and variables.
          Statements run in order and stop at the first error (the login continues and shows the error).
          <code> {'{username}'}</code> and <code>{'{appname}'}</code> are replaced. Press <b>Save</b> to store it.
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {SNIPPETS.map(s => (
          <button key={s.label} style={btn} onClick={() => onChange((value?.trim() ? value.replace(/\s*$/, '\n\n') : '') + s.sql)}>+ {s.label}</button>
        ))}
      </div>

      <textarea value={value} onChange={e => onChange(e.target.value)} spellCheck={false}
        placeholder={'CREATE OR REPLACE VIEW …;\nCREATE TABLE IF NOT EXISTS …;\nINSERT … WHERE NOT EXISTS (…);\n\nSeparate statements with ;  (Oracle PL/SQL blocks: end with a line containing only /)'}
        style={{ flex: '0 0 auto', height: 240, minHeight: 120, resize: 'vertical', padding: 12, borderRadius: 8, border: '1px solid #d1d5db',
          fontFamily: "'JetBrains Mono', Consolas, monospace", fontSize: 13, lineHeight: 1.5, color: '#111827', background: enabled ? '#fcfcfd' : '#f3f4f6' }} />

      {statements.length > 0 && (
        <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
          <div style={{ padding: '8px 12px', fontSize: 13, fontWeight: 600, background: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
            {statements.length} statement{statements.length === 1 ? '' : 's'} run in this order{!enabled && ' — currently switched off'}
            {bad.some(Boolean) && <span style={{ color: '#b91c1c' }}> · will NOT run until the ✗ statements are removed</span>}
          </div>
          {statements.map((st, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, padding: '6px 12px', fontSize: 13, borderBottom: '1px solid #f3f4f6', alignItems: 'baseline' }}>
              <b style={{ flexShrink: 0, color: bad[i] ? '#b91c1c' : '#111827' }}>{bad[i] ? '✗' : '✓'} {i + 1}. {kindOf(st)}</b>
              <span style={{ fontFamily: 'monospace', color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{clean(st).slice(0, 110)}</span>
              {bad[i] ? <span style={{ color: '#b91c1c', fontWeight: 600, flexShrink: 0 }}>{bad[i]}</span>
                : warns[i] ? <span style={{ color: '#b45309', flexShrink: 0 }}>⚠ {warns[i]}</span> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}