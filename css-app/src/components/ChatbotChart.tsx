// Chart view for chatbot results (Bar / Line / Pie) — data comes as rows of formatted text ("46,52,070.00")
import { BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts'

export type ChatView = 'table' | 'bar' | 'line' | 'pie'
export interface ChatChartCfg { type?: ChatView; x?: string; y?: string[] }

const PALETTE = ['#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#64748b']
// columns that are numbers but make no sense to plot (days, codes, rates, years …)
const SKIP_Y = /day|no\b|no\.|code|id\b|rate|%|age|year/i

const isEmpty = (v: any) => v === null || v === undefined || String(v).trim() === ''
const isNumLike = (v: any) => typeof v === 'number' || /^[-+]?(\d[\d,]*)(\.\d+)?$/.test(String(v ?? '').trim())
export const toNum = (v: any) => Number(String(v ?? '').replace(/,/g, '')) || 0

/** Pick the category (X) and value (Y) columns: configured ones when they exist, else the first text column and
 *  the plottable number columns. Returns null when the result can't be charted (no number column, or 1 row). */
export function chartColumns(rows: any[], headers: string[], cfg?: ChatChartCfg): { x: string; y: string[] } | null {
  if (!rows?.length || rows.length < 2 || !headers?.length) return null
  const num = new Set(headers.filter(h => rows.some(r => !isEmpty(r[h])) && rows.every(r => isEmpty(r[h]) || isNumLike(r[h]))))
  const x = (cfg?.x && headers.includes(cfg.x)) ? cfg.x : (headers.find(h => !num.has(h)) ?? headers[0])
  const cfgY = (cfg?.y || []).filter(h => headers.includes(h) && h !== x)
  const y = cfgY.length ? cfgY : headers.filter(h => h !== x && num.has(h) && !SKIP_Y.test(h))
  return y.length ? { x, y } : null
}

const fmt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const short = (n: number) => {
  const a = Math.abs(n)
  if (a >= 1e7) return `${(n / 1e7).toFixed(a >= 1e8 ? 0 : 1)} Cr`
  if (a >= 1e5) return `${(n / 1e5).toFixed(a >= 1e6 ? 0 : 1)} L`
  if (a >= 1e3) return `${(n / 1e3).toFixed(0)} K`
  return String(Math.round(n * 100) / 100)
}
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export default function ChatbotChart({ rows, headers, type, cfg, height = 200, compact = false }: {
  rows: any[]; headers: string[]; type: Exclude<ChatView, 'table'>; cfg?: ChatChartCfg; height?: number; compact?: boolean
}) {
  const cols = chartColumns(rows, headers, cfg)
  if (!cols) return <div style={{ padding: 12, fontSize: 11, color: '#9ca3af' }}>This result has no numbers to chart.</div>
  const { x, y } = cols
  const data: Array<Record<string, any>> = rows.map(r => ({ __x: String(r[x] ?? '') || '(blank)', ...Object.fromEntries(y.map(k => [k, toNum(r[k])])) }))
  const tick = { fontSize: compact ? 9 : 11, fill: '#6b7280' }
  const tip = (v: any) => fmt(Number(v))

  if (type === 'pie') {
    const k = y[0]
    // a pie shows shares of a positive total — negative values (advances, credits) are left out and noted below
    const pie = data.map(d => ({ name: d.__x, value: d[k] as number })).filter(d => d.value > 0)
    const neg = data.filter(d => (d[k] as number) < 0).length
    if (!pie.length) return <div style={{ padding: 12, fontSize: 11, color: '#9ca3af' }}>No positive {k} values to show as a pie.</div>
    return (
      <>
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Pie data={pie} dataKey="value" nameKey="name" outerRadius={compact ? '70%' : '64%'} innerRadius={compact ? '35%' : '42%'}
            // label only slices of 3 % or more, so the small ones don't pile up on each other
            label={compact ? false : ({ name, percent }: any) => percent >= 0.03 ? `${cut(String(name), 16)} ${(percent * 100).toFixed(0)}%` : ''}
            labelLine={false}
            isAnimationActive={false}>
            {pie.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
          </Pie>
          <Tooltip formatter={(v: any, n: any) => [fmt(Number(v)), `${n} — ${k}`]} />
          {!compact && <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v: any) => cut(String(v), 24)} />}
        </PieChart>
      </ResponsiveContainer>
      {neg > 0 && <div style={{ fontSize: 10, color: '#9ca3af', textAlign: 'center' }}>{neg} negative {k} value{neg > 1 ? 's' : ''} not shown in the pie</div>}
      </>
    )
  }

  const Chart = type === 'line' ? LineChart : BarChart
  return (
    <ResponsiveContainer width="100%" height={height}>
      <Chart data={data} margin={{ top: 8, right: 12, left: 0, bottom: compact ? 4 : 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#eef0f4" />
        <XAxis dataKey="__x" tick={tick} interval={compact ? 'preserveStartEnd' : 0} angle={compact || data.length <= 6 ? 0 : -30}
          textAnchor={compact || data.length <= 6 ? 'middle' : 'end'} height={compact || data.length <= 6 ? 24 : 60}
          tickFormatter={(v: any) => cut(String(v), compact ? 10 : 18)} />
        <YAxis tick={tick} tickFormatter={short} width={compact ? 40 : 56} />
        <Tooltip formatter={tip} />
        {(y.length > 1 || !compact) && <Legend wrapperStyle={{ fontSize: compact ? 10 : 11 }} />}
        {y.map((k, i) => type === 'line'
          ? <Line key={k} type="monotone" dataKey={k} stroke={PALETTE[i % PALETTE.length]} strokeWidth={2} dot={data.length <= 40} isAnimationActive={false} />
          : <Bar key={k} dataKey={k} fill={PALETTE[i % PALETTE.length]} radius={[3, 3, 0, 0]} isAnimationActive={false} />)}
      </Chart>
    </ResponsiveContainer>
  )
}
