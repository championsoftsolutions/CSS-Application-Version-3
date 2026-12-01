/**
 * ScriptEditor.tsx — QlikView-style Script Editor for cView
 * Loads data once → caches all rows → fields available in designer
 */

import { useState, useCallback, useMemo } from 'react'
import MonacoEditor from '@monaco-editor/react'
import { useAuthStore } from '../../store/auth'
import { runCViewSQL } from '../../api'

export interface CachedColumn {
  name: string
  type: 'text' | 'number' | 'date'
  sample: string
  distinct: string[]
}

export interface CachedDataset {
  name: string
  sql: string
  columns: CachedColumn[]
  rows: any[]
  rowCount: number
  error?: string
}

interface ScriptEditorProps {
  onClose: () => void
  onApply: (datasets: CachedDataset[]) => void
  initialScript?: string
}

/** script → blocks: "// Name" starts a dataset, ";" ends one. Shared with the designer, which
 *  loads the FIRST block on open (it sent the whole multi-dataset script as one statement). */
export function parseScriptBlocks(src: string): { name: string; sql: string }[] {
  const lines = String(src || '').split('\n')
  const blocks: { name: string; sql: string }[] = []
  let name = 'Result', sqlLines: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('//')) {
      if (sqlLines.join('').trim()) { blocks.push({ name, sql: sqlLines.join('\n').replace(/;\s*$/, '').trim() }); sqlLines = [] }
      name = t.replace(/^\/\/\s*/, '').trim() || 'Result'; continue
    }
    sqlLines.push(line)
    if (t.endsWith(';')) { const sql = sqlLines.join('\n').replace(/;\s*$/, '').trim(); if (sql) blocks.push({ name, sql }); sqlLines = []; name = 'Result' }
  }
  const rem = sqlLines.join('\n').replace(/;\s*$/, '').trim()
  if (rem) blocks.push({ name, sql: rem })
  return blocks.filter(b => b.sql.toUpperCase().includes('SELECT'))
}

function detectType(values: any[]): 'number' | 'date' | 'text' {
  const v = values.filter(x => x !== null && x !== undefined && x !== '')
  if (!v.length) return 'text'
  if (v.every(x => !isNaN(parseFloat(String(x))) && isFinite(Number(x)))) return 'number'
  if (v.every(x => /^\d{4}-\d{2}-\d{2}/.test(String(x)))) return 'date'
  return 'text'
}

function getDistinct(rows: any[], col: string): string[] {
  const seen = new Set<string>(); const out: string[] = []
  for (const r of rows) {
    const v = String(r[col] ?? '')
    if (v && !seen.has(v)) { seen.add(v); out.push(v) }
  }
  return out.sort()
}

export default function ScriptEditor({ onClose, onApply, initialScript = '' }: ScriptEditorProps) {
  const { app } = useAuthStore()
  const [script, setScript]       = useState(initialScript || '-- Write SQL\n-- Use // DatasetName before each query\n\n')
  const [datasets, setDatasets]   = useState<CachedDataset[]>([])
  const [running, setRunning]     = useState(false)
  const [activeDs, setActiveDs]   = useState(0)
  const [activeTab, setActiveTab] = useState<'fields' | 'data'>('fields')
  const [search, setSearch]       = useState('')

  const parseBlocks = parseScriptBlocks

  const runScript = useCallback(async () => {
    if (!app) return
    setRunning(true)
    const blocks = parseBlocks(script)
    if (!blocks.length) { setRunning(false); return }
    const results: CachedDataset[] = []
    for (const block of blocks) {
      try {
        const { data } = await runCViewSQL(app, block.sql, {}, 999999)
        // a SQL error came back as 0 rows with no message (and Apply then saved the script)
        if (data?.status === false) throw new Error(data.message || 'Query error')
        const raw: any[] = data?.data?.rows || data?.rows || []
        const rows = raw.map((r: any) => { const o: any = {}; for (const k of Object.keys(r)) o[k.toLowerCase()] = r[k]; return o })
        const cols: CachedColumn[] = rows[0]
          ? Object.keys(rows[0]).map(name => ({ name, type: detectType(rows.slice(0, 100).map((r: any) => r[name])), sample: String(rows[0]?.[name] ?? ''), distinct: getDistinct(rows, name) }))
          : []
        results.push({ name: block.name, sql: block.sql, columns: cols, rows, rowCount: rows.length,
          ...(data?.truncated ? { error: `Row limit reached — only the first ${rows.length.toLocaleString()} rows were loaded` } : {}) })
      } catch (e: any) {
        results.push({ name: block.name, sql: block.sql, columns: [], rows: [], rowCount: 0, error: e.message })
      }
    }
    setDatasets(results); setActiveDs(0); setActiveTab('fields'); setSearch('')
    setRunning(false)
  }, [app, script])

  const ds = datasets[activeDs]
  const filteredCols = useMemo(() => (ds?.columns || []).filter(c => !search || c.name.toLowerCase().includes(search.toLowerCase())), [ds, search])

  const typeBg    = (t: string) => t === 'number' ? '#eff6ff' : t === 'date' ? '#fef3c7' : '#f0fdf4'
  const typeColor = (t: string) => t === 'number' ? '#1d4ed8' : t === 'date' ? '#b45309' : '#15803d'
  const typeIcon  = (t: string) => t === 'number' ? '123' : t === 'date' ? '📅' : 'Aa'
  const tabStyle  = (active: boolean): React.CSSProperties => ({
    flex: 1, padding: '7px 0', fontSize: 12, fontWeight: active ? 700 : 400,
    color: active ? '#0747bd' : '#6b7280', border: 'none', background: 'none', cursor: 'pointer',
    borderBottom: active ? '2px solid #0747bd' : '2px solid transparent',
  })

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: '#1e1e1e', display: 'flex', flexDirection: 'column', fontFamily: "'Outfit', sans-serif" }}>

      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 14px', height: 44, background: '#2d2d2d', borderBottom: '1px solid #404040', flexShrink: 0 }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: '#e2e8f0' }}>◈ cView Script Editor</span>
        <div style={{ flex: 1 }} />
        <button onClick={runScript} disabled={running}
          style={{ padding: '7px 20px', borderRadius: 6, border: 'none', background: '#22c55e', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
          {running ? '⟳ Running…' : '▶ Run Script'}
        </button>
        {datasets.length > 0 && (
          <button onClick={() => { onApply(datasets); onClose() }}
            style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: '#0747bd', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            💾 Save & Close
          </button>
        )}
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', fontSize: 22, lineHeight: 1 }}>✕</button>
      </div>

      {/* Hint */}
      <div style={{ display: 'flex', gap: 24, padding: '4px 14px', background: '#252526', borderBottom: '1px solid #404040', fontSize: 11, color: '#9ca3af' }}>
        <span>💡 <code style={{ color: '#f59e0b' }}>// DatasetName</code> names a dataset</span>
        <span><code style={{ color: '#f59e0b' }}>;</code> separates queries</span>
        <span style={{ color: '#22c55e' }}>✓ One API call — all filters & panels use cached data</span>
      </div>

      {/* Body */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

        {/* Monaco */}
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <MonacoEditor height="100%" language="sql" theme="vs-dark" value={script} onChange={v => setScript(v ?? '')}
            options={{ fontSize: 14, fontFamily: "'JetBrains Mono', monospace", minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on', lineNumbers: 'on', padding: { top: 12 }, automaticLayout: true }} />
        </div>

        {/* Right panel */}
        <div style={{ width: 340, background: '#fff', borderLeft: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

          {/* Dataset tabs */}
          {datasets.length > 0 && (
            <div style={{ display: 'flex', padding: '0 8px', borderBottom: '1px solid #e5e7eb', overflowX: 'auto', flexShrink: 0 }}>
              {datasets.map((d, i) => (
                <button key={i} onClick={() => setActiveDs(i)} style={{
                  padding: '8px 12px', fontSize: 12, fontWeight: activeDs === i ? 700 : 400,
                  color: d.error ? '#dc2626' : activeDs === i ? '#0747bd' : '#6b7280',
                  border: 'none', background: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
                  borderBottom: activeDs === i ? '2px solid #0747bd' : '2px solid transparent',
                }}>
                  {d.name} <span style={{ fontSize: 10, color: '#9ca3af' }}>{d.error ? '⚠' : `(${d.rowCount.toLocaleString()})`}</span>
                </button>
              ))}
            </div>
          )}

          {/* Fields / Data tabs */}
          {ds && (
            <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', flexShrink: 0 }}>
              <button style={tabStyle(activeTab === 'fields')} onClick={() => setActiveTab('fields')}>Fields ({ds.columns.length})</button>
              <button style={tabStyle(activeTab === 'data')}   onClick={() => setActiveTab('data')}>Data Preview</button>
            </div>
          )}

          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>

            {/* Empty */}
            {!datasets.length && (
              <div style={{ padding: 32, textAlign: 'center', color: '#9ca3af' }}>
                <div style={{ fontSize: 40, marginBottom: 10 }}>▶</div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Run your script</div>
                <div style={{ fontSize: 12 }}>One SQL → fields available for filters & panels</div>
              </div>
            )}

            {/* Error */}
            {ds?.error && (
              <div style={{ margin: 12, padding: 14, background: '#fef2f2', borderRadius: 8, border: '1px solid #fca5a5' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#dc2626', marginBottom: 4 }}>Error</div>
                <div style={{ fontSize: 12, color: '#dc2626', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>{ds.error}</div>
              </div>
            )}

            {/* Fields list — no Filter/Panel buttons */}
            {ds && !ds.error && activeTab === 'fields' && (
              <>
                <div style={{ padding: '8px 10px', borderBottom: '1px solid #f3f4f6', flexShrink: 0 }}>
                  <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search fields…"
                    style={{ width: '100%', padding: '6px 10px', border: '1px solid #e5e7eb', borderRadius: 6, fontSize: 12, outline: 'none', boxSizing: 'border-box' as const, background: '#fff', color: '#111827' }} />
                </div>
                <div style={{ flex: 1, overflowY: 'auto' }}>
                  <div style={{ padding: '5px 10px', fontSize: 10, fontWeight: 700, color: '#9ca3af', letterSpacing: '0.06em', background: '#f9fafb', borderBottom: '1px solid #f3f4f6' }}>
                    AVAILABLE FIELDS — {filteredCols.length} of {ds.columns.length}
                  </div>
                  {filteredCols.map(col => (
                    <div key={col.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid #f9fafb' }}>
                      <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 5px', borderRadius: 4, flexShrink: 0, background: typeBg(col.type), color: typeColor(col.type), minWidth: 22, textAlign: 'center' as const }}>
                        {typeIcon(col.type)}
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#111827', fontFamily: 'monospace' }}>{col.name}</div>
                        <div style={{ fontSize: 10, color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {col.distinct.length} values · e.g. {col.sample}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* Data preview */}
            {ds && !ds.error && activeTab === 'data' && (
              <div style={{ flex: 1, overflow: 'auto' }}>
                <div style={{ padding: '5px 10px', fontSize: 11, color: '#6b7280', background: '#f9fafb', borderBottom: '1px solid #f3f4f6' }}>
                  {ds.rowCount.toLocaleString()} rows cached · showing first 200
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                  <thead>
                    <tr style={{ background: '#f3f4f6', position: 'sticky', top: 0 }}>
                      {ds.columns.map(c => <th key={c.name} style={{ padding: '6px 8px', textAlign: 'left', fontWeight: 700, color: '#374151', borderBottom: '1px solid #e5e7eb', whiteSpace: 'nowrap' }}>{c.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {ds.rows.slice(0, 200).map((row, i) => (
                      <tr key={i} style={{ background: i % 2 === 0 ? '#fff' : '#f9fafb' }}>
                        {ds.columns.map(c => <td key={c.name} style={{ padding: '5px 8px', borderBottom: '1px solid #f3f4f6', color: '#374151', whiteSpace: 'nowrap', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }}>{String(row[c.name] ?? '')}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}